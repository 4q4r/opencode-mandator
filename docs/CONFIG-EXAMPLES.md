# CONFIG-EXAMPLES.md — dispatch-policy configuration examples

Worked `options` examples for the **object form** of the `plugins` array entry in the
global `~/.config/opencode/opencode.json(c)` (the only configurable loading mode —
file-discovered plugins carry no options; see [`RULES.md` §6](RULES.md) for the
normative spec: option table, guard on/off conditions, failure semantics, loading
modes, restart rule).

**Opt-in enforcement (owner decision 2026-11-07):** with NO `options` — or with every
option empty — the plugin is completely INERT (no gates, no denies, no primer, no
description hint, no config problems). Enforcement exists only via explicit
configuration. Config-only option changes are picked up live by the running server
(per-session compliance Maps survive); replacing the plugin MODULE needs a module
re-import (live, Maps cleared) or `opencode service restart` (fresh module, empty
Maps — the deterministic catch-all; see the reload/restart matrix in
[`RULES.md` §6.1](RULES.md)). The `messages.*` templates substitute `{var}` placeholders
1:1 with what the deny builders interpolate; an unknown `{var}` or an empty template
(empty renders the hardcoded generic deny line) is handled per [`RULES.md` §6.3](RULES.md).

## 1. The mandator setup (the owner's full enforcement config)

This is THE canonical setup — the owner's enforcement policy as explicit options. The
verbatim, machine-readable copy lives in
[`tests/fixtures/mandator-setup.json`](../tests/fixtures/mandator-setup.json) (the
single source to paste into `opencode.json`; the JSON snippet below shows the same
content with the long strings elided for readability). It re-creates the canonical
enforcement (the pre-flip defaults plus the documented deltas — currently `patch`
added to the gated tool set, the dead background option retired, and the strict
nine-key structure vocabulary): the 4-skill +
3-orchestrator-skill gate with memory-read prerequisites, the ten gated tools, the
exa substring rule, the MCP→skill prefix table, the argument-equality owner locks
(`gates.argumentRules`), the strict structure gate
(five line-start headers for fresh dispatches + four tolerant Stitch keys), the
memory-mandate keyword, both circuit breakers with the
`[chain-cap-override]` escape, the memory-overwrite guard, the full deny-wording set
with the COMPLIANCE WARNING trailer, and the 13-bullet PRIMER injection.

```jsonc
// ~/.config/opencode/opencode.jsonc — canonical copy: tests/fixtures/mandator-setup.json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        "dispatch": {
          "tools": ["subagent"],
          "forbiddenAgents": ["general"],
          "requireAgent": true
        },
        "skills": {
          "mandatory": ["brainstorming", "grilling", "build-with-exa", "context7-mcp"],
          "orchestrator": ["subagent-driven-development", "dispatching-parallel-agents", "prompt-engineering-patterns"]
        },
        "gates": {
          "tools": ["edit", "write", "patch", "shell", "bash", "apply_patch", "subagent", "webfetch", "websearch", "execute"],
          "exaSubstring": "exa",
          "mcpRequirements": [
            { "prefix": "context7", "skill": "context7-mcp" },
            { "prefix": "adb_mcp",  "skill": "adb-mcp" }
          ],
          "argumentRules": [
            { "tool": "cloakbrowser_cloak_launch", "field": "humanize",     "equals": true },
            { "tool": "cloakbrowser_cloak_launch", "field": "human_preset", "equals": "careful" }
          ],
          "readTargets": [
            { "key": "memory", "suffix": ".config/opencode/MEMORY.md" },
            { "key": "workflow", "suffix": ".config/opencode/memory/topics/workflow.md" },
            { "key": "workflow-git-pr", "suffix": ".config/opencode/memory/topics/workflow-git-pr.md" }
          ],
          "memoryMandatePattern": "(MEMORY\\.md|memory/(topics|projects)|global memory)",
          "leafDispatch": true
        },
        "structure": {
          "blocks": { "…nine {name, pattern} entries (five strict line-start headers + four tolerant stitch_* keys) — verbatim in the fixture…" : "…" },
          "subagentProfile": ["role", "task", "context", "constraints", "output"],
          "stitchProfile": ["stitch_task", "stitch_context", "stitch_constraints", "stitch_output"],
          "stitchPromptTools": ["stitch_generate_screen_from_text", "stitch_edit_screens", "stitch_generate_variants"],
          "stitchMinPrompt": 120
        },
        "caps": { "identicalMax": 4, "chainMax": 6, "chainOverrideMarker": "[chain-cap-override]" },
        "paths": {
          "memoryIndex": "~/.config/opencode/MEMORY.md",
          "memoryTree": "~/.config/opencode/memory"
        },
        "profiles": {
          "orchestrator": { "card": false, "skills": false, "memory": false },
          "subagent": { "card": false, "baseSkills": [], "memoryFromBrief": true }
        },
        "monolith": { "position": "append" },
        "cache": { "ttl": "5m" },
        "audit": { "path": "" },
        "messages": { "…13 deny/description templates incl. the COMPLIANCE WARNING trailer — verbatim in the fixture…" : "…" },
        "primer": { "mode": "default", "text": "…the 13-bullet PRIMER v2 — verbatim in the fixture…" }
      }
    }
  ]
}
```

