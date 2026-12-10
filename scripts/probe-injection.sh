#!/usr/bin/env bash
# scripts/probe-injection.sh — P1-3 live probe: the monolith system part.
#
# WHAT IT PROVES (v2 standalone, hermetic):
#   1. The plugin injects EXACTLY ONE monolith system part per agent-loop request.
#   2. That part is at index 0 of the provider `system` array.
#   3. Its bytes are the deterministic assembly of the frozen gate-card artifacts
#      (common card + orchestrator profile + brief template for this fixture).
#   4. The next agent-loop request (after the scripted shell tool round-trip)
#      repeats the part — per-request injection, not one-shot.
#   5. Config problems trail the monolith as a separate part and are not part of
#      the cached bytes.
#   6. It records the exact wire shape (part type + cache hint) as sent to an
#      Anthropic-compatible provider, and the read-only live-service version row
#      via exactly one `opencode api get /api/info` GET (R-PR9-2).
#
# HERMETICITY: fixture HOME (config + DB + skills) under mktemp -d, loopback mock
# provider, plugin loaded from plugin-package, every opencode process runs with
# `env -i` and `--standalone`. The live config, DB, and service are untouched.
# Scratch stays under /tmp/opencode.
#
# Usage: scripts/probe-injection.sh [--keep]
# Env:   OPENCODE_BIN (default: opencode), SCRATCH_ROOT, PROBE_DRY_RUN=1,
#        PROBE_BROKEN=1 (red fixture: a wrong expected digest must FAIL),
#        PROBE_SKIP_LIVE_API=1 (records NOT RUN for the 2.64.0 row).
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

log() { echo "[probe-injection] $*"; }
die() { echo "ERROR: $*" >&2; exit 2; }

[[ -d "$PACKAGE_DIR" ]] || die "package layout missing: $PACKAGE_DIR"
[[ -f "$MOCK_TS" ]] || die "scripted mock missing: $MOCK_TS"
for f in common-card-v2.txt orchestrator-profile-v2.txt brief-template-v2.txt; do
  [[ -f "$REPO_DIR/gate-card/$f" ]] || die "gate-card fixture missing: gate-card/$f"
done

if [[ "$DRY_RUN" == "1" ]]; then
  echo "DRY RUN — probe-injection (no processes created)"
  echo "  fixture: mktemp -d ${SCRATCH_ROOT}/probe-injection.XXXXXX (HOME/DB isolated)"
  echo "  padding: fixture MEMORY.md padded to 210000 bytes via profiles.orchestrator.memory (>200 KiB monolith)"
  echo "  provider: anthropic-compatible -> loopback probe-mock-scripted.ts (scenario=inject)"
  echo "  phases: (1) fixture config (prepend + orchestrator card + memory profile + invalid cache.ttl to force a trailing problem)"
  echo "         (2) one standalone agent run with a scripted shell round-trip => two provider requests"
  echo "         (3) assert one monolith part at system[0], expected assembly digest, repeat on request 2, problems trailing"
  echo "         (4) exactly one read-only GET: opencode api get /api/info (2.64.0 row)"
  echo "  budget: 1 opencode run (<=180s), 1 local mock, 1 optional live-service GET"
  echo "  assertions: monolith count=1; index=0; bytes=expected; second request repeats; problems trailing; wire shape recorded"
  [[ "$BROKEN" == "1" ]] && echo "  PROBE_BROKEN=1: the expected digest is deliberately corrupted (red fixture)"
  exit 0
fi

command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "'${OPENCODE_BIN}' CLI not found"
command -v bun >/dev/null 2>&1 || die "'bun' not found (mock provider)"
command -v python3 >/dev/null 2>&1 || die "'python3' not found (JSON evidence parser)"

VERSION="$("$OPENCODE_BIN" --version 2>/dev/null || true)"
[[ -n "$VERSION" ]] || die "opencode --version produced no output"
log "runtime version: ${VERSION}"
if [[ "$VERSION" != *"2.3.2"* ]]; then
  note "COHORT DRIFT: the plan labels this cohort v2.3.2; the installed standalone binary reports ${VERSION}. Results are labeled with the actual version."
fi

