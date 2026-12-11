#!/usr/bin/env bash
# check-docs-truth.sh — documentation-truth gate (P0-5 acceptance artifact).
#
# Fails (exit 1) when a stale runtime claim is present in — or reintroduced
# into — the scanned docs, installer, plugin package, src comments, or scripts:
#
#   T1 "v2.0.27" outside explicitly allowlisted, DATED historical mentions.
#   T2 "7 groups" / "36 options" / "8 groups" / "36 option values" — superseded
#      option counts. Current truth: 51 options in 12 groups; the monolith keys
#      sit at their A0 defaults; plan targets are labeled as targets
#      (P2 51/12 — P1-1 delivered 44/11, PR-8 45/11, PR-10 46/12, PR-11 51/12).
#   T3 "background: true" as a dispatch policy claim — the background option
#      is retired; subagents run in the background by platform default and the
#      completion evidence is the terminal notification / exit result.
#   T4 `opencode plugin list` presented as activation proof — plugin list is
#      REGISTRATION evidence, not activation proof. Checked on the same line or
#      on an adjacent line (normal prose wrapping).
#   T5 unconditional reload/restart claims — "the reload command does not
#      re-load plugin code", "reload does not replace the ES module",
#      "Applying any option change = restart". Truth (v2.3.2 probes): config-only
#      changes are picked up live with Maps surviving; module edits re-import
#      live with Maps cleared; package entry remove/re-add uses the cached
#      module; restart = fresh module + empty Maps.
#   T6 the adb hyphen→underscore claim — the live flat names of a server
#      configured `adb-mcp` are `adb-mcp_<tool>` (hyphen KEPT; v2.3.2 live
#      probe + official docs); "adb_mcp_*" / prefix "adb_mcp_" as flat-name
#      claims are stale (the canonical adb_mcp prefix does not match).
#
# Scope: README.md, docs/*.md, install.sh, plugin-package/*.ts, src/*.ts,
#        scripts/*.sh (this script is NOT scanned — it contains the patterns
#        themselves). tests/** and tests/fixtures/** are out of scope: tests
#        legitimately exercise retired dispatch inputs.
#
# Allowlist: ALLOW below — one entry per (file, pattern id), anchored to the
# exact historical line, probe line, or corrective phrasing; never a current
# claim. A matching phrase in another file or for another pattern does not
# suppress a finding.
#
# Hermetic: reads only tracked files in this repo; no network, no opencode
# runtime, no DB, no side effects. Runnable in CI as:
#   bash scripts/check-docs-truth.sh
# Exit codes: 0 = clean; 1 = findings (printed); 2 = usage/scan error.
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# --- scan scope ---------------------------------------------------------------
FILES=()
while IFS= read -r f; do
  [[ -n "$f" ]] && FILES+=("$f")
