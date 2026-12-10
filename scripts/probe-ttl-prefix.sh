#!/usr/bin/env bash
# scripts/probe-ttl-prefix.sh — P1-3 live probe: TTL change vs an existing prefix.
#
# WHAT IT DOES (v2 standalone, hermetic):
#   1. Run A: one finite session through the fixture provider with cache.ttl="5m";
#      captures the injected monolith wire shape and its byte digest.
#   2. Rewrites ONLY the fixture config cache.ttl to "1h" and continues THE SAME
#      session (`opencode run --continue`); captures the new wire shape and digest.
#   3. Proves the prefix is byte-identical across the change (same monolith digest)
#      and the hint changed 5m -> 1h on that same prefix.
#   4. Records what a loopback mock CANNOT observe: whether the provider invalidated
#      the cached prefix and what the one-time rewrite cost was. That verdict is
#      [UNKNOWN] with the exact reason and the exact future measurement recipe.
#      No cost constant is fabricated; the mock-supplied usage values are constant
#      by construction and are labeled wire-shape-only evidence.
#
# HERMETICITY: fixture HOME/DB/project under mktemp -d, loopback mock, plugin loaded
# from plugin-package, `env -i`, `--standalone`. Scratch < /tmp/opencode.
#
# Usage: scripts/probe-ttl-prefix.sh [--keep]
# Env:   OPENCODE_BIN (default: opencode), SCRATCH_ROOT, PROBE_DRY_RUN=1,
#        PROBE_BROKEN=1 (red fixture: the expected pre-change TTL is corrupted so the
#        equality assertion must FAIL).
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

log() { echo "[probe-ttl-prefix] $*"; }
die() { echo "ERROR: $*" >&2; exit 2; }

[[ -d "$PACKAGE_DIR" ]] || die "package layout missing: $PACKAGE_DIR"
[[ -f "$MOCK_TS" ]] || die "scripted mock missing: $MOCK_TS"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "DRY RUN — probe-ttl-prefix (no processes created)"
  echo "  fixture: mktemp -d ${SCRATCH_ROOT}/probe-ttl-prefix.XXXXXX (one HOME/DB/project)"
  echo "  provider: anthropic-compatible -> loopback probe-mock-scripted.ts (scenario=inject)"
  echo "  phase A: cache.ttl=5m, one standalone run, capture prefix digest + hint"
  echo "  phase B: rewrite the fixture cache.ttl to 1h, 'opencode run --continue' THE SAME session,"
  echo "           capture prefix digest + hint + provider-visible usage"
  echo "  assertions: same monolith bytes before/after; hint 5m -> 1h on that prefix; the continued"
  echo "           requests carry the phase-A prompt; one session in the fixture DB"
  echo "  honest rows: provider invalidation + one-time rewrite cost are [UNKNOWN] for a loopback mock,"
  echo "           with the exact future real-provider measurement recipe; no cost constant is invented"
  echo "  budget: 2 opencode runs (<=120s each), 1 local mock, 0 live-service calls"
  [[ "$BROKEN" == "1" ]] && echo "  PROBE_BROKEN=1: expected pre-change TTL corrupted (red fixture)"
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
FIXTURE="$(mktemp -d "${SCRATCH_ROOT}/probe-ttl-prefix.XXXXXX")"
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

CONFIG_DIR="$FIXTURE/home/.config/opencode"
mkdir -p "$CONFIG_DIR/skills" "$FIXTURE/home/.local/share/opencode" "$FIXTURE/project"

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

