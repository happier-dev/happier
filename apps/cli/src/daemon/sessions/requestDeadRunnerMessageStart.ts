import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';
import { readOwnAccountSettings, requestQueuedInputActivation } from '../guard/actuators/sessionRunnerStop';
import type { ReleaseRequesterSessionRuntimeContext, ResolveRequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import type { OrphanedDeadDaemonSession } from './reattachFromMarkers';

/**
 * Nobody replaces this dead runner, and Home confirmed its Session ended. A message its sender
 * still sent to a running Session asked for no start, so this computer asks in the name of the
 * Account the Session runs for. A throw means the ask is still owed.
 */
export async function requestDeadRunnerMessageStart(params: Readonly<{
  marker: Pick<OrphanedDeadDaemonSession, 'sessionId' | 'requesterWorkAttributionV1'>;
  afterWatchedExit?: Readonly<{ session?: RawSessionRecord }>;
  signal?: AbortSignal;
  /** This computer ended the Session at Home; until then every sender saw it running. */
  endedHere: boolean;
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  /** Settles once the current connection has read the daemon Account's settings, or failed to. */
  ownSettingsRead: Promise<unknown>;
  resolveRequesterSessionRuntimeContext?: ResolveRequesterSessionRuntimeContext;
  releaseRequesterSessionRuntimeContext?: ReleaseRequesterSessionRuntimeContext;
}>): Promise<void> {
  const { marker: { sessionId, requesterWorkAttributionV1: attribution }, credentials } = params;
  const own = attribution?.accountId === readAccountIdFromToken(credentials.token);
  const context = own ? null : await params.resolveRequesterSessionRuntimeContext?.(sessionId, attribution);
  if (attribution && !own && !context) {
    logger.warn('[DAEMON RUN] Messages waiting for an ended guest Session could not be started without the guest sign-in', { sessionId });
    return;
  }
  try {
    const { token } = context?.bootstrap.credentials ?? credentials;
    await requestQueuedInputActivation({ sessionId, token, serverHttpBaseUrl: context?.bootstrap.serverHttpBaseUrl ?? params.serverHttpBaseUrl,
      endedEarlier: !params.endedHere, afterWatchedExit: params.afterWatchedExit, signal: params.signal,
      readSettings: async () => {
        if (context) return context.bootstrap.savedSecretOperationContext.readSnapshot()?.settings;
        await params.ownSettingsRead;
        return readOwnAccountSettings(credentials);
      } });
  } finally {
    if (context) await params.releaseRequesterSessionRuntimeContext?.(context);
  }
}
