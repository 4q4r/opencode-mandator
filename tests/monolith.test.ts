// tests/monolith.test.ts — P1-1 (PR-7) monolith assembly contract.
//
// Covers the frozen v2 artifacts, A0 append parity, A1 common-card-only, the A2
// orchestrator composition (card/skills/memory/template), cache hints, profile
// degradation (common card only + trailing problem), determinism/no duplicate parts,
// and the per-session leaf-monolith selection (P1-2 keeps leaf bytes out of orchestrator sessions). The "capture" test drives the real plugin context
// hook with a standalone v2.3.2-style event — the PR's live-probe substitute.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin, { _testReaddir, _testRead } from "../src/dispatch-policy.ts"
import { MONOLITH_SHA256, MONOLITH_VERSION, PLUGIN_VERSION } from "../src/version.ts"
import { resolveOptions } from "../src/config.ts"

const REPO = path.resolve(import.meta.dir, "..")
const CARD_FILE = path.join(REPO, "gate-card", "common-card-v2.txt")
const ORCH_FILE = path.join(REPO, "gate-card", "orchestrator-profile-v2.txt")
const LEAF_FILE = path.join(REPO, "gate-card", "leaf-profile-v2.txt")
const TEMPLATE_FILE = path.join(REPO, "gate-card", "brief-template-v2.txt")
const BRIEFS_FILE = path.join(REPO, "docs", "BRIEFS.md")

const read = (file: string): string => readFileSync(file, "utf8")
const CARD = read(CARD_FILE)
const ORCH = read(ORCH_FILE)
const LEAF = read(LEAF_FILE)
const TEMPLATE = read(TEMPLATE_FILE)

const MEM_ROOT = "/tmp/opencode/pr7-memory"
const MEM_INDEX = path.join(MEM_ROOT, "MEMORY.md")
const WORKFLOW = path.join(MEM_ROOT, "topics", "workflow.md")
const WORKFLOW_GIT_PR = path.join(MEM_ROOT, "topics", "workflow-git-pr.md")

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex")

// Deterministic section join (the implementation's contract): rstrip newlines per part,
// one blank line between sections, exactly one trailing LF.
const joinSections = (parts: readonly string[]): string =>
  parts.map((part) => part.replace(/\n+$/, "")).join("\n\n") + "\n"

type Hook = (event: any) => any

function makeCtx(
  options: unknown,
  getSession?: (input: { sessionID: string }) => Promise<{ id?: string; parentID?: string }>,
): { ctx: any; hooks: Record<string, Hook> } {
  const hooks: Record<string, Hook> = {}
  const ctx: any = {
    options,
    tool: {
      hook: async (name: string, cb: Hook) => {
        hooks[`tool.${name}`] = cb
      },
      transform: async (cb: (editor: any) => void) => {
        cb({ update: () => {} })
      },
    },
    session: {
      hook: async (name: string, cb: Hook) => {
        hooks[`session.${name}`] = cb
      },
      ...(getSession ? { get: getSession } : {}),
    },
  }
  return { ctx, hooks }
}

async function contextHook(
  options: unknown,
  getSession?: (input: { sessionID: string }) => Promise<{ id?: string; parentID?: string }>,
): Promise<Hook> {
  const { ctx, hooks } = makeCtx(options, getSession)
  await plugin.setup(ctx)
  const hook = hooks["session.context"]
  if (!hook) throw new Error("session.context hook was not registered")
  return hook
}

async function run(hook: Hook, system: any[] = [], sessionID?: string): Promise<any[]> {
  const event = { system, ...(sessionID === undefined ? {} : { sessionID }) }
  await hook(event)
  return event.system
}

type ReadStub = {
  seen: string[]
  text: (file: string | URL) => string
  restore: () => void
}

function stubReads(overrides: Record<string, string>): ReadStub {
  const original = _testRead.fn
  const seen: string[] = []
  const text = (file: string | URL): string => {
    const p = typeof file === "string" ? file : file.pathname
    seen.push(p)
    for (const [suffix, body] of Object.entries(overrides)) {
      if (p.endsWith(suffix)) return body
    }
    if (p.endsWith("gate-card/common-card-v2.txt")) return CARD
    if (p.endsWith("gate-card/orchestrator-profile-v2.txt")) return ORCH
    if (p.endsWith("gate-card/brief-template-v2.txt")) return TEMPLATE
    if (p.endsWith("gate-card/leaf-profile-v2.txt")) return LEAF
    throw new Error(`unexpected monolith read: ${p}`)
  }
  _testRead.fn = text
  return { seen, text, restore: () => { _testRead.fn = original } }
}

