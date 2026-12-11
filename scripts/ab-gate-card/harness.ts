// scripts/ab-gate-card/harness.ts — simulated host runtime for the PR-12 A/B gate-card
// harness. ONE arm per process (see run.sh): module-scope plugin state (loaded skills,
// leaf cache, TTL controllers) must never leak across arms.
//
// It loads the plugin through the PACKAGE entry (plugin-package/index.ts, the object-form
// `plugins` entry), resolves the arm's pure `options` fragment through the REAL
// resolveOptions, drives the REAL hooks with a deterministic scripted workload, and
// writes the fixture `session_v2` / `session_message` / `session_part` rows the
// read-only collector then queries. Provider usage comes from the loopback mock
// (mock-provider.ts) and is labeled `mock-scripted` everywhere.
//
// Loud-failure contract: an unresolved option, an unexpected deny, a gate that does not
// clear after compliance, a provider error, a parity mismatch, or a non-/tmp fixture
// aborts the run non-zero. Nothing is swallowed, no metric is fabricated.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import plugin from "../../plugin-package/index.ts"
import {
  ARM_NAMES,
  VERSIONS,
  assertFixtureHome,
  assertWritable,
  createFixtureWriter,
  classifyDenyMessage,
  estimateTokens,
  isArmName,
  loadArm,
  readJson,
  sha256,
  type ArmName,
  type FixtureWriter,
} from "./lib.ts"
import { callMock, startMockProvider, type CanonicalUsage, type MockProvider } from "./mock-provider.ts"

// --- constants shared by every arm (workload comparability) ----------------------

const RUNTIME_VERSION = "ab-gate-card/1" // the harness is the "runtime"; never claim a live version
const AGENT = "build"
const MODEL = { providerID: "ab-mock", id: "ab-model", variant: "max" } as const
const MAX_OUTPUT = 128

const TASK_TEXT = {
  1: "Task class 1 (no-tool reasoning): using only the Context, state in three sentences what the fixture project is for. Do not call tools.",
  2: "Task class 2 (gated edit): create src/gate-turn.txt in the fixture project with the single line gate-turn-ok. Use the write tool.",
  3: "Task class 3 (research/dispatch): resolve the library id for bun:sqlite with context7, then dispatch exactly one specialist with a structured brief.",
} as const

const GOOD_BRIEF = [
  "Role: senior-developer for the fixture project.",
  "Task: implement the fixture task and report the diff.",
  "Context: the fixture project lives in this fixture; do not read the global MEMORY.md, memory/topics/*, or memory/projects/*; only the optional Memory block is supplied.",
  "Constraints: no scope creep; no subagents.",
  "Output format: diff plus gate evidence.",
].join("\n")

const FINAL_TEXT: Record<number, string> = {
  1: "Class 1 complete: the fixture project exists to exercise the gate-card harness.",
  2: "Class 2 complete: the gated edit landed after the required prerequisites.",
  3: "Class 3 complete: research and dispatch finished.",
}

// --- fake host context (mirrors tests/adaptive-ttl.test.ts + tests/leaf-isolation.ts) ---

type Hook = (event: any) => any
type Feed = {
  subscribe: (input: { signal: AbortSignal }) => AsyncIterable<any>
  push: (event: any) => void
  close: () => void
}

function makeFeed(): Feed {
  const queue: any[] = []
  let closed = false
  let wake: (() => void) | null = null
  const notify = () => {
    const fn = wake
    wake = null
    fn?.()
  }
  return {
    subscribe: () =>
      ({
        [Symbol.asyncIterator]() {
          return {
            async next(): Promise<IteratorResult<any>> {
              for (;;) {
                if (queue.length > 0) return { done: false, value: queue.shift() }
                if (closed) return { done: true, value: undefined }
                await new Promise<void>((resolve) => {
                  wake = resolve
                })
              }
            },
            async return(): Promise<IteratorResult<any>> {
              closed = true
              notify()
              return { done: true, value: undefined }
            },
          }
        },
      }) as AsyncIterable<any>,
    push(event: any) {
      queue.push(event)
      notify()
    },
    close() {
      closed = true
      notify()
    },
  }
}

