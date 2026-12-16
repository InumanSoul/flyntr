#!/usr/bin/env bash
# Resumable confirmation run (desktop 1280x900). Each block appends to
# samples.jsonl; rerun with START=<block> to resume after an interruption.
set -euo pipefail
cd "$(dirname "$0")/../.."
START=${START:-0}
for b in $(seq "$START" 19); do
  node browser/bench-v2.mjs --out results/v2/confirmation/cold --reps 1 --block "$b" --seed 4201 \
    --sizes 0,200,1000,5000,10000 --variants gen-full,gen-deferred,gen-windowed,hand-windowed >> results/v2/confirmation/cold.log 2>&1
done
node browser/interaction-session.mjs results/v2/confirmation/sessions --variants gen-full,gen-deferred,gen-windowed,hand-windowed \
  --sizes 200,1000,5000,10000 --sessions "${SESSIONS:-5}" --cycles 100 --seed 4301 >> results/v2/confirmation/sessions.log 2>&1
