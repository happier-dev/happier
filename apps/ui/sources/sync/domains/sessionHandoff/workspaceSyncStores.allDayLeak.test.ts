import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createWorkspaceSyncHarness } from '@/dev/testkit/harness/workspaceSyncHarness';

const listWorkspaceSyncConflicts = vi.hoisted(() => vi.fn());

const workspace = createWorkspaceSyncHarness(async (input) => {
    if (input.method !== RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
        throw new Error(`Unexpected RPC: ${input.method}`);
    }
    const payload = input.payload as Readonly<{ relationshipId: string; cursor?: string }>;
    return await listWorkspaceSyncConflicts({
        controllerMachineId: input.machineId,
        relationshipId: payload.relationshipId,
        ...(payload.cursor ? { cursor: payload.cursor } : {}),
    });
});
await workspace.ready;

const {
    getWorkspaceSyncConflictSnapshot,
    invalidateWorkspaceSyncConflicts,
    refreshWorkspaceSyncConflicts,
    resetWorkspaceSyncConflictStoreForTests,
    subscribeWorkspaceSyncConflicts,
} = await import('./workspaceSyncConflictStore');
const {
    applyWorkspaceSyncEngineReadinessEvent,
    getWorkspaceSyncEngineReadinessSnapshot,
    resetWorkspaceSyncEngineReadinessStoreForTests,
    subscribeWorkspaceSyncEngineReadiness,
} = await import('./workspaceSyncEngineReadinessStore');

describe('workspace sync stores all-day memory bounds', () => {
    beforeEach(async () => {
        await workspace.reset();
        listWorkspaceSyncConflicts.mockReset();
        resetWorkspaceSyncConflictStoreForTests();
        resetWorkspaceSyncEngineReadinessStoreForTests();
    });

    afterEach(async () => {
        resetWorkspaceSyncConflictStoreForTests();
        resetWorkspaceSyncEngineReadinessStoreForTests();
        await workspace.dispose();
    });

    it('evicts oldest unsubscribed conflict lists while retaining subscribed scopes and avoiding read-side insertion', async () => {
        const pinnedScope = {
            serverId: workspace.serverId,
            relationshipId: 'rel-pinned',
            controllerMachineId: 'machine-a',
        } as const;
        listWorkspaceSyncConflicts.mockImplementation(async ({ relationshipId }: { relationshipId: string }) => ({
            status: 'page',
            relationshipId,
            totalCount: 1,
            nextCursor: null,
            conflicts: [{
                relationshipId,
                path: `${relationshipId}/conflict.txt`,
                alpha: { kind: 'file' },
                beta: { kind: 'file' },
            }],
        }));

        const unsubscribePinned = subscribeWorkspaceSyncConflicts(pinnedScope, () => {});
        await refreshWorkspaceSyncConflicts(pinnedScope);

        const totalUnsubscribed = 80;
        for (let i = 0; i < totalUnsubscribed; i += 1) {
            await refreshWorkspaceSyncConflicts({
                serverId: workspace.serverId,
                relationshipId: `rel-${i}`,
                controllerMachineId: 'machine-a',
            });
        }

        // Actively subscribed scope is never evicted.
        expect(getWorkspaceSyncConflictSnapshot(pinnedScope).list?.conflicts[0]?.path).toBe('rel-pinned/conflict.txt');

        // Most recent unsubscribed scope stays cached for warm reopen.
        const newestScope = {
            serverId: workspace.serverId,
            relationshipId: `rel-${totalUnsubscribed - 1}`,
            controllerMachineId: 'machine-a',
        } as const;
        expect(getWorkspaceSyncConflictSnapshot(newestScope).list?.conflicts[0]?.path)
            .toBe(`rel-${totalUnsubscribed - 1}/conflict.txt`);

        // Oldest unsubscribed scope was evicted so conflict lists cannot grow without bound.
        const oldestScope = {
            serverId: workspace.serverId,
            relationshipId: 'rel-0',
            controllerMachineId: 'machine-a',
        } as const;
        expect(getWorkspaceSyncConflictSnapshot(oldestScope)).toMatchObject({ phase: 'idle', list: null });

        // Reading or invalidating 500 unknown scopes must not pollute the map or evict the newest cached scope.
        for (let i = 0; i < 500; i += 1) {
            const unknownScope = {
                serverId: workspace.serverId,
                relationshipId: `unknown-${i}`,
                controllerMachineId: 'machine-a',
            } as const;
            expect(getWorkspaceSyncConflictSnapshot(unknownScope).phase).toBe('idle');
            invalidateWorkspaceSyncConflicts(unknownScope);
        }
        expect(getWorkspaceSyncConflictSnapshot(newestScope).list?.conflicts[0]?.path)
            .toBe(`rel-${totalUnsubscribed - 1}/conflict.txt`);

        unsubscribePinned();
    });

    it('bounds unsubscribed engine readiness entries while preserving actively subscribed machines', () => {
        const pinnedMachine = { serverId: 'home-1', machineId: 'machine-pinned' } as const;
        const unsubscribePinned = subscribeWorkspaceSyncEngineReadiness(pinnedMachine, () => {});
        applyWorkspaceSyncEngineReadinessEvent(pinnedMachine, {
            engine: { state: 'ready' },
            carrier: { state: 'ready' },
        });

        const totalMachines = 120;
        for (let i = 0; i < totalMachines; i += 1) {
            applyWorkspaceSyncEngineReadinessEvent(
                { serverId: 'home-1', machineId: `machine-${i}` },
                { engine: { state: 'ready' }, carrier: { state: 'ready' } },
            );
        }

        // Subscribed machine and newest machine stay retained.
        expect(getWorkspaceSyncEngineReadinessSnapshot(pinnedMachine).phase).toBe('ready');
        expect(getWorkspaceSyncEngineReadinessSnapshot({
            serverId: 'home-1',
            machineId: `machine-${totalMachines - 1}`,
        }).phase).toBe('ready');

        // Oldest unsubscribed machine was evicted back to idle.
        expect(getWorkspaceSyncEngineReadinessSnapshot({
            serverId: 'home-1',
            machineId: 'machine-0',
        }).phase).toBe('idle');

        // Pure snapshot reads of 500 unknown machines must not evict recent readiness entries.
        for (let i = 0; i < 500; i += 1) {
            expect(getWorkspaceSyncEngineReadinessSnapshot({
                serverId: 'home-1',
                machineId: `unknown-${i}`,
            }).phase).toBe('idle');
        }
        expect(getWorkspaceSyncEngineReadinessSnapshot({
            serverId: 'home-1',
            machineId: `machine-${totalMachines - 1}`,
        }).phase).toBe('ready');

        unsubscribePinned();
    });
});
