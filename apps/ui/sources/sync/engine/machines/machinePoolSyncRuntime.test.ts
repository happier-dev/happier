import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachinePoolPrivateViewV1 } from '@happier-dev/protocol/machines/pools/v1';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';

import { createMachinePoolPrivateViewFixture, createMachinePoolViewFixture } from '@/dev/testkit/fixtures/machinePoolFixtures';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { invalidateMachinePoolProjection, observeMachinePoolProjection, resetMachinePoolProjectionForTests } from './machinePoolProjection';
import { resetMachinePoolSyncRuntimeForTests, useMachinePoolProjectionSync } from './machinePoolSyncRuntime';
import { applyPlannedChangeActions } from '@/sync/runtime/orchestration/changesApplier';
import { planSyncActionsFromChanges } from '@/sync/runtime/orchestration/changesPlanner';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const initialStorageState = getStorage().getState();
const boundary = {
    serverId: '',
    listRequests: 0,
    pendingResponses: [] as Array<(response: Response) => void>,
};

const poolWire = (name: string, revision: number): MachinePoolPrivateViewV1 =>
    createMachinePoolPrivateViewFixture(createMachinePoolViewFixture({ name, revision }));

async function enableMachinePoolsFeature(serverId: string): Promise<void> {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
        features: { machines: { enabled: true, pools: { enabled: true } } },
        capabilities: {},
    })));
    await getServerFeaturesSnapshot({ serverId, force: true });
}

