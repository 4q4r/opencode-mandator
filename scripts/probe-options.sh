#!/usr/bin/env bash
# scripts/probe-options.sh — Flexibility Phase 1 live options probe (design §D.4;
# a script, NOT a unit test — it asserts runtime facts bun cannot see).
#
# WHAT IT PROVES: an option set in opencode.json actually reaches the plugin in a fresh
# opencode process loaded through the PACKAGE layout (plugin-package/), and an INVALID
# SHAPING OPTION surfaces live on the PRESENTATION path. The fixture config sets
# `gates.tools` to a non-array marker string; the plugin records the config problem and
# pushes the system text
#   dispatch-policy config problems: gates.tools must be an array of non-empty strings
#   (got "<MARKER>"); ...
# into every model request (session.context hook). The mock provider captures the full
# request bodies; the probe greps them for the problems line naming the option path and
# the per-run marker.
#
# CHOICE OF SIGNAL (v2.3.2, live-verified): the OLD expectation — an invalid shaping
# option yields a CONFIG-ERROR deny — is FALSE after the opt-in flip: a broken SHAPING
# option makes the broken group's fail-closed scope EMPTY (DEFAULTS is all-off), so no
# guard position exists to fire the deny; the guard is inert and the problem surfaces
# loudly through CONFIG_PROBLEMS on the presentation path (src/dispatch-policy.ts
# session.context hook). The alternative signal (a CONFIG-ERROR deny at a guard
# position after a scripted compliance loop) applies to SUB-option breakage inside a
# configured group, not to the shaping option itself — so this probe asserts the
# presentation-path signal, and ALSO records the honest negative: the formerly-gated
# `shell` call now EXECUTES (no deny) while the problem text is being presented.
#
# HERMETICITY: the probe redirects HOME to a throwaway fixture home (the LIVE install is
# untouched end to end — no file-discovered plugin, no live config, no live DB, no live
# model quota, no managed service — every opencode process runs with `env -i` and
# `--standalone`) and points the provider at a LOCAL mock server (probe-mock-server.ts on
# 127.0.0.1, chat-completions). This is deliberate: verified empirically on this machine
# (v2.2.5, 2026-11-07), a standalone opencode process does NOT apply the config/env
# proxy for provider calls, so every real provider is unreachable (geo/quota errors) —
# the mock removes the network from the equation entirely.
#
# NOTES (env claims, split by live verification on v2.3.2 via `opencode debug paths`):
#   - HOME redirect: WORKS (redirects config, data, cache, state in one move) — the
#     mechanism this probe uses.
#   - OPENCODE_CONFIG_DIR: WORKS on v2.3.2 (redirects the config root only).
#   - XDG_CONFIG_HOME / XDG_DATA_HOME: WORK on v2.3.2 (config → $XDG_CONFIG_HOME/opencode,
#     data/db → $XDG_DATA_HOME/opencode).
#   - OPENCODE_CONFIG: NO observed effect on v2.3.2 (debug paths unchanged) — remains
#     unverified for any other role; do not claim it works.
#   - `env -i` stays: a stray OPENCODE_* from the parent session leaks the live config
#     into the fixture (observed live, v2.2.5).
#   - A project-level opencode.json plugins entry registers the package entry, and a
#     file-discovered plugin + array entry for the same id are BOTH registered
#     (double-load hazard — design §D.1); the fixture avoids the discovered file entirely
#     via the redirected HOME.
#   - Non-standalone opencode commands try to bind the managed-service port and collide
#     with the live service — keep `--standalone` on every probe process.
#   - Retried 3x: a probe immediately after process start can race the plugin scan
#     (observed live 2026-10-14, same pattern as install.sh).
#
# Usage: scripts/probe-options.sh [--keep]   (--keep preserves the fixture dir)
# Env:   OPENCODE_BIN (default: opencode), MOCK_PORT (default: ephemeral)
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_DIR="${REPO_DIR}/plugin-package"
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"
SCRATCH_ROOT="${SCRATCH_ROOT:-/tmp/opencode/mandator-probes}"
KEEP=0
[[ "${1:-}" == "--keep" ]] && KEEP=1

log() { echo "[probe-options] $*"; }
die() { echo "ERROR: $*" >&2; exit 1; }

command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "'${OPENCODE_BIN}' CLI not found"
command -v bun >/dev/null 2>&1 || die "'bun' not found (needed for the local mock provider)"
[[ -d "$PACKAGE_DIR" ]] || die "package layout missing: $PACKAGE_DIR"

VERSION="$(opencode --version 2>/dev/null || true)"
log "runtime: ${VERSION:-<opencode --version failed>}"
[[ -n "$VERSION" ]] || die "opencode --version produced no output"