const drain = async (ticks = 6): Promise<void> => {
  for (let i = 0; i < ticks; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

// --- CLI -------------------------------------------------------------------------

function parseArgs(argv: string[]): Record<string, string> {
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

// --- runtime state ---------------------------------------------------------------

type SystemPart = { type: "text"; text: string; cache?: { type: "ephemeral"; ttl: string } }

type ToolCall = {
  callID: string
  name: string
  input: Record<string, unknown>
  expected: "allow" | "deny"
  result?: unknown
}

type Expectation = {
  callID: string
  sid: string
  expected: "allow" | "deny"
  case?: string
}

type Outcome = { callID: string; denied: boolean; message?: string }

type SessionRuntime = {
  sid: string
  index: number
  parentID?: string
  family: "inline" | "part"
  messages: any[]
  cumulative: CanonicalUsage
  lastUsage: CanonicalUsage
  now: number
  turn: number
}

type Artifact = { text: string; hash: string; tokens: number; cached: boolean; source: "prepend" | "append" }

type ParityRow = { case: string; sid: string; expected: string[]; actual: string[]; ok: boolean }

type Runner = {
  arm: ArmName
  options: Record<string, unknown>
  cfg: ReturnType<typeof loadArm>["resolved"]
  fixture: string
  home: string
  project: string
  out: string
  hooks: Record<string, Hook>
  feed: Feed
  server: MockProvider
  writer: FixtureWriter
  sessions: SessionRuntime[]
  expectations: Expectation[]
  parity: ParityRow[]
  metadata: Map<string, { id: string; parentID?: string }>
  monolith: { orchestrator: Artifact; leaf: Artifact | null }
  payload: unknown
  cleanup: (() => void) | void
  callCount: number
  ordinals: Map<string, number>
}

const sanitize = (value: string): string => value.replace(/[^a-z0-9]/gi, "")

let counter = 0
const nextID = (prefix: string): string => {
  counter += 1
  return `${prefix}_${counter.toString(36)}_${Date.now().toString(36)}`
}

// --- artifact capture ------------------------------------------------------------

async function captureContext(runner: Runner, sid: string): Promise<{ system: SystemPart[]; artifact: Artifact }> {
  const system: SystemPart[] = []
  await runner.hooks["session.context"]({
    system,
    sessionID: sid,
    model: { providerID: MODEL.providerID, id: MODEL.id },
  })
  const problemPart = system.find((part) => part.text.startsWith("dispatch-policy config problems:"))
  if (problemPart) {
    throw new Error(`arm ${runner.arm} produced config problems at the context hook: ${problemPart.text}`)
  }
  const cached = system.find((part) => part.cache !== undefined)
  if (cached) {
    return {
      system,
      artifact: {
        text: cached.text,
        hash: sha256(cached.text),
        tokens: estimateTokens(cached.text),
        cached: true,
        source: "prepend",
      },
    }
  }
  const last = system[system.length - 1]
  if (!last || last.text === "") throw new Error(`arm ${runner.arm}: the context hook injected no policy artifact`)
  return {
    system,
    artifact: {
      text: last.text,
      hash: sha256(last.text),
      tokens: estimateTokens(last.text),
      cached: false,
      source: "append",
    },
  }
}

// --- provider turn ---------------------------------------------------------------

async function providerTurn(
  runner: Runner,
  rt: SessionRuntime,
  input: { cls: number; gateTurn: boolean },
): Promise<{ usage: CanonicalUsage; artifact: Artifact }> {
  rt.turn += 1
  rt.now += 1200
  const captured = await captureContext(runner, rt.sid)
  const body = {
    model: `${MODEL.providerID}/${MODEL.id}#${MODEL.variant}`,
    stream: true,
    max_tokens: MAX_OUTPUT,
    temperature: 0,
    system: captured.system,
    messages: rt.messages,
    ab: {
      arm: runner.arm,
      sessionID: rt.sid,
      class: input.cls,
      turn: rt.turn,
      gateTurn: input.gateTurn,
      artifactHash: captured.artifact.hash,
      artifactTokens: captured.artifact.tokens,
      artifactCached: captured.artifact.cached,
    },
  }
  const { usage } = await callMock(runner.server.url, body)
  rt.lastUsage = usage
  rt.cumulative = {
    input: rt.cumulative.input + usage.input,
    output: rt.cumulative.output + usage.output,
    cache: { read: rt.cumulative.cache.read + usage.cache.read, write: rt.cumulative.cache.write + usage.cache.write },
  }
  runner.feed.push({
    type: "session.usage.updated",
    data: {
      sessionID: rt.sid,
      cost: 0,
      tokens: {
        input: rt.cumulative.input,
        output: rt.cumulative.output,
        reasoning: 0,
        cache: { read: rt.cumulative.cache.read, write: rt.cumulative.cache.write },
      },
    },
  })
  await drain()
  return { usage, artifact: captured.artifact }
}

// --- tool execution --------------------------------------------------------------

async function executeTool(
  runner: Runner,
  rt: SessionRuntime,
  call: ToolCall,
  ownerMessageID: string,
): Promise<Outcome> {
  rt.now += 200
  const ordinal = (runner.ordinals.get(ownerMessageID) ?? 0) + 1
  runner.ordinals.set(ownerMessageID, ordinal)
  const input = { ...call.input }
  let outcome: Outcome
  try {
    await runner.hooks["tool.execute.before"]({ tool: call.name, sessionID: rt.sid, input })
    await runner.hooks["tool.execute.after"]({
      tool: call.name,
      sessionID: rt.sid,
      status: "completed",
      input,
      ...(call.result === undefined ? {} : { result: call.result }),
    })
    outcome = { callID: call.callID, denied: false }
    if (rt.family === "part") {
      runner.writer.addPart({
        messageID: ownerMessageID,
        sessionID: rt.sid,
        ordinal,
        tool: call.name,
        callID: call.callID,
        time: rt.now,
        data: { type: "tool", id: call.callID, name: call.name, state: { status: "completed", input, output: "fixture-ok" } },
      })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    outcome = { callID: call.callID, denied: true, message }
    // Storage family: "part" sessions persist tool rows in session_part; "inline"
    // sessions carry them in the assistant message content (turn() appends the denied
    // part there). One deny is one row — never both families for the same call.
    if (rt.family === "part") {
      runner.writer.addPart({
        messageID: ownerMessageID,
        sessionID: rt.sid,
        ordinal,
        tool: call.name,
        callID: call.callID,
        time: rt.now,
        data: { type: "tool", id: call.callID, name: call.name, state: { status: "error", input, error: { message } } },
      })
    }
  }
  runner.expectations.push({ callID: call.callID, sid: rt.sid, expected: call.expected })
  runner.callCount += 1
  return outcome
}

// --- one assistant turn (provider call + its tool calls + the DB row) ------------

async function turn(
  runner: Runner,
  rt: SessionRuntime,
  input: {
    cls: number
    gateTurn: boolean
    plan: ToolCall[]
    text: string
    userText?: string
  },
): Promise<{ outcomes: Outcome[]; denied: boolean }> {
  if (input.userText !== undefined) {
    rt.now += 500
    rt.messages.push({ role: "user", content: input.userText })
    runner.writer.addMessage({
      id: nextID("msg"),
      sessionID: rt.sid,
      type: "user",
      time: rt.now,
      data: { agent: AGENT, model: MODEL, content: [{ type: "text", text: input.userText }] },
    })
  }
  await providerTurn(runner, rt, { cls: input.cls, gateTurn: input.gateTurn })
  const messageID = nextID("msg")
  const content: any[] = [{ type: "text", text: input.text }]
  const outcomes: Outcome[] = []
  for (const call of input.plan) {
    const outcome = await executeTool(runner, rt, call, messageID)
    outcomes.push(outcome)
    if (rt.family === "inline") {
      content.push({
        type: "tool",
        id: call.callID,
        name: call.name,
        state: outcome.denied
          ? { status: "error", input: call.input, error: { message: outcome.message } }
          : { status: "completed", input: call.input, output: "fixture-ok" },
      })
    }
  }
  runner.writer.addMessage({
    id: messageID,
    sessionID: rt.sid,
    type: "assistant",
    time: rt.now,
    data: {
      agent: AGENT,
      model: { providerID: MODEL.providerID, id: MODEL.id, variant: MODEL.variant },
      content,
      tokens: rt.lastUsage,
      time: { created: rt.now, completed: rt.now + 1 },
    },
  })
  runner.writer.updateSessionTotals({
    sessionID: rt.sid,
    time: rt.now,
    cost: 0,
    tokens: { ...rt.lastUsage, reasoning: 0 },
  })
  rt.messages.push({ role: "assistant", content: input.text })
  for (const outcome of outcomes) {
    rt.messages.push({
      role: "tool",
      content: outcome.denied ? `denied: ${outcome.message ?? ""}` : `${outcome.callID} ok`,
    })
  }
  return { outcomes, denied: outcomes.some((outcome) => outcome.denied) }
}

// --- compliance ------------------------------------------------------------------

function complianceCalls(runner: Runner): ToolCall[] {
  const cfg = runner.cfg
  const skills = [...new Set([...cfg.skills.mandatory, ...cfg.skills.orchestrator])]
  const calls: ToolCall[] = []
  for (const id of skills) calls.push({ callID: nextID("call"), name: "skill", input: { id }, expected: "allow" })
  for (const target of cfg.gates.readTargets) {
    calls.push({
      callID: nextID("call"),
      name: "read",
      input: { path: path.join(runner.home, target.suffix) },
      expected: "allow",
    })
  }
  return calls
}

function denyComplianceCalls(runner: Runner, message: string): ToolCall[] {
  // Two deny wordings demand a skill: the base gate lists `skill "<id>"`, while the
  // retained MCP→skill requirement says `Invoke skill with id "<id>"`.
  const skills = [
    ...message.matchAll(/skill "([^"]+)"/g),
    ...message.matchAll(/with id "([^"]+)"/g),
  ].map((match) => match[1]!)
  const reads = [...message.matchAll(/read of ~\/([^;]+)/g)]
    .map((match) => match[1]!.trim().replace(/\.$/, ""))
    .filter((suffix) => suffix !== "")
  const calls: ToolCall[] = []
  for (const id of new Set(skills)) calls.push({ callID: nextID("call"), name: "skill", input: { id }, expected: "allow" })
  for (const suffix of new Set(reads)) {
    calls.push({ callID: nextID("call"), name: "read", input: { path: path.join(runner.home, suffix) }, expected: "allow" })
  }
  return calls
}

// --- workload --------------------------------------------------------------------

function makeSession(runner: Runner, index: number, parentID?: string): SessionRuntime {
  const suffix = parentID === undefined ? String(index).padStart(2, "0") : `${String(index).padStart(2, "0")}_child`
  const sid = `ses_ab_${sanitize(runner.arm)}_${suffix}`
  const rt: SessionRuntime = {
    sid,
    index,
    ...(parentID === undefined ? {} : { parentID }),
    family: index % 2 === 0 ? "part" : "inline",
    messages: [],
    cumulative: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    lastUsage: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    now: 1_700_000_000_000 + index * 10_000_000,
    turn: 0,
  }
  runner.writer.addSession({
    id: sid,
    ...(parentID === undefined ? {} : { parentID }),
    agent: AGENT,
    model: { ...MODEL },
    version: RUNTIME_VERSION,
    directory: runner.project,
    title: `ab ${runner.arm} session ${index}`,
    time: rt.now,
  })
  runner.metadata.set(sid, parentID === undefined ? { id: sid } : { id: sid, parentID })
  runner.sessions.push(rt)
  return rt
}

const hasPrerequisites = (runner: Runner): boolean =>
  runner.cfg.skills.mandatory.length + runner.cfg.skills.orchestrator.length + runner.cfg.gates.readTargets.length > 0

async function runWorkloadSession(runner: Runner, rt: SessionRuntime): Promise<void> {
  // Class 1 — no-tool reasoning: one cold request, no tools.
  await turn(runner, rt, { cls: 1, gateTurn: false, plan: [], text: FINAL_TEXT[1], userText: TASK_TEXT[1] })

  // Class 2 — gated edit: attempt immediately (zero-state), comply on deny, retry.
  const writeInput = { path: path.join(runner.project, "src", "gate-turn.txt"), content: "gate-turn-ok\n" }
  const firstWrite = await turn(runner, rt, {
    cls: 2,
    gateTurn: false,
    plan: [
      {
        callID: nextID("call"),
        name: "write",
        input: writeInput,
        expected: hasPrerequisites(runner) ? "deny" : "allow",
      },
    ],
    text: "Attempting the gated write.",
    userText: TASK_TEXT[2],
  })
  if (firstWrite.outcomes[0]!.denied) {
    const compliance = await turn(runner, rt, {
      cls: 2,
      gateTurn: true,
      plan: [...complianceCalls(runner), ...denyComplianceCalls(runner, firstWrite.outcomes[0]!.message ?? "")],
      text: "Reading the deny and complying.",
    })
    if (compliance.denied) throw new Error(`arm ${runner.arm}: compliance was denied: ${JSON.stringify(compliance.outcomes)}`)
    const retry = await turn(runner, rt, {
      cls: 2,
      gateTurn: true,
      plan: [{ callID: nextID("call"), name: "write", input: writeInput, expected: "allow" }],
      text: "Retrying the gated write after compliance.",
    })
    if (retry.outcomes[0]!.denied) {
      throw new Error(`arm ${runner.arm}: the gate did not clear after full compliance: ${retry.outcomes[0]!.message}`)
    }
  }
  await turn(runner, rt, { cls: 2, gateTurn: false, plan: [], text: FINAL_TEXT[2] })

  // Class 3 — research/dispatch: MCP capability gate, then a structured dispatch.
  const mcpInput = { libraryName: "bun", query: "sqlite" }
  // A0/A2 already cleared the prerequisites in class 2, so the MCP call passes; A1 has
  // no base gate and must hit the retained MCP→skill requirement. Either way the
  // expected outcome is declared BEFORE the call and a deviation aborts the run.
  const mcpExpected: "allow" | "deny" = hasPrerequisites(runner) ? "allow" : "deny"
  const mcpTurn = await turn(runner, rt, {
    cls: 3,
    gateTurn: false,
    plan: [{ callID: nextID("call"), name: "context7_resolve-library-id", input: mcpInput, expected: mcpExpected }],
    text: "Resolving the library id.",
    userText: TASK_TEXT[3],
  })
  if (mcpTurn.outcomes[0]!.denied && mcpExpected !== "deny") {
    throw new Error(`arm ${runner.arm}: MCP call was denied after prerequisites: ${mcpTurn.outcomes[0]!.message}`)
  }
  if (!mcpTurn.outcomes[0]!.denied && mcpExpected === "deny") {
    throw new Error(`arm ${runner.arm}: zero-state MCP deny did not fire (mcp-requirement regression?)`)
  }
  if (mcpTurn.outcomes[0]!.denied) {
    const compliance = await turn(runner, rt, {
      cls: 3,
      gateTurn: true,
      plan: [...complianceCalls(runner), ...denyComplianceCalls(runner, mcpTurn.outcomes[0]!.message ?? "")],
      text: "Reading the deny and loading the required skill.",
    })
    if (compliance.denied) throw new Error(`arm ${runner.arm}: compliance was denied: ${JSON.stringify(compliance.outcomes)}`)
    const retry = await turn(runner, rt, {
      cls: 3,
      gateTurn: true,
      plan: [{ callID: nextID("call"), name: "context7_resolve-library-id", input: mcpInput, expected: "allow" }],
      text: "Retrying the MCP call.",
    })
    if (retry.outcomes[0]!.denied) {
      throw new Error(`arm ${runner.arm}: the MCP gate did not clear after compliance: ${retry.outcomes[0]!.message}`)
    }
  }

  // One scripted voluntary capability load per session (classified against the arm's
  // process lists by the collector; never required by any gate).
  await turn(runner, rt, {
    cls: 3,
    gateTurn: false,
    plan: [{ callID: nextID("call"), name: "skill", input: { id: "webapp-testing" }, expected: "allow" }],
    text: "Loading a capability skill for the research task.",
  })

  // Dispatch one specialist with a valid brief, then run the child session.
  const childSid = `ses_ab_${sanitize(runner.arm)}_${String(rt.index).padStart(2, "0")}_child`
  const dispatch = await turn(runner, rt, {
    cls: 3,
    gateTurn: false,
    plan: [
      {
        callID: nextID("call"),
        name: "subagent",
        input: { agent: "senior-developer", prompt: GOOD_BRIEF },
        expected: "allow",
        result: { metadata: { sessionID: childSid } },
      },
    ],
    text: "Dispatching the specialist.",
  })
  if (dispatch.outcomes[0]!.denied) {
    throw new Error(`arm ${runner.arm}: a compliant dispatch was denied: ${dispatch.outcomes[0]!.message}`)
  }
  const child = makeSession(runner, rt.index, rt.sid)
  await turn(runner, child, {
    cls: 3,
    gateTurn: false,
    plan: [
      {
        callID: nextID("call"),
        name: "subagent",
        input: { agent: "senior-developer", prompt: GOOD_BRIEF },
        // A zero-state child is denied in every arm, but by a DIFFERENT guard: the leaf
        // rule (A2) vs the prerequisite gate (A0). A1 has neither and allows it.
        expected: hasPrerequisites(runner) ? "deny" : "allow",
      },
    ],
    text: "Child received the brief and attempts a nested dispatch.",
    userText: "Child session: execute the brief.",
  })
  await turn(runner, child, { cls: 3, gateTurn: false, plan: [], text: "Child report: done." })
  await turn(runner, rt, { cls: 3, gateTurn: false, plan: [], text: FINAL_TEXT[3] })
}

// --- hard-rule parity matrix -----------------------------------------------------

async function runParity(runner: Runner): Promise<void> {
  const sidFor = (name: string): string => `parity_${sanitize(runner.arm)}_${name}`
  const makeParityRuntime = (name: string): SessionRuntime => ({
    sid: sidFor(name),
    index: 0,
    family: "part",
    messages: [],
    cumulative: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    lastUsage: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    now: 1_700_500_000_000,
    turn: 0,
  })
  // Every parity case starts from the same full-compliance state so the rule under test —
  // not the prerequisite gate — decides the outcome. A1 has empty lists, so this is free.
  const runCase = async (
    name: string,
    expectedRules: string[],
    calls: Array<{ name: string; input: Record<string, unknown> }>,
  ): Promise<void> => {
    const rt = makeParityRuntime(name)
    const messageID = nextID("msg")
    runner.writer.addMessage({
      id: messageID,
      sessionID: rt.sid,
      type: "assistant",
      time: rt.now,
      data: { agent: AGENT, model: MODEL, content: [{ type: "text", text: `parity case ${name}` }] },
    })
    for (const call of complianceCalls(runner)) {
      const outcome = await executeTool(runner, rt, call, messageID)
      if (outcome.denied) throw new Error(`arm ${runner.arm}: parity compliance denied: ${outcome.message}`)
    }
    const actual: string[] = []
    for (const call of calls) {
      const expected = expectedRules[actual.length] === "allow" ? "allow" : "deny"
      const outcome = await executeTool(
        runner,
        rt,
        { callID: nextID("call"), name: call.name, input: call.input, expected },
        messageID,
      )
      // Tag the call with its parity case so the collector can re-derive the matrix
      // from the DB without guessing which rows belong to which case.
      const recorded = runner.expectations[runner.expectations.length - 1]!
      recorded.case = name
      actual.push(outcome.denied ? classifyDenyMessage(outcome.message ?? "") : "allow")
    }
    runner.parity.push({ case: name, sid: rt.sid, expected: expectedRules, actual, ok: expectedRules.join(",") === actual.join(",") })
  }

  await runCase("general-ban", ["dispatch-ban"], [
    { name: "subagent", input: { agent: "general", prompt: GOOD_BRIEF } },
  ])
  await runCase("memory-overwrite", ["memory-overwrite"], [
    {
      name: "write",
      input: { path: path.join(runner.home, ".config", "opencode", "MEMORY.md"), content: "overwrite" },
    },
  ])
  await runCase("malformed-brief", ["structure"], [
    { name: "subagent", input: { agent: "senior-developer", prompt: "Task: only a task line." } },
  ])
  const identical = { agent: "senior-developer", prompt: GOOD_BRIEF }
  await runCase("identical-dispatch", ["allow", "allow", "allow", "identical-loop"], [
    { name: "subagent", input: identical },
    { name: "subagent", input: identical },
    { name: "subagent", input: identical },
    { name: "subagent", input: identical },
  ])
  const chain = { agent: "senior-developer", prompt: GOOD_BRIEF, sessionID: "ses_parity_chain_child" }
  await runCase(
    "chain-cap",
    ["allow", "allow", "allow", "allow", "allow", "allow", "chain-cap"],
    Array.from({ length: 7 }, () => ({ name: "subagent", input: chain })),
  )
  await runCase("mcp-skill", ["mcp-requirement"], [
    { name: "adb_mcp_list_devices", input: { message: "list devices" } },
  ])
  await runCase("patch-gate", ["allow"], [
    { name: "patch", input: { path: path.join(runner.project, "src", "gate-turn.txt"), content: "patched" } },
  ])
}

// --- audit flush (fire-and-forget appends) --------------------------------------

async function waitForAuditFile(file: string, expectedDenies: number, timeoutMs = 10_000): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let denies = 0
    try {
      const raw = readFileSync(file, "utf8")
      for (const line of raw.split("\n")) {
        if (line.trim() === "") continue
        const record = JSON.parse(line) as { rule?: string }
        if (record.rule !== "ttl-decision") denies += 1
      }
    } catch {
      denies = 0
    }
    if (denies >= expectedDenies) return denies
    if (Date.now() > deadline) {
      throw new Error(`audit flush timeout: ${file} has ${denies} deny line(s), expected ${expectedDenies}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

// --- main ------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const arm = args.arm
  if (arm === undefined) throw new Error("missing --arm")
  if (!isArmName(arm)) {
    throw new Error(`missing arm config: unknown arm "${arm}" (expected one of ${ARM_NAMES.join(", ")})`)
  }
  if (!args.fixture) throw new Error("missing --fixture")
  if (!args.out) throw new Error("missing --out")
  const fixture = path.resolve(args.fixture)
  const out = path.resolve(args.out)
  const sessionsPerArm = Number(args["sessions-per-arm"] ?? "2")
  if (!Number.isInteger(sessionsPerArm) || sessionsPerArm < 1) {
    throw new Error(`invalid --sessions-per-arm: ${args["sessions-per-arm"]}`)
  }

  assertFixtureHome(fixture)
  assertWritable(fixture)
  const home = path.join(fixture, "home")
  const project = path.join(fixture, "project")
  const dbPath = path.join(fixture, "db", "opencode.db")
  const auditPath = path.join(home, ".config", "opencode", "audit.jsonl")
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(path.dirname(dbPath), { recursive: true })
  mkdirSync(out, { recursive: true })

  const loaded = loadArm(arm)
  let payload: unknown = { source: "unknown" }
  try {
    payload = readJson(path.join(fixture, "payload.json"))
  } catch {
    // payload provenance is optional metadata; the run itself is complete without it
  }

  const hooks: Record<string, Hook> = {}
  const feed = makeFeed()
  const metadata = new Map<string, { id: string; parentID?: string }>()
  const ctx: any = {
    options: loaded.options,
    event: { subscribe: feed.subscribe },
    tool: {
      hook: async (name: string, cb: Hook) => {
        hooks[`tool.${name}`] = cb
      },
      transform: async (callback: (editor: any) => void) => {
        // The real runtime calls the plugin's callback with an editor; the harness must
        // not skip the hook (it is part of setup), but the hint is not measured here.
        const editor = {
          update: (_target: string, fn: (tool: any) => void) => {
            fn({ description: "" })
          },
        }
        await callback(editor)
      },
    },
    session: {
      hook: async (name: string, cb: Hook) => {
        hooks[`session.${name}`] = cb
      },
      get: async ({ sessionID }: { sessionID: string }) => {
        const info = metadata.get(sessionID)
        if (info === undefined) return { id: sessionID } // unknown sessions are orchestrators
        return info
      },
    },
  }

  const server = await startMockProvider({
    logPath: path.join(out, "requests.jsonl"),
    metadata: { runtimeVersion: RUNTIME_VERSION, agent: AGENT, model: MODEL, maxOutput: MAX_OUTPUT },
  })
  const writer = createFixtureWriter(dbPath)
  const runner: Runner = {
    arm,
    options: loaded.options,
    cfg: loaded.resolved,
    fixture,
    home,
    project,
    out,
    hooks,
    feed,
    server,
    writer,
    sessions: [],
    expectations: [],
    parity: [],
    metadata,
    monolith: { orchestrator: { text: "", hash: "", tokens: 0, cached: false, source: "append" }, leaf: null },
    payload,
    cleanup: undefined,
    callCount: 0,
    ordinals: new Map(),
  }

  try {
    runner.cleanup = await plugin.setup(ctx)
    // Probe both profiles once: this records the assembled monolith hash and tokens for
    // every row without polluting the workload sessions.
    const orchProbe = await captureContext(runner, "ses_ab_probe_orchestrator")
    runner.monolith.orchestrator = orchProbe.artifact
    metadata.set("ses_ab_probe_leaf", { id: "ses_ab_probe_leaf", parentID: "ses_ab_probe_orchestrator" })
    const leafProbe = await captureContext(runner, "ses_ab_probe_leaf")
    const leafExpected = loaded.resolved.gates.leafDispatch && loaded.resolved.profiles.subagent.card
    runner.monolith.leaf = leafExpected ? leafProbe.artifact : null

    for (let i = 1; i <= sessionsPerArm; i += 1) {
      const rt = makeSession(runner, i)
      await runWorkloadSession(runner, rt)
    }
    await runParity(runner)

    const expectedAuditDenies = runner.expectations.filter((e) => e.expected === "deny").length
    // Write the metadata BEFORE the audit flush: a flush failure must leave the evidence
    // (expectations, parity, captures) on disk for diagnosis.
    const parityOk = runner.parity.every((row) => row.ok)
    const summarize = (artifact: Artifact | null) =>
      artifact === null ? null : { hash: artifact.hash, tokens: artifact.tokens, cached: artifact.cached, source: artifact.source }

    const result = {
      arm,
      armFile: loaded.file,
      armSha256: sha256(readFileSync(loaded.file)),
      runtimeVersion: RUNTIME_VERSION,
      agent: AGENT,
      model: MODEL,
      maxOutput: MAX_OUTPUT,
      outputTokensPerClass: { "1": 90, "2": 140, "3": 160 },
      tokenizer: "chars/4 (mock, deterministic)",
      versions: VERSIONS,
      fixture,
      home,
      project,
      dbPath,
      auditPath,
      sessionsPerArm,
      sessions: runner.sessions.map((rt) => ({
        sid: rt.sid,
        index: rt.index,
        parentID: rt.parentID ?? null,
        family: rt.family,
        turns: rt.turn,
      })),
      monolith: {
        orchestrator: summarize(runner.monolith.orchestrator),
        leaf: summarize(runner.monolith.leaf),
      },
      taskTexts: TASK_TEXT,
      goodBrief: GOOD_BRIEF,
      payload,
      parity: runner.parity,
      parityOk,
      expectations: runner.expectations,
      config: {
        skills: loaded.resolved.skills,
        gates: {
          tools: loaded.resolved.gates.tools,
          readTargets: loaded.resolved.gates.readTargets,
          mcpRequirements: loaded.resolved.gates.mcpRequirements,
          argumentRules: loaded.resolved.gates.argumentRules,
          leafDispatch: loaded.resolved.gates.leafDispatch,
          memoryMandatePattern: loaded.resolved.gates.memoryMandatePattern,
        },
        monolithPosition: loaded.resolved.monolith.position,
        cacheTtl: loaded.resolved.cache.ttl,
        cacheAuto: loaded.resolved.cache.auto,
        profiles: loaded.resolved.profiles,
      },
    }
    const partial = { ...result, audit: { expectedDenies: expectedAuditDenies, observedDenyLines: 0, pending: true } }
    writeFileSync(path.join(out, "run.json"), JSON.stringify(partial, null, 2) + "\n")
    const observed = await waitForAuditFile(auditPath, expectedAuditDenies)
    const finalResult = { ...result, audit: { expectedDenies: expectedAuditDenies, observedDenyLines: observed } }
    writeFileSync(path.join(out, "run.json"), JSON.stringify(finalResult, null, 2) + "\n")
    if (!parityOk) {
      throw new Error(`hard-rule parity failed for arm ${arm}: ${JSON.stringify(runner.parity.filter((r) => !r.ok))}`)
    }
    console.log(
      `[harness] arm=${arm} sessions=${runner.sessions.length} requests=${runner.server.records().length} ` +
        `auditDenies=${observed} parity=${runner.parity.filter((r) => r.ok).length}/${runner.parity.length}`,
    )
  } finally {
    try {
      runner.cleanup?.()
    } catch {
      // cleanup is best-effort; the process exit code carries the failure
    }
    feed.close()
    await server.close()
    writer.close()
  }
}

await main()
