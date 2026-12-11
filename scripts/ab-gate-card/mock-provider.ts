// scripts/ab-gate-card/mock-provider.ts — loopback scripted provider for the PR-12
// A/B gate-card harness.
//
// WHAT IT IS: a local HTTP server speaking the OpenAI chat-completions SSE wire shape.
// The harness plays the host runtime: it assembles the REAL system parts (through the
// REAL plugin context hook), sends them here, and reads back deterministic usage.
//
// WHAT IT IS NOT: a provider. Cache hits, TTL behavior, and billed cost are SIMULATED
// from the assembled bytes with the harness's own chars/4 tokenizer. Every number is
// labeled `mock-scripted` in the report. A loopback mock cannot prove provider-side
// cache behavior or real billing — that is what the owner-gated 30-session campaign is
// for. The mock deliberately does NOT model TTL-prefix invalidation: the cache key is
// the exact cached prefix bytes only, so a TTL change never fabricates a rewrite event.
//
// Usage production per request:
//   system parts with `cache` → cached text; first sight of that exact text = cold
//     (cache.write = tokens), later sight = warm (cache.read = tokens);
//   everything else + all messages → uncached input (input = tokens);
//   output = the scripted per-class constant.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { appendFileSync } from "node:fs"
import { estimateTokens, sha256 } from "./lib.ts"

export type CanonicalUsage = {
  input: number
  output: number
  cache: { read: number; write: number }
}

export type MockProviderMetadata = {
  runtimeVersion: string
  agent: string
  model: { providerID: string; id: string; variant: string }
  maxOutput: number
}

export type MockRequestRecord = {
  ts: string
  // Run identity, repeated on every row so the raw log is self-describing (PR-12 brief:
  // runtime version, model, provider, arm, class, session id, monolith hash, usage).
  runtimeVersion: string
  agent: string
  provider: string
  model: string
  variant: string
  maxOutput: number
  arm: string
  sessionID: string
  class: number
  turn: number
  gateTurn: boolean
  artifactHash: string
  artifactTokens: number
  artifactCached: boolean
  cold: boolean
  cacheKey: string
  usage: CanonicalUsage
  ttlInForce: string | null
  wireRequest: unknown
  wireResponseUsage: Record<string, number>
}

export type MockProvider = {
  url: string
  close: () => Promise<void>
  records: () => MockRequestRecord[]
}

const OUTPUT_TOKENS: Record<string, number> = { "1": 90, "2": 140, "3": 160 }
const DEFAULT_OUTPUT_TOKENS = 120

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const textOfPart = (part: unknown): string => {
  if (!isRecord(part)) return ""
  return typeof part.text === "string" ? part.text : ""
}

const textOfContent = (content: unknown): string => {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((part) => (typeof part === "string" ? part : textOfPart(part))).join("\n")
}

