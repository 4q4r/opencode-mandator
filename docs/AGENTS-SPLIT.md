# AGENTS-SPLIT — global `AGENTS.md` split (P1-8 / R1 / PR-13)

Status: **repository side complete; the live file is owner-owned and applied after
merge.** This document is the normative mapping for the split. The source is PLAN v3.1
Appendix K (`### K. Global AGENTS.md split mapping`) and P1-8; the live contract to edit
is `~/.config/opencode/AGENTS.md` (read, never edited by this repository or its CI).

The goal: leaf sessions stop seeing orchestrator text. Orchestrator-only rules move
into `gate-card/orchestrator-profile-v2.txt`, which is injected only when
`profiles.orchestrator.card=true`. Everything else stays in the global shared contract.

## The split rule

Every current global rule maps to **exactly one destination**:

- **Shared** — stays in `~/.config/opencode/AGENTS.md`; applies to every session,
  including leaves (safety, memory storage/hygiene, git safety, tool use, MCP/visual
  routing, quality gates, stack preferences, frontend workflow, language).
- **Orchestrator** — moves into `gate-card/orchestrator-profile-v2.txt`; injected only
  for an orchestrator session when `profiles.orchestrator.card=true`.

Where one numbered rule mixes both, the sub-clauses are listed once each, and
**no sentence appears in both** files. The frozen common card (`gate-card/common-card-v2.txt`) is
shared runtime text and already carries the enforced dispatch gate, memory-overwrite
guard, background-only dispatch, capability-skill gate, memory hygiene, visual routing,
repo safety, and the R7 language sentence. The orchestrator card therefore carries only
the moved rules and does not repeat those shared lines.

## Appendix K mapping

