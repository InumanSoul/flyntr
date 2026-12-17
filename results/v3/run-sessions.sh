#!/usr/bin/env bash
# P4 interaction sessions: 10 sessions x 100 cycles per decision cell, one fresh
# browser per session, arm order shuffled per session (seed fixed).
# Narrow: long2000 only (a throttled session of A1/C0 takes ~4 min; the
# fresh holdout is covered by the cold matrix).
set -euo pipefail
cd "$(dirname "$0")/../.."
V=results/v3/variable
[ "${PART:-all}" != narrow ] && node browser/v3/sessions-v3.mjs --out $V/sessions-desktop --arms $V/p4-desktop.json \
  --only A1-1000,V-1000,C1-1000,A1-5000,V-5000,C1-5000 --sessions ${SESSIONS:-10} --cycles 100 --seed 5101 --start ${START:-0} >> $V/sessions-desktop.log 2>&1
[ "${PART:-all}" != desktop ] && node browser/v3/sessions-v3.mjs --out $V/sessions-narrow --arms $V/p4-narrow.json --profile mobile-emulated \
  --only A1-long2000,V-long2000,C0-long2000 --sessions ${SESSIONS:-10} --cycles 100 --seed 5201 --start ${START:-0} >> $V/sessions-narrow.log 2>&1
echo done
