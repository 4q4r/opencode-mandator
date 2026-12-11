// src/defaults.ts — the EMPTY defaults of the dispatch-policy plugin (opt-in
// enforcement flip, owner decision 2026-11-07: "Empty defaults, setup in JSON").
// Every value is OFF: an unconfigured plugin is COMPLETELY INERT — no gates, no denies,
// no primer injection, no description hint, no config problems. Enforcement exists only
// via explicit configuration (ctx.options via src/config.ts); the owner's setup lives as
// configuration, canonically snapshotted in tests/fixtures/mandator-setup.json (the
// pre-flip DEFAULTS plus the post-flip deltas) for the owner's opencode.json.
//
// OFF representations per group: empty arrays (dispatch/skills/gates/structure lists),
// "" (exaSubstring / memoryMandatePattern / chainOverrideMarker / paths / audit.path /
// every message template), {} (blocks, mcpSkillHints), null (caps.identicalMax /
// caps.chainMax / structure.stitchMinPrompt), false (requireAgent), and primer
// { mode: "default", text: "" } → nothing injected. Empty/absent is VALID everywhere;
// validation rules (types, regex compilability, cross-refs) stand.
//
// CONFIG-ERROR denies remain hardcoded (they report the config itself — never
// configurable). A firing guard whose deny template is empty still DENIES: the deny
// text falls back to the plugin's hardcoded generic line (src/dispatch-policy.ts).
//
// Derived forms the plugin builds at setup are NOT stored as compiled objects — DEFAULTS
// stays a plain serializable snapshot (parity-test-friendly); instead this module exports
// small pure builders that compile them (regex sources → RegExp with the original flags,
// deny-message templates → final strings via fill()). The plugin calls the builders once
// at module scope / inside setup, exactly where the inline constants used to live.
//
// Template mechanics (§A "messages"): deny templates substitute {var} placeholders via
// fill(). The COMPLIANCE_WARNING trailer is appended mechanically by the plugin (except
// where it never is: the identical-loop deny), so a template that embeds trailer text is
// a content bug.

export type BlockKey = "role" | "task" | "context" | "constraints" | "output"

// Recursively freeze a plain data structure (objects + arrays at every level). Exported:
// the parity test deep-freezes its snapshot literal with the same helper, and Phase 1's
// config resolver will reuse it for resolved configs.
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
    Object.freeze(value)
  }
  return value
}

// {var} substitution for the messages templates. Unknown placeholders are left as-is
// (unknown {var} in a configured template is caught at resolve time and falls back to
// the default template — see src/config.ts).
export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars ? vars[key] : match))
}

// Escape a literal string for use as a regex source (character-class safe: only
// metacharacters are escaped; `-` needs no escaping outside character classes).
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// §A caps.chainOverrideMarker → the Variant-A escape regex: marker + whitespace + a
// NON-EMPTY reason (bare marker does not unlock). Compiles to exactly the original
// /\[chain-cap-override\]\s*\S/i for the default marker.
export function buildChainOverrideRe(marker: string): RegExp {
  return new RegExp(`${escapeRegExp(marker)}\\s*\\S`, "i")
}

// §A structure.blocks → compiled block matchers. Keys are plain strings (Phase 2 allows
// custom block vocabularies; the canonical owner setup uses nine: five strict canonical
// headers + four tolerant Stitch keywords). Compiled with the original flag "i" and no
// "m" flag, so the canonical strict patterns anchor (?:^|\n): exact English headers at
// column 1, one per line, colon included. The "i" flag is case folding only (ROLE:
// passes; synonyms, translations, mid-sentence labels, Markdown headings/bold, and
// "Role :" do not). Keyword-presence per block — the honest, deterministic subset of
// "no bad prompts" (it cannot judge content quality, only structure; the COMPLIANCE
// WARNING covers the rest). Source of truth: the prompt-engineering-patterns skill —
// references/system-prompts.md ("Effective System Prompt Structure") and the template
// library (every generation template carries Task / Context / Requirements /
// Constraints / Output).
export function buildBlocks(
  blocks: Record<string, { name: string; pattern: string }>,
): Record<string, { name: string; re: RegExp }> {
  const out = {} as Record<string, { name: string; re: RegExp }>
  for (const key of Object.keys(blocks)) {
    out[key] = { name: blocks[key].name, re: new RegExp(blocks[key].pattern, "i") }
  }
  return out
}

