#!/usr/bin/env bash
# Parity of every layout candidate against A0 (grid, inner root) on the edge
# fixture and the long-name fixture: widths 320/390/768/1280, text 100/200%.
set -euo pipefail
cd "$(dirname "$0")/../.."
P=results/v3/parity
node browser/v3/arms.mjs --build $P/arms.json > $P/build.log
for fx in edge-48 holdout-2000-long; do
  q=$([ $fx = edge-48 ] && echo Jugo || echo Sopa)
  for c in grid-doc flex-in flex-doc block-doc flex-doc-ns grid-doc-cc; do
    node browser/v3/parity.mjs --out $P/$c-$fx --ref A0=tmp/v3/arms/P-grid-in-$fx/dist --cand $c=tmp/v3/arms/P-$c-$fx/dist --query $q > $P/$c-$fx.log 2>&1 || true
    tail -1 $P/$c-$fx.log
  done
done
# empty state (0 products): shell geometry only
for c in grid-doc flex-doc block-doc; do
  node browser/v3/parity.mjs --out $P/$c-0 --ref A0=tmp/v3/arms/P-grid-in-0/dist --cand $c=tmp/v3/arms/P-$c-0/dist --states top --scales 100 > $P/$c-0.log 2>&1 || true
  tail -1 $P/$c-0.log
done
