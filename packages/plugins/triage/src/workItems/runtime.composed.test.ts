import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../../../scm-github/src/observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1, GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../scm-github/src/triage/contribution.js';
import { buildGithubTriageAccountDraft } from '../../../scm-github/src/triage/configuration.js';
import { getGithubTriageEntry } from '../../../scm-github/src/triage/operations.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from '../../../scm-github/src/triage/testkit/githubTriage.test-support.js';
import {
    GITHUB_FIXTURE_OWNER, GITHUB_FIXTURE_REPOSITORY, GITHUB_FIXTURE_REPOSITORY_ID,
    GITHUB_ISSUE_RESPONSE, GITHUB_REPOSITORY_RESPONSE,
} from '../../../scm-github/src/triage/__fixtures__/githubResponses.js';

import { randomBytes } from 'node:crypto';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { PluginWorkItemsFindLinkedRequestV1Schema, PluginWorkItemsResolveResultV1Schema } from '@happier-dev/protocol/plugins/contributions/workItems';
import { applyTodoSessionLinkV1, createTodoItemV1, resolveTodoSessionLinkInputV1, selectTodoStatusSessionsV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import type { TaskResourceV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { describe, expect, it } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginError, type PluginAccountApi, type PluginServices } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { InternalTaskActionIdSchema, InternalTaskCreateOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, executeInternalTaskReorder, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { buildTriageEntryRouteSegmentV1, TriageSourceDescriptorV1Schema } from '@happier-dev/triage-protocol/v1';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../manifest.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer } from '../corpus/testkit/observations.test-support.js';
import { createTestkitEntrySessionLinkWriter, testkitConfiguredInstance, testkitReadOnlySourceSnapshot } from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { internalTaskRef } from '../internalTasks/source.js';
import { administerConfiguredSourceInstance, removeConfiguredSourceInstance } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../internalTasks/configuration.js';
import { findLinkedTriageWorkItems, resolveTriageWorkItems, TRIAGE_WORK_ITEMS_TRANSITION_ACTION_LOCAL_ID_V1 } from './runtime.js';

describe('internal task Work Items batch', () => {
    it.each(['saved plan', 'single creates'] as const)('uses the stored phase and piece order from %s, then honors a fresh reorder', async kind => {
        const scope = { serverId: 'home', accountId: 'account' };
        const lead = 'lead';
        const outside = testkitEntryRef();
        const rows = new Map<string, { value: unknown; version: number }>();
        const port: AccountJsonKvCollectionPort = {
            read: async key => rows.get(key) ?? { value: null, version: -1 },
            list: async prefix => [...rows].reverse().flatMap(([key, row]) => key.startsWith(prefix) ? [{ key, ...row }] : []),
            mutate: async mutations => ({
                success: true,
                results: mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { value, version: version + 1 });
                    return { key, version: version + 1 };
                }),
            }),
        };
        let nextId = 0;
        const execute = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown) =>
            executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => `task-${++nextId}` });
        let firstPhase: string;
        let secondPhase: string;
        let firstPiece: string;
        let secondPiece: string;
        let lastPiece: string;
        if (kind === 'saved plan') {
            const saved = InternalTaskCreateOutputSchema.parse(await execute('tasks.internal.create', { plan: {
                source: { kind: 'session_work', id: 'authored-order' }, sessionId: lead, title: 'Release',
                milestones: [{ id: 'build', title: 'Build' }, { id: 'ship', title: 'Ship' }],
                tasks: [
                    { id: 'compile', title: 'Compile', milestoneId: 'build', about: outside },
                    { id: 'test', title: 'Test', milestoneId: 'build' },
                    { id: 'publish', title: 'Publish', milestoneId: 'ship' },
                ],
            } }));
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const phase = (id: string) => saved.phases!.find(({ milestoneId }) => milestoneId === id)!.taskId;
            const piece = (id: string) => saved.tasks.find(({ planTaskId }) => planTaskId === id)!.taskId;
            [firstPhase, secondPhase] = [phase('build'), phase('ship')];
            [firstPiece, secondPiece, lastPiece] = [piece('compile'), piece('test'), piece('publish')];
        } else {
            const create = async (title: string, parentId?: string) => {
                const result = InternalTaskCreateOutputSchema.parse(await execute('tasks.internal.create', {
                    fields: { title, ...(parentId === undefined ? {} : { parentId }) },
                }));
                if (result.status !== 'applied') throw new Error(JSON.stringify(result));
                return result.todo.id;
            };
            firstPhase = await create('Build');
            secondPhase = await create('Ship');
            firstPiece = await create('Compile', firstPhase);
            secondPiece = await create('Test', firstPhase);
            lastPiece = await create('Publish', secondPhase);
        }
        // Some parts already have helpers; the saved plan's other parts come only from the lead's membership.
        for (const taskId of kind === 'saved plan' ? [lastPiece, secondPiece] : [lastPiece, secondPiece, firstPiece]) {
            const key = `todo.${taskId}`;
            await applyTodoSessionLinkV1(resolveTodoSessionLinkInputV1({ taskId, session: { sessionId: lead } }, scope), {
                read: () => port.read(key),
                compareAndSet: async (value, version) => {
                    const result = await port.mutate([{ key, value, version }]);
                    if (!result.success) throw new Error('test task link could not be written');
                    return { success: true, version: result.results[0]!.version };
                },
            }, { requireCurrent() {} });
        }
        const { kit, onInvoke, invoke } = await createWorkItemsTestkit({
            execute: (id: string, input: unknown) => execute(InternalTaskActionIdSchema.parse(id), input),
        } as unknown as PluginServices['actions']);
        const request = { serverId: scope.serverId, sessionIds: [lead], includeNativeTaskFacts: true as const };
        try {
            onInvoke(async context => {
                const readWork = async (readContext: PluginAccountActionContext) => {
                    const { itemIds } = await findLinkedTriageWorkItems(request, readContext);
                    const resolved = await resolveTriageWorkItems({ ...request, itemIds }, readContext);
                    return itemIds.flatMap(id => {
                        const item = resolved[id];
                        if (kind === 'saved plan' && item?.task?.address.taskId === firstPiece) {
                            expect(item.task.sourceItemId).toBe(buildTriageEntryRouteSegmentV1(outside));
                        }
                        return item?.task && !item.task.group ? [[item.task.parent?.title, item.title]] : [];
                    });
                };
                expect(await readWork(context)).toEqual([['Build', 'Compile'], ['Build', 'Test'], ['Ship', 'Publish']]);
                const reorder = (sourceId: string, anchorId: string) => executeInternalTaskReorder({
                    input: { scope, sourceId, position: { anchorId, placement: 'before' } }, scope, port, requireCurrent() {},
                });
                await expect(reorder(secondPhase, firstPhase)).resolves.toEqual({ status: 'applied' });
                await expect(reorder(secondPiece, firstPiece)).resolves.toEqual({ status: 'applied' });
                expect(await readWork({ ...context })).toEqual([['Ship', 'Publish'], ['Build', 'Test'], ['Build', 'Compile']]);
                const worker = { sessionId: 'worker' };
                const change = (taskId: string, state: string, claim?: object) => executeInternalTaskAction({
                    actionId: 'tasks.internal.transition', scope, port, requireCurrent() {}, createId: () => 'unused',
                    claimant: claim === undefined ? undefined : worker,
                    input: { taskId, expectedVersion: rows.get(`todo.${taskId}`)!.version, state, claim },
                });
                await expect(change(firstPiece, 'started', { kind: 'take' })).resolves.toMatchObject({ status: 'applied' });
                const returned = await change(firstPiece, 'ready_for_review', { kind: 'result' });
                if (returned.status !== 'applied' || !('todo' in returned)) throw new Error('Expected a returned Task');
                const completed = await change(secondPiece, 'completed');
                if (completed.status !== 'applied' || !('todo' in completed)) throw new Error('Expected a completed Task');
                const readTasks = async () => {
                    const load = { ...context };
                    const { itemIds } = await findLinkedTriageWorkItems(request, load);
                    const resolved = PluginWorkItemsResolveResultV1Schema.parse(
                        await resolveTriageWorkItems({ ...request, itemIds }, load));
                    return Object.values(resolved).flatMap(item => item?.task ?? []);
                };
                const finished = await readTasks();
                expect(finished.find(task => task.address.taskId === firstPiece)?.finishedAtMs).toBe(returned.todo.updatedAt);
                expect(finished.find(task => task.address.taskId === secondPiece)?.finishedAtMs).toBe(completed.todo.completedAt);
                await expect(change(firstPiece, 'unstarted')).resolves.toMatchObject({ status: 'applied' });
                await expect(change(firstPiece, 'started', { kind: 'take' })).resolves.toMatchObject({ status: 'applied' });
                expect((await readTasks()).find(task => task.address.taskId === firstPiece)).not.toHaveProperty('finishedAtMs');
            });
            await invoke();
        } finally { await kit.dispose(); }
    });

    it('shares one Task inventory across discovery and resolution, including saved work before and after transfer', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const source = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.source;
        // The existing Board census observed 57 singleton task reads. Include
        // unrelated tasks so per-entry inventory reopening is visible in cost.
        const todos = Array.from({ length: 1_000 }, (_, index) => ({
            id: `task-${index}`, title: `Task ${index}`, done: false, createdAt: index, updatedAt: 100,
            ...(index === 0 ? { parentId: 'task-1' } : {}),
            ...(index === 1 ? { state: 'started', claimedAt: 5, attemptBinding: { sessionId: 'current' },
                settledClaim: { attempt: { sessionId: 'session', runId: 'previous-run' } } } : {}),
            ...(index === 2 ? { state: 'ready_for_review', assignee: { kind: 'session', sessionId: 'session' },
                runLink: { sessionId: 'session', runId: 'returned-run' },
                results: [{ artifactId: 'sale-page', bodyVersion: 3 }],
                settledClaim: { attempt: { sessionId: 'session', runId: 'returned-run' }, expectedVersion: 0 } } : {}),
            ...(index === 3 ? { state: 'completed', done: true, results: [{ artifactId: 'price-list', bodyVersion: 1 }],
                settledClaim: { attempt: { sessionId: 'unrelated' }, expectedVersion: 0 },
                returnAcceptances: [{ returnVersion: 1, attempt: { sessionId: 'unrelated' }, acceptedBy: { kind: 'person', accountId: 'account' } }] } : {}),
            linkedSessions: index === 2 ? {} : { session: { title: 'Current work', linkedAt: 3, session: { ...scope, sessionId: index < 3 ? 'session' : 'unrelated' } },
                foreign: { title: 'Other Home', linkedAt: 4, session: { ...scope, serverId: 'other-home', sessionId: 'foreign' } } },
        }));
        const rows = new Map<string, { value: unknown; version: number }>(todos.map(todo => [`todo.${todo.id}`, { value: todo, version: 1 }]));
        let inventories = 0, bodiesOpened = 0, exactReads = 0, transitions = 0;
        const port: AccountJsonKvCollectionPort = {
            read: async key => { if (key.startsWith('todo.') && key !== 'todo.index') exactReads++;
                return structuredClone(rows.get(key) ?? { value: null, version: -1 }); },
            list: async prefix => {
                inventories++;
                const selected = [...rows].filter(([key]) => key.startsWith(prefix));
                bodiesOpened += selected.length;
                return selected.map(([key, row]) => ({ key, ...structuredClone(row) }));
            },
            mutate: async mutations => {
                const results = mutations.map(({ key, value, version }) => {
                    expect(key).toMatch(/^todo\.(task-0$|index$|plan-)/);
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { value: structuredClone(value), version: version + 1 });
                    return { key, version: version + 1 };
                });
                return { success: true, results };
            },
        };
        // Replace only the host Action transport and Account persistence. Real
        // task semantics, source registration, admission and qualification run.
        const actions = { execute: async (id: string, input: unknown) => {
            if (id === 'tasks.internal.transition') transitions++;
            return executeInternalTaskAction({
                actionId: InternalTaskActionIdSchema.parse(id), input, scope, port, requireCurrent: () => {}, createId: () => 'unused',
            });
        } } as unknown as PluginServices['actions'];
        const { kit, onInvoke, invoke } = await createWorkItemsTestkit(actions);
        const [acceptedId, ...itemIds] = [todos[3]!, ...todos.slice(0, 3)].map(todo => buildTriageEntryRouteSegmentV1({ source,
            kindId: 'task', collisionScope: 'personal', entryId: todo.id }));
        try {
            onInvoke(async context => {
                const sessionIds = ['session', ...Array.from({ length: 59 }, (_, index) => `empty-${index}`)];
                const linked = await findLinkedTriageWorkItems({ serverId: scope.serverId, sessionIds }, context);
                expect(linked).toEqual({ itemIds, complete: true });
                expect({ inventories, bodiesOpened, exactReads }).toEqual({ inventories: 1, bodiesOpened: 1_000, exactReads: 0 });
                const first = await resolveTriageWorkItems({ serverId: scope.serverId, itemIds: [...itemIds, acceptedId!], includeNativeTaskFacts: true }, context);
                expect(itemIds.map(id => first[id]?.title)).toEqual(['Task 0', 'Task 1', 'Task 2']);
                expect(first[itemIds[0]!]!.parentItemId).toBe(itemIds[1]);
                // The state a Task is already in isn't offered; every other one is.
                expect(first[itemIds[0]!]!.categoryLabel).toBe('To do');
                expect(first[itemIds[0]!]!.transitions?.map(({ label }) => label)).toEqual(['Backlog', 'In progress', 'Ready for review', 'Done', 'Canceled']);
                expect(first[itemIds[0]!]!.linkedSessions).toEqual([{ serverId: scope.serverId, sessionId: 'session' }]);
                expect(first[itemIds[1]!]!).toMatchObject({
                    task: { claim: { sessionId: 'current' } },
                    linkedSessions: [{ serverId: scope.serverId, sessionId: 'session' }, { serverId: scope.serverId, sessionId: 'current' }],
                });
                expect({ inventories, bodiesOpened, exactReads }).toEqual({ inventories: 1, bodiesOpened: 1_000, exactReads: 0 });
                expect(first[itemIds[1]!]!.task?.hasEarlierWork).toBe(true);
                expect(first[itemIds[1]!]!.task).toMatchObject({
                    steps: { completed: 0, total: 1, children: [{ ownerAccountId: 'account', taskId: 'task-0' }] },
                });
                expect(first[itemIds[1]!]!.task).not.toHaveProperty('returnedBy');
                expect(first[itemIds[2]!]!).toMatchObject({ linkedSessions: [],
                    task: { assigneeSessionId: 'session', hasEarlierWork: true,
                        returnedBy: { sessionId: 'session', runId: 'returned-run' }, version: 1, returnToAccept: 1,
                        returned: { results: [{ artifactId: 'sale-page', bodyVersion: 3 }] } } });
                // Which results a return holds stays known once it is accepted, with who accepted it.
                expect(first[acceptedId!]!.task).toMatchObject({ returned: { results: [{ artifactId: 'price-list', bodyVersion: 1 }],
                    acceptedBy: { kind: 'person', accountId: 'account' } } });
                expect(first[acceptedId!]!.task).not.toHaveProperty('returnToAccept');
                expect(first[itemIds[1]!]!.task).not.toHaveProperty('returnToAccept');
                rows.set('todo.task-0', { value: { ...todos[0]!, title: 'Updated task', linkedSessions: {} }, version: 2 });
                const { claimedAt: _activeAt, attemptBinding: _attempt, ...former } = todos[1]!;
                rows.set('todo.task-1', { value: { ...former, state: 'ready_for_review',
                    settledClaim: { attempt: { sessionId: 'current' } },
                }, version: 2 });
                // A refresh creates a new surface-load context, as the Board host does.
                const second = PluginWorkItemsResolveResultV1Schema.parse(
                    await resolveTriageWorkItems({ serverId: scope.serverId, itemIds }, { ...context }),
                );
                expect(second[itemIds[0]!]!).toMatchObject({ title: 'Updated task', linkedSessions: [] });
                expect(second[itemIds[1]!]!.task).toMatchObject({
                    hasEarlierWork: true,
                });
                expect(second[itemIds[1]!]!.task?.claim).toBeUndefined();
                expect(second[itemIds[1]!]!.linkedSessions).toEqual([
                    { serverId: scope.serverId, sessionId: 'session' }, { serverId: scope.serverId, sessionId: 'current' },
                ]);
                expect({ inventories, bodiesOpened, exactReads }).toEqual({ inventories: 2, bodiesOpened: 2_000, exactReads: 0 });
            });
            await invoke();

            expect(transitions).toBe(0);
            const beforeTransition = { inventories, bodiesOpened };
            const input = { serverId: scope.serverId, itemId: itemIds[0]!, transitionId: 'completed' };
            await expect(kit.invokeAction(TRIAGE_WORK_ITEMS_TRANSITION_ACTION_LOCAL_ID_V1, input, { surface: 'ui' }))
                .resolves.toMatchObject({ kind: 'applied', observation: { localRef: { entryId: 'task-0' },
                    snapshot: { state: { completionReason: 'completed' } } } });
            expect({ inventories, bodiesOpened }).toEqual(beforeTransition);
            expect(transitions).toBe(1);
            expect(rows.get('todo.task-0')).toMatchObject({ version: 3, value: { state: 'completed' } });

            await expect(kit.invokeAction(TRIAGE_WORK_ITEMS_TRANSITION_ACTION_LOCAL_ID_V1,
                { ...input, transitionId: 'unknown-state' }, { surface: 'ui' }))
                .rejects.toMatchObject({ data: { code: 'unsupportedTransition', effectAttempted: false } });
            expect({ inventories, bodiesOpened }).toEqual(beforeTransition);
            expect(transitions).toBe(1);

            const executeTask = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown) =>
                executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused' });
            const saved = InternalTaskCreateOutputSchema.parse(await executeTask('tasks.internal.create', { plan: {
                source: { kind: 'session_work', id: 'authored-work' }, sessionId: 'original-lead', title: 'Saved work',
                tasks: [{ id: 'one', title: 'First task', blockedBy: [] }, { id: 'two', title: 'Second task', blockedBy: ['one'] }],
            } }));
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error('Expected the saved job');
            const rootId = saved.jobTaskId;
            const toItemId = (id: string) => buildTriageEntryRouteSegmentV1({
                source, kindId: 'task', collisionScope: 'personal', entryId: id,
            });
            const itemId = toItemId(rootId);
            const jobItemIds = new Set([itemId, ...saved.tasks.map(({ taskId }) => toItemId(taskId))]);
            const revision = rows.get(`todo.${rootId}`)!.version;
            onInvoke(async context => {
                const original = { serverId: scope.serverId, sessionIds: ['original-lead'] };
                const forSessionWork = { ...original, includeNativeTaskFacts: true as const };
                const before = { inventories, exactReads };
                expect(await findLinkedTriageWorkItems(original, context)).toEqual({ itemIds: [], complete: true });
                const beforeTransfer = await findLinkedTriageWorkItems(forSessionWork, context);
                expect(beforeTransfer.complete).toBe(true);
                expect(new Set(beforeTransfer.itemIds)).toEqual(jobItemIds);
                const resolved = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({
                    serverId: scope.serverId, itemIds: [itemId], includeNativeTaskFacts: true,
                }, context));
                expect(resolved[itemId]).toMatchObject({ title: 'Saved work', linkedSessions: [], task: {
                    address: { ownerAccountId: scope.accountId, taskId: rootId },
                    savedTaskHandover: { leadSessionId: 'original-lead', expectedVersion: revision },
                } });
                expect({ inventories, exactReads }).toEqual({ ...before, inventories: before.inventories + 1 });

                await expect(executeTask('tasks.internal.edit', {
                    ownerAccountId: scope.accountId, taskId: rootId, expectedVersion: revision, expectedLeadSessionId: 'original-lead',
                    fields: { assignee: { kind: 'session', sessionId: 'new-lead' } },
                })).resolves.toMatchObject({ status: 'applied' });
                const refreshed = { ...context };
                const destination = { ...forSessionWork, sessionIds: ['new-lead'] };
                expect((await findLinkedTriageWorkItems(forSessionWork, refreshed)).itemIds).toEqual([]);
                const afterTransfer = await findLinkedTriageWorkItems(destination, refreshed);
                expect(afterTransfer.complete).toBe(true);
                expect(new Set(afterTransfer.itemIds)).toEqual(jobItemIds);
                const moved = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({
                    serverId: scope.serverId, itemIds: [itemId], includeNativeTaskFacts: true,
                }, refreshed));
                const movedJob = moved[itemId];
                expect(movedJob?.task).toMatchObject({ savedTaskHandover: {
                    leadSessionId: 'new-lead', expectedVersion: revision + 1,
                } });
                const key = `todo.${rootId}`;
                await applyTodoSessionLinkV1({ scope, taskId: rootId, session: { ...scope, sessionId: 'original-lead' } }, {
                    read: () => port.read(key),
                    compareAndSet: async (value, version) => {
                        const current = await port.read(key);
                        if (current.version !== version) return { success: false, ...current };
                        rows.set(key, { value, version: version + 1 });
                        return { success: true, version: version + 1 };
                    },
                }, { requireCurrent() {} });
                // The normal Board read still sees the link, but status follows the edited lead.
                const withFormerLink = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({
                    serverId: scope.serverId, itemIds: [itemId],
                }, { ...context }))[itemId];
                expect(withFormerLink?.linkedSessions).toEqual([{ serverId: scope.serverId, sessionId: 'original-lead' }]);
                const facts = withFormerLink?.task;
                expect(selectTodoStatusSessionsV1(facts?.claim?.sessionId,
                    () => withFormerLink?.linkedSessions.map(({ sessionId }) => sessionId) ?? [],
                    facts?.hasEarlierWork, facts?.savedJobLeadSessionId)).toEqual(['new-lead']);
            });
            await invoke();
        } finally { await kit.dispose(); }
    });
    it.each([
        { encryptionMode: 'plain', size: 6 },
        { encryptionMode: 'e2ee', size: 6 },
        { encryptionMode: 'plain', size: 240 },
    ] as const)('opens a $size-piece $encryptionMode job in one read and hides the parent from a child-only recipient', async ({ encryptionMode, size }) => {
        const ownerAccountId = 'owner';
        const lead = 'lead';
        const scope = { serverId: 'home', accountId: ownerAccountId };
        const workSpendingLimit = { amount: '100', unit: 'total_tokens', basis: 'tokens', response: 'pause', period: { kind: 'job' } } as const;
        const hold = { at: 5, by: { kind: 'person' as const, accountId: ownerAccountId }, reason: 'Existing hold' };
        const spending = { workSpendingLimit, workSpendingLimitReachedAt: 4, hold };
        const root = { ...createTodoItemV1({ id: 'job', title: 'Private job', group: true }, 1), createdBy: ownerAccountId, ...spending, workSpendingAllowedAmount: 120,
            planOrigin: { sessionId: lead, source: { kind: 'session', id: lead }, digest: 'plan' } };
        const phase = createTodoItemV1({ id: 'phase', title: 'Private phase', parentId: root.id, group: true }, 1);
        const kids = Array.from({ length: size }, (_, i) => ({
            ...createTodoItemV1({ id: `piece-${i}`, title: `Piece ${i}`, parentId: i < 2 ? root.id : phase.id }, 1),
            ...(i === 0 ? { ...spending, workSpendingAllowedAmount: 120 } : {}),
            ...(i === 0 || i === 1 ? { linkedSessions: { [lead]: {
                title: 'Lead', linkedAt: 2, session: { ...scope, sessionId: lead },
            } } } : {}),
            ...(i === 2 ? { state: 'completed' as const, done: true, completedAt: 3 } : {}),
        }));
        const isolated = { ...createTodoItemV1({ id: 'isolated', title: 'Standalone' }, 1),
            assignee: { kind: 'session' as const, sessionId: 'solo' } };
        const unrelated = createTodoItemV1({ id: 'unrelated', title: 'Unrelated' }, 1);
        const accountKey = randomBytes(32);
        const sharedTaskKey = randomBytes(32);
        const recipientAccountId = 'recipient';
        const envelopes = encryptionMode === 'e2ee' ? await (async () => {
            const [kem, owner, recipient] = await Promise.all([
                loadXWingDraft11(), createXWingDraft11Recipient(randomBytes(32)), createXWingDraft11Recipient(randomBytes(32)),
            ]);
            const wrap = (recipientPublicKey: Uint8Array) => Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'task', suite: 'other', kem, dataKey: sharedTaskKey, recipientPublicKey, randomBytes,
            })).toString('base64');
            return {
                owner: wrap(owner.publicKey),
                recipient: wrap(recipient.publicKey),
                open: (envelope: string, accountId: string) => openEncryptedDataKeyEnvelopeV1({
                    envelope: Buffer.from(envelope, 'base64'), purpose: 'task', kem,
                    recipient: accountId === ownerAccountId ? owner : recipient,
                }),
            };
        })() : undefined;
        const seal = async (value: unknown, key: Uint8Array) =>
            Buffer.from(await sealSessionDataKeyBundleV0(value, key)).toString('base64');
        const open = async (sealed: string, key: Uint8Array) => {
            const result = await openSessionDataKeyBundleV0(Buffer.from(sealed, 'base64'), key);
            return result.status === 'authenticated' ? result.value : null;
        };
        const rows = await Promise.all([root, ...kids, phase, isolated, unrelated].map(async (task): Promise<TaskResourceV1> => ({
            ownerAccountId, taskId: task.id, version: 1, access: 'owner', encryptionMode,
            content: encryptionMode === 'plain' ? { t: 'plain', v: task }
                : task.id === kids[0]!.id ? { t: 'encrypted', k: 'task', c: await seal(task, sharedTaskKey) }
                : { t: 'encrypted', c: await seal(task, accountKey) },
            encryptedDataKey: task.id === kids[0]!.id ? envelopes?.owner ?? null : null,
        })));
        // Home grants only the child. The child's stored content still points to the job.
        let viewer = ownerAccountId;
        let unavailable = false;
        let listReads = 0;
        const port: AccountJsonKvCollectionPort = {
            read: async () => ({ value: null, version: -1 }),
            list: async () => { throw new Error('Expected Task Resources'); },
            mutate: async () => { throw new Error('Expected read only'); },
        };
        const actions = { execute: async (id: string, input: unknown) => executeInternalTaskAction({
            actionId: InternalTaskActionIdSchema.parse(id), input, scope: { ...scope, accountId: viewer },
            port, requireCurrent() {}, createId: () => 'unused',
            resources: {
                accountId: viewer, requireCurrent() {},
                request: async ({ method, path }) => {
                    expect([method, path]).toEqual(['GET', '/v1/tasks']);
                    listReads++;
                    return { status: 200, body: { tasks: viewer === ownerAccountId
                        ? rows.filter(row => !unavailable || row.taskId !== kids[2]!.id)
                        : [{ ...rows[1]!, access: 'view', encryptedDataKey: envelopes?.recipient ?? null }],
                    ...(unavailable ? { unavailableTasks: [{ ownerAccountId, taskId: kids[2]!.id,
                        error: 'task_content_unavailable', reason: 'task_content_invalid' }] } : {}) } };
                },
                crypto: { randomBytes, seal, open, sealAccount: value => seal(value, accountKey),
                    openAccount: async ciphertext => ({ value: viewer === ownerAccountId ? await open(ciphertext, accountKey) : null }),
                    openKey: async envelope => envelopes?.open(envelope, viewer) ?? null },
            },
        }) } as unknown as PluginServices['actions'];
        const { kit, onInvoke, invoke } = await createWorkItemsTestkit(actions);
        const itemId = (id: string, viewerAccountId = ownerAccountId) =>
            buildTriageEntryRouteSegmentV1(internalTaskRef(id, ownerAccountId, viewerAccountId));
        try {
            onInvoke(async context => {
                const sessionIds = [lead];
                const direct = await findLinkedTriageWorkItems({ serverId: scope.serverId, sessionIds }, context);
                expect(direct).toEqual({ itemIds: kids.slice(0, 2).map(task => itemId(task.id)), complete: true });
                const discovery = PluginWorkItemsFindLinkedRequestV1Schema.parse({ serverId: scope.serverId, sessionIds, includeNativeTaskFacts: true });
                const linked = await findLinkedTriageWorkItems(discovery, context);
                expect(new Set(linked.itemIds)).toEqual(new Set([root, phase, ...kids].map(task => itemId(task.id))));
                expect(linked.complete).toBe(true);
                const items = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({
                    serverId: scope.serverId, itemIds: linked.itemIds, includeNativeTaskFacts: true,
                }, context));
                expect(items[itemId(root.id)]).toMatchObject({ task: {
                    group: true, ...spending,
                } });
                expect(items[itemId(root.id)]).not.toHaveProperty('task.workSpendingAllowedAmount');
                expect(items[itemId(phase.id)]).toMatchObject({
                    task: { group: true, parent: { itemId: itemId(root.id), title: root.title } },
                });
                expect(items[itemId(kids[2]!.id)]).toMatchObject({
                    task: { state: 'completed', parent: { itemId: itemId(phase.id), title: phase.title } },
                    linkedSessions: [],
                });
                expect(await findLinkedTriageWorkItems({ serverId: scope.serverId, sessionIds: ['solo'], includeNativeTaskFacts: true }, context))
                    .toEqual({ itemIds: [itemId(isolated.id)], complete: true });
                expect(listReads).toBe(1);

                unavailable = true;
                const partial = await findLinkedTriageWorkItems({ serverId: scope.serverId, sessionIds, includeNativeTaskFacts: true }, { ...context });
                expect(partial.complete).toBe(false);
                expect(new Set(partial.itemIds)).toEqual(new Set([root, phase, ...kids.filter((_, index) => index !== 2)].map(task => itemId(task.id))));
                expect(listReads).toBe(2);

                unavailable = false;
                viewer = recipientAccountId;
                const sharedId = itemId(kids[0]!.id, viewer);
                const shared = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({
                    serverId: scope.serverId, itemIds: [sharedId], includeNativeTaskFacts: true,
                }, { ...context }));
                expect(shared[sharedId]).toMatchObject({ title: kids[0]!.title, task: { address: { ownerAccountId, taskId: kids[0]!.id } } });
                expect(shared[sharedId]).not.toHaveProperty('parentItemId');
                expect(shared[sharedId]).not.toHaveProperty('task.parent');
                expect(shared[sharedId]).not.toHaveProperty('task.workSpendingLimit');
                expect(shared[sharedId]).not.toHaveProperty('task.workSpendingLimitReachedAt');
                expect(shared[sharedId]).not.toHaveProperty('task.workSpendingAllowedAmount');
                expect(shared[sharedId]).not.toHaveProperty('task.hold');
                expect(JSON.stringify(shared)).not.toContain(root.title);
                expect(listReads).toBe(3);
            });
            await invoke();
        } finally { await kit.dispose(); }
    });
});