// §A gates.memoryMandatePattern → compiled with the original flags "iu". The canonical
// owner pattern is English-only (`MEMORY.md` / `memory/(topics|projects)` / `global
// memory`). The `iu` flags stay because the option accepts custom Unicode sources: JS
// `\w` is ASCII-only, so a custom Cyrillic pattern needs `\p{L}` under the `u` flag.
export function buildMemoryMandateRe(pattern: string): RegExp {
  return new RegExp(pattern, "iu")
}

// The owner setup (the pre-flip DEFAULTS plus the post-flip deltas: the 4 mandatory
// skills, the 10 gated tool names, the MCP prefix table, the nine structure blocks
// (five strict canonical + four Stitch keywords), caps 4/6, the full message templates, the COMPLIANCE_WARNING trailer, and the PRIMER
// text) is NOT hard-coded anymore. Its canonical snapshot lives in
// tests/fixtures/mandator-setup.json (extracted mechanically from the pre-flip DEFAULTS,
// then updated by later merges: currently `patch` added to the gated tool set and the
// dead background option retired) — the controller lands it into
// ~/.config/opencode/opencode.json (plugin object-form options) after merge. The
// historical verification notes for those values (live-DB gated-name checks, MCP prefix
// conventions, Stitch surface decisions) remain valid and are documented in
// docs/RULES.md + the fixture's consumer tests.
export const DEFAULTS = deepFreeze({
  dispatch: {
    tools: [],
    forbiddenAgents: [],
    requireAgent: false,
  },
  skills: {
    mandatory: [],
    orchestrator: [],
  },
  gates: {
    tools: [],
    exaSubstring: "", // empty string = the substring rule is off (null also accepted as off)
    mcpRequirements: [],
    argumentRules: [], // [] = the argument-equality guard is off (inert default)
    readTargets: [],
    memoryMandatePattern: "", // empty = the ext-6.1 memory-mandate check is off
    // P1-2: the shipping default is true (leaf fan-out is denied when the leaf session
    // is positively identified). The opt-in flip keeps the plugin INERT: the deny can
    // only fire in a session whose parent metadata identifies it as a leaf, which
    // requires configured dispatch/monolith behavior in the first place; an unidentified
    // session is never denied (never false-deny an orchestrator).
    leafDispatch: true,
  },
  structure: {
    blocks: {},
    subagentProfile: [],
    stitchProfile: [],
    stitchPromptTools: [],
    stitchMinPrompt: null, // null = the length floor is off (the whole surface is off anyway with no tools)
  },
  caps: {
    identicalMax: null, // null = identical-dispatch breaker off
    chainMax: null, // null = continuation-chain cap off
    chainOverrideMarker: "", // empty = no escape marker accepted (over-cap continuations cannot unlock)
  },
  paths: {
    memoryIndex: "", // empty = overwrite guard off
    memoryTree: "",
  },
  // P1-1 (PR-7): monolith assembly + profiles. Every default preserves A0 (append
  // mode = the legacy primer only); with `append` the profiles are resolved but not
  // assembled, and the leaf profile is staged for P1-2 (never injected in PR-7).
  profiles: {
    orchestrator: {
      card: false, // include gate-card/orchestrator-profile-v2.txt
      skills: false, // include skills.mandatory + skills.orchestrator bodies
      memory: false, // include paths.memoryIndex + the two workflow memory files
    },
    subagent: {
      card: false, // include gate-card/leaf-profile-v2.txt (only when gates.leafDispatch is on)
      baseSkills: [], // [] = no extra leaf skill bodies (catalog only)
      memoryFromBrief: true, // parse the brief's optional Memory block
    },
  },
  monolith: {
    position: "append", // "append" = legacy primer only; "prepend" = common-card monolith
  },
  cache: {
    ttl: "5m", // ephemeral cache-hint TTL for the prepended monolith part; "auto" = P1-7 controller
    // P1-7: options for the deterministic per-session controller. They are read ONLY when
    // cache.ttl === "auto"; a pinned 5m/1h bypasses the controller. The fixed boundaries,
    // EWMA alpha, horizon, and hysteresis are code constants in src/adaptive-ttl.ts.
    auto: {
      minRequests: 3, // ... warming up until this many requests were observed
      maxSwitches: 2, // optimization switches per session (long-gap fallback is uncapped)
      writePremium5m: 1.25, // cache-write price / base input price (5m entry)
      writePremium1h: 2.0, // cache-write price / base input price (1h entry)
      readDiscount: 0.1, // cache-read price / base input price
    },
  },
  audit: {
    path: "", // "" = deny audit logging off (no file, no write attempt)
  },
  messages: {
    // Every template empty: a firing guard without a template still DENIES — the deny
    // text falls back to the plugin's hardcoded CONFIG-ERROR-style generic line. The
    // trailer (complianceWarning) is likewise empty by default, so a default-config
    // deny (if one ever fires) carries no trailer.
    complianceWarning: "",
    generalBan: "",
    agentMissing: "",
    gateMissing: "",
    structureFail: "",
    memoryMandateFail: "",
    memoryOverwriteFail: "",
    identicalLoopFail: "",
    chainCapFail: "",
    mcpSkillFail: "",
    argumentRuleFail: "",
    mcpSkillHints: {},
    descriptionHint: "",
  },
  primer: {
    // mode "default" + text "" → NOTHING is injected. With text configured (any mode)
    // the configured text is what gets injected (the pre-flip "shipped PRIMER stays
    // pinned" ruling is superseded: there is no shipped primer anymore).
    mode: "default",
    text: "",
  },
})

