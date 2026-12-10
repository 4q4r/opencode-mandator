// tests/leaf-isolation.test.ts — P1-2 (PR-8) leaf isolation contract.
//
// Covers gates.leafDispatch (default true, invalid ⇒ effective true + problem),
// leaf identification (session.get primary path + execute.after child-ID fallback),
// the exact leaf deny wording, continuation-from-leaf denial, and the
// profiles.subagent.memoryFromBrief block (in-tree read, traversal/outside deny,
// empty no-op, inline excerpt pass-through, memoryFromBrief:false ignores even a
// traversal block). Hermetic: every file read goes through the _testRead seam.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import os from "node:os"
import plugin, { _testRead } from "../src/dispatch-policy.ts"
import { resolveOptions } from "../src/config.ts"

const SETUP = JSON.parse(
  readFileSync(new URL("./fixtures/mandator-setup.json", import.meta.url), "utf8"),
) as Record<string, unknown>

const HOME = os.homedir()
const MEM_TREE = pathJoin(HOME, ".config", "opencode", "memory")

function pathJoin(...parts: string[]): string {
  return parts.join("/").replace(/\/+/g, "/")
}

function merge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const key of Object.keys(over)) {
    const b = out[key]
    const v = over[key]
    out[key] =
      v !== null && typeof v === "object" && !Array.isArray(v) && b !== null && typeof b === "object" && !Array.isArray(b)
        ? merge(b as Record<string, unknown>, v as Record<string, unknown>)
        : v
  }
  return out
}

type Hook = (event: any) => any

function makeHarness(options: Record<string, unknown>, leafIDs: string[] = []) {
  const hooks: Record<string, Hook> = {}
  const leaves = new Set(leafIDs)
  const ctx: any = {
    options,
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
      // PR-8 primary path: a session with a parent is a leaf. Unknown sessions are
      // parents (never false-deny an orchestrator).
      get: async (input: { sessionID: string }) => {
        return leaves.has(input.sessionID) ? { id: input.sessionID, parentID: "ses-parent" } : { id: input.sessionID }
      },
    },
  }
  return { ctx, hooks, leaves }
}

async function setup(options: Record<string, unknown>, leafIDs: string[] = []) {
  const h = makeHarness(options, leafIDs)
  await plugin.setup(h.ctx)
  return h
}

const deny = async (hook: Hook, event: any): Promise<string | null> => {
  try {
    await hook(event)
    return null
  } catch (e: any) {
    return String(e.message)
  }
}

const loadSkill = (hooks: Record<string, Hook>, sid: string, id: string) =>
  hooks["tool.execute.after"]({ tool: "skill", sessionID: sid, status: "completed", input: { id } })

const loadRead = (hooks: Record<string, Hook>, sid: string, p: string) =>
  hooks["tool.execute.after"]({ tool: "read", sessionID: sid, status: "completed", input: { path: p } })

async function comply(hooks: Record<string, Hook>, sid: string): Promise<void> {
  for (const id of ["brainstorming", "grilling", "build-with-exa", "context7-mcp"]) {
    await loadSkill(hooks, sid, id)
  }
  for (const id of ["subagent-driven-development", "dispatching-parallel-agents", "prompt-engineering-patterns"]) {
    await loadSkill(hooks, sid, id)
  }
  await loadRead(hooks, sid, `${HOME}/.config/opencode/MEMORY.md`)
  await loadRead(hooks, sid, `${HOME}/.config/opencode/memory/topics/workflow.md`)
  await loadRead(hooks, sid, `${HOME}/.config/opencode/memory/topics/workflow-git-pr.md`)
}

const GOOD_PROMPT =
  "Role: senior engineer.\n" +
  "Task: implement the leaf contract.\n" +
  "Context: the brief names the facts; do not read the global MEMORY.md; only the optional Memory block is supplied.\n" +
  "Constraints: no scope creep; no subagents.\n" +
  "Output format: diff + gates."

