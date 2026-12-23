import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { describe, expect, it } from 'vitest';
import { activate as activateAccount } from '../accountRuntime.js';
import { JIRA_ACTIONS } from '../contracts.js';
import { JIRA_PLUGIN } from '../manifest.js';
import { getJiraEntry } from './operations.js';
import { commentJiraIssue, createJiraIssue, editJiraIssue, transitionJiraIssue } from './writes.js';

const origin = 'https://work.atlassian.net';
const account = { service: { pluginId: 'happier.jira', localId: 'jira-account' }, accountId: 'account-1' };
const source = { pluginId: 'happier.jira', localId: 'jira-issues' };
const ref = { kindId: 'issue', collisionScope: `jira:${origin}`, entryId: '10001' };
const instance = {
  ...createTriageSourceV1Fixture().configuredInstance,
  instance: { source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
  binding: { purpose: 'jira-account', account },
  localInstanceKey: `${origin}#10000`,
  configuration: { v: 1 as const, token: JSON.stringify({ v: 1, projectId: '10000', involvement: 'mine', issueTypeId: '10002' }) },
};

function makeIssue(overrides: Record<string, unknown> = {}) {
  return {
    id: '10001',
    key: 'ABC-123',
    self: `${origin}/rest/api/3/issue/10001`,
    fields: {
      summary: 'Original title',
      project: { id: '10000', key: 'ABC', name: 'Platform' },
      status: { id: '3', name: 'In progress', statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' } },
      issuetype: { id: '10002', name: 'Task', subtask: false },
      priority: { id: '2', name: 'High' },
      creator: { accountId: 'person-1', displayName: 'Amina' },
      assignee: { accountId: 'person-1', displayName: 'Amina' },
      watches: { isWatching: true, watchCount: 1 },
      labels: ['reliability'],
      created: '2026-10-01T12:00:00.000+0000',
      updated: '2026-10-18T12:00:00.000+0000',
      description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] }] },
      ...overrides,
    },
    schema: {},
  };
}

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

type JiraReply = Readonly<{ status?: number; body: unknown; headers?: Record<string, string> }>;

function makeHost(
  handler: (input: Readonly<{ url: string; pathname: string; method: string; body?: Uint8Array; signal: AbortSignal }>) => Promise<JiraReply>,
  controller = new AbortController(),
) {
  let activeInFlight = 0;
  let totalHttpCalls = 0;
  let materializeCalls = 0;
  let listAccountCalls = 0;
  let postAbortRequests = 0;
  const counts = new Map<string, number>();

  const request = async (input: { url: string; method: string; body?: Uint8Array }, options: { signal: AbortSignal }) => {
    if (options.signal.aborted) {
      postAbortRequests += 1;
      options.signal.throwIfAborted();
    }
    const pathname = new URL(input.url).pathname;
    const key = `${input.method} ${pathname}`;
    totalHttpCalls += 1;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    activeInFlight += 1;
    try {
      const res = await handler({
        url: input.url,
        pathname,
        method: input.method,
        ...(input.body === undefined ? {} : { body: input.body }),
        signal: options.signal,
      });
      return {
        status: res.status ?? 200,
        finalUrl: input.url,
        headers: res.headers ?? {},
        body: res.status === 204 ? new Uint8Array(0) : new TextEncoder().encode(JSON.stringify(res.body)),
      };
    } finally {
      activeInFlight -= 1;
    }
  };

  const materializeListedAccount = async (_request: unknown, options?: { signal?: AbortSignal }) => {
    options?.signal?.throwIfAborted();
    materializeCalls += 1;
    return {
      kind: 'httpHeaders' as const,
      headers: { authorization: 'Basic fixture-only' },
    };
  };

  const listAccounts = async () => {
    listAccountCalls += 1;
    return {
      status: 'complete' as const,
      accounts: [{ account, state: 'connected' as const, displayName: 'Work Jira', connectedAccountOrigins: [origin] }],
    };
  };

  const context = {
    signal: controller.signal,
    services: {
      http: { request },
      connectedAccounts: {
        listAccounts,
        getBinding: async () => null,
        materializeListedAccount,
      },
    },
  } as unknown as PluginInvocationContext;

  return {
    context,
    controller,
    countOf: (key: string) => counts.get(key) ?? 0,
    get totalHttpCalls() {
      return totalHttpCalls;
    },
    get materializeCalls() {
      return materializeCalls;
    },
    get listAccountCalls() {
      return listAccountCalls;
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
      listAccountCalls = 0;
      postAbortRequests = 0;
      counts.clear();
    },
  };
}