Notes:

- Do NOT hand-transcribe the elided strings — copy the canonical fixture file's
  `messages`, `structure.blocks`, and `primer.text` values verbatim (they are
  behavior-tested: `tests/setup-parity.test.ts` proves the fixture resolves to
  exactly these enforcement semantics and renders these exact deny texts).
- `primer.mode: "default"` + a configured `primer.text` is effective post-flip: the
  default mode injects the configured text (there is no shipped primer anymore).
- Every unspecified key would stay at its built-in default — which is OFF; that is
  why the canonical setup spells out all 51 values. The `monolith` / `cache` /
  `profiles` values shown are the A0 defaults: `append` keeps the legacy primer path,
  so the canonical setup's live behavior is unchanged until the monolith is enabled.
- `gates.argumentRules` locks exact tool arguments with strict equality (no coercion,
  no substring) before any session gate; the canonical CloakBrowser rule requires
  `humanize: true` and `human_preset: "careful"`. Invalid rules fail closed (the named
  tools CONFIG-ERROR; a non-array value denies every call), and the deny never echoes
  the received value.
- `gates.leafDispatch` (shipping default `true`) denies a `subagent` call made from a
  positively identified leaf session; with `profiles.subagent.card: true` it also
  enables the leaf monolith (common card + leaf profile + sorted skill catalog +
  `baseSkills` bodies). Supplied memory comes only from the brief's optional block.
- Invalid entries degrade per [`RULES.md` §6.3](RULES.md): enforcement options fail
  that guard closed with a CONFIG-ERROR where the guard is reachable; every problem
  (enforcement pools included) surfaces via the config-problems system part.

## 2. Minimal override (the mandator setup, two tweaks)

**What changes:** only two knobs — a tighter identical-dispatch breaker and a custom
chain-cap escape marker; everything else stays at the canonical setup's values (paste
the fixture and apply this delta; unspecified keys would be OFF, not canonical).

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        // … the canonical setup (fixture) with these overrides:
        "caps": {
          "identicalMax": 3,                   // 2 identical executions pass, the 3rd denies
          "chainOverrideMarker": "[go-ahead]"  // bare marker still does not unlock — reason required
        }
      }
    }
  ]
}
```

## 3. Primer append (an install addendum)

**What changes:** the injected system text becomes exactly the configured
`primer.text` (`"append"` mode concatenates onto the BUILT-IN default with a blank
line — and the built-in default is EMPTY post-flip, so append resolves to just the
given text, the same outcome as `"replace"`). Nothing is retained automatically: to
ship the canonical PRIMER **plus** an addendum, the configured `primer.text` must
itself contain the full combined text (copy the canonical PRIMER value from the
fixture and append your addendum to it — one string).

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        // … the canonical setup (fixture) with this primer override:
        "primer": {
          "mode": "append",
          "text": "- Extra house rule for this install: deploy actions require an explicit owner word in the task brief."
        }
      }
    }
  ]
}
```