// ─────────────────────────────────────────────────────────────────────────────
// P2-2 / R5 (PR-15) — hard shell guards: push-main and secret-display.
//
// These two classes are the ones the owner's history proves are real accidents, not
// theoretical: the read-only false-positive review (PR-15-false-positive-review.md)
// found 94 genuine pushes to `main`/`master` and 413 credential-reading commands in
// 202,377 historical shell calls. Everything else the research flagged (stash,
// chained gates, kill-by-name, stale worktrees) stays AUDIT-ONLY — deliberately not
// guarded here.
//
// Contract:
//   · The patterns are FIXED code constants, never configuration. This module exports
//     them as plain data + one pure matcher; `matchShellGuard` with an empty `enabled`
//     list returns null, so the guard is inert by construction when nothing is enabled.
//   · Matching is lexical and conservative: it inspects the command text, never the
//     environment, filesystem, or tool output, and it performs no I/O.
//   · Deny messages and audit details name ONLY the category and (audit) the pattern id.
//     Command text, paths, env values, and output never leave this module.
//   · GUARD_OVERRIDE_MARKER is a one-shot escape hatch: the plugin strips it, allows the
//     command once per session, and logs an override event without command text. It is
//     never part of a pattern, so it cannot hide a guarded command from matching.
//
// Precision (evidence in the review document): push-main 94/94 matches were genuine
// protected-branch pushes. secret-display is conservative by policy — reads of
// credential-bearing files and env dumps deny even when the operator meant to inspect
// names only; the override is the documented escape for those false positives.

export type ShellGuardCategory = "push-main" | "secret-display"

export type ShellGuardMatch = { category: ShellGuardCategory; pattern: string }

// One-shot, per-session escape hatch. The plugin consumes it only when it actually
// bypasses a matching guard; a marker on a harmless command neither logs nor consumes.
export const GUARD_OVERRIDE_MARKER = "[guard-override]"

// Pattern ids are stable audit identifiers (docs/RULES.md §7.1 documents both rules and
// every id). `matchShellGuard(command, enabled)` filters matches by these ids.
export const SHELL_GUARD_PATTERNS: ReadonlyArray<{ id: string; category: ShellGuardCategory }> = [
  { id: "push-main-ref", category: "push-main" },
  { id: "push-all-refs", category: "push-main" },
  { id: "secret-file", category: "secret-display" },
  { id: "env-dump", category: "secret-display" },
  { id: "env-secret-var", category: "secret-display" },
  { id: "secret-var-echo", category: "secret-display" },
  { id: "git-credential", category: "secret-display" },
  { id: "keychain", category: "secret-display" },
]

export function hasGuardOverride(command: string): boolean {
  return command.includes(GUARD_OVERRIDE_MARKER)
}

// ── shell text handling ────────────────────────────────────────────────────

const SEGMENT_BREAKS = new Set([";", "\n", "&", "|"])
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"])
const PREFIX_WORDS = new Set(["if", "while", "until", "do", "then", "else", "elif", "!", "{"])

// Heredoc bodies are data, not commands: blank them so a config dump written into a
// file cannot look like a command that reads a secret.
function maskHeredocs(command: string): string {
  const lines = command.split("\n")
  let terminator: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (terminator !== null) {
      if (line.trim() === terminator) terminator = null
      lines[i] = ""
      continue
    }
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line)
    if (m !== null) terminator = m[2]!
  }
  return lines.join("\n")
}

