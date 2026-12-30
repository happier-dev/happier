import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const h = await createConcurrentCacheNetworkHarness('addressed-workflow');
const { useServerCredentialAccountScopeDisplayBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { getHomeAccountChangeDemandedServerIds } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { useWorkflowPluginSource } = await import('./workflowLibraryReads');
const workflow = 'plugin:external.recipe/review';
const machineId = 'recipe-machine-b';

function useAddressedWorkflow(serverId: string = h.homeB.id) {
    const { displayBinding } = useServerCredentialAccountScopeDisplayBinding(serverId);
    return useWorkflowPluginSource(workflow, true, displayBinding);
}

function machineReads() {
    return h.requests('/v1/machines').filter(({ url }) => url.origin === h.homeB.serverUrl);
}

function backgroundSocket() {
    const socket = h.network.socketBoundaries.find(({ serverUrl }) => serverUrl === h.homeB.serverUrl);
    expect(socket).toBeDefined();
    return socket!.socket;
}

function sessionReads() {
    return h.httpRequests.filter(({ url }) => url.origin === h.homeB.serverUrl && /^\/v[12]\/sessions/.test(url.pathname));
}

beforeEach(async () => {
    await h.reset();
    await h.select([h.homeA.id]);
    await h.startFocused();
    // The app mounts this owner alongside auth. The focused-sync harness only starts Sync.
    h.startConcurrentSessionCacheSync();
    h.setMachines(h.homeB, [createPlainMachineRowFixture({
        id: machineId, accountId: h.homeB.accountId,
        machine: createMachineFixture({ id: machineId, activeAt: Date.now(),
            daemonState: { status: 'running', pid: 17, contributionRegistryProjectionRevision: 0 } }),
    })]);
    h.network.setRpcResponder(async (request) => {
        expect(request).toMatchObject({
            serverUrl: h.homeB.serverUrl, token: h.homeB.token, targetId: machineId,
            method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
        });
        return { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { 'external.recipe': { id: 'external.recipe', displayName: 'Recipe', version: '1.2.3', enabled: true,
                source: { kind: 'path', locator: '/plugins/external.recipe' } } },
            familiesById: { workflows: { family: 'workflows', entriesById: { 'external.recipe/review': {
                id: 'external.recipe/review', pluginId: 'external.recipe', pluginVersion: '1.2.3',
                definition: { id: 'review', title: 'Addressed recipe', definition: createWorkflowDefinitionFixture() },
            } } } },
        }) };
    });
});
afterEach(() => h.cleanup());
afterAll(() => h.dispose());

describe('exact Workflow links on a background Home', () => {
    it('loads one shared cold Machine roster on an unselected Home and releases it after the last page closes', async () => {
        expect(machineReads()).toHaveLength(0);
        expect(h.storage.getState().machineListByServerId[h.homeB.id]).toBeUndefined();
        const first = await renderHook(useAddressedWorkflow, { initialProps: h.homeB.id });
        const second = await renderHook(() => useAddressedWorkflow());
        try {
            await vi.waitFor(() => {
                for (const page of [first, second]) {
                    expect(page.getCurrent()).toMatchObject({ status: 'ready', source: { title: 'Addressed recipe' } });
                }
            });
            expect(machineReads()).toHaveLength(1);
            expect(sessionReads()).toHaveLength(0);
            expect(h.storage.getState().profile.id).toBe(h.homeA.accountId);
            const socket = backgroundSocket();
            await first.rerender(h.homeC.id);
            await vi.waitFor(() => expect(getHomeAccountChangeDemandedServerIds('machines')).toContain(h.homeC.id));
            expect(getHomeAccountChangeDemandedServerIds()).toContain(h.homeB.id);
            expect(socket.active).toBe(true);
            await second.unmount();
            await vi.waitFor(() => expect(socket.active).toBe(false));
            expect(getHomeAccountChangeDemandedServerIds()).not.toContain(h.homeB.id);
            await first.unmount();
            expect(getHomeAccountChangeDemandedServerIds()).not.toContain(h.homeC.id);
            expect(sessionReads()).toHaveLength(0);
        } finally {
            await first.unmount();
            await second.unmount();
        }
    });

    it('settles an unreachable Home and retries the exact link when it answers again', async () => {
        let away = true;
        h.setResponder(async (input) => {
            const url = new URL(String(input));
            if (away && url.origin === h.homeB.serverUrl) throw new TypeError('Network unavailable');
            return null;
        });
        const page = await renderHook(() => useAddressedWorkflow());
        try {
            await vi.waitFor(() => {
                expect(h.storage.getState().machineListStatusByServerId[h.homeB.id]).toBe('error');
                expect(page.getCurrent().status).toBe('failed');
            });
            expect(machineReads()).toHaveLength(0);
            away = false;
            await act(async () => page.getCurrent().retry());
            await vi.waitFor(() => expect(page.getCurrent()).toMatchObject({ status: 'ready', source: { title: 'Addressed recipe' } }));
            expect(machineReads()).toHaveLength(1);
            expect(sessionReads()).toHaveLength(0);
            const socket = backgroundSocket();
            await act(async () => {
                await h.TokenStorage.removeCredentialsForServerUrl(h.homeB.serverUrl, { serverId: h.homeB.id });
            });
            await vi.waitFor(() => expect(socket.active).toBe(false));
            expect(getHomeAccountChangeDemandedServerIds()).not.toContain(h.homeB.id);
        } finally {
            await page.unmount();
        }
    });

    it('opens the exact link when the existing selected snapshot owns the Machine roster', async () => {
        await h.select([h.homeA.id, h.homeB.id]);
        await h.start();
        const page = await renderHook(() => useAddressedWorkflow());
        try {
            await vi.waitFor(() => expect(page.getCurrent()).toMatchObject({ status: 'ready', source: { title: 'Addressed recipe' } }));
        } finally {
            await page.unmount();
        }
    });
});
