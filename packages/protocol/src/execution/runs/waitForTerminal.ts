import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { ExecutionRunStatusSchema } from './listRequest.js';
import { ExecutionRunAttentionKindSchema } from './runPrimitives.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';

/**
 * The statuses an execution run can END on, derived from the canonical enum in
 * `listRequest.ts` instead of restating the literals: the wait/start-and-wait
 * wire shapes and `isExecutionRunTerminalStatus` previously inlined this
 * vocabulary five times, and the presentation adapter is typed against the
 * canonical enum. Deriving keeps the wire members and their order byte-identical.
 */
export const ExecutionRunTerminalStatusSchema = lazyZodSchema(() => z.enum(ExecutionRunStatusSchema.options.filter((value): value is Exclude<(typeof ExecutionRunStatusSchema.options)[number], 'running'> => !(['running'] as readonly string[]).includes(value))));
export type ExecutionRunTerminalStatus = z.infer<typeof ExecutionRunTerminalStatusSchema>;

export type ExecutionRunWaitFailure = Readonly<{
  ok: false;
  code: string;
  message?: string;
  details?: unknown;
}>;

export type ExecutionRunWaitReadResult<TData, TFailure extends ExecutionRunWaitFailure = ExecutionRunWaitFailure> =
  | Readonly<{ ok: true; data: TData }>
  | TFailure;

export type ExecutionRunWaitLoopResult<TData, TFailure extends ExecutionRunWaitFailure = ExecutionRunWaitFailure> =
  | Readonly<{
      ok: true;
      status: ExecutionRunTerminalStatus;
      result: TData;
    }>
  | Readonly<{ ok: true; status: 'running'; disposition: 'needs_attention'; result: TData }>
  | Readonly<{ ok: true; status: z.infer<typeof ExecutionRunStatusSchema>; disposition: 'snapshot'; result: TData }>
  | Readonly<{
      ok: true;
      status: ExecutionRunTerminalStatus;
      disposition: 'observation_timeout';
      result: TData;
      runId: string;
      timeoutMs: number;
      observedAtMs: number;
      deadlineAtMs: number;
    }>
  | Readonly<{
      ok: true;
      status: 'running';
      disposition: 'observation_timeout';
      runId: string;
      timeoutMs: number;
      observedAtMs: number;
      deadlineAtMs: number;
    }>
  | TFailure;

export const ExecutionRunWaitConditionSchema = lazyZodSchema(() => z.enum(['terminal', 'needs_attention', 'terminal_or_needs_attention', 'change']));
export type ExecutionRunWaitCondition = z.infer<typeof ExecutionRunWaitConditionSchema>;

export function normalizeExecutionRunWaitTimeoutMs(timeoutSeconds: unknown): number | null {
  if (typeof timeoutSeconds !== 'number' || !Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    return null;
  }
  return Math.max(1, Math.floor(timeoutSeconds * 1_000));
}

export function isExecutionRunTerminalStatus(status: unknown): status is ExecutionRunTerminalStatus {
  return ExecutionRunTerminalStatusSchema.safeParse(status).success;
}

/**
 * A long-lived Run ends `succeeded` only because its host ended while it waited for the next message.
 * That message opens it again, where its lifecycle says it can be reopened.
 */
export function isExecutionRunWaitingForReopen(run: Readonly<{ status?: unknown; runClass?: unknown }>): boolean {
  return run.status === 'succeeded' && run.runClass === 'long_lived';
}

function readExecutionRunStatus(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const run = (value as Readonly<Record<string, unknown>>).run;
  if (!run || typeof run !== 'object' || Array.isArray(run)) return undefined;
  return (run as Readonly<Record<string, unknown>>).status;
}

/** An ended ephemeral Run cannot produce a later request for attention. */
export function executionRunAttentionWaitEndsAtTerminal(value: unknown, timeoutMs: number | null): boolean {
  if (timeoutMs !== null || !value || typeof value !== 'object' || !('run' in value)) return false;
  const run = value.run;
  return !!run && typeof run === 'object' && 'retentionPolicy' in run && run.retentionPolicy === 'ephemeral';
}

