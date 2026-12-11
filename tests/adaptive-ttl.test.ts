// tests/adaptive-ttl.test.ts — P1-7 (PR-11) per-chat adaptive cache TTL controller.
//
// Contract (PR-11 brief + PLAN Appendix J):
//   - cache.ttl:"auto" selects the deterministic per-session controller; pinned "5m"/"1h"
//     bypasses it entirely; the wire hint is always exactly "5m" or "1h" in
//     {type:"ephemeral", ttl} shape.
//   - on request: record the gap, count expired 5m entries, bump requests, emit the
//     committed TTL. on usage: diff the CUMULATIVE session totals (session.usage.updated
//     publishes session-row totals — see src/adaptive-ttl.ts evidence block), then decide.
//   - predictive EWMA/p50/p90 step with 10% hysteresis; bounded ski-rental fallback when
//     the prediction is unreliable (a committed 1h is sticky there; only the reliable
//     predictive branch may downgrade); uncapped 1h→5m long-gap fallback; maxSwitches cap
//     on optimization switches only; prefix invalidation stays [UNKNOWN] (zero cost) unless
//     a measured factor is injected.
//   - exactly ONE audit `ttl-decision` event per reached decision point; audit.path:"" is
//     fully inert. The decision never enters the cached prefix.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import plugin, { _testRead } from "../src/dispatch-policy.ts"
import { resolveOptions } from "../src/config.ts"
import {
  ADAPTIVE_TTL_CONSTANTS,
  createAdaptiveTtlController,
  isHighVariance,
  pickCandidate,
  type AdaptiveTtlController,
  type AutoOptions,
  type DecisionDetail,
  type UsageSnapshot,
} from "../src/adaptive-ttl.ts"
import type { AuditEvent } from "../src/audit.ts"

const REPO = path.resolve(import.meta.dir, "..")
const SETUP = JSON.parse(fs.readFileSync(path.join(REPO, "tests", "fixtures", "mandator-setup.json"), "utf8")) as Record<
  string,
  any
>

const DEFAULTS: AutoOptions = {
  minRequests: 3,
  maxSwitches: 2,
  writePremium5m: 1.25,
  writePremium1h: 2.0,
  readDiscount: 0.1,
}

const usage = (cumulative: {
  cost?: number
  input?: number
  output?: number
  read?: number
  write?: number
}): UsageSnapshot => ({
  cost: cumulative.cost ?? 0,
  tokens: {
    input: cumulative.input ?? 0,
    output: cumulative.output ?? 0,
    reasoning: 0,
    cache: { read: cumulative.read ?? 0, write: cumulative.write ?? 0 },
  },
})

type Clock = { at: (ms: number) => void; now: () => number }

function makeClock(start = 0): Clock {
  let value = start
  return { at: (ms) => (value = ms), now: () => value }
}

type Harness = {
  controller: AdaptiveTtlController
  events: AuditEvent[]
  clock: Clock
}

function makeController(auto: Partial<AutoOptions> = {}, seam: { prefixInvalidation?: number } = {}): Harness {
  const clock = makeClock()
  const events: AuditEvent[] = []
  const controller = createAdaptiveTtlController({ ...DEFAULTS, ...auto }, (event) => events.push(event), {
    now: () => clock.now(),
    ...(seam.prefixInvalidation === undefined ? {} : { prefixInvalidation: seam.prefixInvalidation }),
  })
  return { controller, events, clock }
}

function detailOf(event: AuditEvent): DecisionDetail {
  expect(event.rule).toBe("ttl-decision")
  expect(event.tool).toBe("cache")
  return event.detail as DecisionDetail
}

