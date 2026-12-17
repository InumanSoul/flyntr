#!/usr/bin/env bash
# Every P4 measurement stage in order. Idempotent: finished cells, blocks and
# sessions are skipped, so after an interruption just run it again.
set -euo pipefail
cd "$(dirname "$0")/../.."
STAGE=pilot results/v3/run-p4.sh
STAGE=screen results/v3/run-p4.sh
grep -q '"frozenAt": "20' results/v3/manifest.json 2>/dev/null || node results/v3/make-manifest.mjs
STAGE=confirm results/v3/run-p4.sh
results/v3/run-sessions.sh
[ -f results/v3/variable/retention/.done ] || { rm -rf results/v3/variable/retention results/v3/variable/retention.log; results/v3/run-retention.sh && touch results/v3/variable/retention/.done; }
echo all-done
