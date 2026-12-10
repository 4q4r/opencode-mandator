#!/usr/bin/env bash
# scripts/probe-cache.sh — P1-3 live probe: cache hint shape, breakpoint, usage, keys.
#
# WHAT IT PROVES / RECORDS (v2 standalone, hermetic):
#   1. Anthropic-shaped wire: with cache.ttl="5m" and cache.ttl="1h", the injected
#      monolith system part carries exactly {type:"ephemeral", ttl:"5m"|"1h"} at
#      index 0, on EVERY agent-loop request. The full wire part shape is recorded.
#   2. OpenAI-compatible wire: prompt_cache_key is asserted per session against the
#      recorded capability state. The fixture enables v2-native prompt caching
#      (compatibility.supportsPromptCacheKey + capabilities.cache.affinity), so
#      absence is a FAIL; a disabled or undetermined capability is [UNKNOWN], never
#      a PASS. The value must be stable within a session and differ across two
#      separate sessions.
#   3. usage fields observed from the Anthropic mock responses are recorded as
#      wire-shape evidence ONLY. A loopback mock cannot prove provider-side cache
#      hits or billed cost; no such claim is made. The OpenAI-compatible mock does
#      not emit a usage chunk, so that row is [UNKNOWN] with the exact reason.
#
# The fixture provider declares the v2-native capability for the cache key:
# provider `compatibility.supportsPromptCacheKey=true` + model
# `capabilities.cache.affinity=true`; the session id is the observed key value.
#
# HERMETICITY: per-case fixture HOME/DB/config under mktemp -d, loopback mock,
# plugin loaded from plugin-package, `env -i`, `--standalone`. Scratch < /tmp/opencode.
#
# Usage: scripts/probe-cache.sh [--keep]
# Env:   OPENCODE_BIN (default: opencode), SCRATCH_ROOT, PROBE_DRY_RUN=1,
#        PROBE_BROKEN=1 (red fixture: the expected TTLs are swapped so the
#        cache-hint equality assertions must FAIL).
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_DIR="${REPO_DIR}/plugin-package"
MOCK_TS="${REPO_DIR}/scripts/probe-mock-scripted.ts"
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"
SCRATCH_ROOT="${SCRATCH_ROOT:-/tmp/opencode/mandator-probes}"
KEEP=0
[[ "${1:-}" == "--keep" ]] && KEEP=1
DRY_RUN="${PROBE_DRY_RUN:-0}"
BROKEN="${PROBE_BROKEN:-0}"

PASSES=0
FAILS=0
pass() { echo "PASS: $*"; PASSES=$((PASSES + 1)); }
fail() { echo "FAIL: $*"; FAILS=$((FAILS + 1)); }
note() { echo "INFO: $*"; }
notrun() { echo "NOT RUN: $*"; }
unknown() { echo "[UNKNOWN]: $*"; }

log() { echo "[probe-cache] $*"; }
die() { echo "ERROR: $*" >&2; exit 2; }

[[ -d "$PACKAGE_DIR" ]] || die "package layout missing: $PACKAGE_DIR"
[[ -f "$MOCK_TS" ]] || die "scripted mock missing: $MOCK_TS"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "DRY RUN — probe-cache (no processes created)"
  echo "  fixture: mktemp -d ${SCRATCH_ROOT}/probe-cache.XXXXXX (one HOME/DB per case)"
  echo "  provider: anthropic-compatible (ttl cases) and openai-compatible (cache-key cases),"
  echo "            both -> loopback probe-mock-scripted.ts (scenario=inject => 2 agent requests)"
  echo "  cases: ttl-5m, ttl-1h (cache_control equality on system[0] of every agent request)"
  echo "         openai-a, openai-b (prompt_cache_key asserted against the recorded capability:"
  echo "         enabled fixture => absence fails; in-session stability; per-session value)"
  echo "  assertions: one monolith part at index 0; exact {type:ephemeral,ttl:<configured>}; hint"
  echo "         stable across requests; prompt_cache_key stable within a session and different"
  echo "         across two sessions; Anthropic mock usage fields recorded (wire shape only)"
  echo "  budget: 4 opencode runs (<=120s each), 1 local mock, 0 live-service calls"
  [[ "$BROKEN" == "1" ]] && echo "  PROBE_BROKEN=1: expected TTLs swapped (red fixture)"
  exit 0