type Segment = { text: string; start: number }

// Split on the shell operators that start a new command, quote-aware. `start` is the
// offset in the ORIGINAL command so pipeline analysis can read the rest of the line.
function splitSegments(command: string): Segment[] {
  const out: Segment[] = []
  let cur = ""
  let start = 0
  let quote: string | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote !== null) {
      cur += ch
      if (ch === quote && command[i - 1] !== "\\") quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
      continue
    }
    if (SEGMENT_BREAKS.has(ch)) {
      out.push({ text: cur, start })
      cur = ""
      start = i + 1
      continue
    }
    cur += ch
  }
  out.push({ text: cur, start })
  return out.filter((s) => s.text.trim() !== "")
}

function tokenize(segment: string): string[] {
  const out: string[] = []
  let cur = ""
  let quote: string | null = null
  let started = false
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!
    if (quote !== null) {
      if (ch === quote) quote = null
      else cur += ch
      started = true
      continue
    }
    if (ch === "#" && !started && (i === 0 || /\s/.test(segment[i - 1]!))) break
    if (ch === "'" || ch === '"') {
      quote = ch
      started = true
      continue
    }
    if (/\s/.test(ch)) {
      if (started) {
        out.push(cur)
        cur = ""
        started = false
      }
      continue
    }
    cur += ch
    started = true
  }
  if (started) out.push(cur)
  return out
}

function basename(token: string): string {
  const slash = token.lastIndexOf("/")
  return slash >= 0 ? token.slice(slash + 1) : token
}

function stripPrefixWords(tokens: string[]): string[] {
  let i = 0
  while (i < tokens.length && PREFIX_WORDS.has(tokens[i]!)) i++
  return tokens.slice(i)
}

// Strip transparent wrappers (sudo/command/nice/timeout/env assignments…). `envDump`
// reports that the segment itself prints the environment (bare `env`).
function unwrap(tokens: string[]): { argv: string[]; envDump: boolean } {
  let i = 0
  for (;;) {
    const t = tokens[i]
    if (t === undefined) break
    if (t === "sudo" || t === "command" || t === "builtin" || t === "time" || t === "nohup" || t === "exec") {
      i++
      while (i < tokens.length) {
        const a = tokens[i]!
        if (a === "--") {
          i++
          break
        }
        if (!a.startsWith("-")) break
        if (["-u", "-g", "-p", "-C", "-h", "-r", "-t", "-U"].includes(a)) i++
        i++
      }
      continue
    }
    if (t === "nice") {
      i++
      if (tokens[i] === "-n") i += 2
      continue
    }
    if (t === "timeout") {
      i += 2 // duration + command
      continue
    }
    if (t === "env") {
      let j = i + 1
      for (; j < tokens.length; j++) {
        const a = tokens[j]!
        if (a === "--") {
          j++
          break
        }
        if (a === "-u" || a === "--unset") {
          j++
          continue
        }
        if (a.startsWith("--unset=") || a === "-i" || a === "--ignore-environment" || a === "-0" || a === "--null") {
          continue
        }
        if (a.startsWith("-")) continue
        break
      }
      while (j < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[j]!)) j++
      if (j === tokens.length) return { argv: [], envDump: true }
      i = j
      continue
    }
    break
  }
  return { argv: tokens.slice(i), envDump: false }
}

// ── push-main ──────────────────────────────────────────────────────────────

const PROTECTED_REFS = new Set(["main", "master"])
const GIT_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--exec-path"])
const PUSH_VALUE_OPTS = new Set(["--repo", "--receive-pack", "--exec", "--push-option", "-o"])
const PUSH_ALL_OPTS = new Set(["--mirror", "--all", "--branches"])

