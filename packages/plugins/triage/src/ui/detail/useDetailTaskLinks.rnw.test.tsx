// @vitest-environment jsdom
import { act, cloneElement, type ReactElement } from 'react';
import { expect, it } from 'vitest';
import { Text, defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { bindTodoClaimV1, createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../internalTasks/identity.js';
import type { PluginUiDataClient } from '@happier-dev/plugin-sdk/ui';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';
import { parseTriageRouteSubPathV1 } from '../navigation/location.js';
import { TriageIssueWorkWithoutTracker } from './region.js';
import { useDetailTaskLinks } from './useDetailTaskLinks.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('links existing Tasks with their current version, opens them, refreshes from the Task pass and unlinks by address', async () => {
  const observation = createTriageSourceV1Fixture().detailInput.observation;
  const unrelated = { url: 'https://example.com/notes', title: 'Release notes' };
  const locator = { ...observation.locator, displayPath: 'acme/work#42', webUrl: 'https://github.com/acme/work/issues/42' };
  const first = { id: 'one', title: 'First Task', state: 'unstarted' as const, done: false, createdAt: 1, updatedAt: 1,
    links: [unrelated] };
  const second = { ...first, id: 'two', title: 'Second Task', state: 'completed' as const, done: true, links: [] };
  const shared = { ...first, title: 'Shared Task', ownerAccountId: 'other', access: 'view' as const, version: 12 };
  const scope = { serverId: 'home', accountId: 'viewer' };
  const rows = new Map<string, { value: unknown; version: number }>([
    ['todo.two', { value: second, version: 7 }],
    ['todo.one', { value: first, version: 3 }],
    ['todo.index', { value: { undoneOrder: ['one'], completedOrder: ['two'] }, version: 1 }],
  ]);
  const otherRows = new Map([
    ['todo.one', { value: { ...first, title: 'Other Account Task', links: [] }, version: 4 }],
  ]);
  let listReads = 0;
  let listFails = false;
  const port: AccountJsonKvCollectionPort = {
    async read(key) { return structuredClone(rows.get(key) ?? { value: null, version: -1 }); },
    async list(prefix) {
      listReads++;
      return [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, row]) => ({ key, ...structuredClone(row) }));
    },
    async mutate(mutations) {
      const errors = mutations.filter(mutation => mutation.version !== rows.get(mutation.key)?.version)
        .map(mutation => ({ key: mutation.key, ...rows.get(mutation.key)! }));
      if (errors.length > 0) return { success: false, errors };
      return { success: true, results: mutations.map(mutation => {
        const version = mutation.version + 1;
        rows.set(mutation.key, { value: structuredClone(mutation.value), version });
        return { key: mutation.key, version };
      }) };
    },
  };
  type ChangeListener = Parameters<PluginUiDataClient['watchAccountData']>[1];
  const changeListeners = new Set<ChangeListener>();
  const emitTaskChange = (taskId: string, ownerAccountId = scope.accountId) => {
    for (const listener of changeListeners) listener({ kind: 'internalTasks', accountId: scope.accountId,
      tasks: [{ taskId, ownerAccountId }] });
  };
  const dataClient: PluginUiDataClient = {
    accountKv: createTestkitAccountKv().kv,
    collection() { throw new Error('Unexpected collection'); },
    async openCollectionQuery() { throw new Error('Unexpected collection query'); },
    async watchAccountData(selection, listener) {
      expect(selection).toEqual({ kind: 'internalTasks' });
      changeListeners.add(listener);
      return { dispose() { changeListeners.delete(listener); } };
    },
  };
  const resource = (ownerAccountId: string, taskId: string, version: number, value: unknown, access: 'view' | 'owner') =>
    ({ ownerAccountId, taskId, version, encryptionMode: 'plain', encryptedDataKey: null, access,
      content: { t: 'plain', v: value } });
  const sharedResource = resource(shared.ownerAccountId, shared.id, shared.version, { ...first, title: shared.title }, shared.access);
  const runTask = (actionId: 'tasks.internal.list' | 'tasks.internal.read' | 'tasks.internal.edit', input: unknown,
    accountId: string, sharedAddress: boolean) => {
    const isViewer = accountId === scope.accountId;
    return executeInternalTaskAction({ actionId, input, scope: { ...scope, accountId },
      port: isViewer ? port : {
        async read(key) { return structuredClone(otherRows.get(key) ?? { value: null, version: -1 }); },
        async list() { throw new Error('Unexpected KV inventory'); },
        async mutate() { throw new Error('Unexpected write on second Account'); },
      },
      requireCurrent() {},
      resources: actionId === 'tasks.internal.list' || sharedAddress ? {
        accountId,
        requireCurrent() {},
        // The authorized Resource transport supplies readable Tasks and the view grant.
        async request({ method, path }) {
          if (path === '/v1/tasks') {
            listReads++;
            const owned = Array.from(isViewer ? rows : otherRows).flatMap(([key, row]) => key === 'todo.index'
              ? [] : [resource(accountId, key.slice('todo.'.length), row.version, row.value, 'owner')]);
            return { status: 200, body: { tasks: isViewer ? [...owned, sharedResource,
              resource('withheld-owner', 'withheld', 1, { title: 'Withheld title' }, 'view')] : owned } };
          }
          return method === 'PUT' ? { status: 404, body: { error: 'task_not_found' } } : { status: 200, body: sharedResource };
        },
        crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
          openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
      } : undefined,
      createId() { throw new Error('Linking cannot create Tasks'); },
    });
  };
  const makeAddress = (id: string, owner?: string) => ({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, owner) });
  const one = makeAddress(first.id);
  const two = makeAddress(second.id);
  const foreign = makeAddress(shared.id, shared.ownerAccountId);
  const opened: unknown[] = [];
  const writes: unknown[] = [];
  const issue = { ...observation, locator, workflowSubject: 'issue' as const };
  const pr = { ...observation, workflowSubject: 'pullRequest' as const };
  let entry: Parameters<typeof useDetailTaskLinks>[0]['entry'] = pr;
  let unavailableIssueRef: typeof observation.entryRef | undefined;
  let controls!: ReturnType<typeof useDetailTaskLinks>;
  const surface = defineUiSurface(() => {
    controls = useDetailTaskLinks({ entry, ...(unavailableIssueRef === undefined ? {} : { unavailableIssueRef }) });
    return null;
  });
  const adapter = createPluginUiRnwSemanticSurfaceAdapter();
  let mount!: Awaited<ReturnType<typeof adapter.mount>>;
  const mountFor = async (accountId: string) => {
    let kit!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
    await act(async () => {
      kit = await createPluginUiTestkit({
        identity: { instanceId: 'issue-task-links', mountNonce: 'issue-task-links' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: context => cloneElement(surface(context) as ReactElement<{ dataClient?: PluginUiDataClient }>, { dataClient }),
        surfaceContext: createSurfaceContextFixture({ accountScope: { ...scope, accountId } }),
        adapter: { mount: async input => (mount = await adapter.mount(input)) },
        handlers: {
          executeAction: async ({ action, input }) => {
            const sharedAddress = typeof input === 'object' && input !== null && 'ownerAccountId' in input
              && input.ownerAccountId === shared.ownerAccountId;
            if (action === 'tasks.internal.list' && listFails) throw new TypeError('Failed to fetch');
            if (action === 'tasks.internal.list' || action === 'tasks.internal.read') return runTask(action, input, accountId, sharedAddress);
            if (action === 'tasks.internal.edit') {
              writes.push(input);
              const result = await runTask(action, input, accountId, sharedAddress);
              if (result.status === 'applied') emitTaskChange(first.id);
              return result;
            }
            throw new Error(`Unexpected Action ${action}`);
          },
          openSurface: ({ view, subPath }) => { opened.push([view, parseTriageRouteSubPathV1(subPath).selection]); },
        },
      });
    });
    return kit;
  };
  let kit = await mountFor(scope.accountId);
  try {
    expect(listReads).toBe(0);
    expect(controls.tasks).toEqual([]);
    expect(controls.ownTasks).toBeNull();
    expect(controls.fixBlock).toBeNull();
    entry = issue;
    await act(async () => { await mount.update(kit.context); });
    expect(listReads).toBe(1);
    expect(controls.ownTasks).toEqual([]);
    expect(controls.choices).toMatchObject([
      { address: one, title: first.title, state: first.state, linked: false },
      { address: two, title: second.title, state: second.state, linked: false },
    ]);

    await act(async () => { await controls.link(one); });
    expect(listReads).toBe(2);
    expect(writes).toEqual([{ taskId: 'one', expectedVersion: 3, fields: {
      links: [unrelated, { url: locator.webUrl, title: locator.displayPath }],
    } }]);
    expect(controls.choices[0]).toMatchObject({ address: one, linked: true });
    await act(async () => { await controls.link(one); });
    expect(writes).toHaveLength(1);
    expect(listReads).toBe(2);

    // A later read that fails keeps the known link and says so, until a retry answers.
    listFails = true;
    await act(async () => { emitTaskChange(first.id); });
    expect(controls).toMatchObject({ readFailed: true, known: true, tasks: [{ address: one }] });
    listFails = false;
    await act(async () => { controls.retryRead(); });
    expect(controls).toMatchObject({ readFailed: false, known: true, tasks: [{ address: one }] });
    listReads = 2;

    // Another writer renamed a readable Task and linked it to this issue.
    sharedResource.content.v = { ...first, title: 'Shared Task renamed', links: [{ url: locator.webUrl }] };
    await act(async () => { emitTaskChange(shared.id, shared.ownerAccountId); });
    expect(listReads).toBe(3);
    // Each carries what the Task list reads its state from.
    const facts = { state: first.state, readiness: { ready: true } };
    const linked = [
      { address: one, title: first.title, state: first.state, facts },
      { address: foreign, title: 'Shared Task renamed', state: first.state, facts },
    ];
    expect(controls.tasks).toMatchObject(linked);
    expect(controls.choices.map(task => task.address)).toEqual([one, two]);
    await act(async () => { await controls.openTask(one); });
    expect(opened).toEqual([[TRIAGE_TASK_DETAIL_DESTINATION_V1, one]]);

    await act(async () => { await kit.dispose(); });
    kit = await mountFor('second-account');
    expect(controls.tasks).toEqual([]);
    expect(controls.choices).toMatchObject([{ address: one, title: 'Other Account Task', state: first.state, linked: false }]);

    await act(async () => { await kit.dispose(); });
    kit = await mountFor(scope.accountId);
    expect(controls.tasks).toMatchObject(linked);

    // Removing a readable shared link still requires edit access.
    await act(async () => { await controls.unlink(foreign); });
    expect(controls.failure).toMatchObject({ status: 'refused', reason: 'task_not_found' });
    expect(writes.at(-1)).toMatchObject({ taskId: 'one', ownerAccountId: 'other', expectedVersion: 12 });
    await act(async () => { await controls.unlink(one); });
    expect(writes.at(-1)).toEqual({ taskId: 'one', expectedVersion: 4, fields: { links: [unrelated] } });
    expect(controls.tasks).toMatchObject([linked[1]]);
    expect([...rows.keys()].filter(key => key !== 'todo.index')).toHaveLength(2);

    entry = { ...issue, locator: { ...locator, webUrl: undefined } };
    await act(async () => { await mount.update(kit.context); });
    const priorWrites = writes.length;
    await act(async () => { await controls.link(one); });
    expect(controls.failure).toEqual({ status: 'refused', reason: 'issueAddressMissing' });
    expect(writes).toHaveLength(priorWrites);

    sharedResource.content.v = { ...first, title: 'Shared work without tracker access', about: issue.entryRef };
    entry = null;
    unavailableIssueRef = issue.entryRef;
    await act(async () => { await mount.update(kit.context); });
    expect(controls.tasks).toMatchObject([{ address: foreign, title: 'Shared work without tracker access' }]);
    expect(controls.choices).toEqual([]);

    unavailableIssueRef = undefined;
    const errorRef = { ...issue.entryRef, kindId: 'error-issue' };
    const binding = { sessionId: 'worker', runId: 'fix-run' };
    rows.set('todo.fix', { version: 5, value: bindTodoClaimV1(createTodoItemV1({
      id: 'fix', title: 'The error Task', about: errorRef,
    }, 1), binding, 2) });
    const beforeErrorRead = listReads;
    entry = { ...issue, locator: { ...locator, webUrl: undefined }, entryRef: errorRef, workflowSubject: 'errorIssue' };
    await act(async () => { await mount.update(kit.context); });
    expect(listReads).toBe(beforeErrorRead + 1);
    expect(changeListeners.size).toBe(1);
    expect(controls).toMatchObject({
      known: true, tasks: [], ownTasks: [{ address: makeAddress('fix'), claim: { attemptBinding: binding, claimedAt: 2 } }],
      fixBlock: { reason: 'task_claimed' },
    });

    expect(controls.issueEndings).toEqual([{ completed: false }]);
    listFails = true;
    await act(async () => { emitTaskChange('fix'); });
    expect(controls).toMatchObject({ readFailed: true, known: true, fixBlock: null, issueEndings: [],
      ownTasks: [{ address: makeAddress('fix') }] });
  } finally {
    await act(async () => { await kit.dispose(); });
  }
});

