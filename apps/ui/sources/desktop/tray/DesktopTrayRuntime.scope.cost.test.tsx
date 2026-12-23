import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { setActiveServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import * as sessionMachineTarget from '@/sync/ops/sessionMachineTarget';

installDisconnectedServerSocketBoundary();

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({
    listeners: new Map<string, (payload: unknown) => void>(),
    trayStates: [] as Array<Record<string, unknown>>,
    desktop: true,
}));

vi.mock('@/utils/platform/desktopHost', async () => {
    const actual = await vi.importActual<typeof import('@/utils/platform/desktopHost')>('@/utils/platform/desktopHost');
    return {
        ...actual,
        isDesktopHost: () => host.desktop,
        invokeDesktopHost: async (command: string, args?: Record<string, unknown>) => {
            if (command === 'desktop_set_tray_state' && args?.state && typeof args.state === 'object') {
                host.trayStates.push(args.state as Record<string, unknown>);
            }
            return null;
        },
        listenDesktopHostEvent: async (event: string, handler: (payload: unknown) => void) => {
            host.listeners.set(event, handler);
            return () => {
                if (host.listeners.get(event) === handler) {
                    host.listeners.delete(event);
                }
            };
        },
    };
});

const bridge = vi.hoisted(() => ({ nextId: 0, statusData: {} as Record<string, unknown> }));
vi.mock('@/components/systemTasks/systemTasksRuntime', async () => {
    const { createSystemTaskRunner } = await import('@/components/systemTasks/createSystemTaskRunner');
    const runner = createSystemTaskRunner({
        bridge: {
            async start(spec) {
                bridge.nextId += 1;
                return `task_${bridge.nextId}:${spec.kind}`;
            },
            async subscribe(taskId, listenerSet) {
                queueMicrotask(() => listenerSet.onResult({ protocolVersion: 1, taskId, ok: true, data: bridge.statusData as never }));
                return () => {};
            },
            async cancel() {},
            async respond() {},
        },
    });
    return { getSystemTasksRunner: () => runner };
});

