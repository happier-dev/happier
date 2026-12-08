#!/usr/bin/env bash
# Structural post-commit checks for the rolling verifier. Runtime graphs and
# workspace compilers run in the same verifier through their own workers.
set -euo pipefail
tooling=$(cd -- "$(dirname "$0")/../.." && pwd -P)
exec node "$tooling/scripts/workspaces/commitGate.mjs" --post-commit --base="$1" --tree="$2"
