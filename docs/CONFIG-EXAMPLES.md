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
          "memoryMandatePattern": "(MEMORY\\.md|memory/(topics|projects)|global memory)"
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
  why the canonical setup spells out all 36 values.
- `gates.argumentRules` locks exact tool arguments with strict equality (no coercion,
  no substring) before any session gate; the canonical CloakBrowser rule requires
  `humanize: true` and `human_preset: "careful"`. Invalid rules fail closed (the named
  tools CONFIG-ERROR; a non-array value denies every call), and the deny never echoes
  the received value.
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
