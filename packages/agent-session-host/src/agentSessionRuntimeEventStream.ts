import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 } from '@happier-dev/protocol/runtime/agentSessionLimitsV1';
import { AgentRuntimeDiagnosticDataV1Schema, AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { Disposable, PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { carryHolderReplayRange } from './sessionHolderReplayPosition.js';

export type AgentSessionRuntimeEventStreamFailure =
  | Readonly<{
      status: 'overflow';
      reason: 'count' | 'bytes';
      diagnostic: PluginDiagnosticData;
    }>
  | Readonly<{
      status: 'invalidEvent' | 'listenerFailed';
      diagnostic: PluginDiagnosticData;
    }>;

export type AgentSessionRuntimeEventPublishResult =
  | Readonly<{ status: 'accepted'; delivery: 'buffered' | 'delivered' }>
  | AgentSessionRuntimeEventStreamFailure
  | Readonly<{ status: 'disposed'; diagnostic: PluginDiagnosticData }>;

export type AgentSessionRuntimeEventStreamDisposeResult = Readonly<{
  status: 'disposed';
  undeliveredEvents: number;
  undeliveredJsonBytes: number;
  listenerDrainTimedOut: boolean;
}>;

export type AgentSessionRuntimeEventStreamDisposeOptions = Readonly<{
  timeoutMs?: number;
}>;

export type AgentSessionRuntimeEventListener = (
  event: AgentSessionRuntimeEvent,
) => void | Promise<void>;

export type AgentSessionRuntimeEventAdmissionOptions = Readonly<{
  useRecoveryReserve?: boolean;
}>;

export type AgentSessionRuntimeEventStream = Readonly<{
  publish(event: AgentSessionRuntimeEvent): Promise<AgentSessionRuntimeEventPublishResult>;
  admit(
    event: AgentSessionRuntimeEvent,
    options?: AgentSessionRuntimeEventAdmissionOptions,
  ): AgentSessionRuntimeEventPublishResult;
  watch(listener: AgentSessionRuntimeEventListener): Disposable;
  whenIdle(): Promise<void>;
  dispose(
    options?: AgentSessionRuntimeEventStreamDisposeOptions,
  ): Promise<AgentSessionRuntimeEventStreamDisposeResult>;
}>;

type PendingEvent = {
  readonly event: AgentSessionRuntimeEvent;
  readonly jsonBytes: number;
  readonly settle?: (result: AgentSessionRuntimeEventPublishResult) => void;
};

const BUFFER_LIMITS = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.p0MeasuredCandidates;
const HOST_ID_MAX = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.hostIndexedIdMaxCodeUnits;
const PROVIDER_ID_MAX = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.providerIdMaxCodeUnits;
const TOOL_NAME_MAX = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.toolNameMaxCodeUnits;
const FILE_PATH_MAX = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.filePathMaxCodeUnits;
const DESCRIPTION_MAX = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.descriptionMaxCodeUnits;
const SAFE_INTEGER_MAX = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.safeIntegerMax;
const DEFAULT_LISTENER_DISPOSAL_TIMEOUT_MS = 5_000;

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function hasOnlyAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key in record) {
    if (hasOwn(record, key) && !allowed.has(key)) return false;
  }
  return true;
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= SAFE_INTEGER_MAX;
}

function isExactStringBounded(value: unknown, maxCodeUnits: number): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxCodeUnits) return false;
  const first = value.charCodeAt(0);
  const last = value.charCodeAt(value.length - 1);
  if (first <= 32 || last <= 32) return false;
  // Pure ASCII non-whitespace boundaries cannot be trimmed; non-ASCII boundaries check trim() for Unicode whitespace.
  if (first < 128 && last < 128) return true;
  return value.trim() === value;
}

function isExactHostId(value: unknown): value is string {
  return isExactStringBounded(value, HOST_ID_MAX);
}

