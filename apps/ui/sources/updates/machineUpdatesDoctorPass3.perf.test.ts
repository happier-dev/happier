import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineFixture, flushHookEffects, renderHook } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const uiMocks = vi.hoisted(() => ({
    refreshMachineUpdateFacts: vi.fn(),
    doctorRpc: vi.fn(),
    appCheckNow: vi.fn(async () => {}),
    installedCheckNow: vi.fn(async () => {}),
    machines: [] as ReturnType<typeof createMachineFixture>[],
    registeredActionOwner: null as (() => { check: () => Promise<void> }) | null,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(uiMocks.doctorRpc);
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
    useLayoutPresentationActive: () => true,
}));
vi.mock('@/utils/navigation/useOptionalScreenIsFocused', () => ({
    useOptionalScreenIsFocused: () => true,
}));
vi.mock('./useInstalledUpdates', () => ({
    useInstalledUpdates: () => ({
        view: undefined,
        checkNow: uiMocks.installedCheckNow,
        execution: { execute: vi.fn(), getSignal: vi.fn(), ready: true },
        browserExtension: { continuation: vi.fn() },
    }),
}));
vi.mock('@/changelog/releaseNotes', () => ({
    useReleaseNotesLauncher: () => ({ openWhatsNew: vi.fn() }),
    useReleaseNotesUnread: () => ({ hasUnread: false }),
}));
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({ serverId: 'srv-1' }),
}));
vi.mock('@/components/settings/server/homeDisplayName', () => ({
    useHomeDisplayLabel: () => 'Home',
}));
vi.mock('@/agents/machineAgents/useMachineAgents', () => ({
    selectMachineAgentUpdateFacts: () => [],
    useMachineAgentsByMachine: () => new Map(),
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/storage')).createPartialStorageModuleMock(importOriginal, {
        useActiveMachineFacts: () => uiMocks.machines,
        useActiveServerAccountScope: () => ({ serverId: 'srv-1', accountId: 'acct-1' }),
    }));
