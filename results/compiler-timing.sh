#!/usr/bin/env bash
# Compiler-side measurements (reported separately from browser metrics).
# Usage: results/compiler-timing.sh > results/raw/compiler-timing.txt
set -euo pipefail
cd "$(dirname "$0")/.."
BIN=./target/release/pedilac
echo "# clean release build of pedilac"
cargo clean -q --release -p pedilac
s=$(date +%s%N); cargo build -q --release; e=$(date +%s%N); echo "cargo build --release (pedilac crate only, deps cached): $(( (e-s)/1000000 )) ms"
echo "binary size: $(stat -c %s $BIN) bytes"
run() { # label, runs, cmd...
  local label=$1 n=$2; shift 2; local xs=()
  for _ in $(seq "$n"); do s=$(date +%s%N); "$@" >/dev/null; e=$(date +%s%N); xs+=($(( (e-s)/1000 ))); done
  printf '%s\n' "${xs[@]}" | sort -n | awk -v l="$label" '{a[NR]=$1} END{printf "%s: n=%d median=%.2f ms p95=%.2f ms min=%.2f ms\n", l, NR, a[int((NR+1)/2)]/1000, a[int(NR*0.95+0.999)]/1000, a[1]/1000}'
}
rm -rf tmp/timing && mkdir -p tmp/timing
run "build small (3 items)" 50 $BIN build app.json --out tmp/timing/small
run "build bench (200 items)" 50 $BIN build bench/app.json --out tmp/timing/bench
run "check bench (200 items)" 50 $BIN check bench/app.json
# Stress: 10,000 products (record limit), generated independently here.
mkdir -p tmp/stress
node -e '
const fs=require("fs");
const c=Array.from({length:100},(_,i)=>({id:"c"+i,label:"Categoría "+i}));
const p=Array.from({length:10000},(_,i)=>({id:"p"+i,name:"Producto número "+i+" con nombre largo",category:"c"+(i%100),price:1000+i,available:i%7!==0}));
fs.writeFileSync("tmp/stress/menu.json",JSON.stringify({categories:c,products:p}));
fs.copyFileSync("app.json","tmp/stress/app.json");'
echo "stress menu.json: $(stat -c %s tmp/stress/menu.json) bytes"
run "build stress (10,000 items)" 20 $BIN build tmp/stress/app.json --out tmp/stress/dist
echo "# peak RSS per build (GNU time %M; apt-get install time). A python fork-based method was discarded: it counted the pre-exec fork."
for pair in "small app.json tmp/timing/small" "bench bench/app.json tmp/timing/bench" "stress-10k tmp/stress/app.json tmp/stress/dist"; do
  set -- $pair
  /usr/bin/time -f "$1: peak RSS %M KiB" $BIN build "$2" --out "$3"
done
/usr/bin/time -f "baseline /bin/true: peak RSS %M KiB" true
echo "stress output sizes: $(stat -c '%n=%s' tmp/stress/dist/*)"
