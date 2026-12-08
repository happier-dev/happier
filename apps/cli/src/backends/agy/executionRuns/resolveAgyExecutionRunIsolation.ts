import type { BackendIsolationBundle, BackendIsolationRequest } from '@/runtime/isolation/types';
import { logger } from '@/ui/logger';

import { resolveAgyLaunchProfileDir } from '../acp/agyAcpLaunch';
import { discardAgyConversation } from '../acp/agyConversationStore';

/**
 * agy's contribution to an execution run's isolation bundle: an ephemeral helper's conversation (store
 * database, artifacts, title) is deleted when it ends, so it never appears in agy's conversation list.
 * The helper runs with the profile's global hooks and MCP servers, as every agy session of that account does.
 * Retained runs are ordinary agy sessions and pass through unchanged.
 */
export function resolveAgyExecutionRunIsolation(
  request: BackendIsolationRequest,
  baseBundle: BackendIsolationBundle,
): BackendIsolationBundle {
  if (!request.ephemeral) return baseBundle;
  // The same profile the backend launches with: it merges the run's env over the host environment.
  const profileDir = resolveAgyLaunchProfileDir({ ...process.env, ...baseBundle.env });
  return {
    ...baseBundle,
    cleanup: async (context) => {
      try {
        for (const sessionId of context.nativeSessionIds) {
          try {
            await discardAgyConversation(profileDir, sessionId);
          } catch (error) {
            logger.warnFile('[agy] Could not discard a helper conversation', error);
          }
        }
      } finally {
        await baseBundle.cleanup?.(context);
      }
    },
  };
}
