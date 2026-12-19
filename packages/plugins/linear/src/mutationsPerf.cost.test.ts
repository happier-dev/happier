import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';
import { activate as activateAccount } from './accountRuntime.js';
import { LINEAR_ACTIONS } from './contracts.js';
import { instance, issue, localRef, page } from './fixtures.test-support.js';
import { LINEAR_PLUGIN } from './manifest.js';
import { commentLinearIssue, createLinearIssue, editLinearIssue, transitionLinearIssue } from './mutations.js';

type GraphqlPayload = Readonly<{
  operationName: string;
  query: string;
  variables: Record<string, unknown>;
}>;

type GraphqlReply = Readonly<{
  status?: number;
  data?: unknown;
  headers?: Record<string, string>;
}>;

function createConcurrencyBarrier(expectedCount: number, fallbackMs = 25) {
  let inFlight = 0;
  let peakInFlight = 0;
  const waiters: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    for (const release of waiters.splice(0)) release();
  };

  return {
    get peakInFlight() {
      return peakInFlight;
    },
    get activeInFlight() {
      return inFlight;
    },
    async enter<T>(fn: () => Promise<T> | T): Promise<T> {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        if (waiters.length >= expectedCount) {
          flush();
        } else if (timer === undefined) {
          timer = setTimeout(flush, fallbackMs);
        }
      });
      try {
        return await fn();
      } finally {
        inFlight -= 1;
      }
    },
  };
}

function createAbortBarrier(expectedCount: number, controller: AbortController, fallbackMs = 25) {
  let inFlight = 0;
  let peakInFlight = 0;
  let abortedObservers = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const triggerAbort = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!controller.signal.aborted) controller.abort();
  };

  return {
    get peakInFlight() {
      return peakInFlight;
    },
    get activeInFlight() {
      return inFlight;
    },
    get abortedObservers() {
      return abortedObservers;
    },
    async waitForAbort(signal: AbortSignal | undefined): Promise<never> {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      if (inFlight >= expectedCount) {
        queueMicrotask(triggerAbort);
      } else if (timer === undefined) {
        timer = setTimeout(triggerAbort, fallbackMs);
      }
      try {
        await new Promise<void>((_resolve, reject) => {
          const onAbort = () => {
            abortedObservers += 1;
            const err = new Error('aborted in flight');
            err.name = 'AbortError';
            reject(err);
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
        });
        throw new Error('unreachable');
      } finally {
        inFlight -= 1;
      }
    },
  };
}

function makeAsyncHost(
  handler: (input: Readonly<{ payload: GraphqlPayload; signal: AbortSignal | undefined }>) => Promise<GraphqlReply>,
  controller = new AbortController(),
) {
  let activeInFlight = 0;
  let totalHttpCalls = 0;
  let materializeCalls = 0;
  let postAbortRequests = 0;
  const operations: string[] = [];
  const counts = new Map<string, number>();

  const request = async (input: { url: string; body?: Uint8Array }, options?: { signal?: AbortSignal }) => {
    if (options?.signal?.aborted) {
      postAbortRequests += 1;
      options.signal.throwIfAborted();
    }
    const payload = JSON.parse(new TextDecoder().decode(input.body)) as GraphqlPayload;
    totalHttpCalls += 1;
    operations.push(payload.operationName);
    counts.set(payload.operationName, (counts.get(payload.operationName) ?? 0) + 1);
    activeInFlight += 1;
    try {
      const reply = await handler({ payload, signal: options?.signal });
      return {
        status: reply.status ?? 200,
        finalUrl: input.url,
        headers: reply.headers ?? {},
        body: new TextEncoder().encode(JSON.stringify(reply.data === undefined ? {} : { data: reply.data })),
      };
    } finally {
      activeInFlight -= 1;
    }
  };

  const materializeListedAccount = async (
    _request: unknown,
    options?: { signal?: AbortSignal },
  ) => {
    options?.signal?.throwIfAborted();
    materializeCalls += 1;
    return {
      kind: 'httpHeaders' as const,
      headers: { authorization: 'test-personal-key' },
    };
  };

  const context = {
    signal: controller.signal,
    services: {
      http: { request },
      connectedAccounts: {
        listAccounts: async () => ({
          status: 'complete' as const,
          accounts: [{
            account: instance.binding.account,
            state: 'connected' as const,
            connectedAccountOrigins: ['https://api.linear.app'],
          }],
        }),
        getBinding: async () => null,
        materializeListedAccount,
      },
    },
  } as unknown as PluginInvocationContext;

  return {
    context,
    controller,
    operations,
    countOf: (operationName: string) => counts.get(operationName) ?? 0,
    get totalHttpCalls() {
      return totalHttpCalls;
    },
    get materializeCalls() {
      return materializeCalls;
    },
    get activeInFlight() {
      return activeInFlight;
    },
    get postAbortRequests() {
      return postAbortRequests;
    },
    resetCounts() {
      totalHttpCalls = 0;
      materializeCalls = 0;
      postAbortRequests = 0;
      operations.length = 0;
      counts.clear();
    },
  };
}

