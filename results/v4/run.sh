#!/usr/bin/env bash
# Phase 4 benchmark driver. Every stage is resumable: re-running a stage
# skips finished cells (bench.mjs, readiness.mjs) or finished stages (a
# .done marker for the short diagnostics). Never run two stages at once and
# never compile or test while a stage runs (4-core VM; memory is per sample).
#
#   STAGE=diag    results/v4/run.sh   4.0 diagnostics: DCL trace, readiness, C0 row copy, images, docs
#   STAGE=pilot   results/v4/run.sh   3 cold blocks per cell
#   STAGE=screen  results/v4/run.sh   5 cold blocks per cell
#   STAGE=confirm results/v4/run.sh   20 cold blocks per cell + 10 sessions x 100 cycles (frozen manifest)
#   STAGE=stress  results/v4/run.sh   50k measured lists, 5 cold blocks + 3 sessions
# START=<n> starts the block/session loop at n (bench.mjs also skips done cells).
set -euo pipefail
cd "$(dirname "$0")/../.."
STAGE=${STAGE:?set STAGE}
R=results/v4
M=$R/manifests
cold() { # name manifest profile seed blocks
  local d=$R/$STAGE/$1; mkdir -p "$d"
  for b in $(seq ${START:-0} $(($5 - 1))); do
    node benchmarks/bench.mjs --out "$d" --arms "$2" --block "$b" --seed "$4" --profile "$3" >> "$d.log" 2>&1
  done
}
cycles() { # name manifest profile seed sessions only
  local d=$R/$STAGE/$1-cycles; mkdir -p "$d"
  for s in $(seq ${START:-0} $(($5 - 1))); do
    node benchmarks/bench.mjs --out "$d" --arms "$2" --cycles 100 --session "$s" --seed "$4" --profile "$3" --only "$6" >> "$d.log" 2>&1
  done
}
once() { # name command...
  local n=$1; shift
  [ -f "$R/diag/$n.done" ] && return 0
  mkdir -p $R/diag
  "$@" > "$R/diag/$n.log" 2>&1
  touch "$R/diag/$n.done"
}
case $STAGE in
  diag)
    once dcl node benchmarks/dcl-trace.mjs --out $R/diag/dcl --arms $M/dcl.json --reps 10
    node benchmarks/readiness.mjs --out $R/diag/readiness-desktop --arms $M/readiness.json --reps 10 >> $R/diag/readiness-desktop.log 2>&1
    node benchmarks/readiness.mjs --out $R/diag/readiness-narrow --arms $M/readiness-narrow.json --reps 10 --profile mobile-emulated >> $R/diag/readiness-narrow.log 2>&1
    once c0-rowcopy node benchmarks/c0-rowcopy.mjs --out $R/diag/c0-rowcopy --fixture 5000 --reps 10
    once images node benchmarks/images.mjs --out $R/diag/images --arms $M/images.json --reps 10 --delay 300
    once docs-desktop node benchmarks/docs-bench.mjs --out $R/diag/docs-desktop --reps 20
    once docs-narrow node benchmarks/docs-bench.mjs --out $R/diag/docs-narrow --reps 20 --profile mobile-emulated
    ;;
  pilot|screen)
    N=3; S=61; [ $STAGE = screen ] && { N=5; S=62; }
    cold catalog-desktop $M/catalog-desktop.json desktop ${S}01 $N
    cold catalog-narrow $M/catalog-narrow.json mobile-emulated ${S}02 $N
    cold inventory-desktop $M/inventory-desktop.json desktop ${S}03 $N
    ;;
  confirm)
    F=$R/frozen
    [ -f $F/manifest.sha256 ] || { echo "freeze first: node $R/freeze.mjs"; exit 2; }
    (cd $F && sha256sum -c --quiet manifest.sha256) || { echo "frozen inputs changed; refusing to confirm"; exit 2; }
    cold catalog-desktop $F/catalog-desktop.json desktop 6301 20
    cold catalog-narrow $F/catalog-narrow.json mobile-emulated 6302 20
    cold inventory-desktop $F/inventory-desktop.json desktop 6303 20
    cycles catalog-desktop $F/catalog-desktop.json desktop 6311 10 V-1000,F-1000
    cycles catalog-narrow $F/catalog-narrow.json mobile-emulated 6312 10 V-holdout-2000-long,F-holdout-2000-long
    cycles inventory-desktop $F/inventory-desktop.json desktop 6313 10 inv-F-items-1000,inv-vanilla-items-1000,inv-react-items-1000,inv-F-items-10000,inv-vanilla-items-10000,inv-react-items-10000,inv-F-holdout-7500,inv-vanilla-holdout-7500,inv-react-holdout-7500
    ;;
  stress)
    cold stress-50k $M/stress-50k.json desktop 6401 5
    cycles stress-50k $M/stress-50k.json desktop 6411 3 inv-F-items-50000,inv-vanilla-items-50000,inv-react-items-50000
    ;;
  *) echo "bad STAGE"; exit 2;;
esac
echo "done $STAGE"
