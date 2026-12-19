#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

if [[ -e packages/voice-visual || -L packages/voice-visual ]]; then
  printf '%s\n' 'Run this check in an isolated checkout with packages/voice-visual removed.' >&2
  exit 1
fi

# A linked checkout uses the primary checkout's executor with these source files.
run_check=(./apps/stack/bin/hstack-exec --repo="$PWD" --)

"${run_check[@]}" pnpm --dir apps/ui exec vitest run \
  sources/voice/visual/registerVoiceVisualFeature.test.ts
"${run_check[@]}" node --test apps/ui/scripts/voiceVisualRemovableMetro.smoke.mjs

# Use the full UI compiler and require zero diagnostics in the optional seam and its callers.
# The ordinary compiler gate owns the whole-app verdict.
"${run_check[@]}" pnpm run typecheck:touched -- --baseline /dev/null apps/ui \
  apps/ui/sources/voice/visual \
  apps/ui/sources/voice/session/voiceSession.ts \
  apps/ui/sources/voice/session/voiceSessionStore.ts \
  apps/ui/sources/voice/session/voiceSessionLifecycleController.ts \
  packages/protocol/src/voice/voiceVisualFeatureContract.ts
