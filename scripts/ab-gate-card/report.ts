// scripts/ab-gate-card/report.ts — report generator for the PR-12 dry run.
//
// Reads every arm's metrics.json and prints the full §7.4 metric table (all twelve
// columns, every row), medians/p95, per-class spread, the hard-rule parity matrix,
// deny-rule totals, the isolation proof, and the [UNKNOWN] rows with their exact
// missing source. Nothing is fabricated: a mock-unmeasurable column stays UNKNOWN.
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { diffPaths, loadArm, readJson } from "./lib.ts"

type SessionMetrics = {
  sid: string
  index: number
  parentID: string | null
  family: string
  turns: number
  assistantRows: number
  tokens: { input: number; read: number; write: number; output: number; totalPrompt: number }
  gateRelatedUncachedInput: number
  cacheReadShare: number
  billedInputEquivalent: number
  prefixStability: { hashes: string[]; requests: number; stable: boolean; matchesArmArtifact: boolean }
  skillLoads: { mandated: number; requirement: number; voluntary: number }
  memoryReads: number
  ttl: { decisions: number; switches: number; kinds: Record<string, number> }
  denies: { total: number; byRule: Record<string, number> }
  requirementDenies: number
  accidentalDenies: number
  accidentalAllows: number
  firstUsefulActionMs: number | null
}

type ArmMetrics = {
  arm: string
  fixture: string
  runtimeVersion: string
  agent: string
  model: { providerID: string; id: string; variant: string }
  maxOutput: number
  tokenizer: string
  versions: { PLUGIN_VERSION: string; MONOLITH_VERSION: string; MONOLITH_SHA256: string }
  monolith: Record<string, { hash: string; tokens: number; cached: boolean; source: string } | null>
  config: {
    skills: { mandatory: string[]; orchestrator: string[] }
    gates: {
      tools: string[]
      readTargets: Array<{ key: string; suffix: string }>
      mcpRequirements: Array<{ prefix: string; skill: string }>
      argumentRules: Array<{ tool: string; field: string; equals: string | number | boolean }>
      leafDispatch: boolean
      memoryMandatePattern: string
    }
    monolithPosition: string
    cacheTtl: string
    profiles: Record<string, any>
  }
  sessions: SessionMetrics[]
  summary: Record<string, any>
  perClass: Array<{
    class: number
    requests: number
    totalPrompt: { min: number; median: number | null; max: number }
    gateRelatedUncachedInput: { min: number; median: number | null; max: number }
  }>
  metrics: Record<string, any>
  denies: { byRule: Record<string, number> }
  audit: Record<string, any>
  parity: { rows: Array<{ case: string; expected: string[]; harnessActual: string[]; dbActual: string[]; ok: boolean }>; harnessOk: boolean; dbOk: boolean }
  expectations: { total: number; allow: number; deny: number; mismatches: any[] }
  requests: { count: number; classes: number[] }
  checks: Record<string, boolean>
  unknowns: Array<{ metric: string; value: string; reason: string }>
  readOnly: { ok: boolean; error: string }
  isolation: { home: string; liveUnchanged: boolean; configFilesBefore: any[]; liveDbBefore: any; liveDbAfter: any }
  payload: any
}

const parseArgs = (argv: string[]): Record<string, string> => {
  const out: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`)
    const key = arg.slice(2)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for --${key}`)
    out[key] = value
    i += 1
  }
  return out
}

const num = (value: number | null | undefined, digits = 0): string => {
  if (value === null || value === undefined || Number.isNaN(value)) return "n/a"
  return digits === 0 ? String(Math.round(value)) : value.toFixed(digits)
}

const metricRows: Array<{ key: string; name: string }> = [
  { key: "gateRelatedUncachedInput", name: "Gate-related uncached input" },
  { key: "totalPromptTokens", name: "Total prompt tokens" },
  { key: "cacheReadShare", name: "Cache-read share" },
  { key: "hardRuleParity", name: "Hard-rule parity" },
  { key: "accidentalDenyRate", name: "Accidental deny rate" },
  { key: "timeToFirstUsefulAction", name: "Time to first useful action" },
  { key: "prefixStability", name: "Prefix stability" },
  { key: "voluntarySkillLoads", name: "Voluntary skill loads" },
  { key: "memoryReads", name: "Memory reads" },
  { key: "ttlDecisionsSwitches", name: "TTL decisions / switches" },
  { key: "billedInputEquivalent", name: "Billed input-equivalent" },
  { key: "ttlPrefixInvalidation", name: "TTL-prefix invalidation" },
]

