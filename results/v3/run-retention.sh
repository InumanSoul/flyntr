#!/usr/bin/env bash
# P4 retention: checkpoints at 0/10/100/1,000 cycles plus 30 s quiet, forced GC
# before each. Drivers split A's Phase 2 residual growth by input path.
# Arms must already be built (run-p4.sh builds them). SESSIONS=2 by default.
set -euo pipefail
cd "$(dirname "$0")/../.."
A=tmp/v3/arms
node browser/memory-drivers.mjs results/v3/variable/retention --variants "" --sessions ${SESSIONS:-2} \
  --drivers idle,cdp,cdp-text,cdp-click,cdp-free,assign,inpage \
  --dir A1-200=$A/A1-200/dist --dir V-200=$A/V-200/dist --dir V-5000=$A/V-5000/dist \
  >> results/v3/variable/retention.log 2>&1
echo done
