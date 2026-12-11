#!/usr/bin/env bash
# scripts/ab-gate-card/run.sh — one arm of the PR-12 A/B gate-card dry run.
#
# Creates an ISOLATED fixture HOME/DB/project under /tmp/opencode, starts the loopback
# scripted provider inside the harness, loads the plugin from plugin-package through its
# real resolveOptions, drives the scripted workload, collects metrics with a READ-ONLY
# SQLite connection, and proves the live config is untouched (sha256 before/after).
# Exits non-zero on every fixture, resolution, parity, collection, or isolation failure.
#
# Usage: run.sh --arm a0|a1|a2|a2-auto|a2-5m [--sessions-per-arm N] [--out DIR] [--keep]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../.." && pwd)"
ARMS_DIR="${AB_ARMS_DIR:-$SCRIPT_DIR/arms}"
LIVE_HOME="${AB_LIVE_HOME:-$HOME}"
ARM=""
SESSIONS=2
OUT=""
KEEP=0

die() { echo "ab-gate-card: $*" >&2; exit 1; }
log() { echo "[ab-gate-card] $*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arm) ARM="${2:-}"; shift 2 ;;
    --sessions-per-arm) SESSIONS="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[[ -n "$ARM" ]] || die "missing --arm (a0|a1|a2|a2-auto|a2-5m)"
case "$ARM" in
  a0|a1|a2|a2-auto|a2-5m) ;;
  *) die "unknown arm: $ARM (expected a0|a1|a2|a2-auto|a2-5m)" ;;
esac
[[ -f "$ARMS_DIR/$ARM.json" ]] || die "missing arm config: $ARMS_DIR/$ARM.json"
[[ "$SESSIONS" =~ ^[1-9][0-9]*$ ]] || die "--sessions-per-arm must be a positive integer, got: $SESSIONS"

BUN="$(command -v bun)" || die "bun not found on PATH"
PYTHON="$(command -v python3)" || die "python3 not found on PATH"

if [[ -z "$OUT" ]]; then
  OUT="$(mktemp -d /tmp/opencode/ab-gate-card.XXXXXX)" || die "mktemp failed under /tmp/opencode"
