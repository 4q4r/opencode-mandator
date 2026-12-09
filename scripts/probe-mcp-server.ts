// scripts/probe-mcp-server.ts — fixture MCP stdio server for
// scripts/probe-tool-names.sh (P0-3 live probe). Minimal JSON-RPC over
// newline-delimited stdio: initialize → tools/list → tools/call.
//
// One tool: probe_echo ({message, prompt}). The `message` field is echoed back so the
// probe can assert the end-to-end call; the optional `prompt` field exists so a
// structure-gated plugin config can read input.prompt at the hook position (the
// dispatch-policy plugin's stitch-surface check looks at input.prompt — that is how
// the probe makes the deny carry the effective tool name).
//
// Every incoming message is logged (one line each) to the file in PROBE_MCP_LOG when
// set — the probe greps it to prove whether the tool call reached the server or was
// denied in front of it.
const logFile = process.env.PROBE_MCP_LOG ?? ""

async function log(line: string): Promise<void> {
  if (!logFile) return
  try {
    await Bun.write(Bun.file(logFile), `${new Date().toISOString()} ${line}\n`, { append: true })
  } catch {}
}

const TOOL = {
  name: "probe_echo",
  description: "Echoes the message back (probe fixture tool).",
  inputSchema: {
    type: "object",
    properties: {
      message: { type: "string", description: "text to echo back" },
      prompt: { type: "string", description: "free-text field the structure gate can inspect" },
    },
    required: ["message"],
  },
}

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + "\n")
}

async function handle(msg: Record<string, unknown>): Promise<void> {
  await log(`RECV ${JSON.stringify(msg)}`)
  const method = String(msg.method ?? "")
  const id = msg.id
  if (method === "initialize") {
    const params = (msg.params ?? {}) as { protocolVersion?: string }
    send({
      jsonrpc: "2.0",
      id,
      result: {
        // Echo the client's protocol version (compatible across legacy/2026-07-28).
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "probe-mcp-fixture", version: "1.0.0" },
      },
    })
    return
  }
  if (method === "notifications/initialized") return // notification: no response
  if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools: [TOOL] } })
    return
  }
  if (method === "tools/call") {
    const params = (msg.params ?? {}) as { name?: string; arguments?: Record<string, unknown> }
    const message = typeof params.arguments?.message === "string" ? params.arguments.message : ""
    await log(`CALL name=${String(params.name)} message=${message}`)
    send({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: `echo: ${message}` }] },
    })
    return
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

const decoder = new TextDecoder()
let buf = ""
process.stdin.on("data", (chunk: Buffer) => {
  buf += decoder.decode(chunk, { stream: true })
  let idx: number
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    try {
      const msg = JSON.parse(line) as Record<string, unknown>
      handle(msg).catch(() => {})
    } catch {
      log(`PARSE-FAIL ${line.slice(0, 200)}`).catch(() => {})
    }
  }
})
process.stdin.on("end", () => process.exit(0))
