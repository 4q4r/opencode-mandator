# BACKLOG.md — enforcement status ledger

**Last verified:** 2026-12-11 against `origin/main` at base commit `7d2a2ba`
(PR-15 squash-merge). Evidence: merged PRs #29, #32, #33; shipped code
(`src/audit.ts`, `src/defaults.ts`, `src/dispatch-policy.ts`); `bun test`
(310 pass / 0 fail); `docs/RULES.md` §2 and §7. This file records shipped status and
open, owner-decided follow-ups; normative behavior lives in `docs/RULES.md`.

The ext-6 analyst report (2026-10-25, §3) proposed seven enforcement layers. Wave 1 shipped
ext-6.1 (memory-mandate keyword), ext-6.6 (memory whole-file overwrite guard), and ext-6.7
(agent-missing deny); wave 2 shipped ext-6.4 (identical-dispatch circuit breaker,
2026-10-25); wave 3 shipped ext-6.3 (continuation-chain cap, Variant A, 2026-10-25); the
final two shipped later — ext-6.2 as the optional deny audit log (PR-10) and ext-6.5 as
the two fixed shell guards (PR-15). See `docs/RULES.md` §2 "ext 6 wave" and §7.
Full specs: the analyst report §ext-6.2–6.5. ext-7.1 (context7-mcp in the mandatory set +
the MCP→skill gate) shipped 2026-11-07 and left one inventory follow-up here.

