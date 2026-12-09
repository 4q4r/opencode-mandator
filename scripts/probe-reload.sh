#!/usr/bin/env bash
# scripts/probe-reload.sh — P0-4 live probe: which deployment mutation changes the
# BEHAVIOR of a running opencode server (no restart), and whether the dispatch-policy
# plugin's per-session compliance Maps survive each mutation. Runs entirely against
# the INSTALLED opencode binary with hermetic fixtures.
#
# THE THREE CASES (each in its own fixture + mock + `opencode serve` instance, so the
# cases cannot contaminate each other; the plugin package is COPIED into the fixture so
# module edits never touch the repo):
#   1. config-only option change  — edit the fixture opencode.json plugins options
#      (primer marker A → B) while the server runs.
#   2. module edit                — edit the fixture copy of src/dispatch-policy.ts
#      (the hardcoded "dispatch-policy config problems: " prefix → "dispatch-policy
#      MODULE-EDITED problems: ") while the server runs.
#   3. package re-import          — remove the plugins entry from the fixture config
#      (run one session inside the removed window), then re-add it (primer marker R).
#
# OBSERVABLES per case:
#   - CONFIG-level marker: the primer text (a plugin option) in the request system
#     message the mock provider captures (probe-mock-comply.ts logs request bodies).
#   - MODULE-level marker: the config-problems prefix string (hardcoded in the module,
#     surfaced as a system part via a standing unknown-key option problem).
#   - MAPS state: a scripted compliance session (skill load + memory read + gated shell
#     call passes) is CONTINUED after the mutation — the gated shell call passing means
#     the compliance Maps survived; a deny means they were cleared.
#   - Gate liveness: a fresh zero-state session must still get the gate deny.
#
# VERIFIED-LIVE EXPECTATIONS this probe asserts (v2.3.2; every fact below was observed
# live in the design experiments — the probe re-proves them on every run):
#   1. config-only change: picked up LIVE (new primer in requests, no restart); the
#      compliance Maps SURVIVE (the same session keeps passing); fresh sessions still
#      get the gate deny. The plugin re-resolves options without re-importing the module.
#   2. module edit: picked up LIVE (module re-import — the module-level prefix string
#      changes in requests, no restart); the compliance Maps are CLEARED (the previously
#      compliant session is denied again).
#   3. package re-import (config-entry cycle): during the removed window the plugin is
#      UNLOADED (no primer, no problems line; the gated call passes with no gate);
#      after re-adding, the plugin re-registers from the CACHED module — the module
#      prefix is UNCHANGED (no re-import), the re-added options are live, and the
#      compliance Maps SURVIVE.
# A restart (fresh process) always yields a fresh module and empty Maps — that is the
# baseline every other probe in this repo exercises with `run --standalone`.
#
# HERMETICITY: fixture HOME + env -i per opencode process (the LIVE install is untouched
# — no live config, no live DB, no managed service; `opencode serve` binds an explicit
# random 127.0.0.1 port and every `opencode run` connects with --server; the fixture
# config is JSON-validated BEFORE the server starts, and every case asserts the mock
# actually served the provider traffic — an invalid config makes opencode fall back to a
# REAL network provider, which would silently void the probe). The mock provider
# (probe-mock-comply.ts) is local and deterministic. Scratch under /tmp/opencode only;
# the server and the mock are killed by exact PID in cleanup.
#
# Usage: scripts/probe-reload.sh [--keep]   (--keep preserves the fixture dirs)
# Env:   OPENCODE_BIN (default: opencode)
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOCK_TS="${REPO_DIR}/scripts/probe-mock-comply.ts"
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"
SCRATCH_ROOT="${SCRATCH_ROOT:-/tmp/opencode/mandator-probes}"
KEEP=0
[[ "${1:-}" == "--keep" ]] && KEEP=1

log() { echo "[probe-reload] $*"; }
die() { echo "ERROR: $*" >&2; exit 1; }

command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "'${OPENCODE_BIN}' CLI not found"
command -v bun >/dev/null 2>&1 || die "'bun' not found (needed for the mock provider)"
[[ -f "$MOCK_TS" ]] || die "mock provider missing: $MOCK_TS"

