import { afterEach, describe, expect, it, vi } from 'vitest';
import { InternalTaskEditInputSchema, InternalTaskSnapshotSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { changePersonTaskOffer, endPersonTaskOfferAccess, type PersonTaskActions } from './personTaskOffer';

type AccessLevel = 'view' | 'edit';
type InternalTaskSnapshot = ReturnType<typeof InternalTaskSnapshotSchema.parse>;
const address = { ownerAccountId: 'home', taskId: 'job' };
const scope = { serverId: 'home-server', accountId: 'home' };

const unshared = { status: 'access', ownerAccountId: 'home', taskId: 'job', access: 'owner', grants: [], ownerDisplayName: null };

function snapshot(fields: Partial<InternalTaskSnapshot> = {}, version = 1): InternalTaskSnapshot {
    const { ask, ...todoFields } = fields;
    return InternalTaskSnapshotSchema.parse({
        ...createTodoItemV1({ id: 'job', title: 'Job', owner: 'home', ...todoFields }, version),
        ...(ask === undefined ? {} : { ask }), state: 'unstarted', version, savedLeadSessionId: 'lead',
    });
}

function harness(initial: InternalTaskSnapshot, options: { group?: boolean; listFails?: boolean; unshareUnchecked?: boolean; edit?: (input: unknown) => ActionExecuteResult } = {}) {
    let task = initial;
    const grants = new Map<string, AccessLevel>();
    const recipients = new Map<string, string>();
    const calls: { action: string; input: unknown }[] = [];
    const execute: PersonTaskActions = async (action, input) => {
        calls.push({ action, input });
        if (action === 'tasks.internal.read') return { ok: true, result: { status: 'applied', scope, todo: task } };
        if (action === 'tasks.internal.list') {
            if (options.listFails) throw new Error('pieces unavailable');
            return { ok: true, result: { status: 'ok', scope,
                todos: options.group ? [{ ...task, id: 'piece', version: task.version ?? 1 }] : [],
                undoneOrder: [], completedOrder: [], descendantsOf: { ...address, complete: true } } };
        }
        if (action === 'tasks.internal.grants') {
            const taskId = (input as { taskId: string }).taskId;
            const level = grants.get(taskId);
            return { ok: true, result: { status: 'access', ownerAccountId: 'home', taskId: (input as { taskId: string }).taskId,
                access: 'owner', grants: level ? [{ principal: { kind: 'account', accountId: recipients.get(taskId) ?? 'sam' }, accessLevel: level,
                    createdByAccountId: 'home', createdAt: 1, display: { name: null } }] : [], ownerDisplayName: null } };
        }
        if (action === 'tasks.internal.share') {
            const body = input as { principal: { accountId: string }; accessLevel: AccessLevel };
            const taskId = (input as { taskId: string }).taskId;
            recipients.set(taskId, body.principal.accountId);
            grants.set(taskId, body.accessLevel);
            return { ok: true, result: { status: 'applied', scope, todo: task } };
        }
        if (action === 'tasks.internal.unshare') {
            if (options.unshareUnchecked) return { ok: true, result: { ...unshared, pieceRemoval: { remaining: 0, unchecked: 1 } } };
            const { taskId, principal } = input as { taskId: string; principal: { accountId: string } };
            for (const id of taskId === 'job' ? ['job', 'piece'] : [taskId]) {
                if ((recipients.get(id) ?? 'sam') === principal.accountId) grants.delete(id);
            }
            return { ok: true, result: unshared };
        }
        if (action === 'tasks.internal.edit') {
            if (options.edit) return options.edit(input);
            const edit = InternalTaskEditInputSchema.parse(input);
            const ask = 'ask' in edit ? edit.ask : undefined;
            if (ask !== 'take_back' && typeof ask !== 'object') throw new Error('Expected to offer or take back the Task');
            task = { ...task, version: (task.version ?? 1) + 1,
                ask: ask === 'take_back' ? undefined : { to: ask.ask, by: 'home', at: (task.version ?? 1) + 1, ...(ask.accessBefore ? { accessBefore: ask.accessBefore } : {}), ...(ask.reviewHandover ? { reviewHandover: ask.reviewHandover } : {}) } };
            return { ok: true, result: { status: 'applied', scope, todo: task } };
        }
        throw new Error(`unexpected ${action}`);
    };
    return { execute, calls, grants, setTask: (next: InternalTaskSnapshot) => { task = next; }, getTask: () => task };
}

const shown = (ask: InternalTaskSnapshot['ask'], extra: Partial<InternalTaskSnapshot> = {}) => snapshot({ ask, ...extra });

afterEach(() => vi.restoreAllMocks());

describe('changePersonTaskOffer access ownership', () => {
    it('does not end access when take back loses the race to acceptance', async () => {
        const initial = shown({ to: 'sam', by: 'home', at: 2, accessBefore: 'none' }, { owner: 'sam' });
        const h = harness(initial, { edit: () => ({ ok: true, result: { status: 'refused', reason: 'task_version_conflict' } }) });
        const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope,
            change: 'take_back' });
        expect(result).toMatchObject({ kind: 'changed', accessKept: [{ accountId: 'sam', accessBefore: 'none' }] });
        expect(h.calls.some(call => call.action === 'tasks.internal.unshare')).toBe(false);
    });

    it('keeps access and reports uncertainty when the follow-up read cannot settle the edit', async () => {
        const initial = shown({ to: 'sam', by: 'home', at: 2, accessBefore: 'view' });
        const h = harness(initial, { edit: () => { throw new Error('lost response'); } });
        h.setTask(initial);
        const read = h.execute;
        let reads = 0;
        h.execute = (async (action, input) => {
            if (action === 'tasks.internal.read' && reads++ > 0) throw new Error('read unavailable');
            return read(action, input);
        }) as PersonTaskActions;
        const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope,
            change: 'take_back' });
        expect(result).toMatchObject({ kind: 'refused', reason: 'outcome_unknown', accessKept: [{ accountId: 'sam', accessBefore: 'view' }] });
        expect(h.calls.some(call => call.action === 'tasks.internal.unshare')).toBe(false);
    });

    it('carries the old accessBefore into a repeated question to the same person', async () => {
        const initial = shown({ to: 'sam', by: 'home', at: 2, answer: 'not_now', accessBefore: 'none' });
        const h = harness(initial);
        await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope,
            change: { ask: 'sam' } });
        const edit = h.calls.find(call => call.action === 'tasks.internal.edit');
        expect(edit?.input).toMatchObject({ ask: { ask: 'sam', accessBefore: 'none' } });
    });

    it('ends Sam’s access before sharing pieces with Eve and reports it when ending fails', async () => {
        const initial = shown({ to: 'sam', by: 'home', at: 2, answer: 'not_now', accessBefore: 'none' }, { group: true });
        const h = harness(initial, { group: true });
        const writes: string[] = [];
        const original = h.execute;
        h.execute = async (action, input) => {
            if (action === 'tasks.internal.unshare') {
                writes.push('end Sam’s access');
                return { ok: false, errorCode: 'task_access_forbidden', error: 'Task access forbidden' };
            }
            if (action === 'tasks.internal.share' && (input as { taskId: string }).taskId === 'piece') writes.push('share piece with Eve');
            return original(action, input);
        };
        const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope,
            change: { ask: 'eve' } });
        expect(result).toMatchObject({ kind: 'applied', task: { ask: { to: 'eve' }, owner: 'home' },
            accessKept: [{ accountId: 'sam', accessBefore: 'none' }] });
        expect(writes).toEqual(['end Sam’s access', 'share piece with Eve']);
    });

    it('asks nobody when the Home answered the share with a refusal', async () => {
        const initial = shown(undefined);
        const h = harness(initial);
        const original = h.execute;
        const execute: PersonTaskActions = async (action, input) => action === 'tasks.internal.share'
            ? { ok: true, result: { status: 'refused', reason: 'task_access_forbidden' } } : original(action, input);
        await expect(changePersonTaskOffer({ execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } }))
            .resolves.toMatchObject({ kind: 'shareFailed', job: true });
        expect(h.calls.some(call => call.action === 'tasks.internal.edit')).toBe(false);
    });

    it('withdraws the question even when group pieces cannot be read and reports retained access', async () => {
        const initial = shown({ to: 'sam', by: 'home', at: 2, answer: 'not_now', accessBefore: 'view' }, { group: true });
        const h = harness(initial, { group: true, listFails: true, unshareUnchecked: true });
        const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope,
            change: 'take_back' });
        expect(result).toMatchObject({ kind: 'applied', task: { ask: undefined },
            accessKept: [{ accountId: 'sam', accessBefore: 'view' }] });
        expect(h.calls.some(call => call.action === 'tasks.internal.unshare')).toBe(true);
    });
});

