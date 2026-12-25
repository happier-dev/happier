import type { SessionEncryptionContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { randomUUID } from 'node:crypto';
import { buildSessionEventContent } from '@/api/session/sessionEventContent';

import {
  resolveMetadataStringOverrideV1,
} from '@happier-dev/agents';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  HAPPIER_SESSION_MESSAGE_PROVENANCE_META_KEY,
  findSessionTurnByUserMessageSeq,
  SessionMessageProvenanceV1Schema,
  readPendingLocalId,
  type SessionMessageProvenanceV1,
  type SessionTurnsProjectionV1,
  type PendingRequestedActionV1,
} from '@happier-dev/protocol';

import { fetchEncryptedTranscriptPageAfterSeq } from '@/api/session/fetchEncryptedTranscriptWindow';
import { readAuthenticationStatus } from '@/api/client/httpStatusError';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';
import {
  type PendingQueueDeliveryBlockedReason,
  readPendingQueueV2DeliveryByLocalIdFromServer,
} from '@/api/session/pendingQueueV2Transport';
import { admitSessionUserMessageToPendingQueue } from './admitSessionUserMessage';
import {
  findTranscriptEncryptedMessageByLocalIdV2,
  waitForTranscriptEncryptedMessageByLocalId,
} from '@/api/session/transcriptMessageLookup';
import type { Credentials } from '@/persistence';
import {
  detectSessionTurnActivity,
  isMemoryArtifactDecryptedRow,
  isSessionUserMessage,
  SessionTurnActivityUnavailableError,
  type SessionTurnActivity,
} from '@/session/query/detectSessionTurnInFlight';
import { commitSessionStoredMessage, fetchSessionById, fetchSessionTurnsProjection, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import {
  PROVIDER_OBSERVED_USER_PROMPT_META_KEY,
  readProviderObservedUserPromptHandoff,
} from '@/session/shared/providerObservedUserPrompt';
import { readTranscriptSidechainId } from '@/session/shared/readTranscriptSidechainId';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { waitForIdleViaSocket } from '@/session/transport/socket/sessionSocketAgentState';
import {
  decryptSessionPayload,
  encryptSessionPayload,
  tryDecryptSessionMetadata,
} from '@/session/transport/encryption/sessionEncryptionContext';
import {
  detectSessionTurnLifecycleEvent,
  isSessionTurnCompletionProof,
} from '@/session/shared/sessionTurnLifecycle';

import { resolveSessionTransportContext } from './resolveSessionTransportContext';
import { requestInactiveSessionResume } from './requestInactiveSessionResume';
import { resolveSessionMessagePermissionIntent } from './resolveSessionMessagePermissionIntent';
import { resolveSessionUserMessageRequestedAction } from './resolveSessionUserMessageRequestedAction';

export type SendSessionMessageResult =
  | Readonly<{ ok: true; sessionId: string; localId: string; waited: boolean; suppressed?: true }>
  | Readonly<{
      ok: false;
      /**
       * `resume_failed` comes from the inactive-session resume seam and means the
       * machine took the request and did not start the Session. It is distinct
       * from `unsupported`, which claims this Session or daemon cannot do it at
       * all — see `InactiveSessionResumeResult`.
       */
      code: 'invalid_arguments' | 'session_not_found' | 'session_id_ambiguous' | 'session_lookup_timeout' | 'session_archived' | 'permission_escalation_denied' | 'unsupported' | 'resume_failed' | 'timeout' | 'wait_failed';
      candidates?: string[];
      message?: string;
    }>;

function resolveModelId(params: Readonly<{
  modelOverride?: string | null;
  decryptedMetadata: unknown;
}>): string {
  if (params.modelOverride !== undefined) {
    return params.modelOverride ?? 'default';
  }
  const resolved = resolveMetadataStringOverrideV1(params.decryptedMetadata, 'modelOverrideV1', 'modelId');
  return resolved?.value ?? '';
}

function unknownCurrentUserTurnActivity(): SessionTurnActivity {
  return {
    pendingUserTurns: 1,
    activeTaskInFlight: false,
    turnInFlight: true,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.trunc(ms))));
}

