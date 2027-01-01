import { afterEach, expect, it, vi } from 'vitest';

import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskActionIdSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { TASK_RESOURCE_DELETE_SUFFIX_V1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';
import { makeSessionStepTask } from './makeSessionStepTask';

const scope = { serverId: 'home', accountId: 'person' };
const sessionId = 'origin-session';
const step = { id: 'step-1', title: 'Snapshot', summary: 'Save the report' };
type Fault = 'none' | 'lost reply' | 'cancel after commit';

function taskHome(fault: Fault = 'none') {
    const rows = new Map<string, { value: unknown; version: number }>();
    const transactions: string[][] = [];
    const deletes: string[] = [];
    const absent = { value: null, version: -1 };
    let offline = false;
    let current = true;
    const requireCurrent = () => {
        if (!current) throw Object.assign(new Error('Home changed'), { code: 'task_scope_mismatch' });
    };
    const reachable = () => {
        if (offline) throw new TypeError('Connection dropped after the Task commit');
    };
    const port: AccountJsonKvCollectionPort = {
        // The Home answers 404 for a deleted row; only a write meets its version.
        read: async key => { reachable(); const row = rows.get(key); return structuredClone(row && row.value !== null ? row : absent); },
        list: async prefix => [...rows].filter(([key]) => key.startsWith(prefix))
            .map(([key, row]) => ({ key, ...structuredClone(row) })),
        mutate: async mutations => {
            const errors = mutations.filter(mutation => mutation.version !== (rows.get(mutation.key)?.version ?? -1))
                .map(mutation => ({ key: mutation.key, ...structuredClone(rows.get(mutation.key) ?? absent) }));
            if (errors.length) return { success: false, errors };
            transactions.push(mutations.map(mutation => mutation.key).sort());
            const results = mutations.map(({ key, value, version }) => {
                rows.set(key, { value: structuredClone(value), version: version + 1 });
                return { key, version: version + 1 };
            });
            if (transactions.length === 1) {
                if (fault === 'lost reply') { offline = true; reachable(); }
                if (fault === 'cancel after commit') current = false;
            }
            return { success: true, results };
        },
    };
    const unexpectedCrypto = () => { throw new Error('Plaintext Task attempted cryptography'); };
    const resourceForRow = (taskId: string, row: { value: unknown; version: number }) => ({
        taskId, ownerAccountId: scope.accountId, version: row.version,
        access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, content: { t: 'plain', v: row.value },
    });
    const resources: TaskResourceClientOptionsV1 = {
        accountId: scope.accountId,
        requireCurrent,
        crypto: {
            randomBytes: unexpectedCrypto, openAccount: unexpectedCrypto, sealAccount: unexpectedCrypto,
            openKey: unexpectedCrypto, open: unexpectedCrypto, seal: unexpectedCrypto,
        },
        request: async ({ method, path, body }) => {
            reachable();
            if (method === 'GET' && path === '/v1/tasks') return { status: 200, body: {
                tasks: [...rows].flatMap(([key, row]) => key !== 'todo.index' && row.value
                    ? [resourceForRow(key.slice('todo.'.length), row)] : []),
            } };
            const prefix = `/v1/tasks/${scope.accountId}/`;
            if (!path.startsWith(prefix)) throw new Error(`Unexpected Task resource request ${method} ${path}`);
            if (method === 'GET') {
                const taskId = path.slice(prefix.length);
                const row = rows.get(`todo.${taskId}`);
                return row?.value ? { status: 200, body: resourceForRow(taskId, row) }
                    : { status: 404, body: { error: 'task_not_found' } };
            }
            if (method === 'DELETE' && path.endsWith(TASK_RESOURCE_DELETE_SUFFIX_V1)) {
                const taskId = path.slice(prefix.length, -TASK_RESOURCE_DELETE_SUFFIX_V1.length);
                const key = `todo.${taskId}`;
                const row = rows.get(key);
                if (!row?.value) throw new Error('Cannot delete a missing Task');
                expect(body).toEqual({ expectedVersion: row.version, changes: [] });
                deletes.push(taskId);
                rows.set(key, { value: null, version: row.version + 1 });
                return { status: 200, body: { deleted: true } };
            }
            throw new Error(`Unexpected Task resource request ${method} ${path}`);
        },
    };
    let nextId = 0;
    const execute = (actionId: string, input: unknown) => executeInternalTaskAction({
        actionId: InternalTaskActionIdSchema.parse(actionId), input, scope, port, resources, requireCurrent, createId: () => `task-${++nextId}`,
    });
    return {
        execute, deletes, transactions, isCurrent: () => current,
        restoreConnection: () => { current = true; offline = false; },
        /** Another device's saved change. */
        edit: (taskId: string, change: Record<string, unknown>) => {
            const row = rows.get(`todo.${taskId}`)!;
            rows.set(`todo.${taskId}`, { value: { ...row.value as object, ...change }, version: row.version + 1 });
        },
        todos: () => [...rows.entries()].flatMap(([key, row]) =>
            key !== 'todo.index' && row.value ? [TodoItemV1StoredSchema.parse(row.value)] : []),
        order: () => rows.get('todo.index')?.value,
    };
}

afterEach(() => retirePresentationNotice());

it('commits the Task, qualified Session link and order in one mutation at the writer', async () => {
    const home = taskHome();
    const input = {
        fields: { title: step.title, notes: step.summary },
        sessionStep: { sessionId },
    };
    const result = await home.execute(INTERNAL_TASK_CREATE_ACTION_ID_V1, input);
    expect(result).toHaveProperty('status', 'applied');
    const [todo] = home.todos();
    expect(todo).toMatchObject({ title: step.title, notes: step.summary });
    expect(Object.values(todo?.linkedSessions ?? {})).toEqual([
        { title: step.title, linkedAt: expect.any(Number), session: { ...scope, sessionId } },
    ]);
    expect(home.transactions).toEqual([['todo.index', `todo.${todo?.id}`]]);
    expect(home.order()).toMatchObject({ undoneOrder: [todo?.id] });
});

it.each<Fault>(['none', 'lost reply', 'cancel after commit'])(
    'reopens one already-linked Task from the same step after %s and offers one Undo',
    async fault => {
        const home = taskHome(fault);
        const open = vi.fn();
        const press = (selected = step) => makeSessionStepTask({
            scope, sessionId, step: selected, plan: [selected], open, isCurrent: home.isCurrent, execute: home.execute,
        });
        await press();
        const [first] = home.todos();
        expect(first).toBeDefined();
        if (!first) throw new Error('No step Task committed');
        expect(Object.values(first.linkedSessions ?? {}).map(link => link.session)).toEqual([{ ...scope, sessionId }]);
        if (fault === 'cancel after commit') expect(readPresentationNotice()).toBeFalsy();
        if (fault === 'lost reply') expect(readPresentationNotice()?.severity).toBe('error');

        home.restoreConnection();
        await press({ ...step, id: 'moved-down' });
        expect(home.todos()).toEqual([first]);
        expect(home.transactions).toHaveLength(1);
        const notice = readPresentationNotice();
        notice?.action?.run();
        expect(open).toHaveBeenCalledExactlyOnceWith(buildPluginAppPageRoutePath(buildTriageEntryPageV1({
            source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(first.id, scope.accountId),
        })));

        // The agent's next checklist reuses the first position for other words.
        await press({ ...step, title: 'Send the report' });
        const other = home.todos().find(todo => todo.id !== first.id);
        expect(other?.title).toBe('Send the report');
        notice?.undo?.run();
        notice?.undo?.run();
        await vi.waitFor(() => expect(home.deletes).toEqual([first.id]));
        expect(home.todos()).toEqual([other]);
        // Deleted on purpose, pressed again on purpose: a new Task, found again by the press after it.
        await press();
        const again = home.todos().filter(todo => todo.id !== other?.id);
        expect(again).toEqual([expect.objectContaining({ title: step.title })]);
        expect(again[0]?.id).not.toBe(first.id);
        await press();
        expect(home.todos()).toHaveLength(2);
    },
);

it.each([false, true])('saves two same-titled steps, reopens one and only undoes that Task (stable IDs: %s)', async stable => {
    const home = taskHome();
    const open = vi.fn();
    const first = { ...step, ...(stable ? { vendorRef: 'source-step-1' } : {}) };
    const second = { ...step, id: 'step-2', summary: 'Save the attachment', ...(stable ? { vendorRef: 'source-step-2' } : {}) };
    let plan = [first, second];
    const press = (selected: typeof first) => makeSessionStepTask({
        scope, sessionId, step: selected, plan: plan.map(item => ({ ...item })), open, isCurrent: home.isCurrent, execute: home.execute,
    });
    await press(first);
    await press(second);
    expect(home.todos().map(todo => todo.notes)).toEqual([step.summary, second.summary]);
    const [firstTask, secondTask] = home.todos();
    expect(home.todos().map(todo => Object.values(todo.linkedSessions ?? {}).map(link => link.session)))
        .toEqual([[{ ...scope, sessionId }], [{ ...scope, sessionId }]]);

    retirePresentationNotice();
    if (stable) {
        plan = [{ ...first, id: 'inserted', vendorRef: 'source-step-new' }, second, first];
        await press(first);
        expect(home.todos()).toEqual([firstTask, secondTask]);
        retirePresentationNotice();
    }
    await press(second);
    expect(home.todos()).toEqual([firstTask, secondTask]);
    const notice = readPresentationNotice();
    notice?.action?.run();
    expect(open).toHaveBeenCalledExactlyOnceWith(buildPluginAppPageRoutePath(buildTriageEntryPageV1({
        source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(secondTask!.id, scope.accountId),
    })));
    notice?.undo?.run();
    await vi.waitFor(() => expect(home.todos()).toEqual([firstTask]));
});

it('saves a replacement checklist step with a reused step ID and undoes only the new Task', async () => {
    const home = taskHome();
    const open = vi.fn();
    const first = { id: '1', vendorRef: '1', title: 'Read the report' };
    const replacement = { ...first, title: 'Write the tests' };
    const press = (selected: typeof first) => makeSessionStepTask({
        scope, sessionId, step: selected, plan: [selected], open, isCurrent: home.isCurrent, execute: home.execute,
    });

    await press(first);
    const [original] = home.todos();
    expect(original?.title).toBe(first.title);
    retirePresentationNotice();

    await press(replacement);
    const [kept, made] = home.todos();
    expect(kept).toEqual(original);
    expect(made?.title).toBe(replacement.title);

    await press({ ...replacement });
    expect(home.todos()).toEqual([original, made]);
    const undo = readPresentationNotice()?.undo;
    expect(undo).toBeDefined();
    undo?.run();
    await vi.waitFor(() => expect(home.deletes).toEqual([made?.id]));
    expect(home.todos()).toEqual([original]);
});

it('opens a Task somebody has worked with and offers no Undo for it', async () => {
    const home = taskHome();
    const press = () => makeSessionStepTask({
        scope, sessionId, step, plan: [step], open: vi.fn(), isCurrent: home.isCurrent, execute: home.execute,
    });
    await press();
    expect(readPresentationNotice()?.undo).toBeDefined();
    const [made] = home.todos();
    home.edit(made!.id, { notes: 'What the person wrote' });
    await press();
    expect(readPresentationNotice()).toMatchObject({ severity: 'info', action: expect.anything() });
    expect(readPresentationNotice()?.undo).toBeUndefined();
    expect(home.todos()).toEqual([expect.objectContaining({ id: made!.id, notes: 'What the person wrote' })]);
});

it('keeps a changed Task and its Session link when Undo uses the original notice', async () => {
    const home = taskHome();
    await makeSessionStepTask({ scope, sessionId, step, plan: [step], open: vi.fn(), isCurrent: home.isCurrent, execute: home.execute });
    const undo = readPresentationNotice()?.undo;
    expect(undo).toBeDefined();
    const [made] = home.todos();
    home.edit(made!.id, { notes: 'Keep my later edit' });
    undo?.run();
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
        severity: 'error', code: 'task_graph_changed', message: t('plugins.triage.tasks.write.graphChanged'),
    }));
    expect(home.todos()).toEqual([{ ...made, notes: 'Keep my later edit' }]);
    expect(home.deletes).toEqual([]);
});
