import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { describe, expect, it, vi } from 'vitest';
import { prepareComposerTaskStartV1 } from './prepareComposerTaskStart';

const entryRef = {
    source: { pluginId: 'happier.triage', localId: 'internal' },
    kindId: 'task', collisionScope: 'account:owner', entryId: 'task-1',
};

describe('prepareComposerTaskStartV1', () => {
    it.each([
        { displayName: 'session', baseRef: 'chosen' },
        { displayName: 'session', baseRef: 'chosen', automatic: true },
        { displayName: 'chosen', baseRef: null, branchMode: 'existing' },
    ] as const)('honors the picked branch for %o', async (choice) => {
        const scope = { accountId: 'owner', serverId: 'home' };
        const task = { ownerAccountId: 'owner', taskId: 'task-1' };
        const execute = vi.fn(async (_id: 'tasks.internal.read', input: unknown) => ({
            ok: true as const,
            result: (input as { start: { base?: { kind: string; ref: string } } }).start.base?.ref === 'chosen'
                ? { status: 'applied', scope, todo: { ...createTodoItemV1({ id: task.taskId, title: 'Task' }, 1), version: 4 },
                    start: { task, scope, version: 4, base: { source: 'composer', ref: 'chosen' } } }
                : { status: 'applied', scope, todo: { ...createTodoItemV1({ id: task.taskId, title: 'Task' }, 1), version: 4 },
                    start: { task, scope, version: 4, base: { source: 'predecessor', ref: 'earlier-branch',
                        predecessor: { ownerAccountId: 'owner', taskId: 'predecessor' } } } },
        }));
        const result = await prepareComposerTaskStartV1({
            entryRef, accountId: scope.accountId, take: { expectedVersion: 4 },
            checkoutCreation: { kind: 'git_worktree', ...choice }, execute,
        });
        expect(result).toMatchObject({ ok: true, checkoutCreation: { ...choice, required: true } });
        expect(execute.mock.calls[0]?.[1]).toHaveProperty('start', { expectedVersion: 4, base: { kind: 'branch', ref: 'chosen' } });
    });

    it('starts anew after changes were asked for', async () => {
        const scope = { accountId: 'owner', serverId: 'home' };
        const task = { ownerAccountId: 'owner', taskId: 'task-1' };
        const execute = vi.fn(async (_actionId: 'tasks.internal.read', _input: unknown) => ({
            ok: true as const, result: { status: 'applied', scope,
                todo: { ...createTodoItemV1({ id: task.taskId, title: 'Task' }, 1), version: 4 },
                start: { task, scope, version: 4, base: { source: 'project' } } },
        }));

        const result = await prepareComposerTaskStartV1({
            entryRef, accountId: 'owner',
            take: { expectedVersion: 4, replaceAttempt: { sessionId: 'earlier' }, requestChanges: true },
            checkoutCreation: { kind: 'git_worktree', displayName: 'session', baseRef: null }, execute,
        });

        expect(result).toMatchObject({ ok: true });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('passes the owner admission refusal through before native start', async () => {
        const refusal = { status: 'refused' as const, reason: 'task_base_unavailable',
            baseUnavailable: { predecessor: { ownerAccountId: 'owner', taskId: 'task-1' }, choices: ['branch', 'default'] as const } };
        const execute = vi.fn(async (_actionId: 'tasks.internal.read', input: unknown) => ({
            ok: true as const, result: refusal, input,
        }));

        const result = await prepareComposerTaskStartV1({
            entryRef, accountId: 'owner', take: { expectedVersion: 4 },
            checkoutCreation: { kind: 'git_worktree', displayName: 'session', baseRef: null }, execute,
        });

        expect(result).toEqual({ ok: false, refusal });
        expect(execute).toHaveBeenCalledOnce();
        expect(execute.mock.calls[0]?.[1]).toEqual({
            ownerAccountId: 'owner', taskId: 'task-1', start: { expectedVersion: 4 },
        });
    });
});