function decryptTranscriptRowContent(params: Readonly<{
  content: { t: 'encrypted'; c: string } | { t: 'plain'; v: unknown };
  ctx: SessionEncryptionContext;
}>): unknown | null {
  if (params.content.t === 'plain') {
    return params.content.v;
  }
  try {
    return decryptSessionPayload({
      ctx: params.ctx,
      ciphertextBase64: params.content.c,
    });
  } catch {
    return null;
  }
}

function isAssistantTurnCompletionProof(value: unknown): boolean {
  if (!value || isMemoryArtifactDecryptedRow(value) || isSessionUserMessage(value)) {
    return false;
  }
  return isSessionTurnCompletionProof(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readNonnegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function readStructuredIssuePreview(value: unknown): string | null {
  const record = asRecord(value);
  const preview = typeof record?.sanitizedPreview === 'string' ? record.sanitizedPreview.trim() : '';
  return preview.length > 0 ? preview : null;
}

function readTranscriptRuntimeIssuePreview(value: unknown): string | null {
  const record = asRecord(value);
  const content = asRecord(record?.content);
  const data = asRecord(content?.data);
  const message = typeof data?.message === 'string' ? data.message.trim() : '';
  return message.length > 0 ? message : null;
}

function hasTranscriptRuntimeIssue(value: unknown): boolean {
  const record = asRecord(value);
  const meta = asRecord(record?.meta);
  const code = typeof meta?.runtimeIssueCode === 'string' ? meta.runtimeIssueCode.trim() : '';
  return code.length > 0;
}

function readTranscriptLifecycleIssuePreview(value: unknown): string | null {
  const record = asRecord(value);
  const content = asRecord(record?.content);
  const data = asRecord(content?.data);
  return readStructuredIssuePreview(data?.issue);
}

function formatStructuredTurnFailureMessage(
  kind: 'failed' | 'cancelled' | 'aborted',
  preview?: string | null,
): string {
  if (kind === 'cancelled') return 'Current turn cancelled';
  if (kind === 'aborted') return 'Current turn aborted';
  const suffix = preview && preview.trim().length > 0 ? `: ${preview.trim()}` : '';
  return `Current turn failed${suffix}`;
}

function readAssistantTurnFailure(value: unknown): string | null {
  if (!value || isMemoryArtifactDecryptedRow(value) || isSessionUserMessage(value)) {
    return null;
  }
  const lifecycleEvent = detectSessionTurnLifecycleEvent(value);
  if (lifecycleEvent === 'turn_failed') {
    return formatStructuredTurnFailureMessage('failed', readTranscriptLifecycleIssuePreview(value));
  }
  if (lifecycleEvent === 'turn_cancelled') {
    return formatStructuredTurnFailureMessage('cancelled');
  }
  if (lifecycleEvent === 'turn_aborted') {
    return formatStructuredTurnFailureMessage('aborted');
  }
  if (hasTranscriptRuntimeIssue(value)) {
    return formatStructuredTurnFailureMessage('failed', readTranscriptRuntimeIssuePreview(value));
  }
  return null;
}

type AssistantTurnOutcome =
  | Readonly<{ kind: 'missing' }>
  | Readonly<{ kind: 'completed' }>
  | Readonly<{ kind: 'failed'; message: string }>;

type CurrentPromptDeliveryOutcome =
  | Readonly<{ kind: 'delivered'; seq: number }>
  | Readonly<{ kind: 'blocked'; reason: PendingQueueDeliveryBlockedReason }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'missing' }>;

const CURRENT_PROMPT_DELIVERY_POLL_MS = 250;

function formatBlockedPromptDeliveryFailure(reason: PendingQueueDeliveryBlockedReason): string {
  return `Current turn failed: pending delivery blocked (${reason})`;
}

async function readCurrentPromptPendingProjection(params: Readonly<{
  token: string;
  sessionId: string;
  localId: string;
  signal: AbortSignal;
  reportReadFailure: ReportWaitReadFailure;
}>): Promise<
  | Readonly<{ kind: 'available'; status: Awaited<ReturnType<typeof readPendingQueueV2DeliveryByLocalIdFromServer>> }>
  | Readonly<{ kind: 'unavailable' }>
> {
  try {
    return {
      kind: 'available',
      status: await readPendingQueueV2DeliveryByLocalIdFromServer({ token: params.token, sessionId: params.sessionId, localId: params.localId, signal: params.signal }),
    };
  } catch (error) {
    // Authentication failures cannot recover within this wait; the caller reports them as wait_failed.
    if (readAuthenticationStatus(error) !== null) throw error;
    if (!params.signal.aborted) params.reportReadFailure('pending_projection', error);
    return { kind: 'unavailable' };
  }
}

type WaitReadFailureSource = 'pending_projection' | 'observed_prompt_scan' | 'exact_lookup' | 'turns_projection' | 'outcome_read' | 'session_snapshot' | 'turn_activity';
type ReportWaitReadFailure = (source: WaitReadFailureSource, error: unknown, outcome?: string) => void;

/**
 * Logs each distinct retried read failure once per wait.
 * Only classification fields are logged: error messages and URLs can carry prompt text or tokens.
 */
function createWaitReadFailureReporter(sessionId: string): ReportWaitReadFailure {
  const reported = new Set<string>();
  return (source, error, outcome) => {
    const serialized = serializeAxiosErrorForLog(error);
    const fields: Record<string, unknown> = {
      errorName: serialized.name,
      errorCode: serialized.code,
      httpStatus: serialized.status,
      responseError: serialized.responseError,
      responseReason: serialized.responseReason,
    };
    const key = [source, outcome, fields.httpStatus ?? fields.errorCode ?? fields.errorName].join(':');
    if (reported.has(key)) return;
    reported.add(key);
    logger.infoFile('[SESSION SEND WAIT] Read failed; retrying until the deadline', {
      sessionId,
      source,
      ...(outcome ? { outcome } : {}),
      ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
    });
  };
}

async function waitForObservedUserTurn(params: Readonly<{
  token: string;
  sessionId: string;
  localId: string;
  ctx: SessionEncryptionContext;
  afterSeq: number;
  deadlineMs: number;
  signal: AbortSignal;
  reportReadFailure: ReportWaitReadFailure;
}>): Promise<number | null> {
  let afterSeq = params.afterSeq;
  const limit = 100;
  // The runner supplies provenance only for a prompt it observed from our dispatch.
  // An older runner's untagged prompt cannot confirm a particular send.
  while (Date.now() < params.deadlineMs) {
    const rows = await fetchEncryptedTranscriptPageAfterSeq({
      token: params.token,
      sessionId: params.sessionId,
      afterSeq,
      limit,
      deadlineAtMs: params.deadlineMs,
      signal: params.signal,
    }).catch((error: unknown) => {
      if (readAuthenticationStatus(error) !== null) throw error;
      if (!params.signal.aborted) params.reportReadFailure('observed_prompt_scan', error);
      return [];
    });
    if (Date.now() >= params.deadlineMs) break;
    const previousAfterSeq = afterSeq;
    for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
      if (row.seq <= afterSeq) continue;
      afterSeq = row.seq;
      if (!row.localId) continue;
      const value = asRecord(decryptTranscriptRowContent({ content: row.content, ctx: params.ctx }));
      if (value?.role !== 'user' || asRecord(value.meta)?.[PROVIDER_OBSERVED_USER_PROMPT_META_KEY] !== true) continue;
      if (readTranscriptSidechainId(row.sidechainId, value)) continue;
      if (readProviderObservedUserPromptHandoff(value.meta)?.localId === params.localId) {
        return row.seq;
      }
    }
    const remainingMs = params.deadlineMs - Date.now();
    if (remainingMs > 0 && (rows.length < limit || afterSeq === previousAfterSeq)) {
      await sleep(Math.min(CURRENT_PROMPT_DELIVERY_POLL_MS, remainingMs));
    }
  }
  return null;
}