mkdir -p "$SCRATCH_ROOT" 2>/dev/null || die "cannot create scratch root: $SCRATCH_ROOT"
FIXTURE="$(mktemp -d "${SCRATCH_ROOT}/probe-injection.XXXXXX")"
[[ -n "$FIXTURE" && -d "$FIXTURE" ]] || die "mktemp failed under $SCRATCH_ROOT"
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
mkdir -p "$FIXTURE/home/.config/opencode/skills/probe-domain" "$FIXTURE/home/.config/opencode/skills/probe-extra"
printf '%s\n' "# probe-domain" > "$FIXTURE/home/.config/opencode/skills/probe-domain/SKILL.md"
printf '%s\n' "# probe-extra" > "$FIXTURE/home/.config/opencode/skills/probe-extra/SKILL.md"
printf '%s\n' "# fixture AGENTS.md — PR9-AGENTS-MARKER-INJECTION" > "$FIXTURE/home/.config/opencode/AGENTS.md"

# Documented large fixture: the orchestrator memory profile is enabled, so the monolith
# includes this 210000-byte MEMORY.md plus the two workflow files. Total monolith size is
# therefore > 200 KiB, which makes truncation/drop observable on the wire.
PAD_BYTES="$(python3 - "$FIXTURE" <<'PY'
import pathlib, sys
home = pathlib.Path(sys.argv[1]) / "home" / ".config" / "opencode"
(home / "memory" / "topics").mkdir(parents=True, exist_ok=True)
text = ["# Fixture MEMORY.md — PR-9 injection padding (documented 210000-byte fixture)\n"]
size = len(text[0].encode("utf-8"))
i = 0
while size < 210000:
    line = f"- [pad] line {i:05d} — deterministic PR-9 injection padding content for the monolith fixture.\n"
    text.append(line)
    size += len(line.encode("utf-8"))
    i += 1
body = "".join(text).encode("utf-8")[:210000].decode("utf-8")
(home / "MEMORY.md").write_text(body, encoding="utf-8")
(home / "memory" / "topics" / "workflow.md").write_text("# workflow (fixture)\nread before dispatch\n", encoding="utf-8")
(home / "memory" / "topics" / "workflow-git-pr.md").write_text("# workflow-git-pr (fixture)\nbranch -> PR -> squash-merge\n", encoding="utf-8")
print(len(body.encode("utf-8")))
PY
)"
[[ "$PAD_BYTES" == "210000" ]] || die "fixture padding failed (got '${PAD_BYTES}' bytes)"
note "fixture monolith padding: MEMORY.md=${PAD_BYTES} bytes (+ gate-card artifacts + two workflow files) => >200 KiB"

# --- loopback mock provider (Anthropic Messages wire, body capture) ---
env MOCK_LOG="$FIXTURE/mock-requests.log" \
  MOCK_LOG_BODY="$FIXTURE/mock-bodies.log" \
  MOCK_SCENARIO=inject \
  MOCK_MEMORY_DIR="$FIXTURE/home/.config/opencode" \
  bun "$MOCK_TS" > "$FIXTURE/mock.out" 2> "$FIXTURE/mock.err" &
MOCK_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  grep -q PROBE_MOCK_PORT "$FIXTURE/mock.out" 2>/dev/null && break
  sleep 0.5
done
MOCK_PORT="$(grep -oE 'PROBE_MOCK_PORT=[0-9]+' "$FIXTURE/mock.out" 2>/dev/null | cut -d= -f2)"
[[ -n "$MOCK_PORT" ]] || { cat "$FIXTURE/mock.err" >&2; die "mock provider did not report a port"; }
log "mock provider: 127.0.0.1:${MOCK_PORT}"

cat > "$FIXTURE/home/.config/opencode/opencode.json" <<EOF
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
        "paths": {
          "memoryIndex": "${FIXTURE}/home/.config/opencode/MEMORY.md",
          "memoryTree": "${FIXTURE}/home/.config/opencode/memory"
        },
        "profiles": { "orchestrator": { "card": true, "memory": true } },
        "cache": { "ttl": "2h" },
        "gates": { "leafDispatch": true }
      }
    }
  ]
}
EOF

# Expected assembly (dispatch-policy.ts:joinMonolithSections with card + orchestrator
# profile + the fixture memory inputs + brief template).
python3 - "$REPO_DIR/gate-card" "$FIXTURE/home/.config/opencode" > "$FIXTURE/expected.txt" <<'PY'
import hashlib, sys
cards, home = sys.argv[1], sys.argv[2]
files = [f"{cards}/common-card-v2.txt", f"{cards}/orchestrator-profile-v2.txt",
         f"{home}/MEMORY.md", f"{home}/memory/topics/workflow.md",
         f"{home}/memory/topics/workflow-git-pr.md", f"{cards}/brief-template-v2.txt"]
