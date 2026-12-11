#!/usr/bin/env bash
# scripts/ab-gate-card/run-all.sh — the full five-arm dry run in one invocation.
#
# Runs a0, a1, a2, a2-auto and a2-5m sequentially (one process per arm: plugin
# module-scope state never leaks between arms), then generates the §7.4 metric table
# across all five arms. Each arm keeps its own isolated fixture and isolation proof.
#
# Usage: run-all.sh [--sessions-per-arm N] [--out DIR] [--keep]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SESSIONS=2
OUT=""
KEEP=0
ARMS=(a0 a1 a2 a2-auto a2-5m)

die() { echo "ab-gate-card: $*" >&2; exit 1; }
log() { echo "[ab-gate-card] $*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sessions-per-arm) SESSIONS="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

if [[ -z "$OUT" ]]; then
  OUT="$(mktemp -d /tmp/opencode/ab-gate-card-all.XXXXXX)" || die "mktemp failed under /tmp/opencode"
fi
mkdir -p "$OUT" || die "cannot create --out directory: $OUT"
OUT="$(cd "$OUT" && pwd -P)" || die "cannot use --out directory: $OUT"
[[ "$OUT" == /tmp/opencode/* ]] || die "refusing to work outside /tmp/opencode: $OUT"

for arm in "${ARMS[@]}"; do
  log "=== arm $arm ==="
  args=(--arm "$arm" --sessions-per-arm "$SESSIONS" --out "$OUT/$arm")
  if [[ $KEEP -eq 1 ]]; then args+=(--keep); fi
  bash "$SCRIPT_DIR/run.sh" "${args[@]}"
done

bun "$SCRIPT_DIR/report.ts" --out "$OUT" --arms "${ARMS[*]}"
log "all arms done: $OUT/report.md"
