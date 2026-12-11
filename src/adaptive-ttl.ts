// src/adaptive-ttl.ts — P1-7 (PR-11) deterministic per-session adaptive cache TTL.
//
// Scope: this module owns ONLY the cache.ttl:"auto" controller. It never touches
// event.system, the monolith strings, or any deny path; decisions surface exclusively
// through the optional audit logger (`ttl-decision`). A pinned "5m"/"1h" in
// src/config.ts bypasses this module entirely.
//
// Usage surface (verified, not assumed): the host publishes `session.usage.updated`
// with `{sessionID, cost, tokens:{input,output,reasoning,cache:{read,write}}}`. Those
// figures are the SESSION'S CUMULATIVE totals, not the per-response delta:
//   - `@opencode/schema` `UsageUpdated` carries cost/tokens only (no delta flag);
//   - the host projector adds each completed step's usage to the session row
//     (`SessionTable.cost + value.cost`, same for every token column) and then publishes
//     the freshly selected session-row totals after Step.Ended / Step.Failed /
//     UsageRecorded (opencode source, packages/core/src/session/projector.ts,
//     `applyUsage` and `publishSessionUsage`, v2.4.4 checkout matching the v2.5.0
//     install's event contract);
//   - the client stores the payload by ASSIGNMENT (`setStore(... {cost,tokens})`), which
//     only makes sense for cumulative totals (`@opencode/client`
//     dist/chunks/contract-m77rqa4a.js "session.usage.updated").
// This controller therefore keeps the last cumulative snapshot per session and diffs
// successive values into per-response reads/writes. Negative deltas (a reset/fork that
// reuses an id) clamp to zero and rebaseline. A unit test drives cumulative snapshots.
//
// Prefix invalidation stays [UNKNOWN]: PR-9's probe-ttl-prefix.sh could not measure the
// real-provider one-time rewrite fraction. The production default therefore prices
// invalidation at ZERO and every event carries prefixInvalidation:"UNKNOWN". The cost
// path still exists and is testable: an injected measured factor is priced into the
// candidate that would change the TTL.
//
// Billed calibration: `session.usage.updated` reports aggregate cost and token counts,
// which cannot identify the three per-token price ratios independently. The measured
// path therefore records `prices.source:"billed"` and a measured cost-per-token
// calibration figure; the configured premiums/discount remain the cost assumptions.
// With no nonzero billed figures the event records `source:"constants"` and
// `calibration:"UNKNOWN"`. No usage value is ever fabricated.
import { AUDIT_RULES, type AuditEvent } from "./audit.ts"

export type Ttl = "5m" | "1h"

export type AutoOptions = {
  minRequests: number
  maxSwitches: number
  writePremium5m: number
  writePremium1h: number
  readDiscount: number
}

export type UsageSnapshot = {
  cost: number
  tokens: {
    input: number
    output: number
    reasoning: number
    cache: { read: number; write: number }
  }
}

export type DecisionKind = "provider-managed" | "warmup" | "long-gap-fallback" | "cap" | "switch" | "stay"

export type GapSummary = { count: number; lastMs: number; ewma: number; p50: number; p90: number }
export type Prediction = { remaining: number; reliable: boolean }
export type CostSummary = {
  cost5m: number
  cost1h: number
  invalidation5m: number
  invalidation1h: number
}
export type PriceSummary = {
  source: "billed" | "constants"
  writePremium5m: number
  writePremium1h: number
  readDiscount: number
  calibration: "UNKNOWN" | number
}

// Documented `ttl-decision` detail schema (docs/RULES.md §7). Every field is a scalar or
// a bounded record; no prompt/brief/file/env/secret text can ever enter it.
export type DecisionDetail = {
  kind: DecisionKind
  ttlFrom: Ttl
  ttlTo: Ttl
  requests: number
  gaps: GapSummary | null
  prediction: Prediction | null
  costs: CostSummary | null
  prices: PriceSummary
  prefixInvalidation: "UNKNOWN" | number
}

