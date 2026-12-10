// plugin-package/index.ts — Flexibility Phase 1 dual-mode layout (design §D.1).
// Re-exports the plugin (and its test seams) from src/dispatch-policy.ts so the
// object-form `plugins` entry in opencode.json can load the plugin as a PACKAGE and
// carry `options`:
//
//   { "plugins": [ { "package": "/path/to/opencode-mandator/plugin-package",
//                    "options": { ... } } ] }
//
// Configured local package paths MUST be directories (a single file path is skipped by
// the v2 loader) — that is why this directory exists beside the file-discovery symlink
// install. Default install mode is UNCHANGED (file symlink via install.sh).
// One mode at a time: coexisting file-discovery and plugins-array entries for the
// same plugin id were observed DOUBLE-LOADING it live (2026-11-07: PRIMER injected
// twice, hooks duplicated) — switching modes = remove one AND add the other in the
// same step, then `opencode service restart` (the restart also guarantees the fresh
// module: a re-added entry re-uses the cached module otherwise — v2.3.2 reload probe,
// scripts/probe-reload.sh case 3).
export { default, _testStat, _djb2, _testReaddir } from "../src/dispatch-policy.ts"
