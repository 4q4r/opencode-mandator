// src/audit.ts — P1-4 optional structured JSONL deny audit log.
//
// One UTF-8 JSON object per line, appended at the moment a deny is produced. The log is
// OPTIONAL: `audit.path` (resolved in src/config.ts) defaults to "" = off, and with ""
// no logger exists and no write is ever attempted. Rotation is an OPERATOR concern (the
// file grows); this module deliberately ships no rotation, retry, batching, or timer.
//
// Privacy: the event carries only the fields below. Prompt/brief text, tool arguments,
// file contents, env vars, secrets, and input paths never enter the record. `detail` is
// `{}` for every deny except the structure guard, whose `detail.missing` lists only the
// missing canonical block labels.
//
// Fail-open: the append is fire-and-forget (`appendFile(...).catch(() => {})`), never
// awaited before the deny decision returns. A write failure — rejected promise or a
// synchronous throw from the append call itself — can never change the deny/allow
// outcome and never creates an unhandled rejection. There is no retry loop.
import fs from "node:fs"

// Stable documented rule ids (docs/RULES.md §7). One id per deny class; ids are
// implementation constants, never user-facing message text. `ttlDecision` (PR-11) is
// the one NON-deny event: the adaptive-TTL controller records one decision per reached
// return point. Its `tool` is "cache" and its detail schema is documented in §7.
export const AUDIT_RULES = {
  configError: "config-error", // any CONFIG-ERROR deny (invalid options fail a guard closed)
  argumentRule: "argument-rule", // gates.argumentRules equality lock
  dispatchBan: "dispatch-ban", // forbidden agent
  agentMissing: "agent-missing", // missing/empty agent on a dispatch
  leafDispatch: "leaf-dispatch", // a positively identified leaf attempted to dispatch
  skillGate: "skill-gate", // missing mandatory/orchestrator skill(s)
  readGate: "read-gate", // missing memory-read prerequisite(s) only
  mcpRequirement: "mcp-requirement", // MCP tool driven without its required skill
  structure: "structure", // prompt-structure check (dispatch + Stitch surfaces)
  memoryMandate: "memory-mandate", // fresh brief does not mandate reading global memory
  identicalLoop: "identical-loop", // identical-dispatch circuit breaker
  chainCap: "chain-cap", // continuation-chain cap
  memoryOutside: "memory-outside", // Memory block path outside the configured tree
  memoryOverwrite: "memory-overwrite", // whole-file write over an existing memory file
  ttlDecision: "ttl-decision", // adaptive cache-TTL decision (non-deny, tool "cache")
  pushMain: "push-main", // fixed shell guard: update of a protected branch (P2-2/R5)
  secretDisplay: "secret-display", // fixed shell guard: display of secret material (P2-2/R5)
} as const

export type AuditRule = (typeof AUDIT_RULES)[keyof typeof AUDIT_RULES]

export type AuditEvent = {
  sessionID: string | undefined
  tool: string
  rule: AuditRule
  detail?: Record<string, unknown>
}

export type AuditLogger = (event: AuditEvent) => void

// Build the per-setup logger. `filePath` is already ~-expanded by the caller (the same
// expandTilde resolver every other path option uses). Versions are captured once.
export function createAuditLogger(filePath: string, pluginVersion: string, monolithVersion: string): AuditLogger {
  return (event) => {
    const record = {
      ts: new Date().toISOString(),
      sid: typeof event.sessionID === "string" && event.sessionID !== "" ? event.sessionID : "unknown",
      tool: event.tool,
      rule: event.rule,
      detail: event.detail ?? {},
      pluginVersion,
      monolithVersion,
    }
    try {
      // Fire-and-forget: the denial must return immediately; the write either lands or
      // is silently dropped. The `.catch` handles the rejected-promise path (e.g.
      // ENOTDIR/EACCES); the try/catch covers a synchronous throw from the call itself.
      void fs.promises.appendFile(filePath, JSON.stringify(record) + "\n").catch(() => {})
    } catch {
      // fail-open: logging never changes the outcome and never retries
    }
  }
}