export type SessionSnapshot = {
  ttl: Ttl
  switches: number
  cumulative5mRewrites: number
  requests: number
  gaps: number[]
  reads: number[]
  writes: number[]
  prefixInvalidation: "UNKNOWN" | number
}

// Fixed constants from PLAN Appendix J — code constants, deliberately not options.
export const ADAPTIVE_TTL_CONSTANTS = {
  FIVE_MINUTES_MS: 300_000,
  ONE_HOUR_MS: 3_600_000,
  EWMA_ALPHA: 0.4,
  HORIZON: 5,
  GAP_HISTORY_LIMIT: 512,
  HYSTERESIS: 0.1,
} as const

export type ControllerSeam = {
  /** Test seam: deterministic clock. Production uses Date.now(). */
  now?: () => number
  /** Test seam: a measured prefix-invalidation fraction (production stays "UNKNOWN"). */
  prefixInvalidation?: number
}

export type AdaptiveTtlController = {
  /** Request path: record the gap/request and return the committed wire TTL. */
  onRequest: (sessionID: string | undefined, providerID: string | undefined) => Ttl
  /** Response path: consume one CUMULATIVE session.usage.updated payload and decide. */
  onUsage: (sessionID: string | undefined, usage: UsageSnapshot) => void
  /** Test/diagnostic view of one session's state (never used by production decisions). */
  peek: (sessionID: string) => SessionSnapshot | undefined
}

type SessionState = SessionSnapshot & {
  lastTs: number
  lastUsage: UsageSnapshot | null
  providerID: string
}

const BASE: Ttl = "5m"

const isProviderManaged = (providerID: string): boolean => providerID.toLowerCase().startsWith("openai")

// Population standard deviation > 50% of the mean, over at least two gaps. The
// two-sample minimum keeps a single observation from being called "high variance";
// PLAN Appendix J leaves the exact predicate to the implementation, so this module
// documents it here and tests it directly.
export function isHighVariance(gaps: readonly number[]): boolean {
  if (gaps.length < 2) return false
  const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length
  if (mean === 0) return false
  const variance = gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length
  return Math.sqrt(variance) > 0.5 * mean
}

// EWMA seeded with the first gap: e0 = g0, e_i = alpha*g_i + (1-alpha)*e_{i-1}.
export function ewma(gaps: readonly number[], alpha: number = ADAPTIVE_TTL_CONSTANTS.EWMA_ALPHA): number {
  if (gaps.length === 0) return 0
  let value = gaps[0]!
  for (let i = 1; i < gaps.length; i += 1) value = alpha * gaps[i]! + (1 - alpha) * value
  return value
}

