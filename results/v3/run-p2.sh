#!/usr/bin/env bash
# P2 layout confirmation: 20 paired cold blocks, desktop. START=<block> resumes.
set -euo pipefail
cd "$(dirname "$0")/../.."
L=results/v3/layout
for b in $(seq ${START:-0} 19); do
  node browser/v3/bench-v3.mjs --out $L/confirm-desktop --arms $L/confirm-arms.json --block $b --seed 9101 >> $L/confirm-desktop.log 2>&1
done
echo done
