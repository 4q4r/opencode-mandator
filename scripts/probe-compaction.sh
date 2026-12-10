#!/usr/bin/env bash
# scripts/probe-compaction.sh — P1-3 live probe: monolith across host compaction.
#
# WHAT IT DOES (hermetic, fixture-local `opencode serve`):
#   1. Starts a fixture-local server (isolated HOME/DB, loopback Anthropic-compatible
#      mock provider) and creates one session through the documented HTTP API.
#   2. Prompts once; captures the pre-compaction provider request body.
#   3. Forces compaction through the HOST'S OWN mechanism: POST
#      /api/session/{id}/compact (manual compaction), then waits for the session.
#   4. Prompts again; captures the post-compaction provider request body.
#   5. Records, per request: monolith marker present? occurrence count (duplicates)?
#      cache usage fields as reported by the mock response and the host session row.
#      Verdict is one of SURVIVES / REINJECTED / DROPPED / DUPLICATED; no survival
#      claim exists outside this observed evidence.
#
# The marker is the frozen common card's first line, which is also the first bytes of
# the injected monolith. The plugin reassembles system parts per model request, so the
# expected honest verdict is REINJECTED. A marker present exactly once but outside
# system[0] is the SURVIVES verdict (carried through the conversation history, not
# re-injected); it fails this probe because per-request reassembly is the contract
# under test. A missing (DROPPED) or duplicated (DUPLICATED) part also fails.
#
# Usage: scripts/probe-compaction.sh [--keep]
# Env:   OPENCODE_BIN (default: opencode), SCRATCH_ROOT, PROBE_DRY_RUN=1,
#        PROBE_BROKEN=1 (red fixture: the marker string is corrupted so the
#        presence/count assertions must FAIL).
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

log() { echo "[probe-compaction] $*"; }
die() { echo "ERROR: $*" >&2; exit 2; }

[[ -d "$PACKAGE_DIR" ]] || die "package layout missing: $PACKAGE_DIR"
[[ -f "$MOCK_TS" ]] || die "scripted mock missing: $MOCK_TS"
[[ -f "$REPO_DIR/gate-card/common-card-v2.txt" ]] || die "gate-card fixture missing"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "DRY RUN — probe-compaction (no processes created)"
  echo "  fixture: mktemp -d ${SCRATCH_ROOT}/probe-compaction.XXXXXX (HOME/DB isolated)"
  echo "  stimulus: fixture-local 'opencode serve' + POST /api/session/{id}/compact (manual compaction)"
  echo "  provider: anthropic-compatible -> loopback probe-mock-scripted.ts (scenario=compaction)"
  echo "            the mock returns the host's exact template for the summarization call"
  echo "  phases: (1) create session, prompt A, capture request 1"
  echo "         (2) POST compact, wait, read the compaction message status"
  echo "         (3) prompt B, capture request 2"
  echo "  assertions: marker present and counted once pre-compaction; compaction completed; marker"
  echo "         present and counted once post-compaction => verdict REINJECTED; cache usage fields"
  echo "         recorded as wire-shape evidence only"
  echo "  budget: 1 opencode server (<=120s), 3 model requests, 1 local mock, 0 live-service calls"
  [[ "$BROKEN" == "1" ]] && echo "  PROBE_BROKEN=1: the marker string is corrupted (red fixture)"
  exit 0
fi

command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "'${OPENCODE_BIN}' CLI not found"
command -v bun >/dev/null 2>&1 || die "'bun' not found (mock provider)"
command -v python3 >/dev/null 2>&1 || die "'python3' not found"
command -v curl >/dev/null 2>&1 || die "'curl' not found"

VERSION="$("$OPENCODE_BIN" --version 2>/dev/null || true)"
[[ -n "$VERSION" ]] || die "opencode --version produced no output"
log "runtime version: ${VERSION}"
if [[ "$VERSION" != *"2.3.2"* ]]; then
  note "COHORT DRIFT: the plan labels this cohort v2.3.2; the installed standalone binary reports ${VERSION}. Results are labeled with the actual version."
fi