const DISPATCH = (sid: string, prompt = GOOD_PROMPT, extra: Record<string, unknown> = {}) => ({
  tool: "subagent",
  sessionID: sid,
  agent: "senior-developer",
  input: { agent: "senior-developer", prompt, ...extra },
})

describe("gates.leafDispatch — resolver", () => {
  test("default is true with no problems; explicit false is respected", () => {
    const base = resolveOptions({})
    expect(base.resolved.gates.leafDispatch).toBeTrue()
    expect(base.resolved.gates.leafDispatchProblems).toEqual([])
    const off = resolveOptions({ gates: { leafDispatch: false } })
    expect(off.resolved.gates.leafDispatch).toBeFalse()
    expect(off.problems).toEqual([])
  })

  test("invalid value ⇒ effective true + a loud config problem naming the path", () => {
    const { resolved, problems } = resolveOptions({ gates: { leafDispatch: "yes" } })
    expect(resolved.gates.leafDispatch).toBeTrue()
    expect(resolved.gates.leafDispatchProblems.length).toBe(1)
    expect(resolved.gates.leafDispatchProblems[0]).toContain("gates.leafDispatch")
    expect(problems.some((p) => p.includes("gates.leafDispatch"))).toBeTrue()
    // Not a gate-wide break: the base gate keeps working (fail only this row closed).
    expect(resolved.gates.problems).toEqual([])
  })
})

describe("leaf deny — primary session.get path", () => {
  test("a leaf session is denied with the exact wording + compliance trailer", async () => {
    const { hooks } = await setup(SETUP, ["sess-leaf-primary"])
    const msg = await deny(hooks["tool.execute.before"], DISPATCH("sess-leaf-primary"))
    expect(
      msg!.startsWith(
        "DENIED by dispatch-policy plugin: a leaf must not dispatch; return NEEDS_CONTEXT to the controller.",
      ),
    ).toBeTrue()
    expect(msg!.endsWith((SETUP.messages as any).complianceWarning)).toBeTrue()
  })

  test("an orchestrator session is not falsely denied", async () => {
    const { hooks } = await setup(SETUP)
    const sid = "sess-orch-primary"
    await comply(hooks, sid)
    const msg = await deny(hooks["tool.execute.before"], DISPATCH(sid))
    expect(msg).toBeNull()
  })

  test("the leaf deny wins over the skill/memory gate (leaf wording, not the gate list)", async () => {
    const { hooks } = await setup(SETUP, ["sess-leaf-zero"])
    const msg = await deny(hooks["tool.execute.before"], DISPATCH("sess-leaf-zero"))
    expect(msg).toContain("a leaf must not dispatch")
    expect(msg).not.toContain("Owner mandate")
    expect(msg).not.toContain('skill "brainstorming"')
  })
})

describe("leaf deny — execute.after child-ID fallback", () => {
  test("a completed fresh dispatch records the child; a second dispatch from that child is denied", async () => {
    const { hooks } = await setup(SETUP)
    const parent = "sess-fallback-parent"
    await hooks["tool.execute.after"]({
      tool: "subagent",
      sessionID: parent,
      status: "completed",
      input: { agent: "senior-developer", prompt: GOOD_PROMPT },
      result: { metadata: { sessionID: "sess-fallback-child" } },
    })
    const msg = await deny(hooks["tool.execute.before"], DISPATCH("sess-fallback-child"))
    expect(msg).toContain("a leaf must not dispatch")
  })

  test("a continuation from a leaf (input.sessionID present) is still denied", async () => {
    const { hooks } = await setup(SETUP, ["sess-leaf-cont"])
    const msg = await deny(
      hooks["tool.execute.before"],
      DISPATCH("sess-leaf-cont", GOOD_PROMPT, { sessionID: "ses-existing-child" }),
    )
    expect(msg).toContain("a leaf must not dispatch")
  })
})

