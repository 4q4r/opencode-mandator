// src/version.ts — version identity for the dispatch-policy plugin and its monolith.
//
// PLUGIN_VERSION is derived from package.json (single source; no hand-typed duplicate).
// MONOLITH_VERSION selects the frozen gate-card artifact generation. A version change
// intentionally creates a new cache generation.
//
// MONOLITH_SHA256 recipe: SHA-256 over the four frozen artifact bytes concatenated in
// the fixed order
//   gate-card/common-card-v2.txt
//   gate-card/orchestrator-profile-v2.txt
//   gate-card/leaf-profile-v2.txt
//   gate-card/brief-template-v2.txt
// including each file's trailing LF (read as bytes, no newline normalization).
// This is a TEST/MAINTENANCE contract: it is never injected into the monolith text and
// the runtime never rejects a mismatch (the config is owner-owned).
import { readFileSync } from "node:fs"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version?: unknown
}

if (typeof pkg.version !== "string" || pkg.version === "") {
  throw new Error("src/version.ts: package.json must carry a non-empty string version")
}

export const PLUGIN_VERSION: string = pkg.version
export const MONOLITH_VERSION = "2"
export const MONOLITH_SHA256 = "10ae9225cd48d8eac181d8896ffb55d6f62b9aedad9a75c71b7caf4a59ad4f0a"