The same shape covers `mode: "default"` (inject exactly the configured `primer.text`)
and `mode: "replace"` (identical outcome, explicit form).

Note on `{file:}` substitution: a large `primer.text` could in principle ride on
OpenCode's native `{file:~/.config/opencode/primer.txt}` variable — labeled
`[UNKNOWN]` until probed on v2.3.2 (no worked example claimed; see
[`RULES.md` §6.2](RULES.md) row 36).

## 4. Monolith positions: A0 / A1 / A2

The monolith is a single frozen `event.system` text part built from
`gate-card/*-v2.txt` once at setup. Options are resolved and validated by
`src/config.ts`; the assembly contract is [`RULES.md` §6.5](RULES.md).

### A0 — `append` (default): byte-identical legacy primer path

**What changes:** nothing. `monolith.position` defaults to `"append"`, so the
context hook pushes `primer.text` only — no common card, no `gate-card/` read, no
`cache` field. `cache.ttl` is parsed but unused. This is the state of the canonical
fixture; no options are needed.

```jsonc
// ~/.config/opencode/opencode.jsonc — the A0 default (canonical fixture)
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        // … the canonical setup (fixture); the monolith keys stay at their defaults:
        "monolith": { "position": "append" },
        "cache": { "ttl": "5m" }
      }
    }
  ]
}
```

Resulting `event.system`: `[primer.text]` — plus the config-problems part when any
option problem exists. Config problems never carry a `cache` field.

### A1 — `prepend` with the common card only (orchestrator off)

