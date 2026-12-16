import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { TrackedSession } from '../types';

export function readTrackedSessionDirectory(tracked: TrackedSession): string | null {
  return readWorkspacePathSpellingV1(tracked.runnerAgentInvocationContext?.cwd)
    ?? readWorkspacePathSpellingV1(tracked.spawnOptions?.directory)
    ?? readWorkspacePathSpellingV1(tracked.happySessionMetadataFromLocalWebhook?.path);
}
