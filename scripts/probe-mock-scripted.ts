// scripts/probe-mock-scripted.ts — shared loopback mock provider for the PR-9
// (P1-3) probes. Speaks BOTH wire protocols the v2 standalone runtime can drive:
//   POST /v1/chat/completions  OpenAI chat-completions (SSE)
//   POST /v1/messages          Anthropic Messages (SSE), so the probe can capture
//                              the Anthropic-shaped system-part cache hint.
//
// Scripting is driven by MOCK_SCENARIO plus the request contents (user text and
// the number of completed tool rounds). Every request body is appended VERBATIM
// as one JSON line to MOCK_LOG_BODY (synchronous appendFileSync: the runtime
// pipelines provider requests concurrently and async appends lose lines).
//
// Scenarios:
//   inject     round 0: shell `echo PROBE-INJECT-OK`; later: quote the tool result
//   profile    parent: 7 skill loads, 3 memory reads, one subagent dispatch;
//              child (prompt contains PROBE-LEAF-CHILD): one subagent dispatch
//              (the plugin must deny it with the Appendix B leaf wording);
//              later rounds quote the last tool result
//   cache      one text response (CACHE-PROBE-OK)
//   ttl        one text response (TTL-PROBE-OK)
//   compaction one text response (COMPACTION-PROBE-OK)
//   text       one text response (MOCK-TEXT-OK)
//
// Usage fields in the mock responses are MOCK-SUPPLIED wire-shape evidence only:
// a loopback mock cannot prove provider-side cache hits or billed cost.
import { appendFileSync } from "node:fs"

const logFile = process.env.MOCK_LOG ?? ""
const bodyLogFile = process.env.MOCK_LOG_BODY ?? ""
const scenario = process.env.MOCK_SCENARIO ?? "text"
const memoryDir = process.env.MOCK_MEMORY_DIR ?? ""
const subagentTool = process.env.MOCK_SUBAGENT_TOOL ?? "subagent"
const subagentAgent = process.env.MOCK_SUBAGENT_AGENT ?? "senior-developer"

const SKILLS = [
  "brainstorming",
  "grilling",
  "build-with-exa",
  "context7-mcp",
  "subagent-driven-development",
  "dispatching-parallel-agents",
  "prompt-engineering-patterns",
]
const READS = [
  `${memoryDir}/MEMORY.md`,
  `${memoryDir}/memory/topics/workflow.md`,
  `${memoryDir}/memory/topics/workflow-git-pr.md`,
]

const GOOD_PROMPT = [
  "Role: leaf worker.",
  "Task: execute the PR-9 probe child script.",
  "Context: PROBE-LEAF-CHILD marker; the facts are in this brief; do not read the global MEMORY.md, memory/topics/*, or memory/projects/*.",
  "Constraints: no scope creep; no subagents.",
  "Output format: status + evidence.",
].join("\n")