type ReaddirStub = { calls: string[]; restore: () => void }

function stubReaddir(ids: readonly string[] | (() => string[])): ReaddirStub {
  const original = _testReaddir.fn
  const calls: string[] = []
  _testReaddir.fn = (p: string): string[] => {
    calls.push(p)
    return typeof ids === "function" ? ids() : [...ids]
  }
  return { calls, restore: () => { _testReaddir.fn = original } }
}

const leafSession = async (input: { sessionID: string }) =>
  input.sessionID === "sess-leaf" ? { id: input.sessionID, parentID: "ses-parent" } : { id: input.sessionID }

const FULL_OVERRIDES = {
  "skills/brainstorming/SKILL.md": "SKILL-BRAINSTORMING\n\n",
  "skills/grilling/SKILL.md": "SKILL-GRILLING\n",
  "MEMORY.md": "MEMORY-INDEX\n",
  "topics/workflow.md": "WORKFLOW\n",
  "topics/workflow-git-pr.md": "WORKFLOW-GIT-PR\n",
}

const A2_OPTIONS = {
  skills: { mandatory: ["brainstorming"], orchestrator: ["grilling"] },
  paths: { memoryIndex: MEM_INDEX, memoryTree: MEM_ROOT },
  profiles: { orchestrator: { card: true, skills: true, memory: true } },
  monolith: { position: "prepend" },
  cache: { ttl: "1h" },
}