/** Attention facts are projected by the host from its current request store. */
export function executionRunNeedsAttention(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('run' in value)) return false;
  const run = value.run;
  if (!run || typeof run !== 'object' || !('attention' in run)) return false;
  const attention = run.attention;
  return readExecutionRunStatus(value) === 'running' && !!attention && typeof attention === 'object'
    && 'kind' in attention && ExecutionRunAttentionKindSchema.safeParse(attention.kind).success
    && 'requestIds' in attention && Array.isArray(attention.requestIds) && attention.requestIds.length > 0;
}

function createAbortError(): Error {
  const error = new Error('Execution-run wait was aborted');
  error.name = 'AbortError';
  return error;
}

function matchRunWaitSnapshot<TData>(data: TData, condition: ExecutionRunWaitCondition | undefined,
    normalizedAfter: unknown, timeoutMs: number | null): ExecutionRunWaitLoopResult<TData, never> | null {
  const status = readExecutionRunStatus(data);
  if (condition === 'change') {
    // Compare the transport shape, not property insertion order or optional
    // undefined values omitted by JSON delivery. Reuse the Protocol comparator.
    return normalizedAfter === undefined || !sameStrictJsonValue(
      JSON.parse(JSON.stringify(data)), normalizedAfter,
    )
      ? { ok: true, status: ExecutionRunStatusSchema.parse(status), disposition: 'snapshot', result: data } : null;
  }
  const run = readRecord(readRecord(data).run);
  const defaultTurnWait = condition === undefined && run.runClass === 'long_lived';
  if ((defaultTurnWait || condition === 'needs_attention' || condition === 'terminal_or_needs_attention')
    && executionRunNeedsAttention(data)) {
    return { ok: true, status: 'running', disposition: 'needs_attention', result: data };
  }
  if (defaultTurnWait && status === 'running') {
    const inputTurns = readRecord(run.inputTurns);
    const last = readRecord(inputTurns.last);
    const settled = last.state === 'completed' || last.state === 'failed' || last.state === 'cancelled';
    if (run.waitingFor === 'project_setup_answer' || (run.turnInFlight === false && !inputTurns.current && settled)) {
      return { ok: true, status, disposition: 'snapshot', result: data };
    }
  }
  return isExecutionRunTerminalStatus(status)
    && (condition !== 'needs_attention' || executionRunAttentionWaitEndsAtTerminal(data, timeoutMs))
    ? { ok: true, status, result: data } : null;
}

export function projectRetainedRunWaitSnapshot<TData>(data: TData, request: Readonly<{
    condition?: ExecutionRunWaitCondition; after?: unknown; timeoutSeconds?: number;
}>): ExecutionRunWaitLoopResult<TData, never> | null {
  // A retained projection alone cannot establish that the live input queue is empty.
  return matchRunWaitSnapshot(data, request.condition ?? 'terminal',
    request.after === undefined ? undefined : JSON.parse(JSON.stringify(request.after)),
    normalizeExecutionRunWaitTimeoutMs(request.timeoutSeconds));
}

/**
 * The shared event-driven observer for an already admitted execution run.
 * It never starts, stops, retries, or retargets a run; a timeout only ends this
 * caller's observation. The host supplies its canonical terminal promise and
 * exact snapshot read, so callers do not create polling sockets or duplicate
 * run-lifecycle state.
 */