function expectWellTypedDetail(detail: DecisionDetail): void {
  expect(typeof detail.kind).toBe("string")
  expect(["5m", "1h"]).toContain(detail.ttlFrom)
  expect(["5m", "1h"]).toContain(detail.ttlTo)
  expect(Number.isInteger(detail.requests)).toBeTrue()
  expect(detail.prefixInvalidation === "UNKNOWN" || typeof detail.prefixInvalidation === "number").toBeTrue()
  expect(["billed", "constants"]).toContain(detail.prices.source)
  expect(typeof detail.prices.writePremium5m).toBe("number")
  expect(typeof detail.prices.writePremium1h).toBe("number")
  expect(typeof detail.prices.readDiscount).toBe("number")
  expect(detail.prices.calibration === "UNKNOWN" || typeof detail.prices.calibration === "number").toBeTrue()
  if (detail.gaps !== null) {
    expect(Number.isInteger(detail.gaps.count)).toBeTrue()
    for (const value of [detail.gaps.lastMs, detail.gaps.ewma, detail.gaps.p50, detail.gaps.p90]) {
      expect(Number.isFinite(value)).toBeTrue()
    }
  }
  if (detail.prediction !== null) {
    expect(Number.isInteger(detail.prediction.remaining)).toBeTrue()
    expect(detail.prediction.remaining).toBeGreaterThanOrEqual(1)
    expect(typeof detail.prediction.reliable).toBe("boolean")
  }
  if (detail.costs !== null) {
    for (const value of [
      detail.costs.cost5m,
      detail.costs.cost1h,
      detail.costs.invalidation5m,
      detail.costs.invalidation1h,
    ]) {
      expect(Number.isFinite(value)).toBeTrue()
    }
  }
}

// --- plugin integration harness (context hook + that event subscription) ---

type Hook = (event: any) => any

type Feed = {
  subscribe: (options?: { signal?: AbortSignal }) => AsyncIterable<any>
  push: (event: any) => void
  close: () => void
}

function makeFeed(): Feed {
  const queue: any[] = []
  let waiter: (() => void) | null = null
  let closed = false
  const wake = (): void => {
    const resolve = waiter
    waiter = null
    resolve?.()
  }
  return {
    subscribe(options?: { signal?: AbortSignal }) {
      options?.signal?.addEventListener("abort", () => {
        closed = true
        wake()
      })
      return {
        [Symbol.asyncIterator]() {
          return {
            async next(): Promise<IteratorResult<any>> {
              while (queue.length === 0 && !closed) await new Promise<void>((resolve) => (waiter = resolve))
              if (queue.length === 0) return { done: true, value: undefined }
              return { done: false, value: queue.shift() }
            },
            async return(): Promise<IteratorResult<any>> {
              closed = true
              wake()
              return { done: true, value: undefined }
            },
          }
        },
      }
    },
    push(event: any) {
      queue.push(event)
      wake()
    },
    close() {
      closed = true
      wake()
    },
  }
}

function makeCtx(options: unknown): { ctx: any; hooks: Record<string, Hook>; feed: Feed } {
  const hooks: Record<string, Hook> = {}
  const feed = makeFeed()
  const ctx: any = {
    options,
    event: { subscribe: feed.subscribe },
    tool: {
      hook: async (name: string, cb: Hook) => {
        hooks[`tool.${name}`] = cb
      },
      transform: async () => {},
    },
    session: {
      hook: async (name: string, cb: Hook) => {
        hooks[`session.${name}`] = cb
      },
    },
  }
  return { ctx, hooks, feed }
}

