// scripts/probe-mock-comply.ts — scripted-compliance mock provider for
// scripts/probe-reload.sh (P0-4 reload probe). Local OpenAI-compatible provider
// (chat completions, SSE) that drives a DETERMINISTIC compliance + gated-call loop,
// so the probe can populate the plugin's per-session compliance Maps (skill load +
// memory read) and then re-test the same session after a mutation.
//
// Scripting is driven by the USER message content (the last user message in the
// request) and the per-prompt round count (tool messages AFTER that user message —
// counting only the current prompt's rounds keeps continuations of a long session
// well-defined):
//   user contains "PROBE-COMPLY" → round 0: tool_call skill {id: MOCK_SKILL_ID}
//                                → round 1: tool_call read {path: MOCK_MEMORY_PATH}
//                                → round 2: tool_call shell "echo PROBE-RELOAD-OK"
//                                → round ≥3: quote the last tool result
//   user contains "PROBE-SHELL"  → round 0: tool_call shell "echo PROBE-RELOAD-OK"
//                                → round ≥1: quote the last tool result
//   otherwise                    → quote the last tool result
// The quoted tool result carries the plugin's deny (or the echo output) — what the
// probe asserts on.
//
// Logging is SYNCHRONOUS (node:fs appendFileSync): opencode pipelines provider
// requests concurrently, and concurrent async Bun.write appends were observed to
// LOSE lines under that concurrency (live, v2.3.2) — appendFileSync keeps the body
// log complete. Env knobs: MOCK_LOG (request lines), MOCK_LOG_BODY (one JSON request
// body per line), MOCK_SKILL_ID, MOCK_MEMORY_PATH.
import { appendFileSync } from "node:fs"

const logFile = process.env.MOCK_LOG ?? ""
const bodyLogFile = process.env.MOCK_LOG_BODY ?? ""
const SKILL_ID = process.env.MOCK_SKILL_ID ?? "probe-skill-a"
const MEMORY_PATH = process.env.MOCK_MEMORY_PATH ?? "~/.config/opencode/MEMORY.md"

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

const sse = (chunks: Array<Record<string, unknown>>): Response => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
  return new Response(stream, { headers: { "content-type": "text/event-stream" } })
}

const chunk = (delta: Record<string, unknown>, finishReason: string | null) => ({
  id: "probe",
  object: "chat.completion.chunk",
  model: "probe-model",
  choices: [{ index: 0, delta, finish_reason: finishReason }],
})

const toolCall = (id: string, name: string, args: Record<string, unknown>) => [
  chunk(
    {
      role: "assistant",
      tool_calls: [
        { index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } },
      ],
    },
    null,
  ),
  chunk({}, "tool_calls"),
]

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
    if (url.pathname.endsWith("/chat/completions")) {
      let messages: Array<Record<string, unknown>> = []
      let rawBody = ""
      try {
        rawBody = await req.text()
        const body = JSON.parse(rawBody) as { messages?: Array<Record<string, unknown>> }
        messages = body.messages ?? []
      } catch {}
      logLine(`POST ${url.pathname}`)
      logBody(rawBody)
      const lastUserIdx = messages.reduce((acc, m, i) => (m.role === "user" ? i : acc), -1)
      const roundsAfterUser = messages.filter((m, i) => i > lastUserIdx && m.role === "tool").length
      const lastUser = lastUserIdx >= 0 ? messages[lastUserIdx] : undefined
      const userText = typeof lastUser?.content === "string" ? lastUser.content : ""
      const toolMsg = [...messages].reverse().find((m) => m.role === "tool")
      if (roundsAfterUser === 0 && userText.includes("PROBE-SHELL")) {
        return sse(toolCall("call_probe_shell", "shell", { command: "echo PROBE-RELOAD-OK" }))
      }
      if (userText.includes("PROBE-COMPLY")) {
        if (roundsAfterUser === 0) return sse(toolCall("call_probe_skill", "skill", { id: SKILL_ID }))
        if (roundsAfterUser === 1) return sse(toolCall("call_probe_read", "read", { path: MEMORY_PATH }))
        if (roundsAfterUser === 2) return sse(toolCall("call_probe_shell2", "shell", { command: "echo PROBE-RELOAD-OK" }))
      }
      if (toolMsg !== undefined) {
        const content = typeof toolMsg.content === "string" ? toolMsg.content : JSON.stringify(toolMsg.content)
        return sse([chunk({ role: "assistant", content: `TOOL RESULT: ${content}` }, null), chunk({}, "stop")])
      }
      return sse([chunk({ role: "assistant", content: "MOCK: no script matched" }, null), chunk({}, "stop")])
    }
    return new Response(JSON.stringify({ error: { message: `probe-mock: unhandled ${req.method} ${url.pathname}` } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    })
  },
})

console.log(`PROBE_MOCK_PORT=${server.port}`)