describe('jira writes and entry real-boundary concurrency, ordering, failure and cancellation contracts', () => {
  it('matches exact call counts, overlaps pre-read/confirm, limits /myself to 1 per write with zero cross-call cache in editJiraIssue', async () => {
    let invocation = 1;
    let edited = false;
    const preRead = createConcurrencyBarrier(2);
    const confirm = createConcurrencyBarrier(2);

    const h = makeHost(async ({ pathname, method }) => {
      if (method === 'PUT') {
        edited = true;
        return { status: 204, body: null };
      }
      if (!edited) {
        if (invocation === 1) {
          return preRead.enter(() => ({
            body: pathname.endsWith('/editmeta')
              ? { fields: { summary: { operations: ['set'] } } }
              : makeIssue(),
          }));
        }
        return {
          body: pathname.endsWith('/editmeta')
            ? { fields: { summary: { operations: ['set'] } } }
            : makeIssue({ summary: 'Updated title' }),
        };
      }
      if (invocation === 1) {
        return confirm.enter(() => (pathname === '/rest/api/3/myself'
          ? { body: { accountId: 'person-1' } }
          : { body: makeIssue({ summary: 'Updated title' }) }));
      }
      return pathname === '/rest/api/3/myself'
        ? { body: { accountId: 'person-1' } }
        : { body: makeIssue({ summary: 'Updated title 2' }) };
    });

    const kit = await createPluginTestkit({
      manifest: JIRA_PLUGIN.manifest,
      module: { activate: JIRA_PLUGIN.activate, activateAccount },
      services: h.context.services,
    });
    try {
      const first = await kit.invokeAction(JIRA_ACTIONS.edit, {
        v: 1,
        instance,
        localRef: ref,
        fields: { title: 'Updated title' },
      });
      expect(first).toMatchObject({ kind: 'applied', observation: { snapshot: { title: 'Updated title' } } });
      // Pre-fix: issue -> editmeta (peak 1) -> PUT -> issue -> myself (peak 1) = 5 RTTs.
      // Post-fix: (issue || editmeta) -> PUT -> (issue || myself) = 3 RTTs, 0 duplicate requests.
      expect(preRead.peakInFlight).toBe(2);
      expect(confirm.peakInFlight).toBe(2);
      expect(h.countOf('GET /rest/api/3/issue/10001')).toBe(2);
      expect(h.countOf('GET /rest/api/3/issue/10001/editmeta')).toBe(1);
      expect(h.countOf('PUT /rest/api/3/issue/10001')).toBe(1);
      expect(h.countOf('GET /rest/api/3/myself')).toBe(1);
      expect(h.totalHttpCalls).toBe(5);
      expect(h.activeInFlight).toBe(0);

      // Second independent invocation MUST re-read /myself once (zero cross-call cache/TTL).
      h.resetCounts();
      invocation = 2;
      edited = false;
      const second = await kit.invokeAction(JIRA_ACTIONS.edit, {
        v: 1,
        instance,
        localRef: ref,
        fields: { title: 'Updated title 2' },
      });
      expect(second).toMatchObject({ kind: 'applied', observation: { snapshot: { title: 'Updated title 2' } } });
      expect(h.countOf('GET /rest/api/3/myself')).toBe(1);
      expect(h.totalHttpCalls).toBe(5);
      expect(h.activeInFlight).toBe(0);
    } finally {
      await kit.dispose();
    }
  });

  it('matches exact call counts and concurrency overlap across transitionJiraIssue, commentJiraIssue, createJiraIssue and getJiraEntry', async () => {
    // 1. transitionJiraIssue
    const transitionPreRead = createConcurrencyBarrier(2);
    const transitionConfirm = createConcurrencyBarrier(2);
    let transitioned = false;
    const transitionHost = makeHost(async ({ pathname, method }) => {
      if (method === 'POST') {
        transitioned = true;
        return { status: 204, body: null };
      }
      if (!transitioned) {
        return transitionPreRead.enter(() => ({
          body: pathname.endsWith('/transitions')
            ? { transitions: [{ id: '31', name: 'Done', to: { id: '5', name: 'Done', statusCategory: { key: 'done' } }, fields: {} }] }
            : makeIssue(),
        }));
      }
      return transitionConfirm.enter(() => (pathname === '/rest/api/3/myself'
        ? { body: { accountId: 'person-1' } }
        : {
          body: makeIssue({
            status: { id: '5', name: 'Done', statusCategory: { id: 3, key: 'done', name: 'Done' } },
          }),
        }));
    });
    expect(await transitionJiraIssue({ v: 1, instance, localRef: ref, transitionId: '31' }, transitionHost.context))
      .toMatchObject({ kind: 'applied', observation: { snapshot: { state: { presentation: 'resolved' } } } });
    expect(transitionPreRead.peakInFlight).toBe(2);
    expect(transitionConfirm.peakInFlight).toBe(2);
    expect(transitionHost.countOf('GET /rest/api/3/issue/10001')).toBe(2);
    expect(transitionHost.countOf('GET /rest/api/3/issue/10001/transitions')).toBe(1);
    expect(transitionHost.countOf('POST /rest/api/3/issue/10001/transitions')).toBe(1);
    expect(transitionHost.countOf('GET /rest/api/3/myself')).toBe(1);
    expect(transitionHost.totalHttpCalls).toBe(5);
    expect(transitionHost.activeInFlight).toBe(0);

    // 2. commentJiraIssue (3-way confirm wave: comment || issue || myself)
    const commentConfirm = createConcurrencyBarrier(3);
    let posted = false;
    const commentHost = makeHost(async ({ pathname, method }) => {
      if (method === 'POST') {
        posted = true;
        return { status: 201, body: { id: '12000' } };
      }
      if (!posted) return { body: makeIssue() };
      return commentConfirm.enter(() => {
        if (pathname === '/rest/api/3/myself') return { body: { accountId: 'person-1' } };
        if (pathname.endsWith('/comment/12000')) {
          return {
            body: {
              id: '12000',
              body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Shipped cleanly.' }] }] },
            },
          };
        }
        return { body: makeIssue() };
      });
    });
    expect(await commentJiraIssue({ entry: { v: 1, instance, localRef: ref }, body: 'Shipped cleanly.' }, commentHost.context))
      .toMatchObject({ kind: 'applied' });
    expect(commentConfirm.peakInFlight).toBe(3);
    expect(commentHost.countOf('GET /rest/api/3/issue/10001')).toBe(2);
    expect(commentHost.countOf('POST /rest/api/3/issue/10001/comment')).toBe(1);
    expect(commentHost.countOf('GET /rest/api/3/issue/10001/comment/12000')).toBe(1);
    expect(commentHost.countOf('GET /rest/api/3/myself')).toBe(1);
    expect(commentHost.totalHttpCalls).toBe(5);
    expect(commentHost.activeInFlight).toBe(0);

    // 3. createJiraIssue
    const createConfirm = createConcurrencyBarrier(2);
    const createHost = makeHost(async ({ pathname, method }) => {
      if (pathname.includes('/createmeta/')) {
        return {
          body: {
            fields: [
              { fieldId: 'summary', required: true, operations: ['set'] },
              { fieldId: 'project', required: true, operations: ['set'] },
              { fieldId: 'issuetype', required: true, operations: ['set'] },
            ],
            startAt: 0,
            maxResults: 50,
            total: 3,
          },
        };
      }
      if (method === 'POST') return { status: 201, body: { id: '10001', key: 'ABC-123' } };
      return createConfirm.enter(() => (pathname === '/rest/api/3/myself'
        ? { body: { accountId: 'person-1' } }
        : { body: makeIssue({ summary: 'Created issue' }) }));
    });
    expect(await createJiraIssue({ v: 1, instance, kindId: 'issue', fields: { title: 'Created issue' } }, createHost.context))
      .toMatchObject({ kind: 'applied', observation: { snapshot: { title: 'Created issue' } } });
    expect(createConfirm.peakInFlight).toBe(2);
    expect(createHost.countOf('GET /rest/api/3/myself')).toBe(1);
    expect(createHost.totalHttpCalls).toBe(4);
    expect(createHost.activeInFlight).toBe(0);

    // 4. getJiraEntry (4-way wave: issue || myself || editmeta || transitions)
    const entryWave = createConcurrencyBarrier(4);
    const entryHost = makeHost(async ({ pathname }) => entryWave.enter(() => {
      if (pathname === '/rest/api/3/myself') return { body: { accountId: 'person-1' } };
      if (pathname.endsWith('/editmeta')) return { body: { fields: { summary: { operations: ['set'] } } } };
      if (pathname.endsWith('/transitions')) {
        return { body: { transitions: [{ id: '31', name: 'Done', to: { id: '5', name: 'Done', statusCategory: { key: 'done' } }, fields: {} }] } };
      }
      return { body: makeIssue() };
    }));
    expect(await getJiraEntry({ v: 1, instance, localRef: ref }, entryHost.context)).toMatchObject({
      kind: 'present',
      snapshot: {
        taskCapabilities: {
          editFields: ['title'],
          transitions: [{ id: '31', label: 'Done' }],
        },
      },
    });
    expect(entryWave.peakInFlight).toBe(4);
    expect(entryHost.countOf('GET /rest/api/3/myself')).toBe(1);
    expect(entryHost.totalHttpCalls).toBe(4);
    expect(entryHost.activeInFlight).toBe(0);
  });

  it('preserves deterministic projection and capability ordering under reverse-order response completion', async () => {
    // 1. getJiraEntry: strict reverse completion (transitions -> editmeta -> myself -> issue).
    const entryCompletions: string[] = [];
    const entryHost = makeHost(async ({ pathname }) => {
      if (pathname.endsWith('/transitions')) {
        entryCompletions.push('transitions');
        return {
          body: {
            transitions: [
              { id: '31', name: 'Done', to: { id: '5', name: 'Done', statusCategory: { key: 'done' } }, fields: {} },
              { id: '41', name: 'Blocked', to: { id: '6', name: 'Blocked', statusCategory: { key: 'indeterminate' } }, fields: {} },
            ],
          },
        };
      }
      if (pathname.endsWith('/editmeta')) {
        await new Promise((resolve) => setTimeout(resolve, 6));
        entryCompletions.push('editmeta');
        return {
          body: {
            fields: {
              labels: { operations: ['set'] },
              description: { operations: ['set'] },
              summary: { operations: ['set'] },
            },
          },
        };
      }
      if (pathname === '/rest/api/3/myself') {
        await new Promise((resolve) => setTimeout(resolve, 12));
        entryCompletions.push('myself');
        return { body: { accountId: 'person-1' } };
      }
      await new Promise((resolve) => setTimeout(resolve, 22));
      entryCompletions.push('issue');
      return { body: makeIssue() };
    });

    const entryResult = await getJiraEntry({ v: 1, instance, localRef: ref }, entryHost.context);
    expect(entryResult).toMatchObject({
      kind: 'present',
      viewer: { involvement: ['author', 'assignee', 'subscribed'] },
      snapshot: {
        taskCapabilities: {
          editFields: ['title', 'body', 'labelIds'],
          transitions: [
            { id: '31', label: 'Done' },
            { id: '41', label: 'Blocked' },
          ],
        },
      },
    });
    expect(entryCompletions).toEqual(['transitions', 'editmeta', 'myself', 'issue']);
    expect(entryHost.activeInFlight).toBe(0);

    // 2. commentJiraIssue confirm: strict reverse completion (myself -> issue -> comment).
    let posted = false;
    const commentCompletions: string[] = [];
    const commentHost = makeHost(async ({ pathname, method }) => {
      if (method === 'POST') {
        posted = true;
        return { status: 201, body: { id: '12000' } };
      }
      if (!posted) return { body: makeIssue() };
      if (pathname === '/rest/api/3/myself') {
        commentCompletions.push('myself');
        return { body: { accountId: 'person-1' } };
      }
      if (pathname.endsWith('/comment/12000')) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        commentCompletions.push('comment');
        return {
          body: {
            id: '12000',
            body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reverse comment' }] }] },
          },
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 8));
      commentCompletions.push('issue');
      return { body: makeIssue() };
    });
    expect(await commentJiraIssue({ entry: { v: 1, instance, localRef: ref }, body: 'Reverse comment' }, commentHost.context))
      .toMatchObject({ kind: 'applied', observation: { viewer: { involvement: ['author', 'assignee', 'subscribed'] } } });
    expect(commentCompletions).toEqual(['myself', 'issue', 'comment']);
    expect(commentHost.activeInFlight).toBe(0);
  });

  it('preserves admission gating and declaration-order partial-failure determinism after settling all in-flight requests', async () => {
    // 0. Synchronous admission before HTTP or credential materialization.
    const gatedHost = makeHost(async () => {
      throw new Error('HTTP must not be called before synchronous admission');
    });
    expect(await editJiraIssue({ v: 1, instance, localRef: ref, fields: {} }, gatedHost.context))
      .toEqual({ kind: 'refused', reason: 'jira/noChanges' });
    expect(await editJiraIssue({
      v: 1,
      instance,
      localRef: { ...ref, collisionScope: 'jira:https://other.atlassian.net' },
      fields: { title: 'Blocked' },
    }, gatedHost.context)).toMatchObject({ kind: 'failed', failure: { code: 'jira/entryMismatch' } });
    expect(gatedHost.materializeCalls).toBe(0);
    expect(gatedHost.totalHttpCalls).toBe(0);

    const movedInstance = {
      ...instance,
      localInstanceKey: origin,
      configuration: { v: 1 as const, token: JSON.stringify({ v: 2, scope: { kind: 'selected', unitIds: ['99999'] }, involvement: 'all' }) },
    };

    // 1. editJiraIssue pre-read: slow entryMoved beats faster editmeta 500, 0 PUTs, activeInFlight === 0.
    const editBarrier = createConcurrencyBarrier(2);
    const editHost = makeHost(async ({ pathname }) => {
      if (pathname.endsWith('/editmeta')) {
        return editBarrier.enter(() => ({ status: 500, body: {} }));
      }
      return editBarrier.enter(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { body: makeIssue() };
      });
    });
    expect(await editJiraIssue({ v: 1, instance: movedInstance, localRef: ref, fields: { title: 'New' } }, editHost.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'jira/entryMoved' } });
    expect(editBarrier.peakInFlight).toBe(2);
    expect(editHost.countOf('PUT /rest/api/3/issue/10001')).toBe(0);
    expect(editHost.countOf('GET /rest/api/3/myself')).toBe(0);
    expect(editHost.activeInFlight).toBe(0);

    // 2. transitionJiraIssue pre-read: slow entryMoved beats faster transitions 500, 0 POSTs, activeInFlight === 0.
    const transitionBarrier = createConcurrencyBarrier(2);
    const transitionHost = makeHost(async ({ pathname }) => {
      if (pathname.endsWith('/transitions')) {
        return transitionBarrier.enter(() => ({ status: 500, body: {} }));
      }
      return transitionBarrier.enter(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { body: makeIssue() };
      });
    });
    expect(await transitionJiraIssue({ v: 1, instance: movedInstance, localRef: ref, transitionId: '31' }, transitionHost.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'jira/entryMoved' } });
    expect(transitionBarrier.peakInFlight).toBe(2);
    expect(transitionHost.countOf('POST /rest/api/3/issue/10001/transitions')).toBe(0);
    expect(transitionHost.countOf('GET /rest/api/3/myself')).toBe(0);
    expect(transitionHost.activeInFlight).toBe(0);

    // 3. commentJiraIssue confirm: slow comment GET 503 beats faster issue 404 and myself 500, activeInFlight === 0.
    let commentPosted = false;
    const commentBarrier = createConcurrencyBarrier(3);
    const commentHost = makeHost(async ({ pathname, method }) => {
      if (method === 'POST') {
        commentPosted = true;
        return { status: 201, body: { id: '12000' } };
      }
      if (!commentPosted) return { body: makeIssue() };
      return commentBarrier.enter(async () => {
        if (pathname.endsWith('/comment/12000')) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { status: 503, body: {} };
        }
        if (pathname === '/rest/api/3/myself') return { status: 500, body: {} };
        return { status: 404, body: {} };
      });
    });
    expect(await commentJiraIssue({ entry: { v: 1, instance, localRef: ref }, body: 'Checked' }, commentHost.context))
      .toMatchObject({ kind: 'uncertain', failure: { code: 'jira/http503' } });
    expect(commentBarrier.peakInFlight).toBe(3);
    expect(commentHost.activeInFlight).toBe(0);

    // 4. createJiraIssue confirm: slow issue 404 beats faster myself 500, activeInFlight === 0.
    const createBarrier = createConcurrencyBarrier(2);
    const createHost = makeHost(async ({ pathname, method }) => {
      if (pathname.includes('/createmeta/')) {
        return {
          body: {
            fields: [
              { fieldId: 'summary', required: true, operations: ['set'] },
              { fieldId: 'project', required: true, operations: ['set'] },
              { fieldId: 'issuetype', required: true, operations: ['set'] },
            ],
            startAt: 0,
            maxResults: 50,
            total: 3,
          },
        };
      }
      if (method === 'POST') return { status: 201, body: { id: '10001', key: 'ABC-123' } };
      return createBarrier.enter(async () => {
        if (pathname === '/rest/api/3/myself') return { status: 500, body: {} };
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { status: 404, body: {} };
      });
    });
    expect(await createJiraIssue({ v: 1, instance, kindId: 'issue', fields: { title: 'Created' } }, createHost.context))
      .toMatchObject({ kind: 'uncertain', failure: { code: 'jira/http404' } });
    expect(createBarrier.peakInFlight).toBe(2);
    expect(createHost.activeInFlight).toBe(0);

    // 5. getJiraEntry: slow entryMoved beats faster myself/editmeta/transitions 500s, activeInFlight === 0;
    //    and optional capability 403/500s degrade gracefully when issue + myself succeed.
    const entryFailBarrier = createConcurrencyBarrier(4);
    const entryMovedHost = makeHost(async ({ pathname }) => entryFailBarrier.enter(async () => {
      if (pathname === '/rest/api/3/myself' || pathname.endsWith('/editmeta') || pathname.endsWith('/transitions')) {
        return { status: 500, body: {} };
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { body: makeIssue() };
    }));
    expect(await getJiraEntry({ v: 1, instance: movedInstance, localRef: ref }, entryMovedHost.context))
      .toMatchObject({ kind: 'unresolved', failure: { code: 'jira/entryMoved' } });
    expect(entryFailBarrier.peakInFlight).toBe(4);
    expect(entryMovedHost.activeInFlight).toBe(0);

    const partialCapsBarrier = createConcurrencyBarrier(4);
    const partialCapsHost = makeHost(async ({ pathname }) => partialCapsBarrier.enter(async () => {
      if (pathname.endsWith('/editmeta')) return { status: 403, body: {} };
      if (pathname.endsWith('/transitions')) return { status: 500, body: {} };
      if (pathname === '/rest/api/3/myself') return { body: { accountId: 'person-1' } };
      await new Promise((resolve) => setTimeout(resolve, 12));
      return { body: makeIssue() };
    }));
    expect(await getJiraEntry({ v: 1, instance, localRef: ref }, partialCapsHost.context)).toMatchObject({
      kind: 'present',
      snapshot: { taskCapabilities: { editFields: [], transitions: [] } },
    });
    expect(partialCapsBarrier.peakInFlight).toBe(4);
    expect(partialCapsHost.activeInFlight).toBe(0);

    // 6. Secondary-only failure when primary succeeds: editJiraIssue pre-read editmeta 500 settles issue and avoids PUT.
    const secondaryFailBarrier = createConcurrencyBarrier(2);
    const secondaryFailHost = makeHost(async ({ pathname }) => secondaryFailBarrier.enter(async () => {
      if (pathname.endsWith('/editmeta')) return { status: 500, body: {} };
      await new Promise((resolve) => setTimeout(resolve, 15));
      return { body: makeIssue() };
    }));
    expect(await editJiraIssue({ v: 1, instance, localRef: ref, fields: { title: 'New' } }, secondaryFailHost.context))
      .toMatchObject({ kind: 'failed', failure: { code: 'jira/http500' } });
    expect(secondaryFailBarrier.peakInFlight).toBe(2);
    expect(secondaryFailHost.countOf('PUT /rest/api/3/issue/10001')).toBe(0);
    expect(secondaryFailHost.activeInFlight).toBe(0);
  });

  it('handles pre-flight and mid-flight AbortSignal cancellation with zero post-abort requests and clean settlement', async () => {
    // 1. Pre-flight abort: 0 credential materializations and 0 HTTP requests across all write & entry handlers.
    const preAborted = new AbortController();
    preAborted.abort();
    const preAbortHost = makeHost(async () => {
      throw new Error('HTTP must not run when signal is pre-aborted');
    }, preAborted);

    const kit = await createPluginTestkit({
      manifest: JIRA_PLUGIN.manifest,
      module: { activate: JIRA_PLUGIN.activate, activateAccount },
      services: preAbortHost.context.services,
    });
    try {
      const editHandler = kit.registration('actions', JIRA_ACTIONS.edit);
      const transitionHandler = kit.registration('actions', JIRA_ACTIONS.transition);
      const commentHandler = kit.registration('actions', JIRA_ACTIONS.comment);
      const createHandler = kit.registration('actions', JIRA_ACTIONS.create);
      const getHandler = kit.registration('actions', JIRA_ACTIONS.get);
      if (!editHandler || !transitionHandler || !commentHandler || !createHandler || !getHandler) {
        throw new Error('Missing Jira Action registrations');
      }

      expect(await editHandler({ v: 1, instance, localRef: ref, fields: { title: 'Aborted' } }, preAbortHost.context))
        .toMatchObject({ kind: 'failed' });
      expect(await transitionHandler({ v: 1, instance, localRef: ref, transitionId: '31' }, preAbortHost.context))
        .toMatchObject({ kind: 'failed' });
      expect(await commentHandler({ entry: { v: 1, instance, localRef: ref }, body: 'Aborted' }, preAbortHost.context))
        .toMatchObject({ kind: 'failed' });
      expect(await createHandler({ v: 1, instance, kindId: 'issue', fields: { title: 'Aborted' } }, preAbortHost.context))
        .toMatchObject({ kind: 'failed' });
      expect(await getHandler({ v: 1, instance, localRef: ref }, preAbortHost.context))
        .toMatchObject({ kind: 'unresolved', localRef: ref });
      expect(preAbortHost.materializeCalls).toBe(0);
      expect(preAbortHost.totalHttpCalls).toBe(0);
    } finally {
      await kit.dispose();
    }

    // 2. Mid-flight abort during editJiraIssue overlapped pre-read (issue || editmeta).
    const editAbortController = new AbortController();
    const editAbortBarrier = createAbortBarrier(2, editAbortController);
    const editAbortHost = makeHost(async ({ pathname, method, signal }) => {
      if (method === 'GET' && (pathname.endsWith('/10001') || pathname.endsWith('/editmeta'))) {
        return editAbortBarrier.waitForAbort(signal);
      }
      throw new Error(`Unexpected post-abort request: ${method} ${pathname}`);
    }, editAbortController);
    expect(await editJiraIssue({ v: 1, instance, localRef: ref, fields: { title: 'Aborted' } }, editAbortHost.context))
      .toMatchObject({ kind: 'failed', failure: { class: 'transient', code: 'jira/cancelled' } });
    expect(editAbortBarrier.peakInFlight).toBe(2);
    expect(editAbortBarrier.abortedObservers).toBe(2);
    expect(editAbortHost.activeInFlight).toBe(0);
    expect(editAbortHost.postAbortRequests).toBe(0);
    expect(editAbortHost.countOf('PUT /rest/api/3/issue/10001')).toBe(0);

    // 3. Mid-flight abort during commentJiraIssue 3-way confirm wave (comment || issue || myself).
    let commentConfirming = false;
    const commentAbortController = new AbortController();
    const commentAbortBarrier = createAbortBarrier(3, commentAbortController);
    const commentAbortHost = makeHost(async ({ method, signal }) => {
      if (method === 'POST') {
        commentConfirming = true;
        return { status: 201, body: { id: '12000' } };
      }
      if (!commentConfirming) return { body: makeIssue() };
      return commentAbortBarrier.waitForAbort(signal);
    }, commentAbortController);
    expect(await commentJiraIssue({ entry: { v: 1, instance, localRef: ref }, body: 'Abort confirm' }, commentAbortHost.context))
      .toMatchObject({ kind: 'uncertain', failure: { class: 'transient', code: 'jira/cancelled' } });
    expect(commentAbortBarrier.peakInFlight).toBe(3);
    expect(commentAbortBarrier.abortedObservers).toBe(3);
    expect(commentAbortHost.activeInFlight).toBe(0);
    expect(commentAbortHost.postAbortRequests).toBe(0);

    // 4. Mid-flight abort during getJiraEntry 4-way wave (issue || myself || editmeta || transitions).
    const entryAbortController = new AbortController();
    const entryAbortBarrier = createAbortBarrier(4, entryAbortController);
    const entryAbortHost = makeHost(async ({ signal }) => entryAbortBarrier.waitForAbort(signal), entryAbortController);
    expect(await getJiraEntry({ v: 1, instance, localRef: ref }, entryAbortHost.context))
      .toMatchObject({ kind: 'unresolved', localRef: ref, failure: { class: 'transient', code: 'jira/cancelled' } });
    expect(entryAbortBarrier.peakInFlight).toBe(4);
    expect(entryAbortBarrier.abortedObservers).toBe(4);
    expect(entryAbortHost.activeInFlight).toBe(0);
    expect(entryAbortHost.postAbortRequests).toBe(0);
  });
});