function isOpaqueProviderId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > PROVIDER_ID_MAX) return false;
  const first = value.charCodeAt(0);
  if (first > 32 && first < 128) return true;
  return value.trim().length > 0;
}

function isAssistantMessagePhase(value: unknown): value is 'commentary' | 'partial_answer' | 'final_answer' {
  return value === 'commentary' || value === 'partial_answer' || value === 'final_answer';
}

const MESSAGE_DELTA_ALLOWED_KEYS = new Set([
  'sequence',
  'sessionId',
  'emittedAtMs',
  'kind',
  'channel',
  'text',
  'turnId',
  'agentTurnId',
  'messageId',
  'streamMessageId',
  'phase',
  'sidechainId',
]);

const TOOL_CALL_ALLOWED_KEYS = new Set([
  'sequence',
  'sessionId',
  'emittedAtMs',
  'kind',
  'turnId',
  'agentTurnId',
  'toolCallId',
  'toolName',
  'input',
  'sidechainId',
]);

const TOOL_PROGRESS_ALLOWED_KEYS = new Set([
  'sequence',
  'sessionId',
  'emittedAtMs',
  'kind',
  'turnId',
  'agentTurnId',
  'toolCallId',
  'progress',
  'sidechainId',
]);

const TOOL_RESULT_ALLOWED_KEYS = new Set([
  'sequence',
  'sessionId',
  'emittedAtMs',
  'kind',
  'turnId',
  'agentTurnId',
  'toolCallId',
  'output',
  'isError',
  'sidechainId',
]);

const TURN_PROGRESS_ALLOWED_KEYS = new Set([
  'sequence',
  'sessionId',
  'emittedAtMs',
  'kind',
  'turnId',
  'agentTurnId',
  'retry',
]);

const FILE_EDIT_ALLOWED_KEYS = new Set([
  'sequence',
  'sessionId',
  'emittedAtMs',
  'kind',
  'turnId',
  'agentTurnId',
  'editId',
  'path',
  'description',
  'diff',
  'oldContent',
  'newContent',
  'sidechainId',
]);

/**
 * Fail-closed structural fast path for high-frequency turn streaming events
 * (`message-delta`, `tool-call`, `tool-progress`, `tool-result`, `turn-progress`, `file-edit`).
 * Any unrecognized key, non-canonical scalar, or invalid strict-JSON payload delegates
 * to the canonical Zod schema so validation semantics stay 100% identical while skipping
 * 28-arm union dispatch on every streamed token and tool update.
 */
