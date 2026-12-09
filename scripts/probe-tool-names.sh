#!/usr/bin/env bash
# scripts/probe-tool-names.sh — P0-3 live probe: the effective flat MCP tool-name
# spelling the dispatch-policy plugin hook sees for an MCP server configured as
# "adb-mcp" on the INSTALLED opencode binary.
#
# WHAT IT PROVES (two independent phases, same fixture pattern):
#   Phase 1 — direct tool exposure ("codemode": false), NO plugin: the mock provider
#   picks the fixture tool out of the request body's tools list and calls it. The flat
#   name is observed in (a) the request body tools list the provider received, (b) the
#   fixture session DB tool part ("name" field), and the end-to-end echo proves the MCP
#   server answered. This pins the runtime naming convention for a hyphenated server id.
#   Phase 2 — Code Mode (server default; the live adb-mcp setup): the plugin is loaded
#   from plugin-package with a PROBE-LOCAL structure trap listing BOTH candidate
#   spellings ("adb-mcp_probe_echo" AND "adb_mcp_probe_echo") in
#   structure.stitchPromptTools. The mock drives the tool through Code Mode's `execute`;
#   the structure deny that fires names the tool the execute.before hook saw. Only the
#   entry matching the REAL flat name can fire — the pair is the synthetic
#   both-spellings documentation required by the plan (probe-local fixture only: the
#   canonical gates.mcpRequirements in tests/fixtures/mandator-setup.json is NOT touched
#   and "adb-mcp" is NOT added to it — that is a separate, evidence-gated follow-up).
#
# WHY THE STITCH TRAP (and not gates.mcpRequirements): the MCP→skill deny needs a fully
# compliant session first (base skill/memory gate precedence), which would turn this
# probe into a multi-round compliance script; the stitch surface fires on the FIRST
# un-gated tool call and its {target} template var carries the effective tool name —
# same hook, same event.tool value, one round.
#
# HERMETICITY: fixture HOME (the LIVE install is untouched end to end — no live config,
# no live DB, no managed service; every opencode process runs with env -i HOME=fixture
# and --standalone), local mock provider on 127.0.0.1, fixture MCP stdio server, fixture
# opencode.json. Scratch under /tmp/opencode only.
#
# Env claims (verified live on v2.3.2 via `opencode debug paths`, see probe-options.sh):
# HOME redirects config+data; OPENCODE_CONFIG_DIR/XDG roots also redirect; OPENCODE_CONFIG
# has no observed effect. `env -i` stays: a stray parent OPENCODE_* would leak the live
# config into the fixture (observed live earlier).
#
# Usage: scripts/probe-tool-names.sh [--keep]   (--keep preserves the fixture dir)
# Env:   OPENCODE_BIN (default: opencode), MOCK_PORT (default: ephemeral)
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_DIR="${REPO_DIR}/plugin-package"
MCP_SERVER_TS="${REPO_DIR}/scripts/probe-mcp-server.ts"
MOCK_SERVER_TS="${REPO_DIR}/scripts/probe-mock-server.ts"
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"
SCRATCH_ROOT="${SCRATCH_ROOT:-/tmp/opencode/mandator-probes}"
KEEP=0
[[ "${1:-}" == "--keep" ]] && KEEP=1

log() { echo "[probe-tool-names] $*"; }
die() { echo "ERROR: $*" >&2; exit 1; }

command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "'${OPENCODE_BIN}' CLI not found"
command -v bun >/dev/null 2>&1 || die "'bun' not found (needed for the mock provider + fixture MCP server)"
[[ -d "$PACKAGE_DIR" ]] || die "package layout missing: $PACKAGE_DIR"
[[ -f "$MCP_SERVER_TS" ]] || die "fixture MCP server missing: $MCP_SERVER_TS"

VERSION="$(opencode --version 2>/dev/null || true)"
log "runtime: ${VERSION:-<opencode --version failed>}"
[[ -n "$VERSION" ]] || die "opencode --version produced no output"

