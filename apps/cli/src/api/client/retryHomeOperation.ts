import { AxiosHeaders } from 'axios';
import { DEFAULT_MANAGED_CONNECTION_POLICY, readRetryLaterReason, type ManagedConnectionState } from '@happier-dev/connection-supervisor';

import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { projectActionFailureCauseV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol';

import { classifyServerEndpointError, type ServerEndpointErrorClassification } from '@/api/client/classifyServerEndpointError';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { HttpStatusError, isHomeGatewayPageStatus, readHomeRefusalCode } from '@/api/client/httpStatusError';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';

export type HomeOperationRetry = Readonly<{
  deadlineMs: number;
  pollIntervalMs: number;
  signal?: AbortSignal;
}>;

// Existing guest polling cadences, shared by controller enrollment observations.
export const REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS = 500;
export const TERMINAL_AUTH_POLL_INTERVAL_MS = 1000;

export function isRetryableHomeOperationError(error: unknown): boolean {
  const failure = classifyServerEndpointError(error);
  return failure.retryable && failure.kind !== 'generation_conflict';
}

type HomeReadConnectionState = Pick<ManagedConnectionState, 'phase' | 'failure'> & Readonly<{
  lastConnectedAt?: unknown;
}>;

export type HomeReadConnection = Readonly<{
  read(): HomeReadConnectionState;
  subscribe(listener: (state: HomeReadConnectionState) => void): () => void;
}>;

const STARTUP_HOME_READ_PHASE = 'session.home.read';

export class SessionStartupHomeReadInterruptedError extends Error {
  readonly failureCause: NonNullable<SessionRuntimeIssueV1['failureCause']>;

  constructor(cause: unknown) {
    super('Agent startup transport failed', { cause });
    const { errorClass, errorCode, httpStatus } = projectActionFailureCauseV1(cause, STARTUP_HOME_READ_PHASE);
    this.failureCause = {
      code: 'agent_startup_transport_failed',
      phase: 'client_start',
      failureReason: 'unknown',
      retryable: true,
      actionCause: { phase: STARTUP_HOME_READ_PHASE, errorClass, errorCode, httpStatus },
    };
  }
}

export function isInterruptedSessionStartupHomeRead(cause: SessionRuntimeIssueV1['failureCause']): boolean {
  return cause?.actionCause?.phase === STARTUP_HOME_READ_PHASE && cause.retryable === true;
}

export async function waitForHomeRetry(waitMs: number, signal?: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs); });
  try {
    await (signal ? waitForObservation(elapsed, signal) : elapsed);
  } finally {
    clearTimeout(timer);
  }
}

/** A repeatable startup read follows its Home connection, with backoff for HTTP-only interruptions. */
export function readAfterHomeReconnect<T>(home: HomeReadConnection | null | undefined, signal: AbortSignal | undefined,
  operation: () => Promise<T>): Promise<T> {
  return runAfterHomeReconnect(home, signal, operation, true);
}

/** Repeat an exact exchange after a reconnect or an HTTP-only interruption. */
export function exchangeAfterHomeReconnect<T>(home: HomeReadConnection | undefined, signal: AbortSignal | undefined,
  operation: () => Promise<T>): Promise<T> {
  return runAfterHomeReconnect(home, signal, operation, false);
}

/** Marks a typed failure whose exchange the lost Home cut off. */
export const HOME_INTERRUPTED_FAILURE_REASON = 'home_interrupted';

/** The only thing a typed failure keeps of a Home read that was cut off: that it was. */
export type HomeInterruption = Readonly<{ homeInterrupted?: true }>;

export function homeInterruption(failure: unknown): HomeInterruption {
  return isHomeReconnectInterruption(failure) ? { homeInterrupted: true } : {};
}

function keepsHomeInterruption(failure: unknown): boolean {
  return typeof failure === 'object' && failure !== null && 'homeInterrupted' in failure && failure.homeInterrupted === true;
}

export function isHomeReconnectInterruption(error: unknown): boolean {
  if (keepsHomeInterruption(error) || error instanceof Error && keepsHomeInterruption(error.cause)) return true;
  if (error instanceof Error && 'failureCause' in error) {
    const cause = readActionFailureCauseV1(error.failureCause);
    if (!('kind' in cause) && cause.phase === 'artifacts.update'
      && cause.nativeErrorReason === HOME_INTERRUPTED_FAILURE_REASON) return true;
  }
  if (error instanceof SavedHttpHomeUnavailableError) {
    const readiness = error.readiness;
    return readiness.status === 'retry_later'
      || (readiness.status === 'server_unreachable' && readiness.failure?.retryable !== false);
  }
  if (error instanceof Error && 'code' in error) {
    if (error.code === 'account_encryption_currentness_unavailable' || error.code === 'account_storage_currentness_unavailable' || error.code === 'server_unreachable'
      || error.code === 'project_trust_storage_unavailable' || error.code === 'profile_catalog_unavailable' || error.code === 'unreachable') {
      return error.cause !== undefined && error.cause !== error && isHomeReconnectInterruption(error.cause);
    }
    if (isPluginError(error) && error.code === 'project_requester_home_unavailable') {
      return error.retryable === true && (!('homeInterrupted' in error) || error.homeInterrupted === true);
    }
  }
  const { kind, statusCode } = classifyServerEndpointError(error, { allowMessageHeuristics: false, allowRetryableHint: false });
  if (kind === 'network' || kind === 'timeout') return true;
  if (statusCode === undefined || !isHomeGatewayPageStatus(statusCode)) return false;
  if (statusCode !== 503) return true;
  const refusal = readHomeRefusalCode(error) ?? readAxiosResponseErrorCode(error);
  if (refusal === null || refusal === 'server_restarting') return true;
  if (error instanceof HttpStatusError) return error.retryLaterReason === 'server_restarting';
  return !!error && typeof error === 'object' && 'response' in error
    && !!error.response && typeof error.response === 'object' && 'headers' in error.response
    && error.response.headers instanceof AxiosHeaders
    && readRetryLaterReason(error.response.headers) === 'server_restarting';
}

