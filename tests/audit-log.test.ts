// tests/audit-log.test.ts — P1-4 optional structured JSONL audit log (PR-10).
//
// Contract (PR-10 brief): the new `audit.path` option (default "" = off) appends ONE
// JSONL line per DENY at the moment the deny is produced. Fields exactly: ts, sid, tool,
// rule, detail, pluginVersion, monolithVersion. No line for allows, no duplicate line
// for one deny. Fail-open: the write is fire-and-forget and can never change the
// deny/allow outcome or create an unhandled rejection. Privacy: prompt text, brief text,
// tool arguments, file contents, env vars, secrets, and input paths never reach the file.
import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../src/dispatch-policy.ts"
import { resolveOptions } from "../src/config.ts"
import { PLUGIN_VERSION, MONOLITH_VERSION } from "../src/version.ts"

const SETUP = JSON.parse(
  fs.readFileSync(new URL("./fixtures/mandator-setup.json", import.meta.url), "utf8"),
) as Record<string, unknown>

// Plenty of tests re-run setup with a different audit path; module-level per-session
// state outlives a setup call, so every test uses unique session ids.
const hooks: Record<string, (event: any) => any> = {}

function makeCtx(options: unknown): any {
  return {
    options,
    tool: {
      hook: async (name: string, cb: (e: any) => any) => {
        hooks[`tool.${name}`] = cb
      },
      transform: async (cb: (editor: any) => void) => {
        cb({ update: () => {} })
      },
    },
    session: {
      hook: async (name: string, cb: (e: any) => any) => {
        hooks[`session.${name}`] = cb
      },
    },
  }
}

async function setupWith(overrides: Record<string, unknown> = {}): Promise<void> {
  await plugin.setup(makeCtx({ ...SETUP, ...overrides }))
}

const deny = async (event: any): Promise<string | null> => {
  try {
    await hooks["tool.execute.before"](event)
    return null
  } catch (e: any) {
    return String(e.message)
  }
}

const loadSkill = (sid: string, id: string) =>
  hooks["tool.execute.after"]({ tool: "skill", sessionID: sid, status: "completed", input: { id } })

const loadRead = (sid: string, p: string) =>
  hooks["tool.execute.after"]({ tool: "read", sessionID: sid, status: "completed", input: { path: p } })

// A base-complete session: the four mandatory skills + the MEMORY.md read.
async function completeBase(sid: string): Promise<void> {
  for (const id of ["brainstorming", "grilling", "build-with-exa", "context7-mcp"]) await loadSkill(sid, id)
  await loadRead(sid, `${os.homedir()}/.config/opencode/MEMORY.md`)
}

// A dispatch-complete session: every configured skill + every configured read target.
async function completeAll(sid: string): Promise<void> {
  const skills = [
    ...(SETUP.skills as { mandatory: string[] }).mandatory,
    ...(SETUP.skills as { orchestrator: string[] }).orchestrator,
  ]
  for (const id of skills) await loadSkill(sid, id)
  for (const target of (SETUP.gates as { readTargets: { key: string; suffix: string }[] }).readTargets) {
    await loadRead(sid, `~/${target.suffix}`)
  }
}

function tempDir(): string {
  fs.mkdirSync("/tmp/opencode", { recursive: true })
  return fs.mkdtempSync("/tmp/opencode/mandator-audit-")
}

function tempAuditPath(): string {
  return path.join(tempDir(), "audit.jsonl")
}

function readLines(file: string): string[] {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, "utf8").split("\n").filter((line) => line !== "")
}