function logLine(line: string): void {
  if (!logFile) return
  try {
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`)
  } catch {}
}

function logBody(raw: string): void {
  if (!bodyLogFile || !raw) return
  try {
    appendFileSync(bodyLogFile, raw + "\n")
  } catch {}
}

type Json = Record<string, unknown>
type ToolCall = { name: string; input: Json }
type Script = { text: string } | ToolCall | null

const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v)

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
    .join("\n")
}

// OpenAI chat-completions request facts.
function openAIFacts(body: Json) {
  const messages = Array.isArray(body.messages) ? (body.messages as Json[]) : []
  const toolNames = (Array.isArray(body.tools) ? (body.tools as Json[]) : [])
    .map((t) => (isRecord(t.function) ? String(t.function.name ?? "") : ""))
    .filter(Boolean)
  const user = [...messages].reverse().find((m) => m.role === "user")
  const firstUser = messages.find((m) => m.role === "user")
  const rounds = messages.filter((m) => m.role === "tool").length
  const lastTool = [...messages].reverse().find((m) => m.role === "tool")
  return {
    toolNames,
    userText: textOfContent(user?.content),
    promptText: textOfContent(firstUser?.content),
    rounds,
    lastToolText: textOfContent(lastTool?.content),
  }
}

// Anthropic Messages request facts.
function anthropicFacts(body: Json) {
  const messages = Array.isArray(body.messages) ? (body.messages as Json[]) : []
  const toolNames = (Array.isArray(body.tools) ? (body.tools as Json[]) : [])
    .map((t) => (isRecord(t) ? String(t.name ?? "") : ""))
    .filter(Boolean)
  let rounds = 0
  let lastToolText = ""
  let firstUserText = ""
  let lastUserText = ""
  for (const message of messages) {
    const content = message.content
    if (Array.isArray(content)) {
      for (const part of content) {
        if (!isRecord(part)) continue
        if (part.type === "tool_result") {
          rounds += 1
          lastToolText = textOfContent(part.content)
        }
        if (part.type === "text" && typeof part.text === "string") {
          if (firstUserText === "" && message.role === "user") firstUserText = part.text
          if (message.role === "user") lastUserText = part.text
        }
      }
    } else if (typeof content === "string" && message.role === "user") {
      if (firstUserText === "") firstUserText = content
      lastUserText = content
    }
  }
  return {
    toolNames,
    userText: lastUserText || firstUserText,
    promptText: firstUserText || lastUserText,
    rounds,
    lastToolText,
  }
}

const COMPACTION_SUMMARY = [
  "## Objective",
  "- Complete the scripted PR-9 compaction probe conversation.",
  "",
  "## Requirements",
  "- (none)",
  "",
  "## Decisions",
  "- (none)",
  "",
  "## Work State",
  "### Completed",
  "- The scripted user and assistant exchange.",
  "### Active",
  "- (none)",
  "### Blocked",
  "- (none)",
  "",
  "## Next Move",
  "1. (none)",
  "",
  "## Relevant Files",
  "- (none)",
  "",
  "## Important Context",
  "- (none)",
].join("\n")

function plan(f: { toolNames: string[]; userText: string; promptText: string; rounds: number; lastToolText: string }): Script {
  const has = (name: string) => f.toolNames.includes(name)
  const text = (s: string): Script => ({ text: s })

  if (f.toolNames.length === 0) return text("MOCK: no tools on this request")

  if (scenario === "inject") {
    if (f.rounds === 0 && has("shell")) return { name: "shell", input: { command: "echo PROBE-INJECT-OK" } }
    return text(`TOOL RESULT: ${f.lastToolText}`)
  }

  if (scenario === "profile") {
    const isChild = `${f.promptText}\n${f.userText}`.includes("PROBE-LEAF-CHILD")
    if (isChild) {
      if (f.rounds === 0) {
        const tool = has(subagentTool) ? subagentTool : has("task") ? "task" : ""
        if (tool) return { name: tool, input: { agent: subagentAgent, description: "PR-9 leaf evidence", prompt: GOOD_PROMPT } }
        return text("MOCK: child has no subagent tool")
      }
      return text(`CHILD TOOL RESULT: ${f.lastToolText}`)
    }
    if (f.rounds < SKILLS.length) {
      if (has("skill")) return { name: "skill", input: { id: SKILLS[f.rounds] } }
      return text(`MOCK: no skill tool at round ${f.rounds}`)
    }
    if (f.rounds < SKILLS.length + READS.length) {
      if (has("read")) return { name: "read", input: { path: READS[f.rounds - SKILLS.length] } }
      return text(`MOCK: no read tool at round ${f.rounds}`)
    }
    if (f.rounds === SKILLS.length + READS.length) {
      const tool = has(subagentTool) ? subagentTool : has("task") ? "task" : ""
      if (tool) return { name: tool, input: { agent: subagentAgent, description: "PR-9 leaf evidence", prompt: GOOD_PROMPT } }
      return text("MOCK: parent has no subagent tool")
    }
    return text(`PARENT TOOL RESULT: ${f.lastToolText}`)
  }

  if (scenario === "cache") return text("CACHE-PROBE-OK")
  if (scenario === "ttl") return text("TTL-PROBE-OK")
  if (scenario === "compaction") {
    // The host's manual compaction asks the model for a summary that must match its
    // exact template; anything else fails with "Compaction summary did not match the
    // required template". The mock returns a valid template-shaped summary.
    if (f.userText.includes("You MUST summarize the conversation above")) return text(COMPACTION_SUMMARY)
    return text("COMPACTION-PROBE-OK")
  }
  return text("MOCK-TEXT-OK")
}

const openAIChunk = (delta: Json, finishReason: string | null) => ({
  id: "probe",
  object: "chat.completion.chunk",
  model: "probe-model",
  choices: [{ index: 0, delta, finish_reason: finishReason }],
})

function openAISSE(chunks: Json[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
  return new Response(stream, { headers: { "content-type": "text/event-stream" } })
}

function openAIResponse(script: Script): Response {
  if ("name" in script) {
    const id = `call_probe_${Date.now()}`
    return openAISSE([
      openAIChunk(
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id,
              type: "function",
              function: { name: script.name, arguments: JSON.stringify(script.input) },
            },
          ],
        },
        null,
      ),
      openAIChunk({}, "tool_calls"),
    ])
  }
  return openAISSE([
    openAIChunk({ role: "assistant", content: script.text }, null),
    openAIChunk({}, "stop"),
  ])
}

const MOCK_USAGE = {
  input_tokens: 1000,
  output_tokens: 5,
  cache_creation_input_tokens: 200,
  cache_read_input_tokens: 300,
}

function anthropicSSE(events: Json[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`))
      }
      controller.close()
    },
  })
  return new Response(stream, { headers: { "content-type": "text/event-stream" } })
}