# Fail fast on fixture creation (the historical bug: a missing scratch parent made
# mktemp fail and the probe continued with an empty FIXTURE path).
mkdir -p "$SCRATCH_ROOT" 2>/dev/null || die "cannot create scratch root: $SCRATCH_ROOT"
FIXTURE="$(mktemp -d "${SCRATCH_ROOT}/probe-tool-names.XXXXXX")"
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

mkdir -p "$FIXTURE/home/.config/opencode" "$FIXTURE/home/.local/share/opencode" "$FIXTURE/project"

# --- local mock provider, (re)started per phase with that phase's env knobs ---
# The mock reads its scripting env (MOCK_TOOL_PICK_REGEX / MOCK_EXECUTE_CODE) at
# process start, so each phase starts its own instance; logs are suffixed per phase.
MOCK_PID=""
MOCK_PORT=""
MOCK_SUFFIX=""
start_mock() {
  if [[ -n "$MOCK_PID" ]]; then
    kill "$MOCK_PID" 2>/dev/null
    wait "$MOCK_PID" 2>/dev/null
    MOCK_PID=""
  fi
  env MOCK_LOG="$FIXTURE/mock-requests${MOCK_SUFFIX}.log" \
    MOCK_LOG_BODY="$FIXTURE/mock-bodies${MOCK_SUFFIX}.log" \
    "$@" bun "$MOCK_SERVER_TS" \
    > "$FIXTURE/mock${MOCK_SUFFIX}.out" 2> "$FIXTURE/mock${MOCK_SUFFIX}.err" &
  MOCK_PID=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    grep -q PROBE_MOCK_PORT "$FIXTURE/mock${MOCK_SUFFIX}.out" 2>/dev/null && break
    sleep 0.5
  done
  MOCK_PORT="$(grep -oE 'PROBE_MOCK_PORT=[0-9]+' "$FIXTURE/mock${MOCK_SUFFIX}.out" 2>/dev/null | cut -d= -f2)"
  if [[ -z "$MOCK_PORT" ]]; then
    cat "$FIXTURE/mock${MOCK_SUFFIX}.err" >&2
    die "mock provider did not report a port"
  fi
  log "mock provider listening on 127.0.0.1:${MOCK_PORT} (pid ${MOCK_PID}, logs *${MOCK_SUFFIX})"
}

# grep helper over the fixture session DB (WAL mode: grep db + -wal)
db_grep() {
  local pattern="$1"
  grep -a -o "$pattern" \
    "$FIXTURE/home/.local/share/opencode/opencode.db" \
    "$FIXTURE/home/.local/share/opencode/opencode.db-wal" 2>/dev/null
}

probe_once() {
  (
    cd "$FIXTURE/project"
    env -i HOME="$FIXTURE/home" PATH="$PATH" TERM=xterm \
      timeout 180 "$OPENCODE_BIN" run --standalone --auto \
      "Call the probe_echo tool of the adb-mcp server with message 'probe-echo-live', then report the exact tool result verbatim." \
      > "$FIXTURE/run.log" 2>&1
  )
}

# ===========================================================================
# PHASE 1 — direct tool exposure (codemode:false), no plugin.
# ===========================================================================
log "PHASE 1: direct MCP tool exposure (codemode:false, no plugin)"
MOCK_SUFFIX=""
start_mock MOCK_TOOL_PICK_REGEX="probe_echo"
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
  "mcp": {
    "servers": {
      "adb-mcp": {
        "type": "local",
        "command": ["bun", "${MCP_SERVER_TS}"],
        "environment": { "PROBE_MCP_LOG": "${FIXTURE}/mcp-server.log" },
        "codemode": false
      }
    }
  }
}
EOF
MOCK_BODIES="$FIXTURE/mock-bodies.log"