describe("frozen v2 monolith artifacts", () => {
  const ARTIFACTS = [
    { name: "common-card", file: CARD_FILE, chars: 1705, lines: 10, sha: "6e5b94d4f1e4c167d1c7f1f611ed7521374088ff6c6c7da3a4d29a5e9d904fe1" },
    { name: "orchestrator-profile", file: ORCH_FILE, chars: 1685, lines: 8, sha: "d82d9392091e45e8798af185b9a60cfff80f4a3a536da163e22f4e8f271156f3" },
    { name: "leaf-profile", file: LEAF_FILE, chars: 598, lines: 4, sha: "b6879fa0a05f80d2607c3bf01251da4af30a9e9b61cd13a263028d6c45a6b01f" },
    { name: "brief-template", file: TEMPLATE_FILE, chars: 993, lines: 8, sha: "a8138f9a78758f588cd6d0eb0acae818a4a614065fa44a30d40a5a98b9d8ca18" },
  ] as const

  test("exact char/line counts, LF-only, trailing LF, per-file hashes, concat hash", () => {
    let concat = Buffer.alloc(0)
    for (const artifact of ARTIFACTS) {
      const bytes = readFileSync(artifact.file)
      const text = bytes.toString("utf8")
      expect(text.length, `${artifact.name} chars`).toBe(artifact.chars)
      expect((text.match(/\n/g) ?? []).length, `${artifact.name} lines`).toBe(artifact.lines)
      expect(text.includes("\r"), `${artifact.name} CRLF`).toBeFalse()
      expect(text.endsWith("\n"), `${artifact.name} trailing LF`).toBeTrue()
      expect(text.endsWith("\n\n"), `${artifact.name} single trailing LF`).toBeFalse()
      expect(sha256(bytes), `${artifact.name} sha256`).toBe(artifact.sha)
      concat = Buffer.concat([concat, bytes])
    }
    expect(sha256(concat)).toBe(MONOLITH_SHA256)
  })

  test("version identity is derived and pinned", () => {
    const pkg = JSON.parse(read(path.join(REPO, "package.json"))) as { version?: string }
    expect(pkg.version).toBe("0.1.0")
    expect(PLUGIN_VERSION).toBe(pkg.version!)
    expect(MONOLITH_VERSION).toBe("2")
  })

  test("common card first line is the frozen runtime marker", () => {
    expect(CARD.split("\n")[0]).toBe(
      "[runtime] monolith v2 — common card; byte changes start a new cache generation.",
    )
  })

  test("the brief template is byte-identical to the BRIEFS.md published template", () => {
    expect(read(BRIEFS_FILE)).toContain(TEMPLATE)
  })

  test("artifacts carry no dynamic runtime token", () => {
    const all = [CARD, ORCH, LEAF, TEMPLATE].join("\n")
    expect(all).not.toMatch(/\b20\d{2}-\d{2}-\d{2}\b/)
    expect(all).not.toMatch(/\bses_[A-Za-z0-9]+/)
    expect(all).not.toMatch(/\bsessionID\b/)
    expect(all).not.toMatch(/\bproviderID\b|\bmodelID\b/)
    expect(all).not.toMatch(/\/home\//)
  })
})

describe("A0 — append keeps the legacy primer path byte-identical", () => {
  test("append injects the primer only, reads no artifact, and adds no cache field", async () => {
    const stub = stubReads({})
    try {
      const hook = await contextHook({ primer: { mode: "default", text: "PRIMER-A0" } })
      expect(stub.seen).toEqual([])
      const first = await run(hook)
      expect(first).toEqual([{ type: "text", text: "PRIMER-A0" }])
      expect(first[0]).not.toHaveProperty("cache")
      expect(first.some((part) => part.text === CARD)).toBeFalse()

      const second = await run(hook)
      expect(second).toEqual(first)
      expect(stub.seen).toEqual([])
    } finally {
      stub.restore()
    }
  })

  test("a config problem trails the primer, unsynced", async () => {
    const hook = await contextHook({
      primer: { mode: "default", text: "PRIMER-A0" },
      cache: { ttl: "2h" },
    })
    const system = await run(hook)
    expect(system).toHaveLength(2)
    expect(system[0]).toEqual({ type: "text", text: "PRIMER-A0" })
    expect(system[1].text).toStartWith("dispatch-policy config problems: ")
    expect(system[1].text).toContain("cache.ttl")
    expect(system[1]).not.toHaveProperty("cache")
  })
})

describe("A1 — prepend emits the common card only", () => {
  test("exactly one part at index 0, 5m cache hint, primer suppressed", async () => {
    const hook = await contextHook({
      primer: { mode: "default", text: "MUST-NOT-APPEAR" },
      monolith: { position: "prepend" },
    })
    const system = await run(hook)
    expect(system).toHaveLength(1)
    expect(system[0]).toEqual({
      type: "text",
      text: CARD,
      cache: { type: "ephemeral", ttl: "5m" },
    })
    expect(system.some((part) => part.text === "MUST-NOT-APPEAR")).toBeFalse()
    expect(sha256(system[0].text)).toBe(sha256(CARD))
  })

  test("two consecutive requests produce no duplicate part and no extra file read", async () => {
    const stub = stubReads({})
    try {
      const hook = await contextHook({ monolith: { position: "prepend" } })
      const first = await run(hook)
      const second = await run(hook)
      expect(stub.seen).toEqual([CARD_FILE])
      expect(first).toEqual(second)
      expect(first).toHaveLength(1)
      expect(first[0].text).toBe(CARD)
    } finally {
      stub.restore()
    }
  })
})

describe("A2 — orchestrator composition", () => {
  test("card → orchestrator → skills → memory → template, cache 1h", async () => {
    const stub = stubReads(FULL_OVERRIDES)
    try {
      const hook = await contextHook(A2_OPTIONS)
      const system = await run(hook)
      const expected = joinSections([
        CARD,
        ORCH,
        "SKILL-BRAINSTORMING\n\n",
        "SKILL-GRILLING\n",
        "MEMORY-INDEX\n",
        "WORKFLOW\n",
        "WORKFLOW-GIT-PR\n",
        TEMPLATE,
      ])
      expect(system).toHaveLength(1)
      expect(system[0].text).toBe(expected)
      expect(system[0].cache).toEqual({ type: "ephemeral", ttl: "1h" })
      expect(stub.seen).toEqual([
        CARD_FILE,
        ORCH_FILE,
        path.join(os.homedir(), ".config", "opencode", "skills", "brainstorming", "SKILL.md"),
        path.join(os.homedir(), ".config", "opencode", "skills", "grilling", "SKILL.md"),
        MEM_INDEX,
        WORKFLOW,
        WORKFLOW_GIT_PR,
        TEMPLATE_FILE,
      ])
    } finally {
      stub.restore()
    }
  })

  test("each orchestrator toggle adds only its block; the template follows any toggle", async () => {
    const cases = [
      {
        profiles: { orchestrator: { card: true, skills: false, memory: false } },
        expected: [CARD, ORCH, TEMPLATE],
        absent: ["SKILL-BRAINSTORMING", "MEMORY-INDEX"],
      },
      {
        profiles: { orchestrator: { card: false, skills: true, memory: false } },
        expected: [CARD, "SKILL-BRAINSTORMING\n\n", "SKILL-GRILLING\n", TEMPLATE],
        absent: [ORCH, "MEMORY-INDEX"],
      },
      {
        profiles: { orchestrator: { card: false, skills: false, memory: true } },
        expected: [CARD, "MEMORY-INDEX\n", "WORKFLOW\n", "WORKFLOW-GIT-PR\n", TEMPLATE],
        absent: [ORCH, "SKILL-BRAINSTORMING"],
      },
      {
        profiles: { orchestrator: { card: false, skills: false, memory: false } },
        expected: [CARD],
        absent: [ORCH, "SKILL-BRAINSTORMING", "MEMORY-INDEX", TEMPLATE],
      },
    ] as const
    for (const item of cases) {
      const stub = stubReads(FULL_OVERRIDES)
      try {
        const hook = await contextHook({
          skills: { mandatory: ["brainstorming"], orchestrator: ["grilling"] },
          paths: { memoryIndex: MEM_INDEX, memoryTree: MEM_ROOT },
          profiles: item.profiles,
          monolith: { position: "prepend" },
        })
        const system = await run(hook)
        expect(system).toHaveLength(1)
        expect(system[0].text).toBe(joinSections(item.expected as readonly string[]))
        for (const absent of item.absent) {
          expect(system[0].text).not.toContain(absent)
        }
      } finally {
        stub.restore()
      }
    }
  })

  test("an orchestrator-only session never assembles the leaf profile", async () => {
    const stub = stubReads(FULL_OVERRIDES)
    const dir = stubReaddir(["alpha"])
    try {
      const hook = await contextHook({
        profiles: { orchestrator: { card: false, skills: false, memory: false } },
        monolith: { position: "prepend" },
      })
      const system = await run(hook)
      expect(system).toHaveLength(1)
      expect(system[0].text).toBe(CARD)
      expect(system[0].text).not.toContain(LEAF.split("\n")[0])
      expect(stub.seen).toEqual([CARD_FILE])
      expect(dir.calls).toEqual([])
    } finally {
      stub.restore()
      dir.restore()
    }
  })
})

describe("P1-2 — leaf monolith", () => {
  const LEAF_OPTIONS = {
    skills: { mandatory: ["brainstorming"], orchestrator: ["grilling"] },
    profiles: {
      subagent: {
        card: true,
        baseSkills: ["domain-skill", "brainstorming"],
        memoryFromBrief: true,
      },
    },
    monolith: { position: "prepend" },
  }

  test("leaf session gets common + leaf card + sorted catalog + base-skill bodies; process bodies excluded", async () => {
    const stub = stubReads({
      "skills/domain-skill/SKILL.md": "SKILL-DOMAIN\n",
      "skills/brainstorming/SKILL.md": "SKILL-BRAINSTORMING\n",
      "skills/grilling/SKILL.md": "SKILL-GRILLING\n",
    })
    const dir = stubReaddir(["zeta", "brainstorming", "alpha", "domain-skill"])
    try {
      const hook = await contextHook(LEAF_OPTIONS, leafSession)
      const system = await run(hook, [], "sess-leaf")
      expect(system).toHaveLength(1)
      const expected = joinSections([
        CARD,
        LEAF,
        "Available skills: alpha, brainstorming, domain-skill, zeta",
        "SKILL-DOMAIN\n",
      ])
      expect(system[0].text).toBe(expected)
      expect(system[0].cache).toEqual({ type: "ephemeral", ttl: "5m" })
      expect(system[0].text).not.toContain("SKILL-BRAINSTORMING")
      expect(system[0].text).not.toContain("SKILL-GRILLING")
      expect(system[0].text).not.toContain(ORCH)
      expect(system[0].text).not.toContain(TEMPLATE)
      // Determinism: a second request reuses the cached assembly byte-identically and
      // performs no additional read or directory scan.
      const second = await run(hook, [], "sess-leaf")
      expect(second).toEqual(system)
      expect(stub.seen).toEqual([
        CARD_FILE,
        LEAF_FILE,
        path.join(os.homedir(), ".config", "opencode", "skills", "domain-skill", "SKILL.md"),
      ])
      expect(dir.calls).toEqual([path.join(os.homedir(), ".config", "opencode", "skills")])
    } finally {
      stub.restore()
      dir.restore()
    }
  })

  test("an orchestrator session in the same process still gets the orchestrator monolith", async () => {
    const stub = stubReads({})
    const dir = stubReaddir(["alpha"])
    try {
      const hook = await contextHook(LEAF_OPTIONS, leafSession)
      const system = await run(hook, [], "sess-orch")
      expect(system).toHaveLength(1)
      expect(system[0].text).toBe(CARD)
    } finally {
      stub.restore()
      dir.restore()
    }
  })

  test("gates.leafDispatch:false disables leaf assembly (no leaf read)", async () => {
    const stub = stubReads({})
    const dir = stubReaddir(["alpha"])
    try {
      const hook = await contextHook(
        { ...LEAF_OPTIONS, gates: { leafDispatch: false } },
        leafSession,
      )
      const system = await run(hook, [], "sess-leaf")
      expect(system).toHaveLength(1)
      expect(system[0].text).toBe(CARD)
      expect(stub.seen).toEqual([CARD_FILE])
      expect(dir.calls).toEqual([])
    } finally {
      stub.restore()
      dir.restore()
    }
  })

  test("an unreadable leaf artifact degrades to the common card + one trailing problem", async () => {
    const original = _testRead.fn
    _testRead.fn = (file: string | URL): string => {
      const p = typeof file === "string" ? file : file.pathname
      if (p.endsWith("gate-card/common-card-v2.txt")) return CARD
      if (p.endsWith("gate-card/leaf-profile-v2.txt")) throw new Error("ENOENT: simulated leaf")
      throw new Error(`unexpected read: ${p}`)
    }
    const dir = stubReaddir(["alpha"])
    try {
      const hook = await contextHook(LEAF_OPTIONS, leafSession)
      const system = await run(hook, [], "sess-leaf")
      expect(system).toHaveLength(2)
      expect(system[0]).toEqual({ type: "text", text: CARD, cache: { type: "ephemeral", ttl: "5m" } })
      expect(system[1].text).toContain("leaf")
      expect(system[1].text).toContain("degraded to the common card only")
      expect(system[1]).not.toHaveProperty("cache")
    } finally {
      _testRead.fn = original
      dir.restore()
    }
  })
})

describe("profile degradation — common card only plus a trailing problem", () => {
  test("invalid profile value degrades and names the option", async () => {
    const stub = stubReads(FULL_OVERRIDES)
    try {
      const hook = await contextHook({
        profiles: { orchestrator: { card: "yes" } },
        monolith: { position: "prepend" },
      })
      const system = await run(hook)
      expect(system).toHaveLength(2)
      expect(system[0]).toEqual({ type: "text", text: CARD, cache: { type: "ephemeral", ttl: "5m" } })
      expect(system[1].text).toContain("profiles.orchestrator.card")
      expect(system[1].text).not.toHaveProperty("cache")
    } finally {
      stub.restore()
    }
  })

  test("missing skill body degrades and names the profile", async () => {
    const stub = stubReads({})
    try {
      const hook = await contextHook({
        skills: { mandatory: ["missing-skill"] },
        profiles: { orchestrator: { card: false, skills: true, memory: false } },
        monolith: { position: "prepend" },
      })
      const system = await run(hook)
      expect(system).toHaveLength(2)
      expect(system[0].text).toBe(CARD)
      expect(system[1].text).toContain("profiles.orchestrator.skills")
      expect(system[1].text).toContain("degraded to the common card only")
      expect(system[0].text).not.toContain(TEMPLATE.split("\n")[0])
    } finally {
      stub.restore()
    }
  })

  test("empty memory paths degrade and name the profile", async () => {
    const stub = stubReads(FULL_OVERRIDES)
    try {
      const hook = await contextHook({
        profiles: { orchestrator: { card: false, skills: false, memory: true } },
        monolith: { position: "prepend" },
      })
      const system = await run(hook)
      expect(system).toHaveLength(2)
      expect(system[0].text).toBe(CARD)
      expect(system[1].text).toContain("profiles.orchestrator.memory")
    } finally {
      stub.restore()
    }
  })

  test("an unreadable common card injects nothing and reports the failure", async () => {
    const original = _testRead.fn
    _testRead.fn = () => {
      throw new Error("ENOENT: simulated")
    }
    try {
      const hook = await contextHook({ monolith: { position: "prepend" } })
      const system = await run(hook)
      expect(system).toHaveLength(1)
      expect(system[0].text).toContain("gate-card common card unreadable")
      expect(system[0]).not.toHaveProperty("cache")
    } finally {
      _testRead.fn = original
    }
  })
})

describe("cache.ttl and resolver semantics", () => {
  test("defaults resolve to append / 5m / inert profiles with zero problems", () => {
    const { resolved, problems } = resolveOptions({})
    expect(problems).toEqual([])
    expect(resolved.monolith).toEqual({ position: "append", problems: [] })
    expect(resolved.cache).toEqual({
      ttl: "5m",
      auto: { minRequests: 3, maxSwitches: 2, writePremium5m: 1.25, writePremium1h: 2.0, readDiscount: 0.1 },
      problems: [],
    })
    expect(resolved.profiles).toEqual({
      orchestrator: { card: false, skills: false, memory: false },
      subagent: { card: false, baseSkills: [], memoryFromBrief: true },
      problems: [],
    })
  })

  test("invalid enum values fall back safely and record problems", () => {
    const { resolved, problems } = resolveOptions({
      monolith: { position: "sideways" },
      cache: { ttl: "2h" },
    })
    expect(resolved.monolith.position).toBe("append")
    expect(resolved.cache.ttl).toBe("5m")
    expect(problems.some((p) => p.includes("monolith.position"))).toBeTrue()
    expect(problems.some((p) => p.includes("cache.ttl"))).toBeTrue()
  })

  test("unknown profile keys warn without degrading the monolith", () => {
    const { resolved, problems } = resolveOptions({
      profiles: { orchestrator: { card: true, nope: 1 } },
      monolith: { position: "prepend" },
    })
    expect(resolved.profiles.orchestrator.card).toBeTrue()
    // Unknown keys are warning-class: they never enter the degradation pool.
    expect(resolved.profiles.problems).toEqual([])
    expect(problems.some((p) => p.includes("profiles.orchestrator.nope"))).toBeTrue()
  })
})

describe("unknown profile keys — warn and keep known siblings", () => {
  test("a nested typo surfaces a warning but the orchestrator block still applies", async () => {
    const stub = stubReads({})
    try {
      const hook = await contextHook({
        profiles: { orchestrator: { card: true, typo: true } },
        monolith: { position: "prepend" },
      })
      const system = await run(hook)
      expect(system).toHaveLength(2)
      expect(system[0].text).toBe(joinSections([CARD, ORCH, TEMPLATE]))
      expect(system[0].cache).toEqual({ type: "ephemeral", ttl: "5m" })
      expect(system[1].text).toContain("profiles.orchestrator.typo")
      expect(system[1]).not.toHaveProperty("cache")
    } finally {
      stub.restore()
    }
  })
})

describe("capture — standalone v2.3.2-style context event", () => {
  test("the first part is the monolith and carries the ephemeral cache hint", async () => {
    const stub = stubReads(FULL_OVERRIDES)
    try {
      const hook = await contextHook(A2_OPTIONS)
      const system = await run(hook)
      const captured = JSON.stringify(
        {
          type: "context",
          system: system.map((part) => ({
            type: part.type,
            cache: part.cache ?? null,
            chars: part.text.length,
            firstLine: part.text.split("\n")[0],
          })),
        },
        null,
        2,
      )
      console.log(`[capture] ${captured}`)
      expect(system).toHaveLength(1)
      expect(system[0].cache).toEqual({ type: "ephemeral", ttl: "1h" })
      expect(system[0].text.split("\n")[0]).toBe(
        "[runtime] monolith v2 — common card; byte changes start a new cache generation.",
      )
      expect(system[0].text).toContain("SKILL-BRAINSTORMING")
      expect(system[0].text).toContain("MEMORY-INDEX")
      expect(system[0].text).toContain(TEMPLATE)
    } finally {
      stub.restore()
    }
  })
})