async function waitForCurrentPromptDelivery(params: Readonly<{
  token: string;
  sessionId: string;
  localId: string;
  deadlineMs: number;
  signal: AbortSignal;
  preAdmissionSeq: number | null;
  ctx: SessionEncryptionContext;
  reportReadFailure: ReportWaitReadFailure;
}>): Promise<CurrentPromptDeliveryOutcome> {
  const { deadlineMs, signal } = params;
  let pendingReadUnavailable = false;

  while (Date.now() < deadlineMs) {
    const remainingMs = deadlineMs - Date.now();
    const materialized = await waitForTranscriptEncryptedMessageByLocalId({
      token: params.token,
      sessionId: params.sessionId,
      localId: params.localId,
      maxWaitMs: Math.max(1, Math.min(CURRENT_PROMPT_DELIVERY_POLL_MS, remainingMs)),
      signal,
      onError: (error) => {
        if (!signal.aborted) params.reportReadFailure('exact_lookup', error);
      },
    });
    if (signal.aborted || Date.now() >= deadlineMs) break;
    if (materialized) {
      return { kind: 'delivered', seq: materialized.seq };
    }

    const pending = await readCurrentPromptPendingProjection(params);
    if (signal.aborted || Date.now() >= deadlineMs) break;
    pendingReadUnavailable = pending.kind === 'unavailable';
    if (pending.kind === 'unavailable') continue;
    if (pending.status?.status === 'blocked') return { kind: 'blocked', reason: pending.status.reason };
    const { preAdmissionSeq } = params;
    if (pending.status !== null || preAdmissionSeq === null || Date.now() >= deadlineMs) continue;

    // Ordinary settlement writes the transcript row atomically with retiring Pending.
    // Confirm an exact miss after Pending disappears before scanning for an attributed handoff.
    const exact = await findTranscriptEncryptedMessageByLocalIdV2({
      token: params.token,
      sessionId: params.sessionId,
      localId: params.localId,
      serverUrl: resolveServerHttpBaseUrl(),
      timeoutMs: Math.max(1, Math.min(CURRENT_PROMPT_DELIVERY_POLL_MS, deadlineMs - Date.now())),
      signal,
    });
    if (signal.aborted || Date.now() >= deadlineMs) break;
    if (exact.type === 'found') {
      return { kind: 'delivered', seq: exact.message.seq };
    }
    if (exact.type === 'auth_failed') throw exact.error;
    if (exact.type === 'unhealthy') params.reportReadFailure('exact_lookup', exact.error, `unhealthy:${exact.reason}`);
    if (exact.type === 'protocol_error') params.reportReadFailure('exact_lookup', exact.error, 'protocol_error');
    if (exact.type === 'not_found') {
      const observedSeq = await waitForObservedUserTurn({ ...params, afterSeq: preAdmissionSeq, deadlineMs });
      return observedSeq === null ? { kind: 'missing' } : { kind: 'delivered', seq: observedSeq };
    }
    // On older servers the lookup may return immediately because the route is unsupported.
    const retryMs = deadlineMs - Date.now();
    if (retryMs > 0) await sleep(Math.min(CURRENT_PROMPT_DELIVERY_POLL_MS, retryMs));
  }

  return { kind: pendingReadUnavailable ? 'unavailable' : 'missing' };
}