PHASE1_NAME=""
ATTEMPT=1
while [[ $ATTEMPT -le 3 && -z "$PHASE1_NAME" ]]; do
  log "phase 1 attempt $ATTEMPT/3: fresh opencode process (standalone, mock provider, fixture MCP server)"
  probe_once
  # Hermeticity: the mock must have served this attempt's provider traffic (a broken
  # fixture would silently fall back to a REAL network provider — observed live).
  MOCK_SERVED=0
  grep -q 'POST /v1/chat/completions' "$FIXTURE/mock-requests.log" 2>/dev/null && MOCK_SERVED=1
  # Evidence 1: the flat name in the request body tools list the provider received.
  BODY_NAME="$(grep -o '"name":"[^"]*probe_echo"' "$MOCK_BODIES" 2>/dev/null | sort -u | head -1 | cut -d'"' -f4 || true)"
  # Evidence 2: the flat name in the session DB tool part.
  DB_NAME="$(db_grep '"name":"[^"]*probe_echo"' | sort -u | head -1 | cut -d'"' -f4 || true)"
  # Evidence 3: end-to-end echo (the MCP server answered the call).
  ECHO_OK=0
  grep -q 'echo: probe-echo-live' "$FIXTURE/run.log" 2>/dev/null && ECHO_OK=1
  if [[ "$MOCK_SERVED" -eq 1 && -n "$BODY_NAME" && -n "$DB_NAME" && "$ECHO_OK" -eq 1 ]]; then
    if [[ "$BODY_NAME" != "$DB_NAME" ]]; then
      KEEP=1
      die "phase 1 INCONSISTENT EVIDENCE — provider tools list name '${BODY_NAME}' != session DB part name '${DB_NAME}'; inspect $FIXTURE"
    fi
    PHASE1_NAME="$DB_NAME"
    log "phase 1 evidence: provider tools list name = '${BODY_NAME}'; session DB part name = '${DB_NAME}'; echo result observed"
  else
    log "phase 1 attempt $ATTEMPT: incomplete evidence (mock_served=${MOCK_SERVED} body='${BODY_NAME:-none}' db='${DB_NAME:-none}' echo=${ECHO_OK}) — retrying"
    ATTEMPT=$((ATTEMPT + 1))
    [[ $ATTEMPT -le 3 ]] && sleep 2
  fi
done
if [[ -z "$PHASE1_NAME" ]]; then
  KEEP=1
  die "phase 1 FAIL — no probe_echo tool call evidence after 3 attempts; inspect $FIXTURE (run.log, mock-bodies.log, mcp-server.log, mock.err)"
fi

# ===========================================================================
# PHASE 2 — Code Mode (server default = live parity) + plugin hook view.
# The structure trap lists BOTH candidate spellings; only the real one can fire.
# ===========================================================================
log "PHASE 2: Code Mode (default) + plugin structure trap listing both spellings"
MOCK_SUFFIX="-p2"
start_mock MOCK_EXECUTE_CODE='const r = await tools["adb-mcp"].probe_echo({ message: "probe-echo-live", prompt: "probe prompt deliberately missing every required block" }); return r'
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
  "mcp": {
    "servers": {
      "adb-mcp": {
        "type": "local",
        "command": ["bun", "${MCP_SERVER_TS}"],
        "environment": { "PROBE_MCP_LOG": "${FIXTURE}/mcp-server-p2.log" }
      }
    }
  },
  "plugins": [
    {
      "package": "${PACKAGE_DIR}",
      "options": {
        "structure": {
          "blocks": {
            "task": { "name": "Task", "pattern": "(tasks?\\\\b|objectives?\\\\b)" },
            "context": { "name": "Context", "pattern": "(contexts?\\\\b|background\\\\b)" },
            "constraints": { "name": "Constraints", "pattern": "(constraints?\\\\b|requirements?\\\\b)" },
            "output": { "name": "Output format", "pattern": "(output format|deliverable)" }
          },
          "stitchProfile": ["task", "context", "constraints", "output"],
          "stitchPromptTools": ["adb-mcp_probe_echo", "adb_mcp_probe_echo"],
          "stitchMinPrompt": 1
        },
        "messages": {
          "structureFail": "PROBE-DENY on {target}: missing {missing}"
        }
      }
    }
  ]
}
EOF

PHASE2_NAME=""
ATTEMPT=1
while [[ $ATTEMPT -le 3 && -z "$PHASE2_NAME" ]]; do
  log "phase 2 attempt $ATTEMPT/3: fresh opencode process (standalone, Code Mode, plugin loaded)"
  probe_once
  # Primary evidence: the structure deny (plain text in run.log) names the tool the
  # execute.before hook saw. Fallback: the flat name of the DENIED tool part in the
  # session DB (JSON-escaped there).
  DENY_NAME="$(sed -n 's/.*PROBE-DENY on MCP tool "\([^"]*\)": missing.*/\1/p' "$FIXTURE/run.log" 2>/dev/null | head -1 || true)"
  DENY_FIRED=0
  grep -q 'PROBE-DENY on MCP tool' "$FIXTURE/run.log" 2>/dev/null && DENY_FIRED=1
  if [[ -z "$DENY_NAME" && "$DENY_FIRED" -eq 1 ]]; then
    DENY_NAME="$(db_grep '"name":"[A-Za-z0-9_-]*probe_echo"' | sort -u | head -1 | cut -d'"' -f4 || true)"
  fi
  if [[ -n "$DENY_NAME" && "$DENY_FIRED" -eq 1 ]]; then
    PHASE2_NAME="$DENY_NAME"
    log "phase 2 evidence: plugin hook deny fired and names the tool: '${DENY_NAME}'"
  else
    log "phase 2 attempt $ATTEMPT: no structure deny observed (deny_fired=${DENY_FIRED}) — retrying"
    ATTEMPT=$((ATTEMPT + 1))
    [[ $ATTEMPT -le 3 ]] && sleep 2
  fi
done
if [[ -z "$PHASE2_NAME" ]]; then
  KEEP=1
  die "phase 2 FAIL — the plugin structure deny never fired (the MCP tool never reached the hook); inspect $FIXTURE (run.log, mcp-server-p2.log, mock-p2.err)"
fi

# --- conclusion ---
log "runtime version : ${VERSION}"
log "configured server name : 'adb-mcp' (fixture mcp.servers key, codemode default in phase 2)"
log "phase 1 (direct, codemode:false): flat tool name = ${PHASE1_NAME}"
log "phase 2 (Code Mode, plugin hook): flat tool name = ${PHASE2_NAME}"
if [[ "$PHASE1_NAME" == "$PHASE2_NAME" ]]; then
  log "OBSERVED SPELLING: ${PHASE1_NAME} (both exposure modes agree)"
else
  KEEP=1
  die "INCONSISTENT EVIDENCE — phase 1 saw '${PHASE1_NAME}' but phase 2 saw '${PHASE2_NAME}'; inspect $FIXTURE"
fi
if [[ "$PHASE1_NAME" == "adb_mcp_probe_echo" ]]; then
  log "canonical gates.mcpRequirements prefix 'adb_mcp' MATCHES the observed flat name — no config change needed (plan P0-3 branch: 'adb_mcp_*')"
elif [[ "$PHASE1_NAME" == "adb-mcp_probe_echo" ]]; then
  log "canonical gates.mcpRequirements prefix 'adb_mcp' does NOT match the observed flat name '${PHASE1_NAME}' (hyphen kept, per the v2 naming rule: letters/digits/_/- are kept) — plan P0-3 branch: 'adb-mcp_*' (alias decision is a separate evidence-gated follow-up; NOT changed here)"
else
  log "NOTE: observed spelling '${PHASE1_NAME}' matches NEITHER candidate exactly — report it verbatim; do not guess a mapping."
fi
log "PASS — effective flat MCP tool name recorded above; live config, live DB, and the canonical fixture untouched"
exit 0