function classifyPush(tokens: string[]): ShellGuardMatch | null {
  const { argv, envDump } = unwrap(tokens)
  if (envDump || argv.length === 0 || argv[0] !== "git") return null
  let i = 1
  while (i < argv.length) {
    const a = argv[i]!
    if (!a.startsWith("-")) break
    i += GIT_VALUE_OPTS.has(a) ? 2 : 1
  }
  if (argv[i] !== "push") return null
  i++
  let dryRun = false
  let allMode = false
  let repoViaFlag = false
  const positionals: string[] = []
  while (i < argv.length) {
    const a = argv[i]!
    // `--dry-run` performs no remote update at all, so it passes by design: it is the
    // documented way to check a protected-branch push before doing it.
    if (a === "--dry-run" || a === "-n") {
      dryRun = true
      i++
      continue
    }
    if (PUSH_ALL_OPTS.has(a)) {
      allMode = true
      i++
      continue
    }
    if (a === "--repo") {
      repoViaFlag = true
      i += 2
      continue
    }
    if (a.startsWith("--repo=")) {
      repoViaFlag = true
      i++
      continue
    }
    if (PUSH_VALUE_OPTS.has(a)) {
      i += 2
      continue
    }
    if (a.startsWith("-")) {
      i++
      continue
    }
    positionals.push(a)
    i++
  }
  if (dryRun) return null
  // `--mirror`/`--all`/`--branches` push every branch, which necessarily includes the
  // protected one; there is no refspec to inspect.
  if (allMode) return { category: "push-main", pattern: "push-all-refs" }
  const specs = repoViaFlag ? positionals : positionals.slice(1)
  for (const spec of specs) {
    let s = spec.replace(/^\+/, "")
    if (s.endsWith(":")) s = s.slice(0, -1)
    const colon = s.lastIndexOf(":")
    let dst = colon >= 0 ? s.slice(colon + 1) : s
    if (dst === "") continue
    dst = dst.replace(/^refs\/heads\//, "").replace(/^refs\/tags\//, "")
    if (PROTECTED_REFS.has(dst)) return { category: "push-main", pattern: "push-main-ref" }
  }
  return null
}

// ── secret-display ─────────────────────────────────────────────────────────

const DISPLAY_CMDS = new Set([
  "cat", "bat", "less", "more", "head", "tail", "nl", "xxd", "od", "hexdump", "strings",
  "base64", "grep", "rg", "sed", "awk", "cut", "sort", "uniq", "jq",
])
const GREP_NO_CONTENT = new Set(["-l", "-L", "-c", "-q", "--files-with-matches", "--files-without-match", "--count", "--quiet", "--silent"])
const OUTPUT_REDIRECTS = new Set([">", ">>", "1>", "1>>", "2>", "2>>", "&>", "&>>", ">|"])

function isSecretPath(token: string): boolean {
  const p = token.replace(/^["']|["']$/g, "").replace(/^\.\//, "")
  const base = p.slice(p.lastIndexOf("/") + 1)
  if (/^\.env(\.|$)/.test(base)) {
    // Committed templates are documentation, not credentials.
    return !/\.(example|sample|template|dist|schema)(\.|$)/.test(base)
  }
  if (base === "opencode.json") return true
  if (base === "auth.json" && /opencode/.test(p)) return true
  if (/(?:^|\/)\.ssh\//.test(p)) {
    if (base === "id_*") return true
    if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(base) && !base.endsWith(".pub")) return true
  }
  if (p.endsWith("/.aws/credentials") || p === ".aws/credentials" || p.includes("/.aws/credentials")) return true
  const fixed = [
    "/.netrc", "/.npmrc", "/.pypirc", "/.git-credentials", "/.docker/config.json",
    "/.config/gh/hosts.yml", "/.kube/config", "/.config/gcloud/application_default_credentials.json",
  ]
  return fixed.some((suffix) => p.endsWith(suffix) || p === suffix.slice(1))
}

function isSecretDir(token: string): boolean {
  const p = token.replace(/^["']|["']$/g, "").replace(/\/+$/, "")
  return /(?:^|\/)\.config\/opencode$/.test(p) || p === "~/.config/opencode"
}

// File operands only: a redirect TARGET is a write, and the first positional of
// grep/rg/sed/awk/jq is the pattern, not a path.
function fileOperands(cmd: string, args: string[]): string[] {
  const out: string[] = []
  let patternSeen = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === "--") {
      out.push(...args.slice(i + 1))
      break
    }
    if (OUTPUT_REDIRECTS.has(a) || /^(?:\d?>>?|&>>?|>\|)$/.test(a)) {
      i++ // output target is not a read
      continue
    }
    if (/^(?:\d?>>?|&>>?|>\|)/.test(a) && a !== ">") continue
    if (a === "-e" || a === "-f" || a === "--regexp" || a === "--file") {
      patternSeen = true
      i++
      continue
    }
    if (a.startsWith("-") && a !== "-") continue
    if (["grep", "rg", "sed", "awk", "jq"].includes(cmd) && !patternSeen) {
      patternSeen = true
      continue
    }
    out.push(a)
  }
  return out
}

// `grep -l/-c/-q` (and long forms) print no matching line content.
function grepShowsContent(args: string[]): boolean {
  for (const a of args) {
    if (a === "--") break
    if (!a.startsWith("-") || a === "-") continue
    if (GREP_NO_CONTENT.has(a)) return false
    if (/^-[A-Za-z]+$/.test(a) && /[lLcq]/.test(a.slice(1))) return false
  }
  return true
}

function sedInPlace(args: string[]): boolean {
  return args.some(
    (a) => a === "--in-place" || a.startsWith("--in-place=") || a === "-i" || a.startsWith("-i.") || /^-[A-Za-z]*i[A-Za-z]*$/.test(a),
  )
}

const SECRET_SEGMENTS = new Set([
  "KEY", "KEYS", "TOKEN", "TOKENS", "SECRET", "SECRETS", "PASSWORD", "PASSWORDS", "PASSWD",
  "PASS", "CREDENTIAL", "CREDENTIALS", "AUTH", "APIKEY", "PRIVATE",
])

function isSecretVarName(name: string): boolean {
  return name.split("_").some((seg) => SECRET_SEGMENTS.has(seg.toUpperCase()))
}

function secretVarIn(tokens: string[]): boolean {
  for (const token of tokens) {
    const re = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g
    let m: RegExpExecArray | null
    while ((m = re.exec(token)) !== null) {
      if (isSecretVarName(m[1] ?? m[2]!)) return true
    }
  }
  return false
}

// `env | grep -v KEY` (inverted filter) hides names, not values: it prints every OTHER
// variable, secrets included. The positive form prints only the matching names, but the
// lines still carry `NAME=value`, so both deny; a names-only pipeline is handled below.
const ENV_PIPE = /(?:^|[;&|()\n])\s*(?:sudo\s+)?(?:env|printenv)\b[^|;\n]*\|\s*grep\s+[^|;\n]*(?:-v|--invert-match)\b[^|;\n]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i
const ENV_SECRET_POSITIVE =
  /(?:^|[;&|()\n])\s*(?:sudo\s+)?(?:env|printenv)\b[^|;\n]*\|\s*grep\s+(?![^|;\n]*(?:-v|--invert-match))[^|;\n]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i

// ── env pipeline analysis ──────────────────────────────────────────────────
// `env | cut -d= -f1` and friends print variable NAMES only; they are not secret
// dumps. A value-stripping stage before the output makes the rest name-only, as long
// as no later stage can turn those names back into values (xargs/printenv/shell).
function pipelineAt(command: string, start: number): string {
  const out: string[] = []
  let quote: string | null = null
  let escaped = false
  for (let i = start; i < command.length; i++) {
    const ch = command[i]!
    if (escaped) {
      out.push(ch)
      escaped = false
      continue
    }
    if (ch === "\\") {
      out.push(ch)
      escaped = true
      continue
    }
    if (quote !== null) {
      out.push(ch)
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      out.push(ch)
      continue
    }
    if (ch === ";" || ch === "&" || ch === "\n") break
    out.push(ch)
  }
  return out.join("")
}

function lineAt(command: string, start: number): string {
  const end = command.indexOf("\n", start)
  return end < 0 ? command.slice(start) : command.slice(start, end)
}

function splitPipes(pipeline: string): string[] {
  const out: string[] = []
  let cur = ""
  let quote: string | null = null
  let escaped = false
  for (const ch of pipeline) {
    if (escaped) {
      cur += ch
      escaped = false
      continue
    }
    if (ch === "\\") {
      cur += ch
      escaped = true
      continue
    }
    if (quote !== null) {
      cur += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === "|") {
      out.push(cur)
      cur = ""
      continue
    }
    cur += ch
  }
  out.push(cur)
  return out
}

function stageStripsValues(stage: string): boolean {
  const t = stage.trim()
  if (/^cut\b/.test(t)) {
    const hasDelimiter = /-d\s*['"]?=['"]?/.test(t)
    const firstFieldOnly = /-f\s*['"]?1['"]?(?:\s|$)/.test(t) && !/-f\s*['"]?\d+\s*,/.test(t)
    return hasDelimiter && firstFieldOnly
  }
  if (/^sed\b/.test(t)) return /\bs\/=.*\/[^/]*\/?/.test(t)
  if (/^awk\b/.test(t)) {
    if (!/-F\s*['"]?=/.test(t)) return false
    const brace = t.indexOf("{")
    if (brace < 0) return false
    const action = t.slice(brace)
    if (!/^\{\s*print\s+\$1(?:\s*,\s*\$1)?(?:\s*["'][^"']*["'])?\s*;?\s*\}/.test(action)) return false
    return !/\$[02-9]/.test(action)
  }
  return false
}

function stageReintroducesValues(stage: string): boolean {
  return /\b(?:xargs|printenv|eval|exec)\b/.test(stage) || /(?:^|\s)(?:bash|sh|zsh|dash|ksh|fish)\b/.test(stage)
}

function envDumpMatch(command: string, start: number): ShellGuardMatch | null {
  const pipeline = pipelineAt(command, start)
  if (ENV_SECRET_POSITIVE.test(pipeline)) return { category: "secret-display", pattern: "env-dump" }
  if (ENV_PIPE.test(pipeline)) return null
  const stages = splitPipes(pipeline)
  const stripAt = stages.findIndex((stage, i) => i > 0 && stageStripsValues(stage))
  if (stripAt > 0) {
    // Names are stripped, but a later stage on the same line can turn them back into
    // values (xargs printenv, a shell loop), so inspect the whole line tail.
    const line = lineAt(command, start)
    const pipe = line.indexOf("|")
    const tail = pipe < 0 ? "" : line.slice(pipe + 1)
    if (!stageReintroducesValues(tail)) return null
  }
  return { category: "secret-display", pattern: "env-dump" }
}

function classifyEnv(argv: string[], command: string, start: number): ShellGuardMatch | null {
  const cmd = argv[0]!
  if (cmd === "env") {
    let i = 1
    let runMode = false
    while (i < argv.length) {
      const a = argv[i]!
      if (a === "--") {
        runMode = i + 1 < argv.length
        break
      }
      if (a === "-u" || a === "--unset") {
        i += 2
        continue
      }
      if (a.startsWith("--unset=") || a === "-i" || a === "--ignore-environment" || a === "-0" || a === "--null") {
        i++
        continue
      }
      if (a.startsWith("-")) {
        i++
        continue
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
        i++
        continue
      }
      runMode = true
      break
    }
    if (runMode) return null
    return envDumpMatch(command, start)
  }
  if (cmd === "printenv") {
    const names = argv.slice(1).filter((a) => !a.startsWith("-"))
    if (names.length === 0) return envDumpMatch(command, start)
    if (names.some((n) => isSecretVarName(n))) return { category: "secret-display", pattern: "env-secret-var" }
    return null
  }
  if (cmd === "set") {
    if (argv.length === 1) return { category: "secret-display", pattern: "env-dump" }
    return null
  }
  if (cmd === "export") {
    if (argv.length === 1 || argv.includes("-p")) return { category: "secret-display", pattern: "env-dump" }
    return null
  }
  if (cmd === "declare" || cmd === "typeset") {
    const flags = argv.slice(1).filter((a) => a.startsWith("-"))
    const names = argv.slice(1).filter((a) => !a.startsWith("-"))
    const prints = flags.some((f) => /^-[A-Za-z]*[px][A-Za-z]*$/.test(f)) || argv.length === 1
    if (names.length === 0 && (prints || flags.some((f) => /^-[A-Za-z]*x[A-Za-z]*$/.test(f)))) {
      return { category: "secret-display", pattern: "env-dump" }
    }
    if (prints && names.some((n) => isSecretVarName(n))) {
      return { category: "secret-display", pattern: "env-secret-var" }
    }
    return null
  }
  return null
}

function classifyGitConfig(argv: string[], segment: string): ShellGuardMatch | null {
  if (argv[0] !== "git") return null
  let i = 1
  while (i < argv.length && argv[i]!.startsWith("-")) {
    i += GIT_VALUE_OPTS.has(argv[i]!) ? 2 : 1
  }
  if (argv[i] !== "config") return null
  const rest = argv.slice(i + 1)
  let query = false
  let key = ""
  for (let j = 0; j < rest.length; j++) {
    const a = rest[j]!
    if (a === "--get" || a === "--get-all" || a === "--get-regexp") {
      query = true
      key = rest[j + 1] ?? ""
      j++
      continue
    }
    if (a.startsWith("--get=")) {
      query = true
      key = a.slice("--get=".length)
      continue
    }
    if (!a.startsWith("-") && key === "") key = a
  }
  if (!query) return null
  if (/password|passwd|token|secret/i.test(key)) return { category: "secret-display", pattern: "git-credential" }
  if (/credential/i.test(key) && !/(?:^|\.)(helper|username)$/i.test(key)) {
    return { category: "secret-display", pattern: "git-credential" }
  }
  return null
}

function classifySecret(command: string, segment: string, tokens: string[], start: number): ShellGuardMatch | null {
  const { argv, envDump } = unwrap(tokens)
  if (envDump) return envDumpMatch(command, start)
  if (argv.length === 0) return null
  const cmd = basename(argv[0]!)

  const env = classifyEnv(argv, command, start)
  if (env !== null) return env

  const config = classifyGitConfig(argv, segment)
  if (config !== null) return config

  if (DISPLAY_CMDS.has(cmd)) {
    const args = argv.slice(1)
    if (cmd === "sed" && sedInPlace(args)) return null
    if ((cmd === "grep" || cmd === "rg") && !grepShowsContent(args)) return null
    for (const arg of fileOperands(cmd, args)) {
      if (isSecretPath(arg)) return { category: "secret-display", pattern: "secret-file" }
      if ((cmd === "grep" || cmd === "rg") && isSecretDir(arg)) {
        return { category: "secret-display", pattern: "secret-file" }
      }
    }
  }

  if (cmd === "echo" || cmd === "printf" || cmd === "print" || cmd === "cat") {
    if (secretVarIn(argv.slice(1))) return { category: "secret-display", pattern: "secret-var-echo" }
  }

  if (/\bsecurity\s+(?:find-generic-password|find-internet-password|dump-keychain)\b/.test(segment)) {
    return { category: "secret-display", pattern: "keychain" }
  }
  return null
}

// ── entry point ────────────────────────────────────────────────────────────

function classifySegment(command: string, segment: string, start: number): ShellGuardMatch | null {
  const tokens = stripPrefixWords(tokenize(segment))
  if (tokens.length === 0) return null
  const first = basename(tokens[0]!)
  // `bash -lc '…'` / `sh -ec '…'` run the quoted string as a script: unwrap and
  // classify the inner command so the wrapper is not a bypass.
  if (SHELLS.has(first)) {
    const c = tokens.findIndex((t, idx) => idx > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(t))
    if (c > 0) return classifyCommand(tokens.slice(c + 1).join(" "))
    return null
  }
  if (first === "eval") return classifyCommand(tokens.slice(1).join(" "))
  return classifyPush(tokens) ?? classifySecret(command, segment, tokens, start)
}

function maskSingleQuoted(s: string): string {
  return s.replace(/'[^']*'/g, (m) => " ".repeat(m.length))
}

// Blank shell comments so backticked text inside a comment ("`env -i`") is not
// mistaken for a command substitution. Quote-aware; `#` starts a comment only at a
// word boundary outside quotes.
function stripComments(s: string): string {
  const out: string[] = []
  let quote: string | null = null
  let escaped = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (escaped) {
      out.push(ch)
      escaped = false
      continue
    }
    if (ch === "\\") {
      out.push(ch)
      escaped = true
      continue
    }
    if (quote !== null) {
      out.push(ch)
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      out.push(ch)
      continue
    }
    if (ch === "#" && (i === 0 || /[\s;|&(]/.test(s[i - 1]!))) {
      while (i < s.length && s[i] !== "\n") i++
      if (i < s.length) out.push("\n")
      continue
    }
    out.push(ch)
  }
  return out.join("")
}

export function classifyCommand(command: string): ShellGuardMatch | null {
  const masked = stripComments(maskHeredocs(command))
  const scan = maskSingleQuoted(masked)
  // Command substitution and backticks run their content: classify it recursively.
  for (const source of ["\\$\\(([^()]*)\\)", "`([^`]*)`"]) {
    const re = new RegExp(source, "g")
    let m: RegExpExecArray | null
    while ((m = re.exec(scan)) !== null) {
      const inner = classifyCommand(m[1]!)
      if (inner !== null) return inner
    }
  }
  for (const segment of splitSegments(masked)) {
    const match = classifySegment(masked, segment.text, segment.start)
    if (match !== null) return match
  }
  return null
}

// Pure matcher. An empty `enabled` list means the guard is inert (no pattern ships
// enabled outside the plugin's own fixed wiring); matches outside the list are ignored.
export function matchShellGuard(
  command: string,
  enabled: readonly string[] = SHELL_GUARD_PATTERNS.map((p) => p.id),
): ShellGuardMatch | null {
  if (enabled.length === 0) return null
  const match = classifyCommand(command)
  if (match === null) return null
  return enabled.includes(match.pattern) ? match : null
}
