import type { SessionEncryptionContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { randomUUID } from 'node:crypto';
import { buildSessionEventContent } from '@/api/session/sessionEventContent';

import {
  resolveMetadataStringOverrideV1,
} from '@happier-dev/agents';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  HAPPIER_SESSION_MESSAGE_PROVENANCE_META_KEY,
  SessionMessageProvenanceV1Schema,
  readPendingLocalId,
  type SessionMessageProvenanceV1,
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
  type TranscriptMessageLookupResult,
} from '@/api/session/transcriptMessageLookup';
import type { Credentials } from '@/persistence';
import {
  detectSessionTurnActivity,
  isMemoryArtifactDecryptedRow,
  isSessionUserMessage,
  type SessionTurnActivity,
} from '@/session/query/detectSessionTurnInFlight';
import { commitSessionStoredMessage, fetchSessionById, fetchSessionTurnsProjection, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import {
  PROVIDER_OBSERVED_USER_PROMPT_META_KEY,
  readProviderObservedUserPromptHandoff,
} from '@/session/shared/providerObservedUserPrompt';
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

function readProjectedCurrentTurnFailure(params: Readonly<{
  session: unknown;
  currentUserCreatedAt: number;
}>): string | null {
  const record = asRecord(params.session);
  if (!record) return null;
  const latestTurnStatus = record.latestTurnStatus;
  if (latestTurnStatus !== 'failed' && latestTurnStatus !== 'cancelled') {
    return null;
  }
  const observedAt = readNonnegativeInteger(record.latestTurnStatusObservedAt);
  if (observedAt === null || observedAt < params.currentUserCreatedAt) {
    return null;
  }
  return formatStructuredTurnFailureMessage(
    latestTurnStatus,
    readStructuredIssuePreview(record.lastRuntimeIssue),
  );
}

async function resolveCurrentTurnAfterSeqExclusive(params: Readonly<{
  token: string;
  sessionId: string;
  localId: string;
  materializedSeq: number;
  ctx: SessionEncryptionContext;
}>): Promise<number> {
  const materializedSeq = Math.max(0, Math.trunc(params.materializedSeq));
  const fallbackAfterSeqExclusive = Math.max(0, materializedSeq - 1);

  try {
    const windowSize = 50;
    const rows = await fetchEncryptedTranscriptPageAfterSeq({
      token: params.token,
      sessionId: params.sessionId,
      afterSeq: Math.max(0, materializedSeq - windowSize),
      limit: windowSize + 1,
    });
    const orderedRows = [...rows].sort((a, b) => a.seq - b.seq);
    for (let index = orderedRows.length - 1; index >= 0; index -= 1) {
      const row = orderedRows[index];
      if (row?.localId === params.localId) {
        return Math.max(0, row.seq - 1);
      }
    }

    for (let index = orderedRows.length - 1; index >= 0; index -= 1) {
      const row = orderedRows[index];
      if (!row) {
        continue;
      }
      if (row.content.t === 'plain') {
        if (isSessionUserMessage(row.content.v)) {
          return Math.max(0, row.seq - 1);
        }
        continue;
      }
      try {
        if (isSessionUserMessage(decryptSessionPayload({
          ctx: params.ctx,
          ciphertextBase64: row.content.c,
        }))) {
          return Math.max(0, row.seq - 1);
        }
      } catch {
        continue;
      }
    }

    return fallbackAfterSeqExclusive;
  } catch {
    return fallbackAfterSeqExclusive;
  }
}

type AssistantTurnOutcome =
  | Readonly<{ kind: 'missing' }>
  | Readonly<{ kind: 'completed' }>
  | Readonly<{ kind: 'failed'; message: string }>;

type CurrentUserTurn = Pick<TranscriptMessageLookupResult, 'seq' | 'createdAt'> & { localId: string };

type CurrentPromptDeliveryOutcome =
  | Readonly<{ kind: 'delivered'; message: CurrentUserTurn }>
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
  reportReadFailure: ReportWaitReadFailure;
}>): Promise<
  | Readonly<{ kind: 'available'; status: Awaited<ReturnType<typeof readPendingQueueV2DeliveryByLocalIdFromServer>> }>
  | Readonly<{ kind: 'unavailable' }>
> {
  try {
    return {
      kind: 'available',
      status: await readPendingQueueV2DeliveryByLocalIdFromServer({ token: params.token, sessionId: params.sessionId, localId: params.localId }),
    };
  } catch (error) {
    // Authentication failures cannot recover within this wait; the caller reports them as wait_failed.
    if (readAuthenticationStatus(error) !== null) throw error;
    params.reportReadFailure('pending_projection', error);
    return { kind: 'unavailable' };
  }
}