describe('machinePoolSyncRuntime', () => {
    beforeEach(async () => {
        retireActiveServerAccountScopeLifetime();
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        getStorage().setState(initialStorageState, true);
        boundary.serverId = (await upsertAndActivateServer({ serverUrl: 'https://home-replay.test', name: 'Replay Home' })).id;
        boundary.listRequests = 0;
        boundary.pendingResponses.length = 0;
        getStorage().getState().activateProfileScope({ serverId: boundary.serverId, accountId: 'account-a' });
        getStorage().setState({ machinePoolListByServerId: {}, machinePoolListStatusByServerId: {} });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: createAccountTokenForTests('account-a') });
        await enableMachinePoolsFeature(boundary.serverId);
        setRuntimeFetch(async (url) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return await fetch(url);
            if (pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (pathname === '/v1/account/encryption/currentness') {
                return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 });
            }
            if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
            if (pathname === '/v1/machines/pools/list') {
                boundary.listRequests += 1;
                return await new Promise<Response>((resolve) => boundary.pendingResponses.push(resolve));
            }
            throw new Error(`Unexpected Machine Pool request: ${pathname}`);
        });
    });

    afterEach(() => {
        resetMachinePoolSyncRuntimeForTests();
        publishAppliedActiveServerRuntimeAvailability(false);
        retireActiveServerAccountScopeLifetime(); resetRuntimeFetch(); resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        vi.restoreAllMocks(); vi.unstubAllGlobals();
    });

    it('lets the focused change planner refresh Pools once while unrelated exact wakes retain their answer', async () => {
        const release = observeMachinePoolProjection(boundary.serverId);
        try {
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
            boundary.pendingResponses[0]?.(Response.json({ pools: [poolWire('Initial', 1)] }));
            await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
            const initialPools = getStorage().getState().machinePoolListByServerId[boundary.serverId];

            const applyPage = (kind: 'session' | 'machinePool', cursor: number) => {
                const planned = planSyncActionsFromChanges([{ cursor, kind, entityId: `${kind}-a`, changedAt: cursor, hint: null }]);
                return applyPlannedChangeActions({
                    planned,
                    credentials: { token: createAccountTokenForTests('account-a') },
                    isSessionMessagesLoaded: () => false,
                    publishAccountChanges: changes => publishHomeAccountChange(boundary.serverId, changes.map(change => change.entityId)),
                    invalidate: { machinePools: () => invalidateMachinePoolProjection(boundary.serverId) },
                    invalidateMessagesForSession: async () => {},
                    invalidateScmStatusForSession: () => {},
                    applyTodoSocketUpdates: async () => {},
                    kvBulkGet: async () => ({ values: [] }),
                });
            };
            for (let cursor = 1; cursor <= 20; cursor += 1) await applyPage('session', cursor);
            expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle');
            expect(getStorage().getState().machinePoolListByServerId[boundary.serverId]).toBe(initialPools);
            expect(boundary.listRequests).toBe(1);

            const changed = applyPage('machinePool', 21);
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(2));
            boundary.pendingResponses[1]?.(Response.json({ pools: [poolWire('Changed', 2)] }));
            expect(await changed).toMatchObject({ status: 'complete', safeAdvanceCursor: '21' });
            expect(boundary.listRequests).toBe(2);
            expect(getStorage().getState().machinePoolListByServerId[boundary.serverId]?.[0]?.pool.name).toBe('Changed');

            publishHomeAccountChange(boundary.serverId);
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(3));
            boundary.pendingResponses[2]?.(Response.json({ pools: [poolWire('Reconnected', 3)] }));
            await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
            expect(getStorage().getState().machinePoolListByServerId[boundary.serverId]?.[0]?.pool.name).toBe('Reconnected');

            publishHomeAccountChange(boundary.serverId, ['self']);
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(4));
            boundary.pendingResponses[3]?.(Response.json({ pools: [poolWire('Account changed', 4)] }));
            await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
            expect(getStorage().getState().machinePoolListByServerId[boundary.serverId]?.[0]?.pool.name).toBe('Account changed');
        } finally {
            release();
        }
    });

    it('refreshes the visible pool audience once for a Team membership wake', async () => {
        const release = observeMachinePoolProjection(boundary.serverId);
        try {
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
            boundary.pendingResponses[0]?.(Response.json({ pools: [poolWire('Team builders', 1)] }));
            await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
            for (let i = 0; i < 20; i += 1) publishHomeAccountChange(boundary.serverId, ['unrelated-session']);
            expect(boundary.listRequests).toBe(1);
            publishHomeAccountChange(boundary.serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(2));
            boundary.pendingResponses[1]?.(Response.json({ pools: [] }));
            await vi.waitFor(() => expect(getStorage().getState().machinePoolListByServerId[boundary.serverId]).toEqual([]));
            expect(boundary.listRequests).toBe(2);
        } finally { release(); }
    });

    it('replays an invalidation received during a list request and publishes the fresh cycle', async () => {
        const first = invalidateMachinePoolProjection(boundary.serverId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
        expect(boundary.listRequests).toBe(1);
        const second = invalidateMachinePoolProjection(boundary.serverId);

        boundary.pendingResponses[0]?.(Response.json({ pools: [poolWire('Stale', 1)] }));
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(2));
        boundary.pendingResponses[1]?.(Response.json({ pools: [poolWire('Fresh', 2)] }));

        await Promise.all([first, second]);
        expect(getStorage().getState().machinePoolListByServerId[boundary.serverId]?.[0]?.pool.name).toBe('Fresh');
    });

    it('holds the Machine Pool change checkpoint when its HTTP refresh fails', async () => {
        setRuntimeFetch(async (url) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (pathname === '/v1/account/encryption/currentness') {
                return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 });
            }
            if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
            if (pathname === '/v1/machines/pools/list') {
                boundary.listRequests += 1;
                return Response.json({ code: 'temporarily_unavailable' }, { status: 503 });
            }
            throw new Error(`Unexpected Machine Pool request: ${pathname}`);
        });
        const planned = planSyncActionsFromChanges([{
            cursor: 1,
            kind: 'machinePool',
            entityId: 'pool-a',
            changedAt: 1,
            hint: null,
        }]);

        const result = await applyPlannedChangeActions({
            planned,
            credentials: { token: createAccountTokenForTests('account-a') },
            isSessionMessagesLoaded: () => false,
            invalidate: { machinePools: () => invalidateMachinePoolProjection(boundary.serverId) },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            applyTodoSocketUpdates: async () => {},
            kvBulkGet: async () => ({ values: [] }),
        });

        expect(boundary.listRequests).toBe(1);
        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
    });

    it('holds a Pool checkpoint after failed feature discovery and advances it after a disabled answer', async () => {
        resetServerFeaturesClientForTests();
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 503 })));
        const planned = planSyncActionsFromChanges([
            { cursor: 1, kind: 'machinePool', entityId: 'pool-a', changedAt: 1, hint: null },
        ]);
        const applyPage = () => applyPlannedChangeActions({
            planned,
            credentials: { token: createAccountTokenForTests('account-a') },
            isSessionMessagesLoaded: () => false,
            invalidate: { machinePools: () => invalidateMachinePoolProjection(boundary.serverId, { forceFeatures: true }) },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            applyTodoSocketUpdates: async () => {},
            kvBulkGet: async () => ({ values: [] }),
        });

        expect(await applyPage()).toMatchObject({ status: 'partial', safeAdvanceCursor: null, blockedCursor: '1' });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({
            features: { machines: { enabled: true, pools: { enabled: false } } }, capabilities: {},
        })));
        expect(await applyPage()).toMatchObject({ status: 'complete', safeAdvanceCursor: '1' });
        expect(boundary.listRequests).toBe(0);
    });

    it('retains a settled projection across unmount/remount while honoring unmounted invalidations and scope isolation', async () => {
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const firstRelease = observeMachinePoolProjection(boundary.serverId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
        boundary.pendingResponses[0]?.(Response.json({ pools: [] }));
        await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
        expect(boundary.listRequests).toBe(1);
        firstRelease();
        expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle');

        // Re-observing without any invalidation reuses the settled projection (0 extra list calls).
        const secondRelease = observeMachinePoolProjection(boundary.serverId);
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(boundary.listRequests).toBe(1);
        secondRelease();

        // A foreign Home invalidation/wake while unmounted does not invalidate this Home's retained projection.
        const otherServerId = (await upsertServerProfile({ serverUrl: 'https://other-home.test', name: 'Other Home' })).id;
        invalidateAccountEncryptionModeCache({ serverId: otherServerId });
        publishHomeAccountChange(otherServerId);
        const thirdRelease = observeMachinePoolProjection(boundary.serverId);
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(boundary.listRequests).toBe(1);
        thirdRelease();

        // A real catalog invalidation while unmounted triggers no background fetch, then refetches on next observe.
        invalidateAccountEncryptionModeCache({ serverId: boundary.serverId });
        expect(boundary.listRequests).toBe(1);
        const fourthRelease = observeMachinePoolProjection(boundary.serverId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(2));
        boundary.pendingResponses[1]?.(Response.json({ pools: [poolWire('After catalog invalidation', 2)] }));
        await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
        expect(boundary.listRequests).toBe(2);
        fourthRelease();

        // A pool-relevant Home wake while unmounted also refetches on next observe.
        publishHomeAccountChange(boundary.serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        expect(boundary.listRequests).toBe(2);
        const fifthRelease = observeMachinePoolProjection(boundary.serverId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(3));
        boundary.pendingResponses[2]?.(Response.json({ pools: [poolWire('After team wake', 3)] }));
        await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
        expect(boundary.listRequests).toBe(3);
        fifthRelease();

        // Retiring the active Account scope while unmounted forces a fresh read on next observe.
        retireActiveServerAccountScopeLifetime();
        expect(boundary.listRequests).toBe(3);
        const sixthRelease = observeMachinePoolProjection(boundary.serverId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(4));
        boundary.pendingResponses[3]?.(Response.json({ pools: [poolWire('After scope retirement', 4)] }));
        await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
        expect(boundary.listRequests).toBe(4);
        sixthRelease();
    });

    it('does not reissue /v1/machines/pools/list when the active Account lifetime publishes for an already-hydrated Account', async () => {
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: null });
        retireActiveServerAccountScopeLifetime();
        const hook = await renderHook(() => {
            const status = getStorage()(state => state.machinePoolListStatusByServerId[boundary.serverId]);
            return useMachinePoolProjectionSync([{
                serverId: boundary.serverId,
                machineLifecycle: { structuralKey: '', structuralFactsById: new Map(), settledPoolMemberIds: null, memberActivityById: new Map() },
                transportEnabled: true,
                needsHydration: status !== 'idle',
            }]);
        });
        try {
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
            boundary.pendingResponses[0]?.(Response.json({ pools: [poolWire('Settled', 1)] }));
            await vi.waitFor(() => expect(getStorage().getState().machinePoolListStatusByServerId[boundary.serverId]).toBe('idle'));
            expect(boundary.listRequests).toBe(1);

            // Mounting the active Account scope lifetime for the same Account that already settled must not fire a duplicate list request.
            await act(async () => {
                getStorage().getState().activateProfileScope({ serverId: boundary.serverId, accountId: 'account-a' });
            });
            await new Promise((resolve) => setTimeout(resolve, 25));
            expect(boundary.listRequests).toBe(1);
        } finally {
            await hook.unmount();
        }
    });
});
