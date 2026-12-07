import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 } from '@happier-dev/protocol/runtime/agentSessionLimitsV1';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';

import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { Disposable, PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { carryHolderReplayRange } from '@/subprocess/supervision/sessionHolderReplayPosition';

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
const DEFAULT_LISTENER_DISPOSAL_TIMEOUT_MS = 5_000;

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isExactHostId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > HOST_ID_MAX) return false;
  // Fast-path ASCII non-whitespace boundary check before calling trim().
  if (value.charCodeAt(0) <= 32 || value.charCodeAt(value.length - 1) <= 32) return false;
  return value.trim() === value;
}

function isOpaqueProviderId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > PROVIDER_ID_MAX) return false;
  if (value.charCodeAt(0) > 32) return true;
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
  'phase',
  'sidechainId',
]);

/**
 * Exact structural fast path for high-frequency `message-delta` tokens.
 * Any unrecognized key or non-matching shape falls back to the canonical Zod schema
 * so validation semantics remain 100% identical while skipping 28-arm union dispatch per token.
 */
export function parseAgentSessionRuntimeEventFast(
  event: unknown,
): Readonly<{ success: true; data: AgentSessionRuntimeEvent } | { success: false }> {
  if (event !== null && typeof event === 'object' && !Array.isArray(event)) {
    const record = event as Record<string, unknown>;
    if (record.kind === 'message-delta') {
      const keys = Object.keys(record);
      let exactShape = true;
      for (let i = 0; i < keys.length; i += 1) {
        if (!MESSAGE_DELTA_ALLOWED_KEYS.has(keys[i]!)) {
          exactShape = false;
          break;
        }
      }
      if (
        exactShape
        && isSafeNonNegativeInt(record.sequence)
        && isExactHostId(record.sessionId)
        && isSafeNonNegativeInt(record.emittedAtMs)
        && (record.channel === 'assistant' || record.channel === 'reasoning')
        && typeof record.text === 'string'
        && (record.turnId === undefined || isExactHostId(record.turnId))
        && (record.agentTurnId === undefined || isOpaqueProviderId(record.agentTurnId))
        && (record.messageId === undefined || isOpaqueProviderId(record.messageId))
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
        if (record.phase !== undefined) normalized.phase = record.phase;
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