const flush = async (ticks = 4): Promise<void> => {
  for (let i = 0; i < ticks; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const CARD = "[runtime] monolith v2 — common card; byte changes start a new cache generation.\n"

function stubCard(): () => void {
  const original = _testRead.fn
  _testRead.fn = (file: string | URL): string => {
    const p = typeof file === "string" ? file : file.pathname
    if (p.endsWith("common-card-v2.txt")) return CARD
    throw new Error(`unexpected monolith read: ${p}`)
  }
  return () => {
    _testRead.fn = original
  }
}

async function contextRequest(hook: Hook, sessionID: string, providerID = "anthropic"): Promise<any[]> {
  const event = { system: [] as any[], sessionID, model: { providerID, id: "claude-test" } }
  await hook(event)
  return event.system
}

const usageEvent = (sessionID: string, cumulative: Parameters<typeof usage>[0]): any => ({
  type: "session.usage.updated",
  data: { sessionID, ...usage(cumulative) },
})

const AUTO_OPTIONS = { monolith: { position: "prepend" }, cache: { ttl: "auto" } }

async function autoHook(options: unknown = AUTO_OPTIONS): Promise<{ hook: Hook; feed: Feed }> {
  const { ctx, hooks, feed } = makeCtx(options)
  await plugin.setup(ctx)
  const hook = hooks["session.context"]
  if (!hook) throw new Error("session.context hook was not registered")
  return { hook, feed }
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")

// ---------------------------------------------------------------------------
// 1. Config: auto accepted; five leaves default/validate; invalid → problem + default;
//    counts 51/12 + parity array.
// ---------------------------------------------------------------------------
describe("1 — cache.ttl:auto and cache.auto.* option contract", () => {
  test("auto resolves with the five documented defaults and zero problems", () => {
    const { resolved, problems } = resolveOptions({ cache: { ttl: "auto" } })
    expect(problems).toEqual([])
    expect(resolved.cache.ttl).toBe("auto")
    expect(resolved.cache.auto).toEqual(DEFAULTS)
    expect(resolved.cache.problems).toEqual([])
  })

  test("invalid leaves record a problem per path and fall back to the default", () => {
    const { resolved, problems } = resolveOptions({
      cache: {
        ttl: "auto",
        auto: { minRequests: 0, maxSwitches: -1, writePremium5m: "x", writePremium1h: 0, readDiscount: -0.1 },
      },
    })
    for (const key of ["minRequests", "maxSwitches", "writePremium5m", "writePremium1h", "readDiscount"]) {
      expect(problems.some((p) => p.includes(`cache.auto.${key}`))).toBeTrue()
    }
    expect(resolved.cache.auto).toEqual(DEFAULTS)
  })

  test("non-object cache.auto records a problem and uses the defaults; unknown leaves warn", () => {
    const { resolved, problems } = resolveOptions({ cache: { ttl: "auto", auto: 7 } })
    expect(problems.some((p) => p.includes("cache.auto"))).toBeTrue()
    expect(resolved.cache.auto).toEqual(DEFAULTS)

    const unknown = resolveOptions({ cache: { ttl: "auto", auto: { nope: 1 } } })
    expect(unknown.problems.some((p) => p.includes('unknown option key "cache.auto.nope"'))).toBeTrue()
  })

  test("count truth: 51 option values in 12 groups, cache grows to 6", () => {
    const groups = Object.keys(SETUP).sort()
    expect(groups).toEqual([
      "audit",
      "cache",
      "caps",
      "dispatch",
      "gates",
      "messages",
      "monolith",
      "paths",
      "primer",
      "profiles",
      "skills",
      "structure",
    ])
    const perGroup = groups.map((group) => {
      const value = SETUP[group] as Record<string, unknown>
      if (group === "cache") return 1 + Object.keys(value.auto as object).length
      if (group !== "profiles") return Object.keys(value).length
      return Object.values(value).reduce((n, section) => n + Object.keys(section as object).length, 0)
    })
    expect(perGroup.reduce((a, b) => a + b, 0)).toBe(51)
    expect(perGroup).toEqual([1, 6, 3, 3, 7, 13, 1, 2, 2, 6, 2, 5])
  })
})

// ---------------------------------------------------------------------------
// 2. Auto hint shape: only 5m/1h, exact {type,ttl}, one first-position part.
// ---------------------------------------------------------------------------
describe("2 — auto hint wire shape", () => {
  test("the controller emits the committed TTL (never auto) and the plugin writes the exact hint", async () => {
    const restore = stubCard()
    try {
      const { hook, feed } = await autoHook()
      const system = await contextRequest(hook, "sess-shape")
      expect(system).toHaveLength(1)
      expect(system[0]).toEqual({ type: "text", text: CARD, cache: { type: "ephemeral", ttl: "5m" } })
      feed.close()
    } finally {
      restore()
    }
  })

  test("controller TTL is always exactly 5m or 1h across a switching history", () => {
    const { controller, clock } = makeController({ minRequests: 1 })
    clock.at(0)
    expect(controller.onRequest("s", "anthropic")).toBe("5m")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))
    clock.at(600_000)
    expect(controller.onRequest("s", "anthropic")).toBe("5m")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))
    expect(controller.peek("s")?.ttl).toBe("1h")
    clock.at(1_200_000)
    const ttl = controller.onRequest("s", "anthropic")
    expect(ttl).toBe("1h")
    expect(["5m", "1h"]).toContain(ttl)
  })
})

