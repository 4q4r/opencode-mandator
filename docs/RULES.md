# RULES.md — Enforcement Spec

The exact behavior of the `dispatch-policy` plugin, extracted from `src/dispatch-policy.ts`
(the single source of truth; this document describes it, never replaces it).
English only, tables aligned `| :-- |`.

## 0. Runtime evidence and the canonical policy source

Runtime verification evidence:

| :-- | Runtime | Version | Evidence |
| :-- | :-- | :-- | :-- |
| Supported floor | `opencode` binary | **v2.3.0+** | the minimum version this plugin supports |
| Target evidence | PATH binary (probes) | **v2.3.2** | live probes 2026-12-09, PR #21 (`scripts/probe-tool-names.sh`, `scripts/probe-options.sh`, `scripts/probe-reload.sh`) |
| Plugin package (dev baseline) | `@opencode/plugin` | **2.3.2** | lockfile-pinned in `bun.lock` (manifest spec `latest` kept); the whole `@opencode/*` family resolves to 2.3.2. PR-14 upgraded from 2.0.29 with six-seam capture parity and `bun test` 298/298. Registry `latest` 2.5.1 is deliberately outside this baseline. |
| Live service (reference machine) | managed service | **2.64.0** | recorded separately — NOT a plugin requirement |
| Superseded | — | v2.0.27 (2026-10-14 session-DB inspection) | historical; every claim anchored to it was re-verified on v2.3.2 or retired |

Official-docs anchors (v2.3.x, opencode.ai/docs/plugins + docs/mcp-servers, verified
2026-12-09 via Context7 and Exa): watched-config changes reload automatically; unwatched
local dependencies may still require a restart; the flat MCP tool name is
`<server>_<tool>` with letters/numbers/`_`/`-` KEPT (other characters → `_`).

Storage note for DB-reading scripts/docs: v2 sessions store tool parts in
`session_message` + `session_part` — join `session_part`; the legacy v1 `part` table is
dead for v2-native sessions, never read it.

**Canonical policy source (P0-9).** The canonical VALUES live in
[`tests/fixtures/mandator-setup.json`](../tests/fixtures/mandator-setup.json); the
normative RULES live in this file. `README.md` and `docs/BRIEFS.md` derive from and
reference these two — they must not carry their own policy text. There is no second
policy text. The P1 monolith (gate card + profiles) will be assembled from this same
canonical source; "one file hash" over the policy text is a **P1 outcome**, not a P0
one.

> **Opt-in enforcement (owner decision 2026-11-07).** The built-in defaults are EMPTY:
> with no plugin options the plugin is completely INERT — no gates, no denies, no primer
> injection, no description hint, no config problems. Everything below describes the
> behavior of a CONFIGURED plugin; the canonical owner setup lives in
> `tests/fixtures/mandator-setup.json` (the values shown in the tables below).

## 1. Gated set

A tool call whose name is in the gated set is **DENIED** until the calling session
meets the prerequisites below. The gated set exists only where configured
(`gates.tools` + non-empty `gates.exaSubstring` + `gates.mcpRequirements` prefixes —
§6.2); an unconfigured plugin gates nothing. The names below are the canonical owner
setup's gated set, verified against stored dispatches in the session DB (read-only
sqlite; originally inspected on v2.0.27 2026-10-14, tool-part names re-observed live
on v2.3.2 by the PR-3/PR #21 probes — via `session_part`, not legacy `part`).

