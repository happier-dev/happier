import { ExecutionRunInputTurnV1Schema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { AGENT_TURN_OUTPUT_LIMIT, SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { deriveWorkflowSessionInputLocalIdV2, readSessionInputAuthority,
    type SessionInputResultV1, type SessionInputUsageV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isTranscriptAssistantReply, projectTranscriptBodySemanticContent as decodeTranscriptBody } from '@happier-dev/protocol/sessions/messages/transcriptBodySemanticProjection';
import type { SessionStoredMessageContent } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SessionMessageRefV1Schema, type SessionMessageRefV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageRefV1';
import { extractUsageObservationFromTokenCountMessage } from '../usage/usageObservation.js';
import { createExactTurnUsageAccumulator } from '../usage/exactTurnUsage.js';
import {
    detectSessionTurnLifecycleEvent, isBareSessionReadyEvent, isSessionTurnCompletionProof, isSessionContextOnlyHostInput,
    isSessionAgentThreadTextUserMessage, isMemoryArtifactDecryptedRow, isSessionAgentMessage, isSessionSidechainTranscriptRow,
} from './sessionTurnLifecycle.js';

export type AssistantTurnTranscriptReader = Readonly<{
    openContent: (content: SessionStoredMessageContent) => unknown | Promise<unknown>;
    readPage: (input: { afterSeq: number; limit: number; sidechainId?: string }) => Promise<readonly Readonly<{
        seq: number; localId?: string | null | undefined; id?: string | undefined;
        sidechainId?: string | null | undefined; content: SessionStoredMessageContent;
    }>[]>;
}>;

export function isAssistantTurnCompletionProof(value: unknown): boolean {
  if (!value || isMemoryArtifactDecryptedRow(value) || isSessionAgentThreadTextUserMessage(value)) {
    return false;
  }
  return isSessionTurnCompletionProof(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasCommittedAssistantMessageMeta(meta: Record<string, unknown> | null): boolean {
  const segment = asRecord(meta?.happierStreamSegmentV1);
  return meta?.runtimeEventKind === 'transcript-message-committed'
    || (segment?.segmentKind === 'assistant' && segment.segmentState === 'complete');
}

export function isExecutionRunCommittedAssistantMessageMeta(meta: unknown): boolean {
  const record = asRecord(meta);
  return record?.phase !== 'commentary' && hasCommittedAssistantMessageMeta(record);
}

function awaitWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    signal.throwIfAborted();
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => undefined);
      try {
        signal.throwIfAborted();
      } catch (error) {
        reject(error);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export function readStructuredIssuePreview(value: unknown): string | null {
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

/** The host's failure writers attach the typed issue; only its schema fields leave the transcript. */
export function readRuntimeIssueV1(value: unknown): Readonly<{ runtimeIssueV1?: SessionRuntimeIssueV1 }> {
  const parsed = SessionRuntimeIssueV1Schema.safeParse(value);
  return parsed.success ? { runtimeIssueV1: parsed.data } : {};
}

function hasTranscriptRuntimeIssue(value: unknown): boolean {
  const record = asRecord(value);
  const meta = asRecord(record?.meta);
  const code = typeof meta?.runtimeIssueCode === 'string' ? meta.runtimeIssueCode.trim() : '';
  return code.length > 0;
}

export function formatStructuredTurnFailureMessage(
  kind: 'failed' | 'cancelled' | 'aborted',
  preview?: string | null,
): string {
  if (kind === 'cancelled') return 'Current turn cancelled';
  if (kind === 'aborted') return 'Current turn aborted';
  const suffix = preview && preview.trim().length > 0 ? `: ${preview.trim()}` : '';
  return `Current turn failed${suffix}`;
}

export function readAssistantTurnFailure(value: unknown): AssistantTurnFailure | null {
  if (!value || isMemoryArtifactDecryptedRow(value) || isSessionAgentThreadTextUserMessage(value)) {
    return null;
  }
  const lifecycleEvent = detectSessionTurnLifecycleEvent(value);
  if (lifecycleEvent === 'turn_failed') {
    return { kind: 'failed', message: formatStructuredTurnFailureMessage('failed'), ...readRuntimeIssueV1(asRecord(asRecord(value)?.meta)?.runtimeIssueV1) };
  }
  if (lifecycleEvent === 'turn_cancelled') {
    return { kind: 'cancelled', message: formatStructuredTurnFailureMessage('cancelled') };
  }
  if (lifecycleEvent === 'turn_aborted') {
    return { kind: 'failed', message: formatStructuredTurnFailureMessage('aborted') };
  }
  if (hasTranscriptRuntimeIssue(value)) {
    return {
      kind: 'failed',
      message: formatStructuredTurnFailureMessage('failed', readTranscriptRuntimeIssuePreview(value)),
      ...readRuntimeIssueV1(asRecord(asRecord(value)?.meta)?.runtimeIssueV1),
    };
  }
  return null;
}

export type AssistantTurnFailure =
  | Readonly<{ kind: 'failed'; message: string; partialText?: string; firstAssistantText?: string; runtimeIssueV1?: SessionRuntimeIssueV1; usage?: SessionInputUsageV1 }>
  | Readonly<{ kind: 'cancelled'; message: string; partialText?: string; finalAssistantMessageId?: string; usage?: SessionInputUsageV1 }>;

export type AssistantTurnOutcome =
  | Readonly<{ kind: 'missing'; exactTurnActive?: true }>
  | Readonly<{
      kind: 'completed';
      finalAssistantText: string | null;
      finalAssistantMessageId?: string;
      usage?: SessionInputUsageV1;
    }>
  | AssistantTurnFailure;

export const ASSISTANT_TURN_SCAN_PAGE_LIMIT = 100;

const storedExecutionRunInputTurnSchema = createStoredReadSchema(ExecutionRunInputTurnV1Schema);

/** Match the Run host's witness for this original within its retained sidechain. */
export async function readExecutionRunInputTranscriptOutcome(params: Readonly<{
  transcript: AssistantTurnTranscriptReader;
  sidechainId: string;
  localId: string;
  acceptedTurnId: string | null;
  materializedSeq: number;
  signal?: AbortSignal;
}>): Promise<AssistantTurnOutcome> {
  const { transcript, sidechainId, localId, acceptedTurnId, materializedSeq, signal } = params;
  let afterSeq = materializedSeq;
  let finalAssistantText: string | null = null;
  let finalAssistantMessageId: string | undefined;
  while (true) {
    signal?.throwIfAborted();
    const rows = await transcript.readPage({ afterSeq, limit: ASSISTANT_TURN_SCAN_PAGE_LIMIT, sidechainId });
    const orderedRows = [...rows].sort((left, right) => left.seq - right.seq);
    for (const row of orderedRows) {
      signal?.throwIfAborted();
      if (row.seq <= afterSeq) continue;
      const content = await transcript.openContent(row.content);
      const decoded = decodeTranscriptBody(content);
      if (decoded?.sidechainId !== sidechainId) continue;
      const meta = asRecord(asRecord(content)?.meta);
      const witness = storedExecutionRunInputTurnSchema.safeParse(meta?.happierExecutionRunInputTurnV1);
      if (!witness.success || !witness.data.inputIds.includes(localId)) continue;
      if (acceptedTurnId !== null && witness.data.turnId !== acceptedTurnId) continue;
      const failure = readAssistantTurnFailure(content);
      if (failure) return failure;
      if (decoded.kind === 'tool_call') {
        finalAssistantText = null;
        finalAssistantMessageId = undefined;
      }
      if (isTranscriptAssistantReply(decoded) && isExecutionRunCommittedAssistantMessageMeta(meta)) {
        finalAssistantText = decoded.text;
        finalAssistantMessageId = row.id;
      }
      if (isAssistantTurnCompletionProof(content)
        && (witness.data.state === 'completed' || detectSessionTurnLifecycleEvent(content) === 'task_complete')) {
        return { kind: 'completed', finalAssistantText, ...(finalAssistantMessageId ? { finalAssistantMessageId } : {}) };
      }
    }
    const lastSeq = orderedRows.at(-1)?.seq;
    if (orderedRows.length < ASSISTANT_TURN_SCAN_PAGE_LIMIT || lastSeq === undefined
      || !Number.isSafeInteger(lastSeq) || lastSeq <= afterSeq) return { kind: 'missing' };
    afterSeq = lastSeq;
  }
}

type TurnAnswerObserver = (seq: number, text: string, messageId?: string) => void;

export async function scanAssistantTurnAfterCurrentUserTurn(params: Readonly<{
  transcript: AssistantTurnTranscriptReader;
  localId: string;
  materializedSeq: number;
  signal?: AbortSignal;
  /** Host-owned correspondence takes precedence over transcript adjacency. */
  turn?: SessionTurnV1;
  precedingTurnEndSeq?: number;
  onTurnAnswer?: TurnAnswerObserver;
  sidechainId?: string;
}>): Promise<Readonly<{
  failure: AssistantTurnFailure | null;
  sawCompletion: boolean;
  finalAssistantText: string | null;
  finalAssistantMessageId?: string;
  firstAssistantText?: string;
  usage?: SessionInputUsageV1;
}>> {
  const finalAssistantSeq = params.turn?.transcriptAnchors?.finalAssistantMessageSeq;
  const readCommittedTurnText = params.turn?.status === 'completed' && typeof finalAssistantSeq !== 'number';
  const endSeq = readCommittedTurnText ? undefined : params.turn?.transcriptAnchors?.endSeqInclusive;
  // The host can materialize a steer receipt after its incumbent turn closes.
  const firstSeq = typeof finalAssistantSeq === 'number'
    ? Math.min(Math.trunc(params.materializedSeq), finalAssistantSeq)
    : Math.trunc(params.materializedSeq);
  let afterSeq = Math.max(0, firstSeq - 1,
    readCommittedTurnText ? 0 : params.precedingTurnEndSeq ?? 0);
  let currentUserSeq = Math.max(0, Math.trunc(params.materializedSeq));
  let observedAgentProgress = false;
  let sawCompletion = params.turn?.transcriptAnchors?.finalAssistantMessageSeq === null;
  let finalAssistantText: string | null = null;
  let finalAssistantMessageId: string | undefined;
  let firstAssistantText: string | undefined;
  const exactTurnUsage = createExactTurnUsageAccumulator();

  const addTurnUsage = (value: unknown, meta: Record<string, unknown> | null): void => {
    const row = asRecord(value);
    const content = asRecord(row?.content) ?? row;
    const data = asRecord(content?.data);
    if (!content || !data || (data.type !== 'token_count' && data.type !== 'token-count')) return;
    const provider = typeof content.agentId === 'string' && content.agentId.trim()
      ? content.agentId
      : typeof content.provider === 'string' && content.provider.trim()
        ? content.provider
        : content.type === 'codex'
          ? 'codex'
          : 'unknown';
    const nativeUsage = asRecord(meta?.nativeTurnUsageV1);
    if (nativeUsage && (!params.turn || meta?.runtimeTurnId !== params.turn.turnId)) return;
    const observation = extractUsageObservationFromTokenCountMessage({
      provider,
      body: nativeUsage ?? data,
      defaultScope: 'turn_delta',
      allowUnknownMeasurements: nativeUsage !== null,
    });
    // A stored context gauge names no scope and measures no usage, so it says nothing about this turn's sum.
    if (!nativeUsage && data.scope === undefined && observation && !observation.tokens && !observation.cost) return;
    if (observation) exactTurnUsage.observe(observation, nativeUsage ? observation.key ?? undefined : undefined);
  };

  const currentUsage = (): SessionInputUsageV1 | undefined => exactTurnUsage.current();

  while (true) {
    params.signal?.throwIfAborted();
    const rows = await awaitWithAbortSignal(
      params.transcript.readPage({ afterSeq, limit: ASSISTANT_TURN_SCAN_PAGE_LIMIT }),
      params.signal,
    );
    params.signal?.throwIfAborted();
    const orderedRows = [...rows].sort((a, b) => a.seq - b.seq);
    const matchedCurrentUserSeq = orderedRows.find((row) => row.localId === params.localId)?.seq;
    if (typeof matchedCurrentUserSeq === 'number' && matchedCurrentUserSeq >= 0) {
      currentUserSeq = matchedCurrentUserSeq;
    }

    const eligibleRows: typeof orderedRows = [];
    for (const row of orderedRows) {
      if (row.seq <= currentUserSeq && row.seq !== finalAssistantSeq) {
        continue;
      }
      if (typeof endSeq === 'number' && row.seq > endSeq) break;
      if (!params.sidechainId && isSessionSidechainTranscriptRow(null, row.sidechainId)) continue;
      eligibleRows.push(row);
    }
    // Host-anchored turns never return early mid-page; open all eligible rows concurrently
    // while preserving chronological reduction order and AbortSignal cancellation.
    const openedRows = params.turn
      ? await awaitWithAbortSignal(
          Promise.all(eligibleRows.map(async (row) => {
            params.signal?.throwIfAborted();
            return await params.transcript.openContent(row.content);
          })),
          params.signal,
        )
      : null;
    params.signal?.throwIfAborted();

    for (let index = 0; index < eligibleRows.length; index += 1) {
      params.signal?.throwIfAborted();
      const row = eligibleRows[index]!;
      const decrypted = openedRows
        ? openedRows[index]
        : params.signal
          ? await awaitWithAbortSignal(Promise.resolve().then(() => params.transcript.openContent(row.content)), params.signal)
          : await params.transcript.openContent(row.content);
      if (!params.sidechainId && isSessionSidechainTranscriptRow(decrypted, row.sidechainId)) continue;
      const meta = asRecord(asRecord(decrypted)?.meta);
      // Retained terminal projections can predate their complete anchors.
      // Only the host's exact native turn tag can fill that correspondence;
      // transcript adjacency and later turns cannot supply it.
      if (readCommittedTurnText && meta?.runtimeTurnId !== params.turn?.turnId) continue;
      // The exact input's terminal proof closes this scan. A later input
      // starts another turn and must not become a fallback result for this
      // input when a legacy transcript lacks an explicit turn anchor.
      if (!params.turn && (isSessionAgentThreadTextUserMessage(decrypted) || isSessionContextOnlyHostInput(decrypted))) {
        const usage = currentUsage();
        return { failure: null, sawCompletion, finalAssistantText,
          ...(finalAssistantMessageId ? { finalAssistantMessageId } : {}), ...(usage ? { usage } : {}) };
      }
      const failure = params.turn ? null : readAssistantTurnFailure(decrypted);
      if (failure) {
        const usage = currentUsage();
        return {
          failure: usage ? { ...failure, usage } : failure,
          sawCompletion,
          finalAssistantText,
          ...(finalAssistantMessageId ? { finalAssistantMessageId } : {}),
          ...(usage ? { usage } : {}),
        };
      }
      const decoded = decodeTranscriptBody(decrypted);
      addTurnUsage(decrypted, meta);
      const committedTurnText = readCommittedTurnText && hasCommittedAssistantMessageMeta(meta);
      if (isTranscriptAssistantReply(decoded) && decoded.sidechainId === undefined) {
        if (params.onTurnAnswer && params.turn?.status === 'completed' && row.seq > currentUserSeq
          && (!readCommittedTurnText || committedTurnText) && meta?.phase !== 'commentary'
          && asRecord(asRecord(asRecord(decrypted)?.content)?.data)?.phase !== 'commentary') {
          params.onTurnAnswer(row.seq, decoded.text, row.id);
        }
        // A failed Workflow tester may have written a selection before trying the app.
        // Only a reply explicitly tagged with its exact accepted turn can supply that text.
        if (params.turn?.status === 'failed' && params.turn.workflowInvocation
          && meta?.runtimeTurnId === params.turn.turnId) firstAssistantText ??= decoded.text;
        if (!params.turn || row.seq === finalAssistantSeq || committedTurnText) {
          finalAssistantText = decoded.text;
          finalAssistantMessageId = row.id || undefined;
          if (params.turn) sawCompletion = true;
        }
      }
      if (params.turn) continue;
      if (isAssistantTurnCompletionProof(decrypted)) {
        sawCompletion = true;
        // Completion can precede a terminal runtime issue in the same
        // transcript window. Keep scanning this exact turn so the later
        // authoritative failure wins without crossing the next user input.
        continue;
      }
      if (isBareSessionReadyEvent(decrypted)) {
        if (observedAgentProgress) {
          sawCompletion = true;
        }
        continue;
      }
      if (isSessionAgentMessage(decrypted)) {
        observedAgentProgress = true;
      }
    }

    if (orderedRows.length < ASSISTANT_TURN_SCAN_PAGE_LIMIT
      || (typeof endSeq === 'number' && (orderedRows.at(-1)?.seq ?? 0) >= endSeq)) {
      const usage = currentUsage();
      return { failure: null, sawCompletion, finalAssistantText,
        ...(firstAssistantText ? { firstAssistantText } : {}),
        ...(finalAssistantMessageId ? { finalAssistantMessageId } : {}), ...(usage ? { usage } : {}) };
    }
    const lastRowSeq = orderedRows[orderedRows.length - 1]?.seq ?? null;
    if (!Number.isSafeInteger(lastRowSeq) || lastRowSeq <= afterSeq) {
      const usage = currentUsage();
      return { failure: null, sawCompletion, finalAssistantText,
        ...(firstAssistantText ? { firstAssistantText } : {}),
        ...(finalAssistantMessageId ? { finalAssistantMessageId } : {}), ...(usage ? { usage } : {}) };
    }
    afterSeq = lastRowSeq;
  }
}

/** The Session host stamps the invocation that caused this native turn to start. */
export function isWorkflowSessionTurnForInput({ workflowInvocation }: Pick<SessionTurnV1, 'workflowInvocation'>, localId: string): boolean {
  if (!workflowInvocation) return false;
  const { runId, invocationRecordId } = workflowInvocation;
  return deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId }) === localId;
}

export async function readAssistantTurnOutcomeAfterCurrentUserTurn(params: Readonly<{
  transcript: AssistantTurnTranscriptReader;
  localId: string;
  materializedSeq: number;
  signal?: AbortSignal;
  materializedContent?: SessionStoredMessageContent;
  sidechainId?: string;
  onTurnAnswer?: TurnAnswerObserver;
  /** Original input custody, never supplied by transcript content. */
  acceptedTurnId?: string;
  /** Exact admitted server snapshot, never a message-authored turn claim. */
  hostTurn?: SessionTurnV1;
  readTurns?: () => Promise<Readonly<{ turns: readonly SessionTurnV1[] }> | null>;
}>): Promise<AssistantTurnOutcome> {
  params.signal?.throwIfAborted();
  const materializedContent = params.materializedContent;
  const [projection, input] = await awaitWithAbortSignal(
    Promise.all([
      params.hostTurn
        ? Promise.resolve<Readonly<{ turns: readonly SessionTurnV1[] }> | null>({ turns: [params.hostTurn] })
        : (async () => (await params.readTurns?.()) ?? null)(),
      materializedContent !== undefined
        ? (async () => asRecord(await params.transcript.openContent(materializedContent)))()
        : Promise.resolve<Record<string, unknown> | null>(null),
    ]),
    params.signal,
  );
  params.signal?.throwIfAborted();
  const inputAuthority = readSessionInputAuthority(input?.meta, 'stored');
  const workflowInput = inputAuthority?.producer === 'workflow';
  const matchesWorkflowInput = (candidate: SessionTurnV1) => isWorkflowSessionTurnForInput(candidate, params.localId);
  const turn = params.hostTurn ?? projection?.turns.find(candidate => params.acceptedTurnId
    ? candidate.turnId === params.acceptedTurnId && (workflowInput || isSessionContextOnlyHostInput(input)
      ? matchesWorkflowInput(candidate) && (inputAuthority?.producer === 'workflow'
        ? deriveWorkflowSessionInputLocalIdV2(inputAuthority.workflow) === params.localId
        : isSessionContextOnlyHostInput(input))
      // An ordinary input's accepted turn is named by its original custody alone.
      : true)
    : candidate.transcriptAnchors?.userMessageSeqs?.includes(params.materializedSeq)
      || candidate.transcriptAnchors?.startUserMessageSeq === params.materializedSeq || matchesWorkflowInput(candidate));
  // A queued input can be materialized before the current provider turn ends.
  // Neither that turn's text nor the next input's transcript position owns it.
  if (params.acceptedTurnId && turn && (turn.status === 'in_progress' || turn.status === 'waiting')) {
    return { kind: 'missing', exactTurnActive: true };
  }
  if (params.acceptedTurnId && !turn
    || !projection && (workflowInput || isSessionContextOnlyHostInput(input))
    || projection && (!turn || turn.status === 'in_progress' || turn.status === 'waiting')
  ) return { kind: 'missing' };
  const precedingTurnEndSeq = turn && projection ? projection.turns.reduce((latest, candidate) => {
    const end = candidate.transcriptAnchors?.endSeqInclusive;
    const currentEnd = turn.transcriptAnchors?.endSeqInclusive;
    return candidate.status !== 'in_progress' && typeof end === 'number' && typeof currentEnd === 'number' && end < currentEnd
      ? Math.max(latest, end) : latest;
  }, 0) : undefined;
  const scanTurn = () => scanAssistantTurnAfterCurrentUserTurn({ ...params, ...(turn ? { turn, precedingTurnEndSeq } : {}) });
  if (turn?.status === 'failed' || turn?.status === 'cancelled') {
    // The exact terminal Turn owns the result. A committed output at its anchor
    // can still contain useful work when the provider stops at its output limit.
    const scan = await scanTurn().catch(() => undefined);
    const partialText = turn.status === 'failed' && turn.lastRuntimeIssue?.code === AGENT_TURN_OUTPUT_LIMIT
      ? scan?.finalAssistantText : null;
    return { kind: turn.status, message: formatStructuredTurnFailureMessage(turn.status,
      readStructuredIssuePreview(turn.lastRuntimeIssue)),
      ...(turn.status === 'failed' && turn.lastRuntimeIssue ? { runtimeIssueV1: turn.lastRuntimeIssue } : {}),
      ...(partialText ? { partialText } : {}),
      ...(turn.status === 'failed' && scan?.firstAssistantText ? { firstAssistantText: scan.firstAssistantText } : {}),
      ...(scan?.usage ? { usage: scan.usage } : {}) };
  }
  const scan = await scanTurn();
  if (scan.failure) {
    return scan.failure;
  }
  return scan.sawCompletion
    ? {
        kind: 'completed',
        finalAssistantText: scan.finalAssistantText,
        ...(scan.finalAssistantMessageId ? { finalAssistantMessageId: scan.finalAssistantMessageId } : {}),
        ...(scan.usage ? { usage: scan.usage } : {}),
      }
    : { kind: 'missing' };
}

export function resultFromAssistantTurnOutcome(
  outcome: AssistantTurnOutcome,
  session: SessionMessageRefV1['session'],
): SessionInputResultV1 {
  if (outcome.kind === 'missing') {
    return { kind: 'pending' };
  }
  if (outcome.kind === 'cancelled') {
    const { finalAssistantMessageId, ...cancelled } = outcome;
    return { ...cancelled, ...(finalAssistantMessageId ? { messageRef: SessionMessageRefV1Schema.parse({
      kind: 'session', session, messageId: finalAssistantMessageId,
    }) } : {}) };
  }
  if (outcome.kind === 'failed') {
    const { partialText: _partialText, firstAssistantText: _firstAssistantText, ...failed } = outcome;
    return failed;
  }
  if (!outcome.finalAssistantText) {
    return {
      kind: 'terminal_no_result',
      reason: 'missing_final_assistant_text',
      ...(outcome.usage ? { usage: outcome.usage } : {}),
    };
  }
  return {
    kind: 'final_text',
    text: outcome.finalAssistantText,
    ...(outcome.finalAssistantMessageId ? { messageRef: SessionMessageRefV1Schema.parse({
      kind: 'session', session, messageId: outcome.finalAssistantMessageId,
    }) } : {}),
    ...(outcome.usage ? { usage: outcome.usage } : {}),
  };
}