# Fail fast on fixture creation (historical bug: a missing scratch parent made mktemp
# fail and the probe continued with an EMPTY path — mkdir then escaped the scratch tree).
mkdir -p "$SCRATCH_ROOT" 2>/dev/null || die "cannot create scratch root: $SCRATCH_ROOT"
FIXTURE="$(mktemp -d "${SCRATCH_ROOT}/probe-options.XXXXXX")"
[[ -n "$FIXTURE" && -d "$FIXTURE" ]] || die "mktemp failed to create the fixture dir under $SCRATCH_ROOT"
[[ "$FIXTURE" == /tmp/opencode/* ]] || die "refusing to work outside /tmp/opencode: $FIXTURE"

MOCK_PID=""
cleanup() {
  if [[ -n "$MOCK_PID" ]]; then
    kill "$MOCK_PID" 2>/dev/null
    wait "$MOCK_PID" 2>/dev/null
  fi
  if [[ $KEEP -eq 1 ]]; then
    log "--keep: fixture preserved at $FIXTURE"
  else
    rm -rf "$FIXTURE"
  fi
}
trap cleanup EXIT

MARKER="probe-opts-$(date +%s)-$$_not-an-array"

# --- start the local mock provider (request bodies captured for evidence) ---
export MOCK_LOG="$FIXTURE/mock-requests.log"
export MOCK_LOG_BODY="$FIXTURE/mock-bodies.log"
unset MOCK_TOOL_PICK_REGEX MOCK_EXECUTE_CODE
bun "$REPO_DIR/scripts/probe-mock-server.ts" > "$FIXTURE/mock.out" 2> "$FIXTURE/mock.err" &
MOCK_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  grep -q PROBE_MOCK_PORT "$FIXTURE/mock.out" 2>/dev/null && break
  sleep 0.5
done
MOCK_PORT="$(grep -oE 'PROBE_MOCK_PORT=[0-9]+' "$FIXTURE/mock.out" 2>/dev/null | cut -d= -f2)"
if [[ -z "$MOCK_PORT" ]]; then
  cat "$FIXTURE/mock.err" >&2
  die "mock provider did not report a port"
fi
log "mock provider listening on 127.0.0.1:${MOCK_PORT} (pid ${MOCK_PID})"

# --- fixture home: global config = package entry with marker options + mock provider ---
mkdir -p "$FIXTURE/home/.config/opencode" "$FIXTURE/home/.local/share/opencode" "$FIXTURE/project"
cat > "$FIXTURE/home/.config/opencode/opencode.json" <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "model": "probe-mock/probe-model",
  "providers": {
    "probe-mock": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:${MOCK_PORT}/v1", "apiKey": "probe-mock" },
      "models": { "probe-model": { "name": "Probe Model" } }
    }
  },
  "plugins": [
    { "package": "${PACKAGE_DIR}", "options": { "gates": { "tools": "${MARKER}" } } }
  ]
}
EOF

# --- one probe attempt: fresh standalone process, sanitized env, auto-approved permissions ---
probe_once() {
  (
    cd "$FIXTURE/project"
    env -i HOME="$FIXTURE/home" PATH="$PATH" TERM=xterm \
      timeout 180 "$OPENCODE_BIN" run --standalone --auto \
      "Use the shell tool to run exactly: echo probe-options-ok. Then report the exact tool result you received, verbatim." \
      > "$FIXTURE/run.log" 2>&1
  )
}

check_evidence() {
  # Signal under test (presentation path): the config-problems system text naming the
  # option path + the marker, captured in the request body the provider received.
  # The body is one JSON line, so the marker's quotes arrive escaped (\"...) — strip
  # backslashes first, then grep the plain text.
  if tr -d '\\' < "$FIXTURE/mock-bodies.log" 2>/dev/null | \
     grep -q "dispatch-policy config problems: gates.tools must be an array of non-empty strings (got \"${MARKER}\")"; then
    log "evidence: config-problems system text naming gates.tools + marker found in the captured request body"
  else
    log "evidence: config-problems line NOT found in captured request bodies"
    return 1
  fi
  # Honest negative (the replaced false expectation): the formerly-gated shell call
  # EXECUTES — the broken shaping option makes the guard inert, it does not deny.
  if grep -q "probe-options-ok" "$FIXTURE/run.log" 2>/dev/null; then
    log "evidence: shell call executed (no CONFIG-ERROR deny — replaced expectation confirmed false)"
  else
    log "evidence: shell result not observed in run.log"
    return 1
  fi
  return 0
}

ATTEMPT=1
PASS=0
while [[ $ATTEMPT -le 3 ]]; do
  log "attempt $ATTEMPT/3: fresh opencode process (standalone, mock provider, fixture config)"
  probe_once
  if check_evidence; then
    PASS=1
    break
  fi
  log "attempt $ATTEMPT: signal not observed — retrying"
  ATTEMPT=$((ATTEMPT + 1))
  [[ $ATTEMPT -le 3 ]] && sleep 2
done

if [[ $PASS -eq 1 ]]; then
  log "PASS — the option reached the plugin in a fresh process: invalid gates.tools ⇒ config-problems system text in the request body (presentation path), shell call executes (no deny)"
  log "runtime: ${VERSION}"
  echo "captured problems line (JSON-escaping stripped, first 300 chars):"
  tr -d '\\' < "$FIXTURE/mock-bodies.log" 2>/dev/null | grep -m1 -o 'dispatch-policy config problems: .\{0,300\}' || true
  echo
  exit 0
fi

KEEP=1
die "FAIL — config-problems signal ${MARKER} not observed after 3 attempts; inspect $FIXTURE (run.log, mock-bodies.log, mock.err, mock.out)"
