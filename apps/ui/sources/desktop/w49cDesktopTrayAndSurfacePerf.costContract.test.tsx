import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import * as relayDriftModel from '@/sync/domains/server/relayDrift/relayDriftModel';
import * as sessionMachineTarget from '@/sync/ops/sessionMachineTarget';

installDisconnectedServerSocketBoundary();

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({
    listeners: new Map<string, (payload: unknown) => void>(),
    trayStates: [] as Array<Record<string, any>>,
    surfaceSnapshot: [] as Array<Record<string, any>>,
    desktop: true,
}));

vi.mock('@/utils/platform/desktopHost', async () => {
    const actual = await vi.importActual<typeof import('@/utils/platform/desktopHost')>('@/utils/platform/desktopHost');
    return {
        ...actual,
        isDesktopHost: () => host.desktop,
        invokeDesktopHost: async (command: string, args?: Record<string, any>) => {
            if (command === 'desktop_set_tray_state') {
                host.trayStates.push(args?.state);
                return null;
            }
            if (command === 'desktop_app_window_surfaces') {
                return host.surfaceSnapshot;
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
const { countActiveSessionsOnMachine } = await import('./thisComputer/thisComputerSessionVisibility');
const { DesktopTrayRuntime } = await import('./tray/DesktopTrayRuntime');
const {
    getDesktopAppWindowMountedSurfaces,
    observeDesktopAppWindowSurfaces,
    subscribeDesktopAppWindowMountedSurfaces,
} = await import('./window/appWindowSurface');
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();

function makeSessions(count: number, machineId: string): Record<string, Session> {
    const sessions: Record<string, Session> = {};
    for (let i = 0; i < count; i += 1) {
        const id = `sess_${i}`;
        sessions[id] = createSessionFixture({
            id,
            active: true,
            updatedAt: 1000 + i,
            metadata: {
                machineId,
                path: `/work/repo-${i}`,
                host: 'devbox.local',
            },
        });
    }
    return sessions;
}

describe('W49-C Desktop tray, session visibility, and app-window surface cost contracts', () => {
    const initialStorageState = storage.getState();

    beforeEach(async () => {
        host.listeners.clear();
        host.trayStates.length = 0;
        host.surfaceSnapshot = [];
        host.desktop = true;
        storage.setState(initialStorageState, true);
        await seedPersistedHomeProfilesForTests({
            profiles: [{
                id: 'home',
                name: 'Home',
                serverUrl: 'https://home.example.test',
                createdAt: 1,
                updatedAt: 1,
                lastUsedAt: 1,
            }],
            activeServerId: 'home',
        });
        bridge.statusData = {
            serviceInstalled: true,
            daemonRunning: true,
            needsAuth: false,
            machineId: 'machine_local',
            daemonServerUrl: 'https://home.example.test',
            daemonAccountId: 'acct_local',
            serviceAutostart: 'enabled',
            runningManagedServiceCount: 1,
            serviceRowsComplete: true,
            serviceRows: [{
                relayUrl: 'https://home.example.test',
                state: 'connected',
                appManaged: true,
                serviceTargetMode: 'pinned',
                actions: ['restart', 'stop'],
            }],
        };
    });

    afterEach(() => {
        vi.restoreAllMocks();
        storage.setState(initialStorageState, true);
    });

    it('avoids O(N) machine re-resolution on session updatedAt/thinking ticks while accurately tracking real changes', () => {
        const sessions = makeSessions(200, 'machine_local');
        storage.setState({
            isDataReady: true,
            sessions,
            machines: {
                machine_local: {
                    id: 'machine_local',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    metadata: { host: 'devbox.local', platform: 'darwin', happyCliVersion: '0.3.0', happyHomeDir: '/h', homeDir: '/h' },
                    metadataVersion: 1,
                    daemonState: null,
                    daemonStateVersion: 0,
                },
            },
        });

        expect(countActiveSessionsOnMachine(sessions, 'machine_local')).toBe(200);

        const resolveSpy = vi.spyOn(sessionMachineTarget, 'readDisplayMachineIdForSession');
        let current = sessions;
        for (let tick = 1; tick <= 20; tick += 1) {
            current = {
                ...current,
                sess_0: {
                    ...current.sess_0!,
                    updatedAt: 2000 + tick,
                    thinking: tick % 2 === 0,
                    seq: tick,
                },
            };
            expect(countActiveSessionsOnMachine(current, 'machine_local')).toBe(200);
        }
        // Unchanged liveness & metadata fields must trigger 0 machine-id re-resolutions.
        expect(resolveSpy).toHaveBeenCalledTimes(0);

        // Real-change control 1: adding 1 active session resolves only that 1 session.
        current = {
            ...current,
            sess_200: createSessionFixture({
                id: 'sess_200',
                active: true,
                metadata: { machineId: 'machine_local', path: '/work/new', host: 'devbox.local' },
            }),
        };
        expect(countActiveSessionsOnMachine(current, 'machine_local')).toBe(201);
        expect(resolveSpy).toHaveBeenCalledTimes(1);

        // Real-change control 2: deactivating a session decrements without resolving inactive session.
        current = {
            ...current,
            sess_0: { ...current.sess_0!, active: false },
        };
        expect(countActiveSessionsOnMachine(current, 'machine_local')).toBe(200);
        expect(resolveSpy).toHaveBeenCalledTimes(1);

        // Real-change control 3: migrating a session metadata machineId resolves only that 1 session.
        current = {
            ...current,
            sess_1: {
                ...current.sess_1!,
                metadata: { ...current.sess_1!.metadata!, machineId: 'machine_other' },
            },
        };
        storage.setState({ sessions: current });
        expect(countActiveSessionsOnMachine(current, 'machine_local')).toBe(199);
        expect(resolveSpy).toHaveBeenCalledTimes(2);
    });

    it('keeps DesktopTrayRuntime silent on unrelated sessionMessages store writes and avoids repeated relay URL checks', async () => {
        const sessions = makeSessions(200, 'machine_local');
        storage.setState({
            isDataReady: true,
            profile: { ...storage.getState().profile, id: 'acct_local' },
            sessions,
        });

        const screen = await renderScreen(
            <AuthProvider initialCredentials={{ token: 'tok', secret: 'sec' }}>
                <DesktopTrayRuntime />
            </AuthProvider>,
        );
        await vi.waitFor(() => {
            const latest = host.trayStates.at(-1);
            expect(latest?.services?.rows?.[0]?.activeSessionCount).toBe(200);
        });

        const relayCheckSpy = vi.spyOn(relayDriftModel, 'isDaemonOnActiveRelay');
        const resolveSpy = vi.spyOn(sessionMachineTarget, 'readDisplayMachineIdForSession');
        const ipcBefore = host.trayStates.length;

        // 25 unrelated message stream mutations must NOT wake the tray selector at all.
        await act(async () => {
            for (let i = 0; i < 25; i += 1) {
                storage.setState((state) => ({
                    sessionMessages: {
                        ...state.sessionMessages,
                        [`sess_msg_${i}`]: {
                            messageIdsOldestFirst: [],
                            messagesById: {},
                            messagesMap: {},
                            reducerState: state.sessionMessages['sess_0']?.reducerState ?? ({} as any),
                            latestThinkingMessageId: null,
                            latestThinkingMessageActivityAtMs: null,
                            messagesVersion: i + 1,
                            isLoaded: true,
                        },
                    },
                }));
            }
        });

        expect(relayCheckSpy).toHaveBeenCalledTimes(0);
        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(host.trayStates.length).toBe(ipcBefore);

        // 10 updatedAt/thinking ticks on sess_0 must NOT trigger relay URL checks or IPC pushes.
        await act(async () => {
            for (let tick = 1; tick <= 10; tick += 1) {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        sess_0: {
                            ...state.sessions.sess_0!,
                            updatedAt: 5000 + tick,
                            thinking: tick % 2 === 1,
                        },
                    },
                }));
            }
        });

        expect(relayCheckSpy).toHaveBeenCalledTimes(0);
        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(host.trayStates.length).toBe(ipcBefore);

        // Real-change control: activating a 201st session updates the tray IPC count to 201.
        await act(async () => {
            storage.setState((state) => ({
                sessions: {
                    ...state.sessions,
                    sess_200: createSessionFixture({
                        id: 'sess_200',
                        active: true,
                        metadata: { machineId: 'machine_local', path: '/work/new', host: 'devbox.local' },
                    }),
                },
            }));
        });

        await vi.waitFor(() => {
            expect(host.trayStates.at(-1)?.services?.rows?.[0]?.activeSessionCount).toBe(201);
        });
        expect(host.trayStates.length).toBe(ipcBefore + 1);

        await act(async () => screen.tree.unmount());
    });

    it('compares mounted app-window surface methods without JSON.stringify churn', async () => {
        const surface = {
            windowId: 'editor',
            homeId: 'home-b',
            accountId: 'alice',
            sessionId: 'sess_1',
            focused: true,
            methods: ['mounted-workflow', 'open-file'],
        };
        host.surfaceSnapshot = [surface];
        const stop = await observeDesktopAppWindowSurfaces();
        let publications = 0;
        const unsubscribe = subscribeDesktopAppWindowMountedSurfaces(() => {
            publications += 1;
        });
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const surfaceListener = host.listeners.get('desktopAppWindow://surface');
            expect(surfaceListener).toBeDefined();
            for (let i = 0; i < 50; i += 1) {
                surfaceListener?.({
                    ...surface,
                    focused: i % 2 === 0,
                    methods: ['mounted-workflow', 'open-file'],
                });
            }
            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(publications).toBe(0);

            // Real-change control: adding a method publishes once without JSON.stringify.
            surfaceListener?.({
                ...surface,
                methods: ['mounted-workflow', 'open-file', 'inspect'],
            });
            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(publications).toBe(1);
            expect(getDesktopAppWindowMountedSurfaces()[0]?.methods).toEqual([
                'mounted-workflow',
                'open-file',
                'inspect',
            ]);
        } finally {
            unsubscribe();
            stop();
        }
    });
});