const show = (value: unknown): string => {
  if (value === null || value === undefined) return "n/a"
  if (typeof value === "boolean") return value ? "yes" : "no"
  if (typeof value === "number") return String(Math.round(value * 1000) / 1000)
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

function main(): void {
  const args = parseArgs(process.argv.slice(2))
  if (!args.out) throw new Error("missing --out")
  const out = path.resolve(args.out)
  const arms = (args.arms ?? "a0 a1 a2 a2-auto a2-5m").split(/\s+/).filter(Boolean)
  const data = new Map<string, ArmMetrics>()
  for (const arm of arms) {
    data.set(arm, readJson<ArmMetrics>(path.join(out, arm, "result", "metrics.json")))
  }

  const lines: string[] = []
  const push = (line = ""): void => {
    lines.push(line)
  }

  push("# PR-12 — gate-card A/B dry run (2 sessions per arm)")
  push()
  push(
    "Generated by `scripts/ab-gate-card/report.ts` from five isolated arm runs. Provider usage is " +
      "**mock-scripted** (loopback mock, chars/4 tokenizer): it proves the harness and the assembled bytes, " +
      "NOT provider billing. The real 30-session campaign is owner-gated and is not part of this PR.",
  )
  push()
  push("## Arm definitions")
  push()
  push("| Arm | position | cache.ttl | mandatory/orchestrator | read targets | leafDispatch | profiles.orchestrator | leaf monolith |")
  push("| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |")
  for (const arm of arms) {
    const metrics = data.get(arm)!
    const cfg = metrics.config
    push(
      `| ${arm} | ${cfg.monolithPosition} | ${cfg.cacheTtl} | ${cfg.skills.mandatory.length}/${cfg.skills.orchestrator.length} | ` +
        `${cfg.gates.readTargets.length} | ${cfg.gates.leafDispatch} | ${JSON.stringify(cfg.profiles.orchestrator)} | ` +
        `${metrics.monolith.leaf === null ? "none" : `${metrics.monolith.leaf.tokens} tok`} |`,
    )
  }
  push()
  push("### A2-auto vs A2-5m (must differ only in `cache.ttl`)")
  push()
  const a2 = loadArm("a2").options
  const auto = loadArm("a2-auto").options
  const pinned = loadArm("a2-5m").options
  push(`- a2 → a2-auto diff: \`${diffPaths(a2, auto).join(", ") || "(none)"}\``)
  push(`- a2 → a2-5m diff: \`${diffPaths(a2, pinned).join(", ") || "(none)"}\``)
  push()
  push("## §7.4 metric table (per arm, session medians)")
  push()
  push("| Metric | " + arms.join(" | ") + " |")
  push("| :-- | " + arms.map(() => ":--").join(" | ") + " |")
  for (const row of metricRows) {
    const cells = arms.map((arm) => show(data.get(arm)!.metrics[row.key]?.value))
    push(`| ${row.name} | ${cells.join(" | ")} |`)
  }
  push()
  push("Sources: " + metricRows.map((row) => `${row.name} = ${data.get(arms[0]!)!.metrics[row.key]?.source ?? data.get(arms[0]!)!.metrics[row.key]?.reason}`).join("; ") + ".")
  push()
  push("## Per-session detail")
  push()
  push(
    "| Arm | Session | parent | storage | rows | total prompt | gate uncached | cache share | billed eq | TTFA ms | denies | requirement denies | skill loads m/rq/v | memory reads | TTL dec/sw | prefix stable |",
  )
  push("| :-- | :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | :--: | --: | :--: | :--: |")
  for (const arm of arms) {
    for (const session of data.get(arm)!.sessions) {
      push(
        `| ${arm} | ${session.sid} | ${session.parentID ?? "-"} | ${session.family} | ${session.assistantRows} | ` +
          `${num(session.tokens.totalPrompt)} | ${num(session.gateRelatedUncachedInput)} | ${num(session.cacheReadShare, 3)} | ` +
          `${num(session.billedInputEquivalent)} | ${num(session.firstUsefulActionMs)} | ${session.denies.total} | ` +
          `${session.requirementDenies} | ${session.skillLoads.mandated}/${session.skillLoads.requirement}/${session.skillLoads.voluntary} | ` +
          `${session.memoryReads} | ${session.ttl.decisions}/${session.ttl.switches} | ${session.prefixStability.stable ? "yes" : "NO"} |`,
      )
    }
  }
  push()
  push("## Summary medians / p95")
  push()
  push("| Arm | total prompt (med/p95) | gate uncached (med/p95) | cache share (med) | billed eq (med/p95) | TTFA (med/p95) | deny rate | parity | prefix all stable |")
  push("| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |")
  for (const arm of arms) {
    const metrics = data.get(arm)!
    const s = metrics.summary
    push(
      `| ${arm} | ${num(s.totalPromptTokens.median)} / ${num(s.totalPromptTokens.p95)} | ` +
        `${num(s.gateRelatedUncachedInput.median)} / ${num(s.gateRelatedUncachedInput.p95)} | ` +
        `${num(s.cacheReadShare.median, 3)} | ${num(s.billedInputEquivalent.median)} / ${num(s.billedInputEquivalent.p95)} | ` +
        `${num(s.timeToFirstUsefulAction.median)} / ${num(s.timeToFirstUsefulAction.p95)} | ${num(s.accidentalDenyRate, 4)} | ` +
        `${metrics.parity.dbOk ? "ok" : "FAIL"} | ${s.prefixStableAll ? "yes" : "NO"} |`,
    )
  }
  push()
  push("## Per-class spread (min / median / max across sessions)")
  push()
  push("| Arm | class | requests | total prompt | gate-related uncached |")
  push("| :-- | --: | --: | :-- | :-- |")
  for (const arm of arms) {
    for (const cls of data.get(arm)!.perClass) {
      push(
        `| ${arm} | ${cls.class} | ${cls.requests} | ${num(cls.totalPrompt.min)} / ${num(cls.totalPrompt.median)} / ${num(cls.totalPrompt.max)} | ` +
          `${num(cls.gateRelatedUncachedInput.min)} / ${num(cls.gateRelatedUncachedInput.median)} / ${num(cls.gateRelatedUncachedInput.max)} |`,
      )
    }
  }
  push()
  push("## Hard-rule parity matrix (re-derived from DB rows)")
  push()
  push("| Arm | Case | Expected | DB actual | Result |")
  push("| :-- | :-- | :-- | :-- | :-- |")
  for (const arm of arms) {
    for (const row of data.get(arm)!.parity.rows) {
      push(`| ${arm} | ${row.case} | ${row.expected.join(" → ")} | ${row.dbActual.join(" → ")} | ${row.ok ? "PASS" : "FAIL"} |`)
    }
  }
  push()
  push("## Deny-rule totals (workload sessions only)")
  push()
  push("| Arm | " + Array.from(new Set(arms.flatMap((arm) => Object.keys(data.get(arm)!.denies.byRule)))).join(" | ") + " |")
  push("| :-- | " + Array.from(new Set(arms.flatMap((arm) => Object.keys(data.get(arm)!.denies.byRule)))).map(() => "--:").join(" | ") + " |")
  const allRules = Array.from(new Set(arms.flatMap((arm) => Object.keys(data.get(arm)!.denies.byRule))))
  for (const arm of arms) {
    push(`| ${arm} | ${allRules.map((rule) => data.get(arm)!.denies.byRule[rule] ?? 0).join(" | ")} |`)
  }
  push()
  push("## Isolation proof")
  push()
  push("| Arm | fixture | live HOME | live config unchanged | DB write rejected | payload |")
  push("| :-- | :-- | :-- | :-- | :-- | :-- |")
  for (const arm of arms) {
    const metrics = data.get(arm)!
    const payload = metrics.payload as { skills?: { source?: string }; memory?: { source?: string } } | null
    push(
      `| ${arm} | \`${metrics.fixture}\` | \`${metrics.isolation.home}\` | ${metrics.isolation.liveUnchanged ? "yes (sha256)" : "NO"} | ` +
        `${metrics.readOnly.ok ? `yes: ${metrics.readOnly.error}` : "NO"} | ${payload?.skills?.source ?? "?"}/${payload?.memory?.source ?? "?"} |`,
    )
  }
  push()
  push("Live config files compared before/after: " + data.get(arms[0]!)!.isolation.configFilesBefore.map((entry: any) => `\`${entry.path}\` (${entry.exists ? entry.sha256!.slice(0, 12) : "missing"})`).join(", ") + ".")
  push()
  push("## [UNKNOWN] rows (exact missing source)")
  push()
  push("| Arm | Metric | Reason |")
  push("| :-- | :-- | :-- |")
  for (const arm of arms) {
    for (const unknown of data.get(arm)!.unknowns) {
      push(`| ${arm} | ${unknown.metric} | ${unknown.reason} |`)
    }
  }
  push()
  push("## Checks")
  push()
  push("| Arm | DB tokens = request log | parity (DB) | accidental deny rate | expectations mismatched | audit |")
  push("| :-- | :--: | :--: | --: | --: | :-- |")
  for (const arm of arms) {
    const metrics = data.get(arm)!
    push(
      `| ${arm} | ${metrics.checks.dbTokensMatchRequests ? "yes" : "NO"} | ${metrics.audit.observedDenyLines}/${metrics.audit.expectedDenies} | ` +
        `${num(metrics.summary.accidentalDenyRate, 4)} | ${metrics.expectations.mismatches.length} | ${metrics.audit.denyLines} deny lines, ${metrics.audit.ttlDecisionLines} ttl |`,
    )
  }
  push()
  push("## Notes")
  push()
  push("- Token counts are produced by the harness chars/4 mock tokenizer over the REAL assembled bytes; they are not provider tokens.")
  push("- TTFA is measured on the harness virtual clock (turn/tool ordering), not provider latency.")
  push("- TTL decisions in the dry run are real controller decisions over real cumulative usage; request gaps are sub-second, so no optimization switch is expected. The switch path is unit-tested in PR-11.")
  push("- Skills/memory embedded in the monolith are copied read-only from the live tree when available (`live-copy`); otherwise marked stubs are used. Provenance is recorded per arm.")
  push("- The sub-arm comparison (A2-auto vs A2-5m) is a dry-run smoke of the harness wiring; it cannot promote an arm and does not replace the owner-gated campaign.")

  const text = lines.join("\n") + "\n"
  writeFileSync(path.join(out, "report.md"), text)
  process.stdout.write(text)
}

main()
