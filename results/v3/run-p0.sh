#!/usr/bin/env bash
# P0: rebuild the old A/C (A0/C0) into separate dirs, prove they match the
# Phase 2 builds byte for byte, replay desktop 200/1000 and the narrow
# long-name failure with the original harness, then a diagnostic replay.
set -euo pipefail
cd "$(dirname "$0")/../.."
B=results/v3/baseline
rm -rf tmp/variants/p3base-*
export TAG_PREFIX=p3base
: > $B/replay.log
for b in 0 1 2; do
  node browser/bench-v2.mjs --out $B/replay-desktop --reps 1 --block $b --seed 7001 --sizes 0,200,1000 --variants gen-full,gen-windowed >> $B/replay.log 2>&1
  node browser/bench-v2.mjs --out $B/replay-narrow --profile mobile-emulated --reps 1 --block $b --seed 7002 --sizes 0,holdout-2000-long --variants gen-full,gen-windowed >> $B/replay.log 2>&1
done
# byte identity of the rebuilt A0/C0 against the Phase 2 bench builds
( for d in tmp/variants/p3base-*; do t=${d#tmp/variants/p3base-}; o=tmp/variants/bench-$t/dist;
    for f in index.html app.css app.js; do [ -f $d/dist/$f ] || continue
      a=$(sha256sum < $d/dist/$f | cut -c1-64); b=$( [ -f $o/$f ] && sha256sum < $o/$f | cut -c1-64 || echo missing)
      echo "$t/$f $a $( [ "$a" = "$b" ] && echo identical || echo "DIFFERS($b)")"; done; done ) > $B/a0-c0-identity.txt
node browser/v3/diag.mjs --out $B/diag-narrow --profile mobile-emulated \
  A0-long=tmp/variants/p3base-gen-full-holdout-2000-long/dist C0-long=tmp/variants/p3base-gen-windowed-holdout-2000-long/dist > $B/diag.log 2>&1
node browser/v3/diag.mjs --out $B/diag-desktop --profile desktop \
  A0-1000=tmp/variants/p3base-gen-full-1000/dist C0-1000=tmp/variants/p3base-gen-windowed-1000/dist >> $B/diag.log 2>&1
echo done