| Current global rule (source section) | Destination | Note |
| :-- | :-- | :-- |
| SCOPE AND RUNTIME: provider/model/transport-agnostic; use only exposed tools; no invented capabilities | Shared | Applies to leaves too |
| ROLE: senior software engineering agent, production quality, verified | Shared | — |
| INSTRUCTION PRIORITY: the 7-level precedence | Shared | — |
| BEFORE YOU START: session-start `MEMORY.md` read, `tasks/todo.md`, orchestration preflight | Orchestrator | A leaf gets memory/context from the brief (D-I2) |
| BEFORE YOU START: project `AGENTS.md` and `git status` before edits | Shared | — |
| INFORMATION ROUTING: project conventions/tasks routing table | Shared | Informational |
| INFORMATION ROUTING: memory index/topics lookup duty | Orchestrator | Same D-I2 exception |
| P0 MUST 1: understand before editing | Shared | — |
| P0 MUST 2: minimal coherent changes | Shared | — |
| P0 MUST 3: verify external/current facts | Shared | — |
| P0 MUST 4: strictest quality gate | Shared | — |
| P0 MUST 5: prove claims | Shared | — |
| P0 MUST 6: finish the requested task | Shared | — |
| P0 MUST 7a: use skills/MCP proportionately | Shared | — |
| P0 MUST 7b: subagent dispatch, one focused task, specialized agents | Orchestrator | A leaf must not dispatch |
| P0 MUST 8: referenced files/resources exist | Shared | — |
| P0 MUST 9: fail loudly | Shared | — |
| P0 MUST 10: Z.AI Vision routing | Shared | — |
| P0 MUST 11a: mandatory global-memory consultation/read duty | Orchestrator | A leaf uses the optional `Memory` block only (D-I2) |
| P0 MUST 11b: supersede/entry-format memory semantics | Shared | Memory hygiene; the live rule keeps only this sentence |
| P0 MUST NOT 1: no fake/mocked success | Shared | — |
| P0 MUST NOT 2: no swallowed failures | Shared | — |
| P0 MUST NOT 3: no invented capabilities | Shared | — |
| P0 MUST NOT 4: no destructive git/deploy/publish without authorization | Shared | Git safety boundary |
| P0 MUST NOT 5a: no stash without yes; no deploy without the word | Shared | — |
| P0 MUST NOT 5b: accepted-fix branch→PR→squash→fast-forward pipeline | Orchestrator | Controller-only; also the REPOSITORY commit-pipeline sub-rule, listed once |
| P0 MUST NOT 6: no secrets in output/commits | Shared | — |
| P0 MUST NOT 7: no blind third-party code/assets | Shared | — |
| P0 MUST NOT 8: no invented scope | Shared | — |
| P0 MUST NOT 9: don't drop user fields/settings | Shared | — |
| P0 MUST NOT 10: no config fallback chains | Shared | — |
| P0 MUST NOT 11: no fabricated security findings | Shared | — |
| PLANNING AND EXECUTION: plan mode, explore/plan/implement/review/verify/report, plans encode skill/MCP routing | Orchestrator | A leaf executes the brief |
| RESEARCH AND TOOL DISCIPLINE: Exa/Context7/primary sources, citations, search scaling, current date, browser structure, Vision, named MCP routing | Shared | Applies to leaves |
| Z.AI VISION MCP: mandatory visual routing, tool table, workflows, provenance | Shared | Applies to leaves |
| QUALITY GATE: stack detection, docker runtime, deployed artifact, cleanup, strict flags, zero errors, runtime checks, record checks | Shared | — |
| USER STACK PREFERENCES: uv/bun/mago, post-quantum, distroless, README, loopback APIs, no pinning | Shared | — |
| REPOSITORY, DEPENDENCIES, APPROVALS: git status, minimal changes, dependency approval, permissions, privileged approvals | Shared | Safety/approval rules; the commit-pipeline sub-rule is mapped at P0 MUST NOT 5b |
| COMMUNICATION AND BEHAVIOR: directness, one question, no estimates, formatting, no promises, mistakes, report format, provenance | Shared | — |
| COMMUNICATION AND BEHAVIOR: language sentence | Shared | Replaced by R7 (next section) |
| SUBAGENTS AND CONTEXT MANAGEMENT: dispatch, one task per subagent, context compaction policy | Orchestrator | A leaf has no subagents |
| MEMORY: storage layout, entry format, supersede semantics, no-write, no Claude-path, no secrets | Shared | Memory hygiene |
| MEMORY: mandatory global consultation/read duty | Orchestrator | A leaf uses the optional `Memory` block only (D-I2) |
| SKILL/MCP/SUBAGENT ROUTING: skill/MCP/visual/frontend routing rows | Shared | — |
| SKILL/MCP/SUBAGENT ROUTING: subagent selection and dispatch rules | Orchestrator | Dispatch/selection bullets only; the routing table and its `Preferred subagents` column stay in the shared file |
| FOLDED RULES: frontend skills/references, external facts, browser evidence | Shared | — |
| FOLDED RULES: subagent selection/routing | Orchestrator | — |
| FRONTEND REFERENCE WORKFLOW: references, skills, browser/Vision, licensing | Shared | — |

The live `# OpenCode compatibility notes` preamble is environment notes, not a rule, and is deliberately absent from Appendix K.

## Orchestrator card coverage (P1-8 moved and added rules)

`gate-card/orchestrator-profile-v2.txt` carries every P1-8 rule. `moved` rows exist in
the live shared file today and leave it during the owner apply; `added` rows are new
orchestrator-only policy that was never in the shared file, so the owner must not look
for text to delete for them. Each row names the stable marker the repository test
asserts.

| P1-8 rule | Origin | Card item | Marker |
| :-- | :-- | :-- | :-- |
| Controller role | added | 1 | `Controller role:` |
| One fresh session per new task | added | 1 | `one fresh session per new task` |
| Never implement | added | 1 | `never implement by hand` |
| Dispatch policy: one focused task per subagent | moved | 2 | `one focused task per subagent` |
| Specialized agents | moved | 2 | `narrowest specialist` |
| Report verification | added | 2 | `verify each report against git status and real output` |
| Process-skill orchestration (on demand; no skill bodies in the card) | moved | 3 | `brainstorming, grilling, build-with-exa, and context7-mcp` |
| Plan routing | moved | 4 | `explore → plan → implement → review → verify → report` |
| Plan routing encodes skill/MCP/subagent routing | moved | 4 | `encodes its skill, MCP, and subagent routing` |
| Subagent context management / compaction | moved | 5 | `on compaction preserve` |
| Accepted-fix commit pipeline | moved | 6 | `branch off origin/main` |
| Commit pipeline verification | moved | 6 | `verify MERGED` |
| Memory consultation duty | moved | 7 | `MEMORY.md in full` |
| Memory routing duty | moved | 7 | `memory/topics/* and memory/projects/<project>.md` |

