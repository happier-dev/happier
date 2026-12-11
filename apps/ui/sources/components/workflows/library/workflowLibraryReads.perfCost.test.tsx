import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import * as daemonProjectionInputs from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);

const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { useWorkflowDefinitionLibrary, useWorkflowRunWindow, refreshRunWindow, resetWorkflowLibraryReadsForTests } = await import('./workflowLibraryReads');
const { useWorkflowLibraryView } = await import('./useWorkflowLibraryView');
const { useWorkflowReferenceTitleRead } = await import('../presentation/workflowReferenceOptions');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');

const route = '/v3/automations/runs/workflow-storage';
let accountId = 'account-a';
let serverId: string;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

beforeEach(async () => {
    previous = storage.getState();
    applied = getAppliedActiveServerSnapshot();
    available = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    accountId = 'account-a';
    await disconnectActiveServerConnection();
    apiSocket.disconnect();
    serverId = await home.addHome({ name: 'Library Perf Home', serverUrl: 'https://workflow-perf.test', accountId });
    const target = getActiveServerSnapshot();
    const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
    if (!credentials) throw new Error('Workflow library perf fixture requires captured Home credentials');
    apiSocket.initialize({ endpoint: target.serverUrl, serverId: target.serverId, generation: target.generation,
        token: credentials.token, credentials }, null);
    publishAppliedActiveServerSnapshot(target);
    storage.setState({
        profileScope: { serverId, accountId },
        workflowRunsById: {},
        workflowRunListWindows: {},
        workflowRunInvocationsByRunId: {},
        machines: {},
        machineListByServerId: {},
    });
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    machineRpc.mockReset();
});

afterEach(async () => {
    await standardCleanup();
    resetWorkflowLibraryReadsForTests();
    retireActiveServerAccountScopeLifetime();
    await disconnectActiveServerConnection();
    apiSocket.disconnect();
    clearDaemonMergedProjectionCacheForTests();
    await home.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

describe('W10-A UI workflow library & reference options perf contracts', () => {
    it('unchanged run-window wakes do not stamp knownAt or re-render consumers', async () => {
        home.answer(serverId, route, {
            body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} },
        });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useWorkflowRunWindow('active', { enabled: true });
        });
        await act(async () => { await refreshRunWindow('active'); });
        expect(hook.getCurrent().status).toBe('loaded');
        const settledKnownAt = hook.getCurrent().knownAt;
        expect(settledKnownAt).not.toBeNull();

        renders = 0;
        const activeLifetime = captureActiveServerAccountScopeLifetime();
        expect(activeLifetime).not.toBeNull();
        await act(async () => {
            await refreshRunWindow('active', false, activeLifetime!, { summaryCurrent: false, runIds: ['run-unrelated-other'] });
        });
        await flushHookEffects({ cycles: 2 });

        // Before fix: setRunWindowStatus stamps knownAt: Date.now() -> 1+ re-render and changed knownAt!
        expect(renders).toBe(0);
        expect(hook.getCurrent().knownAt).toBe(settledKnownAt);
    });

    it('useWorkflowDefinitionLibrary returns a stable object identity across unrelated re-renders', async () => {
        const hook = await renderHook(
            (props: { tick: number }) => {
                void props.tick;
                return useWorkflowDefinitionLibrary({ enabled: true });
            },
            { initialProps: { tick: 0 } },
        );
        await flushHookEffects({ cycles: 2 });
        const first = hook.getCurrent();

        await hook.rerender({ tick: 1 });
        const second = hook.getCurrent();
        // Before fix: unmemoized object literal returned on every render (first !== second).
        expect(second).toBe(first);
    });

    it('a disabled library view observes no store while another reader loads the saved library', async () => {
        let renders = 0;
        await renderHook(() => {
            renders += 1;
            return useWorkflowLibraryView(false, false, { enabled: false });
        });
        await flushHookEffects({ cycles: 2 });

        renders = 0;
        const reader = await renderHook(() => useWorkflowDefinitionLibrary({ enabled: true }));
        await act(async () => { await vi.waitFor(() => expect(reader.getCurrent().status).toBe('loaded')); });
        await flushHookEffects({ cycles: 2 });

        // The page keeps a disabled instance mounted beside the wider chrome; it must cost no re-render.
        expect(renders).toBe(0);
    });

    it('useWorkflowReferenceTitleRead ignores machine activeAt heartbeats without rebuilding readers or re-subscribing', async () => {
        const m1 = createMachineFixture({ id: 'machine-1', active: true, activeAt: 1000 });
        const m2 = createMachineFixture({ id: 'machine-2', active: true, activeAt: 1000 });
        storage.setState({
            machines: { 'machine-1': m1, 'machine-2': m2 },
            machineListByServerId: { [serverId]: [m1, m2] },
            machineListStatusByServerId: { [serverId]: 'idle' },
        });

        let subscribeCalls = 0;
        const origCapture = daemonProjectionInputs.captureDaemonMergedProjectionReader;
        const captureSpy = vi.spyOn(daemonProjectionInputs, 'captureDaemonMergedProjectionReader').mockImplementation((params) => {
            const reader = origCapture(params);
            const origSub = reader.subscribeSummary.bind(reader);
            return {
                ...reader,
                subscribeSummary: (listener: () => void) => {
                    subscribeCalls += 1;
                    return origSub(listener);
                },
            };
        });

        const refs = ['plugin:example.plugin/workflows/hello'];
        let renders = 0;
        try {
            await renderHook(() => {
                renders += 1;
                return useWorkflowReferenceTitleRead(refs, true);
            });
            await flushHookEffects({ cycles: 2 });
            const initialCaptures = captureSpy.mock.calls.length;
            const initialSubscribes = subscribeCalls;
            expect(initialCaptures).toBeGreaterThan(0);

            renders = 0;
            // Simulate 5 machine activeAt heartbeat ticks across the fleet.
            for (let tick = 1; tick <= 5; tick += 1) {
                await act(async () => {
                    const updatedM1 = { ...m1, activeAt: 1000 + tick * 20_000 };
                    storage.setState({
                        machines: { 'machine-1': updatedM1, 'machine-2': m2 },
                        machineListByServerId: { [serverId]: [updatedM1, m2] },
                    });
                });
            }

            // Before fix: every heartbeat updates state.machines -> rebuilds readers & re-subscribes 5x!
            expect(captureSpy.mock.calls.length).toBe(initialCaptures);
            expect(subscribeCalls).toBe(initialSubscribes);
            expect(renders).toBe(0);
        } finally {
            captureSpy.mockRestore();
        }
    });
});
