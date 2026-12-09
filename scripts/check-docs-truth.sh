#!/usr/bin/env bash
# check-docs-truth.sh — documentation-truth gate (P0-5 acceptance artifact).
#
# Fails (exit 1) when a stale runtime claim is present in — or reintroduced
# into — the scanned docs, installer, plugin package, src comments, or scripts:
#
#   T1 "v2.0.27" outside explicitly allowlisted, DATED historical mentions.
#   T2 "7 groups" (covers "36 options in 7 groups") — the superseded option
#      count. Current truth: 34 options in 8 groups; plan targets are labeled
#      as targets (P0 36/8, P1 51/11, P2 51/11).
#   T3 "background: true" as a dispatch policy claim — the background option
#      is retired; subagents run in the background by platform default and the
#      completion evidence is the terminal notification / exit result.
#   T4 `opencode plugin list` presented as activation proof — plugin list is
#      REGISTRATION evidence, not activation proof.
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
# Allowlist: ALLOW below — add an entry ONLY for a genuinely historical,
# DATED mention or an explicit corrective phrasing ("not activation proof"),
# never for a current claim. Each allowlist regex must stay narrow.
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
if [[ ${#FILES[@]} -eq 0 ]]; then
  echo "ERROR: no files to scan (run from the repo)" >&2
  exit 2
fi

# --- allowlist (dated historical mentions + corrective phrasings only) --------
ALLOW=(
  'v2\.0\.27[^|]*[0-9]{4}-[0-9]{2}-[0-9]{2}'     # dated historical v2.0.27 mention (version, then date)
  'originally inspected against v2\.0\.27'       # src comment: provenance of the re-verified facts
  '(NOT|not) activation proof'                   # corrective phrasing (registration ≠ activation)
  '≠ activation'                                 # ditto, symbol form
  'MATCHES the observed flat name'               # probe-tool-names.sh internal conditional log branch
  #                                               (PR-3's probe; its PASS line asserts the observed
  #                                                spelling — probe code, not a docs claim; PR-3 is frozen)
)
is_allowed() {
  local line="$1" re
  for re in "${ALLOW[@]}"; do
    # shellcheck disable=SC2254
    [[ "$line" =~ $re ]] && return 0
  done
  return 1
}

# --- pattern table -------------------------------------------------------------
# Each entry: "<id>|<ERE pattern>". T4 is two-stage (see below).
PATTERNS=(
  'T1-v2.0.27|v2\.0\.27'
  'T2-7-groups|7 groups'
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
  while IFS= read -r match; do
    [[ -z "$match" ]] && continue
    lineno="${match%%:*}"
    line="${match#*:}"
    is_allowed "$line" && continue
    record "$(basename "$file"):$lineno: $line"
  done < <(grep -nE 'v2\.0\.27|7 groups|background:[[:space:]]*true|does not re-load plugin code|does not replace the ES module|[Aa]pplying any option change|adb_mcp_\*|prefix "adb_mcp_"' "$file" 2>/dev/null || true)

  # T4 (two-stage): `plugin list` on a line that also asserts proof/activation.
  while IFS= read -r match; do
    [[ -z "$match" ]] && continue
    lineno="${match%%:*}"
    line="${match#*:}"
    is_allowed "$line" && continue
    if [[ "$line" =~ (proves|proof|activat) ]]; then
      record "$(basename "$file"):$lineno: [T4 plugin-list-as-activation] $line"
    fi
  done < <(grep -nE 'plugin list' "$file" 2>/dev/null || true)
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