VERSION="$(opencode --version 2>/dev/null || true)"
log "runtime: ${VERSION:-<opencode --version failed>}"
[[ -n "$VERSION" ]] || die "opencode --version produced no output"

# Fail fast on fixture creation (same hardening as the other probes).
mkdir -p "$SCRATCH_ROOT" 2>/dev/null || die "cannot create scratch root: $SCRATCH_ROOT"
ROOT="$(mktemp -d "${SCRATCH_ROOT}/probe-reload.XXXXXX")"
[[ -n "$ROOT" && -d "$ROOT" ]] || die "mktemp failed to create the fixture dir under $SCRATCH_ROOT"
[[ "$ROOT" == /tmp/opencode/* ]] || die "refusing to work outside /tmp/opencode: $ROOT"

PIDS=()
cleanup() {
  for pid in "${PIDS[@]+${PIDS[@]}}"; do
    kill "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
  done
  if [[ $KEEP -eq 1 ]]; then
    log "--keep: fixtures preserved under $ROOT"
  else
    rm -rf "$ROOT"
  fi
}
trap cleanup EXIT

json_ok() {
  bun -e 'try { JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); } catch (e) { console.error("invalid JSON: " + e.message); process.exit(1) }' -- "$1" 2>/dev/null
}

# Bodies-log line count BEFORE the next run — new lines are that run's requests.
BODY_LINES_BEFORE=0
snapshot_bodies() {
  BODY_LINES_BEFORE=0
  if [[ -f "$CASE_DIR/mock-bodies.log" ]]; then
    BODY_LINES_BEFORE="$(wc -l < "$CASE_DIR/mock-bodies.log")"
  fi
}
new_bodies() { tail -n "+$((BODY_LINES_BEFORE + 1))" "$CASE_DIR/mock-bodies.log" 2>/dev/null; }

CASE_DIR=""
CASE_NAME=""
RESULTS=()

run_case() {
  CASE_NAME="$1" # 1-config | 2-module | 3-reimport
  CASE_DIR="$ROOT/$CASE_NAME"
  mkdir -p "$CASE_DIR/home/.config/opencode/skills/probe-skill-a" \
    "$CASE_DIR/home/.local/share/opencode" "$CASE_DIR/project"
  cat > "$CASE_DIR/home/.config/opencode/skills/probe-skill-a/SKILL.md" <<'EOF'
---
name: probe-skill-a
description: Fixture skill for the reload probe.
---
# probe-skill-a
Fixture skill content.
EOF
  echo "fixture memory index" > "$CASE_DIR/home/.config/opencode/MEMORY.md"

  # Scratch copy of the plugin package (module edits NEVER touch the repo).
  mkdir -p "$CASE_DIR/pkg"
  cp -r "$REPO_DIR/plugin-package" "$CASE_DIR/pkg/plugin-package"
  cp -r "$REPO_DIR/src" "$CASE_DIR/pkg/src"

  export MOCK_LOG="$CASE_DIR/mock-requests.log"
  export MOCK_LOG_BODY="$CASE_DIR/mock-bodies.log"
  export MOCK_SKILL_ID="probe-skill-a"
  export MOCK_MEMORY_PATH="~/.config/opencode/MEMORY.md"
  bun "$MOCK_TS" > "$CASE_DIR/mock.out" 2> "$CASE_DIR/mock.err" &
  local mock_pid=$!
  PIDS+=("$mock_pid")
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    grep -q PROBE_MOCK_PORT "$CASE_DIR/mock.out" 2>/dev/null && break
    sleep 0.5
  done
  local mock_port
  mock_port="$(grep -oE 'PROBE_MOCK_PORT=[0-9]+' "$CASE_DIR/mock.out" 2>/dev/null | cut -d= -f2)"
  [[ -n "$mock_port" ]] || { log "[$CASE_NAME] mock provider did not report a port"; return 1; }

  write_config() {
    local primer="$1" with_plugin="$2" block
    if [[ "$with_plugin" == "yes" ]]; then
      block="\"plugins\": [{ \"package\": \"${CASE_DIR}/pkg/plugin-package\", \"options\": {
        \"gates\": { \"tools\": [\"shell\"], \"readTargets\": [{ \"key\": \"memory\", \"suffix\": \".config/opencode/MEMORY.md\" }] },
        \"skills\": { \"mandatory\": [\"probe-skill-a\"] },
        \"messages\": { \"gateMissing\": \"RELOAD-GATE-DENY: missing {missing}\" },
        \"primer\": { \"mode\": \"replace\", \"text\": \"${primer}\" },
        \"zzzUnknownProbeKey\": 42
      } }]"
    else
      block="\"plugins\": []"
    fi
    cat > "$CASE_DIR/home/.config/opencode/opencode.json" <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "model": "probe-mock/probe-model",
  "providers": {
    "probe-mock": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:${mock_port}/v1", "apiKey": "probe-mock" },
      "models": { "probe-model": { "name": "Probe Model" } }
    }
  },
  ${block}
}
EOF
    json_ok "$CASE_DIR/home/.config/opencode/opencode.json" || { log "[$CASE_NAME] fixture config is INVALID JSON"; return 1; }
  }

  write_config "PRIMER-A" yes || return 1

  # Random port + bind check; retry on collision.
  local server_pid="" server_port="" bound=0 attempt
  for attempt in 1 2 3 4 5; do
    server_port=$((20000 + RANDOM % 10000))
    (cd "$CASE_DIR/project" && exec env -i HOME="$CASE_DIR/home" PATH="$PATH" TERM=xterm OPENCODE_PASSWORD=probe-pass \
      "$OPENCODE_BIN" serve --hostname 127.0.0.1 --port "$server_port" > "$CASE_DIR/serve.log" 2>&1) &
    server_pid=$!
    for _ in $(seq 1 20); do
      (exec 3<>"/dev/tcp/127.0.0.1/$server_port") 2>/dev/null && { exec 3>&-; bound=1; break; }
      kill -0 "$server_pid" 2>/dev/null || break
      sleep 0.5
    done
    [[ $bound -eq 1 ]] && break
    kill "$server_pid" 2>/dev/null
    wait "$server_pid" 2>/dev/null
    server_pid=""
  done
  if [[ -z "$server_pid" || $bound -ne 1 ]]; then
    log "[$CASE_NAME] FATAL: server did not bind any port; serve.log tail:"
    tail -5 "$CASE_DIR/serve.log" 2>/dev/null
    return 1
  fi
  PIDS+=("$server_pid")

  run_opencode() {
    local outfile="$1" prompt="$2" session_id="${3:-}"
    if [[ -n "$session_id" ]]; then
      (cd "$CASE_DIR/project" && env -i HOME="$CASE_DIR/home" PATH="$PATH" TERM=xterm OPENCODE_PASSWORD=probe-pass \
        timeout 120 "$OPENCODE_BIN" run --server "http://127.0.0.1:${server_port}" \
        --session "$session_id" --auto --format json "$prompt" > "$outfile" 2>&1)
    else
      (cd "$CASE_DIR/project" && env -i HOME="$CASE_DIR/home" PATH="$PATH" TERM=xterm OPENCODE_PASSWORD=probe-pass \
        timeout 120 "$OPENCODE_BIN" run --server "http://127.0.0.1:${server_port}" \
        --auto --format json "$prompt" > "$outfile" 2>&1)
    fi
  }

  local mock_lines_before
  # RUN 1 — scripted compliance (skill load + memory read + gated shell call).
  log "[$CASE_NAME] run 1: scripted compliance session (skill + memory read + gated shell call)"
  snapshot_bodies
  mock_lines_before="$BODY_LINES_BEFORE"
  run_opencode "$CASE_DIR/run1.json" "PROBE-COMPLY follow the script."
  local s1
  s1="$(grep -o '"sessionID":"ses_[A-Za-z0-9]*"' "$CASE_DIR/run1.json" 2>/dev/null | head -1 | cut -d'"' -f4)"
  [[ -n "$s1" ]] || { log "[$CASE_NAME] FATAL: compliance run produced no session"; return 1; }
  grep -q 'TOOL RESULT: PROBE-RELOAD-OK' "$CASE_DIR/run1.json" || { log "[$CASE_NAME] FATAL: compliance run did not pass the gated shell call"; return 1; }
  # Hermeticity: the mock must have served this run's provider traffic.
  local served=0
  if [[ -f "$CASE_DIR/mock-requests.log" ]]; then
    served="$(wc -l < "$CASE_DIR/mock-requests.log")"
  fi
  [[ "$served" -gt "$mock_lines_before" ]] || { log "[$CASE_NAME] FATAL: mock saw no traffic — the fixture leaked to a real provider"; return 1; }
  grep -q 'PRIMER-A' <(new_bodies) || { log "[$CASE_NAME] FATAL: initial primer marker absent from run 1 requests"; return 1; }
  log "[$CASE_NAME] run 1 OK (session $s1, compliant, mock-served, PRIMER-A live)"

  # ---- the case-specific mutation + observations ----
  local obs_marker obs_shell_pass verdict_cfg verdict_maps
  if [[ "$CASE_NAME" == "1-config" ]]; then
    log "[$CASE_NAME] MUTATION: config-only option change (PRIMER-A -> PRIMER-B)"
    write_config "PRIMER-B" yes || return 1
    sleep 6
    snapshot_bodies
    run_opencode "$CASE_DIR/run2.json" "PROBE-SHELL run the shell tool again." "$s1"
    obs_marker="$(new_bodies | grep -c 'PRIMER-B' || true)"
    verdict_cfg="picked-up-live"
    [[ "$obs_marker" -ge 1 ]] || verdict_cfg="NOT-picked-up"
    if grep -q 'TOOL RESULT: PROBE-RELOAD-OK' "$CASE_DIR/run2.json"; then verdict_maps="survived"
    elif grep -q 'RELOAD-GATE-DENY' "$CASE_DIR/run2.json"; then verdict_maps="cleared"
    else verdict_maps="inconclusive"; fi
    log "[$CASE_NAME] continuation: new-primer-in-requests=${obs_marker} shell=${verdict_maps}"
    snapshot_bodies
    run_opencode "$CASE_DIR/run3.json" "PROBE-SHELL run the shell tool."
    local fresh_denied
    fresh_denied="$(grep -c 'RELOAD-GATE-DENY' "$CASE_DIR/run3.json" || true)"
    log "[$CASE_NAME] fresh zero-state session: gate-deny=${fresh_denied}"
    RESULTS+=("case 1 (config-only option change): config ${verdict_cfg}; Maps ${verdict_maps}; fresh-session gate-deny observed=$(( fresh_denied >= 1 ? 1 : 0 ))")
    [[ "$verdict_cfg" == "picked-up-live" && "$verdict_maps" == "survived" && "$fresh_denied" -ge 1 ]] || return 1

  elif [[ "$CASE_NAME" == "2-module" ]]; then
    log "[$CASE_NAME] MUTATION: module edit (config-problems prefix -> MODULE-EDITED)"
    sed -i 's/dispatch-policy config problems: /dispatch-policy MODULE-EDITED problems: /' \
      "$CASE_DIR/pkg/src/dispatch-policy.ts"
    grep -q 'dispatch-policy MODULE-EDITED problems' "$CASE_DIR/pkg/src/dispatch-policy.ts" \
      || { log "[$CASE_NAME] FATAL: module edit did not apply"; return 1; }
    sleep 6
    snapshot_bodies
    run_opencode "$CASE_DIR/run2.json" "PROBE-SHELL run the shell tool again." "$s1"
    local obs_module
    obs_module="$(new_bodies | grep -c 'dispatch-policy MODULE-EDITED problems' || true)"
    verdict_cfg="module-re-imported-live"
    [[ "$obs_module" -ge 1 ]] || verdict_cfg="NOT-picked-up"
    if grep -q 'TOOL RESULT: PROBE-RELOAD-OK' "$CASE_DIR/run2.json"; then verdict_maps="survived"
    elif grep -q 'RELOAD-GATE-DENY' "$CASE_DIR/run2.json"; then verdict_maps="cleared"
    else verdict_maps="inconclusive"; fi
    log "[$CASE_NAME] continuation: module-marker-in-requests=${obs_module} shell=${verdict_maps}"
    RESULTS+=("case 2 (module edit): ${verdict_cfg}; Maps ${verdict_maps}")
    [[ "$verdict_cfg" == "module-re-imported-live" && "$verdict_maps" == "cleared" ]] || return 1

  elif [[ "$CASE_NAME" == "3-reimport" ]]; then
    log "[$CASE_NAME] MUTATION: package re-import (remove plugins entry -> window session -> re-add as PRIMER-R)"
    write_config "PRIMER-A" no || return 1
    sleep 6
    snapshot_bodies
    run_opencode "$CASE_DIR/run-window.json" "PROBE-SHELL run the shell tool."
    local window_markers window_pass
    window_markers="$(new_bodies | grep -c 'PRIMER-\|dispatch-policy.* problems' || true)"
    window_pass="$(grep -c 'TOOL RESULT: PROBE-RELOAD-OK' "$CASE_DIR/run-window.json" || true)"
    log "[$CASE_NAME] removed window: markers=${window_markers} shell-passed=${window_pass}"
    write_config "PRIMER-R" yes || return 1
    sleep 6
    snapshot_bodies
    run_opencode "$CASE_DIR/run2.json" "PROBE-SHELL run the shell tool again." "$s1"
    local readd_primer readd_module_old
    readd_primer="$(new_bodies | grep -c 'PRIMER-R' || true)"
    readd_module_old="$(new_bodies | grep -c 'dispatch-policy config problems' || true)"
    if grep -q 'TOOL RESULT: PROBE-RELOAD-OK' "$CASE_DIR/run2.json"; then verdict_maps="survived"
    elif grep -q 'RELOAD-GATE-DENY' "$CASE_DIR/run2.json"; then verdict_maps="cleared"
    else verdict_maps="inconclusive"; fi
    log "[$CASE_NAME] re-added: PRIMER-R-in-requests=${readd_primer} old-module-prefix-in-requests=${readd_module_old} shell=${verdict_maps}"
    # Truthful derivation (review S1): in case 3 the fixture module is NEVER edited, so
    # the presence/absence of the old module-level prefix cannot distinguish a fresh
    # import from a cached one — it only proves the plugin is LIVE after the re-add
    # (the prefix string is hardcoded in the module). The real discriminator is Map
    # survival: case 2 proved a module re-import CLEARS the module-level Maps, so Maps
    # surviving the re-add ⇒ the re-add re-registered the CACHED module instance.
    local module_reimported=0
    [[ "$verdict_maps" == "cleared" ]] && module_reimported=1
    RESULTS+=("case 3 (package re-import): window plugin-unloaded=$(( window_markers == 0 ? 1 : 0 )) window-gate-gone=$(( window_pass >= 1 ? 1 : 0 )); re-added config picked-up=$(( readd_primer >= 1 ? 1 : 0 )); module re-imported=${module_reimported} (Maps ${verdict_maps} — a re-import would clear them, cf. case 2; plugin live: old-module-prefix-in-requests=${readd_module_old})")
    [[ "$window_markers" -eq 0 && "$window_pass" -ge 1 && "$readd_primer" -ge 1 && "$readd_module_old" -ge 1 && "$verdict_maps" == "survived" ]] || return 1
  fi
  return 0
}

FAILURES=0
for case in 1-config 2-module 3-reimport; do
  if run_case "$case"; then
    log "[$case] PASS"
  else
    log "[$case] FAIL — see $CASE_DIR (run*.json, mock-bodies.log, serve.log, mock.err)"
    FAILURES=$((FAILURES + 1))
    KEEP=1
  fi
done

log "runtime version : ${VERSION}"
for r in "${RESULTS[@]+${RESULTS[@]}}"; do
  log "RESULT: $r"
done

if [[ $FAILURES -eq 0 ]]; then
  log "PASS — all three reload cases behaved as asserted; live config/DB untouched"
  exit 0
fi
die "FAIL — ${FAILURES} case(s) deviated from the asserted behavior (fixtures preserved)"