describe("profiles.subagent.memoryFromBrief", () => {
  test("an in-tree path is read and appended to the dispatch prompt", async () => {
    const { hooks } = await setup(SETUP)
    const sid = "sess-mem-in-tree"
    await comply(hooks, sid)
    const original = _testRead.fn
    const seen: string[] = []
    _testRead.fn = (p: string | URL) => {
      const s = typeof p === "string" ? p : p.pathname
      seen.push(s)
      if (s.endsWith("/memory/topics/facts.md")) return "FACT-BODY\n"
      return original(p)
    }
    try {
      const event = DISPATCH(
        sid,
        GOOD_PROMPT.replace("Context:", `Memory (optional): ~/.config/opencode/memory/topics/facts.md\nContext:`),
      )
      const msg = await deny(hooks["tool.execute.before"], event)
      expect(msg).toBeNull()
      expect(seen).toEqual([`${HOME}/.config/opencode/memory/topics/facts.md`])
      expect(event.input.prompt).toContain("FACT-BODY")
      expect(event.input.prompt.startsWith(GOOD_PROMPT.slice(0, GOOD_PROMPT.indexOf("Context:")))).toBeTrue()
    } finally {
      _testRead.fn = original
    }
  })

  test("traversal and outside-tree paths are denied with the exact wording", async () => {
    const { hooks } = await setup(SETUP)
    for (const bad of [
      "~/.config/opencode/memory/../secrets.md",
      `${MEM_TREE}/topics/../../secrets.md`,
      "~/secrets.md",
    ]) {
      const sid = `sess-mem-bad-${bad.length}`
      await comply(hooks, sid)
      const event = DISPATCH(
        sid,
        GOOD_PROMPT.replace("Context:", `Memory (optional): ${bad}\nContext:`),
      )
      const msg = await deny(hooks["tool.execute.before"], event)
      expect(msg).toContain(`Memory path ${bad} is outside the configured memory tree`)
      expect(msg).toContain("COMPLIANCE WARNING")
    }
  })

  test("an empty block is a no-op (no reads, no deny)", async () => {
    const { hooks } = await setup(SETUP)
    const sid = "sess-mem-empty"
    await comply(hooks, sid)
    const original = _testRead.fn
    let reads = 0
    _testRead.fn = (p: string | URL) => {
      reads += 1
      return original(p)
    }
    try {
      const prompt = GOOD_PROMPT.replace("Context:", "Memory (optional):\nContext:")
      const event = DISPATCH(sid, prompt)
      const msg = await deny(hooks["tool.execute.before"], event)
      expect(msg).toBeNull()
      expect(reads).toBe(0)
      expect(event.input.prompt).toBe(prompt)
    } finally {
      _testRead.fn = original
    }
  })

  test("an inline excerpt passes through untouched (no file read)", async () => {
    const { hooks } = await setup(SETUP)
    const sid = "sess-mem-inline"
    await comply(hooks, sid)
    const original = _testRead.fn
    let reads = 0
    _testRead.fn = (p: string | URL) => {
      reads += 1
      return original(p)
    }
    try {
      const prompt = GOOD_PROMPT.replace("Context:", "Memory (optional): the client id is 42; use it verbatim.\nContext:")
      const event = DISPATCH(sid, prompt)
      const msg = await deny(hooks["tool.execute.before"], event)
      expect(msg).toBeNull()
      expect(reads).toBe(0)
      expect(event.input.prompt).toBe(prompt)
    } finally {
      _testRead.fn = original
    }
  })

  test("memoryFromBrief:false ignores even a traversal block", async () => {
    const { hooks } = await setup(merge(SETUP, { profiles: { subagent: { memoryFromBrief: false } } }))
    const sid = "sess-mem-off"
    await comply(hooks, sid)
    const prompt = GOOD_PROMPT.replace(
      "Context:",
      "Memory (optional): ~/.config/opencode/memory/../secrets.md\nContext:",
    )
    const event = DISPATCH(sid, prompt)
    const msg = await deny(hooks["tool.execute.before"], event)
    expect(msg).toBeNull()
    expect(event.input.prompt).toBe(prompt)
  })
})
