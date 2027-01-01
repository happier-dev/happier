import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { admitEnrolledStepSessionCalls, isEnrolledRunCredentials, openEnrolledStepSession } from '@/daemon/workflows/enrolledStepSession';
import type { SessionInputRecoveryFailure } from '@/daemon/connectedServices/usageLimitRecovery/sessionInputUsageLimitRecovery';
import { INPUT_STOPPED_BEFORE_READ, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { INPUT_STOPPED_PREVIEW } from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isAxiosError } from 'axios';

import type { StoredCredentials } from '@/persistence';
import { isTerminalHostPhysicallyRetiredStopResult, type StopSessionResult } from '@/daemon/sessions/stopSessionContract';
import { blockPendingQueueV2Delivery, discardPendingQueueV2Messages } from '@/api/session/pendingQueueV2Transport';
import { resolveSessionTransportContext, type ResolvedSessionTransportTarget } from './resolveSessionTransportContext';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionInputCancelExactTurnResultV1Schema } from '@happier-dev/protocol/sessions/control/exactTurnCancellationV1';
import type { SessionInputCancelExactTurnResultV1 } from '@happier-dev/protocol';

export type CancelSessionInputResult =
  | Readonly<{ kind: 'pending_retired' }>
  | Readonly<{ kind: 'session_stopped' }>
  | Readonly<{ kind: 'turn_cancel_requested' }>
  | Readonly<{ kind: 'wait_cancelled' }>
  | Readonly<{ kind: 'turn_cancel_refused'; status: Extract<SessionInputCancelExactTurnResultV1, { ok: false }>['status']; code: string }>
  | Readonly<{ kind: 'turn_cancel_unavailable'; code: string }>;

/**
 * Stops one exact Session input in its current owner: Pending at Home, a
 * running turn in the Session, or its refused turn's wait on the owning Machine.
 */
export async function cancelSessionInput(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  localId: string;
  onlyIfUnshared?: true;
  /** Observed on this exact input by an already admitted caller on the Session's Machine. */
  failureIssue?: SessionRuntimeIssueV1;
  /** The same Session as its caller opened it moments ago. */
  resolvedSessionTarget?: ResolvedSessionTransportTarget;
}>,
cancelRecoveryWait?: (input: SessionInputRecoveryFailure) => Promise<boolean>,
stopPressedStepRunner?: (sessionId: string) => Promise<StopSessionResult>,
): Promise<CancelSessionInputResult> {
  const enrolled = isEnrolledRunCredentials(params.credentials);
  if (enrolled && !await admitEnrolledStepSessionCalls(params).catch(() => false)) {
    return { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_unavailable' };
  }

  if (params.failureIssue) {
    if (!cancelRecoveryWait || (!enrolled
      && (!params.resolvedSessionTarget?.ok || params.resolvedSessionTarget.sessionId !== params.sessionId))) {
      return { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_unavailable' };
    }
    let pendingStopped = false;
    let waitStopped: boolean;
    try {
      await blockPendingQueueV2Delivery({
        token: params.credentials.token, sessionId: params.sessionId, localId: params.localId,
        reason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
        runtimeIssueV1: { ...params.failureIssue, code: INPUT_STOPPED_BEFORE_READ, sanitizedPreview: INPUT_STOPPED_PREVIEW },
      });
      pendingStopped = true;
    } catch (error) {
      const code = readAxiosResponseErrorCode(error);
      if (code !== 'not-found' && code !== 'delivery-settlement-conflict') throw error;
    } finally {
      waitStopped = await cancelRecoveryWait({ sessionId: params.sessionId, inputLocalId: params.localId, issue: params.failureIssue });
    }
    if (waitStopped) return { kind: 'wait_cancelled' };
    return pendingStopped ? { kind: 'pending_retired' } : { kind: 'turn_cancel_refused', status: 'notCurrent', code: 'notCurrent' };
  }

  // A signed pressed step runs in a Session created here for this Run.
  // Stop its runtime after fencing the input so it cannot start on resume.
  const stopPressedSession = async (): Promise<CancelSessionInputResult> => {
    const stopped = await stopPressedStepRunner?.(params.sessionId).catch(() => null);
    return stopped && isTerminalHostPhysicallyRetiredStopResult(stopped)
      ? { kind: 'session_stopped' }
      : { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_unavailable' };
  };

  try {
    await discardPendingQueueV2Messages({
      token: params.credentials.token,
      sessionId: params.sessionId,
      localIds: [params.localId],
      reason: 'session_input_cancelled',
    });
    return params.credentials.pressedWorkflowRun ? await stopPressedSession() : { kind: 'pending_retired' };
  } catch (error) {
    if (!isAxiosError(error) || error.response?.status !== 404) throw error;
    const responseData: unknown = error.response.data;
    if (!responseData || typeof responseData !== 'object'
      || !('error' in responseData) || typeof responseData.error !== 'string') {
      throw error;
    }
    // The server deliberately collapses absence and denied submit authority.
    // Neither is evidence that this exact input has stopped.
    if (responseData.error === 'session-not-found') return { kind: 'turn_cancel_unavailable', code: responseData.error };
    if (responseData.error !== 'not-found') throw error;
  }

  if (params.credentials.pressedWorkflowRun) return await stopPressedSession();

  try {
    const step = enrolled ? await openEnrolledStepSession(params) : undefined;
    if (step?.ok === false || (enrolled && !step)) return { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_unavailable' };
    const transport = step?.target ?? params.resolvedSessionTarget ?? await resolveSessionTransportContext({
      reason: 'session-control',
      credentials: params.credentials,
      idOrPrefix: params.sessionId,
    });
    if (!transport.ok || transport.sessionId !== params.sessionId) {
      return { kind: 'turn_cancel_unavailable', code: transport.ok ? 'session_identity_mismatch' : transport.code };
    }
    const rpc = {
      token: params.credentials.token,
      sessionId: transport.sessionId,
      method: `${transport.sessionId}:${SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1}`,
      request: {
        sessionId: transport.sessionId,
        localId: params.localId,
        ...(params.onlyIfUnshared ? { onlyIfUnshared: params.onlyIfUnshared } : {}),
      },
    };
    const response = transport.mode === 'plain'
      ? await callSessionRpc({ ...rpc, mode: 'plain' })
      : await callSessionRpc({ ...rpc, mode: 'e2ee', ctx: transport.ctx });
    const parsed = SessionInputCancelExactTurnResultV1Schema.safeParse(response);
    if (!parsed.success) return { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_invalid_result' };
    if (parsed.data.sessionId !== params.sessionId || parsed.data.localId !== params.localId) {
      return { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_identity_mismatch' };
    }
    if (!parsed.data.ok) {
      return { kind: 'turn_cancel_refused', status: parsed.data.status, code: parsed.data.errorCode ?? parsed.data.status };
    }
    return { kind: 'turn_cancel_requested' };
  } catch (error) {
    return {
      kind: 'turn_cancel_unavailable',
      code: error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'session_input_cancel_unavailable',
    };
  }
}