it.each([2, 20])('uses one authorized list per linked pull request with %i Tasks', async size => {
  const observation = createTriageSourceV1Fixture().detailInput.observation;
  const scope = { serverId: 'home', accountId: 'viewer' };
  const prUrl = 'https://github.com/acme/work/pull/42';
  const otherUrl = 'https://github.com/acme/work/pull/43';
  const withheldUrl = 'https://github.com/acme/work/pull/44';
  const returnedBy = { sessionId: 'worker' };
  const headSha = 'a'.repeat(40);
  const todos = Array.from({ length: size }, (_, index) => {
    const id = `task-${index}`;
    const task = { id, ownerAccountId: 'task-owner', title: 'Work', done: false, state: 'ready_for_review', createdAt: 1, updatedAt: 200, version: 3 };
    if (index >= 2) return task;
    return { ...task, lastReturned: { by: returnedBy, version: 3 }, report: index === 0 ? 'Matching report.' : 'Other report.',
      handoff: { taskId: id, kind: 'mark_completed_on_merge', returnVersion: 3, attempt: returnedBy,
        prRef: { url: index === 0 ? prUrl : otherUrl, headSha } } };
  });
  const list = InternalTaskListOutputSchema.parse({
    status: 'ok', scope, undoneOrder: [], completedOrder: [], todos,
    unavailableTasks: [{ ownerAccountId: 'other', taskId: 'withheld', error: 'task_content_unavailable',
      reason: 'resource_encryption_material_unavailable' }],
  });
  const pullRequest = (url: string, entryId: string) => ({
    entryRef: { ...observation.entryRef, kindId: 'pull-request', entryId },
    locator: { ...observation.locator, webUrl: url },
    workflowSubject: 'pullRequest' as const,
  });
  let entry = pullRequest(prUrl, '42');
  let hasLinkedSession = false;
  let controls!: ReturnType<typeof useDetailTaskLinks>;
  const surface = defineUiSurface(() => {
    const input = { entry, hasLinkedSession };
    controls = useDetailTaskLinks(input);
    return null;
  });
  let listCalls = 0;
  const adapter = createPluginUiRnwSemanticSurfaceAdapter();
  let mount!: Awaited<ReturnType<typeof adapter.mount>>;
  let kit!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    kit = await createPluginUiTestkit({
      identity: { instanceId: 'pr-task-links', mountNonce: 'pr-task-links' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
      adapter: { mount: async input => (mount = await adapter.mount(input)) },
      handlers: {
        executeAction: async ({ action, input }) => {
          expect(action).toBe('tasks.internal.list');
          expect(input).toEqual({});
          listCalls++;
          return list;
        },
      },
    });
  });
  const update = () => act(async () => { await mount.update(kit.context); });
  try {
    expect(listCalls).toBe(0);
    expect(controls.returns).toEqual([]);
    hasLinkedSession = true;
    await update();
    expect(listCalls).toBe(1);
    expect(controls.returns).toEqual([{
      task: { ownerAccountId: 'task-owner', taskId: 'task-0' },
      pullRequest: { url: prUrl, headSha }, sessionId: 'worker', at: 200, report: 'Matching report.',
    }]);
    expect(controls.choices).toEqual([]);
    await update();
    expect(listCalls).toBe(1);

    entry = pullRequest(withheldUrl, '44');
    await update();
    expect(listCalls).toBe(2);
    expect(controls.returns).toEqual([]);

    hasLinkedSession = false;
    await update();
    expect(listCalls).toBe(2);
    expect(controls.returns).toEqual([]);
  } finally {
    await act(async () => { await kit.dispose(); });
  }
});

