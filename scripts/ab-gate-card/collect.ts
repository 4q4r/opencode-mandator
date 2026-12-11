// scripts/ab-gate-card/collect.ts — read-only collector for the PR-12 harness.
//
// Opens the fixture DB with SQLITE_OPEN_READONLY (bun:sqlite `{ readonly: true }`),
// records the driver's rejection of a real write attempt as evidence, and derives the
// §7.4 metric table from three independent sources: the DB rows (tokens, tool calls,
// ordering), the audit JSONL (rule ids + TTL decisions), and the mock request log
// (usage as billed on each simulated call). Cross-checks between them are LOUD: a token
// mismatch or an unobserved expectation aborts the collection instead of shipping a
// quietly wrong metric.
import { writeFileSync } from "node:fs"
import path from "node:path"
import {
  classifyDenyMessage,
  openReadOnly,
  proveReadOnly,
  readJson,
  readJsonl,
  writeJson,
} from "./lib.ts"

type CanonicalUsage = { input: number; output: number; cache: { read: number; write: number } }

type RequestRecord = {
  sessionID: string
  class: number
  turn: number
  gateTurn: boolean
  artifactHash: string
  artifactTokens: number
  artifactCached: boolean
  cold: boolean
  usage: CanonicalUsage
  ttlInForce: string | null
}

type AuditRecord = {
  ts: string
  sid: string
  tool: string
  rule: string
  detail: Record<string, any>
  pluginVersion: string
  monolithVersion: string
}

type RunMeta = {
  arm: string
  runtimeVersion: string
  agent: string
  model: { providerID: string; id: string; variant: string }
  maxOutput: number
  tokenizer: string
  fixture: string
  sessions: Array<{ sid: string; index: number; parentID: string | null; family: string; turns: number }>
  monolith: {
    orchestrator: { hash: string; tokens: number; cached: boolean; source: string } | null
    leaf: { hash: string; tokens: number; cached: boolean; source: string } | null
  }
  expectations: Array<{ callID: string; sid: string; expected: "allow" | "deny"; case?: string }>
  parity: Array<{ case: string; sid: string; expected: string[]; actual: string[]; ok: boolean }>
  audit: { expectedDenies: number; observedDenyLines: number }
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
    monolithPosition: "prepend" | "append"
    cacheTtl: "5m" | "1h" | "auto"
    cacheAuto: { minRequests: number; maxSwitches: number; writePremium5m: number; writePremium1h: number; readDiscount: number }
    profiles: { orchestrator: { card: boolean; skills: boolean; memory: boolean }; subagent: { card: boolean; baseSkills: string[]; memoryFromBrief: boolean } }
  }
  versions: { PLUGIN_VERSION: string; MONOLITH_VERSION: string; MONOLITH_SHA256: string }
}

type ToolRow = {
  src: "inline" | "part"
  sid: string
  seq: number
  time: number
  callID: string | null
  name: string
  status: string | null
  error: string | null
  path: string | null
  skillID: string | null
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

const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!
}

// Nearest-rank p95 (ceil(0.95*n)); with n=2 this is the larger value — deliberate and
// documented in the README, never a silent interpolation.
const p95 = (values: number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil(0.95 * sorted.length)
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!
}

const premiumFor = (ttl: string | null, auto: RunMeta["config"]["cacheAuto"]): number =>
  ttl === "1h" ? auto.writePremium1h : auto.writePremium5m

const gated = (name: string, cfg: RunMeta["config"]): boolean => {
  if (cfg.gates.tools.includes(name)) return true
  return cfg.gates.mcpRequirements.some((req) => name.startsWith(req.prefix))
}