async function waitForLines(file: string, want: number, timeoutMs = 1000): Promise<string[]> {
  const start = Date.now()
  for (;;) {
    const lines = readLines(file)
    if (lines.length >= want || Date.now() - start > timeoutMs) return lines
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

describe("audit.path — JSONL deny log", () => {
  test("1. default off: no file, no write attempt, deny outcome unchanged", async () => {
    const dir = tempDir()
    const target = path.join(dir, "audit.jsonl")
    // The canonical fixture carries audit.path:"" after PR-10 — the fixture itself is
    // the default-off proof; the file path exists only in this test's assert.
    await setupWith()
    expect((SETUP.audit as { path: string }).path).toBe("")

    const original = fs.promises.appendFile
    let calls = 0
    ;(fs.promises as any).appendFile = (...args: any[]) => {
      calls++
      return (original as any).apply(fs.promises, args)
    }
    try {
      const msg = await deny({ tool: "shell", sessionID: "sess-audit-off", input: { command: "ls" } })
      expect(msg).not.toBeNull()
      expect(msg!).toContain('skill "brainstorming"')
      await sleep(100)
    } finally {
      ;(fs.promises as any).appendFile = original
    }
    expect(calls).toBe(0)
    expect(fs.existsSync(target)).toBeFalse()
    expect(fs.readdirSync(dir)).toEqual([])
  })

  test("2. one fixture deny produces exactly one well-typed JSONL line", async () => {
    const file = tempAuditPath()
    await setupWith({ audit: { path: file } })
    const sid = "sess-audit-one"
    const msg = await deny({ tool: "shell", sessionID: sid, input: { command: "ls" } })
    expect(msg).not.toBeNull()

    const lines = await waitForLines(file, 1)
    expect(lines).toHaveLength(1)
    const entry = JSON.parse(lines[0]) as Record<string, unknown>
    expect(Object.keys(entry)).toEqual(["ts", "sid", "tool", "rule", "detail", "pluginVersion", "monolithVersion"])
    expect(typeof entry.ts).toBe("string")
    expect(Number.isNaN(Date.parse(entry.ts as string))).toBeFalse()
    expect(entry.sid).toBe(sid)
    expect(entry.tool).toBe("shell")
    expect(entry.rule).toBe("skill-gate")
    expect(entry.detail).toEqual({})
    expect(entry.pluginVersion).toBe(PLUGIN_VERSION)
    expect(entry.monolithVersion).toBe(MONOLITH_VERSION)
  })

  test("3. two distinct denies produce two lines; one deny never duplicates", async () => {
    const file = tempAuditPath()
    await setupWith({ audit: { path: file } })
    const first = await deny({ tool: "shell", sessionID: "sess-audit-two-a", input: {} })
    expect(first).not.toBeNull()
    let lines = await waitForLines(file, 1)
    expect(lines).toHaveLength(1)
    // A single deny must stay a single line even after the fire-and-forget write settles.
    await sleep(150)
    expect(readLines(file)).toHaveLength(1)

    const second = await deny({ tool: "edit", sessionID: "sess-audit-two-b", input: {} })
    expect(second).not.toBeNull()
    lines = await waitForLines(file, 2)
    expect(lines).toHaveLength(2)
    const rules = lines.map((line) => (JSON.parse(line) as { rule: string }).rule)
    expect(rules).toEqual(["skill-gate", "skill-gate"])
  })

  test("4. an allow with audit enabled writes no line", async () => {
    const file = tempAuditPath()
    await setupWith({ audit: { path: file } })
    const sid = "sess-audit-allow"
    await completeBase(sid)
    const msg = await deny({ tool: "shell", sessionID: sid, input: { command: "ls" } })
    expect(msg).toBeNull()
    await sleep(150)
    expect(readLines(file)).toHaveLength(0)
  })

  test("5. redaction: secrets in prompt/args never reach the file", async () => {
    const file = tempAuditPath()
    await setupWith({ audit: { path: file } })
    const marker = "AUDIT-SECRET-MARKER-XYZZY"
    const sid = "sess-audit-redact"
    await completeBase(sid)
    // Structure deny: the marker rides inside the dispatch prompt (free text).
    const msg = await deny({
      tool: "subagent",
      sessionID: sid,
      input: { agent: "code-reviewer", prompt: `Task: ${marker}\nno other canonical headers` },
    })
    expect(msg).not.toBeNull()
    // Gate deny: the marker rides inside tool arguments.
    const gate = await deny({
      tool: "shell",
      sessionID: "sess-audit-redact-gate",
      input: { command: `echo ${marker}` },
    })
    expect(gate).not.toBeNull()

    const lines = await waitForLines(file, 2)
    expect(lines).toHaveLength(2)
    const raw = lines.join("\n")
    expect(raw).not.toContain(marker)
    for (const line of lines) {
      const entry = JSON.parse(line) as Record<string, unknown>
      expect(Object.values(entry).map((v) => JSON.stringify(v)).join(" ")).not.toContain(marker)
    }
  })

  test("6. fail-open: unwritable path changes neither the deny nor the process", async () => {
    const dir = tempDir()
    const blocker = path.join(dir, "blocker")
    fs.writeFileSync(blocker, "a regular file, so blocker/audit.jsonl cannot be written")
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => rejections.push(reason)
    process.on("unhandledRejection", onRejection)
    try {
      await setupWith({ audit: { path: path.join(blocker, "audit.jsonl") } })
      const msg = await deny({ tool: "shell", sessionID: "sess-audit-failopen", input: {} })
      expect(msg).not.toBeNull()
      expect(msg!).toContain('skill "brainstorming"')
      await sleep(200)
      expect(rejections).toHaveLength(0)
    } finally {
      process.off("unhandledRejection", onRejection)
    }
  })

  test("7. structure deny detail.missing lists only the missing canonical labels", async () => {
    const file = tempAuditPath()
    await setupWith({ audit: { path: file } })
    const sid = "sess-audit-structure"
    await completeAll(sid)
    const msg = await deny({
      tool: "subagent",
      sessionID: sid,
      input: { agent: "code-reviewer", prompt: "Task: only the task header is present." },
    })
    expect(msg).not.toBeNull()
    expect(msg!).toContain("prompt-structure check")

    const lines = await waitForLines(file, 1)
    expect(lines).toHaveLength(1)
    const entry = JSON.parse(lines[0]) as { rule: string; detail: Record<string, unknown> }
    expect(entry.rule).toBe("structure")
    expect(Object.keys(entry.detail)).toEqual(["missing"])
    expect(entry.detail.missing).toEqual(["Role", "Context", "Constraints", "Output format"])
  })

  test("8. invalid audit.path type → config problem + effective off", async () => {
    const { resolved, problems } = resolveOptions({ ...SETUP, audit: { path: 42 } })
    expect(resolved.audit.path).toBe("")
    expect(problems.some((p) => p.includes("audit.path must be a string"))).toBeTrue()
    expect(resolved.audit.problems.some((p) => p.includes("audit.path"))).toBeTrue()

    const dir = tempDir()
    await plugin.setup(makeCtx({ ...SETUP, audit: { path: 42 } }))
    const msg = await deny({ tool: "shell", sessionID: "sess-audit-invalid", input: {} })
    expect(msg).not.toBeNull()
    await sleep(100)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  test("9. read-only gate miss emits read-gate (skill-gate stays for skill misses)", async () => {
    const file = tempAuditPath()
    await setupWith({ audit: { path: file } })
    const sid = "sess-audit-readgate"
    const skills = [
      ...(SETUP.skills as { mandatory: string[] }).mandatory,
      ...(SETUP.skills as { orchestrator: string[] }).orchestrator,
    ]
    for (const id of skills) await loadSkill(sid, id)
    await loadRead(sid, `${os.homedir()}/.config/opencode/MEMORY.md`)
    // Every skill is loaded; only the two workflow reads are missing → gate deny whose
    // missing list carries no `skill "…"` item, so the rule id must be read-gate.
    const msg = await deny({
      tool: "subagent",
      sessionID: sid,
      input: { agent: "code-reviewer", prompt: "Role: r\nTask: t\nContext: c\nConstraints: x\nOutput format: o" },
    })
    expect(msg).not.toBeNull()
    expect(msg!).toContain("read of ~/.config/opencode/memory/topics/workflow.md")
    expect(msg!).not.toContain('skill "')
    const lines = await waitForLines(file, 1)
    expect(lines).toHaveLength(1)
    expect((JSON.parse(lines[0]) as { rule: string }).rule).toBe("read-gate")
  })
})