**What changes:** `monolith.position: "prepend"`. The hook unshifts exactly one text
part at index 0 — the frozen common card — with an ephemeral cache hint. `primer.text`
is **not** injected in this mode. With every `profiles.orchestrator.*` toggle off
(the defaults), no skill or memory file is read and the brief template is absent.

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        // … the canonical setup (fixture) with this monolith override:
        "monolith": { "position": "prepend" },
        "cache": { "ttl": "5m" }
      }
    }
  ]
}
```

Resulting first part:

```jsonc
{
  "type": "text",
  "text": "<gate-card/common-card-v2.txt>",
  "cache": { "type": "ephemeral", "ttl": "5m" }
}
```

A1 is byte-identical to the common-card artifact (one trailing LF).

### A2 — `prepend` with the orchestrator profile

**What changes:** `prepend` plus `profiles.orchestrator.card`, `.skills`, and
`.memory` on. The single assembled part contains, in order: common card →
orchestrator profile block → bodies of `skills.mandatory` + `skills.orchestrator`
from `~/.config/opencode/skills/<id>/SKILL.md` → `paths.memoryIndex`,
`…/topics/workflow.md`, `…/topics/workflow-git-pr.md` → the dispatch-brief template.
Any invalid profile value, missing skill body, or empty/unreadable memory path
degrades to the common card only plus one trailing config problem naming the profile.

```jsonc
// ~/.config/opencode/opencode.jsonc — A2 (prepend + full orchestrator profile)
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        // … the canonical setup (fixture) with these overrides:
        "skills": {
          "mandatory": ["brainstorming", "grilling", "build-with-exa", "context7-mcp"],
          "orchestrator": ["subagent-driven-development", "dispatching-parallel-agents", "prompt-engineering-patterns"]
        },
        "paths": {
          "memoryIndex": "~/.config/opencode/MEMORY.md",
          "memoryTree": "~/.config/opencode/memory"
        },
        "profiles": {
          "orchestrator": { "card": true, "skills": true, "memory": true },
          "subagent": { "card": false, "baseSkills": [], "memoryFromBrief": true }
        },
        "monolith": { "position": "prepend" },
        "cache": { "ttl": "5m" }
      }
    }
  ]
}
```

The rollout copy of this block (with `"ttl": "5m"`) is tracked in
`/home/whoami/.opencode/plan/opencode-mandator-20261209/PR-7-live-delta.md`;
`opencode service restart` (or the module re-import) is the owner's apply step. The
`profiles.subagent.*` values are validated but inert until P1-2 — the leaf block is
never injected in this release.

### A2-auto — per-chat adaptive TTL (P1-7)

**What changes:** `cache.ttl:"auto"` (prepend mode only) replaces the pinned hint with
the deterministic per-session controller. It predicts the next-gap distribution from the
session's own request history (EWMA α 0.4 + p50/p90, 5-request horizon), compares the
expected 5m vs 1h cost with a 10% hysteresis margin, and falls back to bounded
ski-rental while the prediction is unreliable. The retained gap history is capped at the
latest 512 intervals, so the per-usage work does not grow with session length. In that
fallback a committed `1h` stays `1h`; only a reliable prediction may downgrade it to
`5m`. Fixed constants (300000/3600000 ms, α, horizon, hysteresis) are code constants,
not options; the five `cache.auto.*` leaves
are configurable. The wire hint is always exactly `"5m"` or `"1h"` — never `"auto"` —
and the controller never mutates the cached prefix; every decision goes to the optional
audit log as one `ttl-decision` line. A pinned `"5m"`/`"1h"`, or `append` mode, bypasses
the controller entirely (no subscription, no state, no events). Prefix invalidation
stays `[UNKNOWN]` and contributes zero cost until a measured factor exists.

```jsonc
// ~/.config/opencode/opencode.jsonc — A2-auto (prepend + controller)
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        // … the canonical setup (fixture) with these overrides:
        "monolith": { "position": "prepend" },
        "cache": {
          "ttl": "auto",
          "auto": {
            "minRequests": 3,
            "maxSwitches": 2,
            "writePremium5m": 1.25,
            "writePremium1h": 2.0,
            "readDiscount": 0.1
          }
        }
      }
    }
  ]
}
```

**Rollout gate:** do not enable `"auto"` live until the A2-auto vs A2-5m sub-comparison
passes (PLAN §4.7/Appendix J); `main` A/B arms keep pinned `"5m"`/`"1h"`.

## 5. Deny audit log (P1-4)

**What changes:** every deny is appended to a JSONL file. The default is `""` = off — no
file is created and no write is attempted. Add the group to the canonical setup:

```jsonc
// ~/.config/opencode/opencode.jsonc — canonical setup plus the deny audit
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "~/.local/share/opencode-mandator/plugin-package",
      "options": {
        // … the canonical setup (fixture) with this audit override:
        "audit": { "path": "~/.local/share/opencode/mandator-audit.jsonl" }
      }
    }
  ]
}
```

Each deny appends exactly one line —

```json
{"ts":"2026-12-10T14:00:00.000Z","sid":"ses_abc","tool":"edit","rule":"skill-gate","detail":{},"pluginVersion":"0.1.0","monolithVersion":"2"}
```

— with the schema and stable rule ids specified in [`RULES.md` §7](RULES.md). No prompt
text, tool arguments, file contents, env vars, secrets, or input paths are logged. The
append is fire-and-forget and fail-open: an unwritable path never blocks or changes
enforcement, and an invalid `audit.path` type keeps the audit off with a config problem.
A leading `~` is expanded like every other path option.

**Rotation is external.** The plugin appends forever and ships no rotation code. Rotate
with the operator's own tooling (`logrotate`, a cron `mv`, or a size-managed location) —
or point `audit.path` at a file the host already rotates.