it.each(['permission', 'transient', 'thrown', 'refused', 'disconnected'] as const)(
    're-reads selected links through the reader and preserves the unavailable source cause (%s)', async failure => {
        const { collections } = createTestkitCorpusCollections();
        const link = createTestkitEntrySessionLinkWriter(collections);
        const selected = [testkitEntryRef(), testkitEntryRef({ kindId: 'issue', entryId: '42' })];
        const locator = testkitLocator();
        const sourceInstanceId = testkitConfiguredInstance().instance.sourceInstanceId;
        for (const entryRef of selected) {
            expect(await link({ entryRef, sourceInstanceId, sessionId: 'lead',
                display: { locator: testkitLocator({ displayPath: `example/repository #${entryRef.entryId}` }), scopeLabel: 'Historical path', title: 'Historical tracker title' },
            })).toEqual({ status: 'linked' });
        }
        let stillAvailable = true;
        const get = { role: 'get' };
        const actions = {
            execute: async () => ({ status: 'ok', scope: { serverId: 'home', accountId: 'reader' }, todos: [] }),
            executeAdmittedTargetedOperation: async (operation: unknown, input: unknown) => {
                expect(operation).toBe(get);
                const { localRef } = input as { localRef: Pick<(typeof selected)[number], 'kindId' | 'entryId' | 'collisionScope'> };
                if (!stillAvailable) {
                    if (failure === 'refused') throw new PluginError({ code: 'denied', effectAttempted: false });
                    if (failure === 'thrown' || failure === 'disconnected') throw new Error('Source unreachable');
                    return { kind: 'unresolved', localRef, failure: { class: failure, code: 'source_read_failed' } };
                }
                return { kind: 'present', localRef, locator, snapshot: testkitSnapshot({ title: `Current title ${localRef.entryId}`, designation: `EX-${localRef.entryId}` }), viewer: testkitViewer() };
            },
        } as unknown as PluginServices['actions'];
        const source = testkitReadOnlySourceSnapshot().contributions[0]!;
        const { kit, onInvoke, invoke } = await createWorkItemsTestkit(actions, collections, {
            source: { ...source, operations: { get } }, executeGet: actions.executeAdmittedTargetedOperation,
        });
        const itemIds = selected.map(buildTriageEntryRouteSegmentV1);
        try {
            onInvoke(async context => {
                const request = { serverId: 'home', sessionIds: ['lead'], includeNativeTaskFacts: true as const };
                expect((await findLinkedTriageWorkItems(request, context)).itemIds).toEqual(expect.arrayContaining(itemIds));
                const visible = await resolveTriageWorkItems({ ...request, itemIds }, context);
                expect(itemIds.map(id => visible[id]?.title)).toEqual(['EX-17 Current title 17', 'EX-42 Current title 42']);
                expect(visible[itemIds[0]!]!.page).toBeDefined();
                expect(visible[itemIds[0]!]!.source).toMatchObject({
                    tracker: 'Example source', designation: 'EX-17', url: locator.webUrl,
                });
                stillAvailable = false;
                if (failure === 'disconnected') {
                    expect(await removeConfiguredSourceInstance({ collections, sourceInstanceId })).toMatchObject({ kind: 'removed' });
                    expect((await findLinkedTriageWorkItems(request, { ...context })).itemIds).toEqual(expect.arrayContaining(itemIds));
                }
                const denied = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({ ...request, itemIds }, { ...context }));
                expect(itemIds.map(id => denied[id])).toEqual(['example/repository #17', 'example/repository #42'].map(title => ({
                    title, category: null, linkedSessions: [{ serverId: 'home', sessionId: 'lead' }],
                    source: { tracker: 'Example source', unavailable: true, reason: failure === 'thrown' ? 'transient' : failure === 'refused' ? 'permission' : failure },
                })));
            });
            await invoke();
        } finally { await kit.dispose(); }
    });

