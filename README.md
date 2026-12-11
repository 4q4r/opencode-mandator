<div align="center">

<h1>🛡️ opencode-mandator</h1>

**Deterministic enforcement for OpenCode v2 — the owner's dispatch policy as a plugin, so the model cannot forget it.**

[![tests: bun test](https://img.shields.io/badge/tests-bun_test-black?style=for-the-badge&logo=bun)](https://bun.com/docs/cli/test)
[![OpenCode v2.3.0+](https://img.shields.io/badge/OpenCode-v2.3.0%2B-blue?style=for-the-badge)](https://opencode.ai/)
[![install: atomic → symlink first](https://img.shields.io/badge/install-atomic_%E2%86%92_symlink_first-green?style=for-the-badge)](#-quick-start)
[![kill switch: OPENCODE_ENFORCE_OFF=1](https://img.shields.io/badge/kill_switch-OPENCODE_ENFORCE_OFF%3D1-red?style=for-the-badge)](#-security-notes)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge)](LICENSE)

[Installation](#-quick-start) · [Configuration](#-configuration) · [Brief spec](docs/BRIEFS.md) · [Examples](docs/CONFIG-EXAMPLES.md)

</div>

---

## 📑 Table of Contents

- [What is enforced](#-what-is-enforced)
- [Architecture](#-architecture)
- [Project Structure](#-project-structure)
- [Configuration](#-configuration)
- [Quick Start](#-quick-start)
- [Security notes](#-security-notes)
- [Design rationale](#-design-rationale)
- [Testing](#-testing)
- [License](#-license)

---

## 📖 What is enforced

**Opt-in enforcement — an unconfigured plugin enforces nothing.** The built-in defaults
are empty: with no plugin options the plugin is completely INERT (no gates, no denies,
no primer injection, no description hint). Configure it via `opencode.json` plugin
options (see [`docs/CONFIG-EXAMPLES.md`](docs/CONFIG-EXAMPLES.md); canonical setup:
[`tests/fixtures/mandator-setup.json`](tests/fixtures/mandator-setup.json)). The table
below describes the configured (canonical) enforcement.

Eleven deterministic layers, enforced in-process by an OpenCode v2 plugin
(`@opencode/plugin` `Plugin.define`). Full normative spec: [`docs/RULES.md`](docs/RULES.md).

| # | Rule | Scope |
| :-- | :-- | :-- |
| 1 | `agent: "general"` dispatches are **FORBIDDEN** | `subagent`, any session state |
| 2 | **Skill gate**: calls denied until the session loaded `brainstorming` + `grilling` + `build-with-exa` + `context7-mcp` via `skill`… | `edit`, `write`, `patch`, `shell`, `bash`, `apply_patch`, `subagent`, `webfetch`, `websearch`, `execute`, any `*exa*` MCP tool, `context7*` / `adb_mcp*` MCP tools (ext 7.1) |
| 3 | **Memory gate**: …and read `~/.config/opencode/MEMORY.md`; dispatches additionally need `subagent-driven-development` + `dispatching-parallel-agents` + `prompt-engineering-patterns` + reads of `memory/topics/workflow.md` + `workflow-git-pr.md` | same gated set (+ orchestrator preflight on `subagent`) |
| 4 | **PRIMER** injected as a system text part before every model request + one-line policy hint on the `subagent` tool description; brief spec: docs/BRIEFS.md | every agent request / tool selection |
| 5 | **Prompt-structure gate**: a fresh dispatch brief must carry the five exact English line-start headers — `Role:` / `Task:` / `Context:` / `Constraints:` / `Output format:` at column 1, one per line, colon included; synonyms, translations, Markdown headings/bold, and mid-sentence labels deny (case folding only: `ROLE:`, `Output Format:` pass). The 3 Stitch free-text prompt tools keep a tolerant 4-key keyword profile on prompts ≥ 120 chars | `subagent` (fresh) + `stitch_generate_screen_from_text` / `stitch_edit_screens` / `stitch_generate_variants` |
| 6 | **Memory-mandate keyword** (ext 6.1): a fresh dispatch brief must mandate reading global memory (`MEMORY.md` / `memory/topics` / `memory/projects` / "global memory"; the canonical pattern is English-only) | `subagent` (fresh; continuations exempt) |
| 7 | **Memory whole-file overwrite guard** (ext 6.6): `write` over an EXISTING global memory file (memory tree incl. root `MEMORY.md`) is denied — append/supersede via `edit`; creating NEW memory files passes; stat failures allow (hygiene backstop) | `write` |
| 8 | **Agent-missing deny** (ext 6.7): dispatches with `agent` missing/empty get an actionable deny; the `general` ban still wins for `agent: "general"` | `subagent`, any session state |
| 9 | **Identical-dispatch circuit breaker** (ext 6.4): the same (agent, prompt) pair on fresh dispatches is denied when it reaches 4 per session — 3 identical executions pass; per-session djb2 counter; the deny carries **no** compliance trailer and **no** re-run instruction (deliberate — it is final for identical resends) | `subagent` (fresh; continuations exempt) |
| 10 | **Continuation-chain cap** (ext 6.3): the 7th continuation of the same child session within one parent session is denied (6 pass; increment-then-check — continuations denied by earlier gates never increment, cap-denied and override-carrying ones do); a prompt carrying `[chain-cap-override] <reason>` may deliberately pass beyond the cap (one-shot, no config); the deny teaches the recovery — fresh agent + git branch + structured brief | `subagent` (continuations only; fresh dispatches exempt) |
| 11 | **MCP→skill gate** (ext 7.1): an MCP tool whose server has a related skill is denied until that skill is loaded — prefix match on the flat `<server>_<tool>` name: `context7*` → `context7-mcp`, `adb_mcp*` → `adb-mcp`; the deny carries a per-skill usage hint (resolve-library-id before query-docs / read the accessibility tree before tapping). Honest note (v2.3.2 live probe, PR #21): BOTH prefixes are currently inert on live flat names — `context7` cannot fire while `context7-mcp` is mandatory (rule 2), and the canonical `adb_mcp` prefix does NOT match the `adb-mcp` server's real flat names (`adb-mcp_<tool>`, hyphen KEPT — flat names keep letters/numbers/`_`/`-`); adding the `adb-mcp` prefix alias is a deliberately deferred config-only follow-up (D-I6). No mappings for the 5 skill-less MCP servers (docs/BACKLOG.md) | MCP tools matching a prefix; check site: after the skill/memory gate, before the structure chain |

Deny semantics (normative spec: [`docs/RULES.md` §3](docs/RULES.md) — this summary
derives from it): every deny lists **exactly what is missing**, then the
comply-then-rerun instruction, then the declarative **COMPLIANCE WARNING** trailer
(a deterrent by owner decision — no hook mechanically audits output against skill
requirements). One deliberate exception: the ext-6.4 identical-dispatch deny carries
neither the trailer nor a re-run instruction, because re-dispatching the identical
call is exactly what that guard denies. The absolute ban (rule 1) is checked before
the skill gate.

### Runtime version evidence

| :-- | Runtime | Version | Evidence |
| :-- | :-- | :-- | :-- |
| Supported floor | `opencode` binary | **v2.3.0+** | the minimum version this plugin supports |
| Target evidence | PATH binary (probes) | **v2.3.2** | live probes 2026-12-09 — PR #21: `scripts/probe-tool-names.sh`, `scripts/probe-options.sh`, `scripts/probe-reload.sh` |
| Plugin package (dev baseline) | `@opencode/plugin` | **2.3.2** | lockfile-pinned in `bun.lock` (manifest spec `latest` kept); the whole `@opencode/*` family resolves to 2.3.2. PR-14 upgraded from 2.0.29 with six-seam capture parity and `bun test` 298/298. Registry `latest` 2.5.1 is deliberately outside this baseline. |
| Live service (reference machine) | managed service | **2.64.0** | recorded separately — NOT a plugin requirement |

Storage note for DB-reading scripts/docs: v2 sessions store tool parts in
`session_message` + `session_part` — join `session_part`; the legacy v1 `part` table is
dead for v2-native sessions, never read it.

## 🗺 Architecture

```mermaid
flowchart TD
    A[Tool call arrives] --> B{subagent dispatch?}
    B -- yes --> C{agent == general?}
    C -- yes --> D1[DENY: FORBIDDEN message]
    C -- no --> F
    B -- no --> F{gated tool?}
    F -- no --> S2{stitch prompt tool?}
    S2 -- no --> G[ALLOW]
    S2 -- yes --> S3{prompt ≥ 120 chars and structured?}
    S3 -- no --> D4[DENY: missing blocks]
    S3 -- yes --> G
    F -- yes --> H{session state complete?}
    H -- no --> D3[DENY: lists exactly what is missing]
    H -- yes --> S1{fresh dispatch, brief structured?}
    S1 -- no --> D4
    S1 -- yes --> G
    K[skill executed OK / read of tracked memory OK] -->|execute.after records| H
    P[PRIMER + description hint<br/>injected at selection/request time] -.-> A
```

Both flows describe a **configured** plugin — an unconfigured one gates nothing
(empty defaults; see [Configuration](#-configuration)).

**Request-flow 1 — compliance cycle (any gated call):**

1. Gated call arrives → plugin checks the calling session's recorded state.
2. **DENY** — the message lists exactly the missing skills/reads; nothing ran.
3. The agent invokes `skill` for each missing skill and `read`s the missing memory files.
4. The **same call is re-run unchanged** → state complete → **ALLOW**.

**Request-flow 2 — orchestrator preflight (a `subagent` dispatch):**

1. Ban checks first: `agent` missing/empty → deny (ext 6.7); `agent: "general"` → deny.
2. Base gate: the 4 mandatory skills (incl. `context7-mcp`, ext 7.1) + the `MEMORY.md`
   read must already be in session state.
3. Dispatch gate: + `subagent-driven-development`, `dispatching-parallel-agents`,
   `prompt-engineering-patterns`, `workflow.md`, `workflow-git-pr.md` reads.
4. Prompt-structure check on the brief: the five exact English line-start headers —
   `Role:` / `Task:` / `Context:` / `Constraints:` / `Output format:` — must be present
   at column 1, one per line, colon included (continuations with `sessionID` exempt).
5. Memory-mandate check on fresh briefs: the brief must mandate reading global memory
   (ext 6.1; continuations exempt).
6. Identical-dispatch breaker on fresh dispatches (ext 6.4): the 4th identical
   (agent, prompt) pair in the session is denied — 3 identical executions pass; the deny
   is final for identical resends (no trailer, no re-run instruction).
7. Continuation-chain cap on continuations only (ext 6.3): with the bans and gates passed,
   the 7th continuation of the same child session within one parent session is denied
   (6 pass); `[chain-cap-override] <reason>` in the prompt is a one-shot deliberate pass
   beyond the cap. Continuation-only: a dispatch runs this check OR the fresh-path breaker
   in step 6 — never both.
8. All present → dispatch proceeds; anything missing → one exact-missing deny.

## 📂 Project Structure

```text
opencode-mandator/
├── src/
│   ├── dispatch-policy.ts        # the plugin — enforcement hooks, PRIMER, deny messages (single source of truth)
│   ├── defaults.ts               # the EMPTY defaults — the all-off config; unconfigured = completely inert (opt-in)
│   ├── config.ts                 # options resolver — 51 options in 12 groups, hybrid failure semantics
│   ├── audit.ts                  # optional JSONL deny audit — stable rule ids, fail-open append (P1-4)
│   └── version.ts                # PLUGIN_VERSION (from package.json), MONOLITH_VERSION, MONOLITH_SHA256
├── gate-card/                    # frozen monolith v2 artifacts (LF, trailing LF) — common card, profile blocks, brief template
├── plugin-package/               # package-mode entry — the object-form plugins entry loads THIS directory (carries options)
│   ├── index.ts                  # re-exports the plugin + test seams from src/
│   └── package.json              # package manifest (exports "./index.ts")
├── scripts/
│   ├── probe-tool-names.sh        # live probe — the flat MCP tool-name spelling the hook sees (PR #21)
│   ├── probe-options.sh           # live options probe — proves options reach the plugin in a fresh process (not a unit test)
│   ├── probe-reload.sh            # live reload probe — the four-case restart matrix evidence (PR #21)
│   ├── probe-mcp-server.ts        # minimal fixture MCP stdio server for the tool-name probe
│   ├── probe-mock-server.ts       # local OpenAI-compatible mock provider for the probes (loopback only)
│   ├── probe-mock-comply.ts       # compliance-scripted mock provider for the reload probe
│   └── check-docs-truth.sh        # docs-truth gate — fails on reintroduced stale runtime claims
├── tests/
│   ├── dispatch-policy.test.ts   # probe suite port 1:1 — real Plugin.define wrapper + mock ctx
│   ├── config.test.ts            # resolveOptions + the wired knobs — hybrid failure semantics
│   ├── opt-in.test.ts            # the INERT suite — no options → no gates, no denies, no primer
│   ├── setup-parity.test.ts      # canonical setup fixture contract (supersedes defaults-parity)
│   ├── monolith.test.ts          # monolith v2: artifacts/hashes, A0/A1/A2 assembly, profiles, cache hint
│   ├── leaf-isolation.test.ts    # leaf identification/deny; gates.leafDispatch semantics
│   ├── audit-log.test.ts         # JSONL deny audit: one line per deny, redaction, fail-open, default off
│   ├── probe-original.ts         # the original /tmp probe script, kept as provenance (not run by bun test)
│   └── fixtures/
│       └── mandator-setup.json   # canonical owner setup — 12 option groups, the values RULES.md shows
├── docs/
│   ├── RULES.md                  # normative enforcement spec: gated set, prerequisites, deny messages
│   ├── BRIEFS.md                 # normative dispatch-brief specification (per-block content bar)
│   ├── BACKLOG.md                # enforcement deferrals (6.2, 6.5, ext-7 follow-ups) with owner-decided status
│   └── CONFIG-EXAMPLES.md        # worked opencode.json options examples
├── install.sh                    # atomic install (symlink-first, --copy, verify, uninstall)
├── package.json                  # private; scripts: test = bun test; devDep @opencode/plugin
├── LICENSE                       # MIT
├── README.md
├── bun.lock                      # lockfile (bun)
└── .gitignore                    # node_modules, *.log
```

## ⚙️ Configuration

**Empty defaults = inert.** Enforcement exists only via explicit configuration
(owner ruling "Empty defaults, setup in JSON"). The vehicle is the **object form**
of the `plugins` array entry in the global `~/.config/opencode/opencode.json` —
file-discovered plugins carry no options:

```jsonc
{
  "plugins": [
    { "package": "~/projects/opencode-mandator/plugin-package",
      "options": { /* 51 options in 12 groups — see below */ } }
  ]
}
```

- **Canonical setup** — [`tests/fixtures/mandator-setup.json`](tests/fixtures/mandator-setup.json):
  12 option groups (`audit`, `dispatch`, `skills`, `gates`, `structure`, `caps`, `paths`,
  `messages`, `primer`, `profiles`, `monolith`, `cache`) carrying the pre-flip defaults
  plus the post-flip deltas (`patch` added to the gated tool set, the dead background
  option retired); the owner setup RULES.md documents. The monolith keys stay at their
  A0 defaults (`append`, `5m`, profiles off), so the canonical setup's live behavior is
  unchanged until the monolith is enabled.
- **Monolith positions** — `append` (default) keeps the legacy `primer.text` path
  byte-identical; `prepend` injects one frozen monolith part at system index 0 with an
  ephemeral cache hint (common card → orchestrator profile → skill bodies → memory
  files → brief template). See [`docs/RULES.md` §6.5](docs/RULES.md) and the A0/A1/A2
  examples in [`docs/CONFIG-EXAMPLES.md`](docs/CONFIG-EXAMPLES.md). The leaf profile is
  assembled only when `profiles.subagent.card` and `gates.leafDispatch` are both on and
  is selected per session, so the canonical setup still runs the orchestrator path.
- **Worked examples** — [`docs/CONFIG-EXAMPLES.md`](docs/CONFIG-EXAMPLES.md):
  alternative setup, minimal override, primer append.
- **Normative spec** — [`docs/RULES.md` §6](docs/RULES.md): the full option table,
  guard on/off conditions, and failure semantics.
- **Failure semantics** — enforcement groups fail **closed per guard** with a
  CONFIG-ERROR deny naming the option path; an invalid cap means effective cap 1;
  presentation groups (`messages`, `primer`) fail **soft** (fallback + warn).
- **Option changes are picked up live; module changes depend on the case** — see the
  four-case restart matrix in [Quick Start → Restart](#3-restart); `opencode service
  restart` is the deterministic catch-all, not the only apply path for option edits.
- **Option counts** — current authoritative: **51 options in 12 groups**
  (`tests/fixtures/mandator-setup.json` + `tests/setup-parity.test.ts`, which asserts
  12 groups / 51 option values; P0-8 added `gates.argumentRules` +
  `messages.argumentRuleFail`, P1-1 added the eight `profiles` / `monolith` /
  `cache` options, P1-2 added `gates.leafDispatch`, PR-10 added `audit.path`, and
  P1-7/PR-11 added the five `cache.auto.*` leaves).
  Plan **target** (not current state): P2 **51 in 12**. The historical
  36-options-in-7-groups, 36-options-in-8-groups, and 46-option figures are
  superseded — do not reintroduce them.

## 🚀 Quick Start

### 1. Test & install

Run the suite first: `bun install && bun test` — all eight suites must be green.
Then install (atomic, symlink-first): `./install.sh` — or force a byte-copy with
`./install.sh --copy`.

| Command | Effect |
| :-- | :-- |
| `./install.sh` | Tries **symlink** (single source of truth: the repo file IS the live plugin), probes the loader via `opencode plugin list` (3 attempts, 2s apart; registration evidence, NOT activation proof), falls back to an **atomic copy** if the loader refuses the symlink. |
| `./install.sh --copy` | Skips the symlink attempt; installs a byte-copy. |
| `./install.sh verify` | Reports installed mode + byte-parity vs `src/` + loader registration. Non-zero exit on drift. Registration ≠ activation: prove enforcement with a gated-call deny, not with the list. |
| `./install.sh uninstall` | Removes the live file (documented unlock; the gate is fail-open while the file is absent). |

**Live probe verdict (historical — OpenCode v2.0.27, observed 2026-10-14): SYMLINK MODE
WORKS.** `opencode plugin list` registers `dispatch-policy` through a symlinked plugin
file, so the default install is a symlink to `src/dispatch-policy.ts` — the repo is the
single source of truth. History of the probe: the first installer revision probed exactly
once, immediately after each atomic `mv`, and both probes failed (symlink AND the copy
fallback) — yet a manual `opencode plugin list` seconds later registered the plugin.
Root cause: probe race, not symlink rejection. After adding the retry loop, the symlink
probe passes deterministically. `install.sh` still keeps the automatic copy fallback
for machines whose loader behaves differently. Not re-probed on v2.3.2 (the live install
moved to package mode); the list check remains registration evidence either way.

### 2. Configure (opt-in)

Without configuration the plugin does nothing. Copy the canonical options from
[`tests/fixtures/mandator-setup.json`](tests/fixtures/mandator-setup.json) into the
object-form `plugins` entry of `~/.config/opencode/opencode.json` (package:
`plugin-package/`), or start from the worked examples in
[`docs/CONFIG-EXAMPLES.md`](docs/CONFIG-EXAMPLES.md). See
[Configuration](#-configuration) for semantics.

### 3. Restart

`opencode service restart` is the deterministic catch-all: fresh module, empty
per-session compliance Maps, all sessions re-gate (fail-closed). But it is not the only
apply path — the reload/restart behavior splits by what changed (v2.3.2, live probes
2026-12-09, PR #21 — `scripts/probe-reload.sh`):

| # | What changed | Effect on a RUNNING server (no restart) | Per-session Maps |
| :-- | :-- | :-- | :-- |
| 1 | Config-only option change (`options` in `opencode.json`) | **picked up live** — the new value appears in subsequent request system messages; fresh sessions still get the gate deny | **survive** — an already-compliant session stays compliant |
| 2 | Watched source (plugin module edit) | **live re-import** — the module is re-imported; new behavior applies | **cleared** — every session re-gates (fail-closed) |
| 3 | Package entry remove → window → re-add | plugin fully **unloaded** during the removed window (no primer, no problems line, no gate); re-add re-registers from the **cached module** — options live, module version unchanged | **survive** (a re-import would clear them; a NEW module version requires a restart) |
| 4 | Unwatched dependency / server restart | not picked up live — restart required | restart = fresh module + empty Maps (baseline) |

Official docs (v2.3.x, opencode.ai/docs/plugins): "Changes under watched config
directories reload automatically. … Changes to unwatched local dependencies may still
require restarting OpenCode."

Historical note (pre-v2.3, observed 2026-10-24 on the file-**symlink** install): the
running server did not hot-reload a symlinked plugin file at all — atomic rename,
byte-identical rewrites, and real byte changes all failed to apply, with the ES module
cached by URL from process start. The v2.3.2 matrix above was probed in **package mode**
(the current canonical install); file-symlink mode was not re-probed on v2.3.2 — treat
file-mode updates as case 4 (restart) unless probed otherwise on your runtime.

Verify a live update with a behavioral probe (a dispatch the new version must deny),
never with log lines and never with `opencode plugin list` (registration evidence, not
activation proof).

### 4. Verify & use

`./install.sh verify` — installed mode, byte-parity, and `opencode plugin list`
registration (registration evidence only — activation is proven by a gated-call deny).
Then use it: in any OpenCode session, a gated call is denied with the exact
missing list — invoke the listed `skill`s, `read` the listed memory files, re-run the call
unchanged.

### 5. Uninstall

`./install.sh uninstall` — the gate disarms (fail-open while the live file is absent).

## 🔒 Security notes

- **Atomic writes or nothing (file mode).** In file mode OpenCode hot-reloads the live
  plugin file on change (observed on copy installs); a broken interim file at the live
  path fail-closes **every** gated call with no in-session recovery (all writers are
  gated). `install.sh` materializes a temp entry in the same directory and installs
  with one `mv -Tf` — never edit the live file in place. A broken repo file still
  breaks every fresh process in any mode. In package mode a module edit re-imports
  live with the Maps cleared (restart matrix, case 2).
- **Kill switch.** `OPENCODE_ENFORCE_OFF=1` disables all plugin behavior — but it is
  read from the server process env at hook-call time, so it only affects **future**
  server starts. The immediate off-switch is removing the plugins **entry** (package
  mode — the plugin unloads live; probed on v2.3.2, PR #21 reload case 3). In file
  mode, deleting the live **file** unloads it live on copy installs (observed); the
  file-symlink reload was not re-probed on v2.3.2 and is treated as case 4 — in
  symlink mode run `./install.sh uninstall` and `opencode service restart`.
- **Fail-closed by design.** A server restart or a plugin module re-import wipes
  per-session compliance state — sessions re-gate. A config-only option change does
  NOT wipe it (Maps survive; restart matrix, case 1). A broken hook build denies
  everything (safe direction); recovery is `rm ~/.config/opencode/plugin/dispatch-policy.ts`
  + reinstall, or removing the plugins entry + `opencode service restart`.
- **Recording is honest.** Only `status: "completed"` skill loads and reads of tracked
  memory files count; failed invocations never count; state is strictly per-session.

## 🧭 Design rationale

- **Deterministic hooks > prose.** The policy lived in memory files and prompts; models
  forget. Hooks in `execute.before` cannot be forgotten — the denial happens before the
  tool runs, and the deny message teaches the rule (honest failure, never silent rewrite).
- **Memory-restart = fail-closed.** Per-session in-memory state is deliberate: no
  persistence path exists that could let a stale "compliant" flag survive a restart
  or a module re-import. The cost — one compliance round per session (and per
  module re-import; config-only changes keep the state) — is accepted by design.
- **Byte-migration, no refactors.** `src/dispatch-policy.ts` is the battle-tested live
  plugin moved verbatim (231 lines, `cmp`-identical); behavior changes only via tested
  edits in this repo.

## ✅ Testing

`bun test` runs nine suites against the real `@opencode/plugin` `Plugin.define` wrapper
with a mock ctx (298 tests, all green):

- `tests/dispatch-policy.test.ts` — the wave3-a2 probe suite ported 1:1
  (same events, sessions, and state-mutation order) — gated sets, deny messages, partial
  compliance, whitelist, per-session isolation, kill switch, primer, description hint.
- `tests/config.test.ts` — `resolveOptions` + the wired knobs: hybrid failure semantics
  (enforcement groups fail closed per guard, invalid caps ⇒ 1, unknown keys warn+ignore)
  and the opt-in flip, run against the canonical setup fixture.
- `tests/opt-in.test.ts` — the INERT suite: with no options the plugin is completely
  inert — no gates, no denies, no primer injection, no description hint, no config problems.
- `tests/setup-parity.test.ts` — the canonical setup fixture contract (supersedes
  defaults-parity): the fixture parses, resolves to the owner setup, and carries zero
  config problems.
- `tests/monolith.test.ts` — monolith v2: frozen artifact bytes/hashes, A0 append
  parity, A1 common-card-only, A2 orchestrator composition and toggles, cache hints,
  degradation to the common card plus a trailing problem, determinism, and the
  leaf-never-injected proof.
- `tests/leaf-isolation.test.ts` — leaf isolation: parent/child identification, the
  leaf-dispatch deny (fresh + continuation), unknown sessions never denied, and the
  `gates.leafDispatch` resolver semantics.
- `tests/audit-log.test.ts` — the optional JSONL deny audit: default off, exactly one
  well-typed line per deny, allow paths write nothing, redaction, fail-open on an
  unwritable path, structure `detail.missing`, `read-gate` vs `skill-gate` ids, and an
  invalid `audit.path` effective off.
- `tests/adaptive-ttl.test.ts` — P1-7 adaptive cache TTL: `cache.ttl:"auto"` + the
  five leaves, auto-hint wire shape, pinned/append bypass, predictive and ski-rental
  decisions, long-gap fallback, switch cap, billed calibration, provider-managed
  sessions, prefix-invalidation seam, prefix immutability, session isolation, and the
  one-event-per-decision audit contract.
- `tests/ab-gate-card.test.ts` — PR-12 A/B harness contract: the five arms resolve
  through the real `resolveOptions`, A2-auto/A2-5m differ only at `cache.ttl`, missing
  arm configs and unwritable fixtures fail loudly, and one end-to-end dry run produces
  collected metrics whose SQLite connection rejects writes.

Live probes (runtime facts bun cannot see; not part of `bun test`):
`scripts/probe-tool-names.sh`, `scripts/probe-options.sh`, and
`scripts/probe-reload.sh` (with the mock providers and the fixture MCP server) prove,
on a live v2.3.2 binary, the flat MCP tool-name spelling, that options set in
`opencode.json` reach the plugin in a fresh process, and the four-case reload/restart
matrix. Probes that read a session DB must join `session_part` (legacy `part` is dead).

Docs-truth gate: `scripts/check-docs-truth.sh` — hermetic, exits non-zero on
reintroduced stale runtime claims: superseded runtime-version claims outside dated
historical mentions, superseded option-group counts, retired background-flag policy
text, plugin-list-presented-as-activation phrasing, unconditional reload/restart
claims, and the stale adb flat-name spelling claim.

## 📄 License

Released under the MIT License — see [LICENSE](LICENSE).

---

<p align="center"><sub>Owner: 4q4r · License: MIT</sub></p>
