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
