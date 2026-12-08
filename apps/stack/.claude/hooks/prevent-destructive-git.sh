#!/usr/bin/env bash
# Hook: prevent-destructive-git
# Delegate to the repository hook so both Claude project roots use one policy.

set -u

HOOK_PATH=${BASH_SOURCE[0]}
if [[ "$HOOK_PATH" != */* ]]; then HOOK_PATH=./$HOOK_PATH; fi
exec bash "${HOOK_PATH%/*}/../../../../.claude/hooks/prevent-destructive-git.sh"