fi
mkdir -p "$OUT" || die "cannot create --out directory: $OUT"
OUT="$(cd "$OUT" && pwd -P)" || die "cannot use --out directory: $OUT"
[[ "$OUT" == /tmp/opencode/* ]] || die "refusing to work outside /tmp/opencode: $OUT"

FIXTURE="$OUT/fixture"
RESULT="$OUT/result"
mkdir -p "$FIXTURE/home/.config/opencode" "$FIXTURE/project/src" "$FIXTURE/db" "$RESULT"
[[ "$FIXTURE" == /tmp/opencode/* ]] || die "fixture escaped /tmp/opencode: $FIXTURE"

cleanup() {
  if [[ $KEEP -eq 1 ]]; then
    log "--keep: fixture preserved at $FIXTURE"
  else
    rm -rf "$FIXTURE"
  fi
}
trap cleanup EXIT

# --- live-config manifest (isolation proof) --------------------------------------
manifest() {
  "$PYTHON" - "$LIVE_HOME" "$1" <<'PY'
import hashlib, json, os, sys
home, dest = sys.argv[1], sys.argv[2]
files = [
    ".config/opencode/AGENTS.md",
    ".config/opencode/MEMORY.md",
    ".config/opencode/opencode.json",
    ".config/opencode/memory/topics/workflow.md",
    ".config/opencode/memory/topics/workflow-git-pr.md",
]
entries = []
for rel in files:
    path = os.path.join(home, rel)
    if os.path.isfile(path):
        with open(path, "rb") as handle:
            digest = hashlib.sha256(handle.read()).hexdigest()
        entries.append({"path": rel, "exists": True, "sha256": digest, "size": os.path.getsize(path)})
    else:
        entries.append({"path": rel, "exists": False, "sha256": None, "size": None})
db = os.path.join(home, ".local/share/opencode/opencode.db")
db_stat = None
if os.path.isfile(db):
    st = os.stat(db)
    db_stat = {"path": db, "size": st.st_size, "mtime_ns": st.st_mtime_ns}
with open(dest, "w", encoding="utf-8") as handle:
    json.dump({"home": home, "configFiles": entries, "liveDb": db_stat}, handle, indent=2, sort_keys=True)
    handle.write("\n")
PY
}

manifest "$RESULT/isolation-before.json"

# --- fixture payload -------------------------------------------------------------
# The monolith embeds real skill bodies and memory files. They are COPIED into the
# fixture (never modified) so A2 assembles a realistic payload while the live tree stays
# read-only; when the source files are absent the fixture gets clearly-marked stubs and
# payload.json records that provenance.
PAYLOAD="$FIXTURE/payload.json"
SKILLS_SRC="$LIVE_HOME/.config/opencode/skills"
MEM_SRC="$LIVE_HOME/.config/opencode"
SKILL_SOURCE="fixture-stub"
MEM_SOURCE="fixture-stub"
COPIED=0
STUBBED=0
mkdir -p "$FIXTURE/home/.config/opencode/skills"
if [[ -d "$SKILLS_SRC" ]]; then
  SKILL_SOURCE="live-copy"
  for dir in "$SKILLS_SRC"/*/; do
    [[ -d "$dir" ]] || continue
    id="$(basename "$dir")"
    [[ "$id" =~ ^[A-Za-z0-9._-]+$ ]] || continue
    mkdir -p "$FIXTURE/home/.config/opencode/skills/$id"
    if [[ -f "$dir/SKILL.md" ]]; then
      cp "$dir/SKILL.md" "$FIXTURE/home/.config/opencode/skills/$id/SKILL.md"
      COPIED=$((COPIED + 1))
    fi
  done
fi
for id in brainstorming grilling build-with-exa context7-mcp subagent-driven-development dispatching-parallel-agents prompt-engineering-patterns webapp-testing; do
  target="$FIXTURE/home/.config/opencode/skills/$id/SKILL.md"
  if [[ ! -f "$target" ]]; then
    mkdir -p "$(dirname "$target")"
    printf '%s\n' "# $id (fixture stub — no live SKILL.md was available)" > "$target"
    STUBBED=$((STUBBED + 1))
  fi
done
mkdir -p "$FIXTURE/home/.config/opencode/memory/topics"
copy_or_stub() {
  local src="$MEM_SRC/$1"
  local dst="$FIXTURE/home/.config/opencode/$1"
  mkdir -p "$(dirname "$dst")"
  if [[ -f "$src" ]]; then
    MEM_SOURCE="live-copy"
    cp "$src" "$dst"
  else
    printf '%s\n' "# fixture stub for $1 — no live file was available" > "$dst"
  fi
}
copy_or_stub "MEMORY.md"
copy_or_stub "memory/topics/workflow.md"
copy_or_stub "memory/topics/workflow-git-pr.md"
"$PYTHON" - "$PAYLOAD" "$SKILL_SOURCE" "$MEM_SOURCE" "$COPIED" "$STUBBED" "$FIXTURE" <<'PY'
import hashlib, json, os, sys
dest, skill_source, mem_source, copied, stubbed, fixture = sys.argv[1:7]
def sha(rel):
    path = os.path.join(fixture, "home/.config/opencode", rel)
    with open(path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()
payload = {
    "skills": {"source": skill_source, "copied": int(copied), "stubbed": int(stubbed)},
    "memory": {"source": mem_source},
    "artifactHashes": {
        "MEMORY.md": sha("MEMORY.md"),
        "memory/topics/workflow.md": sha("memory/topics/workflow.md"),
        "memory/topics/workflow-git-pr.md": sha("memory/topics/workflow-git-pr.md"),
    },
    "note": "live-copy means the fixture received READ-ONLY copies of the owner's real files; fixture-stub means the source was absent and a marked stub was used",
}
with open(dest, "w", encoding="utf-8") as handle:
    json.dump(payload, handle, indent=2, sort_keys=True)
    handle.write("\n")
PY

# --- run harness (env -i: no live HOME, no inherited service env) ----------------
log "arm=$ARM sessions=$SESSIONS out=$OUT payload=$SKILL_SOURCE/$MEM_SOURCE"
env -i HOME="$FIXTURE/home" PATH="$PATH" TMPDIR=/tmp/opencode \
  "$BUN" "$SCRIPT_DIR/harness.ts" \
  --arm "$ARM" \
  --fixture "$FIXTURE" \
  --sessions-per-arm "$SESSIONS" \
  --out "$RESULT"

# --- collect (read-only DB) ------------------------------------------------------
manifest "$RESULT/isolation-after.json"
"$PYTHON" - "$RESULT/isolation-before.json" "$RESULT/isolation-after.json" "$RESULT/isolation.json" <<'PY'
import json, sys
before = json.load(open(sys.argv[1], encoding="utf-8"))
after = json.load(open(sys.argv[2], encoding="utf-8"))
unchanged = before["configFiles"] == after["configFiles"] and before["home"] == after["home"]
report = {
    "home": before["home"],
    "configFilesBefore": before["configFiles"],
    "configFilesAfter": after["configFiles"],
    "liveUnchanged": unchanged,
    "liveDbBefore": before["liveDb"],
    "liveDbAfter": after["liveDb"],
    "note": "liveUnchanged compares sha256+size of the listed config files before/after; the live DB stat is reported informationally (a running service may touch it) and this harness never opens it",
}
json.dump(report, open(sys.argv[3], "w", encoding="utf-8"), indent=2, sort_keys=True)
open(sys.argv[3], "a", encoding="utf-8").write("\n")
if not unchanged:
    raise SystemExit("live config changed during the run — isolation failure")
PY

env -i HOME="$FIXTURE/home" PATH="$PATH" TMPDIR=/tmp/opencode \
  "$BUN" "$SCRIPT_DIR/collect.ts" \
  --db "$FIXTURE/db/opencode.db" \
  --audit "$FIXTURE/home/.config/opencode/audit.jsonl" \
  --requests "$RESULT/requests.jsonl" \
  --run "$RESULT/run.json" \
  --isolation "$RESULT/isolation.json" \
  --out "$RESULT/metrics.json"

log "arm=$ARM done: $RESULT/metrics.json"
