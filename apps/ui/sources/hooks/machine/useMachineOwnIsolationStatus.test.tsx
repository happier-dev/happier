import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import type { Machine } from '@/sync/domains/state/storageTypes';

const mockExecution = vi.hoisted(() => ({
    ready: false,
    isCurrent: vi.fn(() => false),
    execute: vi.fn(),
    binding: null as null | { scope: { serverId: string; accountId: string }; revision: number },
}));

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => mockExecution,
}));

vi.mock('@/sync/store/hooks', () => ({
    useMachineField: () => null,
}));

vi.mock('@/sync/domains/machines/useMachineDaemonReadTarget', () => ({
    resolveMachineDaemonReadServerId: (serverId?: string | null) => serverId ?? 'server-a',
}));

const { useMachineOwnIsolationStatus } = await import('./useMachineOwnIsolationStatus');

const fixtureMachine: Machine = {
    id: 'machine-1',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    active: true,
    activeAt: 1,
    metadata: null,
    metadataVersion: 1,
    daemonState: null,
    daemonStateVersion: 1,
    isShared: true,
};

afterEach(async () => {
    await standardCleanup();
    mockExecution.ready = false;
    mockExecution.isCurrent.mockReset().mockReturnValue(false);
    mockExecution.execute.mockReset();
    mockExecution.binding = null;
});

describe('useMachineOwnIsolationStatus', () => {
    it('does not report loading indefinitely when execution.ready is false, and reads status once ready becomes true', async () => {
        const resolvedStatus = {
            protection: 'shared_user' as const,
            status: {
                kind: 'effective' as const,
                platform: 'linux' as const,
                agentUser: 'happier-agent' as const,
            },
        };
        mockExecution.execute.mockResolvedValue({ ok: true, result: resolvedStatus });

        const hook = await renderHook(() => useMachineOwnIsolationStatus({
            machineId: 'machine-1',
            machine: fixtureMachine,
            serverId: 'server-a',
            enabled: true,
        }));

        // When execution.ready is false, the effect skips readStatus and must not report loading: true.
        expect(hook.getCurrent().loading).toBe(false);
        expect(hook.getCurrent().status).toBeNull();
        expect(mockExecution.execute).not.toHaveBeenCalled();

        // Once execution.ready transitions to true, the effect fires readStatus and settles.
        mockExecution.ready = true;
        mockExecution.isCurrent.mockReturnValue(true);
        mockExecution.binding = { scope: { serverId: 'server-a', accountId: 'acct-1' }, revision: 1 };

        await act(async () => {
            await hook.rerender();
        });

        await vi.waitFor(() => {
            expect(mockExecution.execute).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent().loading).toBe(false);
            expect(hook.getCurrent().status).toEqual(resolvedStatus);
        });
    });
});