export async function waitForExecutionRunTerminal<TData, TFailure extends ExecutionRunWaitFailure>(args: Readonly<{
  runId: string;
  timeoutMs: number | null;
  signal?: AbortSignal;
  condition?: ExecutionRunWaitCondition;
  /** The last owner snapshot for passive state observation, not an event-history cursor. */
  after?: unknown;
  readRun: (request: Readonly<{ runId: string }>, signal: AbortSignal) => Promise<ExecutionRunWaitReadResult<TData, TFailure>>;
  waitForTerminal: (runId: string, signal?: AbortSignal) => Promise<void>;
  /** Registration must happen before this function returns its promise. */
  waitForChange?: (runId: string, signal?: AbortSignal) => Promise<void>;
  /** Read waiting input at the owner before returning an idle turn. */
  hasWaitingInput?: (runId: string, signal: AbortSignal) => Promise<boolean>;
  now?: () => number;
}>): Promise<ExecutionRunWaitLoopResult<TData, TFailure>> {
  const timeoutMs =
    typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) && args.timeoutMs > 0
      ? args.timeoutMs
      : null;
  const now = args.now ?? Date.now;
  const deadlineMs = timeoutMs === null ? null : now() + timeoutMs;
  const condition = args.condition;
  const normalizedAfter = condition === 'change' && args.after !== undefined
    ? JSON.parse(JSON.stringify(args.after))
    : undefined;
  const match = (data: TData) => matchRunWaitSnapshot(data, condition, normalizedAfter, timeoutMs);

  args.signal?.throwIfAborted();
  const observer = new AbortController();
  const signal = observer.signal;
  let latest: TData | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const read = async () => {
    signal.throwIfAborted();
    const result = await args.readRun({ runId: args.runId }, signal);
    signal.throwIfAborted();
    if (result.ok) latest = result.data;
    return result;
  };
  const waitForChange = args.waitForChange;
  let changeObserved = false;
  const armChange = () => {
    signal.throwIfAborted();
    changeObserved = false;
    if (!waitForChange) throw new Error('Execution-run condition observation requires the owner change source');
    const changed = waitForChange(args.runId, signal).then(() => { changeObserved = true; });
    // A snapshot can match before its armed notification comes in.
    void changed.catch(() => {});
    return changed;
  };
  const readSettled = async () => {
    signal.throwIfAborted();
    await args.waitForTerminal(args.runId, signal);
    const settled = await read();
    if (!settled.ok) return settled;
    const matched = match(settled.data);
    if (!matched) throw new Error('Execution-run terminal signal resolved before its canonical state became terminal');
    return matched;
  };
  const observe = async (): Promise<ExecutionRunWaitLoopResult<TData, TFailure>> => {
    // Pre-arm before reading to cover writes between reading and subscribing.
    // A passive first snapshot does not need a change subscription.
    let changed = condition !== 'terminal' && !(condition === 'change' && args.after === undefined) && waitForChange
      ? armChange()
      : undefined;
    while (true) {
      const current = await read();
      if (!current.ok) return current;
      const matched = match(current.data);
      const run = readRecord(readRecord(current.data).run);
      if (matched && 'disposition' in matched) {
        const idleTurn = condition === undefined && matched.disposition === 'snapshot'
          && run.waitingFor !== 'project_setup_answer';
        if (!idleTurn || (!await args.hasWaitingInput?.(args.runId, signal) && !changeObserved)) return matched;
      }
      // The public terminal projection can precede retained completion custody.
      if (condition === 'terminal' || (condition === undefined && run.runClass !== 'long_lived')
        || (matched && !('disposition' in matched))) return readSettled();
      if (!changed) throw new Error('Execution-run condition observation requires the owner change source');
      await changed;
      changed = armChange();
    }
  };

  const observationEnd = deadlineMs !== null || args.signal
    ? new Promise<null>((resolve, reject) => {
        if (deadlineMs !== null) {
          const arm = () => {
            const remainingMs = deadlineMs - now();
            // The signed 32-bit timer delay bounds one chunk, not the wait.
            timer = setTimeout(() => {
              if (now() < deadlineMs) arm();
              else resolve(null);
            }, Math.min(2_147_483_647, Math.max(0, remainingMs)));
          };
          arm();
        }
        if (args.signal) {
          onAbort = () => {
            const error = createAbortError();
            reject(error);
            observer.abort(error);
          };
          args.signal.addEventListener('abort', onAbort, { once: true });
        }
      })
    : null;

  try {
    const result = await (observationEnd ? Promise.race([observe(), observationEnd]) : observe());
    args.signal?.throwIfAborted();
    if (result) return result;
  } finally {
    observer.abort(createAbortError());
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) args.signal?.removeEventListener('abort', onAbort);
  }

  if (deadlineMs === null || timeoutMs === null) {
    throw new Error('Execution-run wait timed out without an observation deadline');
  }
  // Report only a completed observation. A new read after expiration would
  // have no deadline left, and only the host barrier certifies completion.
  const observedAtMs = now();
  const finalStatus = readExecutionRunStatus(latest);
  if (latest !== undefined && isExecutionRunTerminalStatus(finalStatus)) {
    return { ok: true, status: finalStatus, disposition: 'observation_timeout', result: latest,
      runId: args.runId, timeoutMs, observedAtMs, deadlineAtMs: deadlineMs };
  }
  return {
    ok: true,
    status: 'running',
    disposition: 'observation_timeout',
    runId: args.runId,
    timeoutMs,
    observedAtMs,
    deadlineAtMs: deadlineMs,
  };
}
