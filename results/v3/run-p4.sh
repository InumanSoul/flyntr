#!/usr/bin/env bash
# P4 cold benchmarks. One fresh browser per sample, groups interleaved per block.
#   STAGE=smoke|pilot|screen|confirm results/v3/run-p4.sh   (START=<block> resumes)
#   GROUPS="desktop narrow" limits the groups.
# smoke: 1 block, 3 s late sample. pilot: 3 blocks. screen: 5 blocks.
# confirm: 20 blocks (holdout, exact-*: 10). Seeds are fixed per stage+group.
set -euo pipefail
cd "$(dirname "$0")/../.."
STAGE=${STAGE:?set STAGE}
declare -A MAN=( [desktop]=variable/p4-desktop.json [narrow]=variable/p4-narrow.json [holdout]=variable/p4-holdout.json
  [exact-desktop]=exact/p4-exact-desktop.json [exact-narrow]=exact/p4-exact-narrow.json [hand]=baseline/p4-hand.json )
declare -A PROF=( [desktop]=desktop [narrow]=mobile-emulated [holdout]=desktop [exact-desktop]=desktop [exact-narrow]=mobile-emulated [hand]=desktop )
declare -A NCONF=( [desktop]=20 [narrow]=20 [holdout]=10 [exact-desktop]=10 [exact-narrow]=10 [hand]=20 )
declare -A GI=( [desktop]=1 [narrow]=2 [holdout]=3 [exact-desktop]=4 [exact-narrow]=5 [hand]=6 )
declare -A SBASE=( [smoke]=4000 [pilot]=4100 [screen]=4200 [confirm]=4300 )
GROUPS=${GROUPS:-"desktop narrow holdout exact-desktop exact-narrow hand"}
EXTRA=(); [ "$STAGE" = smoke ] && EXTRA=(--late 3000)
case $STAGE in smoke) N=1;; pilot) N=3;; screen) N=5;; confirm) N=20;; *) echo "bad STAGE"; exit 2;; esac
for b in $(seq ${START:-0} $((N-1))); do
  for g in $GROUPS; do
    n=$N; [ "$STAGE" = confirm ] && n=${NCONF[$g]}
    [ $b -ge $n ] && continue
    m=${MAN[$g]}; d=results/v3/$(dirname $m)/$STAGE-$g
    node browser/v3/bench-v3.mjs --out $d --arms results/v3/$m --block $b --seed $((SBASE[$STAGE]+GI[$g])) \
      --profile ${PROF[$g]} "${EXTRA[@]}" >> $d.log 2>&1
  done
done
echo done
