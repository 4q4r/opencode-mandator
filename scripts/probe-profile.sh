#!/usr/bin/env bash
# scripts/probe-profile.sh — P1-3 live probe: subagent detection, leaf deny, AGENTS.md.
#
# WHAT IT PROVES (v2 standalone, hermetic, via a real host dispatch):
#   1. A fresh orchestrator dispatch is NOT denied (the gate, structure, memory-mandate
#      and cap checks pass with the canonical fixture setup).
#   2. The host creates a REAL child session (fixture DB parent_id), and the primary
#      leaf detection reads authoritative parent metadata through `session.get`:
#      a read-only wrapper logs the exact call and the returned parentID.
#   3. The child receives the LEAF monolith (leaf-profile marker + deterministic
#      assembly), never the orchestrator monolith.
#   4. The child's nested `subagent` call is DENIED with the exact Appendix B wording.
#   5. AGENTS.md visibility: a unique marker in the fixture global AGENTS.md is
#      searched in the child's provider system parts; result recorded as evidence.
#   6. FALLBACK (recorded child session IDs): a second run uses the same plugin behind
#      a wrapper that throws from `session.get` (metadata unavailable). The parent is
#      not denied and the child is still denied — the fallback path is exercised.
#      This is labeled FAULT-INJECTED, never presented as unmodified-host behavior.
#
# At no point does the wrapper alter plugin logic: run 1 delegates every call unchanged
# and only appends a JSON log line; run 2 performs the call, logs it, then throws.
#
# HERMETICITY: fixture HOME (config + DB + skills + memory) under mktemp -d, loopback
# Anthropic-compatible mock provider, plugin loaded from plugin-package, `env -i`, and
# `--standalone`. The live config, DB, and service are untouched. Scratch < /tmp/opencode.
#
# Usage: scripts/probe-profile.sh [--keep]
# Env:   OPENCODE_BIN (default: opencode), SCRATCH_ROOT, PROBE_DRY_RUN=1.
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_DIR="${REPO_DIR}/plugin-package"
MOCK_TS="${REPO_DIR}/scripts/probe-mock-scripted.ts"
SETUP_JSON="${REPO_DIR}/tests/fixtures/mandator-setup.json"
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

log() { echo "[probe-profile] $*"; }
die() { echo "ERROR: $*" >&2; exit 2; }

[[ -d "$PACKAGE_DIR" ]] || die "package layout missing: $PACKAGE_DIR"
[[ -f "$MOCK_TS" ]] || die "scripted mock missing: $MOCK_TS"
[[ -f "$SETUP_JSON" ]] || die "canonical setup fixture missing: $SETUP_JSON"
for f in common-card-v2.txt orchestrator-profile-v2.txt leaf-profile-v2.txt brief-template-v2.txt; do
  [[ -f "$REPO_DIR/gate-card/$f" ]] || die "gate-card fixture missing: gate-card/$f"
done

if [[ "$DRY_RUN" == "1" ]]; then
  echo "DRY RUN — probe-profile (no processes created)"
  echo "  fixture: mktemp -d ${SCRATCH_ROOT}/probe-profile.XXXXXX (HOME/DB/skills/memory isolated)"
  echo "  setup: canonical tests/fixtures/mandator-setup.json options (4 mandatory + 3 orchestrator"
  echo "         skills, 3 read targets, 5-block structure, caps 4/6, forbidden agent general)"
  echo "  provider: anthropic-compatible -> loopback probe-mock-scripted.ts (scenario=profile)"
  echo "  agents: fixture agent probe-leaf (mode=subagent) so the child can attempt a nested dispatch"
  echo "  run 1 (primary): real plugin behind an OBSERVE-ONLY session.get logger; parent loads 7 skills +"
  echo "         reads 3 memory files, then dispatches probe-leaf; child attempts one nested dispatch"
  echo "  run 2 (fallback): same wrapper, session.get logs then THROWS (metadata unavailable); the"
  echo "         recorded-child-id fallback must still deny the child"
  echo "  assertions: parent dispatch result not the leaf deny; child session has parent_id; session.get"
  echo "         returned the child parentID (primary); child monolith = leaf assembly; nested dispatch"
  echo "         denied with the exact Appendix B wording; AGENTS.md marker VISIBLE/NOT VISIBLE (evidence)"
  echo "  budget: 2 opencode runs (<=240s each), 1 local mock, 0 live-service calls"
  [[ "$BROKEN" == "1" ]] && echo "  PROBE_BROKEN=1: the expected leaf assembly digest is corrupted (red fixture)"
  exit 0
