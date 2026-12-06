import * as React from 'react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { act, createDeferred, createMachineFixture, renderHook, renderScreen } from '@/dev/testkit';
import type { CapabilitiesDetectRequest, CapabilitiesDetectResponse } from '@/sync/api/capabilities/capabilitiesProtocol';

const boundary = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(boundary.rpc);
});

import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { UpdateFactsBackgroundRuntime } from './UpdateFactsBackgroundRuntime';
import { publishMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { useMachinesCapabilitySnapshots } from './machineCapabilitySnapshots';
import { refreshMachineUpdateFacts } from './machineUpdateRuns';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { prefetchMachineCapabilities } from '@/hooks/server/useMachineCapabilitiesCache';
import * as fleet from '@/sync/domains/machines/administration/fleetUnion';
import * as activity from '@/sync/domains/machines/machineActivity';
import { readMachineOnlineGraceMsFromEnv } from '@/utils/sessions/machineUtils';

afterEach(() => boundary.rpc.mockReset());

describe('Updates cold fleet capability demand', () => {
    it('keeps cold update discovery across unchanged registry invalidations and refreshes real install changes once', async () => {
        const previous = storage.getState();
        const serverId = getActiveServerSnapshot().serverId;
        const accountId = 'capversion-global';
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        let machine = createMachineFixture({ id: 'capversion-global', active: true, activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: ['codex'] } } });
        storage.setState({ profileScope: { serverId, accountId } });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId, sourceAccountId: accountId });
        let installedVersion = '1.0.0';
        boundary.rpc.mockImplementation(async ({ payload }: { payload: CapabilitiesDetectRequest }): Promise<CapabilitiesDetectResponse> => ({
            protocolVersion: 1,
            results: Object.fromEntries((payload.requests ?? []).map(({ id }) => [id, { ok: true, checkedAt: Date.now(),
                data: id.startsWith('cli.') ? { available: machine.metadata?.agentInventory?.installedAgentIds.includes(id.slice(4)) ?? false,
                    version: id === 'cli.codex' ? installedVersion : '1.0.0',
                    installSource: 'managed', updateSupported: true, latestVersion: '3.0.0' }
                    : id === 'tool.systemTasks' ? { kinds: [] }
                    : { installed: false, installedVersion: null, sourceKind: 'managed', latestVersionCheck: { ok: true, latestVersion: null } },
            }])),
        }));
        const snapshots = await renderHook(() => useMachinesCapabilitySnapshots(serverId, [machine.id], accountId));
        const screen = await renderScreen(<><UpdateFactsBackgroundRuntime enabled /><UpdateFactsBackgroundRuntime enabled /></>);
        const updateDetects = () => boundary.rpc.mock.calls.filter(([request]) =>
            (request.payload as CapabilitiesDetectRequest).requests?.some(item => item.id === 'tool.systemTasks')).length;
        try {
            await vi.waitFor(() => expect(snapshots.getCurrent().get(machine.id)?.response.results['cli.codex'])
                .toMatchObject({ data: { version: '1.0.0', latestVersion: '3.0.0' } }));
            expect(boundary.rpc).toHaveBeenCalledTimes(1);
            for (let invalidation = 0; invalidation < 12; invalidation++) await act(async () => {
                publishMachineContributionRegistryProjectionInvalidation({ serverId, machineId: machine.id }, 'authority');
            });
            expect(boundary.rpc).toHaveBeenCalledTimes(1);
            // Machine-kind wakes publish full rows as well as liveness. Neither
            // carrier versions nor a refreshed inventory timestamp is an install.
            for (let wake = 0; wake < 12; wake++) await act(async () => {
                machine = { ...machine, seq: machine.seq + 1, updatedAt: machine.updatedAt + 1,
                    metadataVersion: machine.metadataVersion + 1, daemonStateVersion: machine.daemonStateVersion + 1,
                    metadata: { ...machine.metadata!, agentInventory: { checkedAt: wake + 10, installedAgentIds: ['codex'] } },
                    daemonState: { ...machine.daemonState, status: 'running' } };
                storage.getState().applyMachines([machine], false, { sourceServerId: serverId, sourceAccountId: accountId });
                storage.getState().applyMachineActivityUpdates([{ id: machine.id, active: true, activeAt: Date.now() + wake }],
                    { sourceServerId: serverId, sourceAccountId: accountId });
            });
            expect(boundary.rpc).toHaveBeenCalledTimes(1);
            installedVersion = '2.0.0';
            machine = { ...machine, metadataVersion: machine.metadataVersion + 1, metadata: { ...machine.metadata!,
                agentInventory: { checkedAt: 2, installedAgentIds: ['claude', 'codex'] } } };
            await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: serverId, sourceAccountId: accountId }));
            await vi.waitFor(() => expect(boundary.rpc).toHaveBeenCalledTimes(2));
            expect(snapshots.getCurrent().get(machine.id)?.response.results['cli.codex']).toMatchObject({ data: { version: '2.0.0' } });
            expect(snapshots.getCurrent().get(machine.id)?.response.results['cli.claude']).toMatchObject({ data: { available: true } });
            // A real Agent probe can discover an updated executable without a
            // roster change. Its installation fact wakes the same collector.
            installedVersion = '2.1.0';
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('The Updates fixture needs an applied Account');
            await act(async () => { await prefetchMachineCapabilities({ machineId: machine.id, serverId, accountLifetime: lifetime,
                cacheKeySalt: 'agent-version-probe', request: { requests: [{ id: 'cli.codex' }] } }); });
            await vi.waitFor(() => expect(updateDetects()).toBe(3));
            expect(snapshots.getCurrent().get(machine.id)?.response.results['cli.codex']).toMatchObject({ data: { version: '2.1.0' } });
            await act(async () => { await refreshMachineUpdateFacts(serverId, machine.id); });
            expect(updateDetects()).toBe(4);
            machine = { ...machine, metadataVersion: machine.metadataVersion + 1, metadata: { ...machine.metadata!,
                agentInventory: { checkedAt: 3, installedAgentIds: ['codex'] } } };
            await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: serverId, sourceAccountId: accountId }));
            await vi.waitFor(() => expect(updateDetects()).toBe(5));
            expect(snapshots.getCurrent().get(machine.id)?.response.results['cli.claude']).toMatchObject({ data: { available: false } });
            machine = { ...machine, daemonStateVersion: machine.daemonStateVersion + 1,
                daemonState: { ...machine.daemonState, status: machine.daemonState?.status ?? 'running', runtimeId: 'replacement-daemon' } };
            await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: serverId, sourceAccountId: accountId }));
            await vi.waitFor(() => expect(updateDetects()).toBe(6));
        } finally {
            await screen.unmount(); await snapshots.unmount(); storage.setState(previous, true);
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailability);
        }
    });

    it('does not commit the mounted background runtime for unrelated Machine details', async () => {
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        const serverId = getActiveServerSnapshot().serverId;
        const accountId = 'updates-membership';
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        let machine = createMachineFixture({ id: 'updates-membership', activeAt: Date.now() });
        storage.setState({ profileScope: { serverId, accountId } });
        const publish = () => storage.getState().applyMachines([machine], true, { sourceServerId: serverId, sourceAccountId: accountId });
        boundary.rpc.mockResolvedValue({ protocolVersion: 1, results: {} });
        let commits = 0;
        publish();
        const screen = await renderScreen(<React.Profiler id="update-facts" onRender={() => { commits++; }}>
            <UpdateFactsBackgroundRuntime enabled />
        </React.Profiler>);
        try {
            expect(boundary.rpc).toHaveBeenCalledTimes(1);
            const before = commits;
            for (let tick = 1; tick <= 5; tick++) {
                machine = { ...machine, daemonStateVersion: tick, updatedAt: machine.updatedAt + 1 };
                await act(async () => publish());
            }
            expect(commits - before).toBe(0);
        } finally {
            await screen.unmount();
            storage.setState(previous, true);
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailability);
        }
    });

    it('preserves each pending machine probe while other machines arrive or leave', async () => {
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        const serverId = getActiveServerSnapshot().serverId;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const reply = createDeferred<unknown>();
        const signals: AbortSignal[] = [];
        boundary.rpc.mockImplementation(({ signal }: { signal: AbortSignal }) => {
            signals.push(signal);
            return reply.promise;
        });
        const machines = ['perf8-first', 'perf8-second', 'perf8-third'].map(id => createMachineFixture({
            id, active: true, activeAt: Date.now(),
        }));
        const accountId = 'perf8';
        storage.setState({ profileScope: { serverId, accountId } });
        const publish = (rows: typeof machines) => storage.getState().applyMachines(rows, true, { sourceServerId: serverId, sourceAccountId: accountId });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            publish(machines.slice(0, 1));
            screen = await renderScreen(<><UpdateFactsBackgroundRuntime enabled /><UpdateFactsBackgroundRuntime enabled /></>);
            await vi.waitFor(() => expect(boundary.rpc).toHaveBeenCalledTimes(1));
            await act(async () => publish(machines.slice(0, 2)));
            await vi.waitFor(() => expect(boundary.rpc).toHaveBeenCalledTimes(2));
            expect(signals[0]?.aborted).toBe(false);
            await act(async () => publish(machines));
            await vi.waitFor(() => expect(boundary.rpc).toHaveBeenCalledTimes(3));
            await act(async () => publish(machines.slice(0, 2)));
            expect(signals[0]?.aborted).toBe(false);
            expect(signals[1]?.aborted).toBe(false);
            expect(signals[2]?.aborted).toBe(true);
            await act(async () => reply.resolve({ protocolVersion: 1, results: {} }));
            await screen.unmount();
            screen = await renderScreen(<UpdateFactsBackgroundRuntime enabled />);
            expect(boundary.rpc).toHaveBeenCalledTimes(3);
            await act(async () => publishMachineContributionRegistryProjectionInvalidation({ serverId, machineId: machines[0]!.id }, 'authority'));
            expect(boundary.rpc).toHaveBeenCalledTimes(3);
        } finally {
            reply.resolve({ protocolVersion: 1, results: {} });
            await screen?.unmount();
            storage.setState(previous);
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailability);
        }
    });

    it('only starts a probe for an eligible arrival, and releases it on expiry, in a steady 100-Machine Home', async () => {
        const previous = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        const serverId = getActiveServerSnapshot().serverId;
        const accountId = 'presence-background';
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const base = Date.now();
        const machines = Array.from({ length: 100 }, (_, index) => createMachineFixture({
            id: `presence-background-${index}`, active: true, activeAt: base, presenceProtocolVersion: 1,
        }));
        const arrival = createMachineFixture({ id: 'presence-background-arrival', active: true, activeAt: base });
        const reply = createDeferred<unknown>();
        const pending = new Map<string, AbortSignal>();
        boundary.rpc.mockImplementation(({ machineId, signal }: { machineId: string; signal: AbortSignal }) => {
            pending.set(machineId, signal);
            return reply.promise;
        });
        storage.setState({ profileScope: { serverId, accountId } });
        const source = { sourceServerId: serverId, sourceAccountId: accountId };
        storage.getState().applyMachines(machines, true, source);
        const subscribe = vi.spyOn(activity, 'subscribeMachineActivity');
        vi.stubGlobal('document', { documentElement: { classList: { contains: () => true, remove: () => {} } } });
        const { finishLaunchCurtain } = await import('@/boot/launchCurtain');
        const screen = await renderScreen(<UpdateFactsBackgroundRuntime enabled={false} />);
        const classify = vi.spyOn(fleet, 'isMachineSelectableForFleet');
        try {
            expect(subscribe).not.toHaveBeenCalled();
            expect(boundary.rpc).not.toHaveBeenCalled();
            await screen.update(<UpdateFactsBackgroundRuntime enabled />);
            expect(boundary.rpc).toHaveBeenCalledTimes(0);
            await act(async () => finishLaunchCurtain());
            classify.mockClear();
            expect(pending.size).toBe(100);
            const sort = vi.spyOn(Array.prototype, 'sort');
            let fleetSorts: number;
            try {
                await act(async () => {
                    vi.advanceTimersByTime(1);
                    storage.getState().applyMachineActivityUpdates([{ id: machines[0]!.id, active: true, activeAt: Date.now() }], source);
                });
                fleetSorts = sort.mock.instances.filter(value => Array.isArray(value) && value.length === 100
                    && typeof value[0] === 'string' && value[0].startsWith('presence-background-')).length;
            } finally { sort.mockRestore(); }
            console.info('MACH_22_EQUAL_HEARTBEAT', { fleet: machines.length, classifications: classify.mock.calls.length, fleetSorts });
            expect(fleetSorts).toBe(0);
            expect(classify.mock.calls.map(([, machine]) => machine.id)).toEqual([machines[0]!.id]);
            expect(boundary.rpc).toHaveBeenCalledTimes(100);

            await act(async () => storage.getState().applyMachines([arrival], false, source));
            expect(boundary.rpc).toHaveBeenCalledTimes(101);
            expect(pending.get(arrival.id)?.aborted).toBe(false);
            await act(async () => { vi.advanceTimersByTime(readMachineOnlineGraceMsFromEnv() - 1); });
            expect(pending.get(arrival.id)?.aborted).toBe(false);
            await act(async () => { vi.advanceTimersByTime(1); });
            expect(pending.get(arrival.id)?.aborted).toBe(true);
            expect(machines.every(machine => pending.get(machine.id)?.aborted === false)).toBe(true);
            expect(boundary.rpc).toHaveBeenCalledTimes(101);
        } finally {
            finishLaunchCurtain();
            vi.unstubAllGlobals();
            classify.mockRestore();
            subscribe.mockRestore();
            reply.resolve({ protocolVersion: 1, results: {} });
            await screen.unmount();
            vi.useRealTimers();
            storage.setState(previous, true);
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailability);
        }
    });
});

// P03-TESTKIT-SERVER: the unconfigured test build seeds no Home; select one through the real owner.
beforeEach(async () => { await selectActiveTestHomeForTests(); });