parts = [open(name, "rb").read().decode("utf-8") for name in files]
text = "\n\n".join(part.rstrip("\n") for part in parts) + "\n"
print(hashlib.sha256(text.encode("utf-8")).hexdigest())
print(len(text.encode("utf-8")))
PY
EXPECTED_HASH="$(sed -n '1p' "$FIXTURE/expected.txt")"
EXPECTED_BYTES="$(sed -n '2p' "$FIXTURE/expected.txt")"
if [[ "$BROKEN" == "1" ]]; then
  EXPECTED_HASH="0000000000000000000000000000000000000000000000000000000000000000"
  note "PROBE_BROKEN=1: expected digest corrupted — the byte assertion must FAIL"
fi
log "expected assembly: sha256=${EXPECTED_HASH} bytes=${EXPECTED_BYTES}"

run_once() {
  (
    cd "$FIXTURE/project"
    env -i HOME="$FIXTURE/home" PATH="$PATH" TERM=xterm \
      timeout 180 "$OPENCODE_BIN" run --standalone --auto \
      "PROBE-INJECT-USER Use the shell tool to run exactly: echo PROBE-INJECT-OK. Then report the exact tool result you received, verbatim." \
      > "$FIXTURE/run.log" 2>&1
  )
}

ATTEMPT=1
OK=0
while [[ $ATTEMPT -le 3 && $OK -eq 0 ]]; do
  log "attempt $ATTEMPT/3: fresh standalone process"
  run_once
  if grep -q 'PROBE-INJECT-OK' "$FIXTURE/run.log" 2>/dev/null && [[ -s "$FIXTURE/mock-bodies.log" ]]; then
    OK=1
  else
    note "attempt $ATTEMPT incomplete (run.log/mock-bodies) — retrying"
    ATTEMPT=$((ATTEMPT + 1))
    [[ $ATTEMPT -le 3 ]] && sleep 2
  fi
done
if [[ $OK -eq 0 ]]; then
  KEEP=1
  fail "no completed agent run with captured provider requests; fixture: $FIXTURE"
fi
log "mock requests served: $(grep -c . "$FIXTURE/mock-requests.log" 2>/dev/null || echo 0)"

# --- parse captured Anthropic request bodies ---
set +e
python3 - "$FIXTURE/mock-bodies.log" "$EXPECTED_HASH" "$EXPECTED_BYTES" <<'PY' > "$FIXTURE/assertions.txt"
import hashlib, json, sys
path, expected_hash, expected_bytes = sys.argv[1], sys.argv[2], int(sys.argv[3])
MARK = "[runtime] monolith v2"
PROBLEM = "dispatch-policy config problems:"
bodies = []
try:
    for line in open(path, encoding="utf-8", errors="replace"):
        line = line.strip()
        if not line:
            continue
        try:
            bodies.append(json.loads(line))
        except Exception:
            pass
except FileNotFoundError:
    bodies = []

def system_parts(body):
    system = body.get("system")
    if not isinstance(system, list):
        return []
    return [p for p in system if isinstance(p, dict) and isinstance(p.get("text"), str)]

loop = []
for body in bodies:
    parts = system_parts(body)
    joined = "\n".join(p["text"] for p in parts)
    messages = body.get("messages")
    user_text = ""
    if isinstance(messages, list):
        for m in messages:
            if not isinstance(m, dict) or m.get("role") != "user":
                continue
            content = m.get("content")
            if isinstance(content, str):
                user_text += content + "\n"
            elif isinstance(content, list):
                for c in content:
                    if isinstance(c, dict) and c.get("type") == "text":
                        user_text += str(c.get("text", "")) + "\n"
    if MARK in joined and ("PROBE-INJECT-USER" in user_text or body.get("tools")):
        loop.append(body)

