import { readAgentSessionRuntimeRetryAttempt } from '@happier-dev/plugin-sdk/agents/runtime';

import { asRecord, normalizeNonNegativeInteger } from './openCodeParsing.js';
import { projectOpenCodeRuntimeScope } from './openCodeRuntimeEvents.js';
import type { OpenCodeRuntimeEvent, OpenCodeRuntimeScope } from './runtimeEvents.js';
import type { OpenCodeServerRuntimeState } from './state.js';

type Retry = Readonly<{ attempt: number; reason: 'unknown'; nextRetryAtMs?: number }>;

/** Projects native retry evidence without taking ownership of retry policy or turn settlement. */
export function createOpenCodeRetryProgress(params: Readonly<{
  state: OpenCodeServerRuntimeState;
  scope: OpenCodeRuntimeScope;
  publish(event: OpenCodeRuntimeEvent): void;
}>) {
  let observedRetryCount = 0;
  let currentRetry: Retry | null = null;

  const publishProgress = (retry?: Retry): void => {
    if (params.state.disposed || !params.state.turnInFlight || !params.state.activeTurnId || !params.state.providerSessionId) return;
    params.publish({ kind: 'turn-progress', ...projectOpenCodeRuntimeScope(params.scope),
      turnId: params.state.activeTurnId, emittedAtMs: Date.now(), ...(retry ? { retry } : {}) });
  };

  const observeProgress = (): void => {
    if (currentRetry === null) return;
    currentRetry = null;
    publishProgress();
  };

  return {
    reset(): void {
      observedRetryCount = 0;
      currentRetry = null;
    },
    observeRetry(status?: unknown, observation: 'event' | 'status-read' = 'event'): void {
      if (params.state.disposed || !params.state.turnInFlight || !params.state.activeTurnId || !params.state.providerSessionId) return;
      const record = asRecord(status);
      const nativeAttempt = readAgentSessionRuntimeRetryAttempt(record?.attempt);
      const next = normalizeNonNegativeInteger(record?.next);
      const nextRetryAtMs = next !== null && Number.isSafeInteger(next) ? next : undefined;
      // A repeated snapshot without a comparable attempt is evidence about the current retry.
      const previousRetry = currentRetry;
      const repeatedSnapshot = observation === 'status-read' && previousRetry !== null
        && (nativeAttempt === undefined || nativeAttempt === previousRetry.attempt);
      if (!repeatedSnapshot) observedRetryCount += 1;
      // V1 can report zero; V2 notifications can omit the attempt altogether.
      const attempt = repeatedSnapshot ? previousRetry.attempt : nativeAttempt ?? observedRetryCount;
      if (currentRetry?.attempt === attempt
        && (nextRetryAtMs === undefined || currentRetry.nextRetryAtMs === nextRetryAtMs)) return;
      currentRetry = { attempt, reason: 'unknown', ...(nextRetryAtMs === undefined ? {} : { nextRetryAtMs }) };
      publishProgress(currentRetry);
    },
    observeProgress,
    observePublishedEvent(event: OpenCodeRuntimeEvent): void {
      if ('turnId' in event && event.turnId === params.state.activeTurnId
        && (event.kind === 'message-delta' || event.kind === 'tool-call' || event.kind === 'tool-result')) observeProgress();
    },
  };
}