export function parseAgentSessionRuntimeEventFast(
  event: unknown,
): Readonly<{ success: true; data: AgentSessionRuntimeEvent } | { success: false }> {
  if (event !== null && typeof event === 'object' && !Array.isArray(event)) {
    const record = event as Record<string, unknown>;
    const kind = record.kind;

    if (kind === 'turn-complete' && record.lengthStop !== undefined) {
      // The SDK accepts private terminal evidence. The public event keeps its existing wire shape.
      const { lengthStop, ...completion } = record;
      const parsed = AgentSessionRuntimeEventSchema.safeParse(completion);
      const evidence = AgentRuntimeDiagnosticDataV1Schema.safeParse(lengthStop);
      return parsed.success && parsed.data.kind === 'turn-complete' && evidence.success
        ? { success: true, data: { ...parsed.data, lengthStop: evidence.data } }
        : { success: false };
    }

    if (kind === 'message-delta') {
      if (
        hasOnlyAllowedKeys(record, MESSAGE_DELTA_ALLOWED_KEYS)
        && isSafeNonNegativeInt(record.sequence)
        && isExactHostId(record.sessionId)
        && isSafeNonNegativeInt(record.emittedAtMs)
        && (record.channel === 'assistant' || record.channel === 'reasoning')
        && typeof record.text === 'string'
        && (record.turnId === undefined || isExactHostId(record.turnId))
        && (record.agentTurnId === undefined || isOpaqueProviderId(record.agentTurnId))
        && (record.messageId === undefined || isOpaqueProviderId(record.messageId))
        && (record.streamMessageId === undefined || isOpaqueProviderId(record.streamMessageId))
        && (record.phase === undefined || isAssistantMessagePhase(record.phase))
        && (record.sidechainId === undefined || isExactHostId(record.sidechainId))
      ) {
        const normalized: Record<string, unknown> = {
          sequence: record.sequence,
          sessionId: record.sessionId,
          emittedAtMs: record.emittedAtMs,
          kind: 'message-delta',
          channel: record.channel,
          text: record.text,
        };
        if (record.turnId !== undefined) normalized.turnId = record.turnId;
        if (record.agentTurnId !== undefined) normalized.agentTurnId = record.agentTurnId;
        if (record.messageId !== undefined) normalized.messageId = record.messageId;
        if (record.streamMessageId !== undefined) normalized.streamMessageId = record.streamMessageId;
        if (record.phase !== undefined) normalized.phase = record.phase;
        if (record.sidechainId !== undefined) normalized.sidechainId = record.sidechainId;
        return { success: true, data: normalized as AgentSessionRuntimeEvent };
      }
    } else if (kind === 'tool-progress') {
      if (
        hasOnlyAllowedKeys(record, TOOL_PROGRESS_ALLOWED_KEYS)
        && isSafeNonNegativeInt(record.sequence)
        && isExactHostId(record.sessionId)
        && isSafeNonNegativeInt(record.emittedAtMs)
        && isOpaqueProviderId(record.toolCallId)
        && hasOwn(record, 'progress')
        && record.progress !== undefined
        && (record.turnId === undefined || isExactHostId(record.turnId))
        && (record.agentTurnId === undefined || isOpaqueProviderId(record.agentTurnId))
        && (record.sidechainId === undefined || isExactHostId(record.sidechainId))
      ) {
        try {
          const progress = normalizeStrictJsonValue(record.progress);
          const normalized: Record<string, unknown> = {
            sequence: record.sequence,
            sessionId: record.sessionId,
            emittedAtMs: record.emittedAtMs,
            kind: 'tool-progress',
            toolCallId: record.toolCallId,
            progress,
          };
          if (record.turnId !== undefined) normalized.turnId = record.turnId;
          if (record.agentTurnId !== undefined) normalized.agentTurnId = record.agentTurnId;
          if (record.sidechainId !== undefined) normalized.sidechainId = record.sidechainId;
          return { success: true, data: normalized as AgentSessionRuntimeEvent };
        } catch {
          // Delegate to canonical Zod schema below.
        }
      }
    } else if (kind === 'tool-call') {
      if (
        hasOnlyAllowedKeys(record, TOOL_CALL_ALLOWED_KEYS)
        && isSafeNonNegativeInt(record.sequence)
        && isExactHostId(record.sessionId)
        && isSafeNonNegativeInt(record.emittedAtMs)
        && isOpaqueProviderId(record.toolCallId)
        && isExactStringBounded(record.toolName, TOOL_NAME_MAX)
        && hasOwn(record, 'input')
        && record.input !== undefined
        && (record.turnId === undefined || isExactHostId(record.turnId))
        && (record.agentTurnId === undefined || isOpaqueProviderId(record.agentTurnId))
        && (record.sidechainId === undefined || isExactHostId(record.sidechainId))
      ) {
        try {
          const input = normalizeStrictJsonValue(record.input);
          const normalized: Record<string, unknown> = {
            sequence: record.sequence,
            sessionId: record.sessionId,
            emittedAtMs: record.emittedAtMs,
            kind: 'tool-call',
            toolCallId: record.toolCallId,
            toolName: record.toolName,
            input,
          };
          if (record.turnId !== undefined) normalized.turnId = record.turnId;
          if (record.agentTurnId !== undefined) normalized.agentTurnId = record.agentTurnId;
          if (record.sidechainId !== undefined) normalized.sidechainId = record.sidechainId;
          return { success: true, data: normalized as AgentSessionRuntimeEvent };
        } catch {
          // Delegate to canonical Zod schema below.
        }
      }
    } else if (kind === 'tool-result') {
      if (
        hasOnlyAllowedKeys(record, TOOL_RESULT_ALLOWED_KEYS)
        && isSafeNonNegativeInt(record.sequence)
        && isExactHostId(record.sessionId)
        && isSafeNonNegativeInt(record.emittedAtMs)
        && isOpaqueProviderId(record.toolCallId)
        && hasOwn(record, 'output')
        && record.output !== undefined
        && (record.isError === undefined || typeof record.isError === 'boolean')
        && (record.turnId === undefined || isExactHostId(record.turnId))
        && (record.agentTurnId === undefined || isOpaqueProviderId(record.agentTurnId))
        && (record.sidechainId === undefined || isExactHostId(record.sidechainId))
      ) {
        try {
          const output = normalizeStrictJsonValue(record.output);
          const normalized: Record<string, unknown> = {
            sequence: record.sequence,
            sessionId: record.sessionId,
            emittedAtMs: record.emittedAtMs,
            kind: 'tool-result',
            toolCallId: record.toolCallId,
            output,
          };
          if (record.turnId !== undefined) normalized.turnId = record.turnId;
          if (record.agentTurnId !== undefined) normalized.agentTurnId = record.agentTurnId;
          if (record.isError !== undefined) normalized.isError = record.isError;
          if (record.sidechainId !== undefined) normalized.sidechainId = record.sidechainId;
          return { success: true, data: normalized as AgentSessionRuntimeEvent };
        } catch {
          // Delegate to canonical Zod schema below.
        }
      }
    } else if (kind === 'turn-progress') {
      if (
        record.retry === undefined
        && hasOnlyAllowedKeys(record, TURN_PROGRESS_ALLOWED_KEYS)
        && isSafeNonNegativeInt(record.sequence)
        && isExactHostId(record.sessionId)
        && isSafeNonNegativeInt(record.emittedAtMs)
        && isExactHostId(record.turnId)
        && (record.agentTurnId === undefined || isOpaqueProviderId(record.agentTurnId))
      ) {
        const normalized: Record<string, unknown> = {
          sequence: record.sequence,
          sessionId: record.sessionId,
          emittedAtMs: record.emittedAtMs,
          turnId: record.turnId,
          kind: 'turn-progress',
        };
        if (record.agentTurnId !== undefined) normalized.agentTurnId = record.agentTurnId;
        return { success: true, data: normalized as AgentSessionRuntimeEvent };
      }
    } else if (kind === 'file-edit') {
      if (
        hasOnlyAllowedKeys(record, FILE_EDIT_ALLOWED_KEYS)
        && isSafeNonNegativeInt(record.sequence)
        && isExactHostId(record.sessionId)
        && isSafeNonNegativeInt(record.emittedAtMs)
        && isOpaqueProviderId(record.editId)
        && typeof record.path === 'string'
        && record.path.length <= FILE_PATH_MAX
        && (record.turnId === undefined || isExactHostId(record.turnId))
        && (record.agentTurnId === undefined || isOpaqueProviderId(record.agentTurnId))
        && (record.description === undefined || (typeof record.description === 'string' && record.description.length <= DESCRIPTION_MAX))
        && (record.diff === undefined || typeof record.diff === 'string')
        && (record.oldContent === undefined || typeof record.oldContent === 'string')
        && (record.newContent === undefined || typeof record.newContent === 'string')
        && (record.sidechainId === undefined || isExactHostId(record.sidechainId))
      ) {
        const normalized: Record<string, unknown> = {
          sequence: record.sequence,
          sessionId: record.sessionId,
          emittedAtMs: record.emittedAtMs,
          kind: 'file-edit',
          editId: record.editId,
          path: record.path,
        };
        if (record.turnId !== undefined) normalized.turnId = record.turnId;
        if (record.agentTurnId !== undefined) normalized.agentTurnId = record.agentTurnId;
        if (record.description !== undefined) normalized.description = record.description;
        if (record.diff !== undefined) normalized.diff = record.diff;
        if (record.oldContent !== undefined) normalized.oldContent = record.oldContent;
        if (record.newContent !== undefined) normalized.newContent = record.newContent;
        if (record.sidechainId !== undefined) normalized.sidechainId = record.sidechainId;
        return { success: true, data: normalized as AgentSessionRuntimeEvent };
      }
    }
  }
  const parsed = AgentSessionRuntimeEventSchema.safeParse(event);
  return parsed.success ? { success: true, data: parsed.data as AgentSessionRuntimeEvent } : { success: false };
}