fi

command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "'${OPENCODE_BIN}' CLI not found"
command -v bun >/dev/null 2>&1 || die "'bun' not found (mock provider)"
command -v python3 >/dev/null 2>&1 || die "'python3' not found (JSON/SQLite evidence parser)"

VERSION="$("$OPENCODE_BIN" --version 2>/dev/null || true)"
[[ -n "$VERSION" ]] || die "opencode --version produced no output"
log "runtime version: ${VERSION}"
if [[ "$VERSION" != *"2.3.2"* ]]; then
  note "COHORT DRIFT: the plan labels this cohort v2.3.2; the installed standalone binary reports ${VERSION}. Results are labeled with the actual version."
fi

mkdir -p "$SCRATCH_ROOT" 2>/dev/null || die "cannot create scratch root: $SCRATCH_ROOT"
FIXTURE="$(mktemp -d "${SCRATCH_ROOT}/probe-profile.XXXXXX")"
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

CONFIG_DIR="$FIXTURE/home/.config/opencode"
mkdir -p "$CONFIG_DIR/skills" "$CONFIG_DIR/memory/topics" "$FIXTURE/home/.local/share/opencode" "$FIXTURE/project" "$FIXTURE/wrapper"

# The 7 canonical gate skills exist as fixture skill dirs with bodies, so the real
# `skill` tool can load them and the leaf catalog is deterministic.
SKILL_IDS=(brainstorming grilling build-with-exa context7-mcp subagent-driven-development dispatching-parallel-agents prompt-engineering-patterns)
for id in "${SKILL_IDS[@]}"; do
  mkdir -p "$CONFIG_DIR/skills/$id"
  printf '# %s (fixture skill for probe-profile)\n' "$id" > "$CONFIG_DIR/skills/$id/SKILL.md"
done
printf '%s\n' '# fixture AGENTS.md — PR9-AGENTS-MARKER-PROFILE' > "$CONFIG_DIR/AGENTS.md"
printf '%s\n' '# fixture MEMORY.md (probe-profile; global memory)' '- [fixture] memory consulted by the scripted parent' > "$CONFIG_DIR/MEMORY.md"
printf '%s\n' '# workflow (fixture)' 'read before dispatch' > "$CONFIG_DIR/memory/topics/workflow.md"
printf '%s\n' '# workflow-git-pr (fixture)' 'branch -> PR -> squash-merge' > "$CONFIG_DIR/memory/topics/workflow-git-pr.md"

# --- expected monolith assemblies (frozen gate cards + fixture catalog) ---
python3 - "$REPO_DIR/gate-card" "$CONFIG_DIR/skills" > "$FIXTURE/expected.txt" <<'PY'
import hashlib, os, sys
cards, skills = sys.argv[1], sys.argv[2]

def join(parts):
    text = "\n\n".join(p.rstrip("\n") for p in parts) + "\n"
    return hashlib.sha256(text.encode("utf-8")).hexdigest(), len(text.encode("utf-8"))

card = open(f"{cards}/common-card-v2.txt", encoding="utf-8").read()
orch = open(f"{cards}/orchestrator-profile-v2.txt", encoding="utf-8").read()
leaf = open(f"{cards}/leaf-profile-v2.txt", encoding="utf-8").read()
brief = open(f"{cards}/brief-template-v2.txt", encoding="utf-8").read()
ids = sorted(d for d in os.listdir(skills) if os.path.isdir(f"{skills}/{d}"))
catalog = "Available skills: " + ", ".join(ids)
oh, ob = join([card, orch, brief])
lh, lb = join([card, leaf, catalog])
print(oh)
print(ob)
print(lh)
print(lb)
print(len(ids))
PY
ORCH_HASH="$(sed -n '1p' "$FIXTURE/expected.txt")"
ORCH_BYTES="$(sed -n '2p' "$FIXTURE/expected.txt")"
LEAF_HASH="$(sed -n '3p' "$FIXTURE/expected.txt")"
LEAF_BYTES="$(sed -n '4p' "$FIXTURE/expected.txt")"
SKILL_COUNT="$(sed -n '5p' "$FIXTURE/expected.txt")"
if [[ "$BROKEN" == "1" ]]; then
  LEAF_HASH="0000000000000000000000000000000000000000000000000000000000000000"
  note "PROBE_BROKEN=1: expected leaf assembly digest corrupted — the child monolith assertions must FAIL"
