import { afterEach, expect, it, vi } from 'vitest';

import type { JsonValue, PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { INTERNAL_TASK_DELETE_ACTION_ID_V1, INTERNAL_TASK_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { TASK_RESOURCE_DELETE_SUFFIX_V1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import {
    applyTodoSessionLinkV1, createTodoItemV1, projectTodoSessionLinkFailureV1, resolveTodoSessionLinkInputV1,
    TodoSessionLinkErrorV1, TodoSessionLinkInputV1Schema,
} from '@happier-dev/protocol/todos/todoSessionLinkV1';
import {
    buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1,
    TriageSourceDescriptorV1Schema,
} from '@happier-dev/triage-protocol/v1';

import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { TriageDataActionContext } from '../../../../../../packages/plugins/triage/src/actions/dataContext';
import { createTriageCreateTaskActionHandler } from '../../../../../../packages/plugins/triage/src/actions/tasks';
import { TriageCreateTaskActionInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/tasksProtocol';
import {
    TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TriageLinkExistingSessionInputV1Schema,
} from '../../../../../../packages/plugins/triage/src/actions/sessionLinksProtocol';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import {
    PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1,
} from '../../../../../../packages/plugins/triage/src/manifest';

const scope = { serverId: 'home', accountId: 'person' };
const sessionId = 'origin-session';
const unrelatedTask = 'unrelated-task';
type Fault = 'none' | 'refused-link' | 'lost-link-reply' | 'lost-create-reply';

function taskStorage(fault: Fault) {
    const rows = new Map<string, { value: unknown; version: number }>([
        [`todo.${unrelatedTask}`, { value: createTodoItemV1({ id: unrelatedTask, title: 'Unrelated Task' }, 1), version: 1 }],
    ]);
    const absent = { value: null, version: -1 };
    const injected: Fault[] = [];
    const deletes: string[] = [];
    const linksAtDelete: number[] = [];
    let nextId = 0;
    const port: AccountJsonKvCollectionPort = {
        read: async key => structuredClone(rows.get(key) ?? absent),
        list: async prefix => [...rows].filter(([key]) => key.startsWith(prefix))
            .map(([key, row]) => ({ key, ...structuredClone(row) })),
        mutate: async mutations => {
            const errors = mutations.filter(mutation => mutation.version !== (rows.get(mutation.key)?.version ?? -1))
                .map(mutation => ({ key: mutation.key, ...structuredClone(rows.get(mutation.key) ?? absent) }));
            if (errors.length) return { success: false, errors };
            const created = mutations.some(mutation => mutation.key !== 'todo.index' && !rows.has(mutation.key));
            const results = mutations.map(({ key, value, version }) => {
                rows.set(key, { value: structuredClone(value), version: version + 1 });
                return { key, version: version + 1 };
            });
            if (created && fault === 'lost-create-reply' && injected.length === 0) {
                injected.push(fault);
                throw new TypeError('Connection dropped after the Task commit');
            }
            return { success: true, results };
        },
    };
    const unexpectedCrypto = () => { throw new Error('Plaintext Task attempted cryptography'); };
    const resources: TaskResourceClientOptionsV1 = {
        accountId: scope.accountId,
        requireCurrent: () => {},
        crypto: {
            randomBytes: unexpectedCrypto, openAccount: unexpectedCrypto, sealAccount: unexpectedCrypto,
            openKey: unexpectedCrypto, open: unexpectedCrypto, seal: unexpectedCrypto,
        },
        request: async ({ method, path, body }) => {
            if (method === 'GET' && path.split('?')[0] === '/v1/tasks') {
                const tasks = [...rows].filter(([key]) => key !== 'todo.index').map(([key, row]) => ({
                    taskId: key.slice(5), ownerAccountId: scope.accountId, version: row.version,
                    access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, content: { t: 'plain', v: row.value },
                }));
                return { status: 200, body: { tasks, selectionApplied: true } };
            }
            const prefix = `/v1/tasks/${scope.accountId}/`;
            if (method === 'DELETE' && path.startsWith(prefix) && path.endsWith(TASK_RESOURCE_DELETE_SUFFIX_V1)) {
                const taskId = path.slice(prefix.length, -TASK_RESOURCE_DELETE_SUFFIX_V1.length);
                const row = rows.get(`todo.${taskId}`);
                expect(row).toBeDefined();
                expect(body).toEqual({ expectedVersion: row?.version, changes: [] });
                deletes.push(taskId);
                const value = row?.value as { linkedSessions?: Record<string, unknown> };
                linksAtDelete.push(Object.keys(value.linkedSessions ?? {}).length);
                rows.delete(`todo.${taskId}`);
                return { status: 200, body: { deleted: true } };
            }
            throw new Error(`Unexpected Task resource request ${method} ${path}`);
        },
    };
    const hostAction = async (id: string, input: unknown): Promise<unknown> => {
        if (id === 'tasks.internal.create' || id === INTERNAL_TASK_LIST_ACTION_ID_V1 || id === INTERNAL_TASK_DELETE_ACTION_ID_V1) {
            return executeInternalTaskAction({
                actionId: id, input, scope, port, requireCurrent: () => {}, createId: () => `task-${++nextId}`,
                ...(id === INTERNAL_TASK_DELETE_ACTION_ID_V1 ? { resources } : {}),
            });
        }
        if (id !== 'tasks.internal.session.link') throw new Error(`Unexpected host Action ${id}`);
        const intent = resolveTodoSessionLinkInputV1(TodoSessionLinkInputV1Schema.parse(input), scope);
        const key = `todo.${intent.taskId}`;
        try {
            await applyTodoSessionLinkV1(intent, {
                read: () => port.read(key),
                compareAndSet: async (value, version) => {
                    if (fault === 'refused-link' && injected.length === 0) {
                        injected.push(fault);
                        throw new TodoSessionLinkErrorV1('task_access_forbidden');
                    }
                    const result = await port.mutate([{ key, value, version }]);
                    if (!result.success) return { success: false, ...await port.read(key) };
                    if (fault === 'lost-link-reply' && injected.length === 0) {
                        injected.push(fault);
                        throw new TypeError('Connection dropped after the Session link commit');
                    }
                    return { success: true, version: result.results[0]!.version };
                },
            }, { requireCurrent: () => {} });
            return { status: 'linked' };
        } catch (error) {
            return projectTodoSessionLinkFailureV1(error);
        }
    };
    return { hostAction, injected, deletes, linksAtDelete };
}

afterEach(() => retirePresentationNotice());

it.each<Fault>(['none', 'refused-link', 'lost-link-reply', 'lost-create-reply'])(
    'keeps one step Task and its Session link recoverable through Undo after %s',
    async fault => {
        const { makeSessionStepTask } = await import('./makeSessionStepTask');
        const { hostAction, injected, deletes, linksAtDelete } = taskStorage(fault);
        const corpus = createTestkitCorpusCollections();
        const storage = { account: { collection: (definition: { id: string }) => {
            if (definition.id === 'source-instances') return corpus.collections.sourceInstances;
            if (definition.id === 'session-links') return corpus.collections.sessionLinks;
            if (definition.id === 'user-marks') return corpus.collections.userMarks;
            throw new Error(`Unexpected Collection ${definition.id}`);
        } } } as unknown as PluginServices['storage'];
        const kit = await createPluginTestkit({
            manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN,
            services: { storage, actions: { execute: hostAction } as unknown as PluginServices['actions'] },
            resolveCurrentPluginMaterializationRef: () => null,
        });
        const targetedContributions = { observeForSelf: () => ({ readCurrent: async () => {
            const snapshot = kit.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
            return { ...snapshot, contributions: snapshot.contributions.map(entry => ({ ...entry,
                descriptor: TriageSourceDescriptorV1Schema.parse(PLUGIN_MANIFEST.contributes.targetedPluginContributions
                    ?.find(candidate => candidate.id === entry.contributor.contributionId)?.descriptor), surfaces: {},
            })) };
        }, dispose: () => {} }) } as unknown as PluginServices['targetedContributions'];
        const invocation = { surface: 'ui' as const, accountScope: scope, services: { targetedContributions } };
        const readStored = async () => {
            const result = InternalTaskListOutputSchema.parse(await hostAction(INTERNAL_TASK_LIST_ACTION_ID_V1, {}));
            if (result.status !== 'ok') throw new Error(`Cannot reopen Task list: ${result.status}`);
            const created = result.todos.filter(task => task.id !== unrelatedTask);
            const links = (task: typeof created[number]) => Object.values(task.linkedSessions ?? {})
                .map(link => link.session);
            return { ids: result.todos.map(task => task.id).sort(), created: created.map(task => ({ id: task.id, links: links(task) })) };
        };
        const open = vi.fn();
        let deletion: Promise<unknown> | undefined;
        let settlement: unknown;
        let retry: Promise<unknown> | undefined;
        let retryInvocations = 0;
        // Testkit does not resolve nested Session selectors. Bind only the admitted
        // fixture address at the host Action transport, then run the registered handler.
        const invokeLink = async (payload: unknown) => {
            const link = TriageLinkExistingSessionInputV1Schema.parse(payload);
            expect(link.sessionId).toEqual({ selector: 'sessions', addresses: [{ serverId: scope.serverId, sessionId }] });
            return kit.invokeAction(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, { ...link, sessionId }, invocation);
        };
        try {
            await makeSessionStepTask({
                scope, sessionId, step: { title: 'Snapshot' }, open, isCurrent: () => true,
                execute: async (actionId, input) => {
                    if (actionId === INTERNAL_TASK_DELETE_ACTION_ID_V1) {
                        deletion = hostAction(actionId, input);
                        return deletion;
                    }
                    expect(actionId).toBe('action.invoke');
                    const request = ActionInvokeInputSchema.parse(input);
                    expect(request.action.pluginId).toBe(PLUGIN_MANIFEST.id);
                    if (request.action.localId === TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1) {
                        retryInvocations += 1;
                        retry = invokeLink(request.input);
                        return retry;
                    }
                    expect(request.action.localId).toBe(TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1);
                    const create = TriageCreateTaskActionInputV1Schema.parse(request.input);
                    const actions = {
                        execute: async (action: { pluginId: string; localId: string }, payload: unknown) => {
                            expect(action).toEqual({ pluginId: PLUGIN_MANIFEST.id, localId: TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 });
                            return invokeLink(payload);
                        },
                        executeAdmittedTargetedOperation: async (handle: unknown, payload: JsonValue) => {
                            const snapshot = await targetedContributions.observeForSelf(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated: () => {} }).readCurrent();
                            const internal = snapshot.contributions.find(({ contributor }) => contributor.contributionId === INTERNAL_TASK_SOURCE_V1.localId);
                            expect(handle).toBeDefined();
                            expect(handle).toEqual(internal?.operations.create);
                            return kit.invokeAction('internal/tasks/create-v1', payload, invocation);
                        },
                    } as unknown as TriageDataActionContext['services']['actions'];
                    settlement = await createTriageCreateTaskActionHandler()(create, {
                        plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                        contribution: { id: TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1}` },
                        surface: 'ui', accountScope: scope, invokedAtMs: 1, signal: new AbortController().signal,
                        // The handler's service boundary: only the three services this Action uses are simulated.
                        services: { actions, storage, targetedContributions } as unknown as TriageDataActionContext['services'],
                    });
                    return settlement;
                },
            });

            expect(injected).toEqual(fault === 'none' ? [] : [fault]);
            const notice = readPresentationNotice();
            const reopened = await readStored();
            expect.soft(reopened.created.map(task => task.id)).toEqual(['task-1']);
            if (fault === 'refused-link') {
                expect.soft(reopened.created.flatMap(task => task.links)).toEqual([]);
                expect.soft(settlement).toMatchObject({ kind: 'createdAndLinkAttempted', sessionLink: 'failed',
                    sessionLinkFailure: { kind: 'refused', reason: 'task_access_forbidden' } });
                expect.soft(notice?.undo?.run).toBeTypeOf('function');
                notice?.action?.run();
                notice?.action?.run(); // A second press while the first is in flight must not dispatch.
                expect.soft(retryInvocations).toBe(1);
                expect.soft(open).not.toHaveBeenCalled();
                if (retry) {
                    await retry;
                    await vi.waitFor(() => expect(readPresentationNotice()).not.toBe(notice));
                }
            } else {
                expect.soft(settlement).toMatchObject({ kind: 'createdAndLinkAttempted', sessionLink: 'linked' });
            }
            const completed = readPresentationNotice();
            expect.soft(completed?.key).toBe(notice?.key);
            completed?.action?.run();
            expect.soft(open).toHaveBeenCalledExactlyOnceWith(buildPluginAppPageRoutePath(buildTriageEntryPageV1({
                source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1'),
            })));
            expect.soft((await readStored()).created).toEqual([{
                id: 'task-1', links: [{ ...scope, sessionId }],
            }]);
            expect.soft(completed?.undo?.run).toBeTypeOf('function');
            completed?.undo?.run();
            await deletion;
            expect.soft(deletes).toEqual(['task-1']);
            expect.soft(linksAtDelete).toEqual([1]);
            expect.soft(await readStored()).toEqual({ ids: [unrelatedTask], created: [] });
        } finally {
            await kit.dispose();
        }
    },
);

it('links the pressed step to its Session and binds Open and Undo to the returned Task', async () => {
    const { makeSessionStepTask } = await import('./makeSessionStepTask');
    const scope = { serverId: 'home', accountId: 'person' };
    const localRef = internalTaskLocalRefV1('created-task');
    const execute = vi.fn(async (_id: string, input: unknown): Promise<unknown> => {
        if (typeof input === 'object' && input !== null && 'taskId' in input) {
            return { status: 'deleted', taskId: input.taskId, scope };
        }
        return { kind: 'createdAndLinkAttempted', sessionLink: 'linked',
            creation: { kind: 'applied', observation: {
                kind: 'present', localRef, locator: { v: 1 },
                snapshot: { v: 1, title: 'Snapshot', scopeLabel: 'Happier', state: { presentation: 'active' }, facts: [] },
                viewer: { involvement: [] },
            } } };
    });
    const open = vi.fn();
    await makeSessionStepTask({ scope, sessionId: 'origin-session', step: { title: 'Snapshot' }, execute, open, isCurrent: () => true });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[1]).toMatchObject({
        action: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId },
        input: { fields: { title: 'Snapshot' },
            linkSession: { selector: 'sessions', addresses: [{ serverId: 'home', sessionId: 'origin-session' }] } },
    });
    const notice = readPresentationNotice();
    expect(notice).toMatchObject({ severity: 'info', undo: { run: expect.any(Function) }, action: { run: expect.any(Function) } });
    notice?.action?.run();
    expect(open).toHaveBeenCalledWith(buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1, ...localRef })));
    notice?.undo?.run();
    await vi.waitFor(() => expect(execute.mock.calls[1]).toEqual([
        INTERNAL_TASK_DELETE_ACTION_ID_V1, { scope, taskId: 'created-task' },
    ]));
});
