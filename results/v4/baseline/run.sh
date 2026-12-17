#!/usr/bin/env bash
# 4.0 baseline reproduction with the Phase 3 cold harness (browser/v3/bench-v3.mjs).
#   STAGE=smoke|repro results/v4/baseline/run.sh   (START=<block> resumes; bench-v3 also skips finished cells)
# repro: 5 paired blocks, seeds 5001 (desktop) / 5002 (narrow). Not a confirmation run.
set -euo pipefail
cd "$(dirname "$0")/../../.."
STAGE=${STAGE:?set STAGE}
case $STAGE in smoke) N=1; EXTRA=(--late 3000);; repro) N=5; EXTRA=();; *) echo "bad STAGE"; exit 2;; esac
for b in $(seq ${START:-0} $((N-1))); do
  for g in desktop narrow; do
    prof=desktop; seed=5001; [ $g = narrow ] && { prof=mobile-emulated; seed=5002; }
    d=results/v4/baseline/$STAGE-$g
    node browser/v3/bench-v3.mjs --out $d --arms results/v4/baseline/$g.json --block $b --seed $seed --profile $prof "${EXTRA[@]}" >> $d.log 2>&1
  done
done
echo done