async function runAfterHomeReconnect<T>(home: HomeReadConnection | null | undefined, signal: AbortSignal | undefined,
  operation: () => Promise<T>, startupRead: boolean): Promise<T> {
  if (home === undefined || !signal) return await operation();
  while (true) {
    signal.throwIfAborted();
    const observed = home?.read();
    try {
      return await operation();
    } catch (error) {
      signal.throwIfAborted();
      if (!isHomeReconnectInterruption(error)) throw error;
      const interrupted = () => startupRead ? new SessionStartupHomeReadInterruptedError(error) : error;
      if (!home || !observed) throw interrupted();
      const reconnect = Promise.withResolvers<void>();
      const onlineBackoff = new AbortController();
      const onSameConnection = (state: HomeReadConnectionState) => state.phase === 'online'
        && observed.phase === 'online' && state.lastConnectedAt === observed.lastConnectedAt;
      const onState = (state: HomeReadConnectionState) => {
        if (!onSameConnection(state)) onlineBackoff.abort();
        if (state.phase === 'auth_failed' || state.phase === 'shutting_down' || state.phase === 'idle'
          || (state.phase === 'offline' && state.failure?.retryable === false)) {
          reconnect.reject(state.failure?.retryable === false || state.phase === 'auth_failed'
            ? (state.failure ? Object.assign(new Error(state.failure.code), state.failure) : error)
            : interrupted());
        } else if (state.phase === 'online' && onlineBackoff.signal.aborted) {
          reconnect.resolve();
        }
      };
      const unsubscribe = home.subscribe(onState);
      try {
        // The socket can reconnect before the interrupted HTTP operation reports its failure.
        const current = home.read();
        if (current.phase === 'online') onState(current);
        if (!onlineBackoff.signal.aborted && onSameConnection(current)) {
          void waitForHomeRetry(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs, onlineBackoff.signal).then(
            () => { if (!onlineBackoff.signal.aborted) reconnect.resolve(); },
            error => { if (!onlineBackoff.signal.aborted) reconnect.reject(error); },
          );
        }
        await waitForObservation(reconnect.promise, signal);
      } finally {
        onlineBackoff.abort();
        unsubscribe();
      }
    }
  }
}

/** Only repeatable Home work belongs here; never replay a one-shot claim or native effect. */
export async function retryHomeOperation<T>(
  lifetime: (HomeOperationRetry | Readonly<{ deadlineMs?: number; signal: AbortSignal; pollIntervalMs?: number }>) & Readonly<{
    shouldRetry?: (failure: ServerEndpointErrorClassification) => boolean;
  }>,
  operation: () => Promise<T>,
): Promise<T> {
  while (true) {
    lifetime.signal?.throwIfAborted();
    try {
      return await operation();
    } catch (error) {
      lifetime.signal?.throwIfAborted();
      const failure = classifyServerEndpointError(error);
      // Callers without a polling cadence only follow an explicit Home rate-limit delay.
      if (lifetime.pollIntervalMs === undefined && failure.kind !== 'rate_limited') throw error;
      if (!failure.retryable || failure.kind === 'generation_conflict' || lifetime.shouldRetry?.(failure) === false) throw error;
      const remainingMs = lifetime.deadlineMs === undefined ? undefined : lifetime.deadlineMs - Date.now();
      if (remainingMs !== undefined && remainingMs <= 0) throw error;
      const retryDelayMs = failure.retryAfterMs ?? lifetime.pollIntervalMs;
      if (retryDelayMs === undefined) throw error;
      const waitMs = failure.kind === 'rate_limited' && failure.retryAfterMs !== undefined
        ? retryDelayMs + Math.floor(retryDelayMs * DEFAULT_MANAGED_CONNECTION_POLICY.jitterRatio * Math.random())
        : retryDelayMs;
      await waitForHomeRetry(remainingMs === undefined ? waitMs : Math.min(waitMs, remainingMs), lifetime.signal);
      lifetime.signal?.throwIfAborted();
      // Preserve the last Home failure when its existing lifetime runs out.
      if (lifetime.deadlineMs !== undefined && Date.now() >= lifetime.deadlineMs) throw error;
    }
  }
}