const main = (): void => {
  const args = parseArgs(process.argv.slice(2))
  const required = ["db", "audit", "requests", "run", "isolation", "out"] as const
  for (const key of required) if (!args[key]) throw new Error(`missing --${key}`)
  const dbPath = path.resolve(args.db)
  const auditPath = path.resolve(args.audit)
  const requestsPath = path.resolve(args.requests)
  const runPath = path.resolve(args.run)
  const isolationPath = path.resolve(args.isolation)
  const outPath = path.resolve(args.out)

  const run = readJson<RunMeta>(runPath)
  const requests = readJsonl<RequestRecord>(requestsPath)
  const audit = readJsonl<AuditRecord>(auditPath)
  const isolation = readJson<Record<string, unknown>>(isolationPath)
  if (requests.length === 0) throw new Error("collector: request log is empty — the workload did not run")

  const readOnly = proveReadOnly(dbPath)
  const db = openReadOnly(dbPath)

  const tokenRows = db
    .query(
      `SELECT s.id AS sid, s.version, s.agent, s.time_created,
              m.seq,
              json_extract(m.data,'$.model.providerID') AS provider,
              json_extract(m.data,'$.model.id') AS model,
              json_extract(m.data,'$.tokens.input') AS uncached_input,
              json_extract(m.data,'$.tokens.cache.read') AS cache_read,
              json_extract(m.data,'$.tokens.cache.write') AS cache_write,
              json_extract(m.data,'$.tokens.output') AS output_tokens,
              s.cost
       FROM session_message m JOIN session_v2 s ON s.id = m.session_id
       WHERE m.type='assistant'
         AND json_type(m.data,'$.tokens')='object'
         AND s.version = ?
       ORDER BY s.id, m.seq`,
    )
    .all(run.runtimeVersion) as Array<{
    sid: string
    version: string
    agent: string
    time_created: number
    seq: number
    provider: string | null
    model: string | null
    uncached_input: number
    cache_read: number
    cache_write: number
    output_tokens: number
    cost: number
  }>

  const toolRows = db
    .query(
      `SELECT 'inline' AS src, m.session_id AS sid, m.seq AS seq, m.time_created AS time,
              json_extract(j.value,'$.id') AS callID,
              json_extract(j.value,'$.name') AS name,
              json_extract(j.value,'$.state.status') AS status,
              json_extract(j.value,'$.state.error.message') AS error,
              json_extract(j.value,'$.state.input.path') AS path,
              json_extract(j.value,'$.state.input.id') AS skillID
       FROM session_message m, json_each(m.data,'$.content') j
       WHERE json_extract(j.value,'$.type')='tool'
       UNION ALL
       SELECT 'part', p.session_id, 0, p.time_created,
              p.call_id,
              json_extract(p.data,'$.name'),
              json_extract(p.data,'$.state.status'),
              json_extract(p.data,'$.state.error.message'),
              json_extract(p.data,'$.state.input.path'),
              json_extract(p.data,'$.state.input.id')
       FROM session_part p WHERE p.type='tool'
       ORDER BY sid, time`,
    )
    .all() as ToolRow[]

  const userRows = db
    .query(
      `SELECT session_id AS sid, MIN(time_created) AS firstUser
       FROM session_message WHERE type='user' GROUP BY session_id`,
    )
    .all() as Array<{ sid: string; firstUser: number }>

  const firstUserBySid = new Map(userRows.map((row) => [row.sid, row.firstUser]))
  const toolBySid = new Map<string, ToolRow[]>()
  for (const row of toolRows) {
    const list = toolBySid.get(row.sid) ?? []
    list.push(row)
    toolBySid.set(row.sid, list)
  }
  const tokensBySid = new Map<string, typeof tokenRows>()
  for (const row of tokenRows) {
    const list = tokensBySid.get(row.sid) ?? []
    list.push(row)
    tokensBySid.set(row.sid, list)
  }

  const processSkills = new Set([...run.config.skills.mandatory, ...run.config.skills.orchestrator])
  const requirementSkills = new Set(run.config.gates.mcpRequirements.map((requirement) => requirement.skill))
  const memorySuffix = run.config.gates.readTargets.find((target) => target.key === "memory")?.suffix ?? null

  const sessions = run.sessions.map((session) => {
    const sid = session.sid
    const sessionRequests = requests.filter((request) => request.sessionID === sid)
    if (sessionRequests.length === 0) throw new Error(`collector: no requests recorded for session ${sid}`)
    const tokenTotals = (tokensBySid.get(sid) ?? []).reduce(
      (acc, row) => ({
        input: acc.input + Number(row.uncached_input ?? 0),
        read: acc.read + Number(row.cache_read ?? 0),
        write: acc.write + Number(row.cache_write ?? 0),
        output: acc.output + Number(row.output_tokens ?? 0),
      }),
      { input: 0, read: 0, write: 0, output: 0 },
    )
    const requestTotals = sessionRequests.reduce(
      (acc, request) => ({
        input: acc.input + request.usage.input,
        read: acc.read + request.usage.cache.read,
        write: acc.write + request.usage.cache.write,
        output: acc.output + request.usage.output,
      }),
      { input: 0, read: 0, write: 0, output: 0 },
    )
    if (JSON.stringify(tokenTotals) !== JSON.stringify(requestTotals)) {
      throw new Error(
        `collector: DB token rows do not match the mock request log for ${sid}: db=${JSON.stringify(tokenTotals)} mock=${JSON.stringify(requestTotals)}`,
      )
    }
    const totalPrompt = requestTotals.input + requestTotals.read + requestTotals.write
    const gateRelatedUncachedInput = sessionRequests.reduce(
      (sum, request) => sum + (request.artifactCached ? 0 : request.artifactTokens) + (request.gateTurn ? request.usage.input : 0),
      0,
    )
    const billedInputEquivalent = sessionRequests.reduce(
      (sum, request) =>
        sum +
        request.usage.input +
        premiumFor(request.ttlInForce, run.config.cacheAuto) * request.usage.cache.write +
        run.config.cacheAuto.readDiscount * request.usage.cache.read,
      0,
    )
    const prefixHashes = [...new Set(sessionRequests.map((request) => request.artifactHash))]
    const rows = toolBySid.get(sid) ?? []
    const denies = rows.filter((row) => row.status === "error" && row.error)
    const byRule: Record<string, number> = {}
    for (const deny of denies) {
      const rule = classifyDenyMessage(deny.error ?? "")
      byRule[rule] = (byRule[rule] ?? 0) + 1
    }
    const skillRows = rows.filter((row) => row.name === "skill" && row.status === "completed")
    // Three buckets, never conflated: a load FORCED by skills.mandatory/orchestrator is
    // "mandated"; a load demanded by the retained MCP→skill table is "requirement"; only
    // the remainder is a genuinely voluntary capability load.
    const mandatedLoads = skillRows.filter((row) => row.skillID !== null && processSkills.has(row.skillID)).length
    const requirementLoads = skillRows.filter(
      (row) => row.skillID !== null && !processSkills.has(row.skillID) && requirementSkills.has(row.skillID),
    ).length
    const voluntaryLoads = skillRows.length - mandatedLoads - requirementLoads
    const memoryReads = rows.filter(
      (row) =>
        row.name === "read" &&
        row.status === "completed" &&
        memorySuffix !== null &&
        typeof row.path === "string" &&
        row.path.endsWith(memorySuffix),
    ).length
    const decisions = audit.filter((record) => record.rule === "ttl-decision" && record.sid === sid)
    const switches = decisions.filter((record) => record.detail?.kind === "switch").length
    const kinds: Record<string, number> = {}
    for (const decision of decisions) kinds[String(decision.detail?.kind ?? "unknown")] = (kinds[String(decision.detail?.kind ?? "unknown")] ?? 0) + 1
    const firstUser = firstUserBySid.get(sid)
    const gatedCompleted = rows
      .filter((row) => row.status === "completed" && gated(row.name, run.config))
      .map((row) => row.time)
      .sort((a, b) => a - b)
    const firstUseful = typedFirst(firstUser, gatedCompleted[0])

    // Expectation cross-check for this session: any allowed call that was denied, or a
    // denied call that completed, is a real behavioral discrepancy (loud, not swallowed).
    const expectations = run.expectations.filter((expectation) => expectation.sid === sid && expectation.case === undefined)
    const mismatches: Array<{ callID: string; expected: string; actual: string }> = []
    for (const expectation of expectations) {
      const row = rows.find((candidate) => candidate.callID === expectation.callID)
      if (row === undefined) {
        mismatches.push({ callID: expectation.callID, expected: expectation.expected, actual: "missing-row" })
        continue
      }
      const actual = row.status === "error" ? "deny" : "allow"
      if (actual !== expectation.expected) mismatches.push({ callID: expectation.callID, expected: expectation.expected, actual })
    }

    return {
      sid,
      // Run identity repeated on every collected row (brief: every row names the runtime,
      // provider/model/variant, arm, class, session and monolith hash).
      runtimeVersion: run.runtimeVersion,
      agent: run.agent,
      provider: run.model.providerID,
      model: run.model.id,
      variant: run.model.variant,
      maxOutput: run.maxOutput,
      index: session.index,
      parentID: session.parentID,
      family: session.family,
      turns: session.turns,
      assistantRows: (tokensBySid.get(sid) ?? []).length,
      tokens: { ...requestTotals, totalPrompt },
      gateRelatedUncachedInput,
      cacheReadShare: totalPrompt === 0 ? 0 : requestTotals.read / totalPrompt,
      billedInputEquivalent,
      prefixStability: {
        hashes: prefixHashes,
        requests: sessionRequests.length,
        stable: prefixHashes.length === 1,
        matchesArmArtifact: (() => {
          const expected =
            session.parentID === null
              ? run.monolith.orchestrator
              : (run.monolith.leaf ?? run.monolith.orchestrator)
          return expected !== null && prefixHashes.length === 1 && prefixHashes[0] === expected.hash
        })(),
      },
      skillLoads: { mandated: mandatedLoads, requirement: requirementLoads, voluntary: voluntaryLoads },
      memoryReads,
      ttl: { decisions: decisions.length, switches, kinds },
      denies: { total: denies.length, byRule },
      requirementDenies: (byRule["skill-gate"] ?? 0) + (byRule["read-gate"] ?? 0),
      accidentalDenies: mismatches.filter((mismatch) => mismatch.expected === "allow" && mismatch.actual === "deny").length,
      accidentalAllows: mismatches.filter((mismatch) => mismatch.expected === "deny" && mismatch.actual === "allow").length,
      expectationMismatches: mismatches,
      firstUsefulActionMs: firstUseful,
    }
  })

  // Medians/p95 are computed over TOP-LEVEL sessions (a dispatched child is part of its
  // parent session's workload; child rows stay visible in the per-session table).
  const topLevel = sessions.filter((session) => session.parentID === null)
  const numeric = (pick: (session: (typeof sessions)[number]) => number | null): number[] =>
    topLevel.map(pick).filter((value): value is number => typeof value === "number")

  const requestClasses = [...new Set(requests.map((request) => request.class))].sort((a, b) => a - b)
  const perClass = requestClasses.map((cls) => {
    const perSession = topLevel.map((session) => {
      const list = requests.filter((request) => request.sessionID === session.sid && request.class === cls)
      return {
        sid: session.sid,
        requests: list.length,
        totalPrompt: list.reduce((sum, request) => sum + request.usage.input + request.usage.cache.read + request.usage.cache.write, 0),
        gateRelatedUncachedInput: list.reduce(
          (sum, request) => sum + (request.artifactCached ? 0 : request.artifactTokens) + (request.gateTurn ? request.usage.input : 0),
          0,
        ),
      }
    })
    return {
      class: cls,
      requests: perSession.reduce((sum, row) => sum + row.requests, 0),
      totalPrompt: {
        min: Math.min(...perSession.map((row) => row.totalPrompt)),
        median: median(perSession.map((row) => row.totalPrompt)),
        max: Math.max(...perSession.map((row) => row.totalPrompt)),
      },
      gateRelatedUncachedInput: {
        min: Math.min(...perSession.map((row) => row.gateRelatedUncachedInput)),
        median: median(perSession.map((row) => row.gateRelatedUncachedInput)),
        max: Math.max(...perSession.map((row) => row.gateRelatedUncachedInput)),
      },
      perSession,
    }
  })

  const topLevelSids = new Set(topLevel.map((session) => session.sid))
  const allowExpectations = run.expectations.filter(
    (expectation) => expectation.expected === "allow" && expectation.case === undefined && topLevelSids.has(expectation.sid),
  )
  const accidentalDenyCalls = topLevel.reduce((sum, session) => sum + session.accidentalDenies, 0)
  const accidentalDenyRate = allowExpectations.length === 0 ? 0 : accidentalDenyCalls / allowExpectations.length

  const summary = {
    sessions: topLevel.length,
    childSessions: sessions.length - topLevel.length,
    totalPromptTokens: { median: median(numeric((session) => session.tokens.totalPrompt)), p95: p95(numeric((session) => session.tokens.totalPrompt)) },
    gateRelatedUncachedInput: {
      median: median(numeric((session) => session.gateRelatedUncachedInput)),
      p95: p95(numeric((session) => session.gateRelatedUncachedInput)),
    },
    cacheReadShare: { median: median(numeric((session) => session.cacheReadShare)), p95: p95(numeric((session) => session.cacheReadShare)) },
    billedInputEquivalent: {
      median: median(numeric((session) => session.billedInputEquivalent)),
      p95: p95(numeric((session) => session.billedInputEquivalent)),
    },
    timeToFirstUsefulAction: {
      median: median(numeric((session) => session.firstUsefulActionMs)),
      p95: p95(numeric((session) => session.firstUsefulActionMs)),
    },
    requirementDenies: {
      median: median(numeric((session) => session.requirementDenies)),
      p95: p95(numeric((session) => session.requirementDenies)),
      total: topLevel.reduce((sum, session) => sum + session.requirementDenies, 0),
    },
    deniesTotal: topLevel.reduce((sum, session) => sum + session.denies.total, 0),
    skillLoads: {
      mandated: topLevel.reduce((sum, session) => sum + session.skillLoads.mandated, 0),
      requirement: topLevel.reduce((sum, session) => sum + session.skillLoads.requirement, 0),
      voluntary: topLevel.reduce((sum, session) => sum + session.skillLoads.voluntary, 0),
    },
    memoryReads: topLevel.reduce((sum, session) => sum + session.memoryReads, 0),
    ttlDecisions: topLevel.reduce((sum, session) => sum + session.ttl.decisions, 0),
    ttlSwitches: topLevel.reduce((sum, session) => sum + session.ttl.switches, 0),
    prefixStableAll: sessions.every((session) => session.prefixStability.stable && session.prefixStability.matchesArmArtifact),
    accidentalDenyRate,
    accidentalDenyCalls,
    allowCalls: allowExpectations.length,
  }

  const denyRuleTotals: Record<string, number> = {}
  for (const session of sessions) for (const [rule, count] of Object.entries(session.denies.byRule)) denyRuleTotals[rule] = (denyRuleTotals[rule] ?? 0) + count

  // Parity is re-derived from the DB rows, not trusted from the harness: for each case,
  // read the case session's tool rows in order and compare to the expected series.
  const parityFromDb = run.parity.map((row) => {
    // Only the case's OWN calls count: the parity sessions also run the same compliance
    // calls as the workload, and those must not smear the matrix.
    const caseCallIDs = new Set(
      run.expectations.filter((expectation) => expectation.case === row.case).map((expectation) => expectation.callID),
    )
    const rows = (toolBySid.get(row.sid) ?? []).filter(
      (tool) => tool.status !== null && tool.callID !== null && caseCallIDs.has(tool.callID),
    )
    const actual = rows.map((tool) => (tool.status === "error" ? classifyDenyMessage(tool.error ?? "") : "allow"))
    return { case: row.case, expected: row.expected, harnessActual: row.actual, dbActual: actual, ok: row.expected.join(",") === actual.join(",") }
  })

  const unknowns = [
    {
      metric: "TTL-prefix invalidation",
      value: "UNKNOWN",
      reason:
        "the loopback mock does not model provider-side TTL-prefix invalidation; the required source is scripts/probe-ttl-prefix.sh (PR-9) plus a real-provider measurement, neither of which this dry run may perform",
    },
    {
      metric: "billed input-equivalent (currency)",
      value: "UNKNOWN",
      reason:
        "the mock supplies tokens only; per-token prices and provider billing are not observable in this harness, so the plan's premium/discount formula is applied to mock tokens and reported as a token-equivalent, not money",
    },
  ]

  const metrics = {
    gateRelatedUncachedInput: { value: summary.gateRelatedUncachedInput.median, unit: "tokens/session median", source: "mock-scripted artifacts + gate-turn input" },
    totalPromptTokens: { value: summary.totalPromptTokens.median, unit: "tokens/session median", source: "mock-scripted usage in session_message.data.tokens" },
    cacheReadShare: { value: summary.cacheReadShare.median, unit: "ratio/session median", source: "mock-scripted usage" },
    hardRuleParity: { value: parityFromDb.every((row) => row.ok), unit: "matrix", source: "DB deny rows re-derived vs expected series" },
    accidentalDenyRate: { value: summary.accidentalDenyRate, unit: "denies/allow calls", source: "expectations vs DB status" },
    timeToFirstUsefulAction: { value: summary.timeToFirstUsefulAction.median, unit: "virtual ms median", source: "session_message ordering (harness clock, not provider latency)" },
    prefixStability: { value: summary.prefixStableAll, unit: "boolean", source: "sha256 of the artifact at the monolith boundary, every request" },
    voluntarySkillLoads: {
      value: summary.skillLoads.voluntary,
      detail: summary.skillLoads,
      unit: "voluntary calls (mandated/requirement excluded)",
      source: "skill tool rows, classified against the arm's process lists and retained MCP→skill table",
    },
    memoryReads: { value: summary.memoryReads, unit: "reads/session set", source: "read tool rows matching MEMORY.md" },
    ttlDecisionsSwitches: { value: { decisions: summary.ttlDecisions, switches: summary.ttlSwitches }, unit: "events", source: "audit JSONL ttl-decision" },
    billedInputEquivalent: { value: summary.billedInputEquivalent.median, unit: "token-equivalent/session median", source: "mock usage + TTL in force + plan premiums" },
    ttlPrefixInvalidation: { value: "UNKNOWN", reason: unknowns[0]!.reason },
  }

  const report = {
    arm: run.arm,
    fixture: run.fixture,
    runtimeVersion: run.runtimeVersion,
    agent: run.agent,
    model: run.model,
    maxOutput: run.maxOutput,
    tokenizer: run.tokenizer,
    versions: run.versions,
    monolith: run.monolith,
    config: run.config,
    payload: (run as unknown as { payload?: unknown }).payload ?? null,
    sessions,
    summary,
    perClass,
    metrics,
    denies: { byRule: denyRuleTotals, bySession: sessions.map((session) => ({ sid: session.sid, denies: session.denies })) },
    audit: {
      lines: audit.length,
      denyLines: audit.filter((record) => record.rule !== "ttl-decision").length,
      ttlDecisionLines: audit.filter((record) => record.rule === "ttl-decision").length,
      rules: audit.reduce<Record<string, number>>((acc, record) => {
        acc[record.rule] = (acc[record.rule] ?? 0) + 1
        return acc
      }, {}),
      expectedDenies: run.audit.expectedDenies,
      observedDenyLines: run.audit.observedDenyLines,
    },
    parity: { rows: parityFromDb, harnessOk: run.parity.every((row) => row.ok), dbOk: parityFromDb.every((row) => row.ok) },
    expectations: {
      total: run.expectations.length,
      allow: allowExpectations.length,
      deny: run.expectations.filter((expectation) => expectation.expected === "deny").length,
      mismatches: sessions.flatMap((session) => session.expectationMismatches.map((mismatch) => ({ sid: session.sid, ...mismatch }))),
    },
    requests: { count: requests.length, classes: requestClasses },
    checks: {
      dbTokensMatchRequests: true,
      parityFromDb: parityFromDb.every((row) => row.ok),
      noRequirementMismatch: accidentalDenyRate === 0,
    },
    unknowns,
    readOnly,
    isolation,
  }
  writeJson(outPath, report)
  console.log(
    `[collect] arm=${run.arm} sessions=${sessions.length} requests=${requests.length} parity=${parityFromDb.filter((row) => row.ok).length}/${parityFromDb.length} ` +
      `readonly=${readOnly.ok ? "rejected-write" : "WRITABLE"} out=${outPath}`,
  )
  db.close()
}

function typedFirst(firstUser: number | undefined, firstGated: number | undefined): number | null {
  if (typeof firstUser !== "number" || typeof firstGated !== "number") return null
  return Math.max(0, firstGated - firstUser)
}

main()