it('switches the authorized work and result together when the issue cannot be opened', async () => {
  const { entryRef } = createTriageSourceV1Fixture().detailInput.observation;
  const scope = { serverId: 'home', accountId: 'viewer' };
  const shared = { done: true, state: 'completed', createdAt: 1, updatedAt: 2, version: 3, ownerAccountId: 'owner', access: 'view' };
  const list = InternalTaskListOutputSchema.parse({
    status: 'ok', scope, undoneOrder: [], completedOrder: [], unavailableTasks: [],
    todos: [
      { ...shared, id: 'alpha', title: 'Packing job', group: true },
      { ...shared, id: 'beta', title: 'Labels job', group: true },
      { ...shared, id: 'pack', parentId: 'alpha', title: 'Pack the order', about: entryRef,
        lastReturned: { by: { sessionId: 'packer' }, version: 3 }, report: 'The order is packed.' },
      { ...shared, id: 'label', parentId: 'beta', title: 'Label the order', about: entryRef,
        lastReturned: { by: { sessionId: 'labeler' }, version: 3 }, report: 'The order is labeled.' },
    ],
  });
  const opened: unknown[] = [];
  let kit!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    kit = await createPluginUiTestkit({
      identity: { instanceId: 'shared-task-work', mountNonce: 'shared-task-work' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageIssueWorkWithoutTracker
        entryRef={entryRef} fallback={<Text>Tracker refused</Text>} />),
      surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        executeAction: ({ action }) => {
          expect(action).toBe('tasks.internal.list');
          return list;
        },
        openSurface: ({ subPath }) => { opened.push(parseTriageRouteSubPathV1(subPath).selection); },
      },
    });
  });
  try {
    expect(document.body.textContent).toContain("You can’t open this in its tracker");
    expect(document.body.textContent).toContain('The order is packed.');
    await act(async () => { await kit.press(await kit.getByRole('button', { name: 'Choose a job' })); });
    await act(async () => { await kit.press(await kit.getByRole('menuitem', { name: 'Labels job · Label the order' })); });
    expect(document.body.textContent).toContain('The order is labeled.');
    expect(document.body.textContent).not.toContain('The order is packed.');
    await act(async () => { await kit.press(await kit.getByRole('button', { name: 'Open the Task' })); });
    expect(opened).toMatchObject([{ entryId: 'label' }]);
  } finally {
    await act(async () => { await kit.dispose(); });
  }
});
