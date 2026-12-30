import { followTranscriptSourceWithFiniteActions } from '@happier-dev/agents/runtime/facets/transcriptSource';

import type { PublicActionResultById } from './actions/generated.js';
import { waitForClientCleanupGrace } from './cleanupGrace.js';
import type { ActionExecute, ActionExecutionOptions } from './types.js';

/** A raw row emitted by the canonical finite `transcript.follow` Action. */
export type HappierTranscriptItem = PublicActionResultById['transcript.follow']['items'][number];

export type FollowTranscriptOptions = Readonly<{
  cursor?: string;
  maxBytes?: number;
  maxItems?: number;
  idleTtlMs?: number;
  signal?: AbortSignal;
}>;

type Deferred<T> = Readonly<{
  resolve: (result: IteratorResult<T>) => void;
  reject: (error: unknown) => void;
}>;

function sessionIsActive(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const session = (value as { session?: unknown }).session;
  return session !== null
    && typeof session === 'object'
    && (session as { active?: unknown }).active === true;
}

export function createTranscriptIterable(params: Readonly<{
  execute: ActionExecute;
  release: (input: Readonly<{ sessionId: string; leaseId: string }>) => Promise<void>;
  sessionId: string;
  closeSignal: AbortSignal;
  registerCloseCleanup?: (cleanup: () => Promise<void>) => () => void;
  options?: FollowTranscriptOptions;
}>): AsyncIterable<HappierTranscriptItem> {
  const iteratorController = new AbortController();
  const signal = params.options?.signal === undefined
    ? AbortSignal.any([params.closeSignal, iteratorController.signal])
    : AbortSignal.any([params.closeSignal, iteratorController.signal, params.options.signal]);
  const values: HappierTranscriptItem[] = [];
  const waiters: Deferred<HappierTranscriptItem>[] = [];
  let complete = false;
  let failure: unknown;
  let runner: Promise<void> | undefined;
  let resolveConsumerDemand: (() => void) | undefined;

  const notifyConsumerDemand = () => {
    const resolve = resolveConsumerDemand;
    resolveConsumerDemand = undefined;
    resolve?.();
  };
  const waitForConsumerDemand = (): Promise<void> => {
    if (signal.aborted || (values.length === 0 && waiters.length > 0)) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        signal.removeEventListener('abort', finish);
        if (resolveConsumerDemand === finish) resolveConsumerDemand = undefined;
        resolve();
      };
      resolveConsumerDemand = finish;
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted || (values.length === 0 && waiters.length > 0)) finish();
    });
  };

  const emit = (value: HappierTranscriptItem) => {
    const waiter = waiters.shift();
    if (waiter) waiter.resolve({ done: false, value });
    else values.push(value);
  };
  const settle = () => {
    complete = true;
    for (const waiter of waiters.splice(0)) {
      if (failure === undefined) waiter.resolve({ done: true, value: undefined });
      else waiter.reject(failure);
    }
  };
  const start = () => {
    if (runner) return runner;
    if (signal.aborted) {
      runner = Promise.resolve();
      settle();
      return runner;
    }
    const leaseId = globalThis.crypto.randomUUID();
    const unregisterCloseCleanup = params.registerCloseCleanup?.(async () => {
      iteratorController.abort();
      await runner;
    });
    let knownActive: boolean | undefined;
    const readSessionActive = async () => {
      knownActive = sessionIsActive(await params.execute(
        'session.status.get', { sessionId: params.sessionId }, { signal },
      ));
      return knownActive;
    };
    runner = followTranscriptSourceWithFiniteActions<HappierTranscriptItem>({
      initialCursor: params.options?.cursor ?? 'tail',
      leaseId,
      follow: async ({ cursor, leaseId: activeLeaseId, finalDrain }) => {
        const page = await params.execute('transcript.follow', {
        sessionId: params.sessionId,
        cursor,
        leaseId: activeLeaseId,
        // An already-inactive Session need not emit another notification.
        // Keep terminal draining finite under the canonical lifecycle fact,
        // reusing the latest observed active state across active/drain pages
        // and immediately after an empty-poll status refresh.
        waitForChanges: !finalDrain && (knownActive ?? await readSessionActive()),
        ...(params.options?.maxBytes === undefined ? {} : { maxBytes: params.options.maxBytes }),
        ...(params.options?.maxItems === undefined ? {} : { maxItems: params.options.maxItems }),
        ...(params.options?.idleTtlMs === undefined ? {} : { idleTtlMs: params.options.idleTtlMs }),
        }, { signal });
        if (page.changes?.some((change) => change.kind === 'session' || change.kind === 'reset')) {
          knownActive = undefined;
        }
        return page;
      },
      release: async ({ leaseId: activeLeaseId }) => {
        await params.release({
          sessionId: params.sessionId,
          leaseId: activeLeaseId,
        });
      },
      isSessionActive: readSessionActive,
      waitForNextPoll: async () => {}, // The Action itself waits on its canonical producer.
      shouldContinue: () => !signal.aborted,
      onItems: async ({ items }) => {
        for (const item of items) emit(item);
        await waitForConsumerDemand();
      },
      }).then(
      () => settle(),
      (error) => {
        failure = signal.aborted ? undefined : error;
        settle();
      },
    ).finally(async () => {
      unregisterCloseCleanup?.();
    });
    return runner;
  };

  return {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<HappierTranscriptItem>> {
          start();
          const value = values.shift();
          if (value !== undefined) {
            return Promise.resolve({ done: false, value });
          }
          if (complete) {
            return failure === undefined
              ? Promise.resolve({ done: true, value: undefined })
              : Promise.reject(failure);
          }
          return new Promise((resolve, reject) => {
            waiters.push({ resolve, reject });
            notifyConsumerDemand();
          });
        },
        async return(): Promise<IteratorResult<HappierTranscriptItem>> {
          iteratorController.abort();
          await waitForClientCleanupGrace(start());
          return { done: true, value: undefined };
        },
      };
    },
  };
}