Card item 6 is the full controller commit pipeline; the common card's repo line
(`branch → PR → squash-merge`) is its safety summary, so the card's "does not repeat
those shared lines" refers to the shared safety statements, not to the full pipeline
wording.

The card intentionally does **not** claim that skill bodies are included: the live
rollout is `card:true, skills:false, memory:true, prepend` because three configured
skill files are absent on this host. Process skills are loaded on demand through the
`skill` tool; the card states that it does not ship their bodies.

## Language rule (R7)

The global `COMMUNICATION AND BEHAVIOR` sentence "Reply in the user's language." is
**replaced** by R7:

> think and work in English; owner-facing chat in Russian; code/reports/docs in English

Destination: **Shared**. The sentence is already present in
`gate-card/common-card-v2.txt`; the live shared file must carry exactly this wording and
no competing language sentence. Think/work in English; the owner-facing chat stays
Russian; code, reports, and docs stay English.

## Shared file shape after the split

Keep in `~/.config/opencode/AGENTS.md` (unchanged unless noted):

- SCOPE AND RUNTIME; ROLE; INSTRUCTION PRIORITY.
- BEFORE YOU START: project `AGENTS.md` and `git status` (items 3–4). Remove items 1–2
  (MEMORY.md read, `tasks/todo.md`) — orchestrator card item 7.
- INFORMATION ROUTING: keep the project-conventions/tasks routing rows; remove the
  memory index/topics/projects lookup duty — orchestrator card item 7.
- P0 MUST 1–6, 8–10, 11b; P0 MUST 7 keeps only "use skills, hooks, MCP proportionately"
  (remove the subagent-dispatch clause) — orchestrator card item 2.
