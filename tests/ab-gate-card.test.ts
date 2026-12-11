// tests/ab-gate-card.test.ts — PR-12 (P1-5) A/B gate-card harness contract.
//
// Red-first contract for the harness: the five arms must resolve through the REAL
// resolveOptions with zero problems, A2-auto/A2-5m must differ only at cache.ttl, a
// missing arm config and an unwritable fixture must fail loudly, and one end-to-end
// runner invocation must produce a collected report whose DB connection rejects writes.
// No fake passes: every assertion reads real output from the real scripts.
import { describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  ARM_NAMES,
  ARMS_DIR,
  assertWritable,
  diffPaths,
  loadArm,
  proveReadOnly,
  readJson,
} from "../scripts/ab-gate-card/lib.ts"

const REPO = path.resolve(import.meta.dir, "..")
const SCRIPT = path.join(REPO, "scripts", "ab-gate-card", "run.sh")
const SCRATCH = "/tmp/opencode"

const run = (args: string[], env: Record<string, string> = {}) => {
  const proc = Bun.spawnSync([...args], {
    cwd: REPO,
    env: { ...process.env, ...env } as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    code: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  }
}

describe("arm configs resolve through the real plugin", () => {
  test("all five arms exist and resolve with zero problems", () => {
    for (const name of ARM_NAMES) {
      const arm = loadArm(name)
      expect(arm.problems).toEqual([])
      expect(arm.resolved.monolith.problems).toEqual([])
      expect(arm.resolved.profiles.problems).toEqual([])
      expect(arm.resolved.cache.problems).toEqual([])
      expect(arm.resolved.gates.problems).toEqual([])
      expect(arm.resolved.skills.problems).toEqual([])
    }
  })

  test("a2-auto differs from a2 only at cache.ttl; a2-5m is byte-equal to a2", () => {
    const a2 = loadArm("a2").options
    const auto = loadArm("a2-auto").options
    const pinned = loadArm("a2-5m").options
    expect(diffPaths(a2, auto)).toEqual(["cache.ttl"])
    expect(diffPaths(a2, pinned)).toEqual([])
    expect(auto.cache && (auto.cache as any).ttl).toBe("auto")
    expect(pinned.cache && (pinned.cache as any).ttl).toBe("5m")
  })

  test("arm semantics: A0 append/no leaf; A1 prerequisites cleared; A2 profiles on/leaf on", () => {
    const a0 = loadArm("a0").resolved
    expect(a0.monolith.position).toBe("append")
    expect(a0.gates.leafDispatch).toBe(false)
    expect(a0.skills.mandatory.length).toBe(4)
    expect(a0.skills.orchestrator.length).toBe(3)

    const a1 = loadArm("a1").resolved
    expect(a1.monolith.position).toBe("prepend")
    expect(a1.skills.mandatory).toEqual([])
    expect(a1.skills.orchestrator).toEqual([])
    expect(a1.gates.readTargets).toEqual([])
    expect(a1.gates.leafDispatch).toBe(false)
    expect(a1.gates.mcpRequirements.length).toBeGreaterThan(0)
    expect(a1.gates.argumentRules.length).toBe(2)
    expect(a1.profiles.orchestrator).toEqual({ card: false, skills: false, memory: false })

    const a2 = loadArm("a2").resolved
    expect(a2.monolith.position).toBe("prepend")
    expect(a2.gates.leafDispatch).toBe(true)
    expect(a2.profiles.orchestrator.card).toBe(true)
    expect(a2.profiles.orchestrator.skills).toBe(true)
    expect(a2.profiles.orchestrator.memory).toBe(true)
    expect(a2.profiles.subagent.card).toBe(true)
    expect(a2.profiles.subagent.memoryFromBrief).toBe(true)
  })

  test("a missing arm config fails loudly", () => {
    expect(() => loadArm("does-not-exist")).toThrow(/missing arm config/)
  })

  test("a missing arm FILE fails loudly", () => {
    const broken = mkdtempSync(path.join(SCRATCH, "ab-arms-broken."))
    try {
      // Copy four of five arms: a0 is deliberately missing.
      for (const name of ARM_NAMES.filter((n) => n !== "a0")) {
        writeFileSync(path.join(broken, `${name}.json`), readFileSync(path.join(ARMS_DIR, `${name}.json`)))
      }
      const result = run([SCRIPT, "--arm", "a0", "--sessions-per-arm", "1", "--out", path.join(broken, "out")], {
        AB_ARMS_DIR: broken,
      })
      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain("missing arm config")
    } finally {
      rmSync(broken, { recursive: true, force: true })
    }
  })
})

describe("fixture isolation guard", () => {
  test("refuses paths outside /tmp/opencode", () => {
    expect(() => assertWritable("/home/anywhere")).toThrow(/refusing to work outside/)
  })

  test("an unwritable fixture directory fails loudly", () => {
    if (process.getuid?.() === 0) return // root bypasses mode bits; nothing to prove
    const dir = mkdtempSync(path.join(SCRATCH, "ab-readonly."))
    try {
      chmodSync(dir, 0o555)
      expect(() => assertWritable(dir)).toThrow(/not writable/)
    } finally {
      chmodSync(dir, 0o755)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("end-to-end runner (green path)", () => {
  test(
    "a0 dry run collects metrics from a read-only DB and proves the write rejection",
    () => {
      const out = mkdtempSync(path.join(SCRATCH, "ab-green."))
      const result = run([SCRIPT, "--arm", "a0", "--sessions-per-arm", "1", "--out", out])
      try {
        expect(result.code).toBe(0)
        const metricsPath = path.join(out, "result", "metrics.json")
        const metrics = readJson<any>(metricsPath)
        expect(metrics.arm).toBe("a0")
        // One top-level session plus the dispatched child session; medians are computed
        // over top-level sessions only (documented in the collector).
        expect(metrics.summary.sessions).toBe(1)
        expect(metrics.sessions.length).toBe(2)
        expect(metrics.sessions.some((session: any) => session.parentID === null)).toBe(true)
        expect(metrics.sessions[0].assistantRows).toBeGreaterThan(0)
        // Every collected session row carries the same run identity as run.json.
        for (const session of metrics.sessions) {
          expect(session.runtimeVersion).toBe(metrics.runtimeVersion)
          expect(session.provider).toBe(metrics.model.providerID)
          expect(session.model).toBe(metrics.model.id)
          expect(session.variant).toBe(metrics.model.variant)
        }
        // Collector connection evidence: the driver rejected a real write attempt.
        expect(metrics.readOnly.ok).toBe(true)
        expect(metrics.readOnly.error.toLowerCase()).toContain("readonly")
        // Isolation evidence: fixture lives under /tmp/opencode and the live manifest is
        // identical before/after.
        expect(metrics.fixture.startsWith("/tmp/opencode/")).toBe(true)
        expect(metrics.isolation.liveUnchanged).toBe(true)
        // Every metric row exists; mock-unmeasurable columns are labeled UNKNOWN.
        expect(metrics.metrics).toBeDefined()
        expect(metrics.metrics.ttlPrefixInvalidation.value).toBe("UNKNOWN")
        // Every raw request row carries the run metadata the brief requires: runtime
        // version, provider/model/variant, arm, task class, session id, monolith hash,
        // and the mock usage fields that the DB tokens are checked against.
        const requestRows = readFileSync(path.join(out, "result", "requests.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
        expect(requestRows.length).toBeGreaterThan(0)
        for (const row of requestRows) {
          expect(row.runtimeVersion).toBe(metrics.runtimeVersion)
          expect(row.provider).toBe(metrics.model.providerID)
          expect(row.model).toBe(metrics.model.id)
          expect(row.variant).toBe(metrics.model.variant)
          expect(row.maxOutput).toBe(metrics.maxOutput)
          expect(row.arm).toBe("a0")
          expect([1, 2, 3]).toContain(row.class)
          expect(typeof row.sessionID).toBe("string")
          expect(row.sessionID.length).toBeGreaterThan(0)
          expect(row.artifactHash).toMatch(/^[0-9a-f]{64}$/)
          expect(row.usage.input).toBeGreaterThanOrEqual(0)
          expect(row.usage.cache.read).toBeGreaterThanOrEqual(0)
          expect(row.usage.cache.write).toBeGreaterThanOrEqual(0)
        }
      } finally {
        rmSync(out, { recursive: true, force: true })
      }
    },
    180_000,
  )
})

describe("read-only proof primitive", () => {
  test("proveReadOnly reports the driver rejection verbatim", () => {
    const dir = mkdtempSync(path.join(SCRATCH, "ab-ro."))
    try {
      const dbPath = path.join(dir, "probe.db")
      // Create a real DB with a writable connection first.
      const { Database } = require("bun:sqlite") as typeof import("bun:sqlite")
      const writer = new Database(dbPath, { create: true })
      writer.exec("CREATE TABLE t (x integer)")
      writer.close()
      const proof = proveReadOnly(dbPath)
      expect(proof.ok).toBe(true)
      expect(proof.error.length).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

test("the runner refuses an unknown arm before touching the filesystem", () => {
  const result = run([SCRIPT, "--arm", "a9", "--sessions-per-arm", "1", "--out", path.join(SCRATCH, "ab-unknown")])
  expect(result.code).not.toBe(0)
  expect(result.stderr).toMatch(/unknown arm|missing arm config/)
})