export function startMockProvider(options: { logPath: string; metadata: MockProviderMetadata }): Promise<MockProvider> {
  const records: MockRequestRecord[] = []
  const seenCacheKeys = new Set<string>()

  const readBody = async (req: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    return Buffer.concat(chunks).toString("utf8")
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST" || !(req.url ?? "").startsWith("/v1/chat/completions")) {
      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "not found" }))
      return
    }
    const raw = await readBody(req)
    let body: Json
    try {
      body = JSON.parse(raw) as Json
    } catch {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "invalid json" }))
      return
    }
    const system = Array.isArray(body.system) ? (body.system as unknown[]) : []
    const messages = Array.isArray(body.messages) ? (body.messages as unknown[]) : []
    const cachedText = system.filter((part) => isRecord(part) && part.cache !== undefined).map(textOfPart).join("")
    const cacheKey = cachedText === "" ? "" : `sha256:${sha256(cachedText)}`
    const cold = cacheKey !== "" && !seenCacheKeys.has(cacheKey)
    if (cacheKey !== "") seenCacheKeys.add(cacheKey)
    const cachedTokens = cachedText === "" ? 0 : estimateTokens(cachedText)
    const uncachedText =
      system.filter((part) => !(isRecord(part) && part.cache !== undefined)).map(textOfPart).join("\n") +
      "\n" +
      messages.map((message) => textOfContent((message as Json)?.content)).join("\n")
    const inputTokens = estimateTokens(uncachedText)
    const ab = isRecord(body.ab) ? body.ab : {}
    const cls = String(ab.class ?? "1")
    const outputTokens = OUTPUT_TOKENS[cls] ?? DEFAULT_OUTPUT_TOKENS
    const usage: CanonicalUsage = {
      input: inputTokens,
      output: outputTokens,
      cache: cachedText === "" ? { read: 0, write: 0 } : cold ? { read: 0, write: cachedTokens } : { read: cachedTokens, write: 0 },
    }
    const ttlHint = system
      .filter((part) => isRecord(part) && isRecord(part.cache))
      .map((part) => String((part as Json).cache && ((part as Json).cache as Json).ttl))
      .find((ttl) => ttl !== "undefined") ?? null
    const record: MockRequestRecord = {
      ts: new Date().toISOString(),
      runtimeVersion: options.metadata.runtimeVersion,
      agent: options.metadata.agent,
      provider: options.metadata.model.providerID,
      model: options.metadata.model.id,
      variant: options.metadata.model.variant,
      maxOutput: options.metadata.maxOutput,
      arm: String(ab.arm ?? ""),
      sessionID: String(ab.sessionID ?? ""),
      class: Number(ab.class ?? 0),
      turn: Number(ab.turn ?? 0),
      gateTurn: ab.gateTurn === true,
      artifactHash: String(ab.artifactHash ?? ""),
      artifactTokens: Number(ab.artifactTokens ?? 0),
      artifactCached: ab.artifactCached === true,
      cold,
      cacheKey,
      usage,
      ttlInForce: ttlHint,
      wireRequest: body,
      wireResponseUsage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        cache_read_input_tokens: usage.cache.read,
        cache_write_input_tokens: usage.cache.write,
      },
    }
    records.push(record)
    appendFileSync(options.logPath, JSON.stringify(record) + "\n")

    const chunk = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    })
    res.write(
      chunk({
        id: "chatcmpl-ab",
        object: "chat.completion.chunk",
        created: 1700000000,
        model: "ab-mock/ab-model",
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      }),
    )
    res.write(
      chunk({
        id: "chatcmpl-ab",
        object: "chat.completion.chunk",
        created: 1700000000,
        model: "ab-mock/ab-model",
        choices: [{ index: 0, delta: { content: "ab-mock-ok" }, finish_reason: "stop" }],
        usage: record.wireResponseUsage,
        // Canonical extension: the exact usage object the harness consumes. Recording it
        // here keeps the wire honest without asking the reader to re-map provider fields.
        ab_usage: usage,
      }),
    )
    res.write("data: [DONE]\n\n")
    res.end()
  }

  return new Promise((resolve, reject) => {
    const server: Server = createServer((req, res) => {
      void handler(req, res).catch((error) => {
        res.writeHead(500, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: String(error) }))
      })
    })
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        reject(new Error("mock provider: no loopback address"))
        return
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
        records: () => records,
      })
    })
  })
}

// Parse the SSE body the harness received and return the canonical usage. Throws loudly
// when the wire shape is not the scripted one — a silently missing usage block must never
// turn into a fabricated metric.
export async function callMock(
  url: string,
  body: unknown,
): Promise<{ usage: CanonicalUsage; wire: string }> {
  const response = await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`mock provider HTTP ${response.status}: ${await response.text()}`)
  const wire = await response.text()
  const lines = wire.split("\n").filter((line) => line.startsWith("data: "))
  for (const line of [...lines].reverse()) {
    const payload = line.slice("data: ".length).trim()
    if (payload === "[DONE]") continue
    const parsed = JSON.parse(payload) as Json
    if (isRecord(parsed.ab_usage)) {
      const usage = parsed.ab_usage as Json
      if (!isRecord(usage.cache)) throw new Error("mock usage block missing cache object")
      return {
        usage: {
          input: Number(usage.input),
          output: Number(usage.output),
          cache: { read: Number((usage.cache as Json).read), write: Number((usage.cache as Json).write) },
        },
        wire,
      }
    }
  }
  throw new Error(`mock provider returned no ab_usage block: ${wire.slice(0, 200)}`)
}