// ---------------------------------------------------------------------------
// 3. Pinned 5m/1h bypass: zero controller evaluations, zero decisions, hint = pin.
// ---------------------------------------------------------------------------
describe("3 — pinned TTL bypasses the controller", () => {
  for (const ttl of ["5m", "1h"] as const) {
    test(`pinned ${ttl}: no subscription, no decision events, hint equals the pin`, async () => {
      const restore = stubCard()
      try {
        const { ctx, hooks } = makeCtx({
          monolith: { position: "prepend" },
          cache: { ttl },
          audit: { path: "" },
        })
        let subscribeCalls = 0
        ctx.event.subscribe = () => {
          subscribeCalls += 1
          throw new Error("pinned TTL must not subscribe to usage events")
        }
        await plugin.setup(ctx)
        const system = await contextRequest(hooks["session.context"], `sess-pinned-${ttl}`)
        expect(subscribeCalls).toBe(0)
        expect(system[0].cache).toEqual({ type: "ephemeral", ttl })
      } finally {
        restore()
      }
    })
  }
})

// ---------------------------------------------------------------------------
// 4. append + auto: no hint, no decisions, no subscription (inert).
// ---------------------------------------------------------------------------
describe("4 — auto is inert with monolith.position:append", () => {
  test("append + auto neither subscribes nor injects a cache hint", async () => {
    const { ctx, hooks } = makeCtx({ cache: { ttl: "auto" } })
    let subscribeCalls = 0
    ctx.event.subscribe = () => {
      subscribeCalls += 1
      throw new Error("append mode must not subscribe to usage events")
    }
    await plugin.setup(ctx)
    const system = await contextRequest(hooks["session.context"], "sess-append-auto")
    expect(subscribeCalls).toBe(0)
    expect(system).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 5. Predictive choice: 1h wins beyond hysteresis → switch; within margin → stay.
// ---------------------------------------------------------------------------
describe("5 — predictive choice and 10% hysteresis", () => {
  test("a history whose 1h cost is >10% lower switches to 1h", () => {
    const { controller, events, clock } = makeController({ minRequests: 1 })
    clock.at(0)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))
    clock.at(600_000)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))
    const last = detailOf(events[events.length - 1]!)
    expect(last.kind).toBe("switch")
    expect(last.ttlTo).toBe("1h")
    expect(last.prediction).not.toBeNull()
    expect(last.costs).not.toBeNull()
    expect(last.costs!.cost1h).toBeLessThan(last.costs!.cost5m * 0.9)
    expectWellTypedDetail(last)
  })

  test("the pure comparison stays put inside the 10% margin and switches outside it", () => {
    expect(pickCandidate("5m", 1.0, 0.95)).toBe("5m") // 1h only 5% better → no flap
    expect(pickCandidate("5m", 1.0, 0.9)).toBe("5m") // exactly 10% → not strictly beyond
    expect(pickCandidate("5m", 1.0, 0.89)).toBe("1h")
    expect(pickCandidate("1h", 0.95, 1.0)).toBe("1h")
    expect(pickCandidate("1h", 0.89, 1.0)).toBe("5m")
  })

  test("equal predicted costs keep the committed TTL", () => {
    const { controller, events, clock } = makeController({ minRequests: 1 })
    clock.at(0)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))
    clock.at(100_000)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))
    const last = detailOf(events[events.length - 1]!)
    expect(last.kind).toBe("stay")
    expect(last.ttlTo).toBe("5m")
  })
})