describe('endPersonTaskOfferAccess', () => {
    it.each([
        ['refused', { status: 'refused', reason: 'task_access_forbidden' }],
        ['some pieces stayed open', { ...unshared, pieceRemoval: { remaining: 1, unchecked: 0 } }],
    ])('says the access was kept when an answered unshare did not end it: %s', async (_name, result) => {
        const h = harness(snapshot());
        h.grants.set('job', 'edit');
        const execute: PersonTaskActions = (action, input) => action === 'tasks.internal.unshare'
            ? Promise.resolve({ ok: true, result }) : h.execute(action, input);
        await expect(endPersonTaskOfferAccess({ execute, address, accountId: 'sam', scope,
            accessBefore: 'none' })).resolves.toMatchObject({ kind: 'kept' });
    });

    it('cleans up leftover piece access and restores prior view on retry', async () => {
        const h = harness(snapshot());
        h.grants.set('piece', 'edit');
        await expect(endPersonTaskOfferAccess({ execute: h.execute, address, accountId: 'sam', scope,
            accessBefore: 'view' }))
            .resolves.toMatchObject({ kind: 'ended' });
        expect([...h.grants]).toEqual([['job', 'view']]);
    });

    it.each(['none', 'view'] as const)('ends the edit on pieces and keeps the view the job shows now (access before: %s)', async accessBefore => {
        const h = harness(snapshot());
        h.grants.set('job', 'view');
        h.grants.set('piece', 'edit');
        await expect(endPersonTaskOfferAccess({ execute: h.execute, address, accountId: 'sam', scope, accessBefore }))
            .resolves.toMatchObject({ kind: 'ended' });
        expect([...h.grants]).toEqual([['job', 'view']]);
    });

    it('does not end access for the current owner or an unanswered recipient', async () => {
        const execute = vi.fn<PersonTaskActions>();
        execute.mockResolvedValue({ ok: true, result: { status: 'applied', scope, todo: snapshot({ owner: 'sam', ask: { to: 'sam', by: 'home', at: 2 } }) } });
        await expect(endPersonTaskOfferAccess({ execute, address, accountId: 'sam', scope,
            accessBefore: 'none' })).resolves.toMatchObject({ kind: 'kept' });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute).not.toHaveBeenCalledWith('tasks.internal.unshare', expect.anything());
    });

    it('restores view on the job only after taking access back', async () => {
        const h = harness(snapshot());
        h.grants.set('job', 'edit');
        await expect(endPersonTaskOfferAccess({ execute: h.execute, address, accountId: 'sam', scope,
            accessBefore: 'view' }))
            .resolves.toMatchObject({ kind: 'ended' });
        expect(h.calls.map(({ action }) => action)).toEqual([
            'tasks.internal.read', 'tasks.internal.grants', 'tasks.internal.unshare', 'tasks.internal.share',
        ]);
        expect([...h.grants]).toEqual([['job', 'view']]);
    });
});