- Rewrite live P0 MUST 11 to keep only the supersede sentence, exactly:
  `11. **Keep memory live.** When the user revises a decision, supersede the stored entry instead of appending a duplicate (see MEMORY).`
  Remove the consultation clause ("Consult `~/.config/opencode/memory/` before acting on
  anything it may cover") — orchestrator card item 7 (P0 MUST 11a).
- P0 MUST NOT 1–4, 6–11; P0 MUST NOT 5 keeps only "no stash without an explicit yes; no
  deploy without an explicit word" (remove the accepted-fix commit-pipeline sentence) —
  orchestrator card item 6.
- RESEARCH AND TOOL DISCIPLINE; Z.AI VISION MCP; QUALITY GATE; USER STACK PREFERENCES;
  COMMUNICATION AND BEHAVIOR (with R7); MEMORY storage/entry/supersede rules (remove the
  "Consultation duty" paragraph) — orchestrator card item 7.
- SKILL/MCP/SUBAGENT ROUTING skill/MCP/visual/frontend rows and the full routing table,
  including the `Preferred subagents` column (a domain lookup table, not controller-only
  policy). Remove the subagent-selection/dispatch bullet(s) — orchestrator card item 2.
- FOLDED RULES frontend/external-facts/browser bullets (remove the subagent-selection
  bullet); FRONTEND REFERENCE WORKFLOW.

Remove or relocate entirely (orchestrator card):

- PLANNING AND EXECUTION — card item 4.
- SUBAGENTS AND CONTEXT MANAGEMENT — card item 5.
- The accepted-fix commit-pipeline bullet under REPOSITORY, DEPENDENCIES, AND APPROVALS
  — card item 6.
- The memory session-start/consultation duty, including the P0 MUST 11 consultation
  clause — card item 7.

Do not add orchestrator-only text back to the shared file. A cross-reference is allowed
("orchestrator-only rules live in the orchestrator card"), but the moved sentences
themselves must not remain.

## Owner apply checklist

Preconditions (post-merge; owner-owned):

1. Confirm the PR is merged and the live config has
   `profiles.orchestrator.card:true`, `skills:false`, `memory:true`, and
   `monolith.position:"prepend"`.
2. **Confirm the orchestrator card is actually injected before removing anything.** The
   live defaults are `card:false`; any invalid `profiles.*` option degrades the whole
   profile to the common card only; and with `skills:true` a missing skill file also
   degrades it. Start one fresh orchestrator session with the live config and confirm
   the card text is present and no `monolith:` degradation problem is logged. If the
   confirmation fails, stop and fix the config or the missing skill files first — do
   not remove the moved rules from the shared file. Do not rely on the fixture-based
   `scripts/probe-profile.sh` run for this check.
3. Take a backup of `~/.config/opencode/AGENTS.md` (config history or a dated copy
   outside this repository). The repository has no rollback archive.
4. Apply the Shared shape above: remove the orchestrator-only sections and sentences,
   keeping every shared section verbatim.
5. Replace the old language sentence with R7 exactly:
   `think and work in English; owner-facing chat in Russian; code/reports/docs in English`.
6. Add one cross-reference line: orchestrator-only rules live in the orchestrator
   profile card and are injected when `profiles.orchestrator.card=true`.
7. Verify the shared file no longer contains the moved controller/dispatch/memory text.
   This is the only live-file check: `tests/agents-split.test.ts` reads this document and
   the two cards, never `~/.config/opencode/AGENTS.md`. Run:
   `grep -nEi 'Consult .*memory|Consultation duty|One focused task per subagent|Keep large exploratory reads|context compacts|SUBAGENTS AND CONTEXT MANAGEMENT|Use the most specialized available subagent|domain map in the ROUTING table|plan mode' ~/.config/opencode/AGENTS.md`
   and require no output (generic safety words such as "subagents" in SCOPE are allowed).
   The moved compaction block reads `When context compacts, preserve only …` under the
   `SUBAGENTS AND CONTEXT MANAGEMENT` heading; the literal `context compaction` does not
   occur in the live file.
   Check the removed pipeline bullet separately:
   `grep -n 'Accepted-fix commit pipeline' ~/.config/opencode/AGENTS.md` must return
   nothing. The word `accepted-fix` still legitimately occurs in the kept P0 MUST NOT 4
   sentence ("authorized only as part of the accepted-fix pipeline …") and is expected
   to remain.
   Then confirm the rewritten P0 MUST 11 is the only memory-line hit:
   `grep -n 'Keep memory live' ~/.config/opencode/AGENTS.md` returns exactly one line,
   `11. **Keep memory live.** When the user revises a decision, supersede the stored entry instead of appending a duplicate (see MEMORY).`,
   with the `Consult ...memory/` sentence gone.
   The four `added` card rules (`Controller role`, `one fresh session per new task`,
   `never implement by hand`, `verify each report against git status and real output`)
   are deliberately not in this grep: they were never in the live file, so there is
   nothing to remove for them (see the `Origin` column in the coverage table).
8. Verify every Appendix K row still has one destination and no sentence appears in
   both files; rerun `bun test tests/agents-split.test.ts` in the repository.
9. Record visibility with `bash scripts/probe-profile.sh` (the probe writes the
   AGENTS.md marker visibility result; it does not edit the live file).
10. Run `bash scripts/check-docs-truth.sh` in the repository and confirm PASS.
11. Rollback: restore the backup from step 3; the plugin and the repository are
    unaffected.

## Verification

- `bun test tests/agents-split.test.ts` — mapping completeness/destinations, card
  markers, no-duplication guards, R7 wording, owner checklist.
- `tests/monolith.test.ts` — frozen artifact bytes and the four-file
  `MONOLITH_SHA256` concatenation (common → orchestrator → leaf → brief template).
- `bash scripts/check-docs-truth.sh` — no stale runtime claims in this document.
- `bash scripts/probe-profile.sh` — live AGENTS.md visibility evidence (post-merge
  owner run; not CI, not a live-file read by this test).