function readProjectedTurnOutcome(
  turn: NonNullable<ReturnType<typeof findSessionTurnByUserMessageSeq>>,
): AssistantTurnOutcome {
  if (turn.status === 'completed' && typeof turn.transcriptAnchors?.endSeqInclusive === 'number') {
    return { kind: 'completed' };
  }
  if (turn.status === 'failed' || turn.status === 'cancelled') {
    return {
      kind: 'failed',
      message: formatStructuredTurnFailureMessage(turn.status, readStructuredIssuePreview(turn.lastRuntimeIssue)),
    };
  }
  return { kind: 'missing' };
}

async function readLegacyTranscriptTurnOutcome(params: Readonly<{
  token: string;
  sessionId: string;
  materializedSeq: number;
  ctx: SessionEncryptionContext;
  deadlineMs: number;
  signal: AbortSignal;
}>): Promise<AssistantTurnOutcome> {
  const limit = 100;
  let afterSeq = params.materializedSeq;
  let sawCompletion = false;
  while (Date.now() < params.deadlineMs) {
    const rows = await fetchEncryptedTranscriptPageAfterSeq({
      token: params.token,
      sessionId: params.sessionId,
      afterSeq,
      limit,
      deadlineAtMs: params.deadlineMs,
      signal: params.signal,
    });
    const previousAfterSeq = afterSeq;
    for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
      if (row.seq <= afterSeq) continue;
      afterSeq = row.seq;
      const decrypted = decryptTranscriptRowContent({ content: row.content, ctx: params.ctx });
      if (readTranscriptSidechainId(row.sidechainId, decrypted)) continue;
      // An unreadable row may be the next user message. Never attribute anything beyond it.
      if (decrypted === null || isSessionUserMessage(decrypted)) {
        return { kind: sawCompletion ? 'completed' : 'missing' };
      }
      const failure = readAssistantTurnFailure(decrypted);
      if (failure) return { kind: 'failed', message: failure };
      if (isAssistantTurnCompletionProof(decrypted)) sawCompletion = true;
    }
    if (rows.length < limit || afterSeq === previousAfterSeq) {
      return { kind: sawCompletion ? 'completed' : 'missing' };
    }
  }
  return { kind: 'missing' };
}

