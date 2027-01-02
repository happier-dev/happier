import { tryReadSessionMetadataRecord } from '@/daemon/connectedServices/sessionAuthSwitch/persistedState';
import { logger } from '@/ui/logger';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { cancelLatestUsageLimitRecoveryInMetadataAfterExplicitStop, persistUsageLimitRecoveryFieldDurably } from '@/session/usageLimitRecoveryControls/persistUsageLimitRecoveryFieldDurably';
import { readSessionUsageLimitRecoveryFromMetadata, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import type { DaemonSessionMutationCustody } from "@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody";

type StoredWaitAddress = Readonly<{
  credentials: Parameters<typeof updateSessionMetadataWithRetry>[0]['credentials'];
  sessionId: string;
  resolveAuthorizationHeaders?: Parameters<typeof fetchSessionByIdCompat>[0]['resolveAuthorizationHeaders'];
  signal?: AbortSignal;
}>;

export async function readStoredSessionUsageLimitWait(input: StoredWaitAddress): Promise<Readonly<{
  metadata: Record<string, unknown>; rawSession: RawSessionRecord; recovery: SessionUsageLimitRecoveryV1 | null;
}> | undefined> {
  const token = input.credentials.token.trim();
  if (!token) return;
  const currentnessHeaders = await input.resolveAuthorizationHeaders?.({ method: 'GET', path: '/v1/account/encryption/currentness' });
  if (input.resolveAuthorizationHeaders && !currentnessHeaders) throw new Error('Stop Account currentness authorization unavailable');
  const readStartedAtMs = Date.now();
  const [rawSession, accountEncryptionCurrentness] = await Promise.all([
    fetchSessionByIdCompat({ reason: 'session-control', token, sessionId: input.sessionId, signal: input.signal,
      ...(input.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: input.resolveAuthorizationHeaders } : {}),
    }).finally(() => {
      logger.infoFile('[DAEMON STOP] Recovery Session snapshot read completed', {
        sessionId: input.sessionId, elapsedMs: Date.now() - readStartedAtMs,
      });
    }),
    fetchAccountEncryptionCurrentness({ token, signal: input.signal,
      ...(currentnessHeaders ? { authorizationHeaders: currentnessHeaders } : {}),
    }).finally(() => {
      logger.infoFile('[DAEMON STOP] Recovery Account currentness read completed', {
        sessionId: input.sessionId, elapsedMs: Date.now() - readStartedAtMs,
      });
    }),
  ]);
  if (!rawSession || rawSession.id !== input.sessionId) return;
  const currentMetadata = tryReadSessionMetadataRecord({
    rawSession,
    credentials: input.credentials,
    accountEncryptionMode: accountEncryptionCurrentness.mode,
  });
  if (!currentMetadata) return;
  return { metadata: currentMetadata, rawSession, recovery: readSessionUsageLimitRecoveryFromMetadata(currentMetadata) };
}

/** Cancels the wait the Session's Account keeps at Home or delegates the exact Stop to its live runner. */
export async function cancelStoredSessionUsageLimitWait(input: StoredWaitAddress & Readonly<{
  mutationCustody: Pick<DaemonSessionMutationCustody, 'stage'>;
  reason?: string;
  shouldCancel?: (stored: Readonly<{ recovery: SessionUsageLimitRecoveryV1; metadata: Record<string, unknown>; rawSession: RawSessionRecord }>) => Promise<boolean>;
  stopRunningWait?: (rawSession: RawSessionRecord, identity: Pick<SessionUsageLimitRecoveryV1, 'issueFingerprint' | 'armedAtMs'>) => Promise<boolean | undefined>;
}>): Promise<SessionUsageLimitRecoveryV1 | null> {
  const snapshot = await readStoredSessionUsageLimitWait(input);
  if (!snapshot?.recovery) return null;
  const { metadata: currentMetadata, rawSession, recovery } = snapshot;
  const nextMetadata = cancelLatestUsageLimitRecoveryInMetadataAfterExplicitStop(currentMetadata, input.reason);
  if (nextMetadata === currentMetadata || (input.shouldCancel && !await input.shouldCancel({ ...snapshot, recovery }))) return null;

  if (rawSession.active && input.stopRunningWait) {
    const stopped = await input.stopRunningWait(rawSession, {
      issueFingerprint: recovery.issueFingerprint, armedAtMs: recovery.armedAtMs,
    });
    if (stopped !== undefined) return stopped ? { ...recovery, status: 'cancelled', nextCheckAtMs: null } : null;
  }
  const stagingStartedAtMs = Date.now();
  await persistUsageLimitRecoveryFieldDurably({
    sessionId: input.sessionId,
    currentMetadata,
    nextMetadata,
    mode: 'cancel',
    stageUsageLimitRecoveryMutation: async (mutation) => {
      await input.mutationCustody.stage({ mutation, rawSession });
    },
  });
  logger.infoFile('[DAEMON STOP] Recovery cancellation durable staging completed', {
    sessionId: input.sessionId, elapsedMs: Date.now() - stagingStartedAtMs,
  });
  return readSessionUsageLimitRecoveryFromMetadata(nextMetadata);
}