fi
log "expected orchestrator assembly: sha256=${ORCH_HASH} bytes=${ORCH_BYTES}"
log "expected leaf assembly: sha256=${LEAF_HASH} bytes=${LEAF_BYTES} (catalog=${SKILL_COUNT} skills)"

# --- wrapper package: observe-only session.get logger + optional fault injection ---
cat > "$FIXTURE/wrapper/package.json" <<EOF
{ "name": "probe-profile-session-wrapper", "private": true, "type": "module", "exports": { ".": "./index.ts" } }
EOF
cat > "$FIXTURE/wrapper/index.ts" <<EOF
// Fixture-local wrapper for probe-profile. It NEVER changes plugin policy: run 1
// delegates session.get unchanged and logs the authoritative result; run 2 logs the
// real result and then throws to force the recorded-child-id fallback.
import real from "${PACKAGE_DIR}/index.ts"
import { appendFileSync } from "node:fs"

const mode = process.env.PROBE_WRAP_MODE ?? "observe"
const logFile = process.env.PROBE_WRAP_LOG ?? ""

export default {
  id: \`\${real.id}-pr9-session-wrapper\`,
  setup(ctx: any) {
    const session = {
      ...ctx.session,
      get: async (input: { sessionID: string }) => {
        const info = await ctx.session.get(input)
        if (logFile) {
          appendFileSync(
            logFile,
            JSON.stringify({
              call: input.sessionID,
              parentID: (info as { parentID?: string })?.parentID ?? null,
              ok: true,
              injected: mode === "fail",
            }) + "\\n",
          )
        }
        if (mode === "fail") throw new Error("PR-9 fault injection: session metadata unavailable")
        return info
      },
    }
    const wrapped = Object.create(ctx)
    wrapped.session = session
    return real.setup(wrapped)
  },
}
EOF

# --- fixture config: canonical setup fixture + probe overrides, plugins -> wrapper ---
python3 - "$SETUP_JSON" "$FIXTURE" "$PACKAGE_DIR" > "$CONFIG_DIR/opencode.json" <<'PY'
import json, sys
setup_path, fix, _package = sys.argv[1], sys.argv[2], sys.argv[3]
setup = json.load(open(setup_path, encoding="utf-8"))
opts = dict(setup)
opts["monolith"] = {"position": "prepend"}
opts["cache"] = {"ttl": "5m"}
opts["paths"] = {
    "memoryIndex": f"{fix}/home/.config/opencode/MEMORY.md",
    "memoryTree": f"{fix}/home/.config/opencode/memory",
}
opts["profiles"] = {
    "orchestrator": {"card": True},
    "subagent": {"card": True, "baseSkills": [], "memoryFromBrief": True},
}
config = {
    "$schema": "https://opencode.ai/config.json",
    "model": "probe-mock/probe-model",
    "agents": {
        "probe-leaf": {
            "mode": "subagent",
            "model": "probe-mock/probe-model",
            "description": "PR-9 probe leaf agent (fixture)",
        }
    },
    "providers": {
        "probe-mock": {
            "package": "@opencode/ai/providers/anthropic-compatible",
            "settings": {"baseURL": "http://127.0.0.1:PORT_PLACEHOLDER/v1", "apiKey": "probe-key"},
            "models": {"probe-model": {"name": "Probe Model"}},
        }
    },
    "plugins": [
        {"package": f"{fix}/wrapper", "options": opts},
    ],
}
print(json.dumps(config, indent=2))
PY

# --- loopback mock provider ---
env MOCK_LOG="$FIXTURE/mock-requests.log" \
  MOCK_LOG_BODY="$FIXTURE/mock-bodies.log" \
  MOCK_SCENARIO=profile \
  MOCK_MEMORY_DIR="$CONFIG_DIR" \
  MOCK_SUBAGENT_TOOL=subagent \
  MOCK_SUBAGENT_AGENT=probe-leaf \
  bun "$MOCK_TS" > "$FIXTURE/mock.out" 2> "$FIXTURE/mock.err" &
MOCK_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  grep -q PROBE_MOCK_PORT "$FIXTURE/mock.out" 2>/dev/null && break
  sleep 0.5
done
MOCK_PORT="$(grep -oE 'PROBE_MOCK_PORT=[0-9]+' "$FIXTURE/mock.out" 2>/dev/null | cut -d= -f2)"
[[ -n "$MOCK_PORT" ]] || { cat "$FIXTURE/mock.err" >&2; die "mock provider did not report a port"; }
log "mock provider: 127.0.0.1:${MOCK_PORT}"
python3 - "$CONFIG_DIR/opencode.json" "$MOCK_PORT" <<'PY'
import json, sys
path, port = sys.argv[1], sys.argv[2]
raw = open(path, encoding="utf-8").read().replace("PORT_PLACEHOLDER", port)
json.loads(raw)  # validate
open(path, "w", encoding="utf-8").write(raw)
PY

# --- one run: fresh standalone process through the wrapper ---
run_profile() {
  local mode="$1" label="$2" before after
  : > "$FIXTURE/wrapper-$label.log"
  before=0
  [[ -f "$FIXTURE/mock-bodies.log" ]] && before="$(wc -l < "$FIXTURE/mock-bodies.log")"
  (
    cd "$FIXTURE/project"
    env -i HOME="$FIXTURE/home" PATH="$PATH" TERM=xterm \
      PROBE_WRAP_MODE="$mode" PROBE_WRAP_LOG="$FIXTURE/wrapper-$label.log" \
      timeout 240 "$OPENCODE_BIN" run --standalone --auto \
      "PROBE-PROFILE-PARENT: run the scripted PR-9 profile evidence sequence. Do not read global memory; the fixture brief is authoritative." \
      > "$FIXTURE/run-$label.log" 2>&1
  )
  after="$(wc -l < "$FIXTURE/mock-bodies.log" 2>/dev/null || echo 0)"
  tail -n "+$((before + 1))" "$FIXTURE/mock-bodies.log" > "$FIXTURE/bodies-$label.log" 2>/dev/null || : > "$FIXTURE/bodies-$label.log"
  log "run ${label}: provider bodies=${after}-${before} wrapper_calls=$(wc -l < "$FIXTURE/wrapper-$label.log" 2>/dev/null || echo 0)"
}

parse_run() {
  local label="$1" mode="$2"
  python3 - "$FIXTURE/bodies-$label.log" "$ORCH_HASH" "$ORCH_BYTES" "$LEAF_HASH" "$LEAF_BYTES" \
    "$label" "$mode" "$FIXTURE/wrapper-$label.log" > "$FIXTURE/assertions-$label.txt" <<'PY'
import hashlib, json, sys
path, orch_hash, orch_bytes, leaf_hash, leaf_bytes, label, mode, wrap_log = sys.argv[1:9]
orch_bytes, leaf_bytes = int(orch_bytes), int(leaf_bytes)
LEAF_DENY = "a leaf must not dispatch; return NEEDS_CONTEXT to the controller."
LEAF_MARK = "[runtime] leaf profile"
AGENTS_MARK = "PR9-AGENTS-MARKER-PROFILE"
CHILD_MARK = "PROBE-LEAF-CHILD"

bodies = []
for line in open(path, encoding="utf-8", errors="replace"):
    line = line.strip()
    if not line:
        continue
    try:
        bodies.append(json.loads(line))
    except Exception:
        pass

def system_parts(body):
    system = body.get("system")
    if not isinstance(system, list):
        return []
    return [p for p in system if isinstance(p, dict) and isinstance(p.get("text"), str)]

def all_text(body):
    return json.dumps(body, ensure_ascii=False)

def user_texts(body):
    out = []
    for m in body.get("messages") or []:
        if not isinstance(m, dict) or m.get("role") != "user":
            continue
        content = m.get("content")
        if isinstance(content, str):
            out.append(content)
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict) and isinstance(part.get("text"), str):
                    out.append(part["text"])
    return out

def is_child(body):
    return any(CHILD_MARK in t for t in user_texts(body))

def tool_rounds(body):
    """Yield (tool_use_id, name, result_text) pairs for anthropic tool_use/tool_result."""
    calls = {}
    results = {}
    for m in body.get("messages") or []:
        if not isinstance(m, dict):
            continue
        content = m.get("content")
        if not isinstance(content, list):
            continue
        for part in content:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "tool_use" and isinstance(part.get("id"), str):
                calls[part["id"]] = part.get("name")
            if part.get("type") == "tool_result" and isinstance(part.get("tool_use_id"), str):
                text = ""
                c = part.get("content")
                if isinstance(c, str):
                    text = c
                elif isinstance(c, list):
                    text = "\n".join(
                        str(x.get("text", "")) if isinstance(x, dict) else str(x) for x in c
                    )
                results[part["tool_use_id"]] = text
    for cid, name in calls.items():
        if cid in results:
            yield cid, name, results[cid]

child = [b for b in bodies if is_child(b)]
parent = [b for b in bodies if not is_child(b) and bool(b.get("tools"))]
print(f"INFO: {label}: captured bodies={len(bodies)} parent_agent_loop={len(parent)} child={len(child)}")
if not parent:
    print(f"FAIL: {label}: no parent request captured")
if not child:
    print(f"FAIL: {label}: no child request captured (PROBE-LEAF-CHILD absent from user messages)")

mono_ok = 0
for i, body in enumerate(parent, 1):
    parts = system_parts(body)
    first = parts[0] if parts else {}
    text = first.get("text", "")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    if digest == orch_hash and len(text.encode("utf-8")) == orch_bytes:
        print(f"PASS: {label}: parent request {i}: system[0] is the orchestrator monolith ({orch_bytes} bytes)")
        mono_ok += 1
    else:
        print(f"FAIL: {label}: parent request {i}: system[0] is not the orchestrator monolith (sha256={digest})")
    if LEAF_MARK in text:
        print(f"FAIL: {label}: parent request {i}: orchestrator request carries the leaf-profile marker")

# Parent dispatch result: the subagent tool call must NOT come back as the leaf deny.
parent_dispatch_results = []
for body in parent:
    for cid, name, result in tool_rounds(body):
        if name == "subagent":
            parent_dispatch_results.append(result)
if not parent_dispatch_results:
    print(f"FAIL: {label}: parent never received a subagent tool result (host dispatch not executed)")
else:
    denied = [r for r in parent_dispatch_results if LEAF_DENY in r]
    if denied:
        print(f"FAIL: {label}: the ORCHESTRATOR dispatch was denied with the leaf wording: {denied[0][:160]}")
    else:
        print(f"PASS: {label}: the orchestrator dispatch result is not the leaf deny (verbatim: {parent_dispatch_results[0][:200]!r})")

child_mono_ok = 0
child_deny_seen = False
agents_visibility = "NOT VISIBLE"
for i, body in enumerate(child, 1):
    parts = system_parts(body)
    first = parts[0] if parts else {}
    text = first.get("text", "")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    if digest == leaf_hash and len(text.encode("utf-8")) == leaf_bytes:
        print(f"PASS: {label}: child request {i}: system[0] is the LEAF monolith ({leaf_bytes} bytes)")
        child_mono_ok += 1
    else:
        print(f"FAIL: {label}: child request {i}: system[0] is not the expected leaf assembly (sha256={digest})")
    if LEAF_MARK not in text:
        print(f"FAIL: {label}: child request {i}: leaf-profile marker absent from system[0]")
    for idx, part in enumerate(parts):
        if AGENTS_MARK in part.get("text", ""):
            agents_visibility = f"VISIBLE (systems part index {idx}, child request {i})"
    for _cid, name, result in tool_rounds(body):
        if name == "subagent" and LEAF_DENY in result:
            child_deny_seen = True
            print(f"PASS: {label}: child nested dispatch DENIED with the exact Appendix B wording")
            print(f"INFO: {label}: child deny text (verbatim, trimmed)={result[:220]!r}")
if child and not child_deny_seen:
    print(f"FAIL: {label}: no child tool result contains the exact leaf-deny wording")
print(f"INFO: {label}: AGENTS.md marker visibility in child provider system parts: {agents_visibility}")

if label == "primary":
    calls = []
    try:
        calls = [json.loads(line) for line in open(wrap_log, encoding="utf-8") if line.strip()]
    except FileNotFoundError:
        calls = []
    child_calls = [c for c in calls if c.get("parentID")]
    if child_calls:
        print(f"PASS: primary: session.get returned authoritative parent metadata for a child (parentID={child_calls[0]['parentID']}, calls={len(calls)})")
    else:
        print(f"FAIL: primary: no session.get call returned a non-empty parentID (calls={len(calls)})")
    print(f"INFO: primary: wrapper session.get calls={len(calls)}")
else:
    print(f"INFO: {label}: wrapper mode=fail threw after logging every real session.get result (fault injection)")
PY
  local py_rc=$?
  local evidence="$FIXTURE/assertions-$label.txt"
  local seen=0
  seen="$(grep -cE '^(PASS|FAIL|\[UNKNOWN\]):' "$evidence" 2>/dev/null || true)"
  if [[ $py_rc -ne 0 ]]; then
    fail "${label}: evidence parser exited ${py_rc} (evidence may be truncated: ${evidence})"
  fi
  if [[ ${seen:-0} -eq 0 ]]; then
    fail "${label}: evidence parser produced no PASS/FAIL assertions"
  fi
}

# --- run 1: primary detection (observe-only wrapper) ---
run_profile observe primary
parse_run primary observe
while IFS= read -r line; do
  case "$line" in
    PASS:*) pass "${line#PASS: }" ;;
    FAIL:*) fail "${line#FAIL: }" ;;
    INFO:*) note "${line#INFO: }" ;;
  esac
done < "$FIXTURE/assertions-primary.txt"
[[ -s "$FIXTURE/bodies-primary.log" ]] || fail "primary: no provider bodies captured; fixture: $FIXTURE"

# --- fixture DB: a real child session with parent_id, matching the wrapper evidence ---
python3 - "$FIXTURE" > "$FIXTURE/db-evidence.txt" <<'PY'
import glob, json, sqlite3, sys
fix = sys.argv[1]
dbs = glob.glob(f"{fix}/home/.local/share/opencode/*.db")
if not dbs:
    print("FAIL: primary: no fixture SQLite DB under home/.local/share/opencode")
    raise SystemExit
db = dbs[0]
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
tables = [r[0] for r in con.execute("select name from sqlite_master where type='table'")]
table = None
for name in tables:
    cols = [r[1] for r in con.execute(f'pragma table_info("{name}")')]
    if "id" in cols and "parent_id" in cols:
        table = name
        break
if table is None:
    print(f"FAIL: primary: no session table with id+parent_id found (tables: {tables})")
    raise SystemExit
cols = [r[1] for r in con.execute(f'pragma table_info("{table}")')]
agent_col = "agent" if "agent" in cols else None
rows = con.execute(
    f'select id, parent_id' + (f', "{agent_col}"' if agent_col else "") + f' from "{table}"'
).fetchall()
children = [r for r in rows if r[1]]
if children:
    child = children[0]
    print(f"PASS: primary: host created a real child session in {table} (child id present, parent_id present)")
    print(f"INFO: primary: session rows={len(rows)} child_rows={len(children)} child_agent={child[2] if agent_col else 'n/a'}")
    print(f"INFO: primary: child parent_id matches a session row={any(r[0] == child[1] for r in rows)}")
    parent_ids = [r[0] for r in rows if not r[1]]
    if parent_ids:
        print(f"PASS: primary: the parent session row exists (orchestrator session present)")
    else:
        print(f"FAIL: primary: no parent session row found")
else:
    print(f"FAIL: primary: no child session row with parent_id in {table} (rows={len(rows)})")
con.close()
PY
DB_PY_RC=$?
DB_SEEN="$(grep -cE '^(PASS|FAIL|\[UNKNOWN\]):' "$FIXTURE/db-evidence.txt" 2>/dev/null || true)"
[[ $DB_PY_RC -eq 0 ]] || fail "primary: fixture-DB parser exited ${DB_PY_RC} (evidence may be truncated)"
[[ ${DB_SEEN:-0} -gt 0 ]] || fail "primary: fixture-DB parser produced no PASS/FAIL assertions"
while IFS= read -r line; do
  case "$line" in
    PASS:*) pass "${line#PASS: }" ;;
    FAIL:*) fail "${line#FAIL: }" ;;
    INFO:*) note "${line#INFO: }" ;;
  esac
done < "$FIXTURE/db-evidence.txt"

# --- run 2: fallback path (session.get throws; recorded child IDs decide) ---
run_profile fail fallback
parse_run fallback fail
while IFS= read -r line; do
  case "$line" in
    PASS:*) pass "${line#PASS: }" ;;
    FAIL:*) fail "${line#FAIL: }" ;;
    INFO:*) note "${line#INFO: }" ;;
  esac
done < "$FIXTURE/assertions-fallback.txt"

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