function anthropicResponse(script: Script): Response {
  const start: Json = {
    type: "message_start",
    message: {
      id: "msg_probe",
      type: "message",
      role: "assistant",
      model: "probe-model",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: MOCK_USAGE,
    },
  }
  const delta: Json = {
    type: "message_delta",
    delta: { stop_reason: "name" in script ? "tool_use" : "end_turn", stop_sequence: null },
    usage: MOCK_USAGE,
  }
  if ("name" in script) {
    return anthropicSSE([
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_probe_1", name: script.name, input: script.input },
      },
      { type: "content_block_stop", index: 0 },
      delta,
      { type: "message_stop" },
    ])
  }
  return anthropicSSE([
    start,
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: script.text } },
    { type: "content_block_stop", index: 0 },
    delta,
    { type: "message_stop" },
  ])
}

const server = Bun.serve({
  port: Number(process.env.MOCK_PORT ?? 0),
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname.endsWith("/models")) {
      return Response.json({
        object: "list",
        data: [{ id: "probe-model", object: "model", owned_by: "probe-mock" }],
      })
    }
    if (!url.pathname.endsWith("/chat/completions") && !url.pathname.endsWith("/messages")) {
      return new Response(JSON.stringify({ error: { message: `probe-mock: unhandled ${req.method} ${url.pathname}` } }), {
        status: 404,
        headers: { "content-type": "application/json" },
      })
    }

    let raw = ""
    let body: Json = {}
    try {
      raw = await req.text()
      body = JSON.parse(raw) as Json
    } catch {}
    logLine(`${req.method} ${url.pathname}`)
    logBody(raw)

    const anthropic = url.pathname.endsWith("/messages")
    const facts = anthropic ? anthropicFacts(body) : openAIFacts(body)
    const script = plan(facts)
    logLine(
      `RESP ${anthropic ? "anthropic" : "openai"} scenario=${scenario} rounds=${facts.rounds} ` +
        `kind=${"name" in script ? `tool:${script.name}` : "text"} usage=${JSON.stringify(MOCK_USAGE)}`,
    )
    return anthropic ? anthropicResponse(script) : openAIResponse(script)
  },
})

// The parent script reads the ACTUAL bound port from this line on stdout.
console.log(`PROBE_MOCK_PORT=${server.port}`)
