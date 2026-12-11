// scripts/ab-gate-card/lib.ts — shared helpers for the P1-5 A/B gate-card harness.
//
// The harness is deliberately dependency-free (owner rule: no new runtime deps):
// Node/Bun built-ins + bun:sqlite only. The arm files are PURE plugin `options`
// fragments; this module validates them through the REAL resolver before anything
// else runs, so a missing or broken arm fails loudly instead of producing a fake row.
import { createHash } from "node:crypto"
import {
  accessSync,
  constants as fsConstants,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import { resolveOptions, type ResolvedConfig } from "../../src/config.ts"
import { MONOLITH_SHA256, MONOLITH_VERSION, PLUGIN_VERSION } from "../../src/version.ts"

export const REPO = path.resolve(import.meta.dir, "../..")
// AB_ARMS_DIR lets the runner tests point the same code at a deliberately broken
// directory (missing arm ⇒ loud failure). Production runs always use the checked-in arms.
export const ARMS_DIR = process.env.AB_ARMS_DIR
  ? path.resolve(process.env.AB_ARMS_DIR)
  : path.join(import.meta.dir, "arms")
export const ARM_NAMES = ["a0", "a1", "a2", "a2-auto", "a2-5m"] as const
export type ArmName = (typeof ARM_NAMES)[number]

export const SCRATCH_PREFIX = "/tmp/opencode/"

// Deterministic MOCK tokenizer: 1 token per 4 UTF-16 code units, rounded up. This is the
// harness's own estimator, NOT a provider tokenizer — every report row sourced from it is
// labeled "mock-scripted" so it is never mistaken for provider-reported usage.
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

// Deny-rule classifier shared by the harness (parity matrix) and the collector (DB deny
// rows). It maps the RESOLVED deny wording back to the stable audit rule ids; an
// unrecognized message is "unknown" — never guessed.
export function classifyDenyMessage(message: string): string {
  if (message.includes("[config-error]")) return "config-error"
  if (message.includes("a leaf must not dispatch")) return "leaf-dispatch"
  if (message.includes("is FORBIDDEN by owner mandate")) return "dispatch-ban"
  if (message.includes("missing a specialized agent type")) return "agent-missing"
  if (message.includes("requires, in this session first")) {
    return /skill "/.test(message) ? "skill-gate" : "read-gate"
  }
  if (message.includes("prompt-structure check")) return "structure"
  if (message.includes("does not mandate reading global memory")) return "memory-mandate"
  if (message.includes("whole-file write over an EXISTING global memory file")) return "memory-overwrite"
  if (message.includes("identical dispatch sent")) return "identical-loop"
  if (message.includes("continuation chain reached")) return "chain-cap"
  if (message.includes("requires its skill first")) return "mcp-requirement"
  if (message.includes("Memory path") && message.includes("outside the configured memory tree")) return "memory-outside"
  return "unknown"
}


export function isArmName(value: string): value is ArmName {
  return (ARM_NAMES as readonly string[]).includes(value)
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex")
}

export function readJson<T = unknown>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T
}

export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8")
}

export function readJsonl<T = unknown>(file: string): T[] {
  let raw: string
  try {
    raw = readFileSync(file, "utf8")
  } catch {
    return []
  }
  const out: T[] = []
  for (const line of raw.split("\n")) {
    const trimmed = line.trim()
    if (trimmed === "") continue
    try {
      out.push(JSON.parse(trimmed) as T)
    } catch {
      throw new Error(`invalid JSONL line in ${file}: ${trimmed.slice(0, 120)}`)
    }
  }
  return out
}

export function appendJsonl(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  // appendFileSync: the mock/runtime can pipeline requests; async appends lose lines
  // (the same documented reason as scripts/probe-mock-scripted.ts).
  writeFileSync(file, JSON.stringify(value) + "\n", { flag: "a" })
}

// The fixture path assertion: every writable path in this harness must live under
// /tmp/opencode/. This is the isolation guarantee the report proves.
export function assertFixturePath(target: string): void {
  const resolved = path.resolve(target)
  if (!resolved.startsWith(SCRATCH_PREFIX)) {
    throw new Error(`refusing to work outside ${SCRATCH_PREFIX}: ${resolved}`)
  }
}