it('records direct access only and passes the first access read into sharing', async () => {
    const initial = shown(undefined);
    const h = harness(initial);
    let grants = 0;
    const original = h.execute;
    h.execute = (async (action, input) => {
        if (action === 'tasks.internal.grants') {
            grants++;
            return { ok: true, result: { status: 'access', ownerAccountId: 'home', taskId: (input as { taskId: string }).taskId,
                access: 'owner', grants: [{ principal: { kind: 'team', teamId: 'team' }, accessLevel: 'edit', createdByAccountId: 'home', createdAt: 1, display: { name: null } }], ownerDisplayName: null } };
        }
        return original(action, input);
    }) as PersonTaskActions;
    const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } });
    expect(result).toMatchObject({ kind: 'applied', task: { ask: { accessBefore: 'none' } } });
    expect(grants).toBe(2);
});

it('does not share when the direct-grant read fails', async () => {
    const initial = shown(undefined);
    const h = harness(initial);
    const execute: PersonTaskActions = (action, input) => action === 'tasks.internal.grants'
        ? Promise.reject(new Error('grants unavailable')) : h.execute(action, input);
    await expect(changePersonTaskOffer({ execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } }))
        .resolves.toMatchObject({ kind: 'shareFailed', pieces: 0, job: true });
    expect(h.calls.some(call => call.action === 'tasks.internal.share' || call.action === 'tasks.internal.edit')).toBe(false);
});

