import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createProcessesAnswer } from '@/components/machines/processes/testkit/processesAnswerFixture';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: boundary.push } }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// Only the network boundary is replaced; Actions, projections, hooks and render bodies stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(boundary.rpc));
installDisconnectedServerSocketBoundary();
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
const { machineStorageStore } = await import('@/sync/domains/machines/storage/machineStorageStore');
const { machineProcessesStore } = await import('@/sync/domains/machines/processes/machineProcessesStore');
await import('@/sync/ops/actions/defaultActionExecutor');
const { MachineVitalsOverview } = await import('./MachineVitalsOverview');
const { MachineAlertsRow } = await import('./MachineAlertsRow');
const { MachineUsingTheMost } = await import('./MachineUsingTheMost');
const { DiskTile } = await import('./DiskTile');

afterEach(() => {
    standardCleanup();
    machineResourceStore.reset();
    machineStorageStore.reset();
    machineProcessesStore.reset();
    boundary.rpc.mockReset();
    boundary.push.mockReset();
});

it('keeps three changing process and storage publications at their leaves while vitals leave the Alerts row untouched', async () => {
    const serverId = 'srv_vitals_publications';
    await home.addHome({ name: 'Publication Home', serverUrl: 'https://vitals-publications.test',
        serverIdentityId: serverId, accountId: 'owner', currentAccount: true });
    const machine = createMachineFixture({ id: 'machine', active: true, activeAt: Date.now(), storageMode: 'plain' });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    let at = Date.now();
    let cpuBusy = 12;
    let memoryBytes = 1_000_000;
    let storageBytes = 4_000_000_000;
    const owner = createProcessesAnswer().owners[0]!;
    boundary.rpc.mockImplementation(({ method }: { method: string }) => {
        if (method.includes('watch') || method.includes('history')) return new Promise(() => {});
        if (method === RPC_METHODS.MACHINES_PROCESSES_LIST) return Promise.resolve({
            v: 1, machineId: machine.id, capturedAtMs: at, state: 'live', platform: 'linux', evidenceModel: 'fenced',
            owners: [{ ...owner, totals: { ...owner.totals, memoryBytes } }], leftBehind: [],
            totals: { happier: { ...owner.totals, memoryBytes }, leftBehind: { processCount: 0, memoryBytes: 0 } },
        });
        if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return Promise.resolve({
            revision: at, sizedAt: at, volumes: [{ volume: { volumeId: 'disk', mountPath: '/', label: 'Disk' },
                totalBytes: 100_000_000_000, freeBytes: 80_000_000_000, happierBytes: storageBytes, pileBytes: 0, trashBytes: 0 }],
            categories: [], suggestionsTop: [], pile: { count: 0, freesBytes: 0, droppedSinceLastView: [] },
            trash: { count: 0, allocatedBytes: 0 }, wholeDisk: { enabled: false, scans: [] },
        });
        if (method.includes('vitals') && !method.includes('summaries')) return Promise.resolve({ state: 'reporting', sample: {
            v: 1, sampledAt: at, intervalMs: 2_000, cpu: { reported: true, busyPct: cpuBusy },
            memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
            disk: { reported: true, volumes: [{ id: 'disk', mount: '/', label: 'Disk', totalBytes: 100_000_000_000, availableBytes: 80_000_000_000 }] },
            network: { reported: true, rxBps: 12, txBps: 3 },
        }, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] } });
        return new Promise(() => {});
    });
    const vitalsKey = { serverId, machineId: machine.id, expectedAccountId: 'owner', view: 'overview' as const };
    const storageKey = { serverId, machineId: machine.id, expectedAccountId: 'owner' };
    const processKey = { serverId, machineId: machine.id, accountId: 'owner', scope: 'happier' as const, view: 'owners' as const };
    await machineResourceStore.read(vitalsKey);
    await machineStorageStore.read(storageKey);
    await machineProcessesStore.read(processKey);
    expect(machineResourceStore.getState(vitalsKey).status).toBe('ready');
    expect(machineStorageStore.getState(storageKey).status).toBe('ready');
    expect(machineProcessesStore.getState(processKey).status).toBe('ready');

    // A subtree Profiler includes correctly-local descendant commits. Count the real memo bodies instead.
    const vitals = vi.spyOn(MachineVitalsOverview as unknown as { type: (props: React.ComponentProps<typeof MachineVitalsOverview>) => React.ReactNode }, 'type');
    const alerts = vi.spyOn(MachineAlertsRow as unknown as { type: (props: React.ComponentProps<typeof MachineAlertsRow>) => React.ReactNode }, 'type');
    const processes = vi.spyOn(MachineUsingTheMost as unknown as { type: (props: React.ComponentProps<typeof MachineUsingTheMost>) => React.ReactNode }, 'type');
    const disk = vi.spyOn(DiskTile as unknown as { type: (props: React.ComponentProps<typeof DiskTile>) => React.ReactNode }, 'type');
    onTestFinished(() => { vitals.mockRestore(); alerts.mockRestore(); processes.mockRestore(); disk.mockRestore(); });
    const screen = await renderScreen(<MachineVitalsOverview serverId={serverId} machine={machine}
        machineName="Publication Machine" online onOpenProcesses={() => {}} />);
    expect(screen.findByTestId('machine-vitals-sheet')).not.toBeNull();
    expect(vitals).toHaveBeenCalled();
    const counts: Record<string, Record<string, number>> = {};
    for (const family of ['vitals', 'processes', 'storage']) {
        vitals.mockClear(); alerts.mockClear(); processes.mockClear(); disk.mockClear();
        for (let index = 0; index < 3; index++) await act(async () => {
            at += 2_000;
            if (family === 'vitals') { cpuBusy += 1; await machineResourceStore.read(vitalsKey); }
            if (family === 'processes') { memoryBytes += 1_000_000; await machineProcessesStore.read(processKey); }
            if (family === 'storage') { storageBytes += 1_000_000_000; await machineStorageStore.read(storageKey); }
        });
        counts[family] = { vitals: vitals.mock.calls.length, alerts: alerts.mock.calls.length,
            processes: processes.mock.calls.length, disk: disk.mock.calls.length };
    }
    console.info('three changing publications per family', counts);
    expect(counts.vitals?.vitals).toBe(3);
    for (const row of Object.values(counts)) expect(row.alerts).toBe(0);
    expect(counts.processes).toEqual({ vitals: 0, alerts: 0, processes: 3, disk: 0 });
    expect(counts.storage).toEqual({ vitals: 0, alerts: 0, processes: 0, disk: 3 });
    await screen.unmount();
});