export function assertWritable(dir: string): void {
  assertFixturePath(dir)
  let info
  try {
    info = statSync(dir)
  } catch (error) {
    throw new Error(`fixture directory is missing: ${dir} (${String(error)})`)
  }
  if (!info.isDirectory()) throw new Error(`fixture path is not a directory: ${dir}`)
  try {
    accessSync(dir, fsConstants.W_OK)
  } catch {
    throw new Error(`fixture directory is not writable: ${dir}`)
  }
  // The access check is advisory on some filesystems; prove it with a real write.
  const probe = path.join(dir, `.ab-write-probe-${process.pid}`)
  try {
    writeFileSync(probe, "probe", { flag: "w" })
    rmSync(probe, { force: true })
  } catch (error) {
    throw new Error(`fixture directory is not writable: ${dir} (${String(error)})`)
  }
}

export type LoadedArm = {
  name: ArmName
  file: string
  options: Record<string, unknown>
  resolved: ResolvedConfig
  problems: string[]
}

export function loadArm(name: string): LoadedArm {
  if (!isArmName(name)) {
    throw new Error(`missing arm config: unknown arm "${name}" (expected one of ${ARM_NAMES.join(", ")})`)
  }
  const file = path.join(ARMS_DIR, `${name}.json`)
  let options: Record<string, unknown>
  try {
    options = readJson<Record<string, unknown>>(file)
  } catch (error) {
    throw new Error(`missing arm config: ${file} (${String(error)})`)
  }
  const { resolved, problems } = resolveOptions(options)
  if (problems.length > 0) {
    throw new Error(`arm config ${name} does not resolve cleanly: ${problems.join("; ")}`)
  }
  return { name, file, options, resolved, problems }
}

// Dotted paths where two JSON values differ (used by the arm-diff table and the
// a2-auto/a2-5m assertions).
export function diffPaths(a: unknown, b: unknown, prefix = ""): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return []
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)])
    return [...keys].flatMap((key) =>
      diffPaths((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], prefix === "" ? key : `${prefix}.${key}`),
    )
  }
  return [prefix]
}

export function armFileSha(file: string): string {
  return sha256(readFileSync(file))
}

export function homedir(): string {
  return os.homedir()
}

export function assertFixtureHome(fixture: string): void {
  assertFixturePath(fixture)
  const expected = path.join(path.resolve(fixture), "home")
  const actual = os.homedir()
  if (path.resolve(actual) !== path.resolve(expected)) {
    throw new Error(
      `fixture HOME mismatch: os.homedir()=${actual}, expected ${expected}. ` +
        `run.sh must invoke the harness with env -i HOME=<fixture>/home.`,
    )
  }
}

export const VERSIONS = { PLUGIN_VERSION, MONOLITH_VERSION, MONOLITH_SHA256 } as const

// --- read-only DB access (collector) ---------------------------------------------

// The collector NEVER writes: the connection is SQLITE_OPEN_READONLY at the driver level.
// proveReadOnly() records driver evidence that a write is rejected — the report prints
// the exact error instead of asserting read-only behavior on trust.
export function openReadOnly(dbPath: string): Database {
  if (!path.isAbsolute(dbPath)) throw new Error(`read-only open requires an absolute path: ${dbPath}`)
  return new Database(dbPath, { readonly: true })
}

export function proveReadOnly(dbPath: string): { ok: boolean; error: string } {
  const db = openReadOnly(dbPath)
  try {
    db.run("CREATE TABLE __ab_readonly_probe (x integer)")
    return { ok: false, error: "write was accepted — the connection is NOT read-only" }
  } catch (error) {
    return { ok: true, error: error instanceof Error ? error.message : String(error) }
  } finally {
    db.close()
  }
}