it('takes a newly stored question back when a piece share fails', async () => {
    const initial = shown(undefined, { group: true });
    const h = harness(initial, { group: true });
    const writes: unknown[] = [];
    const original = h.execute;
    h.execute = async (action, input) => {
        if (action === 'tasks.internal.share' || action === 'tasks.internal.edit') writes.push(input);
        if (action === 'tasks.internal.list') return { ok: true, result: { status: 'ok', scope,
            todos: [{ ...initial, id: 'piece', version: initial.version ?? 1 }],
            undoneOrder: [], completedOrder: [], descendantsOf: { ...address, complete: true } } };
        if (action === 'tasks.internal.share' && (input as { taskId: string }).taskId === 'piece') return { ok: true, result: { status: 'refused', reason: 'task_access_forbidden' } };
        return original(action, input);
    };
    const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } });
    expect(result).toMatchObject({ kind: 'shareFailed', pieces: 1 });
    expect(writes).toEqual([
        expect.objectContaining({ taskId: 'job', accessLevel: 'edit' }),
        expect.objectContaining({ taskId: 'job', ask: { ask: 'sam', accessBefore: 'none' } }),
        expect.objectContaining({ taskId: 'piece', accessLevel: 'edit' }),
        expect.objectContaining({ taskId: 'job', ask: 'take_back' }),
    ]);
    expect(h.getTask().ask).toBeUndefined();
});

it('resumes an open question after reopening and shares only missing pieces', async () => {
    const initial = shown({ to: 'sam', by: 'home', at: 2, accessBefore: 'none' }, { group: true });
    const h = harness(initial, { group: true });
    h.grants.set('job', 'edit');
    await expect(changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } }))
        .resolves.toMatchObject({ kind: 'applied', task: { ask: initial.ask } });
    expect(h.grants.get('piece')).toBe('edit');
    expect(h.calls.filter(call => call.action === 'tasks.internal.share').map(call => call.input)).toEqual([
        expect.objectContaining({ taskId: 'piece' }),
    ]);
    expect(h.getTask()).toEqual(initial);
});

it('asks once more, with the Review, somebody who was asked about the Task alone', async () => {
    const initial = shown({ to: 'sam', by: 'home', at: 2, accessBefore: 'none' });
    const h = harness(initial);
    h.grants.set('job', 'edit');
    const reviewHandover = { reviewId: 'review', roundOrdinal: 3, noteId: 'note' };
    await expect(changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam', reviewHandover } }))
        .resolves.toMatchObject({ kind: 'applied', task: { ask: { to: 'sam', accessBefore: 'none', reviewHandover } } });
});

it.each(['review_handover_recipient_access_required', 'review_handover_task_owned'].flatMap(reason => [
    { reason, before: undefined, shares: ['edit'], ends: 1 },
    { reason, before: 'view' as const, shares: ['edit', 'view'], ends: 1 },
    { reason, before: 'edit' as const, shares: [], ends: 0 },
]))('leaves access as it was ($before) when the Home refuses the Review with $reason', async ({ reason, before, shares, ends }) => {
    const initial = shown(undefined);
    const h = harness(initial, { edit: () => ({ ok: true, result: { status: 'refused', reason } }) });
    if (before) h.grants.set('job', before);
    const change = { ask: 'sam', reviewHandover: { reviewId: 'review', roundOrdinal: 3, noteId: 'note' } };
    const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change });
    expect(result).toMatchObject({ kind: 'refused', reason });
    expect(result.accessKept).toBeUndefined();
    expect([...h.grants]).toEqual(before ? [['job', before]] : []);
    expect(h.calls.filter(call => call.action === 'tasks.internal.share').map(call => (call.input as { accessLevel: AccessLevel }).accessLevel)).toEqual(shares);
    expect(h.calls.filter(call => call.action === 'tasks.internal.unshare')).toHaveLength(ends);
});

