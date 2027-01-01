import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import {
  refuseActionOnSessionWithoutRequesterSignInV1,
  SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1,
  SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1,
} from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import type { PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';

import { isRetryableHomeOperationError } from '@/api/client/retryHomeOperation';
import { enqueuePendingQueueV2MessageViaHttp, readPendingQueueV2DeliveryEntryByLocalIdFromServer, settlePendingQueueV2ResumeFailure, type PendingQueueV2DeliveryStatusEntry } from '@/api/session/pendingQueueV2Transport';
import type { InactiveSessionResumeResult } from '@/session/services/requestInactiveSessionResume';
import { sealSessionStoredContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';

/** Resume for a Session that runs on someone else's computer: the request waits at the Home, as a message to it would. */
export async function enqueueSessionOpenRequest(params: Readonly<{
  crypto: SessionStoredContentCryptoContext;
  token: string;
  sessionId: string;
  localId: string;
  executionAuthority: NonNullable<Parameters<typeof enqueuePendingQueueV2MessageViaHttp>[0]['executionAuthority']>;
  signal?: AbortSignal;
}>): Promise<void> {
  const { crypto, token, sessionId, localId, executionAuthority, signal } = params;
  // The same request sent twice carries the same bytes, so the Home recognizes it.
  const content = sealSessionStoredContent({ ...crypto, payload: SESSION_OPEN_REQUEST_V1, idempotencyKey: `session-input:v1:${sessionId}:${localId}` });
  await enqueuePendingQueueV2MessageViaHttp({ token, sessionId, executionAuthority, ...(signal ? { signal } : {}),
    body: { localId, ...(content.t === 'encrypted' ? { ciphertext: content.c } : { content }), messageRole: 'user',
      requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true } });
}

function projectSessionStartSignInHold(request: PendingQueueV2DeliveryStatusEntry | null) {
  if (request?.status !== 'queued' || request.activationHoldReason !== SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1) return null;
  const refusal = refuseActionOnSessionWithoutRequesterSignInV1();
  return { ok: false as const, code: refusal.errorCode, message: SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1,
    failureCause: refusal.failureCause };
}

/** A non-waiting caller can explain a hold already reported by Home while keeping the accepted request queued. */
export async function readSessionStartSignInHold(params: Parameters<typeof readPendingQueueV2DeliveryEntryByLocalIdFromServer>[0]) {
  const request = await readPendingQueueV2DeliveryEntryByLocalIdFromServer(params).catch(() => null);
  const hold = projectSessionStartSignInHold(request);
  return hold ? { ...hold, message: 'Your sign-in for this Session has to be renewed. Open the Happier app once, then the Session starts.' } : null;
}

type RequestedSessionStartResult = InactiveSessionResumeResult & Readonly<{ details?: PendingActivationFailureDetailsV1 }>;

type SessionStartObservation = Readonly<{
  token: string; sessionId: string; machineId?: string; signal?: AbortSignal; deadlineMs?: number;
}>;

async function observeSessionStart<T>(params: SessionStartObservation, readOutcome: () => Promise<T | null>): Promise<T | null> {
  const { openSessionEventSource } = await import('@/session/transport/socket/sessionSocketAgentState');
  const events = openSessionEventSource({ token: params.token, sessionId: params.sessionId, scope: 'user', watch: {
    messages: false,
    ephemerals: event => event.type === 'activity' && event.id === params.sessionId
      || event.type === 'machine-activity' && event.id === params.machineId && !event.active,
  } });
  try {
    for (;;) {
      params.signal?.throwIfAborted();
      const revision = events.currentRevision();
      const outcome = await readOutcome().catch((error: unknown) => {
        params.signal?.throwIfAborted();
        if (!isRetryableHomeOperationError(error)) throw error;
        return null;
      });
      params.signal?.throwIfAborted();
      if (params.deadlineMs !== undefined && Date.now() >= params.deadlineMs) return null;
      if (outcome !== null) return outcome;
      if (!await events.waitForChange(revision, { deadlineMs: params.deadlineMs ?? null, signal: params.signal })) {
        params.signal?.throwIfAborted();
        return null;
      }
    }
  } finally {
    await events.close();
  }
}

/** A direct replacement resume is ready before the publisher necessarily commits its placement. */
export async function waitForReplacementSessionStart(params: SessionStartObservation & Readonly<{
  describeOffline: () => Promise<string | null>;
}>): Promise<boolean> {
  return (await observeSessionStart(params, async () => {
    const session = await fetchSessionById({ ...params, reason: 'session-action' });
    if (!session || session.archivedAt != null) return false;
    if (session.active && !session.replacementContinuation) return true;
    return await params.describeOffline() ? false : null;
  })) === true;
}

/**
 * Waits for the start such a request asked for. The Session's host takes the request once it is up, and the Home records
 * a refused start. If the target goes offline, the caller gets that outcome while Home keeps the pending request.
 * A Home that is briefly out of reach is read again after the reconnect, or with the Session's next change.
 */
export async function waitForRequestedSessionStart(params: Readonly<{
  token: string; sessionId: string; localId: string; machineId?: string; describeOffline?: () => Promise<string | null>;
  signal?: AbortSignal;
}>): Promise<RequestedSessionStartResult> {
  return await observeSessionStart<RequestedSessionStartResult>(params, async () => {
    const request = await readPendingQueueV2DeliveryEntryByLocalIdFromServer(params);
    const session = await fetchSessionById({ ...params, reason: 'session-action' });
    if (!session) return { ok: false, code: 'session_not_found', message: 'Session not found' };
    const start = session.pendingActivationAuthorization;
    if (start?.status === 'failed' && start.requestId === params.localId) {
      const failure = session.pendingActivationFailureDetails;
      const result = { ok: false as const, code: 'resume_failed' as const,
        message: 'The computer of this Session could not start it',
        ...(failure ? { details: failure } : {}),
        ...(failure?.spawnErrorCode ? { spawnErrorCode: failure.spawnErrorCode } : {}),
        ...(failure?.runtimeReason ? { runtimeFailureReason: failure.runtimeReason } : {}) };
      await settlePendingQueueV2ResumeFailure({ token: params.token, sessionId: params.sessionId, localId: params.localId,
        ...(params.signal ? { signal: params.signal } : {}), reason: 'resume_failed' }).catch(() => undefined);
      return result;
    }
    if (request === null || request.status === 'discarded') {
      return session.active === true ? { ok: true }
        : { ok: false, code: 'cancelled', message: 'The start of this Session was cancelled' };
    }
    const hold = projectSessionStartSignInHold(request);
    if (hold) return hold;
    const recipient = readSessionAccessProjectionRoleV1(session) === 'recipient';
    if (recipient && session.active) return { ok: true };
    const offline = await params.describeOffline?.();
    if (offline) return { ok: false, code: 'machine_offline', message: offline };
    if (recipient && start?.status !== 'waiting') {
      return { ok: false, code: 'resume_failed', message: 'The computer of this Session could not start it' };
    }
    return null;
  }) ?? { ok: false, code: 'cancelled', message: 'The start of this Session was cancelled' };
}
