// scripts/probe-mock-server.ts — local OpenAI-compatible mock provider for the live
// probes (scripts/probe-options.sh, scripts/probe-tool-names.sh, scripts/probe-reload.sh).
// Zero network beyond 127.0.0.1: the opencode process under the fixture HOME calls THIS
// server as its provider, so the probes are deterministic (no geo/queue/quota deps).
//
// Protocol (chat completions, SSE streaming — the @opencode/ai/providers/
// openai-compatible adapter streams and requires finish_reason in the final chunk):
//   GET  /v1/models            → one model "probe-model"
//   POST /v1/chat/completions  → behavior selected by env knobs (all optional; the
//                                default is the original probe-options.sh behavior):
//     MOCK_LOG_BODY=<path>       append every request body (one JSON per line) to <path>
//     MOCK_TOOL_PICK_REGEX=<re>  first completion (no tool messages yet): pick the first
//                                tool in body.tools whose name matches <re> and emit a
//                                tool_call for it with {message, prompt} arguments
//     MOCK_EXECUTE_CODE=<code>   first completion (no tool messages yet): emit a
//                                tool_call for `execute` (Code Mode) with {code}
//                                (MOCK_TOOL_PICK_REGEX takes precedence when both set)
//   Any completion that sees a prior tool message: assistant text quoting the last tool
//   result verbatim — that message carries the plugin's deny / echo output, which is
//   exactly what the probes assert on.
// Every request line is logged to the file given in MOCK_LOG (debugging aid).
const logFile = process.env.MOCK_LOG ?? ""
const bodyLogFile = process.env.MOCK_LOG_BODY ?? ""
const pickRegex = process.env.MOCK_TOOL_PICK_REGEX ? new RegExp(process.env.MOCK_TOOL_PICK_REGEX) : null
const executeCode = process.env.MOCK_EXECUTE_CODE ?? ""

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
        {
          index: 0,
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    null,
  ),
  chunk({}, "tool_calls"),
]

const server = Bun.serve({
  port: Number(process.env.MOCK_PORT ?? 0), // 0 = ephemeral; actual port printed below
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
      let tools: Array<{ type: string; function?: { name?: string } }> = []
      let rawBody = ""
      try {
        rawBody = await req.text()
        const body = JSON.parse(rawBody) as {
          messages?: Array<Record<string, unknown>>
          tools?: Array<{ type: string; function?: { name?: string } }>
        }
        messages = body.messages ?? []
        tools = body.tools ?? []
      } catch {}
      if (logFile) {
        try {
          await Bun.write(
            Bun.file(logFile),
            `${new Date().toISOString()} ${req.method} ${url.pathname}\n`,
            { append: true },
          )
        } catch {}
      }
      if (bodyLogFile && rawBody) {
        try {
          await Bun.write(Bun.file(bodyLogFile), rawBody + "\n", { append: true })
        } catch {}
      }
      const toolMsg = [...messages].reverse().find((m) => m.role === "tool")
      if (toolMsg !== undefined) {
        // Later rounds: quote the tool result verbatim (it carries the plugin deny / echo).
        const content = typeof toolMsg.content === "string" ? toolMsg.content : JSON.stringify(toolMsg.content)
        return sse([chunk({ role: "assistant", content: `TOOL RESULT: ${content}` }, null), chunk({}, "stop")])
      }
      // First round: the scripted tool call.
      if (pickRegex) {
        const picked = tools.find((t) => t.function?.name && pickRegex.test(t.function.name))
        if (picked?.function?.name) {
          return sse(
            toolCall("call_probe_mcp", picked.function.name, {
              message: "probe-echo-live",
              prompt: "probe prompt deliberately missing every required block",
            }),
          )
        }
      }
      if (executeCode) {
        return sse(toolCall("call_probe_exec", "execute", { code: executeCode }))
      }
      // Default (probe-options.sh): call the shell tool.
      return sse(
        toolCall("call_probe_1", "shell", { command: "echo probe-options-ok" }),
      )
    }
    return new Response(JSON.stringify({ error: { message: `probe-mock: unhandled ${req.method} ${url.pathname}` } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    })
  },
})

// The parent script reads the ACTUAL bound port from this line on stdout.
console.log(`PROBE_MOCK_PORT=${server.port}`)