describe('Linear mutation real-boundary concurrency, ordering, failure and cancellation contracts', () => {
  it('matches exact call counts, overlaps pre-read/confirm, reuses LinearViewer within one invocation and keeps zero cross-call cache in editLinearIssue', async () => {
    let invocation = 1;
    let phase: 'preRead' | 'confirm' = 'preRead';
    const preRead = createConcurrencyBarrier(2);
    const confirm = createConcurrencyBarrier(2);

    const h = makeAsyncHost(async ({ payload: { operationName, query, variables } }) => {
      if (operationName === 'LinearViewer') {
        if (invocation === 1 && phase === 'preRead') {
          return preRead.enter(() => ({ data: { viewer: { id: 'viewer-1' } } }));
        }
        return { data: { viewer: { id: 'viewer-1' } } };
      }
      if (operationName === 'LinearUpdate') {
        phase = 'confirm';
        return { data: { issueUpdate: { success: true, issue: { id: issue.id } } } };
      }
      if (operationName === 'LinearDetail' && query.includes('labels(')) {
        if (phase === 'preRead') {
          return preRead.enter(() => ({
            data: { issue: { id: issue.id, team: issue.team, labels: page([{ id: 'old-label', name: 'Old' }]) } },
          }));
        }
        return confirm.enter(() => ({
          data: { issue: { id: issue.id, team: issue.team, labels: page([{ id: 'new-label', name: 'New' }]) } },
        }));
      }
      if (operationName === 'LinearIssue' && phase === 'confirm') {
        if (invocation === 1 && variables.id === issue.id) {
          return confirm.enter(() => ({ data: { issue: { ...issue, title: 'Updated', description: null } } }));
        }
        return { data: { issue: { ...issue, title: 'Updated', description: null } } };
      }
      return { data: { issue: { ...issue, description: null } } };
    });

    const kit = await createPluginTestkit({
      manifest: LINEAR_PLUGIN.manifest,
      module: { activate: LINEAR_PLUGIN.activate, activateAccount },
      services: h.context.services,
    });
    try {
      const first = await kit.invokeAction(LINEAR_ACTIONS.edit, {
        v: 1,
        instance,
        localRef,
        fields: { title: 'Updated', labelIds: ['new-label'] },
      });

      expect(first).toMatchObject({ kind: 'applied', observation: { localRef, snapshot: { title: 'Updated' } } });
      // Pre-fix: 2 LinearViewer calls, peak 1 in preRead & confirm, 7 HTTP calls.
      // Post-fix: 1 LinearViewer call (invocation-local reuse), peak 2 in preRead & confirm, 6 HTTP calls, 0 duplicates.
      expect(h.countOf('LinearViewer')).toBe(1);
      expect(h.countOf('LinearIssue')).toBe(2);
      expect(h.countOf('LinearDetail')).toBe(2);
      expect(h.countOf('LinearUpdate')).toBe(1);
      expect(h.totalHttpCalls).toBe(6);
      expect(preRead.peakInFlight).toBe(2);
      expect(confirm.peakInFlight).toBe(2);
      expect(h.activeInFlight).toBe(0);

      // Second independent invocation MUST re-read LinearViewer once (zero cross-call cache/TTL).
      h.resetCounts();
      invocation = 2;
      phase = 'preRead';
      const second = await kit.invokeAction(LINEAR_ACTIONS.edit, {
        v: 1,
        instance,
        localRef,
        fields: { title: 'Updated' },
      });
      expect(second).toMatchObject({ kind: 'applied' });
      expect(h.countOf('LinearViewer')).toBe(1);
      expect(h.countOf('LinearIssue')).toBe(2);
      expect(h.countOf('LinearUpdate')).toBe(1);
      expect(h.totalHttpCalls).toBe(4);
      expect(h.activeInFlight).toBe(0);
    } finally {
      await kit.dispose();
    }
  });

  it('matches call counts, viewer reuse and overlap across transitionLinearIssue, commentLinearIssue and createLinearIssue', async () => {
    // 1. transitionLinearIssue
    let transitionPhase: 'preRead' | 'confirm' = 'preRead';
    const transitionPreRead = createConcurrencyBarrier(2);
    const transitionHost = makeAsyncHost(async ({ payload: { operationName, query, variables } }) => {
      if (operationName === 'LinearViewer') {
        if (transitionPhase === 'preRead') {
          return transitionPreRead.enter(() => ({ data: { viewer: { id: 'viewer-1' } } }));
        }
        return { data: { viewer: { id: 'viewer-1' } } };
      }
      if (operationName === 'LinearDetail' && query.includes('states(')) {
        return transitionPreRead.enter(() => ({
          data: {
            issue: {
              id: issue.id,
              team: { ...issue.team, states: page([{ id: 'done-state', name: 'Done', type: 'completed' }]) },
            },
          },
        }));
      }
      if (operationName === 'LinearUpdate') {
        expect(variables.input).toEqual({ stateId: 'done-state' });
        transitionPhase = 'confirm';
        return { data: { issueUpdate: { success: true, issue: { id: issue.id } } } };
      }
      return {
        data: {
          issue: {
            ...issue,
            description: null,
            state: transitionPhase === 'confirm' ? { id: 'done-state', name: 'Done', type: 'completed' } : issue.state,
          },
        },
      };
    });

    const transitionResult = await transitionLinearIssue({
      v: 1,
      instance,
      localRef,
      transitionId: 'done-state',
    }, transitionHost.context);
    expect(transitionResult).toMatchObject({
      kind: 'applied',
      observation: { snapshot: { state: { presentation: 'resolved', completionReason: 'completed' } } },
    });
    expect(transitionHost.countOf('LinearViewer')).toBe(1);
    expect(transitionHost.countOf('LinearIssue')).toBe(2);
    expect(transitionHost.countOf('LinearDetail')).toBe(1);
    expect(transitionHost.countOf('LinearUpdate')).toBe(1);
    expect(transitionHost.totalHttpCalls).toBe(5);
    expect(transitionPreRead.peakInFlight).toBe(2);
    expect(transitionHost.activeInFlight).toBe(0);

    // 2. commentLinearIssue
    let commentPhase: 'preRead' | 'confirm' = 'preRead';
    const commentConfirm = createConcurrencyBarrier(2);
    const commentHost = makeAsyncHost(async ({ payload: { operationName } }) => {
      if (operationName === 'LinearViewer') return { data: { viewer: { id: 'viewer-1' } } };
      if (operationName === 'LinearComment') {
        commentPhase = 'confirm';
        return { data: { commentCreate: { success: true, comment: { id: 'comment-1' } } } };
      }
      if (operationName === 'LinearCommentRead') {
        return commentConfirm.enter(() => ({
          data: { comment: { id: 'comment-1', body: 'Status update', issue: { id: issue.id } } },
        }));
      }
      if (operationName === 'LinearIssue' && commentPhase === 'confirm') {
        return commentConfirm.enter(() => ({ data: { issue: { ...issue, description: null } } }));
      }
      return { data: { issue: { ...issue, description: null } } };
    });

    const commentResult = await commentLinearIssue({
      v: 1,
      instance,
      localRef,
      body: 'Status update',
    }, commentHost.context);
    expect(commentResult).toMatchObject({ kind: 'applied' });
    expect(commentHost.countOf('LinearViewer')).toBe(1);
    expect(commentHost.countOf('LinearIssue')).toBe(2);
    expect(commentHost.countOf('LinearComment')).toBe(1);
    expect(commentHost.countOf('LinearCommentRead')).toBe(1);
    expect(commentHost.totalHttpCalls).toBe(5);
    expect(commentConfirm.peakInFlight).toBe(2);
    expect(commentHost.activeInFlight).toBe(0);

    // 3. createLinearIssue with labelIds
    let createPhase: 'create' | 'confirm' = 'create';
    const createConfirm = createConcurrencyBarrier(2);
    const createHost = makeAsyncHost(async ({ payload: { operationName, query } }) => {
      if (operationName === 'LinearTeam') return { data: { team: { id: 'team-1' } } };
      if (operationName === 'LinearCreate') {
        createPhase = 'confirm';
        return { data: { issueCreate: { success: true, issue: { id: issue.id } } } };
      }
      if (operationName === 'LinearViewer' && createPhase === 'confirm') {
        return createConfirm.enter(() => ({ data: { viewer: { id: 'viewer-1' } } }));
      }
      if (operationName === 'LinearDetail' && query.includes('labels(')) {
        return createConfirm.enter(() => ({
          data: { issue: { id: issue.id, team: issue.team, labels: page([{ id: 'lbl-1', name: 'Bug' }]) } },
        }));
      }
      return { data: { issue: { ...issue, title: 'Created with label', description: null } } };
    });

    const createResult = await createLinearIssue({
      v: 1,
      instance,
      kindId: 'issue',
      fields: { title: 'Created with label', labelIds: ['lbl-1'] },
    }, createHost.context);
    expect(createResult).toMatchObject({ kind: 'applied' });
    expect(createHost.countOf('LinearTeam')).toBe(1);
    expect(createHost.countOf('LinearCreate')).toBe(1);
    expect(createHost.countOf('LinearViewer')).toBe(1);
    expect(createHost.countOf('LinearIssue')).toBe(1);
    expect(createHost.countOf('LinearDetail')).toBe(1);
    expect(createHost.totalHttpCalls).toBe(5);
    expect(createConfirm.peakInFlight).toBe(2);
    expect(createHost.activeInFlight).toBe(0);
  });

  it('preserves deterministic label delta ordering and observations under reverse-order response completion', async () => {
    let phase: 'preRead' | 'confirm' = 'preRead';
    const preReadCompletions: string[] = [];
    const confirmCompletions: string[] = [];
    let capturedUpdateInput: Record<string, unknown> | undefined;

    const editHost = makeAsyncHost(async ({ payload: { operationName, query, variables } }) => {
      if (operationName === 'LinearViewer') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        preReadCompletions.push('LinearViewer');
        return { data: { viewer: { id: 'viewer-1' } } };
      }
      if (operationName === 'LinearDetail' && query.includes('labels(')) {
        if (phase === 'preRead') {
          preReadCompletions.push('LinearDetail:labels');
          return {
            data: {
              issue: {
                id: issue.id,
                team: issue.team,
                labels: page([
                  { id: 'old-2', name: 'Old 2' },
                  { id: 'lbl-keep', name: 'Keep' },
                  { id: 'old-1', name: 'Old 1' },
                ]),
              },
            },
          };
        }
        confirmCompletions.push('LinearDetail:labels');
        return {
          data: {
            issue: {
              id: issue.id,
              team: issue.team,
              labels: page([
                { id: 'lbl-c', name: 'C' },
                { id: 'lbl-keep', name: 'Keep' },
                { id: 'lbl-a', name: 'A' },
              ]),
            },
          },
        };
      }
      if (operationName === 'LinearUpdate') {
        capturedUpdateInput = variables.input as Record<string, unknown>;
        phase = 'confirm';
        return { data: { issueUpdate: { success: true, issue: { id: issue.id } } } };
      }
      if (operationName === 'LinearIssue' && phase === 'confirm') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        confirmCompletions.push('LinearIssue');
      }
      return { data: { issue: { ...issue, description: null } } };
    });

    const editResult = await editLinearIssue({
      v: 1,
      instance,
      localRef,
      fields: { labelIds: ['lbl-c', 'lbl-keep', 'lbl-a'] },
    }, editHost.context);
    expect(editResult).toMatchObject({
      kind: 'applied',
      observation: { localRef, viewer: { involvement: ['author', 'assignee', 'subscribed'] } },
    });
    expect(capturedUpdateInput).toEqual({
      addedLabelIds: ['lbl-c', 'lbl-a'],
      removedLabelIds: ['old-2', 'old-1'],
    });
    // Secondary completed strictly before primary in both preRead and confirm waves.
    expect(preReadCompletions).toEqual(['LinearDetail:labels', 'LinearViewer']);
    expect(confirmCompletions).toEqual(['LinearDetail:labels', 'LinearIssue']);
    expect(editHost.activeInFlight).toBe(0);

    // Reverse-order completion in commentLinearIssue confirm: LinearIssue finishes before LinearCommentRead.
    let commentPhase: 'preRead' | 'confirm' = 'preRead';
    const commentCompletions: string[] = [];
    const commentHost = makeAsyncHost(async ({ payload: { operationName } }) => {
      if (operationName === 'LinearViewer') return { data: { viewer: { id: 'viewer-1' } } };
      if (operationName === 'LinearComment') {
        commentPhase = 'confirm';
        return { data: { commentCreate: { success: true, comment: { id: 'comment-1' } } } };
      }
      if (operationName === 'LinearCommentRead') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        commentCompletions.push('LinearCommentRead');
        return { data: { comment: { id: 'comment-1', body: 'Reverse check', issue: { id: issue.id } } } };
      }
      if (operationName === 'LinearIssue' && commentPhase === 'confirm') {
        commentCompletions.push('LinearIssue');
      }
      return { data: { issue: { ...issue, description: null } } };
    });

    expect(await commentLinearIssue({ v: 1, instance, localRef, body: 'Reverse check' }, commentHost.context))
      .toMatchObject({ kind: 'applied', observation: { localRef } });
    expect(commentCompletions).toEqual(['LinearIssue', 'LinearCommentRead']);
    expect(commentHost.activeInFlight).toBe(0);
  });

  it('enforces admission before HTTP and preserves declaration-order partial-failure determinism after settling all in-flight work', async () => {
    // 0. Synchronous admission gating before HTTP or credential materialization.
    const admissionHost = makeAsyncHost(async () => {
      throw new Error('HTTP must not be called for inadmissible refs');
    });
    const badRef = { ...localRef, collisionScope: 'other-deployment' };
    expect(await editLinearIssue({ v: 1, instance, localRef: badRef, fields: { labelIds: ['lbl-1'] } }, admissionHost.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'linear/entryMismatch' } });
    expect(await transitionLinearIssue({ v: 1, instance, localRef: badRef, transitionId: 'done-state' }, admissionHost.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'linear/entryMismatch' } });
    expect(await commentLinearIssue({ v: 1, instance, localRef: badRef, body: 'Hello' }, admissionHost.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'linear/entryMismatch' } });
    expect(admissionHost.totalHttpCalls).toBe(0);
    expect(admissionHost.materializeCalls).toBe(0);

    // 1. editLinearIssue pre-read: fast secondary 500 vs slow primary notFoundUnverified -> primary wins, 0 mutations, activeInFlight === 0.
    const editPreBarrier = createConcurrencyBarrier(2);
    const editPreFail = makeAsyncHost(async ({ payload: { operationName, query } }) => {
      if (operationName === 'LinearDetail' && query.includes('labels(')) {
        return editPreBarrier.enter(() => ({ status: 500 }));
      }
      if (operationName === 'LinearViewer') {
        return editPreBarrier.enter(() => ({ data: { viewer: { id: 'viewer-1' } } }));
      }
      if (operationName === 'LinearIssue') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { data: { issue: null } };
      }
      return { data: {} };
    });
    expect(await editLinearIssue({ v: 1, instance, localRef, fields: { labelIds: ['lbl-1'] } }, editPreFail.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'linear/notFoundUnverified' } });
    expect(editPreBarrier.peakInFlight).toBe(2);
    expect(editPreFail.countOf('LinearUpdate')).toBe(0);
    expect(editPreFail.activeInFlight).toBe(0);

    // 2. transitionLinearIssue pre-read: fast secondary 500 vs slow primary notFoundUnverified -> primary wins, 0 mutations, activeInFlight === 0.
    const transitionPreBarrier = createConcurrencyBarrier(2);
    const transitionPreFail = makeAsyncHost(async ({ payload: { operationName, query } }) => {
      if (operationName === 'LinearDetail' && query.includes('states(')) {
        return transitionPreBarrier.enter(() => ({ status: 500 }));
      }
      if (operationName === 'LinearViewer') {
        return transitionPreBarrier.enter(() => ({ data: { viewer: { id: 'viewer-1' } } }));
      }
      if (operationName === 'LinearIssue') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { data: { issue: null } };
      }
      return { data: {} };
    });
    expect(await transitionLinearIssue({ v: 1, instance, localRef, transitionId: 'done-state' }, transitionPreFail.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'linear/notFoundUnverified' } });
    expect(transitionPreBarrier.peakInFlight).toBe(2);
    expect(transitionPreFail.countOf('LinearUpdate')).toBe(0);
    expect(transitionPreFail.activeInFlight).toBe(0);

    // 3. commentLinearIssue confirm: fast LinearIssue 404/null vs slow LinearCommentRead 500 -> LinearCommentRead 500 wins, activeInFlight === 0.
    let commentConfirmPhase = false;
    const commentConfirmBarrier = createConcurrencyBarrier(2);
    const commentConfirmFail = makeAsyncHost(async ({ payload: { operationName } }) => {
      if (operationName === 'LinearViewer') return { data: { viewer: { id: 'viewer-1' } } };
      if (operationName === 'LinearComment') {
        commentConfirmPhase = true;
        return { data: { commentCreate: { success: true, comment: { id: 'comment-1' } } } };
      }
      if (operationName === 'LinearCommentRead') {
        return commentConfirmBarrier.enter(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { status: 500 };
        });
      }
      if (operationName === 'LinearIssue' && commentConfirmPhase) {
        return commentConfirmBarrier.enter(() => ({ data: { issue: null } }));
      }
      return { data: { issue: { ...issue, description: null } } };
    });
    expect(await commentLinearIssue({ v: 1, instance, localRef, body: 'Partial check' }, commentConfirmFail.context))
      .toMatchObject({ kind: 'uncertain', failure: { code: 'linear/upstreamUnavailable' } });
    expect(commentConfirmBarrier.peakInFlight).toBe(2);
    expect(commentConfirmFail.activeInFlight).toBe(0);

    // 4. Secondary-only failure when primary succeeds: editLinearIssue pre-read labels 500 fails cleanly after settling primary.
    const secondaryFailBarrier = createConcurrencyBarrier(2);
    const secondaryFail = makeAsyncHost(async ({ payload: { operationName, query } }) => {
      if (operationName === 'LinearDetail' && query.includes('labels(')) {
        return secondaryFailBarrier.enter(() => ({ status: 500 }));
      }
      if (operationName === 'LinearViewer') {
        return secondaryFailBarrier.enter(async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { data: { viewer: { id: 'viewer-1' } } };
        });
      }
      return { data: { issue: { ...issue, description: null } } };
    });
    expect(await editLinearIssue({ v: 1, instance, localRef, fields: { labelIds: ['lbl-1'] } }, secondaryFail.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'linear/upstreamUnavailable' } });
    expect(secondaryFailBarrier.peakInFlight).toBe(2);
    expect(secondaryFail.countOf('LinearUpdate')).toBe(0);
    expect(secondaryFail.activeInFlight).toBe(0);
  });

  it('handles pre-flight and mid-flight AbortSignal cancellation with zero post-abort requests and clean settlement', async () => {
    // 1. Pre-flight abort: 0 HTTP calls, 0 credential materializations across all 4 mutation handlers.
    const preAborted = new AbortController();
    preAborted.abort();
    const preAbortHost = makeAsyncHost(async () => {
      throw new Error('HTTP must not run when signal is pre-aborted');
    }, preAborted);

    const kit = await createPluginTestkit({
      manifest: LINEAR_PLUGIN.manifest,
      module: { activate: LINEAR_PLUGIN.activate, activateAccount },
      services: preAbortHost.context.services,
    });
    try {
      const editHandler = kit.registration('actions', LINEAR_ACTIONS.edit);
      const transitionHandler = kit.registration('actions', LINEAR_ACTIONS.transition);
      const commentHandler = kit.registration('actions', LINEAR_ACTIONS.comment);
      const createHandler = kit.registration('actions', LINEAR_ACTIONS.create);
      if (!editHandler || !transitionHandler || !commentHandler || !createHandler) {
        throw new Error('Missing Linear mutation Action registrations');
      }

      expect(await editHandler({ v: 1, instance, localRef, fields: { labelIds: ['lbl-1'] } }, preAbortHost.context))
        .toMatchObject({ kind: 'failed', failure: { class: 'transient', code: 'linear/cancelled' } });
      expect(await transitionHandler({ v: 1, instance, localRef, transitionId: 'done-state' }, preAbortHost.context))
        .toMatchObject({ kind: 'failed', failure: { class: 'transient', code: 'linear/cancelled' } });
      expect(await commentHandler({ v: 1, instance, localRef, body: 'Aborted' }, preAbortHost.context))
        .toMatchObject({ kind: 'failed', failure: { class: 'transient', code: 'linear/cancelled' } });
      expect(await createHandler({ v: 1, instance, kindId: 'issue', fields: { title: 'Aborted' } }, preAbortHost.context))
        .toMatchObject({ kind: 'failed', failure: { class: 'transient', code: 'linear/cancelled' } });
      expect(preAbortHost.totalHttpCalls).toBe(0);
      expect(preAbortHost.materializeCalls).toBe(0);
    } finally {
      await kit.dispose();
    }

    // 2. Mid-flight abort during editLinearIssue overlapped pre-read (LinearViewer || LinearDetail(labels)).
    const editAbortController = new AbortController();
    const editAbortBarrier = createAbortBarrier(2, editAbortController);
    const editAbortHost = makeAsyncHost(async ({ payload: { operationName, query }, signal }) => {
      if (operationName === 'LinearViewer' || (operationName === 'LinearDetail' && query.includes('labels('))) {
        return editAbortBarrier.waitForAbort(signal);
      }
      throw new Error(`Unexpected post-abort operation: ${operationName}`);
    }, editAbortController);

    const editAbortResult = await editLinearIssue({
      v: 1,
      instance,
      localRef,
      fields: { labelIds: ['lbl-1'] },
    }, editAbortHost.context);
    expect(editAbortResult).toMatchObject({ kind: 'failed', failure: { class: 'transient', code: 'linear/cancelled' } });
    expect(editAbortBarrier.peakInFlight).toBe(2);
    expect(editAbortBarrier.abortedObservers).toBe(2);
    expect(editAbortHost.activeInFlight).toBe(0);
    expect(editAbortHost.postAbortRequests).toBe(0);
    expect(editAbortHost.countOf('LinearIssue')).toBe(0);
    expect(editAbortHost.countOf('LinearUpdate')).toBe(0);

    // 3. Mid-flight abort during commentLinearIssue overlapped confirm (LinearCommentRead || LinearIssue).
    let commentConfirming = false;
    const commentAbortController = new AbortController();
    const commentAbortBarrier = createAbortBarrier(2, commentAbortController);
    const commentAbortHost = makeAsyncHost(async ({ payload: { operationName }, signal }) => {
      if (operationName === 'LinearViewer') return { data: { viewer: { id: 'viewer-1' } } };
      if (operationName === 'LinearComment') {
        commentConfirming = true;
        return { data: { commentCreate: { success: true, comment: { id: 'comment-1' } } } };
      }
      if (operationName === 'LinearCommentRead' || (operationName === 'LinearIssue' && commentConfirming)) {
        return commentAbortBarrier.waitForAbort(signal);
      }
      return { data: { issue: { ...issue, description: null } } };
    }, commentAbortController);

    const commentAbortResult = await commentLinearIssue({
      v: 1,
      instance,
      localRef,
      body: 'Abort during confirm',
    }, commentAbortHost.context);
    expect(commentAbortResult).toMatchObject({ kind: 'uncertain', failure: { class: 'transient', code: 'linear/cancelled' } });
    expect(commentAbortBarrier.peakInFlight).toBe(2);
    expect(commentAbortBarrier.abortedObservers).toBe(2);
    expect(commentAbortHost.activeInFlight).toBe(0);
    expect(commentAbortHost.postAbortRequests).toBe(0);
  });
});