// machine-surfaces-1204 b1: Alerts is one line in the vitals sheet's foot, not a card of its own after More from.
it('says the alert state in the vitals sheet foot and opens Alerts from its Edit', async () => {
    const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
    const { describeMachineAlertsFoot } = await import('./machineAlertsPresentation');
    const serverId = 'srv_vitals_alerts_foot';
    await home.addHome({ name: 'Foot Home', serverUrl: 'https://vitals-foot.test', serverIdentityId: serverId, accountId: 'owner', currentAccount: true });
    const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, alerts: {
        memory: { enabled: true, level: 'critical', sustainMs: 300_000 },
        cpu: { enabled: false, abovePct: 90, sustainMs: 900_000 },
        disk: { enabled: false, threshold: { freeFraction: 0.1 } },
    } });
    const machine = createMachineFixture({ id: 'machine-foot', active: true, activeAt: Date.now(), storageMode: 'plain',
        metadata: { ...createMachineFixture().metadata!, resourcesPolicyV1: policy } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const at = Date.now();
    boundary.rpc.mockImplementation(({ method }: { method: string }) => {
        if (method.includes('vitals') && !method.includes('summaries') && !method.includes('watch') && !method.includes('history')) return Promise.resolve({ state: 'reporting', sample: {
            v: 1, sampledAt: at, intervalMs: 2_000, cpu: { reported: true, busyPct: 12 },
            memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
            disk: { reported: true, volumes: [{ id: 'disk', mount: '/', label: 'Disk', totalBytes: 100_000_000_000, availableBytes: 80_000_000_000 }] },
            network: { reported: true, rxBps: 12, txBps: 3 },
        }, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] } });
        return new Promise(() => {});
    });
    await machineResourceStore.read({ serverId, machineId: machine.id, expectedAccountId: 'owner', view: 'overview' });
    const screen = await renderScreen(<MachineVitalsOverview serverId={serverId} machine={machine} machineName="Foot Machine" online />);
    const sheet = screen.findByTestId('machine-vitals-sheet')!;
    const foot = sheet.findAll((node) => node.props?.testID === 'machine-vitals-alerts-foot');
    expect(foot).toHaveLength(1);
    expect(screen.findByTestId('machine-vitals-alerts-row')).toBeNull();
    const line = describeMachineAlertsFoot({ machineName: 'Foot Machine', alerts: policy.alerts!, readOnlyReason: null });
    expect(foot[0]!.findAll((node) => node.props?.children === line).length).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('machine-vitals-alerts-edit');
    expect(JSON.stringify(boundary.push.mock.lastCall?.[0])).toContain('alerts');
    await screen.unmount();
});