const DISPOSED_DIAGNOSTIC: PluginDiagnosticData = Object.freeze({
  code: 'agent_runtime_event_stream_disposed',
  severity: 'warning',
});

function overflowFailure(reason: 'count' | 'bytes'): AgentSessionRuntimeEventStreamFailure {
  return Object.freeze({
    status: 'overflow',
    reason,
    diagnostic: Object.freeze({
      code: 'agent_runtime_event_buffer_overflow',
      severity: 'error',
      details: Object.freeze({ reason }),
    }),
  });
}

function invalidEventFailure(): AgentSessionRuntimeEventStreamFailure {
  return Object.freeze({
    status: 'invalidEvent',
    diagnostic: Object.freeze({
      code: 'agent_runtime_event_invalid',
      severity: 'error',
    }),
  });
}

function listenerFailure(
  undeliveredEvents: number,
  undeliveredJsonBytes: number,
): AgentSessionRuntimeEventStreamFailure {
  return Object.freeze({
    status: 'listenerFailed',
    diagnostic: Object.freeze({
      code: 'agent_runtime_event_listener_failed',
      severity: 'error',
      details: Object.freeze({ undeliveredEvents, undeliveredJsonBytes }),
    }),
  });
}

export function measureAgentSessionRuntimeEventJsonBytes(
  event: AgentSessionRuntimeEvent,
): number {
  return Buffer.byteLength(JSON.stringify(event), 'utf8');
}

