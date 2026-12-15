#!/usr/bin/env bash
# Compatibility entry point for existing positional packets.
set -euo pipefail
trap '' PIPE
logger -t happier-commit-partial 'legacy writer invoked' 2>/dev/null || true
root=$(cd -- "$(dirname "$(readlink -f "$0")")/../../../.." && pwd -P)
exec node "$root/scripts/git/commitFromPrivateIndex.mjs" --partial "$@"
