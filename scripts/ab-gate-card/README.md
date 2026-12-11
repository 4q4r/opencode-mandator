# A/B gate-card harness (PR-12, P1-5/P1-6)

Dry-run harness for the five gate-card arms defined in `PLAN.md` §7. It measures what the
plugin actually injects and enforces under a deterministic scripted workload, and produces
the full §7.4 metric table per arm/session with medians, p95, and per-class spread.

**The real 30-session campaign is owner-gated and is not part of this PR.** This directory
ships the harness plus a 2-sessions-per-arm dry run; it does not promote an arm, does not
touch the live config/DB/service, and does not call a real provider.

## Arms

Each arm is a pure plugin `options` fragment. The harness resolves it through the real
`resolveOptions` (`src/config.ts`) and refuses to run on any resolution problem.

| Arm | Monolith | `cache.ttl` | Prerequisites (`skills.*`, `readTargets`) | Leaf dispatch | Profiles |
| :-- | :-- | :-- | :-- | :-- | :-- |
| `a0` | append, no cache hint | `5m` (inert: append injects no cache hint) | live set: 4 mandatory + 3 orchestrator + 3 read targets | off | off |
| `a1` | prepend, common card only | `5m` | empty; MCP→skill requirements and argument rules retained | off | off |
| `a2` | prepend, card + orchestrator monolith + leaf monolith | `5m` | live set retained (this is the merged behavior) | on | orchestrator card/skills/memory, subagent card/memoryFromBrief |
| `a2-auto` | identical to `a2` | `auto` | identical to `a2` | on | identical to `a2` |
| `a2-5m` | identical to `a2` | `5m` | identical to `a2` | on | identical to `a2` |

Invariants enforced by `tests/ab-gate-card.test.ts`:

- every arm resolves with zero problems in `monolith`, `profiles`, `cache`, `gates`, `skills`;
- `a2 → a2-auto` differs **only** at `cache.ttl`;
- `a2 → a2-5m` is byte-equal (the sub-arm comparison isolates TTL).

The `a2` prerequisite lists are retained because that is what the merged plugin does: no
code path treats skills embedded in the monolith as "loaded" for `gateMissing`. The dry run
therefore records A2 prerequisite denies as a **product gap**, not as a harness failure.

## Layout

```
scripts/ab-gate-card/
├── arms/                 # the five options fragments (a0, a1, a2, a2-auto, a2-5m)
├── lib.ts                # arm loading/validation, tokenizer, fixture/JSONL helpers, read-only proof
├── mock-provider.ts      # loopback SSE provider: cache.write cold, cache.read warm, chars/4 tokens
├── harness.ts            # simulated host runtime: real hooks, scripted workload, fixture DB writer
├── collect.ts            # READ-ONLY SQLite collector + §7.4 metrics + parity re-derivation
├── report.ts             # report.md generator (all §7.4 columns, arm diff, isolation, UNKNOWN rows)
├── run.sh                # one arm, isolated fixture under /tmp/opencode
├── run-all.sh            # all five arms in one invocation + report
└── README.md
```

## Running

```bash
# one arm, 2 sessions (the dry-run value)
bash scripts/ab-gate-card/run.sh --arm a0

# all five arms + the full metric table in one invocation
bash scripts/ab-gate-card/run-all.sh

# a larger run uses the same code path (the real design is 27 sessions + 3 spares)
bash scripts/ab-gate-card/run-all.sh --sessions-per-arm 30
```

- `--out <dir>` selects the output root (must resolve under `/tmp/opencode`);
  `--keep` preserves the fixture for inspection. Without `--out`, `mktemp -d
  /tmp/opencode/...` is used.
- Outputs per arm: `result/run.json` (captures, expectations, parity),
  `result/requests.jsonl` (one line per simulated provider request; every row repeats the
  runtime version, agent, provider/model/variant, max output, arm, task class, session id,
  monolith hash, and the mock usage, and also carries the verbatim wire body),
  `result/metrics.json`, `result/isolation.json`, and the fixture SQLite DB
  (`fixture/db/opencode.db`) plus audit JSONL. `metrics.json` repeats the same run
  identity on every session row.
- `run-all.sh` additionally writes `<out>/report.md` and prints it.
- Exit code is non-zero on any fixture, resolution, parity, collection, or isolation
  failure. Nothing is swallowed.

## Workload

Two sessions per arm for the dry run. Every session runs the three task classes in order:

1. **No-tool reasoning** — a cold provider request with no tools.
2. **Gated edit** — `write` to `src/gate-turn.txt` in a zero-state session. In arms with
   prerequisites the call is denied; the scripted agent reads the deny, performs exactly the
   prerequisites it names, retries, and the retry must succeed. In `a1` the write is allowed
   immediately.
3. **Research/dispatch** — a `context7_resolve-library-id` call (in `a1` it hits the retained
   MCP→skill requirement; in the other arms the class-2 compliance already satisfied the
   base gate), one voluntary capability skill load, one structured specialist dispatch, and
   one nested dispatch attempt from the child session (denied by `leafDispatch` in `a2*`,
   by the prerequisite gate in `a0`, allowed in `a1` where neither guard exists).