it('keeps the access of an open question when adding the Review to it is refused', async () => {
    const initial = shown({ to: 'sam', by: 'home', at: 2, accessBefore: 'none' });
    const h = harness(initial, { edit: () => ({ ok: true, result: { status: 'refused', reason: 'review_handover_recipient_access_required' } }) });
    h.grants.set('job', 'edit');
    const change = { ask: 'sam', reviewHandover: { reviewId: 'review', roundOrdinal: 3, noteId: 'note' } };
    await expect(changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change }))
        .resolves.toMatchObject({ kind: 'refused', task: { ask: { to: 'sam' } } });
    expect([...h.grants]).toEqual([['job', 'edit']]);
    expect(h.calls.some(call => call.action === 'tasks.internal.unshare')).toBe(false);
});

it('can ask after another editor’s Not now without using or ending their access record', async () => {
    const initial = shown({ to: 'sam', by: 'editor', at: 2, answer: 'not_now', accessBefore: 'none' });
    const h = harness(initial);
    h.grants.set('job', 'view');
    await expect(changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } }))
        .resolves.toMatchObject({ kind: 'applied', task: { ask: { by: 'home', accessBefore: 'view' } } });
    expect(h.calls.some(call => call.action === 'tasks.internal.unshare')).toBe(false);
});

it('names both recorded recipients when the answer to replacing a declined question is lost', async () => {
    const initial = shown({ to: 'sam', by: 'home', at: 2, answer: 'not_now', accessBefore: 'none' });
    const h = harness(initial);
    let editSent = false;
    const execute: PersonTaskActions = (action, input) => {
        if (action === 'tasks.internal.edit') {
            editSent = true;
            return Promise.reject(new Error('lost edit answer'));
        }
        if (action === 'tasks.internal.read' && editSent) return Promise.reject(new Error('lost read answer'));
        return h.execute(action, input);
    };
    await expect(changePersonTaskOffer({ execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'eve' } }))
        .resolves.toMatchObject({ kind: 'refused', accessKept: expect.arrayContaining([
            { accountId: 'sam', accessBefore: 'none' }, { accountId: 'eve', accessBefore: 'none' },
        ]) });
    expect(h.calls.some(call => call.action === 'tasks.internal.unshare')).toBe(false);
});

it('does not replace a different question saved while sharing the job', async () => {
    const initial = shown(undefined);
    const h = harness(initial);
    const concurrent = snapshot({ ask: { to: 'eve', by: 'home', at: 2 } }, 2);
    const execute: PersonTaskActions = async (action, input) => {
        const response = await h.execute(action, input);
        if (action === 'tasks.internal.share') h.setTask(concurrent);
        return response;
    };
    await expect(changePersonTaskOffer({ execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } }))
        .resolves.toMatchObject({ kind: 'changed', task: concurrent });
    expect(h.getTask()).toEqual(concurrent);
    expect(h.calls.some(call => call.action === 'tasks.internal.edit')).toBe(false);
});

