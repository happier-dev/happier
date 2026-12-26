import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 } from '@happier-dev/protocol/runtime/agentSessionLimitsV1';
import type { AgentSessionRuntimeEventV1 } from '@happier-dev/protocol/runtime/agentSessionV1';

type InputAccepted = Extract<AgentSessionRuntimeEventV1, { kind: 'input-accepted' }>;
type InputRejected = Extract<AgentSessionRuntimeEventV1, { kind: 'input-rejected' }>;
type InputCustodyUnknown = Extract<AgentSessionRuntimeEventV1, { kind: 'input-custody-unknown' }>;
type InputDeliveryFailed = Extract<AgentSessionRuntimeEventV1, { kind: 'input-delivery-failed' }>;
type InputCustodyEvent = {
  [Event in InputAccepted | InputRejected | InputCustodyUnknown | InputDeliveryFailed as Event['kind']]:
    Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>;
};
type RuntimeEventInput<Event = AgentSessionRuntimeEventV1> = Event extends AgentSessionRuntimeEventV1
  ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
  : never;

type InputCustody =
  | Readonly<{ kind: 'accepted' }>
  | Readonly<{ kind: 'rejected'; diagnostic: InputRejected['diagnostic']; retryable: boolean }>
  | Readonly<{ kind: 'unknown'; diagnostic: InputCustodyUnknown['issue'] }>
  | Readonly<{ kind: 'deliveryFailed'; diagnostic: InputDeliveryFailed['issue']; duplicateRisk: InputDeliveryFailed['duplicateRisk'] }>;

/** A missing initial receipt leaves the target of the next deliberate send unknown. */
export function describeCloudInputCustodyUnknown(
  diagnostic: InputCustodyUnknown['issue'],
  hasConversationIdentity: boolean,
  agentSite: string,
): InputCustodyUnknown['issue'] {
  if (hasConversationIdentity) return diagnostic;
  const { details } = diagnostic;
  return {
    ...diagnostic,
    message: `The first conversation may still be running. Check ${agentSite} before sending a new message, which could start a second conversation.`,
    details: {
      ...(details && typeof details === 'object' && !Array.isArray(details) ? details : {}),
      firstConversationMayStillBeRunning: true,
    },
  };
}

/** Deliver the receipt before the buffered events. A steer can never revoke the incumbent turn's events. */
export function publishAgentSessionInputCustody(
  request: Pick<InputAccepted, 'inputIds' | 'delivery'>,
  custody: InputCustody,
  emit: (event: InputCustodyEvent[keyof InputCustodyEvent]) => void,
  replay?: () => void,
): boolean {
  const { inputIds, delivery } = request;
  switch (custody.kind) {
    case 'accepted':
      emit({ kind: 'input-accepted', inputIds, delivery: { kind: delivery.kind, turnId: delivery.turnId } });
      break;
    case 'rejected':
      emit({ kind: 'input-rejected', inputIds, diagnostic: custody.diagnostic, retryable: custody.retryable });
      break;
    case 'deliveryFailed':
      if (delivery.kind === 'steer') {
        emit({ kind: 'input-custody-unknown', inputIds, issue: custody.diagnostic });
      } else {
        emit({
          kind: 'input-delivery-failed', inputIds, delivery: { kind: delivery.kind, turnId: delivery.turnId },
          issue: custody.diagnostic, duplicateRisk: custody.duplicateRisk,
        });
      }
      break;
    case 'unknown':
      emit({ kind: 'input-custody-unknown', inputIds, issue: custody.diagnostic });
      break;
  }
  const replayAllowed = custody.kind === 'accepted' || delivery.kind === 'steer';
  if (replayAllowed) replay?.();
  return replayAllowed;
}

export type AgentSessionPreAdmissionBufferResult =
  | Readonly<{ status: 'accepted' }>
  | Readonly<{ status: 'overflow'; reason: 'count' | 'bytes' }>
  | Readonly<{ status: 'invalid' }>
  | Readonly<{ status: 'disposed' }>;

export type AgentSessionPreAdmissionBuffer<T> = Readonly<{
  admit(value: T): AgentSessionPreAdmissionBufferResult;
  readFailure(): Exclude<AgentSessionPreAdmissionBufferResult, { status: 'accepted' }> | null;
  readIncompleteOutputTurnId(): string | null;
  readTurnFailure(): T | undefined;
  drain(): readonly T[];
  dispose(): Readonly<{ discardedItems: number; discardedJsonBytes: number }>;
}>;

const LIMITS = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.p0MeasuredCandidates;
const encoder = new TextEncoder();
type BufferedRuntimeEvent = Readonly<{ kind: string; turnId?: string }>;

function measureJsonBytes(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? null : encoder.encode(serialized).byteLength;
  } catch {
    return null;
  }
}

/**
 * Host-private RA21 candidate admission shared by native Agent pre-custody queues.
 * A full output queue still retains the exact terminal observation for its send.
 * The receipt decides whether buffered observations belong to the host turn.
 */