done < <(
  cd "$REPO_DIR" || exit 1
  for f in README.md install.sh docs/*.md plugin-package/*.ts src/*.ts scripts/*.sh; do
    [[ -e "$f" ]] || continue
    [[ "$f" == "scripts/check-docs-truth.sh" ]] && continue
    echo "$f"
  done
)

# Declared required scope: a missing scoped file would silently shrink the scan,
# so it is a scan error (exit 2), not a pass. Update this list deliberately when
# the scope genuinely changes.
REQUIRED=(
  README.md
  install.sh
  docs/BACKLOG.md
  docs/BRIEFS.md
  docs/CONFIG-EXAMPLES.md
  docs/RULES.md
  plugin-package/index.ts
  src/config.ts
  src/defaults.ts
  src/dispatch-policy.ts
  scripts/probe-options.sh
  scripts/probe-reload.sh
  scripts/probe-tool-names.sh
)
for req in "${REQUIRED[@]}"; do
  found=0
  for f in "${FILES[@]}"; do
    [[ "$f" == "$req" ]] && { found=1; break; }
  done
  if [[ $found -eq 0 ]]; then
    echo "ERROR: required scoped file is missing: $req (the scan would silently shrink; restore the file or update REQUIRED deliberately)" >&2
    exit 2
  fi
done
if [[ ${#FILES[@]} -eq 0 ]]; then
  echo "ERROR: no files to scan (run from the repo)" >&2
  exit 2
fi

echo "[check-docs-truth] scope (${#FILES[@]}): ${FILES[*]}"

# --- allowlist: (file, pattern id) → exact line / phrase ----------------------
# Entry format: <file>|~|<pattern-id>|~|<ERE matched against that line (or the
# normalized T4 window)>. Every entry is scoped to ONE file and ONE pattern, so
# a legitimate phrase cannot mask a stale claim of another kind on the same line.
ALLOW=(
  # T1: the four genuinely historical/superseded v2.0.27 rows, anchored to the
  # exact line. A current claim with any date does NOT match these anchors.
  'README.md|~|T1-v2.0.27|~|^\*\*Live probe verdict \(historical — OpenCode v2\.0\.27, observed [0-9]{4}-[0-9]{2}-[0-9]{2}\): SYMLINK MODE$'
  'docs/RULES.md|~|T1-v2.0.27|~|^\| Superseded \| — \| v2\.0\.27 \([0-9]{4}-[0-9]{2}-[0-9]{2} session-DB inspection\) \| historical; every claim anchored to it was re-verified on v2\.3\.2 or retired \|$'
  'docs/RULES.md|~|T1-v2.0.27|~|^sqlite; originally inspected on v2\.0\.27 [0-9]{4}-[0-9]{2}-[0-9]{2}, tool-part names re-observed live$'
  'src/dispatch-policy.ts|~|T1-v2.0.27|~|^// inspected against v2\.0\.27 [0-9]{4}-[0-9]{2}-[0-9]{2}, re-verified or retired\):$'
  # T6: PR-3's frozen probe log line (exact line in scripts/probe-tool-names.sh;
  # its PASS branch asserts the observed flat spelling — probe code, not a claim).
  "scripts/probe-tool-names.sh|~|T6a-adb-flatname|~|^  log \"canonical gates\\.mcpRequirements prefix 'adb_mcp' MATCHES the observed flat name — no config change needed \\(plan P0-3 branch: 'adb_mcp_\\*'\\)\"$"
  # T4: corrective phrasings that teach `plugin list` ≠ activation.
  'README.md|~|T4-plugin-list|~|(NOT|not) activation proof'
  'README.md|~|T4-plugin-list|~|activation is proven by a gated-call deny'
  'install.sh|~|T4-plugin-list|~|(NOT|not) activation proof'
  'docs/RULES.md|~|T4-plugin-list|~|behavioral double-injection is the activation evidence, the list rows only the'
)
is_allowed() {
  local file="$1" pid="$2" text="$3" entry afile apid are rest
  for entry in "${ALLOW[@]}"; do
    afile="${entry%%|~|*}"
    rest="${entry#*|~|}"
    apid="${rest%%|~|*}"
    are="${rest#*|~|}"
    [[ "$file" == "$afile" && "$pid" == "$apid" ]] || continue
    # shellcheck disable=SC2254
    [[ "$text" =~ $are ]] && return 0
  done
  return 1
}

# --- pattern table -------------------------------------------------------------
# Each entry: "<id>|<ERE pattern>". T4 is a two-line window (see below).
PATTERNS=(
  'T1-v2.0.27|v2\.0\.27'
  'T2-7-groups|7 groups'
  'T2-8-groups|8 groups'
  'T2-36-options|36 options'
  'T2-36-option-values|36 option values'
  'T3-background-true|background:[[:space:]]*true'
  'T5a-reload-no-code|does not re-load plugin code'
  'T5b-reload-no-module|does not replace the ES module'
  'T5c-option-change-equals-restart|[Aa]pplying any option change'
  'T6a-adb-flatname|adb_mcp_\*'
  'T6b-adb-prefix-claim|prefix "adb_mcp_"'
)

FINDINGS=()
record() { FINDINGS+=("$1"); }

for file in "${FILES[@]}"; do
  # Single-line patterns (PATTERNS): "<id>|<ERE pattern>".
  for entry in "${PATTERNS[@]}"; do
    pid="${entry%%|*}"
    re="${entry#*|}"
    while IFS= read -r match; do
      [[ -z "$match" ]] && continue
      lineno="${match%%:*}"
      line="${match#*:}"
      is_allowed "$file" "$pid" "$line" && continue
      record "$(basename "$file"):$lineno: $line"
    done < <(grep -nE -- "$re" "$file" 2>/dev/null || true)
  done

  # T4 (two-line window): `plugin list` with proof/activation wording on the
  # same line OR on an adjacent line (normal prose wrapping). The window is the
  # candidate line plus one neighbour, whitespace-normalized.
  mapfile -t LINES < "$file"
  n=${#LINES[@]}
  for ((i = 0; i < n; i++)); do
    [[ "${LINES[i]}" == *"plugin list"* ]] || continue
    hit=0
    for j in $((i - 1)) "$i"; do
      [[ $j -lt 0 ]] && continue
      window="${LINES[j]} ${LINES[j + 1]:-}"
      if [[ "$window" =~ plugin\ list ]] && [[ "$window" =~ ([Pp]roves|[Pp]roof|[Aa]ctivat) ]]; then
        is_allowed "$file" "T4-plugin-list" "$window" || hit=1
      fi
    done
    [[ $hit -eq 1 ]] && record "$(basename "$file"):$((i + 1)): [T4 plugin-list-as-activation] ${LINES[i]}"
  done
done

# --- verdict -------------------------------------------------------------------
if [[ ${#FINDINGS[@]} -eq 0 ]]; then
  echo "[check-docs-truth] PASS — ${#FILES[@]} file(s) scanned; no stale runtime claims (allowlist: ${#ALLOW[@]} regex(es))."
  exit 0
fi

echo "[check-docs-truth] FAIL — ${#FINDINGS[@]} stale runtime claim(s) found:" >&2
for f in "${FINDINGS[@]}"; do
  echo "  $f" >&2
done
echo "Fix the claim or (only for a genuinely historical, DATED mention) extend ALLOW in scripts/check-docs-truth.sh." >&2
exit 1