// ---------------------------------------------------------------------------
// 6. Ski-rental: accrual across expired 5m gaps; switch once at the premium; reset;
//    sticky 1h while a post-switch prediction is unreliable (PR-11 review 🟠1 ruling).
// ---------------------------------------------------------------------------
describe("6 — bounded ski-rental fallback", () => {
  test("accrues expired 5m gaps and switches to 1h once the premium is reached", () => {
    const { controller, events, clock } = makeController()
    clock.at(0)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))

    clock.at(400_000) // gap 400000 > 300000 → rewrite #1
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))
    expect(detailOf(events[events.length - 1]!).kind).toBe("warmup")

    clock.at(800_000) // gap 400000 → rewrite #2; 2 × 1.15 >= 0.75 → switch
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.03, input: 300, read: 30, write: 15 }))
    const decision = detailOf(events[events.length - 1]!)
    expect(decision.kind).toBe("switch")
    expect(decision.ttlTo).toBe("1h")
    expect(decision.prediction?.reliable).toBeFalse()

    const state = controller.peek("s")!
    expect(state.ttl).toBe("1h")
    expect(state.cumulative5mRewrites).toBe(0) // a switch to 1h resets the accrual
    expect(state.switches).toBe(1)

    clock.at(900_000) // [400k,400k,100k] is low-variance → reliable → predictive stay
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.04, input: 400, read: 40, write: 20 }))
    const post = detailOf(events[events.length - 1]!)
    expect(post.kind).toBe("stay")
    expect(post.prediction?.reliable).toBeTrue()
    expect(post.ttlTo).toBe("1h")
    expect(controller.peek("s")!.ttl).toBe("1h")
  })

  test("a committed 1h stays 1h on a post-switch usage event with high-variance gaps", () => {
    const { controller, events, clock } = makeController() // minRequests 3, maxSwitches 2
    clock.at(0)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))

    clock.at(10_000)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))

    clock.at(4_010_000) // 4M gap → rewrite #1; [10k,4M] is high-variance → ski-rental switch
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.03, input: 300, read: 30, write: 15 }))
    const switched = detailOf(events[events.length - 1]!)
    expect(switched.kind).toBe("switch")
    expect(switched.ttlTo).toBe("1h")
    expect(switched.prediction?.reliable).toBeFalse()
    expect(controller.peek("s")!.switches).toBe(1)

    clock.at(4_020_000) // [10k,4M,10k] stays high-variance → unreliable, committed TTL is 1h
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.04, input: 400, read: 40, write: 20 }))
    const stayed = detailOf(events[events.length - 1]!)
    expect(stayed.kind).toBe("stay")
    expect(stayed.ttlFrom).toBe("1h")
    expect(stayed.ttlTo).toBe("1h")
    expect(stayed.prediction?.reliable).toBeFalse()

    const state = controller.peek("s")!
    expect(state.ttl).toBe("1h")
    expect(state.switches).toBe(1) // no additional optimization switch consumed
    expect(state.cumulative5mRewrites).toBe(0)
  })

  test("high variance is detected by the documented population-stdev predicate", () => {
    expect(isHighVariance([100, 100])).toBeFalse()
    expect(isHighVariance([100, 100, 10_000])).toBeTrue()
    expect(isHighVariance([100])).toBeFalse() // too few samples to call it
    expect(ADAPTIVE_TTL_CONSTANTS.FIVE_MINUTES_MS).toBe(300_000)
    expect(ADAPTIVE_TTL_CONSTANTS.ONE_HOUR_MS).toBe(3_600_000)
    expect(ADAPTIVE_TTL_CONSTANTS.EWMA_ALPHA).toBe(0.4)
    expect(ADAPTIVE_TTL_CONSTANTS.HORIZON).toBe(5)
    expect(ADAPTIVE_TTL_CONSTANTS.HYSTERESIS).toBe(0.1)
  })
})

// ---------------------------------------------------------------------------
// 7. Uncapped 1h→5m long-gap fallback at >=3600000 ms, logged, no cap increment.
// ---------------------------------------------------------------------------
describe("7 — long-gap fallback is uncapped", () => {
  test("a >=1h gap falls back to 5m even when maxSwitches is already exhausted", () => {
    const { controller, events, clock } = makeController({ minRequests: 3, maxSwitches: 1 })
    clock.at(0)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))

    clock.at(400_000)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))

    clock.at(800_000)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.03, input: 300, read: 30, write: 15 }))
    expect(controller.peek("s")!.switches).toBe(1) // cap exhausted

    clock.at(800_000 + 3_600_000)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.04, input: 400, read: 40, write: 20 }))
    const decision = detailOf(events[events.length - 1]!)
    expect(decision.kind).toBe("long-gap-fallback")
    expect(decision.ttlTo).toBe("5m")
    const state = controller.peek("s")!
    expect(state.ttl).toBe("5m")
    expect(state.switches).toBe(1) // not incremented
    expect(state.cumulative5mRewrites).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 8. maxSwitches cap blocks optimization switches only; logged as cap.