// Linear-interpolation percentile (the same definition for p50 and p90).
export function percentile(gaps: readonly number[], p: number): number {
  if (gaps.length === 0) return 0
  const sorted = [...gaps].sort((a, b) => a - b)
  if (sorted.length === 1) return sorted[0]!
  const rank = (p / 100) * (sorted.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  const frac = rank - lo
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * frac
}

// Appendix J candidate choice: only a >10% improvement may change the TTL, so a cost
// difference inside the margin never flaps.
export function pickCandidate(
  current: Ttl,
  cost5m: number,
  cost1h: number,
  hysteresis: number = ADAPTIVE_TTL_CONSTANTS.HYSTERESIS,
): Ttl {
  if (current !== "5m" && cost5m < cost1h * (1 - hysteresis)) return "5m"
  if (current !== "1h" && cost1h < cost5m * (1 - hysteresis)) return "1h"
  return current
}

const emptyUsage = (): UsageSnapshot => ({
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
})

const delta = (next: number, previous: number): number => Math.max(0, next - previous)

const totalTokens = (usage: UsageSnapshot): number =>
  usage.tokens.input + usage.tokens.output + usage.tokens.reasoning + usage.tokens.cache.read + usage.tokens.cache.write

export function createAdaptiveTtlController(
  auto: AutoOptions,
  audit: ((event: AuditEvent) => void) | null,
  seam: ControllerSeam = {},
): AdaptiveTtlController {
  const now = seam.now ?? (() => Date.now())
  const sessions = new Map<string, SessionState>()

  const ensure = (sessionID: string | undefined): SessionState | null => {
    if (sessionID === undefined || sessionID === "") return null
    let state = sessions.get(sessionID)
    if (state === undefined) {
      state = {
        ttl: BASE,
        switches: 0,
        cumulative5mRewrites: 0,
        requests: 0,
        gaps: [],
        reads: [],
        writes: [],
        prefixInvalidation: seam.prefixInvalidation ?? "UNKNOWN",
        lastTs: 0,
        lastUsage: null,
        providerID: "",
      }
      sessions.set(sessionID, state)
    }
    return state
  }

  const invalidationFactor = (state: SessionState): number =>
    typeof state.prefixInvalidation === "number" ? state.prefixInvalidation : 0

  const pricesFor = (state: SessionState): PriceSummary => {
    const last = state.lastUsage
    const billed = last !== null && (last.cost > 0 || totalTokens(last) > 0)
    const tokens = last === null ? 0 : totalTokens(last)
    return {
      source: billed ? "billed" : "constants",
      writePremium5m: auto.writePremium5m,
      writePremium1h: auto.writePremium1h,
      readDiscount: auto.readDiscount,
      calibration: billed && tokens > 0 && last !== null ? last.cost / tokens : "UNKNOWN",
    }
  }

  const gapsSummary = (state: SessionState): GapSummary | null => {
    if (state.gaps.length === 0) return null
    return {
      count: state.gaps.length,
      lastMs: state.gaps[state.gaps.length - 1]!,
      ewma: ewma(state.gaps),
      p50: percentile(state.gaps, 50),
      p90: percentile(state.gaps, 90),
    }
  }

  const emit = (
    sessionID: string,
    kind: DecisionKind,
    ttlFrom: Ttl,
    ttlTo: Ttl,
    state: SessionState,
    gaps: GapSummary | null,
    prediction: Prediction | null,
    costs: CostSummary | null,
  ): void => {
    if (audit === null) return
    const detail: DecisionDetail = {
      kind,
      ttlFrom,
      ttlTo,
      requests: state.requests,
      gaps,
      prediction,
      costs,
      prices: pricesFor(state),
      prefixInvalidation: state.prefixInvalidation,
    }
    audit({ sessionID, tool: "cache", rule: AUDIT_RULES.ttlDecision, detail: { ...detail } })
  }

  const recordUsage = (state: SessionState, usage: UsageSnapshot): void => {
    const previous = state.lastUsage ?? emptyUsage()
    state.reads.push(delta(usage.tokens.cache.read, previous.tokens.cache.read))
    state.writes.push(delta(usage.tokens.cache.write, previous.tokens.cache.write))
    state.lastUsage = usage
  }

  const onRequest = (sessionID: string | undefined, providerID: string | undefined): Ttl => {
    const state = ensure(sessionID)
    if (state === null) return BASE
    if (typeof providerID === "string" && providerID !== "") state.providerID = providerID
    const timestamp = now()
    if (state.requests > 0) {
      const gap = timestamp - state.lastTs
      state.gaps.push(gap)
      if (state.gaps.length > ADAPTIVE_TTL_CONSTANTS.GAP_HISTORY_LIMIT) state.gaps.shift()
      if (state.ttl === "5m" && gap > ADAPTIVE_TTL_CONSTANTS.FIVE_MINUTES_MS) {
        state.cumulative5mRewrites += 1
      }
    }
    state.lastTs = timestamp
    state.requests += 1
    return state.ttl
  }

  const onUsage = (sessionID: string | undefined, usage: UsageSnapshot): void => {
    const state = ensure(sessionID)
    if (state === null) return
    recordUsage(state, usage)
    const id = sessionID!
    const ttlFrom = state.ttl
    const gaps = gapsSummary(state)

    // 1. Provider-managed TTL (OpenAI Responses): measure/log only, never control.
    if (isProviderManaged(state.providerID)) {
      state.ttl = BASE
      emit(id, "provider-managed", ttlFrom, state.ttl, state, gaps, null, null)
      return
    }

    // 2. Warm-up: not enough observed requests to judge anything yet.
    if (state.requests < auto.minRequests) {
      emit(id, "warmup", ttlFrom, state.ttl, state, gaps, null, null)
      return
    }

    // 3. Prices are resolved inside emit() from the just-recorded billed snapshot.
    // 4. Long-gap fallback: an expired 1h prefix rewrites anyway; always allowed,
    //    before the cap and without counting a switch.
    const lastGap = state.gaps.length === 0 ? undefined : state.gaps[state.gaps.length - 1]!
    if (state.ttl === "1h" && lastGap !== undefined && lastGap >= ADAPTIVE_TTL_CONSTANTS.ONE_HOUR_MS) {
      state.ttl = BASE
      state.cumulative5mRewrites = 0
      emit(id, "long-gap-fallback", ttlFrom, state.ttl, state, gaps, null, null)
      return
    }

    // 5. Predictive step. P (the base input price) cancels, so P = 1.
    const predicted = (ewma(state.gaps) + percentile(state.gaps, 50) + percentile(state.gaps, 90)) / 3
    const remaining = Math.max(1, ADAPTIVE_TTL_CONSTANTS.HORIZON - state.requests)
    const cost5m =
      remaining *
      (predicted <= ADAPTIVE_TTL_CONSTANTS.FIVE_MINUTES_MS ? auto.readDiscount : auto.writePremium5m)
    const cost1h =
      remaining * (predicted <= ADAPTIVE_TTL_CONSTANTS.ONE_HOUR_MS ? auto.readDiscount : auto.writePremium1h)
    const invalidation5m = state.ttl === "5m" ? 0 : invalidationFactor(state)
    const invalidation1h = state.ttl === "1h" ? 0 : invalidationFactor(state)
    const reliable = state.gaps.length >= auto.minRequests && !isHighVariance(state.gaps)
    let candidate = pickCandidate(state.ttl, cost5m + invalidation5m, cost1h + invalidation1h)

    // 6. Robust ski-rental fallback whenever the prediction is unreliable. A committed
    //    1h is sticky here (PR-11 review 🟠1 owner ruling): the fallback may upgrade
    //    5m→1h, but only the reliable predictive branch may downgrade 1h→5m. Without
    //    this, a switch resets the accrual and the next high-variance event immediately
    //    reverses it, permanently exhausting maxSwitches in the regime ski-rental serves.
    if (!reliable) {
      if (state.ttl === "1h") {
        candidate = "1h"
      } else {
        const rewrite5m = auto.writePremium5m - auto.readDiscount
        const premium1h = auto.writePremium1h - auto.writePremium5m
        candidate = state.cumulative5mRewrites * rewrite5m >= premium1h ? "1h" : "5m"
      }
    }

    const prediction: Prediction = { remaining, reliable }
    const costs: CostSummary = { cost5m, cost1h, invalidation5m, invalidation1h }

    // 7. Cap and commit: the cap covers optimization switches only.
    if (candidate !== state.ttl) {
      if (state.switches >= auto.maxSwitches) {
        emit(id, "cap", ttlFrom, candidate, state, gaps, prediction, costs)
        return
      }
      state.ttl = candidate
      state.switches += 1
      if (candidate === "1h") state.cumulative5mRewrites = 0
      emit(id, "switch", ttlFrom, state.ttl, state, gaps, prediction, costs)
      return
    }
    emit(id, "stay", ttlFrom, state.ttl, state, gaps, prediction, costs)
  }

  const peek = (sessionID: string): SessionSnapshot | undefined => {
    const state = sessions.get(sessionID)
    if (state === undefined) return undefined
    return {
      ttl: state.ttl,
      switches: state.switches,
      cumulative5mRewrites: state.cumulative5mRewrites,
      requests: state.requests,
      gaps: [...state.gaps],
      reads: [...state.reads],
      writes: [...state.writes],
      prefixInvalidation: state.prefixInvalidation,
    }
  }

  return { onRequest, onUsage, peek }
}
