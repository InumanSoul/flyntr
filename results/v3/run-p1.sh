#!/usr/bin/env bash
# P1 layout screening: 3 paired blocks, desktop (all layout arms) then the
# 390x844 emulated profile (key arms). Resume with START=<block>.
set -euo pipefail
cd "$(dirname "$0")/../.."
L=results/v3/layout
for b in $(seq ${START:-0} 2); do
  node browser/v3/bench-v3.mjs --out $L/screen-desktop --arms $L/arms.json --block $b --seed 8101 >> $L/screen-desktop.log 2>&1
done
NARROW=$(node -e 'const j=require("./results/v3/layout/arms.json");console.log(j.arms.filter(a=>/^L-(grid-in|flex-in|grid-doc|flex-doc|block-doc)-(0|200|1000|long2000)$/.test(a.arm)).map(a=>a.arm).join(","))')
for b in $(seq ${START:-0} 2); do
  node browser/v3/bench-v3.mjs --out $L/screen-narrow --arms $L/arms.json --only $NARROW --profile mobile-emulated --block $b --seed 8201 >> $L/screen-narrow.log 2>&1
done
echo done