// --- fixture DB (writer) ---------------------------------------------------------

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS project (
  id text PRIMARY KEY,
  worktree text NOT NULL,
  vcs text,
  name text,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  sandboxes text NOT NULL
);
CREATE TABLE IF NOT EXISTS session_v2 (
  id text PRIMARY KEY,
  project_id text NOT NULL,
  parent_id text,
  slug text NOT NULL,
  directory text NOT NULL,
  title text,
  version text NOT NULL,
  metadata text,
  cost real DEFAULT 0 NOT NULL,
  tokens_input integer DEFAULT 0 NOT NULL,
  tokens_output integer DEFAULT 0 NOT NULL,
  tokens_reasoning integer DEFAULT 0 NOT NULL,
  tokens_cache_read integer DEFAULT 0 NOT NULL,
  tokens_cache_write integer DEFAULT 0 NOT NULL,
  agent text,
  model text,
  time_created integer NOT NULL,
  time_updated integer NOT NULL
);
CREATE TABLE IF NOT EXISTS session_message (
  id text PRIMARY KEY,
  session_id text NOT NULL,
  type text NOT NULL,
  seq integer NOT NULL,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  data text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS session_message_session_seq_idx ON session_message (session_id, seq);
CREATE TABLE IF NOT EXISTS session_part (
  message_id text NOT NULL,
  session_id text NOT NULL,
  ordinal integer NOT NULL,
  type text NOT NULL,
  call_id text,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  data text NOT NULL,
  PRIMARY KEY (message_id, ordinal)
);
CREATE INDEX IF NOT EXISTS session_part_session_message_idx ON session_part (session_id, message_id, ordinal);
`

export type SessionSeed = {
  id: string
  parentID?: string
  agent: string
  model: { providerID: string; id: string; variant?: string }
  version: string
  directory: string
  title?: string
  time: number
}

export type FixtureWriter = ReturnType<typeof createFixtureWriter>

export function createFixtureWriter(dbPath: string) {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new Database(dbPath, { create: true })
  db.exec("PRAGMA journal_mode = WAL")
  db.exec(SCHEMA_SQL)
  db.query("INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)").run(
    "proj_ab",
    path.dirname(dbPath),
    Date.now(),
    Date.now(),
    "[]",
  )
  const seq = new Map<string, number>()

  const nextSeq = (sessionID: string): number => {
    const value = (seq.get(sessionID) ?? 0) + 1
    seq.set(sessionID, value)
    return value
  }

  const addSession = (seed: SessionSeed): void => {
    db.query(
      `INSERT INTO session_v2
       (id, project_id, parent_id, slug, directory, title, version, metadata, cost,
        tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
        agent, model, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?, ?, ?, ?)`,
    ).run(
      seed.id,
      "proj_ab",
      seed.parentID ?? null,
      `ab-${seed.id.slice(-12)}`,
      seed.directory,
      seed.title ?? null,
      seed.version,
      JSON.stringify({ abHarness: true }),
      seed.agent,
      JSON.stringify(seed.model),
      seed.time,
      seed.time,
    )
  }

  const addMessage = (input: {
    id: string
    sessionID: string
    type: "user" | "assistant"
    time: number
    data: Record<string, unknown>
  }): number => {
    const order = nextSeq(input.sessionID)
    db.query(
      "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(input.id, input.sessionID, input.type, order, input.time, input.time, JSON.stringify(input.data))
    return order
  }

  const addPart = (input: {
    messageID: string
    sessionID: string
    ordinal: number
    tool: string
    callID?: string | null
    time: number
    data: Record<string, unknown>
  }): void => {
    db.query(
      "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, 'tool', ?, ?, ?, ?)",
    ).run(input.messageID, input.sessionID, input.ordinal, input.callID ?? null, input.time, input.time, JSON.stringify(input.data))
  }

  const updateSessionTotals = (input: {
    sessionID: string
    time: number
    cost: number
    tokens: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  }): void => {
    db.query(
      `UPDATE session_v2 SET
         cost = cost + ?, tokens_input = tokens_input + ?, tokens_output = tokens_output + ?,
         tokens_reasoning = tokens_reasoning + ?, tokens_cache_read = tokens_cache_read + ?,
         tokens_cache_write = tokens_cache_write + ?, time_updated = ?
       WHERE id = ?`,
    ).run(
      input.cost,
      input.tokens.input,
      input.tokens.output,
      input.tokens.reasoning,
      input.tokens.cache.read,
      input.tokens.cache.write,
      input.time,
      input.sessionID,
    )
  }

  const close = (): void => {
    db.close()
  }

  return { db, addSession, addMessage, addPart, updateSessionTotals, close }
}