//    A reliable prediction is the only path that may downgrade 1h→5m.
// ---------------------------------------------------------------------------
describe("8 — maxSwitches cap", () => {
  const driveOneHourThenPredictiveDowngrade = (maxSwitches: number) => {
    const harness = makeController({ minRequests: 3, maxSwitches })
    const { controller, events, clock } = harness

    clock.at(0)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))

    clock.at(4_000_000) // 4M gap at 5m → rewrite #1
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))

    clock.at(8_000_000) // 4M gap → rewrite #2; unreliable ski-rental switches to 1h
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.03, input: 300, read: 30, write: 15 }))
    expect(controller.peek("s")!.ttl).toBe("1h")
    expect(controller.peek("s")!.switches).toBe(1)

    // A 3.5M gap is BELOW the 1h long-gap fallback, and [4M,4M,3.5M] is low-variance,
    // so the prediction is reliable; predicted > 3.6M prices 1h at its write premium and
    // the predictive branch proposes 5m — an optimization downgrade subject to the cap.
    clock.at(11_500_000)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.04, input: 400, read: 40, write: 20 }))
    return { controller, decision: detailOf(events[events.length - 1]!) }
  }

  test("a reliable predictive downgrade at the cap logs cap and keeps 1h", () => {
    const { controller, decision } = driveOneHourThenPredictiveDowngrade(1)
    expect(decision.kind).toBe("cap")
    expect(decision.ttlFrom).toBe("1h")
    expect(decision.ttlTo).toBe("5m")
    expect(decision.prediction?.reliable).toBeTrue()

    const state = controller.peek("s")!
    expect(state.ttl).toBe("1h")
    expect(state.switches).toBe(1)
  })

  test("the same reliable downgrade commits when an optimization switch remains", () => {
    const { controller, decision } = driveOneHourThenPredictiveDowngrade(2)
    expect(decision.kind).toBe("switch")
    expect(decision.ttlFrom).toBe("1h")
    expect(decision.ttlTo).toBe("5m")
    expect(decision.prediction?.reliable).toBeTrue()

    const state = controller.peek("s")!
    expect(state.ttl).toBe("5m")
    expect(state.switches).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// 9. Billed calibration + cumulative usage semantics.
// ---------------------------------------------------------------------------
describe("9 — billed usage surface", () => {
  test("cumulative session totals are diffed into per-response reads/writes", () => {
    const { controller, clock } = makeController({ minRequests: 1 })
    clock.at(0)
    controller.onRequest("s", "anthropic")
    controller.onUsage("s", usage({ cost: 0.10, input: 1_000, read: 100, write: 50 }))
    controller.onUsage("s", usage({ cost: 0.18, input: 1_800, read: 180, write: 70 }))
    const state = controller.peek("s")!
    expect(state.reads).toEqual([100, 80])
    expect(state.writes).toEqual([50, 20])
  })

  test("nonzero billed usage records the measured source; zero usage records constants + [UNKNOWN]", () => {
    const billed = makeController({ minRequests: 1 })
    billed.clock.at(0)
    billed.controller.onRequest("s", "anthropic")
    billed.controller.onUsage("s", usage({ cost: 0.10, input: 1_000, read: 100, write: 50 }))
    const billedDetail = detailOf(billed.events[billed.events.length - 1]!)
    expect(billedDetail.prices.source).toBe("billed")
    expect(typeof billedDetail.prices.calibration).toBe("number")

    const constants = makeController({ minRequests: 1 })
    constants.clock.at(0)
    constants.controller.onRequest("s", "anthropic")
    constants.controller.onUsage("s", usage({}))
    const constantsDetail = detailOf(constants.events[constants.events.length - 1]!)
    expect(constantsDetail.prices.source).toBe("constants")
    expect(constantsDetail.prices.calibration).toBe("UNKNOWN")
  })
})

// ---------------------------------------------------------------------------
// 10. Provider-managed (openai*): log-only, TTL stays 5m, no control claim.
// ---------------------------------------------------------------------------
describe("10 — provider-managed sessions", () => {
  test("openai* logs provider-managed and never switches, even across expired 5m gaps", () => {
    const { controller, events, clock } = makeController({ minRequests: 1 })
    clock.at(0)
    controller.onRequest("s", "openai")
    controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))
    clock.at(600_000)
    controller.onRequest("s", "openai")
    controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))
    clock.at(1_200_000)
    controller.onRequest("s", "openai")
    controller.onUsage("s", usage({ cost: 0.03, input: 300, read: 30, write: 15 }))

    const kinds = events.map((event) => detailOf(event).kind)
    expect(kinds).toEqual(["provider-managed", "provider-managed", "provider-managed"])
    const state = controller.peek("s")!
    expect(state.ttl).toBe("5m")
    expect(state.switches).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 11. Prefix-invalidation cost path: injected factor changes the choice; default zero.
// ---------------------------------------------------------------------------
describe("11 — prefix invalidation cost path", () => {
  const drive = (harness: Harness): DecisionDetail => {
    harness.clock.at(0)
    harness.controller.onRequest("s", "anthropic")
    harness.controller.onUsage("s", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))
    harness.clock.at(600_000)
    harness.controller.onRequest("s", "anthropic")
    harness.controller.onUsage("s", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))
    return detailOf(harness.events[harness.events.length - 1]!)
  }

  test("default [UNKNOWN] prices zero invalidation and logs the marker", () => {
    const detail = drive(makeController({ minRequests: 1 }))
    expect(detail.kind).toBe("switch")
    expect(detail.prefixInvalidation).toBe("UNKNOWN")
    expect(detail.costs!.invalidation5m).toBe(0)
    expect(detail.costs!.invalidation1h).toBe(0)
  })

  test("an injected measured factor is priced into the candidate and blocks the switch", () => {
    const detail = drive(makeController({ minRequests: 1 }, { prefixInvalidation: 10 }))
    expect(detail.kind).toBe("stay")
    expect(detail.ttlTo).toBe("5m")
    expect(detail.prefixInvalidation).toBe(10)
    expect(detail.costs!.invalidation1h).toBe(10)
    expect(detail.costs!.invalidation5m).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 12. No decision text in the prefix: monolith bytes/hash and part count unchanged.
// ---------------------------------------------------------------------------
describe("12 — decisions never touch the cached prefix", () => {
  test("monolith bytes and sha256 are identical before/after a decision sequence", async () => {
    const restore = stubCard()
    try {
      const { hook, feed } = await autoHook({ monolith: { position: "prepend" }, cache: { ttl: "auto", auto: { minRequests: 1 } } })
      const first = await contextRequest(hook, "sess-prefix")
      const before = first[0].text as string
      const beforeSha = sha256(before)
      const beforeCount = first.length

      feed.push(usageEvent("sess-prefix", { cost: 0.01, input: 100, read: 10, write: 5 }))
      feed.push(usageEvent("sess-prefix", { cost: 0.02, input: 200, read: 20, write: 10 }))
      await flush()

      const second = await contextRequest(hook, "sess-prefix")
      expect(second).toHaveLength(beforeCount)
      expect(second[0].text).toBe(before)
      expect(sha256(second[0].text)).toBe(beforeSha)
      feed.close()
    } finally {
      restore()
    }
  })
})

// ---------------------------------------------------------------------------
// 13. Session isolation.
// ---------------------------------------------------------------------------
describe("13 — per-session state isolation", () => {
  test("two interleaved sessions keep independent gaps, TTLs, and switch counts", () => {
    const { controller, clock } = makeController({ minRequests: 1 })
    clock.at(0)
    controller.onRequest("a", "anthropic")
    controller.onRequest("b", "anthropic")
    controller.onUsage("a", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))
    controller.onUsage("b", usage({ cost: 0.01, input: 100, read: 10, write: 5 }))

    clock.at(600_000)
    controller.onRequest("a", "anthropic")
    controller.onUsage("a", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))

    clock.at(300_000)
    controller.onRequest("b", "anthropic")
    controller.onUsage("b", usage({ cost: 0.02, input: 200, read: 20, write: 10 }))

    expect(controller.peek("a")!.ttl).toBe("1h")
    expect(controller.peek("b")!.ttl).toBe("5m")
    expect(controller.peek("a")!.switches).toBe(1)
    expect(controller.peek("b")!.switches).toBe(0)
    expect(controller.peek("a")!.gaps).toEqual([600_000])
    expect(controller.peek("b")!.gaps).toEqual([300_000])
  })
})

// ---------------------------------------------------------------------------
// 14. Audit: exactly one ttl-decision per reached point; well-typed; off → nothing.
// ---------------------------------------------------------------------------
describe("14 — ttl-decision audit events", () => {
  test("one well-typed event per decision; no duplicate, no event for audit-off", async () => {
    const dir = fs.mkdtempSync("/tmp/opencode/pr11-audit-")
    const file = path.join(dir, "audit.jsonl")
    const restore = stubCard()
    try {
      const { hook, feed } = await autoHook({
        monolith: { position: "prepend" },
        cache: { ttl: "auto" },
        audit: { path: file },
      })
      await contextRequest(hook, "sess-audit")
      feed.push(usageEvent("sess-audit", { cost: 0.01, input: 100, read: 10, write: 5 }))
      await flush()
      await contextRequest(hook, "sess-audit")
      feed.push(usageEvent("sess-audit", { cost: 0.02, input: 200, read: 20, write: 10 }))
      await flush()
      await contextRequest(hook, "sess-audit")
      feed.push(usageEvent("sess-audit", { cost: 0.03, input: 300, read: 30, write: 15 }))
      await flush()

      let rows: any[] = []
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (fs.existsSync(file)) {
          rows = fs
            .readFileSync(file, "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line))
        }
        if (rows.length >= 3) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(rows).toHaveLength(3) // warmup, warmup, stay — exactly one per reached point
      for (const row of rows) {
        expect(row.rule).toBe("ttl-decision")
        expect(row.tool).toBe("cache")
        expect(row.sid).toBe("sess-audit")
        expect(typeof row.ts).toBe("string")
        expect(typeof row.pluginVersion).toBe("string")
        expect(typeof row.monolithVersion).toBe("string")
        expectWellTypedDetail(row.detail as DecisionDetail)
        expect(row.detail).not.toHaveProperty("prompt")
        expect(row.detail).not.toHaveProperty("brief")
        expect(row.detail).not.toHaveProperty("system")
      }
      feed.close()

      // audit.path:"" → no logger and no file at all (PR-10 semantics unchanged).
      const offFile = path.join(dir, "off.jsonl")
      const off = await autoHook({ monolith: { position: "prepend" }, cache: { ttl: "auto" }, audit: { path: "" } })
      await contextRequest(off.hook, "sess-audit-off")
      off.feed.push(usageEvent("sess-audit-off", { cost: 0.01, input: 100, read: 10, write: 5 }))
      await flush()
      expect(fs.existsSync(offFile)).toBeFalse()
      off.feed.close()
    } finally {
      restore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

// ---------------------------------------------------------------------------
// 15. Bounded gap history (R3): the controller keeps only the latest 512 gaps.
// ---------------------------------------------------------------------------
describe("15 — bounded gap history", () => {
  test("620 requests retain exactly the latest 512 gaps", () => {
    const { controller, clock } = makeController()
    clock.at(0)
    controller.onRequest("s", "anthropic")
    const pushed: number[] = []
    let at = 0
    for (let i = 1; i < 620; i += 1) {
      const gap = 1_000 + i
      at += gap
      clock.at(at)
      controller.onRequest("s", "anthropic")
      pushed.push(gap)
    }
    const state = controller.peek("s")!
    expect(pushed).toHaveLength(619)
    expect(state.gaps).toHaveLength(ADAPTIVE_TTL_CONSTANTS.GAP_HISTORY_LIMIT)
    expect(state.gaps).toHaveLength(512)
    expect(state.gaps).toEqual(pushed.slice(-512))
  })

  test("513 requests retain all 512 gaps without dropping any", () => {
    const { controller, clock } = makeController()
    clock.at(0)
    controller.onRequest("s", "anthropic")
    const pushed: number[] = []
    let at = 0
    for (let i = 1; i < 513; i += 1) {
      const gap = 1_000 + i
      at += gap
      clock.at(at)
      controller.onRequest("s", "anthropic")
      pushed.push(gap)
    }
    const state = controller.peek("s")!
    expect(pushed).toHaveLength(512)
    expect(state.gaps).toHaveLength(512)
    expect(state.gaps).toEqual(pushed)
  })

  test("a session at or below the limit keeps its full history", () => {
    const { controller, clock } = makeController()
    clock.at(0)
    controller.onRequest("s", "anthropic")
    const pushed: number[] = []
    let at = 0
    for (let i = 1; i < 512; i += 1) {
      const gap = 2_000 + i
      at += gap
      clock.at(at)
      controller.onRequest("s", "anthropic")
      pushed.push(gap)
    }
    const state = controller.peek("s")!
    expect(pushed).toHaveLength(511)
    expect(state.gaps).toHaveLength(pushed.length)
    expect(state.gaps).toEqual(pushed)
  })

  test("the cap leaves the request and expired-5m rewrite counters intact", () => {
    const { controller, clock } = makeController()
    clock.at(0)
    controller.onRequest("s", "anthropic")
    for (let i = 1; i < 620; i += 1) {
      clock.at(i * 400_000)
      controller.onRequest("s", "anthropic")
    }
    const state = controller.peek("s")!
    expect(state.requests).toBe(620)
    expect(state.cumulative5mRewrites).toBe(619)
    expect(state.gaps).toHaveLength(ADAPTIVE_TTL_CONSTANTS.GAP_HISTORY_LIMIT)
  })
})