export function createAgentSessionRuntimeEventStream(
  options: Readonly<{
    onFailure?: (
      failure: AgentSessionRuntimeEventStreamFailure,
    ) => void | Promise<void>;
    recoveryReserve?: Readonly<{ maxEvents: number; maxJsonBytes: number }>;
  }> = {},
): AgentSessionRuntimeEventStream {
  const pending: PendingEvent[] = [];
  let pendingHead = 0;
  let pendingJsonBytes = 0;
  let listener: AgentSessionRuntimeEventListener | undefined;
  let terminalFailure: AgentSessionRuntimeEventStreamFailure | undefined;
  let disposed = false;
  let drainPromise: Promise<void> | undefined;
  let disposePromise: Promise<AgentSessionRuntimeEventStreamDisposeResult> | undefined;
  let listenerInvocationActive = false;
  let lastAcceptedSequence: number | undefined;
  let acceptedSessionId: string | undefined;
  const recoveryReserveMaxEvents = Math.min(
    BUFFER_LIMITS.preWatchReplayBufferMaxEvents,
    Math.max(0, Math.trunc(options.recoveryReserve?.maxEvents ?? 0)),
  );
  const recoveryReserveMaxJsonBytes = Math.min(
    BUFFER_LIMITS.preWatchReplayBufferMaxJsonBytes,
    Math.max(0, Math.trunc(options.recoveryReserve?.maxJsonBytes ?? 0)),
  );

  const pendingCount = (): number => pending.length - pendingHead;

  const notifyFailure = (failure: AgentSessionRuntimeEventStreamFailure): void => {
    if (terminalFailure !== undefined) return;
    terminalFailure = failure;
    try {
      const observation = options.onFailure?.(failure);
      if (observation !== undefined) {
        void Promise.resolve(observation).catch(() => {
          // Failure observation must never replace or hide the owning stream failure.
        });
      }
    } catch {
      // Failure observation must never replace or hide the owning stream failure.
    }
  };

  const settleAndRemoveHead = (result: AgentSessionRuntimeEventPublishResult): void => {
    if (pendingHead >= pending.length) return;
    const entry = pending[pendingHead]!;
    pending[pendingHead] = undefined as unknown as PendingEvent;
    pendingHead += 1;
    if (pendingHead === pending.length) {
      pending.length = 0;
      pendingHead = 0;
    } else if (pendingHead >= 64 && pendingHead * 2 >= pending.length) {
      pending.splice(0, pendingHead);
      pendingHead = 0;
    }
    pendingJsonBytes -= entry.jsonBytes;
    entry.settle?.(result);
  };

  const failPendingDeliveries = (result: AgentSessionRuntimeEventPublishResult): void => {
    while (pendingHead < pending.length) settleAndRemoveHead(result);
  };

  const ensureDrain = (): void => {
    if (listener === undefined || drainPromise !== undefined || pendingHead >= pending.length) return;
    drainPromise = Promise.resolve().then(async () => {
      while (listener !== undefined && pendingHead < pending.length && !disposed) {
        const currentListener = listener;
        const current = pending[pendingHead]!;
        try {
          listenerInvocationActive = true;
          await currentListener(current.event);
          settleAndRemoveHead({ status: 'accepted', delivery: 'delivered' });
        } catch {
          const failure = listenerFailure(pendingCount(), pendingJsonBytes);
          notifyFailure(failure);
          failPendingDeliveries(failure);
          listener = undefined;
          break;
        } finally {
          listenerInvocationActive = false;
        }
      }
    }).finally(() => {
      drainPromise = undefined;
      if (listener !== undefined && pendingHead < pending.length && !disposed) ensureDrain();
    });
  };

  const enqueue = (
    event: AgentSessionRuntimeEvent,
    admissionOptions: AgentSessionRuntimeEventAdmissionOptions,
    waitForDelivery: boolean,
  ): AgentSessionRuntimeEventPublishResult | Promise<AgentSessionRuntimeEventPublishResult> => {
    if (disposed) return { status: 'disposed', diagnostic: DISPOSED_DIAGNOSTIC };
    const useRecoveryReserve = admissionOptions.useRecoveryReserve === true;
    if (
      terminalFailure !== undefined
      && !(useRecoveryReserve && (terminalFailure.status === 'overflow' || terminalFailure.status === 'invalidEvent'))
    ) return terminalFailure;

    const parsed = parseAgentSessionRuntimeEventFast(event);
    if (!parsed.success) {
      const failure = invalidEventFailure();
      notifyFailure(failure);
      return failure;
    }
    const normalized: AgentSessionRuntimeEvent = carryHolderReplayRange(event, parsed.data);
    if (acceptedSessionId !== undefined && normalized.sessionId !== acceptedSessionId) {
      const failure = invalidEventFailure();
      notifyFailure(failure);
      return failure;
    }
    if (lastAcceptedSequence !== undefined && normalized.sequence <= lastAcceptedSequence) {
      const failure = invalidEventFailure();
      notifyFailure(failure);
      return failure;
    }
    const jsonBytes = measureAgentSessionRuntimeEventJsonBytes(normalized);
    const nextCount = pendingCount() + 1;
    const nextJsonBytes = pendingJsonBytes + jsonBytes;
    const countLimit = BUFFER_LIMITS.preWatchReplayBufferMaxEvents
      - (useRecoveryReserve ? 0 : recoveryReserveMaxEvents);
    const jsonByteLimit = BUFFER_LIMITS.preWatchReplayBufferMaxJsonBytes
      - (useRecoveryReserve ? 0 : recoveryReserveMaxJsonBytes);
    if (nextCount > countLimit) {
      const failure = overflowFailure('count');
      notifyFailure(failure);
      return failure;
    }
    if (nextJsonBytes > jsonByteLimit) {
      const failure = overflowFailure('bytes');
      notifyFailure(failure);
      return failure;
    }

    acceptedSessionId = normalized.sessionId;
    if (listener === undefined || listenerInvocationActive || !waitForDelivery) {
      pending.push({ event: normalized, jsonBytes });
      pendingJsonBytes = nextJsonBytes;
      lastAcceptedSequence = normalized.sequence;
      ensureDrain();
      return { status: 'accepted', delivery: 'buffered' };
    }

    const delivered = new Promise<AgentSessionRuntimeEventPublishResult>((settle) => {
      pending.push({ event: normalized, jsonBytes, settle });
      pendingJsonBytes = nextJsonBytes;
      lastAcceptedSequence = normalized.sequence;
    });
    ensureDrain();
    return delivered;
  };

  const publish = (
    event: AgentSessionRuntimeEvent,
  ): Promise<AgentSessionRuntimeEventPublishResult> => Promise.resolve(enqueue(event, {}, true));

  const admit = (
    event: AgentSessionRuntimeEvent,
    admissionOptions: AgentSessionRuntimeEventAdmissionOptions = {},
  ): AgentSessionRuntimeEventPublishResult => enqueue(
    event,
    admissionOptions,
    false,
  ) as AgentSessionRuntimeEventPublishResult;

  const watch = (nextListener: AgentSessionRuntimeEventListener): Disposable => {
    if (disposed) throw new Error('Agent session runtime event stream is disposed');
    if (listener !== undefined) {
      throw new Error('Agent session runtime event stream already has an active watcher');
    }
    if (terminalFailure?.status === 'listenerFailed') {
      throw new Error('Agent session runtime event stream has terminally failed');
    }
    listener = nextListener;
    ensureDrain();

    return {
      dispose(): void {
        if (listener !== nextListener) return;
        listener = undefined;
      },
    };
  };

  const whenIdle = async (): Promise<void> => {
    while (drainPromise !== undefined) await drainPromise;
  };

  const dispose = (
    disposeOptions: AgentSessionRuntimeEventStreamDisposeOptions = {},
  ): Promise<AgentSessionRuntimeEventStreamDisposeResult> => {
    if (disposePromise !== undefined) return disposePromise;
    disposed = true;
    listener = undefined;
    disposePromise = (async () => {
      let listenerDrainTimedOut = false;
      if (drainPromise !== undefined) {
        const requestedTimeoutMs = disposeOptions.timeoutMs;
        const timeoutMs = requestedTimeoutMs !== undefined
          && Number.isFinite(requestedTimeoutMs)
          && requestedTimeoutMs > 0
          ? requestedTimeoutMs
          : DEFAULT_LISTENER_DISPOSAL_TIMEOUT_MS;
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        const outcome = await Promise.race([
          drainPromise.then(() => 'drained' as const),
          new Promise<'timeout'>((resolve) => {
            timeoutHandle = setTimeout(() => resolve('timeout'), timeoutMs);
          }),
        ]);
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
        listenerDrainTimedOut = outcome === 'timeout';
      }
      const result = {
        status: 'disposed' as const,
        undeliveredEvents: pendingCount(),
        undeliveredJsonBytes: pendingJsonBytes,
        listenerDrainTimedOut,
      };
      failPendingDeliveries({ status: 'disposed', diagnostic: DISPOSED_DIAGNOSTIC });
      return result;
    })();
    return disposePromise;
  };

  return Object.freeze({ publish, admit, watch, whenIdle, dispose });
}