export function createAgentSessionPreAdmissionBuffer<T>(terminalFor?: Readonly<{
  turnId: string;
  readEvent(value: T): BufferedRuntimeEvent;
}>): AgentSessionPreAdmissionBuffer<T> {
  let entries: Array<Readonly<{ value: T; jsonBytes: number }>> = [];
  let retainedTerminal: Readonly<{ value: T; jsonBytes: number; index: number }> | null = null;
  let failure: ReturnType<AgentSessionPreAdmissionBuffer<T>['readFailure']> = null;
  let incompleteOutputTurnId: string | null = null;
  let totalJsonBytes = 0;
  let disposed = false;
  const recordDiscardedEvent = (event: BufferedRuntimeEvent | undefined): void => {
    if (terminalFor && event?.kind === 'transcript-message-committed'
      && (event.turnId === undefined || event.turnId === terminalFor.turnId)) {
      incompleteOutputTurnId = terminalFor.turnId;
    }
  };

  return Object.freeze({
    admit(value): AgentSessionPreAdmissionBufferResult {
      if (disposed) return { status: 'disposed' };
      const jsonBytes = measureJsonBytes(value);
      if (jsonBytes === null) {
        recordDiscardedEvent(terminalFor?.readEvent(value));
        failure ??= { status: 'invalid' };
        return { status: 'invalid' };
      }
      const countExceeded = entries.length + 1 > LIMITS.preWatchReplayBufferMaxEvents;
      if (countExceeded || totalJsonBytes + jsonBytes > LIMITS.preWatchReplayBufferMaxJsonBytes) {
        const event = terminalFor?.readEvent(value);
        if (!retainedTerminal && event && event.turnId === terminalFor?.turnId
          && (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')
          && jsonBytes <= LIMITS.preWatchReplayBufferMaxJsonBytes) {
          retainedTerminal = { value, jsonBytes, index: entries.length };
          return { status: 'accepted' };
        }
        recordDiscardedEvent(event);
        const overflow = { status: 'overflow', reason: countExceeded ? 'count' : 'bytes' } as const;
        failure ??= overflow;
        return overflow;
      }
      entries.push(Object.freeze({ value, jsonBytes }));
      totalJsonBytes += jsonBytes;
      return { status: 'accepted' };
    },
    readFailure: () => failure,
    readIncompleteOutputTurnId: () => incompleteOutputTurnId,
    readTurnFailure(): T | undefined {
      if (!terminalFor) return undefined;
      const matches = ({ value }: { value: T }): boolean => {
        const event = terminalFor.readEvent(value);
        return event.kind === 'turn-failed' && event.turnId === terminalFor.turnId;
      };
      return retainedTerminal && matches(retainedTerminal)
        ? retainedTerminal.value
        : entries.find(matches)?.value;
    },
    drain(): readonly T[] {
      if (disposed) return [];
      const values = entries.map((entry) => entry.value);
      if (retainedTerminal) values.splice(retainedTerminal.index, 0, retainedTerminal.value);
      entries = [];
      retainedTerminal = null;
      failure = null;
      incompleteOutputTurnId = null;
      totalJsonBytes = 0;
      return values;
    },
    dispose() {
      if (disposed) return { discardedItems: 0, discardedJsonBytes: 0 };
      disposed = true;
      const result = Object.freeze({
        discardedItems: entries.length + (retainedTerminal ? 1 : 0),
        discardedJsonBytes: totalJsonBytes + (retainedTerminal?.jsonBytes ?? 0),
      });
      entries = [];
      retainedTerminal = null;
      failure = null;
      incompleteOutputTurnId = null;
      totalJsonBytes = 0;
      return result;
    },
  });
}

/** Project admitted output loss at the exact turn's actual terminal, even when it arrives after replay. */
export function createAgentSessionPreAdmissionOutput(
  publish: (event: RuntimeEventInput, emittedAtMs?: number) => void,
): Readonly<{
  emit(event: RuntimeEventInput, emittedAtMs?: number): void;
  hasIncompleteOutput(turnId: string): boolean;
  prepareReplay<T>(buffer: AgentSessionPreAdmissionBuffer<T> | null, emit: (entry: T) => void): () => void;
}> {
  let incompleteTurnId: string | null = null;
  return {
    hasIncompleteOutput: turnId => incompleteTurnId === turnId,
    emit(event, emittedAtMs) {
      if (incompleteTurnId !== null
        && (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')
        && event.turnId === incompleteTurnId) {
        incompleteTurnId = null;
        if (event.kind === 'turn-complete') {
          publish({
            ...event,
            kind: 'turn-failed',
            diagnostic: {
              code: 'agent_session_pre_admission_output_incomplete',
              severity: 'error',
              message: 'The agent completed the turn, but Happier could not retain all committed messages.',
            },
          }, emittedAtMs);
          return;
        }
      }
      publish(event, emittedAtMs);
    },
    prepareReplay(buffer, emit) {
      const incomplete = buffer?.readIncompleteOutputTurnId();
      const queued = buffer?.drain() ?? [];
      buffer?.dispose();
      return () => {
        incompleteTurnId = incomplete ?? incompleteTurnId;
        for (const entry of queued) emit(entry);
      };
    },
  };
}