Shared across arms: fixture project, agent (`build`), provider/model/variant
(`ab-mock`/`ab-model`/`max`), max output `128`, and task text. Each arm makes its first
request cold and later requests warm. Odd sessions persist tool rows inline in
`session_message.data.content[]`; even sessions persist them in `session_part`, exercising
both deny storage families. A 7-case parity matrix (`general-ban`, `memory-overwrite`,
`malformed-brief`, identical-dispatch loop, continuation cap, MCP→skill requirement,
compliant `patch`) runs after the workload in fulfilling sessions; every case starts from
full compliance so the rule under test decides the outcome. The parity matrix is re-derived
from the DB rows by the collector and compared to the declared expectations.

## Isolation guarantees

- The fixture HOME/DB/project live under `/tmp/opencode` only; `run.sh` refuses any path
  outside it and `lib.ts` guards again before every write.
- The harness never opens the live DB and never writes the live config. `run.sh` records a
  sha256 manifest of the live `AGENTS.md`, `MEMORY.md`, `opencode.json`,
  `memory/topics/workflow.md`, and `memory/topics/workflow-git-pr.md` before and after the
  run and fails if any hash changed.
- Real skill/memory files needed for a realistic A2 monolith are **copied read-only** into
  the fixture (`payload=live-copy`); when a source is absent the fixture gets a clearly
  marked stub (`fixture-stub`). Provenance and file hashes are written to
  `fixture/payload.json` and carried into the report.
- The collector opens SQLite with `{ readonly: true }` (`SQLITE_OPEN_READONLY`) and records
  the driver's verbatim rejection of a real write attempt as evidence.
- One process per arm: plugin module-scope state (loaded skills, leaf cache, TTL
  controllers) must never leak across arms.
- No `opencode service restart`, no live config edits, no provider credentials.

## Metric definitions (§7.4)

All provider usage is **mock-scripted**: the loopback provider computes tokens with a
deterministic chars/4 tokenizer and returns scripted output lengths per class (90/140/160).
It proves the harness and the assembled bytes; it does **not** prove provider billing.

| Metric | Definition |
| :-- | :-- |
| Gate-related uncached input | `Σ(artifact tokens billed as input when the artifact has no cache hint) + Σ(input tokens of gate turns)`. A gate turn is a turn whose provider request is issued while the agent is reading/complying with a deny (or retrying immediately after). |
| Total prompt tokens | `input + cache.read + cache.write` from the mock usage (mirrored into `session_message.data.tokens`). |
| Cache-read share | `cache.read / total prompt tokens` per session. |
| Hard-rule parity | 7-case matrix re-derived from DB tool rows (both storage families) and compared to the declared expectation series. |
| Accidental deny rate | allowed calls that the plugin denied / all allowed-call expectations. |
| Time to first useful action | virtual ms from the session's first user message to the first completed gated tool call (harness clock, not provider latency). |
| Prefix stability | sha256 of the exact injected artifact text at the monolith boundary, every request; must be one hash per session and must equal the arm's captured artifact hash. |
| Voluntary skill loads | `skill` calls that are neither in the arm's `skills.mandatory`/`skills.orchestrator` nor demanded by the retained MCP→skill table. Mandated and requirement loads are reported separately. |
| Memory reads | completed `read` calls whose path suffix is the arm's `readTargets.memory` suffix. |
| TTL decisions / switches | `ttl-decision` audit records from the controller; switches are `detail.kind === "switch"`. |
| Billed input-equivalent | `input + write premium × cache.write + read discount × cache.read`, with the premium of the TTL in force (`5m` 1.25, `1h` 2.0, read discount 0.1 from the shared constants). Reported as a token-equivalent, not money. |
| TTL-prefix invalidation | `[UNKNOWN]` — the loopback mock keys its cache on exact prefix bytes and does not model provider-side TTL invalidation; the required source is a real-provider TTL probe (P1-3/PR-9 surface) plus the owner-gated campaign. |

`[UNKNOWN]` is used only with the exact missing source. The dry-run HTTP provider is
deterministic and local; it never claims a provider-measured number.

### TTL dry-run caveat

`a2-auto` runs the real adaptive-TTL controller over real cumulative usage, so the audit
JSONL contains genuine decisions. Because the harness runs faster than real time, request
gaps are sub-second and no ski-rental switch is expected (`decisions > 0`, `switches = 0`).
The switch path itself is unit-tested in PR-11; exercising it here would require the real
campaign's timing, which is out of scope.

## Read-only SQL

The collector's core query is the §7.4 SQL adapted to the fixture's `session_v2` +
`session_message` schema:

```sql
SELECT s.id AS sid, s.version, s.agent, s.time_created, m.seq,
       json_extract(m.data,'$.model.providerID')   AS provider,
       json_extract(m.data,'$.model.id')           AS model,
       json_extract(m.data,'$.tokens.input')       AS uncached_input,
       json_extract(m.data,'$.tokens.cache.read')  AS cache_read,
       json_extract(m.data,'$.tokens.cache.write') AS cache_write,
       json_extract(m.data,'$.tokens.output')      AS output_tokens,
       s.cost
FROM session_message m JOIN session_v2 s ON s.id = m.session_id
WHERE m.type='assistant'
  AND json_type(m.data,'$.tokens')='object'
  AND s.version = ?          -- fixture runtime version
ORDER BY s.id, m.seq;
```

Deny parity unions inline tool content (`json_each(m.data,'$.content')`) with
`session_part` rows and groups by the deny wording catalogued in `lib.ts`
(`classifyDenyMessage`). Token totals from the DB are cross-checked against the mock
request log; a mismatch aborts collection.
