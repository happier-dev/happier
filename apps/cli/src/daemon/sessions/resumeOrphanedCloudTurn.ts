import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { sessionUsesCloudRuntime } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isPendingQueueV2EmptyOnServer } from '@/api/session/pendingQueueV2Transport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { readSessionOwnerLocality, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat, fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';

import type { ReleaseRequesterSessionRuntimeContext, ResolveRequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import type { PendingSessionResumePort } from './activatePendingInactiveSession';
import type { OrphanedDeadDaemonSession } from './reattachFromMarkers';
import { buildInactiveSessionResumeSnapshot } from './runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';

export async function resumeOrphanedCloudTurn(params: Readonly<{
  marker: OrphanedDeadDaemonSession;
  credentials: StoredCredentials;
  machineId: string;
  signal: AbortSignal;
  spawnSession: PendingSessionResumePort;
  isSessionAlreadyRunning?: (sessionId: string) => Promise<boolean>;
  resolveRequesterSessionRuntimeContext?: ResolveRequesterSessionRuntimeContext;
  releaseRequesterSessionRuntimeContext?: ReleaseRequesterSessionRuntimeContext;
}>): Promise<'resumed' | 'leave_for_resume' | 'launch_refused' | 'unavailable'> {
  const { marker, signal } = params;
  const { sessionId, activeTurnId, requesterWorkAttributionV1: attribution } = marker;
  if (!activeTurnId || signal.aborted) return 'unavailable';
  const installedAccountId = readAccountIdFromToken(params.credentials.token);
  const context = attribution && attribution.accountId !== installedAccountId
    ? await params.resolveRequesterSessionRuntimeContext?.(sessionId, attribution, signal) : null;
  if (attribution && attribution.accountId !== installedAccountId && !context) return 'unavailable';
  const credentials = context?.bootstrap.credentials ?? params.credentials;
  const accountId = readAccountIdFromToken(credentials.token);
  const serverUrl = context?.bootstrap.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();

  try {
    return await runWithServerHttpBaseUrl(serverUrl, async () => {
      const { token } = credentials;
      const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token, sessionId, signal });
      if (!rawSession || rawSession.archivedAt != null || readSessionAccessProjectionRoleV1(rawSession) !== 'owner') return 'unavailable';
      const currentness = await readAccountEncryptionCurrentnessForRead({ token, signal });
      const metadata = tryDecryptSessionOwnerMetadataView({ rawSession, credentials, accountEncryptionMode: currentness.mode });
      if (!metadata || !sessionUsesCloudRuntime(metadata)
        || readSessionOwnerLocality({ metadata, rawSession })?.machineId !== params.machineId) return 'unavailable';

      const projection = await fetchSessionTurnsProjection({ token, sessionId, signal });
      const active = projection?.latestTurnAuthorityInput;
      if (projection?.latestTurnId !== activeTurnId || active?.turnId !== activeTurnId
        || !projection.turns.some(turn => turn.turnId === activeTurnId && turn.status === 'in_progress' && turn.agentTurnId)) {
        return 'unavailable';
      }
      const input = await findTranscriptEncryptedMessageByLocalIdV2({
        token, serverUrl, sessionId, localId: active.localId, includeRetainedInput: true, signal,
      });
      // A steer can become current authority. Only the exact turn's starting input can name its requester.
      if (input.type !== 'found' || input.message.turnStartWitnessId !== activeTurnId || !accountId
        || input.message.inputAdmissionReceipt?.sentByEmbedVisitor
        || deriveSessionMessageAuthorAccountIdV1({
          messageRole: input.message.messageRole, inputAdmissionReceipt: input.message.inputAdmissionReceipt,
        }) !== accountId) return 'unavailable';
      if (resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true }) !== 'eligible') {
        return 'unavailable';
      }
      if (await params.isSessionAlreadyRunning?.(sessionId)) return 'resumed';
      const options = buildInactiveSessionResumeSnapshot({ sessionId, rawSession, metadata });
      if (!options?.snapshot.vendorResumeId || signal.aborted) return 'unavailable';

      // The normal runner starts consuming Pending when it opens. The Home must have an empty queue here.
      if (!await isPendingQueueV2EmptyOnServer({ token, sessionId, signal })) return 'leave_for_resume';
      const result = await params.spawnSession({ ...options.spawnOptions, ...(attribution ? { requesterWorkAttributionV1: attribution } : {}) },
        undefined, signal);
      return result.type === 'success' ? 'resumed' : 'launch_refused';
    });
  } finally {
    if (context) await params.releaseRequesterSessionRuntimeContext?.(context).catch(() => {
      logger.warn('[DAEMON] Could not release cloud turn recovery requester', { sessionId });
    });
  }
}
