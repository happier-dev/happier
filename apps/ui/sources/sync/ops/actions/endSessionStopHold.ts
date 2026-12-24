import { clearSessionExplicitStopV1FromMetadata, type readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { log } from '@/log';

/**
 * A person's own Send or Resume ends the Stop they saw, once the Home has accepted its start request.
 * A Stop pressed since then stays. The start doesn't wait for this write, and a failed one leaves the Stop shown.
 */
export function endSessionStopHold({ accountLifetime, sessionId, seen }: Readonly<{
  accountLifetime: Pick<ServerAccountScopeLifetime, 'scope' | 'isCurrent'>;
  sessionId: string;
  seen: ReturnType<typeof readSessionExplicitStopV1FromMetadata>;
}>): void {
  if (!seen || 'status' in seen) return;
  void getSyncSingleton().patchSessionMetadataWithRetry(sessionId,
    metadata => clearSessionExplicitStopV1FromMetadata(metadata, seen.requestId),
    { serverId: accountLifetime.scope.serverId, accountLifetime },
  ).catch(error => log.log(`[SESSION STOP] Stop hold not ended (${error instanceof Error ? error.message : 'unknown'})`));
}
