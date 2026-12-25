import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { readSessionOwnerLocality, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import { logger } from '@/ui/logger';
import { acknowledgePendingManagerNotice } from '@/session/transport/http/sessionManagerNoticeHttp';

/** A committed manager projection is information for this child, never execution authority. */
export async function reconcileSessionManagerNotice(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  observation?: Readonly<{ rawSession: RawSessionRecord; accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse }>;
  revision?: number;
  machineId: string;
  signal: AbortSignal;
  machineAdmissionTransport: NonNullable<Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']>;
}>): Promise<'settled' | 'unavailable'> {
  const { credentials, signal } = input;
  let observation = input.observation;
  if (!observation) {
    const resolved = await resolveSessionTransportContext({ credentials, idOrPrefix: input.sessionId,
      exact: true, reason: 'session-control', usage: 'read', signal });
    if (!resolved.ok) return resolved.code === 'session_not_found' ? 'settled' : 'unavailable';
    observation = resolved;
  }
  const { rawSession, accountEncryptionCurrentness } = observation;
  if (readSessionAccessProjectionRoleV1(rawSession) !== 'owner') return 'settled';
  const metadata = tryDecryptSessionOwnerMetadataView({ credentials, rawSession, accountEncryptionMode: accountEncryptionCurrentness.mode });
  if (!metadata) return 'unavailable';
  if (readSessionOwnerLocality({ metadata, rawSession })?.machineId !== input.machineId) return 'settled';
  const acknowledge = async () => {
    if (input.revision === undefined) return;
    await acknowledgePendingManagerNotice({ token: credentials.token, sessionId: rawSession.id, revision: input.revision, signal });
  };
  const managerSessionId = rawSession.manager?.sessionId ?? null;
  if ((metadata.lastNotifiedManagerSessionId ?? null) === managerSessionId) {
    await acknowledge();
    return 'settled';
  }
  // Pending's existing idempotency handles duplicate observations of this
  // owner revision, including an acknowledgement lost before cursor publication.
  const version = input.revision === undefined ? rawSession.metadataVersion : `relation-${input.revision}`;
  const localId = deriveManagerNoticeLocalId({ sessionId: rawSession.id, version, managerSessionId });
  const message = managerSessionId
    ? `Your immediate manager is now Session ${managerSessionId}. The final answer of each of your turns reaches that Session by itself. Send it a message (${SESSION_MESSAGE_SEND_ACTION_ID_V1}) only for something it must know earlier, and only if your permissions allow it. Your role, permissions and mode are unchanged.`
    : `You were detached from immediate manager Session ${metadata.lastNotifiedManagerSessionId}. You no longer report to that Session. Your role, permissions and mode are unchanged.`;
  let admittedAccountCurrentness: AccountEncryptionCurrentnessResponse | undefined;
  const sent = await sendSessionMessage({ credentials, idOrPrefix: rawSession.id, message, localId,
    onResolvedSessionTarget: target => { admittedAccountCurrentness = target.accountEncryptionCurrentness; },
    wait: false, timeoutMs: resolveSessionMessageAdmissionTimeoutMs(), resumeInactiveSession: false,
    requestedAction: { v: 1, kind: 'enqueue' }, inputAdmission: buildTrustedHostSessionInputAdmissionV1('agent'),
    machineAdmissionTransport: input.machineAdmissionTransport, signal });
  if (!sent.ok || sent.admissionResult?.status !== 'accepted' && sent.admissionResult?.status !== 'alreadyAccepted') {
    logger.warn('[DAEMON RUN] Manager notice admission unconfirmed; waiting for the next observation or reconnect', {
      sessionId: rawSession.id, admissionResult: sent.admissionResult, ...(!sent.ok ? { code: sent.code } : {}),
    });
    return 'unavailable';
  }
  await updateSessionMetadataWithRetry({ token: credentials.token, credentials, sessionId: rawSession.id, rawSession,
    accountEncryptionCurrentness: admittedAccountCurrentness, currentness: { signal },
    updater: current => ({ ...current, lastNotifiedManagerSessionId: managerSessionId }),
  });
  await acknowledge();
  return 'settled';
}