vi.mock('@/sync/domains/machines/reachability/useMachineReachabilityRevision', () => ({
    useMachineReachabilityRevision: () => 0,
}));
vi.mock('@/hooks/machine/useMachinePresenceNowMs', () => ({
    useMachinePresenceNowMs: () => 1_700_000_000_000,
}));
vi.mock('@/sync/domains/machines/reachability/useMachinePresenceSummary', () => ({
    useMachinePresenceSummaries: () => new Map(),
}));
vi.mock('@/sync/store/sessionActiveMachineHooks', () => ({
    useActiveSessionMachineIds: () => new Set<string>(),
}));
vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({
        ready: true,
        binding: { scope: { serverId: 'srv-1', accountId: 'acct-1' } },
        execute: vi.fn(async () => ({ ok: true })),
        isCurrent: () => true,
    }),
}));
vi.mock('./updatesActionRuntime', () => ({
    createUpdatesAction: () => async () => ({ ok: true }),
    readCurrentMachineUpdateItem: () => null,
    registerUpdatesActionOwner: (read: () => { check: () => Promise<void> }) => {
        uiMocks.registeredActionOwner = read;
        return () => { uiMocks.registeredActionOwner = null; };
    },
}));
vi.mock('@/capabilities/installablesRegistry', () => ({
    getInstallablesRegistryEntries: () => [],
}));
vi.mock('./buildMachineUpdateGroups', () => ({
    readUpdatableInstallables: () => [],
    buildMachineUpdateGroups: () => ({ groups: [], remotes: [], uncheckedMachineCount: 0, checkedAt: null }),
}));
vi.mock('./items/buildUpdatesSummary', () => ({
    buildUpdatesSummary: () => ({ actionableCount: 0, batchCount: 0, uncheckedMachineCount: 0, status: 'upToDate' }),
}));
vi.mock('./machineCapabilitySnapshots', () => ({
    useMachinesCapabilitySnapshots: () => new Map(),
}));
vi.mock('./machineUpdateRuns', () => ({
    markUpdateCompletionsSeen: vi.fn(),
    observeMachineToolItemUpdate: vi.fn(),
    refreshMachineUpdateFacts: uiMocks.refreshMachineUpdateFacts,
    runMachineItemUpdate: vi.fn(async () => {}),
    startMachineAgentItemUpdate: vi.fn(),
    useMachineUpdateRuns: () => new Map(),
    useUnseenUpdateCompletions: () => 0,
    useUpdateBatch: () => ({ batch: null }),
    useUpdateCheck: (_key: string, check: () => Promise<void>) => ({ checking: false, checkNow: check }),
}));
vi.mock('./useAppUpdateStatus', () => ({
    useAppUpdateStatus: () => ({
        model: { item: { id: 'app', subject: { kind: 'app' }, action: { kind: 'none' } } },
        checkedAt: null,
        checkNow: uiMocks.appCheckNow,
        run: vi.fn(async () => {}),
        skipVersion: null,
    }),
}));
vi.mock('./useThisComputerCliUpdate', () => ({
    useThisComputerCliUpdate: () => ({ machineId: null, item: null, run: vi.fn(async () => {}) }),
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

import { useUpdatesContentModel } from './useUpdatesContentModel';
import { useMachineDoctorSnapshotCollection } from '@/components/machines/doctorSnapshot/useMachineDoctorSnapshotCollection';
import { clearCachedMachineDoctorSnapshot } from '@/components/machines/doctorSnapshot/machineDoctorSnapshotCache';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('UI machine updates & doctor pass 3 bounded RPC concurrency', () => {
    let doctorServerId = 'srv-1';

    beforeEach(async () => {
        await homes.reset();
        vi.clearAllMocks();
        uiMocks.machines = [];
        uiMocks.registeredActionOwner = null;
        doctorServerId = await homes.addHome({
            name: 'Perf Doctor Home',
            serverUrl: 'https://srv-1.perf-doctor.example.test',
            serverIdentityId: 'srv-1',
            accountId: 'acct-1',
            currentAccount: true,
        });
    });

    afterEach(async () => {
        for (let i = 0; i < 20; i++) {
            clearCachedMachineDoctorSnapshot({ serverId: 'srv-1', machineId: `doc-${i}` });
            clearCachedMachineDoctorSnapshot({ serverId: doctorServerId, machineId: `doc-${i}` });
        }
        await homes.reset();
    });

    it('bounds concurrent refreshMachineUpdateFacts RPCs in useUpdatesContentModel checkNow across 16 machines (16 -> <=4)', async () => {
        uiMocks.machines = Array.from({ length: 16 }, (_, i) => createMachineFixture({
            id: `upd-${i}`,
            active: true,
            activeAt: Date.now(),
        }));
        const refreshed = new Set<string>();
        let inFlight = 0;
        let peak = 0;
        uiMocks.refreshMachineUpdateFacts.mockImplementation(async (_serverId: string, machineId: string) => {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            try {
                await delay(15);
                refreshed.add(machineId);
            } finally {
                inFlight -= 1;
            }
        });

        const hook = await renderHook(() => useUpdatesContentModel());
        try {
            await flushHookEffects({ cycles: 2, turns: 2 });
            expect(uiMocks.registeredActionOwner).not.toBeNull();
            await act(async () => {
                await uiMocks.registeredActionOwner!().check();
            });
            expect(refreshed.size).toBe(16);
            expect(uiMocks.appCheckNow).toHaveBeenCalledTimes(1);
            expect(uiMocks.installedCheckNow).toHaveBeenCalledTimes(1);
            expect(peak).toBeGreaterThanOrEqual(2);
            expect(peak).toBeLessThanOrEqual(4);
        } finally {
            await hook.unmount();
        }
    });

    it('bounds concurrent doctor snapshot RPCs and deduplicates targets in useMachineDoctorSnapshotCollection (20 -> 16 deduped, <=4 concurrent)', async () => {
        const distinctTargets = Array.from({ length: 16 }, (_, i) => ({
            machineId: `doc-${i}`,
            serverId: doctorServerId,
        }));
        const targetsWithDuplicates = [...distinctTargets, ...distinctTargets.slice(0, 4)];
        let inFlight = 0;
        let peak = 0;
        let calls = 0;
        uiMocks.doctorRpc.mockImplementation(async () => {
            calls += 1;
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            try {
                await delay(15);
                return {
                    capturedAt: '2026-12-07T00:00:00.000Z',
                    server: {
                        activeServerId: 'srv-1',
                        serverUrl: 'https://srv-1.example.test',
                        publicServerUrl: 'https://srv-1.example.test',
                        webappUrl: 'https://srv-1.example.test',
                    },
                    accountId: 'acct-1',
                    settings: {
                        activeServerId: 'srv-1',
                        servers: [],
                        knownAccountIds: ['acct-1'],
                    },
                };
            } finally {
                inFlight -= 1;
            }
        });

        const hook = await renderHook(() => useMachineDoctorSnapshotCollection({
            machineDoctorSnapshotTargets: distinctTargets,
            enabled: false,
        }));
        try {
            await act(async () => {
                await hook.getCurrent().fetchMachineDoctorSnapshots(targetsWithDuplicates);
            });
            expect(calls).toBe(16);
            expect(peak).toBeGreaterThanOrEqual(2);
            expect(peak).toBeLessThanOrEqual(4);
            expect(Object.keys(hook.getCurrent().machineDoctorSnapshotByTargetKey)).toHaveLength(16);
        } finally {
            await hook.unmount();
        }
    });
});