| :-- | Tool name(s) | Status on this install |
| :-- | :-- | :-- |
| File edits | `edit`, `write`, `patch` | live (patch: ~4k calls in the session DB; gated since 2026-12-09 — `apply_patch` stays a defensive alias, see the Shell row) |
| Shell | `shell` (live bash-class), `bash`, `apply_patch` (legacy, defensive) | `shell` 52k+ calls; legacy kept on purpose |
| Dispatch | `subagent` | live (legacy `task` retired 2026-09-16, deliberately unguarded) |
| Web | `webfetch`, `websearch` | live |
| Code Mode | `execute` | live; gates the `tools.exa.*` composition bypass surface |
| MCP exa | any tool name containing the substring `exa` (e.g. `exa_web_search_exa`) | live |
| MCP skill-requirement (ext 7.1) | any tool name starting with `context7` or `adb_mcp` (the CONFIGURED prefixes — flat `<server>_<tool>` MCP convention) | live names: `context7_resolve_library_id`, `context7_query_docs`; the `adb-mcp` server yields `adb-mcp_<tool>` (hyphen KEPT — v2.3.2 live probe, PR #21: flat names keep letters/numbers/`_`/`-`), so the canonical `adb_mcp` prefix does NOT match that server (alias = deferred config-only follow-up, D-I6) |

Whitelisted **by construction** (never gated, they are the compliance paths):
`skill`, `read`, `grep`, `glob`, `todo*`, `question`, `read_mcp_resource`,
non-exa MCP tools **without a skill requirement** (§2 row 10 — since ext 7.1 the
`context7*` / `adb_mcp*` prefixes are the one gated MCP exception).

## 2. Prerequisites per action

Applies to a CONFIGURED plugin (see the §1 note: empty defaults enforce nothing). Each
row below is active only while its option makes the guard meaningful (§6.1 table).

| :-- | Action | Prerequisites (all required, per session) |
| :-- | :-- | :-- |
| 1 | Any gated tool call | `skill` invoked for **brainstorming**, **grilling**, **build-with-exa**, **context7-mcp** + a completed `read` of `~/.config/opencode/MEMORY.md` |
| 2 | `subagent` dispatch (additionally) | `skill` for **subagent-driven-development** + **dispatching-parallel-agents** + **prompt-engineering-patterns** + completed reads of `~/.config/opencode/memory/topics/workflow.md` **and** `workflow-git-pr.md` |
| 3 | `subagent` with `agent: "general"` | Never allowed, any state |
| 4 | Fresh `subagent` dispatch / long Stitch prompt | The free-text `prompt` must carry the five exact English line-start headers at column 1, one per line, colon included — see "Prompt-structure gate" below |
| 5 | Fresh `subagent` dispatch (additionally) | The brief must **mandate reading global memory** — keyword presence: `MEMORY.md`, `memory/topics`, `memory/projects`, or "global memory" (the canonical pattern is English-only) — see "ext 6 wave" below |
| 6 | `write` to an existing global memory file | Never allowed, any state — append/supersede via `edit`; creating a NEW memory file passes |
| 7 | `subagent` with `agent` missing/empty | Never allowed, any state (actionable deny; `agent: "general"` still gets the row-3 ban message) |
| 8 | `subagent` fresh dispatch identical to an earlier one in the same session (same agent + prompt), count reaching 4 | Never allowed from the 4th identical fresh dispatch — 3 identical executions pass; per-session counter (djb2), continuations exempt — see "ext 6 wave" below |
| 9 | `subagent` continuation of the same child session within one parent session, count passing 6 | Never allowed from the 7th continuation of the same child — 6 pass (increment-then-check on continuations that reach the check; denials by earlier gates never increment — cap denials and overrides do); a continuation prompt carrying `[chain-cap-override] <reason>` may pass beyond the cap — see "ext 6 wave" below |
| 10 | Gated MCP tool starting with a skill-requirement prefix — `context7*` / `adb_mcp*` (ext 7.1, prefix match on the flat `<server>_<tool>` name; these are the CONFIGURED prefix entries) | `skill` for the mapped skill: `context7*` → **context7-mcp**, `adb_mcp*` → **adb-mcp**. Honest note (v2.3.2 live probe, PR #21): this row's live enforcement is currently VACUOUS — the `context7` entry cannot fire while context7-mcp is mandatory (row 1 gates every gated call on it first; kept for message specificity + future-proofing if the mandatory set ever changes), and the canonical `adb_mcp` prefix does NOT match the `adb-mcp` server's real flat names (`adb-mcp_<tool>`, hyphen kept) — adding the `adb-mcp` alias is a deliberately deferred config-only follow-up (D-I6). Deliberately no mappings for zai-mcp-server / cloakbrowser / stitch / ssh-any / circumvention-corpus — no related skills exist (docs/BACKLOG.md) |
| 11 | Tool call matching `gates.argumentRules` (canonical: `cloakbrowser_cloak_launch`) | The named input field must STRICTLY equal the configured scalar — exact tool name, no coercion or substring, no session prerequisites. A mismatch denies immediately; invalid rules fail closed (§6.3) |
| 12 | `subagent` call from a positively identified leaf session | Never allowed when `gates.leafDispatch` is true (shipping default). Identification: `session.get(sessionID)` → non-empty `parentID` (primary), or a child session id recorded from a completed `subagent` result (fallback); an unidentified session is never denied. Continuations from a leaf are denied too — a leaf must not dispatch at all. PR-9 `probe-profile.sh` owns live proof; PR-8 claims unit-level behavior only |

Rationale (owner decision 2026-10-24): **prompt-engineering-patterns** is mandated on the
dispatch path because dispatch briefs (subagent prompts) and agent-MCP prompts are prompts —
the orchestrator must apply prompt-engineering patterns when writing them.

### Prompt-structure gate (ext 5, owner decision 2026-10-24)

Deterministic keyword-presence check on free-text `prompt` inputs — the checkable subset
of "no bad prompts". Source of truth: the **prompt-engineering-patterns** skill
(`references/system-prompts.md` — "Effective System Prompt Structure": Role + Expertise +
Behavioral Guidelines + Output Format + Constraints; every template in the library carries
Task / Context / Requirements / Constraints / Output). The canonical vocabulary is
**nine keys** in `tests/fixtures/mandator-setup.json`: five strict canonical headers plus
four tolerant `stitch_*` keyword keys for the Stitch surface (the tool's role is fixed).
Matching is exact: each strict pattern anchors `(?:^|\n)` and requires the literal header
with its colon at column 1; the compiled `i` flag is case folding only (`ROLE:`,
`Output Format:` pass). There is no multiline flag, so a mid-sentence label never matches.
Synonyms (`Goal:`, `Background:`, `Requirements:`, `Deliverable:`, `Success criteria:`),
translations, Markdown headings or bold, and `Role :` deny. The four `stitch_*` patterns
stay tolerant keyword matchers by design.

| :-- | Surface | Required blocks |
| :-- | :-- | :-- |
| `subagent`, fresh dispatch (`sessionID` absent) | Role / Task / Context / Constraints / Output format |
| `stitch_generate_screen_from_text`, `stitch_edit_screens`, `stitch_generate_variants`, `prompt` ≥ 120 chars | Task / Context / Constraints / Output format (no Role — the tool's role is fixed) |

Exemptions (by design — don't block commands where free text cannot or should not be forced):

- Subagent **continuations** (`sessionID` present): the original dispatch already passed.
- Stitch prompts **shorter than 120 chars**: the tools themselves recommend re-calling with
  an accepted suggestion verbatim (e.g. "Yes, make them all") — tactical follow-ups flow.
- All other Stitch surfaces: ID/enum tools; `create_project.title` (a label, not a prompt);
  `designMd` / `styleGuidelines` (design-spec genre, not task prompts); `upload_design_md`
  (base64 file upload).
- Runtime names `stitch_*` follow the verified flat MCP convention (`exa_web_search_exa`
  lives in the session DB); no live Stitch calls existed at implementation time — a rename
  would silently disable the check (same degradation as the tool-description hint).

Ordering: bans (incl. rows 3 and 7) → leaf-dispatch deny (row 12) → skill/memory gate →
MCP→skill gate (row 10) →
structure check → memory-mandate check → per-path counter — identical-dispatch breaker on
the fresh path (row 8), continuation-chain cap on continuations (row 9). Compliance first —
load the skill, then the brief is validated, then its memory mandate is verified, and only
then does the per-path counter run, so compliance-teaching denies keep precedence: a gate/
structure deny never consumes a counter, and a continuation increments the cap only after
passing every earlier check.

Recording rules (what counts as compliance):

- A `skill` invocation counts **only** on `status: "completed"` — a failed load never counts.
- A `read` counts when its `path` resolves (after `~`-expansion) to a tracked target
  (suffix match); absolute and `~/` forms both accepted (both occur in real traffic).
- State is **per-session** (`Map<sessionID, …>`): a second session stays fully gated.
- State clears on server restart **and** on a plugin module re-import (a watched-source
  edit hot-reloads = re-imports the module, clearing state). A config-only option
  change is picked up live and does **NOT** clear state (v2.3.2 reload probe, §6.1).

### ext 6 wave (owner decisions 2026-10-25; spec source: the ext-6 analyst report, 2026-10-25)

Wave 1 shipped three deterministic layers (6.1, 6.6, 6.7); wave 2 shipped the
identical-dispatch circuit breaker (6.4) and wave 3 the continuation-chain cap (6.3,
Variant A), both on 2026-10-25. The final two shipped later — 6.2 as the optional
`audit.path` log (PR-10) and 6.5 as the two fixed shell guards `push-main` /
`secret-display` (PR-15; the pkill/killall slice moved to native `opencode.json` V2
permission rules, owner decision 2026-10-25). [`docs/BACKLOG.md`](BACKLOG.md) records the
shipped status and the audit-only remainder.

**Memory-mandate keyword (6.1).** A fresh dispatch brief (`sessionID` absent) must contain a
memory-reading mandate — keyword presence, case-insensitive:
`/(MEMORY\.md|memory\/(topics|projects)|global memory)/iu`.
Continuations are exempt (the original dispatch already passed). The check runs after the
structure check, so ordering is preserved. Mechanical enforcement of the owner hard dispatch
protocol of 2026-10-10; the analyst grounding measured 8.5% of post-plugin fresh briefs
violating it. The canonical pattern is English-only (the legacy Russian alternative was
removed with the strict-header contract); the `u` flag stays because custom installs may
supply Unicode sources — JS `\w` is ASCII-only, so a Cyrillic pattern needs `\p{L}`.
Pinned by tests: a Russian-only mandate now denies.

**Memory whole-file overwrite guard (6.6).** A `write` whose target resolves (after
`~`-expansion, shared `expandTilde` helper) under the global memory tree
(`.config/opencode/memory/`, incl. the root `MEMORY.md`) **and** whose file already exists
(`fs.existsSync`) is denied: whole-file rewrites of memory race concurrent agents — the
mechanism behind the 2026-10-09/10 incidents. Creating a NEW memory file passes; `edit` is
untouched by design (append/supersede-in-place is the sanctioned path). The runtime `write`
input key is `path`; legacy stored calls used `filePath` — both are checked, `path` preferred.
Honest failure mode: a stat failure **allows** the call — this layer is a hygiene backstop,
not a security boundary (grounding: zero post-plugin memory writes).

**Agent-missing deny (6.7).** A dispatch with `agent` missing, empty, or whitespace-only gets
an actionable deny instead of the runtime's generic schema error (`Invalid arguments … agent:
Missing key`). The check sits before the `general` ban, but `agent: "general"` is a non-empty
string, so the ban message still wins for that value. Message-quality layer: the runtime
already blocks the missing-key subclass.

**Identical-dispatch circuit breaker (6.4, wave 2 — owner approved 2026-10-25).** A fresh
dispatch (`sessionID` absent) identical to an earlier one **in the same session** — same
`agent` + `prompt`, keyed by an inline djb2 digest over `agent + "\u0000" + prompt` — is
denied when the per-session count reaches **4**: increment-then-check, so 3 identical
executions pass and the 4th is denied (a legitimate reviewer panel of 3 still fits; a 4th
identical resend is a runaway loop). The counter is a `Map<parentSessionID, Map<hash, count>>`
at module scope beside the gate Maps — same fail-closed restart/module-re-import
semantics by construction (config-only option changes keep the Maps; see §6.1). Continuations are fully exempt (they are governed by the ext-6.3
depth cap, below). The check runs LAST on the fresh path, after the structure and memory-mandate
checks: compliance-teaching denies keep precedence, so a loop of malformed briefs keeps
receiving the structure deny — the correct lesson. Deltas vs the analyst sketch, deliberate
(owner decision): the deny message carries **no COMPLIANCE WARNING trailer and no "re-run
this exact call" instruction** — re-running is exactly what is being denied, and the
trailer's "must be re-dispatched" wording contradicts the guard. The deny is final for
identical resends: differentiate the briefs (per-perspective prompts) or escalate to the
owner.

**Continuation-chain cap (6.3, wave 3 — Variant A, owner approved 2026-10-25).** A
continuation (`sessionID` present) of a child session is counted per (parent session, child
session) pair — `Map<parentSessionID, Map<childSessionID, count>>` at module scope beside
the other Maps, same fail-closed restart/module-re-import semantics (config-only
option changes keep the Maps; see §6.1). Increment-then-check on every
continuation that reaches the check: 6 continuations of one child pass, the 7th is denied
with the live count. **Variant A escape:** the denial is lifted for that one dispatch iff
the prompt carries `[chain-cap-override]` followed by a non-empty reason — regex
`/\[chain-cap-override\]\s*\S/i`; a bare marker does not unlock. The marker is a deliberate,
visible, per-dispatch escape with no config involvement (owner requirement: adjustable
without config edits and without performance overhead — the env-knob and adaptive-cap
candidates from the analyst sketch are superseded). The counter keeps counting under
overrides — denied calls and overrides both increment (the counter tracks reality), so an
override neither resets nor lifts the cap. Fresh dispatches never touch this counter (they
have the 6.4 breaker). The check sits after the fresh-dispatch inner block, behind the
skill/memory gate: compliance-teaching denies keep precedence and a gate deny never consumes
the cap. The deny carries the live count, the fresh-agent recovery (start a FRESH agent and
hand off state via a git branch + a structured brief — the persistent-worker anti-pattern,
owner bans 2026-09-20 / PR97 / PR111), the marker instruction, and the shared trailer — here
the re-run advice IS valid: re-run with the marker added.

## 3. Deny messages

Deny messages list **exactly what is missing** (dynamic), then the comply-then-rerun
instruction, then the shared **COMPLIANCE WARNING** trailer (below). The ban messages
(rows 3 and 7 above) are checked **before** the skill gate — an absolute ban wins over
the procedural one.

| :-- | Trigger | Deny message (verbatim) |
| :-- | :-- | :-- |
| 1 | `agent: "general"` | `DENIED by dispatch-policy plugin: agent type "general" is FORBIDDEN by owner mandate. Re-dispatch with a specialized agent type — e.g. code-reviewer, backend-architect, frontend-developer, trend-researcher (full list: opencode debug agents).` + trailer |
| 2 | Gated call, missing items | `Owner mandate: this action requires, in this session first: <missing items joined by "; ">. Load skills via the `skill` tool (one call per skill); read memory files with the `read` tool. Then re-run this exact call.` + trailer |
| 3 | Structure check failed (§2 ext 5) | `DENIED by dispatch-policy plugin: prompt-structure check (per the prompt-engineering-patterns skill) on the <target> prompt failed. Missing required block(s): <names joined by "; ">. Structure the prompt with explicit blocks: <profile blocks joined by " / ">. Then re-run this exact call. Required headers are exact, English, at column 1, each on its own line, ending with a colon: Role: / Task: / Context: / Constraints: / Output format:. Then re-run this exact call.` + trailer. `<target>` is `subagent dispatch` or `MCP tool "<name>"`; an absent/empty dispatch prompt prepends `The dispatch prompt is missing or empty. ` The canonical `messages.structureFail` in `tests/fixtures/mandator-setup.json` carries the appended sentence verbatim; `<profile blocks>` (`{blocks}`) still names only the profile that failed (for a Stitch deny: the four Stitch blocks, not the five canonical headers). |
| 4 | Fresh brief without a memory mandate (§2 row 5) | `DENIED by dispatch-policy plugin: the dispatch brief does not mandate reading global memory (owner hard dispatch protocol: every subagent brief must instruct the subagent to read ~/.config/opencode/MEMORY.md + memory/topics/* + memory/projects/* and list what it read in its report). Add the memory mandate to the brief, then re-run this exact call.` + trailer |
| 5 | `write` over an existing global memory file (§2 row 6) | `DENIED by dispatch-policy plugin: whole-file write over an EXISTING global memory file is forbidden — whole-file rewrites of memory race concurrent agents (2026-10-09/10 incidents). Append or supersede the entry via the `edit` tool instead (append-only by anchors; supersede-in-place, never full-file write). Creating a NEW memory file is allowed.` + trailer |
| 6 | `agent` missing/empty (§2 row 7) | `DENIED by dispatch-policy plugin: the dispatch is missing a specialized agent type (agent missing or empty). Pick a specialized agent type — e.g. backend-architect, code-reviewer, frontend-developer, trend-researcher (full list: opencode debug agents) — then re-run this exact call.` + trailer |
| 7 | Identical fresh dispatch, count reaching 4 in one session (§2 row 8) | `DENIED by dispatch-policy plugin: identical dispatch sent <N> times in this session — runaway-loop guard on identical (agent, prompt) pairs. This deny is final for identical resends: differentiate the briefs (per-perspective prompts) or escalate to the owner.` — **no trailer, the deliberate exception to the "+ trailer" convention**: the trailer's "must be re-dispatched" wording contradicts the guard, and the message intentionally carries no "re-run this exact call" instruction (re-running is exactly what is denied). `<N>` is the live per-session count; the first deny fires at N = 4 |
| 8 | Continuation chain of one child passing 6 in one session, no valid override marker (§2 row 9) | `DENIED by dispatch-policy plugin: this child-session continuation chain reached <N> continuations in one session (cap 6) — persistent-worker pumping of one child session is the anti-pattern the owner bans (2026-09-20; PR97/PR111). Start a FRESH agent instead and hand off state via a git branch + a structured brief. To continue once beyond the cap deliberately, add [chain-cap-override] <reason> to the continuation prompt, then re-run this exact call.` + trailer — here the re-run advice IS valid: the re-run carries the added marker, and this one dispatch then passes (the counter still increments). `<N>` is the live per-(parent, child) count; the first deny fires at N = 7 |
| 9 | Gated MCP tool matching a skill-requirement prefix with the mapped skill not loaded, at a base-complete session (§2 row 10) | `DENIED by dispatch-policy plugin: MCP tool "<tool>" requires its skill first. Invoke `skill` with id "<skill>" — it defines the correct usage of this server's tools (<hint>) — then re-run this exact call.` + trailer — `<hint>` is per skill: context7-mcp → `for context7: resolve-library-id before query-docs`; adb-mcp → `for adb-mcp: read the accessibility tree before tapping`; unknown skill → `load it before driving this server`. At zero state this message never fires: the row-2 base deny keeps precedence (it already lists `skill "context7-mcp"`) |
| 10 | Argument-locked tool call whose named field does not strictly equal the configured value (§2 row 11) | `DENIED by dispatch-policy plugin: tool "<tool>" requires <field>=<expected> (owner mandate). Set the argument and re-run this exact call.` + trailer — `<expected>` is `String(equals)`; the received value is deliberately never echoed. The canonical lock: `cloakbrowser_cloak_launch` requires `humanize=true` and `human_preset=careful` |
| 11 | `subagent` call from an identified leaf session (§2 row 12) | `DENIED by dispatch-policy plugin: a leaf must not dispatch; return NEEDS_CONTEXT to the controller.` + trailer — composed in code; there is no `messages.*` option for it |
| 12 | `Memory` block path outside/traversal (§6.5) | `DENIED by dispatch-policy plugin: Memory path <p> is outside the configured memory tree.` + trailer — `<p>` is the supplied entry verbatim; inline-excerpt entries are never path-checked | |

Shared trailer (verbatim, appended to every deny message **except row 7** — the
identical-dispatch breaker deny is final for identical resends and deliberately omits both
the trailer and any re-run instruction, owner decision 2026-10-25):

```
 COMPLIANCE WARNING: all output is audited against the requirements of the skills applied in this session — work that violates them is REJECTED and must be redone. This explicitly covers dispatches: a subagent sent with a poorly written brief (violating prompt-engineering requirements — vague task, missing context/constraints, no report contract) will be REJECTED and must be re-dispatched.
```

The trailer is a **declarative deterrent**: no hook in the plugin audits model output
against skill requirements — nothing tracks compliance beyond skill-load/read recording
above. It exists by owner decision to bias models toward actually following the loaded
skills' requirements; the plugin's deterministic checks are exactly the ones in this spec.

Missing-item format: `skill "<id>"` and `read of <path>` — e.g. at zero state a
`shell` call lists the 4 skills + the MEMORY.md read and **not** the orchestrator
items; at base-complete a `subagent` call lists only the 3 orchestrator skills + 2
workflow reads.

Wording configurability (Flexibility Phase 3, as amended by the opt-in flip): every deny
template above is the value of a `messages.*` option (§6.2; the canonical setup carries
today's texts verbatim) and can be reworded via config with `{var}` substitution
(`{agent}`, `{missing}`, `{target}`, `{blocks}`, `{n}`, `{cap}`, `{tool}`, `{skill}`,
`{hint}`, `{field}`, `{expected}` — exactly the dynamic values in this table). An EMPTY template is valid: a
firing guard without a template still DENIES, and the deny text falls back to the
hardcoded generic line `DENIED by dispatch-policy plugin: this action violates the
configured dispatch policy; the deny template for this guard is not configured. Fix the
plugin options in opencode.json, run \`opencode service restart\`, then re-run this
exact call.` (CONFIG-ERROR-style, never configurable). What is NOT configurable: the
trailer's **presence** on every deny except row 7 (a code rule — a configured row-7
template stays trailer-less whatever it says), the `DENIED by dispatch-policy plugin:` /
`Owner mandate:` prefixes (they live inside the default templates, so an override
carries its own attribution), and the row-3 empty-prompt prefix. An unknown `{var}` in
a configured template falls back to the empty default (generic line) + a recorded
problem (§6.3).

## 4. Passive layers

| :-- | Layer | Behavior |
| :-- | :-- | :-- |
| 1 | Primer injection | `session.context` hook pushes the configured PRIMER as a system text part before **every** model request; survives compaction (system parts reassembled per request). NOTHING is injected when the resolved primer text is empty (the no-options default). The text is `primer.mode`/`primer.text`-configurable (§6.2): `default` → the configured `primer.text` when present, else nothing; `replace` → configured text verbatim; `append` → built-in default + `"\n\n"` + configured text. The canonical setup carries the 13-bullet PRIMER v2 (cloakbrowser owner-lock: humanize=True + human_preset=careful, enforced mechanically by `gates.argumentRules` — exact `cloakbrowser_cloak_launch` match; strict five-header dispatch-brief rules — exact English line-start headers — normative spec: docs/BRIEFS.md). |
| 2 | Tool description hint | One policy line appended to the first dispatch tool's description at selection time — only when both the dispatch surface is configured and the hint template is non-empty (missing tool IDs are ignored by the editor — a rename degrades to the interception layers only). |

## 5. Safety valves and failure modes

- **Kill switch**: `OPENCODE_ENFORCE_OFF=1` disables all behavior — but it is read
  from the **server process env at hook-call time**, so setting it only affects
  future server starts. The immediate off-switch is removing the plugins ENTRY
  (package mode — the plugin unloads live; v2.3.2 probe, §6.1). In file mode,
  deleting the live FILE unloads it live on copy installs (observed); the
  file-symlink reload was not re-probed on v2.3.2 and is treated as case 4 — in
  symlink mode run `./install.sh uninstall` and `opencode service restart`.
- **Fail-closed**: a broken hook build denies every gated call (observed live;
  in-session recovery is impossible — all writers are gated). Recovery:
  `rm ~/.config/opencode/plugin/dispatch-policy.ts`, then reinstall from the repo
  (file mode), or remove the plugins entry and run `opencode service restart`
  (package mode).
- **Atomic install only (file mode)**: never multi-edit the live file (interim states
  get hot-reloaded). `install.sh` enforces single `mv` installs by construction.
- **State lifetime — what survives what** (v2.3.2 reload probe, PR #21; normative
  matrix in §6.1): a config-only option change is picked up live and the per-session
  compliance Maps **survive**; a module edit re-imports the module live and the Maps
  are **cleared** (all sessions re-gate); a package-entry remove/re-add re-registers
  from the **cached module** (Maps survive; a new module version still requires a
  restart); a server restart yields a **fresh module + empty Maps** (the baseline).

## 6. Configuration (opt-in enforcement — Flexibility Phases 1-3 + the flip)

The plugin reads `options` from the **object form** of the `plugins` array entry in
`opencode.json` (string entries and file-discovered plugins carry no options).
`ctx.options` is an untyped flat JSON record — this plugin owns 100% of validation,
defaults, and error handling (`src/config.ts` → `resolveOptions`).

**Empty-by-default semantics (owner decision "Empty defaults, setup in JSON",
2026-11-07 — supersedes the Phase 0-3 zero-change premise):** empty/absent options are
VALID and make the plugin completely INERT — no gates, no denies, no primer injection,
no description hint, no config problems. Enforcement exists ONLY via explicit
configuration. The canonical owner setup (the pre-flip defaults plus the post-flip
deltas — currently `patch` added to the gated tool set and the dead background option
retired: all 51 option values including the message templates, the COMPLIANCE_WARNING
trailer, the PRIMER text, and the A0 monolith defaults) lives in
[`tests/fixtures/mandator-setup.json`](../tests/fixtures/mandator-setup.json)
— the controller lands it into the global `opencode.json` after merge.

### 6.0 When each guard is on (guard gating on configured presence)

Every guard runs ONLY when its configuration makes it meaningful:

| :-- | Guard | On condition (off otherwise) |
| :-- | :-- | :-- |
| 1 | `general` agent ban | `dispatch.forbiddenAgents` non-empty (deny when `agent` matches any entry) |
| 2 | Agent-missing deny | `dispatch.requireAgent: true` |
| 3 | Base skill/memory gate | the gated set is non-empty: `gates.tools` + `gates.exaSubstring` (non-empty string) + `gates.mcpRequirements` prefixes |
| 4 | Orchestrator preflight | `skills.orchestrator` non-empty (+ the non-memory read targets demanded on the dispatch path) |
| 5 | Fresh-dispatch structure check | `structure.subagentProfile` non-empty (blocks cross-validated) |
| 6 | Memory-mandate keyword check | `gates.memoryMandatePattern` non-empty (compilable) |
| 7 | Identical-dispatch breaker | `caps.identicalMax` non-null |
| 8 | Continuation-chain cap | `caps.chainMax` non-null (an empty `caps.chainOverrideMarker` accepts NO escape marker) |
| 9 | Memory-overwrite guard | `paths.memoryIndex` AND `paths.memoryTree` both non-empty |
| 10 | Stitch structure check | `structure.stitchPromptTools` non-empty AND `structure.stitchMinPrompt` non-null AND `structure.stitchProfile` non-empty |
| 11 | MCP→skill gate | per `gates.mcpRequirements` entries |
| 12 | Primer injection | resolved `primer.text` non-empty |
| 13 | Description hint | `dispatch.tools` non-empty AND `messages.descriptionHint` non-empty |
| 14 | Argument-equality locks | `gates.argumentRules` non-empty; invalid entries fail closed (recoverable targets CONFIG-ERROR, non-array denies every call) |
| 15 | Leaf-dispatch deny | `gates.leafDispatch: true` AND the calling session is positively identified as a leaf (parent metadata primary, recorded child ids fallback); unidentified sessions are never denied |
| 16 | Deny audit | `audit.path` non-empty (warn-class observability; off by default) |

CONFIG-ERROR denies remain hardcoded (they report the config itself — never
configurable). A firing guard whose deny template is `""` still DENIES: the text falls
back to the hardcoded generic line (§3).

### 6.1 Loading modes, precedence, reload/restart matrix

| :-- | Mode | Options | Notes |
| :-- | :-- | :-- | :-- |
| File-discovery (default install) | `~/.config/opencode/plugin/dispatch-policy.ts` symlink → repo file (`install.sh` default) | never (`ctx.options` absent ⇒ the all-off defaults) | **inert** — enforcement requires the package mode below |
| Package mode (the configurable path) | object form: `{ "package": "<repo>/plugin-package", "options": { … } }` | yes | `plugin-package/` is a directory with `package.json` (`name: "dispatch-policy"`) re-exporting the plugin; configured local package paths must be directories — a single file path is skipped by the loader |

- **One mode at a time**: the symlink file AND a `plugins`-array entry for the same
  plugin are BOTH loaded when they coexist (observed live 2026-11-07: two
  `opencode plugin list` registration rows AND the PRIMER injected twice — the
  behavioral double-injection is the activation evidence, the list rows only the
  registration corroboration) — hooks duplicated. Switching = remove one AND add
  the other in the same step, then restart and verify primer-once.
- **Precedence (v1)**: configure the plugin exactly once, in the **global**
  `~/.config/opencode/opencode.json(c)`. Per-project options are out of scope for v1
  (undocumented global/project merge semantics; owner ruling 6).
- **Reload/restart matrix (v2.3.2 live probe, PR #21 — `scripts/probe-reload.sh`)**:

  | Case | What changed | Effect on a RUNNING server (no restart) | Per-session Maps |
  | :-- | :-- | :-- | :-- |
  | 1 | config-only option change | picked up live (new value in subsequent request system messages; fresh sessions still gated) | survive |
  | 2 | watched source (module edit) | live module re-import | cleared — all sessions re-gate (fail-closed) |
  | 3 | package entry remove → window → re-add | fully unloaded during the window; re-add re-registers from the cached module (options live) | survive (a new module version needs a restart) |
  | 4 | unwatched dependency | not picked up live | restart required = fresh module + empty Maps (baseline) |

  Official docs (v2.3.x): "Changes under watched config directories reload
  automatically. … Changes to unwatched local dependencies may still require
  restarting OpenCode." `opencode service restart` is the deterministic catch-all
  (fresh module, empty Maps, all sessions re-gate). Operator rule: edit config →
  live for option changes; restart when the module must be replaced or the apply
  must be deterministic.
- **Recovery ladder (fail-closed, kept)**: bad config ⇒ fix `opencode.json` (case 1
  — picked up live; restart to make the apply deterministic); hard brick ⇒
  `OPENCODE_ENFORCE_OFF=1` + restart; last resort ⇒ remove the plugin entry/file +
  restart.
- `install.sh --package` verifies the package entry imports (bun; the check imports
  `plugin-package/index.ts` and asserts it re-exports `default` + `setup` —
  import/registration-class evidence, NOT activation proof), prints the
  ready-to-paste global-config snippet with the double-load warning, and points at
  `scripts/probe-options.sh` for the end-to-end options probe (activation-class
  evidence). Live install untouched.

### 6.2 Option table (51 options; "Canonical value" = the owner setup in `tests/fixtures/mandator-setup.json`)

The **built-in default is empty/off for every option** (§6.0). The "Canonical value"
column shows the owner setup carried by the fixture — the values this documentation's
behavior tables describe. Any of them can be overridden per install.

Count truth: the CURRENT authoritative count is **51 options in 12 groups** — owned by
the fixture and asserted by `tests/setup-parity.test.ts` (12 groups / 51 option values,
counting the six `profiles.*` leaves through their two sections and the five
`cache.auto.*` leaves through the `cache` section). P1-1 (PR-7) added the
eight `profiles` / `monolith` / `cache` options in this table; P1-2 (PR-8) added
`gates.leafDispatch` (row 11c); PR-10 added `audit.path` (row 45); P1-7 (PR-11) added
the five `cache.auto.*` leaves (rows 44a–44e). The table's ordinals run 1–45 with the
historical holes (rows 3 and 24) plus the `11b` / `11c` / `32b` / `44a`–`44e` rows added
with their options; count the rows, not the ordinals. Plan **targets** (explicitly not
current state): P2 **51 in 12**. The historical 36-options-in-7-groups and
36-options-in-8-groups figures are superseded.

| :-- | Option | Type | Canonical value (fixture) | Effect when overridden |
| :-- | :-- | :-- | :-- | :-- |
| 1 | `dispatch.tools` | `string[]` | `["subagent"]` | Which tool names are dispatch-shaped (bans, structure gate, breakers, tool-description hint targets the first entry); `[]` = dispatch guards inert |
| 2 | `dispatch.forbiddenAgents` | `string[]` | `["general"]` | The agent ban list — a dispatch is denied when `agent` matches ANY entry; `[]` = no agent ban |
| 4 | `dispatch.requireAgent` | `boolean` | `true` | `false` disables the agent-missing deny (the general ban is independent) |
| 5 | `skills.mandatory` | `string[]` | 4 skills (brainstorming, grilling, build-with-exa, context7-mcp) | The base gate's required skill list; `[]` = valid, base gate inert **for skills** (the read prerequisite is a `readTargets` concern, row 12) |
| 6 | `skills.orchestrator` | `string[]` | 3 skills (subagent-driven-development, dispatching-parallel-agents, prompt-engineering-patterns) | Extra skills required on the dispatch path only; `[]` = valid, orchestrator skills waived (the non-memory reads stay — same row-12 note) |
| 7 | `gates.tools` | `string[]` | 10 names (edit, write, patch, shell, bash, apply_patch, subagent, webfetch, websearch, execute) | The exact-match gated set (authoritative); `[]` removes exact-match entries — the exa substring rule and MCP skill-requirement prefixes still gate (rows 8, 9) |
| 8 | `gates.exaSubstring` | `string \| null` | `"exa"` | Generalizes `tool.includes(<value>)`; `""` (the built-in default) or `null` removes the substring rule (explicit MCP prefixes only) |
| 9 | `gates.mcpRequirements` | `Array<{prefix, skill}>` | 2 entries (`context7`→context7-mcp, `adb_mcp`→adb-mcp) | The ext-7.1 MCP→skill prefix table; every prefix also extends the gated set; `[]` = valid, the MCP→skill gate is inert. Per-skill usage hints stay keyed by skillId (`messages.mcpSkillHints`) — an unknown skill gets the generic hint |
| 10 | `gates.readTargets` | `Array<{key, suffix}>` | 3 entries (memory → `.config/opencode/MEMORY.md`; workflow → `…/topics/workflow.md`; workflow-git-pr → `…/topics/workflow-git-pr.md`) | Which `read` calls count as compliance (suffix match after `~`-expansion, absolute and `~/` forms both kept) and what the gates demand: the **`memory` key** is the base-gate read, every **other key** is demanded on the dispatch path; `[]` = valid, the read prerequisite is inert |
| 11 | `gates.memoryMandatePattern` | `string` (regex source, flags `iu`) | `"(MEMORY\\.md\|memory/(topics\|projects)\|global memory)"` | The ext-6.1 fresh-brief keyword check (compiled at setup, never per call); `""` (the built-in default) = the check is off. The canonical pattern is English-only; the `u` flag keeps custom Unicode sources possible (`\p{L}` for Cyrillic). An invalid/uncompilable source fails **only the memory-mandate check** closed (its own CONFIG-ERROR) |
| 11b | `gates.argumentRules` | `Array<{tool, field, equals}>` | 2 entries (`cloakbrowser_cloak_launch`: `humanize=true`, `human_preset="careful"`) | Deterministic argument-equality locks: exact tool match + strict (non-coerced) equality on the named input field; a mismatch denies BEFORE bans/gates with `messages.argumentRuleFail`. `[]` = guard off. Non-empty string `tool`/`field` + a string/number/boolean `equals` required; duplicate `(tool, field)` pairs are invalid. An invalid list fails closed: recoverable targets get a CONFIG-ERROR, a non-array value denies every call; the deny never names the received value |
| 11c | `gates.leafDispatch` | `boolean` | `true` | P1-2: deny a `subagent` call from a positively identified leaf session (parent metadata, fallback recorded child session ids); unidentified sessions are never denied. Invalid ⇒ effective `true` + problem (fail-closed) |
| 12 | `structure.blocks` | `Record<key, {name, pattern}>` | Nine entries: five strict canonical keys (`role`/`task`/`context`/`constraints`/`output`, names `Role`…`Output format`, patterns anchored `(?:^\|\n)Header:`) + four tolerant Stitch keys (`stitch_task`/`stitch_context`/`stitch_constraints`/`stitch_output`) | The block vocabulary + matchers (pattern = regex source, compiled with flag `i`; strict patterns rely on `(?:\^\|\n)` because there is no `m` flag); the record is **replaced wholesale**, not merged. An invalid regex source or entry shape fails the structure guard closed with a CONFIG-ERROR naming `structure.blocks.<key>[.pattern]` |
| 13 | `structure.subagentProfile` | `key[]` (order = deny-message order) | `["role","task","context","constraints","output"]` | The fresh-dispatch block profile; `[]` = valid, fresh dispatches un-checked. **Cross-validated**: a key not present in `structure.blocks` ⇒ structure guard fails closed, CONFIG-ERROR naming `structure.subagentProfile` |
| 14 | `structure.stitchProfile` | `key[]` | `["stitch_task","stitch_context","stitch_constraints","stitch_output"]` | The MCP (Stitch) profile — no Role; it references the tolerant `stitch_*` keys so the Stitch floor stays 4-key. Same cross-validation rule against `structure.blocks` (names `structure.stitchProfile`) |
| 15 | `structure.stitchPromptTools` | `string[]` | 3 Stitch free-text prompt tools | Which MCP tools get the profile check; `[]` = valid, the surface is disabled |
| 16 | `structure.stitchMinPrompt` | `number ≥ 1 \| null` | `120` | Below this length the stitch check never fires (tactical follow-ups flow); a huge value ⇒ surface off; `null` (the built-in default) = floor off. Invalid ⇒ only the Stitch surface fails closed |
| 17 | `caps.identicalMax` | `number ≥ 1 \| null` | `4` | Identical-dispatch breaker threshold (increment-then-check, per-session, fresh-only); `null` = breaker off |
| 18 | `caps.chainMax` | `number ≥ 1 \| null` | `6` | Continuation-chain cap per (parent, child); counter semantics unchanged; `null` = cap off |
| 19 | `caps.chainOverrideMarker` | `string` | `"[chain-cap-override]"` | The Variant-A escape token (marker + non-empty reason); compiled to `escape(marker) + \s*\S/i` per setup; `""` (the built-in default) = NO escape marker accepted — over-cap continuations cannot unlock |
| 20 | `paths.memoryIndex` | `string` (path, `~` ok) | `"~/.config/opencode/MEMORY.md"` | The root index file protected by the ext-6.6 overwrite guard (resolve + exact-match rule preserved); `""` (the built-in default) = guard off |
| 21 | `paths.memoryTree` | `string` (dir, `~` ok) | `"~/.config/opencode/memory"` | The protected tree (home-anchored containment; dot-segment bypass still impossible — resolution before classification); `""` (the built-in default) = guard off |
| 22 | `messages.complianceWarning` | `string` (template, no `{var}`) | the shared trailer verbatim | Wording of the deny trailer — **presence is fixed in code** (§6.3, §3): appended to every deny except row 7, whatever this option says |
| 23 | `messages.generalBan` | `string` (template, `{agent}`) | §3 row 1 minus trailer | The agent-ban deny; `{agent}` = the banned value |
| 25 | `messages.agentMissing` | `string` (template, no `{var}`) | §3 row 6 minus trailer | The ext-6.7 agent-missing deny |
| 26 | `messages.gateMissing` | `string` (template, `{missing}`) | §3 row 2 minus trailer | The base-gate deny; `{missing}` = the "; "-joined missing list |
| 27 | `messages.structureFail` | `string` (template, `{target}` `{missing}` `{blocks}`) | §3 row 3 minus trailer; the canonical text carries the appended exact-form sentence verbatim (`Required headers are exact, English, at column 1, each on its own line, ending with a colon: Role: / Task: / Context: / Constraints: / Output format:. Then re-run this exact call.`) | The structure deny; `{target}` = `subagent dispatch` / `MCP tool "<name>"`, `{blocks}` = the " / "-joined profile guide. The empty-prompt prefix stays hardcoded (code rule) |
| 28 | `messages.memoryMandateFail` | `string` (template, no `{var}`) | §3 row 4 minus trailer | The ext-6.1 memory-mandate deny |
| 29 | `messages.memoryOverwriteFail` | `string` (template, no `{var}`) | §3 row 5 minus trailer | The ext-6.6 memory-overwrite deny |
| 30 | `messages.identicalLoopFail` | `string` (template, `{n}`) | §3 row 7 verbatim | The identical-loop deny — **composed WITHOUT the trailer in code regardless of this template's content** (owner ruling 4; a template embedding trailer text is a content bug, caught by e2e tests) |
| 31 | `messages.chainCapFail` | `string` (template, `{n}` `{cap}`) | §3 row 8 minus trailer | The continuation-chain deny, with the trailer as today |
| 32 | `messages.mcpSkillFail` | `string` (template, `{tool}` `{skill}` `{hint}`) | §3 row 9 minus trailer | The MCP→skill deny; `{hint}` comes from `messages.mcpSkillHints` |
| 32b | `messages.argumentRuleFail` | `string` (template, `{tool}` `{field}` `{expected}`) | §3 row 10 minus trailer | The argument-equality deny; `{expected}` renders the configured scalar (`String(equals)`), never the received value |
| 33 | `messages.mcpSkillHints` | `Record<skill, string>` | 2 entries (context7-mcp, adb-mcp) | Per-skill usage hints substituted into `{hint}`; ANY skill keys are valid (future skills); a missing key → the hardcoded generic `load it before driving this server` |
| 34 | `messages.descriptionHint` | `string` (template, no `{var}`) | the policy hint verbatim | The one-line hint appended to the first dispatch tool's description at selection time |
| 35 | `primer.mode` | `"default" \| "replace" \| "append"` | `"default"` | `default` → the configured `primer.text` when present, else nothing (the opt-in flip: there is no shipped primer to pin — a bare `primer.text` IS effective); `replace` → `primer.text` verbatim (explicit form, identical outcome); `append` → built-in default + `"\n\n"` + `primer.text` (the built-in default is `""`, so append resolves to just the text) |
| 36 | `primer.text` | `string` | the PRIMER v2 text (canonical setup) | The injected primer content; `""` (the built-in default) = nothing injected. Candidate vehicle for big text: OpenCode's native `{file:~/.config/opencode/primer.txt}` variable substitution — `[UNKNOWN]`: not probed on v2.3.2, no worked example claimed until it is |
| 37 | `profiles.orchestrator.card` | `boolean` | `false` | Adds the orchestrator profile block after the common card in `prepend` mode. A structural/type/value problem in `profiles.*` degrades the monolith to the common card only plus a trailing config problem (warn-class, never a deny); an unknown nested key only warns (ignored, known siblings stay effective) and never degrades |
| 38 | `profiles.orchestrator.skills` | `boolean` | `false` | Adds the bodies of `skills.mandatory` + `skills.orchestrator` from `~/.config/opencode/skills/<id>/SKILL.md`; a missing/unreadable body or unknown skill id ⇒ common card only + trailing problem |
| 39 | `profiles.orchestrator.memory` | `boolean` | `false` | Adds `paths.memoryIndex`, then `paths.memoryTree + "/topics/workflow.md"` and `workflow-git-pr.md`; an empty configured path or unreadable file ⇒ common card only + trailing problem |
| 40 | `profiles.subagent.card` | `boolean` | `false` | When true AND `gates.leafDispatch` is true, assembles the cached leaf monolith (common card + leaf profile + sorted skill catalog + `baseSkills` bodies, with every `skills.mandatory` / `skills.orchestrator` id filtered out); selected per session by the leaf identification helper. Unreadable input degrades to the common card + one trailing problem. A0 (`append`) reads no artifact |
| 41 | `profiles.subagent.baseSkills` | `string[]` | `[]` | Extra leaf skill bodies (after the mandatory/orchestrator filter); an unreadable/invalid id degrades the leaf profile to the common card + trailing problem |
| 42 | `profiles.subagent.memoryFromBrief` | `boolean` | `true` | Parses the brief's optional `Memory` block: `~/...` or memory-tree path lines are read and appended; inline excerpts pass through; traversal/outside-tree denies; `false` ignores the block entirely (no reads, no validation) |
| 43 | `monolith.position` | `"append" \| "prepend"` | `"append"` | `append` = legacy `primer.text` push only, no common card, no cache field (A0, byte-identical to pre-PR-7). `prepend` = exactly one assembled text part unshifted at `event.system[0]` (A1/A2), `primer.text` suppressed, `cache:{type:"ephemeral",ttl:CFG.cache.ttl}`. Invalid ⇒ `"append"` + problem |
| 44 | `cache.ttl` | `"5m" \| "1h" \| "auto"` | `"5m"` | The ephemeral cache TTL on the prepended monolith part only; config-problem parts never carry a cache field. `"auto"` selects the per-session controller (§6.5) and the wire hint stays exactly `"5m"`/`"1h"`; a pinned value bypasses the controller. Invalid ⇒ `"5m"` + problem |
| 44a | `cache.auto.minRequests` | `number` (integer ≥ 1) | `3` | P1-7 warm-up threshold: no decision before this many requests; also the minimum gap history for a reliable prediction. Values above 512 keep the prediction permanently unreliable: the retained gap history is capped at the latest 512 intervals, so the reliability threshold is never met. Read only when `cache.ttl:"auto"`; invalid ⇒ default + cache problem (warn-class) |
| 44b | `cache.auto.maxSwitches` | `number` (integer ≥ 0) | `2` | Cap on optimization switches per session; the `1h → 5m` long-gap fallback is always allowed, logged, and never increments it. Invalid ⇒ default + problem |
| 44c | `cache.auto.writePremium5m` | `number > 0` | `1.25` | Assumed cache-write price / base input price for a 5m entry (predictive + ski-rental cost model). Invalid ⇒ default + problem |
| 44d | `cache.auto.writePremium1h` | `number > 0` | `2.0` | Assumed cache-write price / base input price for a 1h entry. Invalid ⇒ default + problem |
| 44e | `cache.auto.readDiscount` | `number ≥ 0` | `0.1` | Assumed cache-read price / base input price. Invalid ⇒ default + problem |
| 45 | `audit.path` | `string` (path, `~` ok) | `""` | P1-4: non-empty appends ONE JSONL line per deny (schema/rule ids: §7); `""` (the built-in default AND the canonical value) = audit off — no logger, no write attempt. A leading `~` uses the same resolver as `paths.*`. Invalid type ⇒ problem + effective off (never fails enforcement). Rotation is external; the plugin ships none |

### 6.3 Validation and failure semantics (owner rulings 2026-11-07 — hybrid)

- **Enforcement groups fail closed per guard** (`dispatch`, `skills`, `gates`,
  `structure`, `caps`, `paths`): an invalid option in a group makes THAT guard deny
  affected calls with a `CONFIG-ERROR` deny naming the option path, e.g.
  `DENIED by dispatch-policy plugin: [config-error] caps.chainMax must be a positive integer or null (got "abc"); guard running with effective cap 1. Fix the plugin options in opencode.json, run \`opencode service restart\`, then re-run this exact call.` + the shared COMPLIANCE WARNING trailer. Other guards are unaffected.
- **Sub-guard granularity (Phase 2)**: `gates.memoryMandatePattern` errors live in
  their own pool — an invalid regex fails **only the ext-6.1 fresh-dispatch
  memory-mandate check** closed (CONFIG-ERROR at the check's own position, after the
  structure check); the base skill/memory gate stays healthy.
  `structure.stitchPromptTools` / `structure.stitchMinPrompt` errors fail **only the
  Stitch surface** closed; `structure.blocks` / profile errors fail the structure
  check on **both** surfaces (fresh dispatches + Stitch).
- **Argument locks fail closed (P0-8)**: an invalid `gates.argumentRules` entry is never
  silently dropped. The resolver records a `gates.argumentRules` problem and keeps the
  recoverable tool names; a call to a recoverable target gets the CONFIG-ERROR deny at
  the guard's position, and when no target is recoverable (e.g. the option is not an
  array) EVERY tool call is denied. Valid rules are enforced even when another gates
  option is broken.
- **Cross-validation**: `structure.subagentProfile` / `structure.stitchProfile` keys
  must exist in `structure.blocks` — a reference to an unknown block key is a
  validation failure (CONFIG-ERROR naming the profile path).
- **Invalid cap ⇒ effective cap 1 + CONFIG-ERROR deny** — never "guard off". An invalid
  `caps.chainOverrideMarker` fails the chain guard closed for over-cap continuations
  (the one-shot escape cannot be evaluated); under-cap continuations pass normally.
- **Broken-group scoping (post-flip)**: the fail-closed fallback SCOPE of a broken
  group derives from DEFAULTS — which are now EMPTY. A broken group whose shaping
  option is itself broken (`dispatch.tools`, `gates.tools`/`mcpRequirements`/
  `readTargets`, `structure` group shape, `structure.stitchPromptTools`, `paths`)
  therefore covers nothing: that guard is inert and the problem surfaces loudly via
  the config-problems part. Sub-option breakage inside a CONFIGURED group still
  produces the CONFIG-ERROR deny at the guard's own position (the group's configured
  scope defines where the deny fires).
- **Precedence preserved**: argument locks → bans → gate → MCP gate → structure →
  memory-mandate → counters, with the group's CONFIG-ERROR deny firing at that guard's own position
  (e.g. a zero-state fresh dispatch still receives the normal gate deny, not the
  structure CONFIG-ERROR; a malformed brief receives the structure deny before the
  memory-mandate CONFIG-ERROR).
- **Empty/absent = valid + INERT, no problems** (the opt-in flip — supersedes the
  pre-flip "empty = warned" rulings): every empty list, empty string, `null` cap/floor,
  `false` flag, empty blocks/hints record, and `primer.text: ""` is the intended
  all-off state and produces ZERO problems. Unknown keys anywhere = warn (problem
  recorded) + ignore.
- **A present-but-non-object `options` value** cannot name a group ⇒ every enforcement
  guard fails closed (one problem clause, effective caps 1).
- **Presentation groups fail SOFT** (`messages`, `primer` — Phase 3, owner hybrid §C(c)):
  an invalid entry (wrong type, empty string, unknown `{var}`, invalid `primer.mode`,
  missing/invalid `primer.text` in replace/append) falls back to the **built-in default**
  and records a problem naming the option path — wording problems must never brick
  enforcement. A non-object `messages`/`primer` group is warn + ignored **entirely**
  (all defaults). Unknown keys inside them are warn + ignore like everywhere else.
  Presentation problems surface only through the problems system part — they never
  produce CONFIG-ERROR denies and never mark a guard broken.
- **Monolith groups fail SOFT (P1-1)**: invalid `monolith.position` falls back to
  `"append"`, invalid `cache.ttl` to `"5m"`, each with a problem. Structural/type/value
  problems in a profile (a non-object section, wrong value type, invalid enum, non-string
  `baseSkills` entry, invalid `memoryFromBrief`) degrade the assembled monolith to the
  **common card only** and append one trailing config problem naming the profile option;
  they never deny. Unknown keys nested under `profiles.orchestrator.*` or
  `profiles.subagent.*` are the same class as top-level unknown keys: warn + ignore,
  known sibling keys stay effective, and the profile is NOT degraded. `append` mode reads
  no artifact at all, so a broken `gate-card/` cannot affect A0.
- **Cache.auto leaves fail SOFT (P1-7)**: a non-object `cache.auto` group uses all
  five defaults; each invalid leaf falls back to its default with a problem naming
  `cache.auto.<leaf>`; unknown `cache.auto.*` keys warn + ignore. These are
  presentation-class — never a deny, never a guard break. A pinned `cache.ttl` makes
  the leaves inert (they are read only for `"auto"`).
- **Audit logging fails open (P1-4)**: `audit.path` is warn-class. An invalid type
  records a problem and keeps the effective default `""` (off); a write failure is
  swallowed by the fire-and-forget append. The audit can never deny, never weakens a
  guard, and never changes a deny/allow outcome.
- **`{var}` substitution rule (Phase 3)**: each message template accepts exactly the
  placeholders its deny builder substitutes (row 22: none; 23: `{agent}`; 26:
  `{missing}`; 27: `{target}` `{missing}` `{blocks}`; 30: `{n}`; 31: `{n}` `{cap}`;
  32: `{tool}` `{skill}` `{hint}`; 32b: `{tool}` `{field}` `{expected}`; 25/28/29/33/34: none). A configured template
  referencing anything else is caught at resolve time: fallback to the default template
  + problem (the placeholder would otherwise leak into denies verbatim). Trailer
  presence and the identical-loop no-trailer exception are **code rules**, not template
  content (owner ruling 4).
- **Primer-mode rule (opt-in flip — supersedes the fix-round-1 PR #12 ruling)**: there
  is no shipped primer to pin anymore (the built-in default text is `""`), so the
  DEFAULT mode resolves to the CONFIGURED `primer.text` when present (zero problems),
  else to `""` — nothing injected. `replace` is the explicit form (identical outcome to
  default-with-text; kept for compatibility). `append` composes
  `DEFAULTS.primer.text + "\n\n" + text` — with the empty built-in default it resolves
  to just the text. An explicit `replace`/`append` without a usable text, or an invalid
  mode, falls back to `""` (nothing injected) + problem.
- **Problem surfacing**: every problem (error or warning, enforcement-group pools
  included) is pushed as an additional system text part
  `dispatch-policy config problems: <problems joined by "; ">` AFTER the monolith in
  `prepend` mode (or after the primer in `append` mode). The problems part never carries
  a `cache` field and is never merged into the cached monolith text. With zero problems
  (and a non-empty primer text in `append` mode) nothing extra is pushed; with no
  options NOTHING is pushed at all.

### 6.4 Minimal config example

```jsonc
// ~/.config/opencode/opencode.jsonc (global config; config-only changes are picked
// up live — opencode service restart is the deterministic apply)
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/home/alina/.local/share/opencode-mandator/plugin-package",
      "options": {
        "dispatch": {
          "tools": ["subagent"],
          "forbiddenAgents": ["general"], // universal hygiene — kept
          "requireAgent": true
        },
        "skills": {
          "mandatory": [], // no superpowers skills in this install → base gate inert for skills
          "orchestrator": []
        },
        "gates": {
          "tools": ["edit", "write", "shell", "subagent", "webfetch"],
          "exaSubstring": null // no exa MCP here
        },
        "caps": { "identicalMax": 8, "chainMax": 12, "chainOverrideMarker": "[override]" }
      }
    }
  ]
}
```

Omitting `options` entirely (or every option empty) leaves the plugin INERT —
enforcement exists only via explicit configuration. Complete worked examples — the
canonical mandator setup, a minimal-override setup, a primer-append setup, and the
A0/A1/A2 monolith positions — live in [`docs/CONFIG-EXAMPLES.md`](CONFIG-EXAMPLES.md).

### 6.5 Monolith v2 (P1-1): positions, profiles, cache hint

The **monolith** is the single frozen system-text block assembled from
`gate-card/*-v2.txt`. It is snapshotted **once at setup** (never read per request),
so two consecutive context requests receive byte-identical parts. The artifact
version and concatenation hash live in `src/version.ts`: `PLUGIN_VERSION` derives
from `package.json`, `MONOLITH_VERSION = "2"` names the artifact files, and
`MONOLITH_SHA256` pins the four-file concatenation (common → orchestrator → leaf →
template). The hash is a test/maintenance contract only — it is never injected into
the text and a runtime mismatch never rejects a request.

| Assembly | `monolith.position` | `event.system` parts (in order) | Cache field |
| :-- | :-- | :-- | :-- |
| **A0** | `"append"` (default) | `[primer.text]` then the config-problems part when any problem exists | none |
| **A1** | `"prepend"` with `profiles.orchestrator.*` all `false` | `[common card]` then config problems | `{type:"ephemeral", ttl:"5m"}` (or `"1h"`) on the card part only |
| **A2** | `"prepend"` with orchestrator toggles on | `[common card → orchestrator block → skill bodies → memory files → brief template]` then config problems | same |
| **A2-leaf** | `"prepend"` with `profiles.subagent.card:true` and `gates.leafDispatch:true` | `[common card → leaf profile → sorted available-skill catalog → base-skill bodies]` then config problems; selected only for an identified leaf session | same |

Assembly rules:

- `prepend` unshifts **exactly one** text part at index 0 and never injects
  `primer.text`; `append` never reads a `gate-card/` artifact and never adds a
  `cache` field, so it stays byte-identical to the pre-PR-7 path.
- Block order inside A2: common card → `profiles.orchestrator.card` → skill bodies
  (`skills.mandatory` + `skills.orchestrator`, each
  `~/.config/opencode/skills/<id>/SKILL.md`) → memory files (`paths.memoryIndex`,
  `…/topics/workflow.md`, `…/topics/workflow-git-pr.md`) → the dispatch-brief
  template. The template is included whenever **any** orchestrator toggle is on.
- Sections are normalized deterministically: trailing newlines stripped per part,
  parts joined with one blank line, exactly one trailing LF.
- A missing/unreadable skill body or memory file, an empty configured path, or any
  structural/type/value profile problem degrades the assembly to the **common card only**
  and appends one trailing config problem naming the profile; an unknown nested profile
  key only warns and does not degrade. Content is never invented and never silently
  skipped.
- The `cache` hint is the OpenCode system-part field
  `{type:"ephemeral", ttl}`; `cache.ttl` accepts `"5m"` (default), `"1h"`, or `"auto"`.
  Config-problem parts are unsynced (no `cache`) and always come after the monolith.
- **Adaptive TTL (P1-7, `cache.ttl:"auto"`, prepend only)**: the hint TTL is the
  controller's committed per-session value and is always exactly `"5m"` or `"1h"`. The
  request path records `now - lastTs`; the `session.usage.updated` path diffs the host's
  cumulative usage totals, then applies provider-managed → warm-up → long-gap fallback →
  predictive (EWMA/p50/p90, horizon 5, 10% hysteresis) → bounded ski-rental → cap. A
  committed `1h` is sticky while the prediction is unreliable; only a reliable prediction
  may downgrade it to `5m` (the long-gap fallback remains the non-predictive exit). Each
  reached decision point emits exactly one non-deny `ttl-decision` audit event (§7); the
  controller never mutates `event.system`, the monolith strings, or their order. A pinned
  `5m`/`1h` or `append` mode bypasses the controller entirely. `prefix_invalidation`
  stays `[UNKNOWN]` (zero cost) until a measured factor is injected.
- **Leaf monolith (P1-2)**: assembled once at setup only when
  `monolith.position:"prepend"`, `profiles.subagent.card` and `gates.leafDispatch` are
  all true; the context hook selects it per session via the same identification helper
  (parent metadata primary, recorded child ids fallback; an unidentified session gets
  the orchestrator monolith). The catalog is the deterministic sorted list of
  directories under `~/.config/opencode/skills`; `profiles.subagent.baseSkills` bodies
  are appended after filtering out every id in `skills.mandatory` /
  `skills.orchestrator` — process-skill bodies are never injected into a leaf. `Memory`
  block contents are appended to the dispatch prompt, never to the cached monolith.
- **Memory from the brief (P1-2)**: when `profiles.subagent.memoryFromBrief` is true and
  `paths.memoryTree` is non-empty, a subagent prompt may carry a `Memory (optional):` or
  `Memory:` block at column 0. The block ends at the next gated header (`Role:`,
  `Task:`, `Context:`, `Constraints:`, `Output format:`) or at EOF. Each non-empty
  non-`#` entry that starts with `~/` or with the configured tree is a path: it must
  resolve under the tree (no `..` segment; the tree root itself is not a file) or the
  dispatch is denied with the §3 row-12 wording; an unreadable in-tree file produces a
  text warning and is skipped. Every other entry is an inline excerpt, passed through
  untouched. An empty or absent block is a no-op; `false` ignores the block entirely.
- No dynamic token (date, session/parent id, model/provider id, cwd/project/git,
  request id, quota, task text, config problems) is ever placed inside the cached
  monolith text; the artifacts are a closed vocabulary verified by tests.

## 7. Optional audit log (P1-4): denies + TTL decisions

`audit.path` turns on a structured JSONL audit log. The default `""` = off: no logger is
created and no write is attempted. A non-empty value is a file path; a leading `~` is
expanded with the same resolver as `paths.*`. The plugin appends **one line per deny**
at the deny site — never a line for an allow, never a duplicate line for one deny. When
`cache.ttl:"auto"` is active (prepend mode), the controller also appends exactly **one
non-deny `ttl-decision` line per reached TTL decision point** (P1-7, schema in §7.2); a
pinned `5m`/`1h` or `append` mode emits none.
Rotation is an external operator concern: the file grows without bound by design and
the plugin ships no rotation, retry, batching, or timer.

Fields (exactly these, in this order, one JSON object per line, newline-terminated):

| :-- | Field | Type | Value |
| :-- | :-- | :-- | :-- |
| 1 | `ts` | string | ISO 8601 timestamp, e.g. `2026-12-10T14:00:00.000Z` |
| 2 | `sid` | string | Hook session id, or the stable placeholder `"unknown"` when absent |
| 3 | `tool` | string | Tool name as seen by the gate |
| 4 | `rule` | string | Stable rule id (table below) |
| 5 | `detail` | object | `{}` except structure denies (`{"missing": [<canonical labels>]}`) and `ttl-decision` (controller record in §7.2) |
| 6 | `pluginVersion` | string | `PLUGIN_VERSION` from `package.json` |
| 7 | `monolithVersion` | string | `MONOLITH_VERSION` from `src/version.ts` |

Privacy: prompt/brief text, tool arguments, file contents, env vars, secrets, and input
paths are never written. The structure `detail.missing` array carries block labels only.

Fail-open: `fs.promises.appendFile(...).catch(() => {})`, never awaited before the deny
returns. A write failure (missing directory, permission, or a path whose parent is a
regular file) cannot change the deny/allow outcome, throw, or create an unhandled
rejection; there is no retry loop. An invalid `audit.path` type is a config problem with
the effective default `""` (off) — the audit is warn-class and never fails enforcement
closed.

### 7.1 Rule ids

| :-- | Rule id | Deny class |
| :-- | :-- | :-- |
| 1 | `config-error` | Any CONFIG-ERROR deny (invalid options fail a guard closed) |
| 2 | `argument-rule` | `gates.argumentRules` equality lock |
| 3 | `dispatch-ban` | Forbidden agent |
| 4 | `agent-missing` | Missing/empty agent on a dispatch |
| 5 | `leaf-dispatch` | A positively identified leaf attempted to dispatch |
| 6 | `skill-gate` | Missing mandatory/orchestrator skill(s) |
| 7 | `read-gate` | Missing memory-read prerequisite(s) only |
| 8 | `mcp-requirement` | MCP tool driven without its required skill |
| 9 | `structure` | Prompt-structure check (dispatch + Stitch surfaces) |
| 10 | `memory-mandate` | Fresh brief does not mandate reading global memory |
| 11 | `identical-loop` | Identical-dispatch circuit breaker |
| 12 | `chain-cap` | Continuation-chain cap |
| 13 | `memory-outside` | Memory block path outside the configured tree |
| 14 | `memory-overwrite` | Whole-file write over an existing memory file |
| 15 | `ttl-decision` | Non-deny (cache): one event per reached TTL decision point (`warmup`, `provider-managed`, `stay`, `switch`, `cap`, `long-gap-fallback`); `tool` is `"cache"` |
| 16 | `push-main` | Fixed shell guard (P2-2/R5): a command would update a protected branch (`main`/`master`) on the remote; detail is `{category:"push-main", pattern}` |
| 17 | `secret-display` | Fixed shell guard (P2-2/R5): a command would print secret material (credential files, env dumps, secret-named variables, git credentials, keychain entries); detail is `{category:"secret-display", pattern}` |

Every deny return site emits exactly one rule id; a deny path with no event is a defect
(covered by `tests/audit-log.test.ts`). Example line:

```json
{"ts":"2026-12-10T14:00:00.000Z","sid":"ses_abc","tool":"shell","rule":"skill-gate","detail":{},"pluginVersion":"0.1.0","monolithVersion":"2"}
```

### 7.2 `ttl-decision` detail schema

`tool` is `"cache"`; `detail` carries exactly these fields (all scalars or bounded
records — no prompt, brief, monolith, file, or env text):

| Field | Type | Value |
| :-- | :-- | :-- |
| `kind` | string | `provider-managed`, `warmup`, `long-gap-fallback`, `cap`, `switch`, or `stay` |
| `ttlFrom` | string | Committed TTL before the decision (`"5m"` or `"1h"`) |
| `ttlTo` | string | Resulting TTL, except for `cap` (see below); `stay` repeats `ttlFrom` |
| `requests` | number | Requests observed for the session, including the request that opened the latest gap |
| `gaps` | object \| null | `{count, lastMs, ewma, p50, p90}` over the session's gap history, which retains only the latest 512 intervals (`ADAPTIVE_TTL_CONSTANTS.GAP_HISTORY_LIMIT`) so every figure describes that bounded window; `null` until at least one inter-request gap exists |
| `prediction` | object \| null | `{remaining, reliable}`; `null` for `provider-managed`, `warmup`, and `long-gap-fallback` |
| `costs` | object \| null | `{cost5m, cost1h, invalidation5m, invalidation1h}`; `null` for the same three non-predictive kinds |
| `prices` | object | `{source, writePremium5m, writePremium1h, readDiscount, calibration}` (see below) |
| `prefixInvalidation` | string \| number | `"UNKNOWN"` in production (zero invalidation cost); a number only when a measured factor is injected through the controller seam |

Decision-specific semantics:

- `cap`: the candidate TTL was refused because `maxSwitches` is exhausted. `ttlTo` is the
  **refused candidate**; the committed TTL is unchanged and equals `ttlFrom`. A `stay`
  event has `ttlTo === ttlFrom`.
- `switch`: the committed TTL changed from `ttlFrom` to `ttlTo` and consumed one switch.
- `long-gap-fallback`: a `1h` session whose latest gap reached 3600000 ms returns to `5m`
  without consuming a switch.
- `gaps:null` means no gap has been observed yet; `prediction:null` / `costs:null` mean the
  decision short-circuited before the predictive step.

`prices` describes the cost inputs, not a claim that billed ratios priced the decision:

- `source:"billed"` means the last cumulative usage snapshot carried any nonzero billed
  cost or token count; `source:"constants"` means no such observation was available.
- `writePremium5m`, `writePremium1h`, and `readDiscount` are always the configured
  `cache.auto.*` assumptions — even when `source:"billed"`.
- `calibration` is diagnostic only: when `source:"billed"` and tokens are nonzero it is the
  observed session-average cost per token (`cost / totalTokens`), otherwise `"UNKNOWN"`.
  No decision consumes it; the three ratios above remain assumptions until the billed
  cache-write/read ratios can be isolated.

### 7.3 Fixed shell guards (P2-2/R5)

Two guard classes are FIXED code constants (`src/defaults.ts`), not configuration: they
have no options, cannot be disabled from `opencode.json`, and are inert only in the
structural sense that `matchShellGuard(command, [])` returns nothing. They run at the very
top of `tool.execute.before` (after `OPENCODE_ENFORCE_OFF`), before every config-driven
gate, and they inspect only the command text of `shell`/`bash` calls.

| Guard | What it denies | Pattern ids |
| :-- | :-- | :-- |
| push-main | A push whose refspec destination is `main` or `master`, and `--mirror`/`--all`/`--branches` (every branch includes the protected one). `--dry-run`/`-n` pushes pass by design. | `push-main-ref`, `push-all-refs` |
| secret-display | Reads of credential-bearing files (`.env` and friends, `opencode.json`/`auth.json`, SSH private keys, cloud/registry credential files, the opencode config directory), `env`/`printenv` dumps, secret-named variable echoes, `git config --get` credential queries, and macOS keychain lookups. Names-only env pipelines (`env | cut -d= -f1`, `env | sed 's/=.*//'`) and inverted label filters (`env | grep -v KEY`) pass; committed `.env.example`/`.sample`/`.template` files pass. | `secret-file`, `env-dump`, `env-secret-var`, `secret-var-echo`, `git-credential`, `keychain` |

Privacy contract: the deny message and the audit `detail` name only the category (and, in
audit, the pattern id). Command text, paths, values, and output never appear in either.
Every deny emits exactly one event; an allow emits none.

**Override marker.** `[guard-override]` is the single escape hatch. Because the plugin
never rewrites the command it was given, the marker must be a shell comment appended to
the real command (`git push origin main # [guard-override]`); it is masked as a comment
before matching, so it is never part of a pattern and cannot hide a guarded command. One
marker is honored per session and only when it actually bypasses a matching guard; the
bypass is logged as an event with `override: true` and no command text. A second marked
command, or a marker on a harmless command, does not unlock anything.