async function createWorkItemsTestkit(
    actions: PluginServices['actions'],
    collections = createTestkitCorpusCollections().collections,
    external?: Readonly<{ source: unknown; executeGet: PluginServices['actions']['executeAdmittedTargetedOperation'] }>,
) {
    const storage = { account: { collection: (definition: { id: string }) => {
        if (definition.id === 'source-instances') return collections.sourceInstances;
        if (definition.id === 'session-links') return collections.sessionLinks;
        if (definition.id === 'user-marks') return collections.userMarks;
        throw new Error(`Unexpected Collection ${definition.id}`);
    } } } as unknown as PluginServices['storage'];
    let run: ((context: PluginAccountActionContext) => Promise<void>) | undefined;
    let assertionFailed = false;
    let assertionError: unknown;
    let kit: Awaited<ReturnType<typeof createPluginTestkit>>;
    const targetedContributions = { observeForSelf: () => ({ readCurrent: async () => {
        const snapshot = kit.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
        return { ...snapshot, contributions: [...snapshot.contributions.map(entry => ({ ...entry,
            descriptor: TriageSourceDescriptorV1Schema.parse(PLUGIN_MANIFEST.contributes.targetedPluginContributions
                .find(candidate => candidate.id === entry.contributor.contributionId)?.descriptor), surfaces: {},
        })), ...(external ? [external.source] : [])] };
    }, dispose() {} }) } as unknown as PluginServices['targetedContributions'];
    kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { ...TRIAGE_PLUGIN,
        activateAccount(api: PluginAccountApi) {
            TRIAGE_PLUGIN.activateAccount({ ...api, actions: { register(id, handler, options) {
                api.actions.register(id, async (input, context) => {
                    const invoke = run; run = undefined;
                    const current = { ...context, services: { ...context.services, targetedContributions,
                        ...(external ? { actions: { ...context.services.actions,
                            executeAdmittedTargetedOperation: external.executeGet,
                        } } : {}),
                    } };
                    if (invoke) {
                        try {
                            await invoke(current);
                        } catch (error) {
                            assertionFailed = true;
                            assertionError = error;
                        }
                    }
                    return handler(input, current);
                }, options);
            } } });
        },
    }, services: { actions, storage } });
    return {
        kit,
        onInvoke: (next: NonNullable<typeof run>) => { run = next; },
        async invoke() {
            assertionFailed = false;
            assertionError = undefined;
            try {
                await kit.invokeAction('sources/read-configured-v1', { v: 1 }, { surface: 'agent' });
            } finally {
                // Keep failures from the composed probe visible outside Action error projection.
                if (assertionFailed) throw assertionError;
            }
        },
    };
}