mkdir -p "$SCRATCH_ROOT" 2>/dev/null || die "cannot create scratch root: $SCRATCH_ROOT"
FIXTURE="$(mktemp -d "${SCRATCH_ROOT}/probe-compaction.XXXXXX")"
[[ -n "$FIXTURE" && -d "$FIXTURE" ]] || die "mktemp failed under $SCRATCH_ROOT"
[[ "$FIXTURE" == /tmp/opencode/* ]] || die "refusing to work outside /tmp/opencode: $FIXTURE"

SERVER_PID=""
MOCK_PID=""
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; fi
  if [[ -n "$MOCK_PID" ]]; then kill "$MOCK_PID" 2>/dev/null; wait "$MOCK_PID" 2>/dev/null; fi
  if [[ $KEEP -eq 1 ]]; then
    log "--keep: fixture preserved at $FIXTURE"
  else
    rm -rf "$FIXTURE"
  fi
}
trap cleanup EXIT

CONFIG_DIR="$FIXTURE/home/.config/opencode"
mkdir -p "$CONFIG_DIR/skills" "$FIXTURE/home/.local/share/opencode" "$FIXTURE/project"

# Marker = the common card's first line (first bytes of the injected monolith).
MARK="$(head -1 "$REPO_DIR/gate-card/common-card-v2.txt")"
[[ -n "$MARK" ]] || die "could not read the monolith marker"
if [[ "$BROKEN" == "1" ]]; then
  MARK="[[PR9-NONEXISTENT-MONOLITH-MARKER]]"
  note "PROBE_BROKEN=1: marker corrupted — the presence/count assertions must FAIL"
fi
log "monolith marker: ${MARK}"

env MOCK_LOG="$FIXTURE/mock-requests.log" \
  MOCK_LOG_BODY="$FIXTURE/mock-bodies.log" \
  MOCK_SCENARIO=compaction \
  bun "$MOCK_TS" > "$FIXTURE/mock.out" 2> "$FIXTURE/mock.err" &
MOCK_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  grep -q PROBE_MOCK_PORT "$FIXTURE/mock.out" 2>/dev/null && break
  sleep 0.5
done
MOCK_PORT="$(grep -oE 'PROBE_MOCK_PORT=[0-9]+' "$FIXTURE/mock.out" 2>/dev/null | cut -d= -f2)"
[[ -n "$MOCK_PORT" ]] || { cat "$FIXTURE/mock.err" >&2; die "mock provider did not report a port"; }
log "mock provider: 127.0.0.1:${MOCK_PORT}"

cat > "$CONFIG_DIR/opencode.json" <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "model": "probe-mock/probe-model",
  "providers": {
    "probe-mock": {
      "package": "@opencode/ai/providers/anthropic-compatible",
      "settings": { "baseURL": "http://127.0.0.1:${MOCK_PORT}/v1", "apiKey": "probe-key" },
      "models": { "probe-model": { "name": "Probe Model" } }
    }
  },
  "plugins": [
    {
      "package": "${PACKAGE_DIR}",
      "options": {
        "monolith": { "position": "prepend" },
        "profiles": { "orchestrator": { "card": true } },
        "cache": { "ttl": "5m" }
      }
    }
  ]
}
EOF

SERVER_PORT="$(python3 - <<'PY'
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
PY
)"
[[ -n "$SERVER_PORT" ]] || die "could not allocate a loopback port"
(
  cd "$FIXTURE/project"
  exec env -i HOME="$FIXTURE/home" PATH="$PATH" TERM=xterm \
    "$OPENCODE_BIN" serve --hostname 127.0.0.1 --port "$SERVER_PORT" > "$FIXTURE/serve.log" 2>&1
) &
SERVER_PID=$!
PW=""
for _ in $(seq 1 40); do
  sleep 0.5
  PW="$(grep -o 'server password .*' "$FIXTURE/serve.log" 2>/dev/null | cut -d' ' -f3 || true)"
  [[ -n "$PW" ]] && break
done
[[ -n "$PW" ]] || { tail -20 "$FIXTURE/serve.log" >&2; die "fixture server did not print a password"; }
BASE="http://127.0.0.1:${SERVER_PORT}"
api() { local method="$1" path="$2" body="${3:-}"; if [[ -n "$body" ]]; then curl -sS --max-time 120 -u "opencode:${PW}" -X "$method" -H 'content-type: application/json' -d "$body" "${BASE}${path}"; else curl -sS --max-time 120 -u "opencode:${PW}" -X "$method" "${BASE}${path}"; fi; }
for _ in $(seq 1 20); do curl -sf --max-time 2 -u "opencode:${PW}" "${BASE}/api/info" >/dev/null 2>&1 && break; sleep 0.5; done
log "fixture server: ${BASE} (pid ${SERVER_PID})"

SESSION_JSON="$(api POST /api/session '{"title":"PR-9 compaction probe"}')"
SID="$(printf '%s' "$SESSION_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["id"])' 2>/dev/null)"
[[ -n "$SID" ]] || { echo "$SESSION_JSON" >&2; die "session creation failed"; }
log "session: ${SID}"

api POST "/api/session/${SID}/prompt" '{"text":"PROBE-COMPACT-A: reply with COMPACTION-PROBE-OK"}' > "$FIXTURE/prompt-a.json"
api POST "/api/experimental/session/${SID}/wait" > /dev/null
api GET "/api/session/${SID}/context" > "$FIXTURE/context-a.json"
BEFORE_COMPACT=0
[[ -f "$FIXTURE/mock-bodies.log" ]] && BEFORE_COMPACT="$(wc -l < "$FIXTURE/mock-bodies.log")"

api POST "/api/session/${SID}/compact" '{}' > "$FIXTURE/compact.json"
api POST "/api/experimental/session/${SID}/wait" > /dev/null
api GET "/api/session/${SID}/context" > "$FIXTURE/context-b.json"
api GET "/api/session/${SID}" > "$FIXTURE/session-after.json"
AFTER_COMPACT=0
[[ -f "$FIXTURE/mock-bodies.log" ]] && AFTER_COMPACT="$(wc -l < "$FIXTURE/mock-bodies.log")"

api POST "/api/session/${SID}/prompt" '{"text":"PROBE-COMPACT-B: reply with COMPACTION-PROBE-OK again"}' > "$FIXTURE/prompt-b.json"
api POST "/api/experimental/session/${SID}/wait" > /dev/null
AFTER_PROMPT_B=0
[[ -f "$FIXTURE/mock-bodies.log" ]] && AFTER_PROMPT_B="$(wc -l < "$FIXTURE/mock-bodies.log")"

# Split the captured bodies into the three phases.
: > "$FIXTURE/bodies-pre.log"; : > "$FIXTURE/bodies-compact.log"; : > "$FIXTURE/bodies-post.log"
if [[ $BEFORE_COMPACT -gt 0 ]]; then sed -n "1,${BEFORE_COMPACT}p" "$FIXTURE/mock-bodies.log" > "$FIXTURE/bodies-pre.log"; fi
if [[ $AFTER_COMPACT -gt $BEFORE_COMPACT ]]; then sed -n "$((BEFORE_COMPACT + 1)),${AFTER_COMPACT}p" "$FIXTURE/mock-bodies.log" > "$FIXTURE/bodies-compact.log"; fi
if [[ $AFTER_PROMPT_B -gt $AFTER_COMPACT ]]; then sed -n "$((AFTER_COMPACT + 1)),${AFTER_PROMPT_B}p" "$FIXTURE/mock-bodies.log" > "$FIXTURE/bodies-post.log"; fi
log "provider bodies: pre=${BEFORE_COMPACT} compaction=$((AFTER_COMPACT - BEFORE_COMPACT)) post=$((AFTER_PROMPT_B - AFTER_COMPACT))"

python3 - "$FIXTURE" "$MARK" > "$FIXTURE/assertions.txt" <<'PY'
import json, re, sys
fix, mark = sys.argv[1], sys.argv[2]

def bodies(path):
    out = []
    try:
        for line in open(path, encoding="utf-8", errors="replace"):
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except Exception:
                    pass
    except FileNotFoundError:
        pass
    return out

def count(text, needle):
    return text.count(needle)

pre = bodies(f"{fix}/bodies-pre.log")
comp = bodies(f"{fix}/bodies-compact.log")
post = bodies(f"{fix}/bodies-post.log")
print(f"INFO: phase bodies: pre={len(pre)} compaction={len(comp)} post={len(post)}")
if len(pre) != 1:
    print(f"FAIL: expected exactly one pre-compaction model request, captured {len(pre)}")
if len(post) != 1:
    print(f"FAIL: expected exactly one post-compaction model request, captured {len(post)}")
if not comp:
    print("FAIL: the host issued no summarization request for the forced compaction")

def check_phase(name, body, expect_present):
    system = body.get("system") or []
    parts = [p for p in system if isinstance(p, dict) and isinstance(p.get("text"), str)]
    first = parts[0]["text"] if parts else ""
    total = count(json.dumps(body, ensure_ascii=False), mark)
    starts = first.startswith(mark)
    print(f"INFO: {name}: system_parts={len(parts)} marker_occurrences={total} system0_starts_with_marker={starts}")
    if expect_present:
        if starts and total == 1:
            print(f"PASS: {name}: monolith marker present exactly once (system index 0)")
        elif total == 0:
            print(f"FAIL: {name}: monolith marker DROPPED (0 occurrences)")
        elif total > 1:
            print(f"FAIL: {name}: monolith marker DUPLICATED ({total} occurrences)")
        else:
            print(f"FAIL: {name}: verdict SURVIVES — monolith marker present exactly once but outside system[0] (carried through the conversation history, not re-injected)")
    hint = parts[0].get("cache_control") or parts[0].get("cache") if parts else None
    if hint is not None:
        print(f"PASS: {name}: cache hint present on the monolith part: {json.dumps(hint)}")
    else:
        print(f"FAIL: {name}: no cache hint on the monolith part")

for i, body in enumerate(pre, 1):
    check_phase(f"pre-compaction request {i}", body, True)
for i, body in enumerate(post, 1):
    check_phase(f"post-compaction request {i}", body, True)

# Compaction message status from the host context (the host's own record).
try:
    ctx = json.load(open(f"{fix}/context-b.json", encoding="utf-8"))
    compactions = [m for m in ctx.get("data", []) if isinstance(m, dict) and m.get("type") == "compaction"]
except Exception:
    compactions = []
if not compactions:
    print("FAIL: no compaction message in the host context after the forced compaction")
else:
    c = max(compactions, key=lambda m: m.get("time", {}).get("created", 0))
    status = c.get("status")
    if status == "completed":
        print("PASS: host compaction completed (POST /api/session/{id}/compact, reason=manual)")
        print(f"INFO: compaction reason={c.get('reason')} summary={str(c.get('summary',''))[:80]!r}")
        tokens = c.get("tokens") or {}
        print(f"INFO: compaction message tokens (host-recorded from mock wire usage)={json.dumps(tokens)}")
    else:
        err = (c.get("error") or {}).get("message", "")
        print(f"FAIL: host compaction status={status} error={err}")

# Usage fields from the mock responses: wire-shape evidence only.
resp = []
try:
    for line in open(f"{fix}/mock-requests.log", encoding="utf-8", errors="replace"):
        if "RESP " in line:
            resp.append(line.strip())
except FileNotFoundError:
    pass
cache_lines = [r for r in resp if '"cache_read_input_tokens":' in r and '"cache_creation_input_tokens":' in r]
if cache_lines:
    print(f"PASS: usage fields observed on {len(cache_lines)} mock responses (cache_read_input_tokens + cache_creation_input_tokens)")
    print(f"INFO: last mock usage line={cache_lines[-1][-220:]}")
else:
    print("FAIL: no mock response carried cache usage fields")
if len(resp) and not any('"cache_read_input_tokens": 0' in r for r in resp):
    print("INFO: every captured cache_read_input_tokens value is mock-supplied wire shape; provider-side cache hits are NOT proven")

# Session row cache counters (host-recorded from mock usage).
try:
    s = json.load(open(f"{fix}/session-after.json", encoding="utf-8"))["data"]
    print(f"INFO: session tokens after compaction (host-recorded)={json.dumps(s.get('tokens'))}")
except Exception:
    print("INFO: session token row unavailable")

def verdict_of(body):
    """Classify the observed wire: REINJECTED at system[0], SURVIVES elsewhere."""
    system = body.get("system") or []
    parts = [p for p in system if isinstance(p, dict) and isinstance(p.get("text"), str)]
    total = count(json.dumps(body, ensure_ascii=False), mark)
    at0 = bool(parts) and parts[0]["text"].startswith(mark)
    if total == 0:
        return "DROPPED"
    if total > 1:
        return "DUPLICATED"
    if at0:
        return "REINJECTED"
    return "SURVIVES"

if len(pre) == 1 and len(post) == 1 and len(comp) >= 1:
    pre_v = verdict_of(pre[0])
    post_v = verdict_of(post[0])
    print(f"INFO: verdict pre-compaction={pre_v} post-compaction={post_v}")
    if pre_v == "REINJECTED" and post_v == "REINJECTED":
        print("PASS: verdict REINJECTED — the marker is present exactly once at system index 0 before and after compaction (system parts are reassembled per request)")
    elif post_v == "SURVIVES":
        print("FAIL: verdict SURVIVES — after compaction the marker is present exactly once but outside system[0] (carried through the conversation history); per-request reassembly is not proven")
    elif post_v in ("DROPPED", "DUPLICATED"):
        print(f"FAIL: verdict {post_v} — the post-compaction request does not carry exactly one marker at system index 0")
    else:
        print(f"FAIL: verdict pre={pre_v} post={post_v} — the pre-compaction request is not a clean REINJECTED wire")
else:
    print(f"FAIL: verdict UNKNOWN — expected one pre and one post compaction request (pre={len(pre)} post={len(post)})")
PY
PY_RC=$?
[[ $PY_RC -eq 0 ]] || fail "evidence parser exited ${PY_RC} (evidence may be truncated: $FIXTURE/assertions.txt)"
ASSERTIONS_SEEN="$(grep -cE '^(PASS|FAIL|\[UNKNOWN\]):' "$FIXTURE/assertions.txt" 2>/dev/null || true)"
[[ ${ASSERTIONS_SEEN:-0} -gt 0 ]] || fail "evidence parser produced no PASS/FAIL assertions"

while IFS= read -r line; do
  case "$line" in
    PASS:*) pass "${line#PASS: }" ;;
    FAIL:*) fail "${line#FAIL: }" ;;
    INFO:*) note "${line#INFO: }" ;;
  esac
done < "$FIXTURE/assertions.txt"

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
