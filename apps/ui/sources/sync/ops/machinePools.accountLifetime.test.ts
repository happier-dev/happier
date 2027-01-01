import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachinePoolPrivateViewV1, MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { switchConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { refreshMachinePools } from './machinePools';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

const initialStorageState = getStorage().getState();
const boundary = {
    activeServerId: '',
    backgroundServerId: '',
    pendingResponses: [] as Array<{ url: string; resolve(response: Response): void }>,
};

// Releasing an acquired transport is genuinely asynchronous for the Home carrier. The real
// transport is preserved; only its release is held open so an Account switch can land inside it.
const transportBoundary = vi.hoisted(() => ({
    delayRelease: false,
    pendingReleases: [] as Array<() => void>,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport', async (importOriginal) => {
    type TransportModule = typeof import('@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport');
    const actual = await importOriginal<TransportModule>();
    return {
        ...actual,
        resolveServerScopedTransport: async (args: Parameters<TransportModule['resolveServerScopedTransport']>[0]) => {
            const transport = await actual.resolveServerScopedTransport(args);
            return {
                ...transport,
                release: async () => {
                    if (transportBoundary.delayRelease) {
                        await new Promise<void>((resolve) => transportBoundary.pendingReleases.push(resolve));
                    }
                    await transport.release();
                },
            };
        },
    };
});

const alicePool = {
    pool: {
        id: '00000000-0000-4000-8000-000000000001', name: 'Alice private pool',
        description: null, revision: 1, createdAt: 1, updatedAt: 1, members: [],
    },
    availability: { state: 'known' as const, connectedCount: 0, enabledCount: 0 },
} satisfies MachinePoolViewV1;

const alicePoolWire = {
    pool: {
        ...alicePool.pool,
        name: { kind: 'available' as const, label: {
            content: { t: 'plain' as const, v: alicePool.pool.name }, recipientEnvelope: null,
        } },
    },
    availability: alicePool.availability,
} satisfies MachinePoolPrivateViewV1;

const machinePoolsFeatures = { features: { machines: { enabled: true, pools: { enabled: true } } }, capabilities: {} };

async function enableMachinePoolsFeatures(serverIds: readonly string[]): Promise<void> {
    for (const serverId of serverIds) await getServerFeaturesSnapshot({ serverId, force: true });
}

const bobToken = `e30.${btoa(JSON.stringify({ sub: 'bob' }))}.signature`;

/**
 * A captured Action Account retires on a credential replacement for its Home, not on a
 * focused display-scope change (af4706f44d). Switch the same Home to Bob the way sign-in does.
 */
async function switchActiveHomeToBob(): Promise<void> {
    getStorage().getState().activateProfileScope({ serverId: boundary.activeServerId, accountId: 'bob' });
    vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue({ token: bobToken });
    expect(await TokenStorage.setCredentialsForServerUrl('https://home-a.test', { serverId: boundary.activeServerId }, { token: bobToken })).toBe(true);
}

// Home reads this boundary does not serve, named in the waiting assertion instead of lost in a rejection.
const unexpectedPaths: string[] = [];

describe('machine pool Account lifetime', () => {
    beforeEach(async () => {
        await loadSyncSingletonForTests();
        // Module loading is outside the Account switch timing under test.
        await import('./actions/defaultActionExecutor');
        // The previous case's Home may still be marked unreachable, and a read during the switch below must be answered.
        await resetServerReachabilitySupervisors();
        setRuntimeFetch(async (url) => {
            const value = String(url);
            const pathname = new URL(value).pathname;
            if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 0 }));
            if (pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json(machinePoolsFeatures);
            if (pathname === '/v1/machines/pools/list') {
                return await new Promise<Response>((resolve) => boundary.pendingResponses.push({ url: value, resolve }));
            }
            // The Home answers a read it does not serve; a thrown one would mark the whole Home unreachable.
            unexpectedPaths.push(pathname);
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        retireActiveServerAccountScopeLifetime();
        resetServerFeaturesClientForTests();
        getStorage().setState(initialStorageState, true);
        boundary.activeServerId = (await upsertAndActivateServer({ serverUrl: 'https://home-a.test', name: 'Focused Home' })).id;
        boundary.backgroundServerId = (await upsertServerProfile({ serverUrl: 'https://home-b.test', name: 'Background Home' })).id;
        // Selecting a Home is not applying it: the Account lifetime this suite
        // switches only exists once the real connection owner has published an
        // applied runtime. The credential store is still untouched here, so the
        // genuine switch lifecycle runs without starting authenticated Sync.
        await switchConnectionToActiveServer();
        // The previous case signed Bob in, which withdrew this Home until its new sign-in is applied.
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        boundary.pendingResponses.length = 0;
        transportBoundary.delayRelease = false;
        transportBoundary.pendingReleases.length = 0;
        getStorage().getState().activateProfileScope({ serverId: boundary.activeServerId, accountId: 'alice' });
        getStorage().setState({ settingsScope: { serverId: boundary.activeServerId, accountId: 'alice' } });
        getStorage().setState({ machinePoolListByServerId: {}, machinePoolListStatusByServerId: {} });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: `e30.${btoa(JSON.stringify({ sub: 'alice' }))}.signature` });
        await enableMachinePoolsFeatures([boundary.activeServerId, boundary.backgroundServerId]);
    });

    afterEach(() => {
        retireActiveServerAccountScopeLifetime(); resetRuntimeFetch(); resetServerFeaturesClientForTests();
        vi.restoreAllMocks();
    });

    it('publishes labels that become readable at the same revision and retains an identical refresh', async () => {
        const serverId = boundary.activeServerId;
        const readRows = () => getStorage().getState().machinePoolListByServerId[serverId];
        const unavailable = {
            ...alicePoolWire, pool: { ...alicePoolWire.pool, name: { kind: 'unavailable' }, description: { kind: 'unavailable' } },
        } satisfies MachinePoolPrivateViewV1;
        const repaired = {
            ...alicePoolWire, pool: { ...alicePoolWire.pool, description: {
                kind: 'available', label: { content: { t: 'plain', v: 'Pool description' }, recipientEnvelope: null },
            } },
        } satisfies MachinePoolPrivateViewV1;
        async function refresh(pool: MachinePoolPrivateViewV1) {
            const index = boundary.pendingResponses.length;
            const pending = refreshMachinePools(serverId);
            await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(index + 1));
            boundary.pendingResponses[index]!.resolve(Response.json({ pools: [pool] }));
            return pending;
        }

        const [initial] = await refresh(unavailable);
        expect(initial?.pool.name).not.toBe(alicePool.pool.name);
        expect(initial?.pool.description).toBeNull();
        expect(readRows()).toEqual([initial]);

        const [opened] = await refresh(repaired);
        expect(opened?.pool).toMatchObject({ name: alicePool.pool.name, description: 'Pool description', revision: initial?.pool.revision });
        expect(readRows()).toEqual([opened]);
        const updatedRows = readRows();

        await refresh(repaired);
        expect(readRows()).toBe(updatedRows);
    });

    it('does not publish an Alice response after the same Home switches to Bob', async () => {
        unexpectedPaths.length = 0;
        const pending = refreshMachinePools(boundary.activeServerId);
        await vi.waitFor(() => expect(boundary.pendingResponses, `unexpected Home reads: ${unexpectedPaths.join(', ')}`).toHaveLength(1));

        await switchActiveHomeToBob();
        boundary.pendingResponses[0]?.resolve(Response.json({ pools: [alicePoolWire] }));

        await expect(pending).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        expect(getStorage().getState().machinePoolListByServerId[boundary.activeServerId]).toBeUndefined();
    });

    it('does not admit an Alice intent after an Account switch before the Action executor loads', async () => {
        // Alice's focused admission settings are already in storage, so the capture's credential
        // read is the pre-executor boundary: hold it so Bob signs in while Alice's Account is captured.
        let releaseCredentials!: () => void;
        const credentialsHeld = new Promise<void>((resolve) => { releaseCredentials = resolve; });
        let credentialsRequested!: () => void;
        const credentialsReached = new Promise<void>((resolve) => { credentialsRequested = resolve; });
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockImplementation(async () => {
            credentialsRequested();
            await credentialsHeld;
            return { token: `e30.${btoa(JSON.stringify({ sub: 'alice' }))}.signature` };
        });
        setRuntimeFetch(async (url) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 0 }));
            if (pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json(machinePoolsFeatures);
            boundary.pendingResponses.push({ url: String(url), resolve: () => {} });
            return Response.json({ pools: [alicePoolWire] });
        });
        const pending = refreshMachinePools(boundary.activeServerId);
        await credentialsReached;
        await switchActiveHomeToBob();
        releaseCredentials();

        await expect(pending).rejects.toMatchObject({ errorCode: 'action_account_scope_changed' });
        expect(boundary.pendingResponses).toHaveLength(0);
        expect(getStorage().getState().machinePoolListByServerId[boundary.activeServerId]).toBeUndefined();
    });

    it('does not publish an Alice response when the same Home switches to Bob while the transport releases', async () => {
        const pending = refreshMachinePools(boundary.activeServerId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
        transportBoundary.delayRelease = true;
        boundary.pendingResponses[0]?.resolve(Response.json({ pools: [alicePoolWire] }));
        await vi.waitFor(() => expect(transportBoundary.pendingReleases.length).toBeGreaterThan(0));

        await switchActiveHomeToBob();
        for (const release of transportBoundary.pendingReleases) release();

        await expect(pending).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        expect(getStorage().getState().machinePoolListByServerId[boundary.activeServerId]).toBeUndefined();
        expect(getStorage().getState().machinePoolListStatusByServerId[boundary.activeServerId]).not.toBe('error');
    });

    it('does not publish a failed Alice refresh as the next Account Home status', async () => {
        const pending = refreshMachinePools(boundary.activeServerId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
        transportBoundary.delayRelease = true;
        boundary.pendingResponses[0]?.resolve(Response.json({ code: 'internal' }, { status: 500 }));
        await vi.waitFor(() => expect(transportBoundary.pendingReleases.length).toBeGreaterThan(0));

        await switchActiveHomeToBob();
        for (const release of transportBoundary.pendingReleases) release();

        await expect(pending).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        expect(getStorage().getState().machinePoolListStatusByServerId[boundary.activeServerId]).not.toBe('error');
    });

    it('does not bind a background Home request to the focused Home Account lifetime', async () => {
        const pending = refreshMachinePools(boundary.backgroundServerId);
        await vi.waitFor(() => expect(boundary.pendingResponses).toHaveLength(1));
        expect(new URL(boundary.pendingResponses[0]!.url).origin).toBe('https://home-b.test');

        getStorage().getState().activateProfileScope({ serverId: boundary.activeServerId, accountId: 'bob' });
        boundary.pendingResponses[0]?.resolve(Response.json({ pools: [alicePoolWire] }));

        await expect(pending).resolves.toEqual([alicePool]);
        expect(getStorage().getState().machinePoolListByServerId[boundary.backgroundServerId]).toEqual([alicePool]);
    });

    it('projects the shared signed-out Action context as signed out without replacing retained rows', async () => {
        getStorage().setState({ machinePoolListByServerId: { [boundary.activeServerId]: [alicePool] } });
        vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue(null);

        await expect(refreshMachinePools(boundary.activeServerId)).rejects.toThrow('action_home_signed_out');

        expect(getStorage().getState().machinePoolListStatusByServerId[boundary.activeServerId]).toBe('signedOut');
        expect(getStorage().getState().machinePoolListByServerId[boundary.activeServerId]).toEqual([alicePool]);
    });
});
