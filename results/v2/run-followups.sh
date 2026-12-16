#!/usr/bin/env bash
# Follow-up runs after the handwritten-control fix (see decisions.md, M3).
set -euo pipefail
cd "$(dirname "$0")/../.."
rm -rf tmp/variants/bench-hand-windowed-*
R=results/v2/confirmation/control-rerun
rm -rf $R results/v2/holdout/cold results/v2/profiles/mobile-emulated; mkdir -p $R results/v2/holdout
for b in $(seq 0 19); do
  node browser/bench-v2.mjs --out $R/cold --reps 1 --block $b --seed 4401 --sizes 0,200,1000,5000,10000 --variants gen-windowed,hand-windowed >> $R/cold.log 2>&1
done
node browser/interaction-session.mjs $R/sessions --variants gen-windowed,hand-windowed --sizes 200,1000,5000,10000 --sessions 5 --cycles 100 --seed 4501 >> $R/sessions.log 2>&1
: > results/v2/holdout/cold.log
for b in $(seq 0 9); do
  node browser/bench-v2.mjs --out results/v2/holdout/cold --reps 1 --block $b --seed 5101 --sizes 0,holdout-2000,holdout-2000-long --variants gen-full,gen-windowed >> results/v2/holdout/cold.log 2>&1
done
for b in $(seq 0 4); do
  node browser/bench-v2.mjs --out results/v2/profiles/mobile-emulated --profile mobile-emulated --reps 1 --block $b --seed 6101 --sizes 0,200,1000,10000,holdout-2000-long --variants gen-full,gen-deferred,gen-windowed >> results/v2/profiles/mobile-emulated.log 2>&1
done
echo done