async function waitForAssistantOutcomeAfterCurrentUserTurn(params: Readonly<{
  readOutcome: () => Promise<AssistantTurnOutcome>;
  deadlineMs: number;
  reportReadFailure: ReportWaitReadFailure;
}>): Promise<AssistantTurnOutcome> {
  // No read starts after the caller's deadline; each read is bounded by what remains of it.
  while (Date.now() < params.deadlineMs) {
    try {
      const outcome = await params.readOutcome();
      if (Date.now() < params.deadlineMs && outcome.kind !== 'missing') {
        return outcome;
      }
    } catch (error) {
      // Authentication failures end the wait; the caller reports them as wait_failed.
      if (readAuthenticationStatus(error) !== null) throw error;
      // Missing proof is not success. Keep polling until the caller's wait budget expires.
      params.reportReadFailure('outcome_read', error);
    }

    const remainingMs = params.deadlineMs - Date.now();
    if (remainingMs > 0) await sleep(Math.min(100, remainingMs));
  }
  return { kind: 'missing' };
}

export async function sendSessionMessage(params: Readonly<{
  credentials: Credentials;
  idOrPrefix: string;
  message: string;
  provenance?: SessionMessageProvenanceV1;
  kind?: 'user' | 'notice';
  from?: string;
  wait: boolean;
  timeoutMs: number;
  localId?: string;
  resumeInactiveSession?: boolean;
  permissionModeOverride?: string;
  permissionModeCeiling?: string;
  modelOverride?: string | null;
  requestedAction?: PendingRequestedActionV1;
  pendingAdmissionMode?: 'continuation_if_no_queued_user_input';
  /** Drops `pendingAdmissionMode` for this message. Asked after `canAdmit`, with the same Session. */
  admitBesideQueuedInput?: (rawSession: RawSessionRecord) => Promise<boolean>;
  /** Recheck a synthetic input's authority after transport lookup, before Pending custody. */
  canAdmit?: (context: Readonly<{ rawSession: RawSessionRecord; metadata: Record<string, unknown> | null }>) => boolean | Promise<boolean>;
}>): Promise<SendSessionMessageResult> {
  if ((params.from !== undefined && (params.kind !== 'notice' || !params.from.trim()))
    || (params.kind === 'notice' && (params.wait || params.permissionModeOverride !== undefined || params.modelOverride !== undefined))) {
    return { ok: false, code: 'invalid_arguments', message: 'Notices accept a sender label but cannot wait for an agent or override its model or permissions' };
  }
  const sessionTarget = await resolveSessionTransportContext({
    credentials: params.credentials,
    idOrPrefix: params.idOrPrefix,
  });
  if (!sessionTarget.ok) {
    return {
      ok: false,
      code: sessionTarget.code,
      ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}),
    };
  }
  const sessionId = sessionTarget.sessionId;
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('Resolved session transport context is missing session id');
  }
  const archivedAt = (sessionTarget.rawSession as { archivedAt?: unknown }).archivedAt;
  if (archivedAt !== null && archivedAt !== undefined) {
    return { ok: false, code: 'session_archived' };
  }

  if (params.localId !== undefined && readPendingLocalId(params.localId) === null) {
    throw new Error('Pending localId must not be blank');
  }
  const localId = readPendingLocalId(params.localId) ?? randomUUID();
  if (params.kind === 'notice') {
    const record = buildSessionEventContent({
      type: 'message',
      message: `${params.from?.trim() ?? 'Notice'}: ${params.message}`,
    }, localId);
    await commitSessionStoredMessage({
      token: params.credentials.token,
      sessionId,
      localId,
      messageRole: 'event',
      content: sessionTarget.mode === 'plain'
        ? { t: 'plain', v: record }
        : { t: 'encrypted', c: encryptSessionPayload({
            ctx: sessionTarget.ctx,
            payload: record,
            idempotencyKey: `session-notice:v1:${sessionId}:${localId}`,
          }) },
    });
    return { ok: true, sessionId, localId, waited: false };
  }
  const decryptedMetadata = tryDecryptSessionMetadata({
    credentials: params.credentials,
    rawSession: sessionTarget.rawSession,
  });
  const permissionResolution = resolveSessionMessagePermissionIntent({
    permissionModeOverride: params.permissionModeOverride,
    permissionModeCeiling: params.permissionModeCeiling,
    decryptedMetadata,
  });
  if (!permissionResolution.ok) {
    return permissionResolution;
  }
  const permissionIntent = permissionResolution.permissionIntent;
  const modelId = resolveModelId({
    modelOverride: params.modelOverride,
    decryptedMetadata,
  });

  const shouldUseRuntimeRpc = sessionTarget.rawSession.active === true;
  const shouldResumeInactiveSession = !shouldUseRuntimeRpc && params.resumeInactiveSession !== false;
  if (params.canAdmit && !(await params.canAdmit({ rawSession: sessionTarget.rawSession, metadata: asRecord(decryptedMetadata) }))) {
    return { ok: true, sessionId, localId, waited: false, suppressed: true };
  }
  const pendingAdmissionMode = params.pendingAdmissionMode && await params.admitBesideQueuedInput?.(sessionTarget.rawSession)
    ? undefined : params.pendingAdmissionMode;
  const preAdmissionSeq = readNonnegativeInteger(sessionTarget.rawSession.seq);
  const admission = await admitSessionUserMessageToPendingQueue({
    credentials: params.credentials,
    sessionId,
    mode: sessionTarget.mode,
    ctx: sessionTarget.ctx,
    localId,
    text: params.message,
    ...(params.provenance ? { meta: {
      [HAPPIER_SESSION_MESSAGE_PROVENANCE_META_KEY]: SessionMessageProvenanceV1Schema.parse(params.provenance),
    } } : {}),
    permissionIntent,
    modelId,
    requestedAction: resolveSessionUserMessageRequestedAction({
      deliveryIntent: shouldResumeInactiveSession ? 'runtime_bootstrap' : 'ordinary',
      ...(params.requestedAction ? { requestedAction: params.requestedAction } : {}),
    }),
    ...(pendingAdmissionMode ? { pendingAdmissionMode } : {}),
  });

  if (admission.status === 'unconfirmed') {
    return {
      ok: false,
      code: 'timeout',
      message: admission.message,
    };
  }

  if (admission.status === 'suppressed') {
    return { ok: true, sessionId, localId, waited: false, suppressed: true };
  }

  // The server found this exact localId in the terminal transcript. Starting
  // an inactive runtime now would create work without pending custody.
  if (admission.status === 'already_terminal') {
    return { ok: true, sessionId, localId, waited: false };
  }

  if (shouldResumeInactiveSession) {
    const resumeResult = await requestInactiveSessionResume({
      credentials: params.credentials,
      sessionId,
      localId,
      rawSession: sessionTarget.rawSession,
      metadata: asRecord(decryptedMetadata) ?? {},
      timeoutMs: params.timeoutMs,
    });
    if (resumeResult.ok) {
      if (!params.wait) {
        return {
          ok: true,
          sessionId,
          localId,
          waited: false,
        };
      }
      // The common wait path below observes exact materialization and terminal
      // evidence; resume acknowledgement alone is never provider acceptance.
    } else {
      return {
        ok: false,
        code: resumeResult.code,
        message: resumeResult.message,
      };
    }
  }

  if (shouldUseRuntimeRpc) {
    // The enqueue event is the durable wake. This direct nudge only reduces latency when the
    // runner is already connected; failure cannot revoke or bypass the canonical Pending row.
    await callSessionRpc({
      token: params.credentials.token,
      sessionId,
      mode: sessionTarget.mode,
      ctx: sessionTarget.ctx,
      method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1}`,
      request: { protocolVersion: 1 },
      timeoutMs: Math.min(5_000, params.timeoutMs),
    }).catch(() => undefined);
  }

  if (!params.wait) {
    return {
      ok: true,
      sessionId: sessionId,
      localId,
      waited: false,
    };
  }

  const deadlineMs = Date.now() + params.timeoutMs;
  const waitSignal = AbortSignal.timeout(Math.max(1, Math.trunc(params.timeoutMs)));
  const reportReadFailure = createWaitReadFailureReporter(sessionId);

  try {
    const promptDelivery = await waitForCurrentPromptDelivery({
      token: params.credentials.token,
      sessionId: sessionId,
      localId,
      deadlineMs,
      signal: waitSignal,
      preAdmissionSeq,
      ctx: sessionTarget.ctx,
      reportReadFailure,
    });
    if (promptDelivery.kind === 'blocked') {
      return {
        ok: false,
        code: 'wait_failed',
        message: formatBlockedPromptDeliveryFailure(promptDelivery.reason),
      };
    }
    if (promptDelivery.kind === 'unavailable') {
      return {
        ok: false,
        code: 'wait_failed',
      };
    }
    if (promptDelivery.kind === 'missing') {
      return {
        ok: false,
        code: 'timeout',
      };
    }
    const materializedSeq = promptDelivery.seq;

    const token = params.credentials.token;
    const { ctx, mode, rawSession } = sessionTarget;
    let lastTurnsProjection: SessionTurnsProjectionV1 | null = null;
    let nextTurnsProjectionReadAt = 0;
    async function readBoundTurn() {
      const now = Date.now();
      if (now >= nextTurnsProjectionReadAt && now < deadlineMs) {
        nextTurnsProjectionReadAt = now + 500;
        try {
          lastTurnsProjection = await fetchSessionTurnsProjection({ token, sessionId, timeoutMs: deadlineMs - now, signal: waitSignal });
        } catch (error) {
          if (readAuthenticationStatus(error) !== null) throw error;
          if (!waitSignal.aborted) reportReadFailure('turns_projection', error);
        }
      }
      return findSessionTurnByUserMessageSeq(lastTurnsProjection?.turns, materializedSeq);
    }

    const legacyController = new AbortController();
    const legacySignal = AbortSignal.any([waitSignal, legacyController.signal]);
    async function waitForLegacyIdle() {
      const waitSessionSnapshot = await fetchSessionById({ token, sessionId, signal: legacySignal })
        .catch((error: unknown) => {
          if (readAuthenticationStatus(error) !== null) throw error;
          if (!legacySignal.aborted) reportReadFailure('session_snapshot', error);
          return null;
        }) ?? rawSession;
      const recheckTurnActivity = () => detectSessionTurnActivity({
        token,
        sessionId,
        encryptionMode: mode,
        encryptionKey: ctx.encryptionKey,
        encryptionVariant: ctx.encryptionVariant,
        afterSeqExclusive: Math.max(0, materializedSeq - 1),
        deadlineAtMs: deadlineMs,
        signal: legacySignal,
      });
      const initialTurnActivity = await recheckTurnActivity().catch((error: unknown) => {
        const cause = error instanceof SessionTurnActivityUnavailableError ? error.originalError : error;
        if (readAuthenticationStatus(cause) !== null) throw cause;
        if (!legacySignal.aborted) reportReadFailure('turn_activity', cause);
        return null;
      });
      legacySignal.throwIfAborted();
      if (Date.now() >= deadlineMs) throw new Error('timeout');
      const agentState = waitSessionSnapshot.agentState;
      await waitForIdleViaSocket({
        token,
        sessionId,
        ctx,
        sessionEncryptionMode: mode,
        timeoutMs: deadlineMs - Date.now(),
        signal: legacySignal,
        initialTurnActivity: initialTurnActivity ?? unknownCurrentUserTurnActivity(),
        initialTurnActivityRequiresTranscriptIdleEvidence: initialTurnActivity === null,
        recheckTurnActivity,
        initialAgentStateCiphertextBase64: typeof agentState === 'string' && agentState.trim() ? agentState.trim() : null,
      });
    }

    // Legacy transcript completion still needs idle evidence. Keep checking the exact
    // projection while idle is pending, since another input can keep the session busy.
    let legacyIdle: Promise<{ idle: true } | { idle: false; error: unknown }> | undefined;
    const readOutcome = async (): Promise<AssistantTurnOutcome> => {
      const turn = await readBoundTurn();
      if (turn) {
        legacyController.abort();
        return readProjectedTurnOutcome(turn);
      }
      if (legacySignal.aborted || Date.now() >= deadlineMs) return { kind: 'missing' };
      legacyIdle ??= waitForLegacyIdle().then(
        () => ({ idle: true }),
        (error: unknown) => ({ idle: false, error }),
      );
      let wakeTimer: ReturnType<typeof setTimeout> | undefined;
      const nextRead = new Promise<null>((resolve) => {
        wakeTimer = setTimeout(resolve, Math.max(0, Math.min(nextTurnsProjectionReadAt, deadlineMs) - Date.now()), null);
      });
      const idle = await Promise.race([legacyIdle, nextRead]).finally(() => clearTimeout(wakeTimer));
      if (!idle) return { kind: 'missing' };
      if (!idle.idle) {
        if (readAuthenticationStatus(idle.error) !== null) throw idle.error;
        if (!legacySignal.aborted) reportReadFailure('turn_activity', idle.error);
        return { kind: 'missing' };
      }
      return readLegacyTranscriptTurnOutcome({
        token,
        sessionId,
        materializedSeq,
        ctx,
        deadlineMs,
        signal: waitSignal,
      });
    };
    const assistantTurnOutcome = await waitForAssistantOutcomeAfterCurrentUserTurn({ readOutcome, deadlineMs, reportReadFailure })
      .finally(async () => {
        legacyController.abort();
        await legacyIdle;
      });
    if (assistantTurnOutcome.kind === 'failed') {
      return {
        ok: false,
        code: 'wait_failed',
        message: assistantTurnOutcome.message,
      };
    }
    if (assistantTurnOutcome.kind !== 'completed') {
      return {
        ok: false,
        code: 'timeout',
      };
    }
    return {
      ok: true,
      sessionId: sessionId,
      localId,
      waited: true,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error ?? '');
    if (errorMessage === 'timeout' || waitSignal.aborted) {
      return {
        ok: false,
        code: 'timeout',
      };
    }
    return {
      ok: false,
      code: 'wait_failed',
      message: errorMessage || 'Wait for idle failed',
    };
  }
}