vi.mock('@react-native-async-storage/async-storage', () => ({
    default: {
        getItem: async () => null,
        setItem: async () => {},
        removeItem: async () => {},
    },
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const { AuthProvider } = await import('@/auth/context/AuthContext');
const visibility = await import('@/desktop/thisComputer/thisComputerSessionVisibility');
const {
    DESKTOP_BACKGROUND_SERVICES_CHANGED_EVENT,
    DesktopTrayRuntime,
} = await import('./DesktopTrayRuntime');
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();

type TrayServiceRowSnapshot = Readonly<{
    relayUrl?: string;
    activeSessionCount?: number;
}>;

function readLatestTrayRows(): readonly TrayServiceRowSnapshot[] {
    const latest = host.trayStates.at(-1) as { services?: { rows?: readonly TrayServiceRowSnapshot[] } } | undefined;
    return latest?.services?.rows ?? [];
}

function makeSessionsList(count: number, machineId: string, serverId: string, prefix = 'sess'): Session[] {
    return Array.from({ length: count }, (_, i) => createSessionFixture({
        id: `${prefix}_${i}`,
        serverId,
        active: true,
        updatedAt: 1_000 + i,
        metadata: {
            machineId,
            path: `/work/${prefix}-${i}`,
            host: 'devbox.local',
        },
    }));
}

function makeDaemonStatus(params: Readonly<{
    machineId: string;
    relayUrl: string;
    accountId: string;
}>): Record<string, unknown> {
    return {
        serviceInstalled: true,
        daemonRunning: true,
        needsAuth: false,
        machineId: params.machineId,
        daemonServerUrl: params.relayUrl,
        daemonAccountId: params.accountId,
        serviceAutostart: 'enabled',
        runningManagedServiceCount: 1,
        serviceRowsComplete: true,
        serviceRows: [{
            relayUrl: params.relayUrl,
            state: 'connected',
            appManaged: true,
            serviceTargetMode: 'pinned',
            actions: ['restart', 'stop'],
        }],
    };
}

describe('DesktopTrayRuntime scoped session-count 4-control cost contracts', () => {
    const initialStorageState = storage.getState();

    beforeEach(async () => {
        host.listeners.clear();
        host.trayStates.length = 0;
        host.desktop = true;
        storage.setState(initialStorageState, true);
        await seedPersistedHomeProfilesForTests({
            profiles: [
                {
                    id: 'home-1',
                    name: 'Home 1',
                    serverUrl: 'https://home-1.example.test',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
                {
                    id: 'home-2',
                    name: 'Home 2',
                    serverUrl: 'https://home-2.example.test',
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                },
            ],
            activeServerId: 'home-1',
        });
        bridge.statusData = makeDaemonStatus({
            machineId: 'machine_home_1',
            relayUrl: 'https://home-1.example.test',
            accountId: 'acct_1',
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        storage.setState(initialStorageState, true);
    });

    it('keeps mounted DesktopTrayRuntime at 0 wakes/re-renders on unrelated churn while passing changed-row, Home/Account switch, and removal/re-seed controls', async () => {
        const machine1 = createMachineFixture({
            id: 'machine_home_1',
            active: true,
            activeAt: 1_000,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                host: 'devbox.local',
                platform: 'darwin',
                happyCliVersion: '0.3.0',
                happyHomeDir: '/h',
                homeDir: '/h',
            },
        });
        const home1Sessions = makeSessionsList(20, 'machine_home_1', 'home-1', 'h1_sess');
        storage.setState({
            isDataReady: true,
            profile: { ...storage.getState().profile, id: 'acct_1' },
            profileScope: { serverId: 'home-1', accountId: 'acct_1' },
            machines: { machine_home_1: machine1 },
        });
        storage.getState().applySessions(home1Sessions, 'full');

        let profilerCommits = 0;
        const screen = await renderScreen(
            <AuthProvider initialCredentials={{ token: 'tok', secret: 'sec' }}>
                <React.Profiler
                    id="desktop-tray-runtime"
                    onRender={() => {
                        profilerCommits += 1;
                    }}
                >
                    <DesktopTrayRuntime />
                </React.Profiler>
            </AuthProvider>,
        );

        try {
            await vi.waitFor(() => {
                expect(readLatestTrayRows()[0]?.activeSessionCount).toBe(20);
                expect(host.listeners.has(DESKTOP_BACKGROUND_SERVICES_CHANGED_EVENT)).toBe(true);
            });

            const countSpy = vi.spyOn(visibility, 'countActiveSessionsOnMachine');
            const resolveSpy = vi.spyOn(sessionMachineTarget, 'readDisplayMachineIdForSession');

            // Control 1: Unrelated store mutations -> 0 selector wakes, 0 display-target re-resolutions, 0 Profiler commits, 0 tray IPC pushes.
            // 1a. Foreign-Home sessionListRowsByServerId churn (10 writes on home-2).
            countSpy.mockClear();
            resolveSpy.mockClear();
            profilerCommits = 0;
            let ipcBefore = host.trayStates.length;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    const foreignRow = createSessionListRenderableSessionFixture({
                        id: `foreign_${i}`,
                        serverId: 'home-2',
                        updatedAt: 1_000 + i,
                    });
                    storage.setState((state) => ({
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            'home-2': {
                                ...state.sessionListRowsByServerId['home-2'],
                                [foreignRow.id]: foreignRow,
                            },
                        },
                    }));
                }
            });
            expect(countSpy).toHaveBeenCalledTimes(0);
            expect(resolveSpy).toHaveBeenCalledTimes(0);
            expect(profilerCommits).toBe(0);
            expect(host.trayStates.length).toBe(ipcBefore);

            // 1b. Machine heartbeat / daemon-state publications on machine_home_1 (10 ticks).
            resolveSpy.mockClear();
            profilerCommits = 0;
            ipcBefore = host.trayStates.length;
            await act(async () => {
                for (let tick = 1; tick <= 10; tick += 1) {
                    storage.setState((state) => ({
                        machines: {
                            ...state.machines,
                            machine_home_1: {
                                ...state.machines.machine_home_1!,
                                activeAt: 2_000 + tick * 1_000,
                                seq: 1 + tick,
                                daemonStateVersion: 1 + tick,
                            },
                        },
                    }));
                }
            });
            expect(resolveSpy).toHaveBeenCalledTimes(0);
            expect(profilerCommits).toBe(0);
            expect(host.trayStates.length).toBe(ipcBefore);

            // 1c. Real streaming applySessions updates (updatedAt/thinking/seq) + unrelated artifacts slice churn.
            resolveSpy.mockClear();
            profilerCommits = 0;
            ipcBefore = host.trayStates.length;
            await act(async () => {
                for (let tick = 1; tick <= 10; tick += 1) {
                    const current = storage.getState().sessions.h1_sess_0!;
                    storage.getState().applySessions([{
                        ...current,
                        updatedAt: 5_000 + tick,
                        thinking: tick % 2 === 1,
                        seq: 10 + tick,
                    }], 'full');
                }
                storage.setState((state) => ({ artifacts: { ...state.artifacts } }));
            });
            expect(resolveSpy).toHaveBeenCalledTimes(0);
            expect(profilerCommits).toBe(0);
            expect(host.trayStates.length).toBe(ipcBefore);

            // Control 2: Changed-row / relevant-mutation positive control -> immediate commit & tray IPC update.
            profilerCommits = 0;
            ipcBefore = host.trayStates.length;
            await act(async () => {
                const current = storage.getState().sessions.h1_sess_0!;
                storage.getState().applySessions([{
                    ...current,
                    active: false,
                    updatedAt: 9_000,
                }], 'full');
            });
            await vi.waitFor(() => {
                expect(readLatestTrayRows()[0]?.activeSessionCount).toBe(19);
            });
            expect(profilerCommits).toBeGreaterThan(0);
            expect(host.trayStates.length).toBeGreaterThan(ipcBefore);

            // Control 3: Scope / Home / Account switch control -> switches cleanly to home-2/acct_2 with zero stale count & 0 wakes on retired home-1.
            const machine2 = createMachineFixture({
                id: 'machine_home_2',
                active: true,
                activeAt: 1_000,
                seq: 1,
                daemonStateVersion: 1,
                metadata: {
                    host: 'devbox-2.local',
                    platform: 'darwin',
                    happyCliVersion: '0.3.0',
                    happyHomeDir: '/h2',
                    homeDir: '/h2',
                },
            });
            bridge.statusData = makeDaemonStatus({
                machineId: 'machine_home_2',
                relayUrl: 'https://home-2.example.test',
                accountId: 'acct_2',
            });
            await act(async () => {
                await setActiveServer({ serverId: 'home-2' });
                storage.setState({
                    isDataReady: true,
                    sessions: {},
                    profile: { ...storage.getState().profile, id: 'acct_2' },
                    profileScope: { serverId: 'home-2', accountId: 'acct_2' },
                    machines: { machine_home_2: machine2 },
                });
                storage.getState().applySessions(makeSessionsList(5, 'machine_home_2', 'home-2', 'h2_sess'), 'full');
                host.listeners.get(DESKTOP_BACKGROUND_SERVICES_CHANGED_EVENT)?.(null);
            });
            await vi.waitFor(() => {
                const row = readLatestTrayRows()[0];
                expect(row?.relayUrl).toBe('https://home-2.example.test');
                expect(row?.activeSessionCount).toBe(5);
            });

            countSpy.mockClear();
            resolveSpy.mockClear();
            profilerCommits = 0;
            ipcBefore = host.trayStates.length;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    const retiredRow = createSessionListRenderableSessionFixture({
                        id: `retired_h1_${i}`,
                        serverId: 'home-1',
                        updatedAt: 2_000 + i,
                    });
                    storage.setState((state) => ({
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            'home-1': {
                                ...state.sessionListRowsByServerId['home-1'],
                                [retiredRow.id]: retiredRow,
                            },
                        },
                    }));
                }
            });
            expect(countSpy).toHaveBeenCalledTimes(0);
            expect(resolveSpy).toHaveBeenCalledTimes(0);
            expect(profilerCommits).toBe(0);
            expect(host.trayStates.length).toBe(ipcBefore);

            // Control 4: Removal / re-seed recovery control -> falls back cleanly, recovers on re-seed, returns to 0 wakes on unrelated churn.
            profilerCommits = 0;
            await act(async () => {
                storage.setState({ sessions: {} });
            });
            await vi.waitFor(() => {
                expect(readLatestTrayRows()[0]?.activeSessionCount).toBe(0);
            });
            expect(profilerCommits).toBeGreaterThan(0);

            profilerCommits = 0;
            await act(async () => {
                storage.setState({ isDataReady: false });
            });
            await vi.waitFor(() => {
                expect(readLatestTrayRows()[0]?.activeSessionCount).toBeUndefined();
            });
            expect(profilerCommits).toBeGreaterThan(0);

            profilerCommits = 0;
            await act(async () => {
                storage.setState({ isDataReady: true });
                storage.getState().applySessions(makeSessionsList(3, 'machine_home_2', 'home-2', 'reseeded_sess'), 'full');
            });
            await vi.waitFor(() => {
                expect(readLatestTrayRows()[0]?.activeSessionCount).toBe(3);
            });
            expect(profilerCommits).toBeGreaterThan(0);

            countSpy.mockClear();
            resolveSpy.mockClear();
            profilerCommits = 0;
            ipcBefore = host.trayStates.length;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    const retiredRow = createSessionListRenderableSessionFixture({
                        id: `retired_after_reseed_${i}`,
                        serverId: 'home-1',
                        updatedAt: 3_000 + i,
                    });
                    storage.setState((state) => ({
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            'home-1': {
                                ...state.sessionListRowsByServerId['home-1'],
                                [retiredRow.id]: retiredRow,
                            },
                        },
                    }));
                }
            });
            expect(countSpy).toHaveBeenCalledTimes(0);
            expect(resolveSpy).toHaveBeenCalledTimes(0);
            expect(profilerCommits).toBe(0);
            expect(host.trayStates.length).toBe(ipcBefore);

            resolveSpy.mockClear();
            profilerCommits = 0;
            ipcBefore = host.trayStates.length;
            await act(async () => {
                for (let tick = 1; tick <= 5; tick += 1) {
                    storage.setState((state) => ({
                        machines: {
                            ...state.machines,
                            machine_home_2: {
                                ...state.machines.machine_home_2!,
                                activeAt: 4_000 + tick * 1_000,
                                seq: 1 + tick,
                                daemonStateVersion: 1 + tick,
                            },
                        },
                    }));
                    const current = storage.getState().sessions.reseeded_sess_0!;
                    storage.getState().applySessions([{
                        ...current,
                        updatedAt: 7_000 + tick,
                        thinking: tick % 2 === 1,
                        seq: 20 + tick,
                    }], 'full');
                }
            });
            expect(resolveSpy).toHaveBeenCalledTimes(0);
            expect(profilerCommits).toBe(0);
            expect(host.trayStates.length).toBe(ipcBefore);
        } finally {
            await act(async () => screen.tree.unmount());
        }
    });

    it('re-attributes immediately on structural machine replacement while keeping 100-session heartbeats and streaming ticks at 0 re-resolutions', () => {
        const machine = createMachineFixture({
            id: 'machine_home_1',
            active: true,
            activeAt: 1_000,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                host: 'devbox.local',
                platform: 'darwin',
                happyCliVersion: '0.3.0',
                happyHomeDir: '/h',
                homeDir: '/h',
            },
        });
        storage.setState({
            isDataReady: true,
            profileScope: { serverId: 'home-1', accountId: 'acct_1' },
            machines: { machine_home_1: machine },
        });
        storage.getState().applySessions(makeSessionsList(100, 'machine_home_1', 'home-1', 'bulk_sess'), 'full');
        expect(visibility.countActiveSessionsOnMachine(storage.getState().sessions, 'machine_home_1')).toBe(100);

        const resolveSpy = vi.spyOn(sessionMachineTarget, 'readDisplayMachineIdForSession');
        for (let tick = 1; tick <= 5; tick += 1) {
            storage.setState((state) => ({
                machines: {
                    ...state.machines,
                    machine_home_1: {
                        ...state.machines.machine_home_1!,
                        activeAt: 2_000 + tick * 1_000,
                        seq: 1 + tick,
                        daemonStateVersion: 1 + tick,
                    },
                },
            }));
            const current = storage.getState().sessions.bulk_sess_0!;
            storage.getState().applySessions([{
                ...current,
                updatedAt: 5_000 + tick,
                thinking: tick % 2 === 1,
                seq: 10 + tick,
            }], 'full');
            expect(visibility.countActiveSessionsOnMachine(storage.getState().sessions, 'machine_home_1')).toBe(100);
        }
        expect(resolveSpy).toHaveBeenCalledTimes(0);

        storage.setState((state) => ({
            machines: {
                ...state.machines,
                machine_home_1: {
                    ...state.machines.machine_home_1!,
                    replacedByMachineId: 'machine_replacement',
                },
                machine_replacement: createMachineFixture({
                    id: 'machine_replacement',
                    active: true,
                    activeAt: 10_000,
                }),
            },
        }));
        expect(visibility.countActiveSessionsOnMachine(storage.getState().sessions, 'machine_home_1')).toBe(0);
    });
});
