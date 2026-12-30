import { setTimeout as delay } from 'node:timers/promises';

import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';

import { classifyServerEndpointError, type ServerEndpointErrorClassification } from '@/api/client/classifyServerEndpointError';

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
      try {
        await delay(remainingMs === undefined ? waitMs : Math.min(waitMs, remainingMs), undefined,
          { signal: lifetime.signal });
      } catch (waitError) {
        lifetime.signal?.throwIfAborted();
        throw waitError;
      }
      lifetime.signal?.throwIfAborted();
      // Preserve the last Home failure when its existing lifetime runs out.
      if (lifetime.deadlineMs !== undefined && Date.now() >= lifetime.deadlineMs) throw error;
    }
  }
}