fi

command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "'${OPENCODE_BIN}' CLI not found"
command -v bun >/dev/null 2>&1 || die "'bun' not found (mock provider)"
command -v python3 >/dev/null 2>&1 || die "'python3' not found"

VERSION="$("$OPENCODE_BIN" --version 2>/dev/null || true)"
[[ -n "$VERSION" ]] || die "opencode --version produced no output"
log "runtime version: ${VERSION}"
if [[ "$VERSION" != *"2.3.2"* ]]; then
  note "COHORT DRIFT: the plan labels this cohort v2.3.2; the installed standalone binary reports ${VERSION}. Results are labeled with the actual version."
fi

mkdir -p "$SCRATCH_ROOT" 2>/dev/null || die "cannot create scratch root: $SCRATCH_ROOT"
FIXTURE="$(mktemp -d "${SCRATCH_ROOT}/probe-cache.XXXXXX")"
[[ -n "$FIXTURE" && -d "$FIXTURE" ]] || die "mktemp failed under $SCRATCH_ROOT"
[[ "$FIXTURE" == /tmp/opencode/* ]] || die "refusing to work outside /tmp/opencode: $FIXTURE"

MOCK_PID=""
cleanup() {
  if [[ -n "$MOCK_PID" ]]; then kill "$MOCK_PID" 2>/dev/null; wait "$MOCK_PID" 2>/dev/null; fi
  if [[ $KEEP -eq 1 ]]; then
    log "--keep: fixture preserved at $FIXTURE"
  else
    rm -rf "$FIXTURE"
  fi
}
trap cleanup EXIT

env MOCK_LOG="$FIXTURE/mock-requests.log" \
  MOCK_LOG_BODY="$FIXTURE/mock-bodies.log" \
  MOCK_SCENARIO=inject \
  bun "$MOCK_TS" > "$FIXTURE/mock.out" 2> "$FIXTURE/mock.err" &
MOCK_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  grep -q PROBE_MOCK_PORT "$FIXTURE/mock.out" 2>/dev/null && break
  sleep 0.5
done
MOCK_PORT="$(grep -oE 'PROBE_MOCK_PORT=[0-9]+' "$FIXTURE/mock.out" 2>/dev/null | cut -d= -f2)"
[[ -n "$MOCK_PORT" ]] || { cat "$FIXTURE/mock.err" >&2; die "mock provider did not report a port"; }
log "mock provider: 127.0.0.1:${MOCK_PORT}"

EXPECT_5M="5m"
EXPECT_1H="1h"
if [[ "$BROKEN" == "1" ]]; then
  EXPECT_5M="1h"
  EXPECT_1H="5m"
  note "PROBE_BROKEN=1: expected TTLs swapped — cache-hint equality assertions must FAIL"
fi
log "expected hints: 5m case -> ${EXPECT_5M}; 1h case -> ${EXPECT_1H}"

# --- one case: isolated HOME, fixture config, one standalone run, body slice ---
run_case() {
  local label="$1" protocol="$2" ttl="$3"
  local case_dir="$FIXTURE/case-$label"
  local config_dir="$case_dir/home/.config/opencode"
  mkdir -p "$config_dir/skills" "$case_dir/home/.local/share/opencode" "$case_dir/project"
  python3 - "$config_dir/opencode.json" "$protocol" "$ttl" "$MOCK_PORT" "$PACKAGE_DIR" <<'PY'
import json, sys
path, protocol, ttl, port, package_dir = sys.argv[1:6]
provider = {
    "package": "@opencode/ai/providers/anthropic-compatible" if protocol == "anthropic"
    else "@opencode/ai/providers/openai-compatible",
    "settings": {"baseURL": f"http://127.0.0.1:{port}/v1", "apiKey": "probe-key"},
    "models": {"probe-model": {"name": "Probe Model"}},
}
if protocol == "openai":
    provider["compatibility"] = {"supportsPromptCacheKey": True}
    provider["models"]["probe-model"]["capabilities"] = {"cache": {"affinity": True}}
config = {
    "$schema": "https://opencode.ai/config.json",
    "model": "probe-mock/probe-model",
    "providers": {"probe-mock": provider},
    "plugins": [{
        "package": package_dir,
        "options": {
            "monolith": {"position": "prepend"},
            "profiles": {"orchestrator": {"card": True}},
            "cache": {"ttl": ttl},
        },
    }],
}
json.dump(config, open(path, "w"), indent=2)
PY
  local before_changes before_bodies after_changes after_bodies
  before_changes=0 before_bodies=0
  [[ -f "$FIXTURE/mock-requests.log" ]] && before_changes="$(wc -l < "$FIXTURE/mock-requests.log")"
  [[ -f "$FIXTURE/mock-bodies.log" ]] && before_bodies="$(wc -l < "$FIXTURE/mock-bodies.log")"
  (
    cd "$case_dir/project"
    env -i HOME="$case_dir/home" PATH="$PATH" TERM=xterm \
      timeout 120 "$OPENCODE_BIN" run --standalone --auto \
      "PROBE-CACHE-USER: run the scripted cache evidence round-trip." \
      > "$case_dir/run.log" 2>&1
  )
  after_changes=0 after_bodies=0
  [[ -f "$FIXTURE/mock-requests.log" ]] && after_changes="$(wc -l < "$FIXTURE/mock-requests.log")"
  [[ -f "$FIXTURE/mock-bodies.log" ]] && after_bodies="$(wc -l < "$FIXTURE/mock-bodies.log")"
  : > "$case_dir/bodies.log"; : > "$case_dir/mock.log"
  if [[ $after_bodies -gt $before_bodies ]]; then
    sed -n "$((before_bodies + 1)),${after_bodies}p" "$FIXTURE/mock-bodies.log" > "$case_dir/bodies.log"
  fi
  if [[ $after_changes -gt $before_changes ]]; then
    sed -n "$((before_changes + 1)),${after_changes}p" "$FIXTURE/mock-requests.log" > "$case_dir/mock.log"
  fi
  log "case ${label}: bodies=$((after_bodies - before_bodies)) mock_lines=$((after_changes - before_changes))"
}

parse_case() {
  local label="$1" protocol="$2" expected_ttl="$3"
  python3 - "$FIXTURE/case-$label/bodies.log" "$FIXTURE/case-$label/mock.log" \
    "$protocol" "$expected_ttl" "$label" "$FIXTURE/case-$label/home/.config/opencode/opencode.json" \
    > "$FIXTURE/case-$label/assertions.txt" <<'PY'
import json, re, sys
bodies_path, mock_path, protocol, expected_ttl, label, config_path = sys.argv[1:7]

capability = None
capability_state = "config unreadable"
try:
    cfg = json.load(open(config_path, encoding="utf-8"))
    provider = cfg["providers"]["probe-mock"]
    model_caps = ((provider.get("models") or {}).get("probe-model") or {}).get("capabilities") or {}
    key_cap = (provider.get("compatibility") or {}).get("supportsPromptCacheKey") is True
    affinity_cap = ((model_caps.get("cache") or {}).get("affinity")) is True
    capability = key_cap and affinity_cap
    capability_state = f"supportsPromptCacheKey={key_cap}, capabilities.cache.affinity={affinity_cap}"
except Exception as exc:
    capability = None
    capability_state = f"config unreadable: {exc}"
MARK = "[runtime] monolith v2 — common card"
expected = {"type": "ephemeral", "ttl": expected_ttl}

bodies = []
for line in open(bodies_path, encoding="utf-8", errors="replace"):
    line = line.strip()
    if not line:
        continue
    try:
        bodies.append(json.loads(line))
    except Exception:
        pass
agent = [b for b in bodies if b.get("tools")]
print(f"INFO: {label}: captured bodies={len(bodies)} agent_loop={len(agent)}")
print(f"INFO: {label}: prompt-cache capability ({capability_state})")
if len(agent) < 2:
    print(f"FAIL: {label}: expected >=2 agent-loop requests, captured {len(agent)}")

if protocol == "anthropic":
    shapes = []
    for i, body in enumerate(agent, 1):
        system = body.get("system") or []
        parts = [p for p in system if isinstance(p, dict) and isinstance(p.get("text"), str)]
        monos = [(idx, p) for idx, p in enumerate(parts) if p["text"].startswith(MARK)]
        if len(monos) != 1:
            print(f"FAIL: {label}: request {i}: expected one monolith part, got {len(monos)}")
            continue
        idx, mono = monos[0]
        if idx != 0:
            print(f"FAIL: {label}: request {i}: monolith at system index {idx}, expected 0")
        else:
            print(f"PASS: {label}: request {i}: monolith at system index 0")
        hint = mono.get("cache_control", mono.get("cache"))
        shapes.append(hint)
        print(f"INFO: {label}: request {i}: cache_control (verbatim)={json.dumps(hint)}")
        if hint == expected:
            print(f"PASS: {label}: request {i}: cache hint equals {json.dumps(expected)}")
        else:
            print(f"FAIL: {label}: request {i}: cache hint {json.dumps(hint)} != {json.dumps(expected)}")
    if shapes and all(s == shapes[0] for s in shapes):
        print(f"PASS: {label}: cache hint is stable across all {len(shapes)} agent requests")
    elif len(shapes) >= 2:
        print(f"FAIL: {label}: cache hint changed between requests: {json.dumps(shapes)}")
else:
    keys = []
    for i, body in enumerate(agent, 1):
        key = body.get("prompt_cache_key")
        keys.append(key)
        print(f"INFO: {label}: request {i}: prompt_cache_key={json.dumps(key)}")
    present = [k for k in keys if isinstance(k, str) and k]
    if len(present) == len(keys) and len(keys) > 0:
        if all(k == present[0] for k in present):
            print(f"PASS: {label}: prompt_cache_key present and stable across {len(keys)} agent requests")
        else:
            print(f"FAIL: {label}: prompt_cache_key changed within the session: {json.dumps(present)}")
        if re.match(r"^ses_[A-Za-z0-9]+$", present[0]):
            print(f"PASS: {label}: prompt_cache_key is a session id ({present[0]})")
        else:
            print(f"FAIL: {label}: prompt_cache_key {json.dumps(present[0])} is not a session id")
        print(f"KEY: {present[0]}")
    elif not present:
        if capability is True:
            print(f"FAIL: {label}: prompt_cache_key ABSENT on all {len(keys)} agent requests while the fixture enables {capability_state}")
        elif capability is False:
            print(f"[UNKNOWN]: {label}: prompt_cache_key absence NOT scored — capability disabled in this fixture ({capability_state})")
        else:
            print(f"[UNKNOWN]: {label}: prompt_cache_key absence NOT scored — capability state undetermined ({capability_state})")
        print("KEY: ")
    else:
        print(f"FAIL: {label}: prompt_cache_key present on some requests only: {json.dumps(keys)}")

# Usage fields from the mock responses (Anthropic wire only).
resp = [l.strip() for l in open(mock_path, encoding="utf-8", errors="replace") if "RESP anthropic" in l]
resp += [l.strip() for l in open(mock_path, encoding="utf-8", errors="replace") if "RESP openai" in l]
usage = [r for r in resp if '"cache_read_input_tokens":' in r and '"cache_creation_input_tokens":' in r]
if protocol == "anthropic":
    if usage:
        print(f"PASS: {label}: mock Anthropic responses carried cache usage fields ({len(usage)} responses)")
        print(f"INFO: {label}: last usage line={usage[-1][-200:]}")
    else:
        print(f"FAIL: {label}: mock Anthropic responses carried no cache usage fields")
    print("USAGE: anthropic-wire-shape-only")
else:
    print(f"INFO: {label}: OpenAI-compatible mock emits no usage chunk; usage fields [UNKNOWN] for this wire")
    print("USAGE: unknown")
PY
  local py_rc=$?
  local evidence="$FIXTURE/case-$label/assertions.txt"
  local seen=0
  seen="$(grep -cE '^(PASS|FAIL|\[UNKNOWN\]):' "$evidence" 2>/dev/null || true)"
  if [[ $py_rc -ne 0 ]]; then
    fail "${label}: evidence parser exited ${py_rc} (evidence may be truncated: ${evidence})"
  fi
  if [[ ${seen:-0} -eq 0 ]]; then
    fail "${label}: evidence parser produced no PASS/FAIL assertions"
  fi
}

for spec in "ttl-5m anthropic 5m" "ttl-1h anthropic 1h"; do
  set -- $spec
  run_case "$1" "$2" "$3"
  parse_case "$1" "$2" "$( [[ "$1" == "ttl-5m" ]] && echo "$EXPECT_5M" || echo "$EXPECT_1H" )"
  while IFS= read -r line; do
    case "$line" in
      PASS:*) pass "${line#PASS: }" ;;
      FAIL:*) fail "${line#FAIL: }" ;;
      INFO:*) note "${line#INFO: }" ;;
      \[UNKNOWN\]:*) unknown "${line#\[UNKNOWN\]: }" ;;
      KEY:*) ;;
    esac
  done < "$FIXTURE/case-$1/assertions.txt"
done

for label in openai-a openai-b; do
  run_case "$label" openai 5m
  parse_case "$label" openai 5m
  while IFS= read -r line; do
    case "$line" in
      PASS:*) pass "${line#PASS: }" ;;
      FAIL:*) fail "${line#FAIL: }" ;;
      INFO:*) note "${line#INFO: }" ;;
      \[UNKNOWN\]:*) unknown "${line#\[UNKNOWN\]: }" ;;
      KEY:*) ;;
    esac
  done < "$FIXTURE/case-$label/assertions.txt"
done

KEY_A="$(grep -h '^KEY: ' "$FIXTURE/case-openai-a/assertions.txt" 2>/dev/null | sed 's/^KEY: //' || true)"
KEY_B="$(grep -h '^KEY: ' "$FIXTURE/case-openai-b/assertions.txt" 2>/dev/null | sed 's/^KEY: //' || true)"
if [[ -n "$KEY_A" && -n "$KEY_B" ]]; then
  if [[ "$KEY_A" != "$KEY_B" ]]; then
    pass "prompt_cache_key differs across sessions (per-session value): ${KEY_A} != ${KEY_B}"
  else
    fail "prompt_cache_key is identical across sessions (${KEY_A}) — expected per-session values"
  fi
else
  note "prompt_cache_key cross-session comparison not executed: at least one OpenAI-compatible case produced no key (per-case verdict above)"
fi

unknown "provider-side cache hits and billed cost are NOT observable through a loopback mock; only the wire shape and mock-supplied usage fields above are recorded"
notrun "real-provider cache measurement would need a live provider account; exact future command: a real Anthropic run with cache.ttl=5m then 1h, reading provider-reported cache_read_input_tokens from the session row"
notrun "no live-service call in this probe (R-PR9-2 allows exactly one, owned by probe-injection.sh); exact command: opencode api get /api/info"

if [[ $((PASSES + FAILS)) -eq 0 ]]; then
  fail "no assertions were executed (all evidence parsers produced no PASS/FAIL lines)"
fi

log "runtime: ${VERSION}"
if [[ $FAILS -eq 0 ]]; then
  log "PASS — ${PASSES} assertions passed"
  exit 0
fi
KEEP=1
log "FAIL — ${FAILS} failed, ${PASSES} passed; fixture: $FIXTURE"
exit 1