print(f"INFO: captured bodies={len(bodies)} agent-loop candidates={len(loop)}")
mono_ok = 0
for i, body in enumerate(loop, 1):
    parts = system_parts(body)
    monos = [(idx, p) for idx, p in enumerate(parts) if p["text"].startswith(MARK)]
    print(f"INFO: request {i}: system_parts={len(parts)} monolith_parts={len(monos)}")
    if len(monos) != 1:
        print(f"FAIL: request {i}: expected exactly one monolith part, got {len(monos)}")
        continue
    idx, mono = monos[0]
    if idx != 0:
        print(f"FAIL: request {i}: monolith is at system index {idx}, expected 0")
    else:
        print(f"PASS: request {i}: exactly one monolith part at system index 0")
    digest = hashlib.sha256(mono["text"].encode("utf-8")).hexdigest()
    size = len(mono["text"].encode("utf-8"))
    print(f"INFO: request {i}: monolith sha256={digest} bytes={size}")
    if digest == expected_hash:
        print(f"PASS: request {i}: monolith bytes equal the deterministic assembly")
        mono_ok += 1
    else:
        print(f"FAIL: request {i}: monolith bytes differ from the expected assembly (expected {expected_hash})")
    if size >= 204800:
        print(f"PASS: request {i}: monolith exceeds 200 KiB (padded fixture, {size} bytes)")
    else:
        print(f"FAIL: request {i}: monolith is {size} bytes, expected the padded fixture (>200 KiB)")
    wire = {k: mono.get(k) for k in ("type", "cache", "cache_control") if k in mono}
    print(f"INFO: request {i}: full wire part shape={json.dumps(wire)}")
    hint = mono.get("cache_control", mono.get("cache"))
    if hint is not None:
        print(f"PASS: request {i}: cache hint present on the monolith part: {json.dumps(hint)}")
    else:
        print(f"FAIL: request {i}: no cache hint on the monolith part")
    problems = [(pidx, p) for pidx, p in enumerate(parts) if p["text"].startswith(PROBLEM)]
    if problems:
        pidx, problem = problems[0]
        if pidx > idx:
            print(f"PASS: request {i}: config problems part trails the monolith (index {pidx} > {idx})")
        else:
            print(f"FAIL: request {i}: config problems part at index {pidx} is not after the monolith")
        if PROBLEM not in mono["text"]:
            print(f"PASS: request {i}: config problems text is not part of the monolith bytes")
        else:
            print(f"FAIL: request {i}: config problems text leaked into the monolith bytes")
        print(f"INFO: request {i}: problems text={problem['text'][:180]}")
    else:
        print(f"FAIL: request {i}: no trailing config-problems part observed (invalid cache.ttl fixture)")
if len(loop) >= 2 and mono_ok == len(loop):
    print(f"PASS: the monolith was repeated on all {len(loop)} agent-loop requests (per-request, not one-shot)")
elif len(loop) < 2:
    print(f"FAIL: expected >=2 agent-loop requests, captured {len(loop)}")
else:
    print("FAIL: per-request repetition not proven (a request failed the byte/index check)")
PY
PY_RC=${PIPESTATUS[0]}
while IFS= read -r line; do
  case "$line" in
    PASS:*) pass "${line#PASS: }" ;;
    FAIL:*) fail "${line#FAIL: }" ;;
    INFO:*) note "${line#INFO: }" ;;
    \[UNKNOWN\]:*) unknown "${line#\[UNKNOWN\]: }" ;;
  esac
done < "$FIXTURE/assertions.txt"
[[ $PY_RC -eq 0 ]] || fail "evidence parser exited ${PY_RC}"

# --- R-PR9-2: exactly one read-only live-service GET ---
if [[ "${PROBE_SKIP_LIVE_API:-0}" == "1" ]]; then
  notrun "2.64.0 live-service row skipped by PROBE_SKIP_LIVE_API=1; exact command: opencode api get /api/info"
else
  API_OUT="$(timeout 20 "$OPENCODE_BIN" api get /api/info 2>&1)"
  API_RC=$?
  if [[ $API_RC -eq 0 ]]; then
    echo "INFO: live service /api/info (read-only GET): ${API_OUT}"
  else
    notrun "2.64.0 live-service row: service unreachable or would need approval (exit ${API_RC}: ${API_OUT}); exact command: opencode api get /api/info"
  fi
fi

log "runtime: ${VERSION}"
if [[ $FAILS -eq 0 ]]; then
  log "PASS — ${PASSES} assertions passed"
  exit 0
fi
KEEP=1
log "FAIL — ${FAILS} failed, ${PASSES} passed; fixture: $FIXTURE"
exit 1