it.each([false, true])('takes back a question on a second device while the first is sharing (cleanup fails: %s)', async cleanupFails => {
    const initial = shown(undefined, { group: true });
    const h = harness(initial, { group: true });
    const takeBack = () => changePersonTaskOffer({ execute: h.execute, address, shown: h.getTask(), lead: 'lead', scope, change: 'take_back' });
    let withdrawn: Awaited<ReturnType<typeof takeBack>> | undefined;
    const execute: PersonTaskActions = async (action, input) => {
        if (action === 'tasks.internal.share' && (input as { taskId: string }).taskId === 'piece') withdrawn = await takeBack();
        if (action === 'tasks.internal.unshare' && cleanupFails) return { ok: false, errorCode: 'task_access_forbidden', error: 'Task access forbidden' };
        return h.execute(action, input);
    };

    const result = await changePersonTaskOffer({ execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } });

    expect(withdrawn).toMatchObject({ kind: 'applied', accessEnded: ['sam'] });
    expect(h.getTask().ask).toBeUndefined();
    expect(result).toMatchObject({ kind: 'changed', task: h.getTask() });
    if (cleanupFails) {
        expect(result.accessKept).toEqual([{ accountId: 'sam', accessBefore: 'none' }]);
        expect(result.accessEnded).toBeUndefined();
        expect([...h.grants]).toEqual([['piece', 'edit']]);
    } else {
        expect(result.accessEnded).toEqual(['sam']);
        expect([...h.grants]).toEqual([]);
    }
});

it('reports Sam’s access as kept if the Task cannot be read after sharing the pieces', async () => {
    const initial = shown(undefined, { group: true });
    const h = harness(initial, { group: true });
    let sharedPiece = false;
    const execute: PersonTaskActions = async (action, input) => {
        if (action === 'tasks.internal.read' && sharedPiece) throw new Error('lost read answer');
        const result = await h.execute(action, input);
        if (action === 'tasks.internal.share' && (input as { taskId: string }).taskId === 'piece') sharedPiece = true;
        return result;
    };
    await expect(changePersonTaskOffer({ execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } }))
        .resolves.toMatchObject({ kind: 'readFailed', accessKept: [{ accountId: 'sam', accessBefore: 'none' }] });
    expect([...h.grants]).toEqual([['job', 'edit'], ['piece', 'edit']]);
});

it('keeps Sam’s access when the same question is sent on a second device', async () => {
    const initial = shown(undefined, { group: true });
    const h = harness(initial, { group: true });
    const ask = (execute: PersonTaskActions) => changePersonTaskOffer({ execute, address, shown: initial, lead: 'lead', scope, change: { ask: 'sam' } });
    let second: Awaited<ReturnType<typeof ask>> | undefined;
    const execute: PersonTaskActions = async (action, input) => {
        if (action === 'tasks.internal.share' && (input as { taskId: string }).taskId === 'job') second = await ask(h.execute);
        return h.execute(action, input);
    };

    const result = await ask(execute);

    expect(second).toMatchObject({ kind: 'applied' });
    expect(result).toMatchObject({ kind: 'changed', task: { ask: { to: 'sam', accessBefore: 'none' } } });
    expect([...h.grants]).toEqual([['job', 'edit'], ['piece', 'edit']]);
});

it.each(['eve', 'sam'])('asks %s after Sam gives the job back', async recipient => {
    const initial = shown({ to: 'sam', by: 'home', at: 2, answer: 'taken', answeredAt: 3, accessBefore: 'none' }, { owner: 'home' });
    const h = harness(initial);
    h.grants.set('job', 'edit');

    const result = await changePersonTaskOffer({ execute: h.execute, address, shown: initial, lead: 'lead', scope, change: { ask: recipient } });

    expect(result).toMatchObject({ kind: 'applied', task: { ask: { to: recipient, by: 'home', accessBefore: 'none' } } });
    expect(h.getTask().ask?.answer).toBeUndefined();
});

it('ends Sam’s recorded access after Sam gives the job back', async () => {
    const initial = shown({ to: 'sam', by: 'home', at: 2, answer: 'taken', answeredAt: 3, accessBefore: 'none' }, { owner: 'home' });
    const h = harness(initial);
    h.grants.set('job', 'edit');

    const result = await endPersonTaskOfferAccess({ execute: h.execute, address, accountId: 'sam', scope, accessBefore: 'none' });

    expect(result.kind).toBe('ended');
    expect([...h.grants]).toEqual([]);
});