write_config() {
  python3 - "$CONFIG_DIR/opencode.json" "$1" "$MOCK_PORT" "$PACKAGE_DIR" <<'PY'
import json, sys
path, ttl, port, package_dir = sys.argv[1:5]
config = {
    "$schema": "https://opencode.ai/config.json",
    "model": "probe-mock/probe-model",
    "providers": {
        "probe-mock": {
            "package": "@opencode/ai/providers/anthropic-compatible",
            "settings": {"baseURL": f"http://127.0.0.1:{port}/v1", "apiKey": "probe-key"},
            "models": {"probe-model": {"name": "Probe Model"}},
        }
    },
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
}
write_config 5m

EXPECT_A="5m"
EXPECT_B="1h"
if [[ "$BROKEN" == "1" ]]; then
  EXPECT_A="1h"
  note "PROBE_BROKEN=1: expected pre-change TTL corrupted — the equality assertion must FAIL"
fi
log "expected hints: phase A -> ${EXPECT_A}; phase B -> ${EXPECT_B}"

run_phase() {
  local label="$1" mode="$2"
  local before_bodies after_bodies
  before_bodies=0
  [[ -f "$FIXTURE/mock-bodies.log" ]] && before_bodies="$(wc -l < "$FIXTURE/mock-bodies.log")"
  (
    cd "$FIXTURE/project"
    if [[ "$mode" == "continue" ]]; then
      env -i HOME="$FIXTURE/home" PATH="$PATH" TERM=xterm \
        timeout 120 "$OPENCODE_BIN" run --continue --standalone --auto \
        "PROBE-TTL-${label}: continue the same session for the TTL-change evidence." \
        > "$FIXTURE/run-$label.log" 2>&1
    else
      env -i HOME="$FIXTURE/home" PATH="$PATH" TERM=xterm \
        timeout 120 "$OPENCODE_BIN" run --standalone --auto \
        "PROBE-TTL-${label}: start the TTL-change evidence session." \
        > "$FIXTURE/run-$label.log" 2>&1
    fi
  )
  after_bodies=0
  [[ -f "$FIXTURE/mock-bodies.log" ]] && after_bodies="$(wc -l < "$FIXTURE/mock-bodies.log")"
  : > "$FIXTURE/bodies-$label.log"
  if [[ $after_bodies -gt $before_bodies ]]; then
    sed -n "$((before_bodies + 1)),${after_bodies}p" "$FIXTURE/mock-bodies.log" > "$FIXTURE/bodies-$label.log"
  fi
  log "phase ${label}: bodies=$((after_bodies - before_bodies))"
}

run_phase A start

# Session count after phase A (the continuation must reuse this one session).
db_sessions() {
  python3 - "$FIXTURE" <<'PY'
import glob, sqlite3, sys
fix = sys.argv[1]
dbs = glob.glob(f"{fix}/home/.local/share/opencode/*.db")
if not dbs:
    print("0 0")
    raise SystemExit
con = sqlite3.connect(f"file:{dbs[0]}?mode=ro", uri=True)
tables = [r[0] for r in con.execute("select name from sqlite_master where type='table'")]
sessions = messages = 0
for name in tables:
    cols = [r[1] for r in con.execute(f'pragma table_info("{name}")')]
    if "id" in cols and "parent_id" in cols:
        sessions = con.execute(f'select count(*) from "{name}"').fetchone()[0]
    if "session_id" in cols:
        messages = max(messages, con.execute(f'select count(*) from "{name}"').fetchone()[0])
con.close()
print(sessions, messages)
PY
}
read -r SESSIONS_A MESSAGES_A <<< "$(db_sessions)"
note "phase A fixture DB: sessions=${SESSIONS_A} messages=${MESSAGES_A}"

write_config 1h
run_phase B continue
read -r SESSIONS_B MESSAGES_B <<< "$(db_sessions)"
note "phase B fixture DB: sessions=${SESSIONS_B} messages=${MESSAGES_B}"

python3 - "$FIXTURE" "$EXPECT_A" "$EXPECT_B" "$SESSIONS_A" "$SESSIONS_B" "$MESSAGES_A" "$MESSAGES_B" > "$FIXTURE/assertions.txt" <<'PY'
import hashlib, json, sys
fix, expect_a, expect_b, sessions_a, sessions_b, messages_a, messages_b = sys.argv[1:8]
sessions_a, sessions_b, messages_a, messages_b = int(sessions_a), int(sessions_b), int(messages_a), int(messages_b)
MARK = "[runtime] monolith v2 — common card"

def load(name):
    out = []
    try:
        for line in open(f"{fix}/bodies-{name}.log", encoding="utf-8", errors="replace"):
            line = line.strip()
            if not line:
                continue
            try:
                body = json.loads(line)
            except Exception:
                continue
            if body.get("tools"):
                out.append(body)
    except FileNotFoundError:
        pass
    return out

def facts(body):
    system = body.get("system") or []
    parts = [p for p in system if isinstance(p, dict) and isinstance(p.get("text"), str)]
    monos = [p for p in parts if p["text"].startswith(MARK)]
    digest = hashlib.sha256(monos[0]["text"].encode("utf-8")).hexdigest() if len(monos) == 1 else None
    hint = None
    if len(monos) == 1:
        hint = monos[0].get("cache_control", monos[0].get("cache"))
    return len(monos), digest, hint

a = load("A")
b = load("B")
print(f"INFO: agent-loop requests: phase A={len(a)} phase B={len(b)}")
if not a:
    print("FAIL: phase A captured no agent-loop request")
if not b:
    print("FAIL: phase B captured no agent-loop request")

def check(phase, bodies, expected_ttl, label):
    digests = []
    for i, body in enumerate(bodies, 1):
        count, digest, hint = facts(body)
        if count != 1 or digest is None:
            print(f"FAIL: {label}: request {i}: expected one monolith part, got {count}")
            continue
        digests.append(digest)
        print(f"INFO: {label}: request {i}: prefix sha256={digest} cache_control={json.dumps(hint)}")
        if not isinstance(hint, dict) or hint.get("type") != "ephemeral" or hint.get("ttl") != expected_ttl:
            print(f"FAIL: {label}: request {i}: hint {json.dumps(hint)} != {{'type': 'ephemeral', 'ttl': {expected_ttl!r}}}")
        else:
            print(f"PASS: {label}: request {i}: hint is {{type: ephemeral, ttl: {expected_ttl}}}")
    return digests

da = check("phase A", a, expect_a, "phase A")
db = check("phase B", b, expect_b, "phase B")
if da and db and all(d == da[0] for d in da + db):
    print("PASS: the monolith prefix bytes are identical before and after the TTL change")
    print(f"INFO: stable prefix sha256={da[0]}")
else:
    print("FAIL: the monolith prefix bytes changed together with the TTL (expected only the hint to change)")

# Continuation evidence: phase B carries the phase A user prompt in its message history.
carry = any("PROBE-TTL-A" in json.dumps(body, ensure_ascii=False) for body in b)
if carry:
    print("PASS: phase B requests carry the phase-A prompt (same conversation prefix)")
else:
    print("FAIL: phase B requests do not carry the phase-A prompt (continuation not proven)")

if sessions_a == 1 and sessions_b == 1:
    print("PASS: the fixture DB holds exactly one session after both phases (--continue reused it)")
else:
    print(f"FAIL: fixture DB session counts A={sessions_a} B={sessions_b} (expected 1 and 1)")
if messages_b > messages_a:
    print(f"PASS: the same session gained messages after the TTL change ({messages_a} -> {messages_b})")
else:
    print(f"FAIL: session message count did not grow ({messages_a} -> {messages_b})")

# Usage: mock-supplied and constant; explicitly not invalidation evidence.
try:
    lines = [l.strip() for l in open(f"{fix}/mock-requests.log", encoding="utf-8") if "RESP anthropic" in l]
except FileNotFoundError:
    lines = []
values = set()
for line in lines:
    try:
        usage = line.split("usage=", 1)[1]
        values.add(usage)
    except Exception:
        pass
if lines:
    print(f"INFO: mock-supplied usage objects observed={len(values)} distinct shape(s); values are constant by construction")
    print(f"INFO: example mock usage={next(iter(values), 'n/a')}")
else:
    print("FAIL: no mock responses recorded")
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

unknown "whether the provider invalidated the cached prefix when the hint changed 5m -> 1h is NOT observable through a loopback mock (the mock has no server-side cache and returns constant usage)"
unknown "the one-time rewrite cost is NOT observable here; no cost constant is recorded by this probe"
notrun "real-provider measurement recipe: run the same session on a live Anthropic account, change cache.ttl 5m -> 1h, then compare provider-reported cache_creation_input_tokens / cache_read_input_tokens on the request immediately after the change (a creation spike / read drop is the invalidation signature)"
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