it('offers Review processes and then enables Memory Guard through the open Vitals policy', async () => {
    const serverId = 'srv_vitals_guard_policy';
    const profileId = await home.addHome({ name: 'Guard policy Home', serverUrl: 'https://vitals-guard-policy.test',
        serverIdentityId: serverId, accountId: 'owner', currentAccount: true });
    home.answer(profileId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { memoryGuard: { enabled: false } } });
    const enabled = MachineResourcesPolicyV1Schema.parse({ ...policy, guard: { ...policy.guard,
        memoryGuard: { ...policy.guard.memoryGuard, enabled: true } } });
    const at = Date.now();
    const attention = { level: 'needs_you' as const, reasons: [{ key: 'memory', level: 'needs_you' as const, since: at - 60_000,
        metric: 'memory' as const, kind: 'memory_pressure' as const, pressure: 'critical' as const, swapping: false }] };
    const machine = createMachineFixture({ id: 'memory-pressure', active: true, activeAt: at, storageMode: 'plain', isShared: false,
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        metadata: { ...createMachineFixture().metadata!, resourcesPolicyV1: policy },
        daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: at - 1_000_000 }, attention } } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
        if (method === RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return { status: 'applied', policy: enabled, revision: machine.metadataVersion + 1 };
        if (method.includes('vitals') && !method.includes('summaries') && !method.includes('watch') && !method.includes('history')) return {
            state: 'reporting', sample: { v: 1, sampledAt: at, intervalMs: 2_000, cpu: { reported: true, busyPct: 12 },
                memory: { reported: true, totalBytes: 100, availableBytes: 10, usedBytes: 90, pressure: { level: 'critical', source: 'psi' } },
                disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention,
        };
        return new Promise(() => {});
    });
    const key = { serverId, machineId: machine.id, expectedAccountId: 'owner', view: 'overview' as const };
    await machineResourceStore.read(key);
    expect(machineResourceStore.getState(key).status).toBe('ready');
    const screen = await renderScreen(<MachineVitalsOverview serverId={serverId} machine={machine} machineName="Pressured Machine" online />);
    try {
        expect(screen.findByTestId('machine-vitals-sheet')).not.toBeNull();
        await waitForHomeGovernance(() => expect(screen.findByTestId('machine-vitals-step-turn_on_guard')).not.toBeNull());
        await screen.pressByTestIdAsync('machine-vitals-step-review_processes');
        expect(boundary.push.mock.lastCall?.[0]).toContain('sort=memory');
        await screen.pressByTestIdAsync('machine-vitals-step-turn_on_guard');
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({
            method: RPC_METHODS.MACHINES_RESOURCES_POLICY_SET, serverId, machineId: machine.id,
            payload: expect.objectContaining({ patch: { guard: { memoryGuard: { enabled: true } } } }),
        })));
        await waitForHomeGovernance(() => expect(screen.findByTestId('machine-vitals-step-turn_on_guard')).toBeNull());
        expect(screen.findByTestId('machine-vitals-step-review_processes')).not.toBeNull();
    } finally { await screen.unmount(); }
});