it.each([20, 100])('bounds GitHub summary reads for a job with %i parts', async parts => {
    const { collections } = createTestkitCorpusCollections();
    const source = { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
    const draft = buildGithubTriageAccountDraft(
        { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
        { v: 1, displayLabel: 'GitHub' },
    );
    if (!draft) throw new Error('Expected GitHub test configuration');
    expect(await administerConfiguredSourceInstance({
        collections, source, declaredPurpose: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.purpose,
        mintSourceInstanceId: () => testkitConfiguredInstance().instance.sourceInstanceId, nowMs: 1,
        request: { kind: 'create', draft },
    })).toMatchObject({ kind: 'active' });

    let simultaneous = 0;
    let peak = 0;
    const repository = `${GITHUB_FIXTURE_OWNER}/${GITHUB_FIXTURE_REPOSITORY}`;
    const http = createStubGithubTransport({ respond: async request => {
        simultaneous++;
        peak = Math.max(peak, simultaneous);
        // Keep each wave open for a turn so the actual concurrent requests overlap.
        await new Promise<void>(resolve => setImmediate(resolve));
        simultaneous--;
        const { pathname } = new URL(request.url);
        if (pathname === `/repositories/${GITHUB_FIXTURE_REPOSITORY_ID}` || pathname === `/repos/${repository}`) {
            return { status: 200, body: GITHUB_REPOSITORY_RESPONSE };
        }
        const number = Number(pathname.split('/').at(-1));
        if (pathname === `/repos/${repository}/issues/${number}` && number > 0) {
            return { status: 200, body: { ...GITHUB_ISSUE_RESPONSE, number,
                url: `https://api.github.com${pathname}`, repository_url: `https://api.github.com/repos/${repository}`,
                html_url: `https://github.com/${repository}/issues/${number}` } };
        }
        throw new Error(`Unexpected GitHub summary request ${pathname}`);
    } });
    const get = { role: 'get' };
    const actions = {} as PluginServices['actions'];
    const { kit, onInvoke, invoke } = await createWorkItemsTestkit(actions, collections, {
        source: { contributor: { pluginId: source.pluginId, contributionId: source.localId },
            descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, operations: { get } },
        // The admitted-operation transport dispatches to the real GitHub source.
        executeGet: (async (operation: unknown, input: unknown) => {
            if (operation !== get) throw new Error('Unexpected GitHub operation');
            return getGithubTriageEntry(input, http.context);
        }) as PluginServices['actions']['executeAdmittedTargetedOperation'],
    });
    const address = (number: number) => buildTriageEntryRouteSegmentV1({
        source, kindId: 'issue', collisionScope: `github:${GITHUB_FIXTURE_REPOSITORY_ID}`, entryId: String(number),
    });
    try {
        onInvoke(async context => {
            const resolve = (itemIds: string[]) => resolveTriageWorkItems({
                serverId: 'home', sessionIds: [], includeNativeTaskFacts: true, itemIds,
            }, context);
            const ids = Array.from({ length: parts + 1 }, (_, index) => address(index + 1));
            const initial = await resolve(ids);
            expect(ids.map(id => initial[id]?.source?.designation)).toEqual(ids.map((_, index) => `#${index + 1}`));
            const totals = { calls: http.requests.length, peak };
            const next = address(parts + 2);
            peak = 0;
            const added = await resolve([next]);
            expect(added[next]?.source?.designation).toBe(`#${parts + 2}`);
            const additional = { calls: http.requests.length - totals.calls, peak };
            console.info('GitHub summary calls', { parts, initial: totals, added: additional });
            const issuePath = `/repos/${repository}/issues/`;
            const requestedIssuePaths = http.requests.slice(0, totals.calls)
                .map(request => new URL(request.url).pathname)
                .filter(path => path.startsWith(issuePath));
            expect(requestedIssuePaths.sort()).toEqual(ids.map((_, index) => `${issuePath}${index + 1}`).sort());
            expect(totals.peak).toBe(6);
            expect(additional).toEqual({ calls: 2, peak: 1 });
        });
        await invoke();
    } finally { await kit.dispose(); }
});