| # | Layer | Priority | Status |
| :-- | :-- | :-- | :-- |
| 1 | ext-6.2 structured deny/dispatch audit log | P1 (P1-4) | IMPLEMENTED 2026-12-10 (PR-10 / #29, `6341e2e`) — `audit.path` JSONL; only the log write is fail-open |
| 2 | ext-6.3 continuation-chain cap (>6) | P2 | IMPLEMENTED 2026-10-25 (Variant A, owner approved) — see src/dispatch-policy.ts |
| 3 | ext-6.4 identical-dispatch circuit breaker (≥4) | P2 | IMPLEMENTED 2026-10-25 (owner approved) — see src/dispatch-policy.ts |
| 4 | ext-6.5 shell hard guards (`push-main`, `secret-display`) | P2 (P2-2/R5) | IMPLEMENTED 2026-12-11 (PR-15 / #33, `7d2a2ba`) — fixed patterns in `src/defaults.ts`; the rest stays audit-only |
| 5 | Skill-less MCP inventory (P2-3) | P3 | DECIDED 2026-12-11 (R6/D14): CloakBrowser covered by argument rules (PR-6 / #24); the other four stay outside the MCP→skill gate |

## ext-7.1 follow-up — skill-less MCP servers (P2-3, decided 2026-12-11)

Dated inventory (2026-12-11): `zai-mcp-server`, `cloakbrowser`, `stitch`, `ssh-any`,
`circumvention-corpus`. These names are the configured inventory; whether a given server
is installed in a particular environment is outside this repository and is `[UNKNOWN]`
here (the authoritative source is the owner's global `opencode.json`, not this repo).

- **CloakBrowser** is covered without a skill: `gates.argumentRules` locks the exact
  `cloakbrowser_cloak_launch` call to `humanize=true` + `human_preset="careful"` (PR-6 /
  #24; `docs/RULES.md` §2 row 11). No skill load is forced.
- **`zai-mcp-server`, `stitch`, `ssh-any`, `circumvention-corpus`** stay outside the
  MCP→skill gate by decision D14/R6: no forced skill loads, and any addition waits for a
  measured failure. `gates.mcpRequirements` remains config-ready if that changes — one
  `{prefix, skill}` row per server once a skill exists, no code change.

## ext-6.2 — implemented 2026-12-10 (PR-10)

Shipped as the optional `audit.path` JSONL log (PR-10 / #29, `6341e2e`): every deny
appends one record `{ts, sid, tool, rule, detail, pluginVersion, monolithVersion}` to the
configured file. Default `""` = off: no logger, no write attempt. The event carries no
prompt/brief text, tool arguments, file contents, env vars, secrets, or input paths; the
structure guard's `detail.missing` lists only missing canonical block labels. The
normative schema and the rule-id table live in `docs/RULES.md` §7 — not duplicated here.

**Safety property (unchanged):** only the log write is fail-open
(`appendFile(...).catch(() => {})`, never awaited, no retry). The deny decision is always
enforced; a logging failure can never change the outcome.

**History / motivation:** the original proposal (analyst report §ext-6.2) wrapped every
deny throw site in a `deny()` helper and noted that 134 deny events in 10 days were
visible only via fuzzy LIKE forensics over a 5.9 GB database. The shipped form keeps the
motivation and the safety property; the exact schema is in `docs/RULES.md` §7.

## ext-6.3 — Continuation-chain cap (implemented 2026-10-25)

IMPLEMENTED 2026-10-25 (Variant A, owner approved): constant cap 6 + a visible one-shot
`[chain-cap-override] <reason>` escape in the continuation prompt — no config edits, no
perf overhead; the design requirement (adjustable without config involvement) is met, and
the env-knob / adaptive-cap candidates below are superseded. Per-session counter
`Map<parentSessionID, Map<childSessionID, count>>` at module scope, increment-then-check on
every continuation that REACHES the count check — denials by earlier gates (skill, memory,
structure, memory-mandate) do NOT increment the counter, while cap denials and
override-carrying continuations do (the counter tracks reality): 6 continuations of one
child pass, the 7th denies unless the prompt matches
`/\[chain-cap-override\]\s*\S/i` (marker + non-empty reason; a bare marker does not unlock).
Normative spec: `docs/RULES.md` §2 row 10 and §3 row 9.

## ext-6.4 — Identical-dispatch circuit breaker (implemented 2026-10-25)

Proposed: deny when the same (agent, prompt) pair is dispatched ≥4 times in one session
(fresh dispatches only; continuations governed by ext-6.3). Grounding: post-plugin repeats
already observed at ×3 (×2 sessions) and ×4 (×1); all-time real max ×6 (an adversarial-review
panel that could legitimately re-run with differentiated briefs). IMPLEMENTED 2026-10-25
(owner approved): threshold 4 (increment-then-check — 3 identical executions pass), djb2
digest over agent + NUL + prompt, per-session counter at module scope, check runs LAST on
the fresh path, and the deny carries no compliance trailer and no re-run instruction
(deliberate deltas vs the sketch — the deny is final for identical resends). Normative
spec: `docs/RULES.md` §2 row 9 and §3 row 8.

## ext-6.5 — implemented 2026-12-11 (PR-15)

Two hard-guard classes shipped, and only these two (R5):

- `push-main` — a `git push` whose destination refspec is `main`/`master`, plus
  `--mirror`/`--all`/`--branches`; `--dry-run`/`-n` passes by design.
- `secret-display` — reads of credential-bearing files, `env`/`printenv` dumps,
  secret-named variable echoes, `git config --get` credential queries, and keychain
  lookups.

The patterns are fixed code constants in `src/defaults.ts`, not options; the option count
is unchanged at 51/12. Audit records name only the category and the stable pattern id
(`push-main-ref`, `push-all-refs`, `secret-file`, `env-dump`, `env-secret-var`,
`secret-var-echo`, `git-credential`, `keychain`); command text, paths, values, and output
are never logged. One `[guard-override]` marker is honored per session, only when it
actually bypasses a matching guard, and the bypass is logged without command text.

Audit-only by design (deliberately not hard-guarded): `stash`, gate-plus-release chains,
and stale-worktree operations (R5). The `pkill`/`killall`-by-name ban is not plugin code:
it is a native `opencode.json` V2 permission rule (`pkill */killall * → deny`, owner
decision 2026-10-25; the V2 scanner splits compound commands into segments).

Normative spec: `docs/RULES.md` §7.3.

## P2-4 — owner-owned migrations (status 2026-12-11)

These items live in the owner's global config/runtime, outside this repository. No agent
action is claimed; the statuses below are recorded facts.

| Item | Status 2026-12-11 | Evidence / vehicle |
| :-- | :-- | :-- |
| Native policy for `subagent:general` (D10) | Owner-owned / open | No native policy adopted; the plugin-side forbidden-agent check remains the current mechanism |
| `@opencode/plugin` alignment (R4/D11) | Shipped in-repo: lockfile 2.3.2, manifest stays `"latest"` | PR-14 / #32, `0284c5c`; `bun.lock` pins `@opencode/plugin@2.3.2` (family coherent) |
| Global `AGENTS.md` corrections + split (R1) | Repository side lands in `docs/AGENTS-SPLIT.md`; live-file edit remains owner-owned | Appendix K mapping + docs test in PR-13; the live `~/.config/opencode/AGENTS.md` edit is applied by the owner after merge (checklist in the document) |
| Stale `instructions: ["rules/*.md"]` cleanup (P0-5) | Owner action pending | Part of the owner-owned global config cleanup list |

## P2-5 — storage/alias readers (contract note, 2026-12-11)

Dated contract for future audit/report SQL; no runtime change is implied.

- **Legacy inline content:** a join over `session_part` must also account for inline
  content stored in `session_message` and for the legacy `part` table. PR-15's Phase-1
  review extracted all three families before matching shell rows; a collector that reads
  only `session_part` undercounts older sessions.
- **Tool aliases:** `task` → `subagent` is normalized in reports. Do not treat `task` as a
  second dispatch tool in counts.
- **Per-agent cards:** resolved by D-I1 — profiles are a P1 mechanism (shipped in PR-7),
  not a later card decision.