type WaitReadFailureSource = 'pending_projection' | 'observed_prompt_scan' | 'exact_lookup' | 'turns_projection' | 'outcome_read';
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

function normalizePromptText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

async function waitForObservedUserTurn(params: Readonly<{
  token: string;
  sessionId: string;
  localId: string;
  ctx: SessionEncryptionContext;
  afterSeq: number;
  admittedAtMs: number;
  text: string;
  deadlineMs: number;
  reportReadFailure: ReportWaitReadFailure;
}>): Promise<CurrentUserTurn | null> {
  let afterSeq = params.afterSeq;
  const limit = 100;
  // A row the runner attributed to a handoff binds by that identity alone: ours iff it names the sent
  // localId, whatever its text (templates may rewrite it); a null attribution never binds. The bridge
  // attributes only on unambiguous evidence, so rewritten prompts read as null and time out. Residual
  // risk: an identical terminal prompt that starts its run while ours is in Pi's preparation drops
  // ours (an upstream race) and can carry our attribution.
  // Rows without an attribution (older runners) bind by exact normalized text, so an identical prompt
  // that ran while this send sat in Pending can still be bound there; the idle and failure checks
  // after the bound row cover this send's own turn once it is published.
  // Rows must follow both the pre-admission seq and the admission time (both server clock).
  // The caller binds only when both are known; servers that support the handoff report the admission time.
  const expectedText = normalizePromptText(params.text);
  while (Date.now() < params.deadlineMs) {
    const rows = await fetchEncryptedTranscriptPageAfterSeq({
      token: params.token,
      sessionId: params.sessionId,
      afterSeq,
      limit,
      deadlineAtMs: params.deadlineMs,
    }).catch((error: unknown) => {
      if (readAuthenticationStatus(error) !== null) throw error;
      params.reportReadFailure('observed_prompt_scan', error);
      return [];
    });
    if (Date.now() >= params.deadlineMs) break;
    const previousAfterSeq = afterSeq;
    for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
      if (row.seq <= afterSeq) continue;
      afterSeq = row.seq;
      if (!row.localId) continue;
      if (row.createdAt <= params.admittedAtMs) continue;
      const value = asRecord(decryptTranscriptRowContent({ content: row.content, ctx: params.ctx }));
      if (value?.role !== 'user' || asRecord(value.meta)?.[PROVIDER_OBSERVED_USER_PROMPT_META_KEY] !== true) continue;
      const handoff = readProviderObservedUserPromptHandoff(value.meta);
      if (handoff) {
        if (handoff.localId === params.localId) return { localId: row.localId, seq: row.seq, createdAt: row.createdAt };
        continue;
      }
      const content = asRecord(value.content);
      if (content?.type === 'text' && typeof content.text === 'string' && normalizePromptText(content.text) === expectedText) {
        return { localId: row.localId, seq: row.seq, createdAt: row.createdAt };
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
  maxWaitMs: number;
  preAdmissionSeq: number | null;
  admittedAtMs: number | null;
  text: string;
  ctx: SessionEncryptionContext;
  reportReadFailure: ReportWaitReadFailure;
}>): Promise<CurrentPromptDeliveryOutcome> {
  const deadlineMs = Date.now() + Math.max(1, Math.trunc(params.maxWaitMs));

  while (Date.now() <= deadlineMs) {
    const remainingMs = deadlineMs - Date.now();
    const materialized = await waitForTranscriptEncryptedMessageByLocalId({
      token: params.token,
      sessionId: params.sessionId,
      localId: params.localId,
      maxWaitMs: Math.max(1, Math.min(CURRENT_PROMPT_DELIVERY_POLL_MS, remainingMs)),
      onError: (error) => params.reportReadFailure('exact_lookup', error),
    });
    if (materialized) {
      return { kind: 'delivered', message: { ...materialized, localId: params.localId } };
    }

    const pending = await readCurrentPromptPendingProjection(params);
    if (pending.kind === 'unavailable') continue;
    if (pending.status?.status === 'blocked') return { kind: 'blocked', reason: pending.status.reason };
    // Without both binding boundaries we never guess: the wait times out as it did before handoff support.
    const { preAdmissionSeq, admittedAtMs } = params;
    if (pending.status !== null || preAdmissionSeq === null || admittedAtMs === null || Date.now() >= deadlineMs) continue;

    // Ordinary settlement writes the transcript row atomically with retiring Pending.
    // An exact miss is proof of handoff only after the Pending projection reports absence.
    const exact = await findTranscriptEncryptedMessageByLocalIdV2({
      token: params.token,
      sessionId: params.sessionId,
      localId: params.localId,
      serverUrl: resolveServerHttpBaseUrl(),
      timeoutMs: Math.max(1, Math.min(CURRENT_PROMPT_DELIVERY_POLL_MS, deadlineMs - Date.now())),
    });
    if (exact.type === 'found') {
      return { kind: 'delivered', message: { ...exact.message, localId: params.localId } };
    }
    if (exact.type === 'auth_failed') throw exact.error;
    if (exact.type === 'unhealthy') params.reportReadFailure('exact_lookup', exact.error, `unhealthy:${exact.reason}`);
    if (exact.type === 'protocol_error') params.reportReadFailure('exact_lookup', exact.error, 'protocol_error');
    if (exact.type === 'not_found') {
      const observed = await waitForObservedUserTurn({ ...params, afterSeq: preAdmissionSeq, admittedAtMs, deadlineMs });
      return observed ? { kind: 'delivered', message: observed } : { kind: 'missing' };
    }
    // On older servers the lookup may return immediately because the route is unsupported.
    const retryMs = deadlineMs - Date.now();
    if (retryMs > 0) await sleep(Math.min(CURRENT_PROMPT_DELIVERY_POLL_MS, retryMs));
  }

  const pending = await readCurrentPromptPendingProjection(params);
  if (pending.kind === 'unavailable') {
    return { kind: 'unavailable' };
  }
  if (pending.status?.status === 'blocked') {
    return { kind: 'blocked', reason: pending.status.reason };
  }
  return { kind: 'missing' };
}

async function readAssistantTurnOutcomeAfterCurrentUserTurn(params: Readonly<{
  token: string;
  sessionId: string;
  localId: string;
  materializedSeq: number;
  ctx: SessionEncryptionContext;
  deadlineMs: number;
  readTurnsProjection: () => ReturnType<typeof fetchSessionTurnsProjection>;
}>): Promise<AssistantTurnOutcome> {
  const afterSeq = Math.max(0, Math.trunc(params.materializedSeq) - 1);
  const rows = await fetchEncryptedTranscriptPageAfterSeq({
    token: params.token,
    sessionId: params.sessionId,
    afterSeq,
    limit: 100,
    deadlineAtMs: params.deadlineMs,
  });
  const orderedRows = [...rows].sort((a, b) => a.seq - b.seq);
  const currentUserSeq = orderedRows.find((row) => row.localId === params.localId)?.seq ?? params.materializedSeq;
  let sawCompletion = false;

  for (const row of orderedRows) {
    if (row.seq <= currentUserSeq) {
      continue;
    }
    const decrypted = decryptTranscriptRowContent({
      content: row.content,
      ctx: params.ctx,
    });
    const failure = readAssistantTurnFailure(decrypted);
    if (failure) {
      return { kind: 'failed', message: failure };
    }
    if (isAssistantTurnCompletionProof(decrypted)) {
      sawCompletion = true;
    }
  }

  if (sawCompletion) return { kind: 'completed' };

  // Some providers publish only streamed text and a bare ready in the transcript.
  const projection = await params.readTurnsProjection();
  const turn = projection?.turns.find(({ transcriptAnchors }) =>
    transcriptAnchors?.startUserMessageSeq === currentUserSeq
    || transcriptAnchors?.userMessageSeqs?.includes(currentUserSeq),
  );
  if (turn?.status === 'completed' && typeof turn.transcriptAnchors?.endSeqInclusive === 'number') {
    return { kind: 'completed' };
  }
  if (turn?.status === 'failed' || turn?.status === 'cancelled') {
    return {
      kind: 'failed',
      message: formatStructuredTurnFailureMessage(turn.status, readStructuredIssuePreview(turn.lastRuntimeIssue)),
    };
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
      if (outcome.kind !== 'missing') {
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
    ...(params.pendingAdmissionMode ? { pendingAdmissionMode: params.pendingAdmissionMode } : {}),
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
  const reportReadFailure = createWaitReadFailureReporter(sessionId);
  let waitSessionSnapshot = sessionTarget.rawSession;
  let currentTurnAfterSeqExclusive: number | null = null;

  try {
    const promptDelivery = await waitForCurrentPromptDelivery({
      token: params.credentials.token,
      sessionId: sessionId,
      localId,
      maxWaitMs: Math.max(1, deadlineMs - Date.now()),
      preAdmissionSeq,
      admittedAtMs: admission.pendingCreatedAt,
      text: params.message,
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
    const materialized = promptDelivery.message;

    try {
      const refreshedSession = await fetchSessionById({
        token: params.credentials.token,
        sessionId: sessionId,
      });
      if (!refreshedSession) {
        throw new Error('Session not found after send');
      }
      waitSessionSnapshot = refreshedSession;
    } catch {
      waitSessionSnapshot = sessionTarget.rawSession;
    }
    currentTurnAfterSeqExclusive = await resolveCurrentTurnAfterSeqExclusive({
      token: params.credentials.token,
      sessionId: sessionId,
      localId: materialized.localId,
      materializedSeq: materialized.seq,
      ctx: sessionTarget.ctx,
    });

    let initialTurnActivityRequiresTranscriptIdleEvidence = false;
    let initialTurnActivity: SessionTurnActivity;
    try {
      initialTurnActivity = await detectSessionTurnActivity({
        token: params.credentials.token,
        sessionId: sessionId,
        encryptionMode: sessionTarget.mode,
        encryptionKey: sessionTarget.ctx.encryptionKey,
        encryptionVariant: sessionTarget.ctx.encryptionVariant,
        ...(typeof currentTurnAfterSeqExclusive === 'number' ? { afterSeqExclusive: currentTurnAfterSeqExclusive } : {}),
      });
    } catch {
      initialTurnActivity = unknownCurrentUserTurnActivity();
      initialTurnActivityRequiresTranscriptIdleEvidence = true;
    }

    const agentStateCiphertext =
      typeof waitSessionSnapshot.agentState === 'string' ? String(waitSessionSnapshot.agentState).trim() : null;

    await waitForIdleViaSocket({
      token: params.credentials.token,
      sessionId: sessionId,
      ctx: sessionTarget.ctx,
      sessionEncryptionMode: sessionTarget.mode,
      timeoutMs: Math.max(1, deadlineMs - Date.now()),
      initialTurnActivity,
      initialTurnActivityRequiresTranscriptIdleEvidence,
      recheckTurnActivity: async () =>
        detectSessionTurnActivity({
          token: params.credentials.token,
          sessionId: sessionId,
          encryptionMode: sessionTarget.mode,
          encryptionKey: sessionTarget.ctx.encryptionKey,
          encryptionVariant: sessionTarget.ctx.encryptionVariant,
          ...(typeof currentTurnAfterSeqExclusive === 'number' ? { afterSeqExclusive: currentTurnAfterSeqExclusive } : {}),
        }),
      initialAgentStateCiphertextBase64:
        agentStateCiphertext && agentStateCiphertext.length > 0 ? agentStateCiphertext : null,
    });
    let finalSessionSnapshot = waitSessionSnapshot;
    try {
      const refreshedSession = await fetchSessionById({
        token: params.credentials.token,
        sessionId: sessionId,
      });
      if (refreshedSession) {
        finalSessionSnapshot = refreshedSession;
      }
    } catch {
      finalSessionSnapshot = waitSessionSnapshot;
    }
    const projectedFailure = readProjectedCurrentTurnFailure({
      session: finalSessionSnapshot,
      currentUserCreatedAt: materialized.createdAt,
    });
    if (projectedFailure) {
      return {
        ok: false,
        code: 'wait_failed',
        message: projectedFailure,
      };
    }
    let nextTurnsProjectionReadAt = 0;
    const readOutcome = () => readAssistantTurnOutcomeAfterCurrentUserTurn({
      token: params.credentials.token,
      sessionId,
      localId: materialized.localId,
      materializedSeq: materialized.seq,
      ctx: sessionTarget.ctx,
      deadlineMs,
      readTurnsProjection: async () => {
        const now = Date.now();
        // At most one projection read per 500 ms. A completion recorded only in the last
        // interval before the deadline can be reported as a timeout: that is the caller's budget.
        if (now < nextTurnsProjectionReadAt || now >= deadlineMs) return null;
        nextTurnsProjectionReadAt = now + 500;
        return fetchSessionTurnsProjection({ token: params.credentials.token, sessionId, timeoutMs: deadlineMs - now })
          .catch((error: unknown) => {
            if (readAuthenticationStatus(error) !== null) throw error;
            reportReadFailure('turns_projection', error);
            return null;
          });
      },
    });
    const assistantTurnOutcome = await waitForAssistantOutcomeAfterCurrentUserTurn({ readOutcome, deadlineMs, reportReadFailure });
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
    if (errorMessage === 'timeout') {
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
