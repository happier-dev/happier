import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { UPDATES_ROUTE } from '@/components/updates/updatesRoute';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';

// The Tauri renderer uses the web stylesheet adapter; the source test resolver defaults to native.
vi.mock('@/theme/css/themeStylesheet', () => import('@/theme/css/themeStylesheet.web'));

installDisconnectedServerSocketBoundary();

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * The tray's services half through its real owners (A13-09): the status parser and shared status,
 * the drift banner and connection health, the row projection, the label builder, the tray bridge
 * wrapper, the saved-Home resolver and the active-server switch. Mocked are only boundaries: the
 * native host bridge, the system-task bridge (hsetup), credential persistence and Socket transport,
 * the router and the text catalogue. The status line's mapping from connection health is
 * `buildDesktopTrayState`'s own tests (A13-09: no internal hook is mocked here).
 */

const host = vi.hoisted(() => ({
    listeners: new Map<string, (payload: unknown) => void>(),
    trayStates: [] as Array<Record<string, any>>,
    nextDestination: null as unknown,
    desktop: true,
}));
vi.mock('@/utils/platform/desktopHost', async () => {
    const actual = await vi.importActual<typeof import('@/utils/platform/desktopHost')>('@/utils/platform/desktopHost');
    return {
        ...actual,
        isDesktopHost: () => host.desktop,
        invokeDesktopHost: async (command: string, args?: Record<string, any>) => {
            if (command !== 'desktop_set_tray_state') return null;
            host.trayStates.push(args?.state);
            const destination = host.nextDestination;
            host.nextDestination = null;
            return destination;
        },
        listenDesktopHostEvent: async (event: string, handler: (payload: unknown) => void) => {
            host.listeners.set(event, handler);
            return () => host.listeners.delete(event);
        },
    };
});

const bridge = vi.hoisted(() => ({ nextId: 0, statusReads: 0, statusData: {} as Record<string, unknown>,
    holdStatus: null as null | ((spec: unknown) => Promise<Record<string, unknown>>),
    heldStatus: new Map<string, Promise<Record<string, unknown>>>(),
}));
vi.mock('@/components/systemTasks/systemTasksRuntime', async () => {
    const { createSystemTaskRunner } = await import('@/components/systemTasks/createSystemTaskRunner');
    const runner = createSystemTaskRunner({
        bridge: {
            async start(spec) {
                if (spec.kind === 'daemon.service.status.v1') bridge.statusReads += 1;
                // Unique across tests: the runner keeps every task it has seen by id.
                bridge.nextId += 1;
                const taskId = `task_${bridge.nextId}:${spec.kind}`;
                if (spec.kind === 'daemon.service.status.v1' && bridge.holdStatus) {
                    bridge.heldStatus.set(taskId, bridge.holdStatus(spec));
                }
                return taskId;
            },
            async subscribe(taskId, listenerSet) {
                const held = bridge.heldStatus.get(taskId);
                bridge.heldStatus.delete(taskId);
                if (held) {
                    void held.then(data => listenerSet.onResult({ protocolVersion: 1, taskId, ok: true, data: data as never }));
                } else {
                    queueMicrotask(() => listenerSet.onResult({ protocolVersion: 1, taskId, ok: true, data: bridge.statusData as never }));
                }
                return () => {};
            },
            async cancel() {},
            async respond() {},
        },
    });
    return { getSystemTasksRunner: () => runner };
});

// Credential persistence is empty at the SDK boundary; auth and relay switching remain real.
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
} }));

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: (value: unknown) => router.push(value) } }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const { getActiveServerSnapshot, resolveSavedServerProfileByUrl } = await import('@/sync/domains/server/serverProfiles');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { DesktopTrayRuntime } = await import('./DesktopTrayRuntime');

// The app entry loads this owner before tray events can switch the active Home.
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();

const home = (id: string, serverUrl: string, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, serverUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1, ...extra });

async function seedSavedHomes(servers: Record<string, ReturnType<typeof home>>, activeServerId: string) {
    await seedPersistedHomeProfilesForTests({ profiles: Object.values(servers), activeServerId });
}

const row = (relayUrl: string, extra: Record<string, unknown> = {}) => ({
    relayUrl,
    state: 'connected',
    appManaged: true,
    serviceTargetMode: 'pinned',
    actions: ['restart', 'stop'],
    ...extra,
});

async function mountTray() {
    const screen = await renderScreen(<AuthProvider initialCredentials={null}><DesktopTrayRuntime /></AuthProvider>);
    await vi.waitFor(() => expect(host.trayStates.at(-1)?.services?.status).toBe('listed'));
    return screen;
}

describe('DesktopTrayRuntime — this computer\'s services (R16 c)', () => {
    beforeEach(async () => {
        await seedSavedHomes({
            home: home('home', 'https://home.example.test'),
            work: home('work', 'https://work.example.test'),
            first: home('first', 'https://shared.example.test', { serverIdentityId: 'srv_first', canonicalServerUrl: 'https://shared.example.test' }),
            second: home('second', 'https://shared.example.test', { serverIdentityId: 'srv_second', canonicalServerUrl: 'https://shared.example.test' }),
        }, 'home');
        bridge.statusData = {
            serviceInstalled: true,
            daemonRunning: true,
            needsAuth: true,
            daemonServerUrl: 'https://home.example.test',
            // The managed services disagree: the one setting is unknown.
            serviceAutostart: null,
            runningManagedServiceCount: 1,
            serviceRowsComplete: true,
            serviceRows: [
                row('https://home.example.test', { serviceTargetMode: 'default-following' }),
                row('https://work.example.test', { state: 'offline', actions: ['start'] }),
            ],
        };
    });

    afterEach(() => {
        bridge.holdStatus = null;
        bridge.heldStatus.clear();
        host.listeners.clear();
        host.trayStates.length = 0;
        host.nextDestination = null;
        host.desktop = true;
        router.push.mockClear();
    });

    it('sends every service with the app\'s Home judged against the app\'s account, and the managed services\' one login-start mode (A13-02)', async () => {
        const screen = await mountTray();
        const state = host.trayStates.at(-1)!;
        // The executor said connected; the daemon on the app's Home still needs to sign in.
        expect(state.services.rows[0]).toMatchObject({ relayUrl: 'https://home.example.test', state: 'needs_attention' });
        expect(state.services.rows[1]).toMatchObject({ relayUrl: 'https://work.example.test', state: 'offline' });
        expect(state.serviceAutostart).toBeNull();
        expect(state.runningManagedServiceCount).toBe(1);
        expect(state.taskParams).toMatchObject({ relayUrl: 'https://home.example.test' });
        expect(state.labels.sessions).toBe('settingsDesktop.tray.sessions');
        await act(async () => screen.tree.unmount());
    });

    it('refreshes only the renamed Home row with the daemon status unchanged', async () => {
        const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const screen = await mountTray();
        const before = host.trayStates.at(-1)!;
        expect(before.services.rows[1]).toMatchObject({ name: 'work' });
        try {
            await act(async () => primeServerFeaturesSnapshot({
                serverId: 'work',
                snapshot: {
                    status: 'ready',
                    features: { ...createRootLayoutFeaturesResponse(), homePresentation: { v: 1, displayName: 'Renamed Work' } },
                },
            }));
            await vi.waitFor(() => expect(host.trayStates.at(-1)?.services.rows[1]).toMatchObject({ name: 'Renamed Work' }));
            expect(host.trayStates.at(-1)?.services.rows[0]).toBe(before.services.rows[0]);
        } finally {
            await screen.unmount();
            resetServerFeaturesClientForTests();
        }
    });

    it('opens the screen a rebuilt window was asked for, and re-reads after a native service change', async () => {
        host.nextDestination = 'updates';
        const screen = await mountTray();
        await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith('/settings/updates'));

        const readsBefore = bridge.statusReads;
        await act(async () => {
            host.listeners.get('desktop_background_services_changed')?.(null);
        });
        await vi.waitFor(() => expect(bridge.statusReads).toBe(readsBefore + 1));

        // The tray menu is about to open: the native side asks for current rows (N-12).
        await act(async () => {
            host.listeners.get('desktop_tray_refresh_requested')?.(null);
        });
        await vi.waitFor(() => expect(bridge.statusReads).toBe(readsBefore + 2));
        await act(async () => screen.tree.unmount());
    });

    it('switches to the saved Home a row opened, and sends an ambiguous address to where the person can choose (D11-3, A13-05)', async () => {
        expect(resolveSavedServerProfileByUrl('https://shared.example.test').kind).toBe('ambiguous');
        const screen = await mountTray();

        await act(async () => {
            host.listeners.get('desktop_open_home_requested')?.({ relayUrl: 'https://work.example.test' });
        });
        await vi.waitFor(() => expect(getActiveServerSnapshot().serverId).toBe('work'));

        await act(async () => {
            host.listeners.get('desktop_open_home_requested')?.({ relayUrl: 'https://shared.example.test' });
        });
        await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith('/settings/machines/this-computer'));
        expect(getActiveServerSnapshot().serverId).toBe('work');
        await act(async () => screen.tree.unmount());
    });

    it('opens Settings and Updates requested by the tray while the window already exists', async () => {
        const screen = await mountTray();
        await act(async () => {
            host.listeners.get('desktop_open_settings_requested')?.(null);
            host.listeners.get('desktop_open_updates_requested')?.(null);
        });
        expect(router.push.mock.calls.map(([route]) => route)).toEqual([
            SETTINGS_ROUTES.general,
            UPDATES_ROUTE,
        ]);
        await act(async () => screen.tree.unmount());
        expect(host.listeners.has('desktop_open_settings_requested')).toBe(false);
        expect(host.listeners.has('desktop_open_updates_requested')).toBe(false);
    });

    it('pushes nothing and listens to nothing outside the desktop shell', async () => {
        host.desktop = false;
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><DesktopTrayRuntime /></AuthProvider>);
        await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
        expect(host.trayStates).toEqual([]);
        expect(host.listeners.size).toBe(0);
        await act(async () => screen.tree.unmount());
    });

    it('reads the status line from connection health and the drift banner, the owners every surface uses', async () => {
        const screen = await mountTray();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const previous = storage.getState();
        try {
            // Drive the real transport projection, not a replacement health/drift hook.
            await act(async () => {
                storage.getState().setSocketStatus('disconnected');
                storage.getState().resetEndpointConnectivity();
            });
            await vi.waitFor(() => expect(host.trayStates.at(-1)).toMatchObject({
                status: 'connecting', label: 'status.connecting', detail: 'status.unknown',
            }));

            await act(async () => storage.getState().setEndpointConnectivity({
                status: 'offline', reason: null, attempt: 1, nextRetryAt: null,
                lastConnectedAt: null, lastDisconnectedAt: 1, lastErrorMessage: null,
            }));
            await vi.waitFor(() => expect(host.trayStates.at(-1)).toMatchObject({
                status: 'server_unreachable', label: 'status.disconnected', detail: 'status.unknown',
            }));
        } finally {
            await act(async () => screen.tree.unmount());
            storage.setState(previous, true);
        }
    });

    it('offers CSS recovery while personal CSS is applied and pushes only when availability changes', async () => {
        const { JSDOM } = await import('jsdom');
        const { applyThemeStylesheet } = await import('@/theme/css/themeStylesheet.web');
        const { resolveThemeCssLaunch } = await import('@/theme/css/themeCssLaunch');
        const screen = await mountTray();
        const layers = { source: '', personal: 'body { display: none; }' };
        const { window } = new JSDOM();
        vi.stubGlobal('document', window.document);
        try {
            expect(host.trayStates.at(-1)).not.toHaveProperty('reloadWithoutCssLabel');
            const before = host.trayStates.length;
            await act(async () => { applyThemeStylesheet(layers, 'light'); });
            expect(host.trayStates.at(-1)?.reloadWithoutCssLabel).toBe('customThemeCss.reloadWithoutCss');
            expect(host.trayStates).toHaveLength(before + 1);

            await act(async () => {
                applyThemeStylesheet({ ...layers, personal: 'body { visibility: hidden; }' }, 'light');
            });
            expect(host.trayStates).toHaveLength(before + 1);

            await act(async () => {
                const recovery = resolveThemeCssLaunch('?noCustomCss=1');
                applyThemeStylesheet(recovery.select(() => layers), 'light');
            });
            expect(host.trayStates.at(-1)).not.toHaveProperty('reloadWithoutCssLabel');
            expect(host.trayStates).toHaveLength(before + 2);
        } finally {
            await act(async () => screen.tree.unmount());
            applyThemeStylesheet(null, 'light');
            vi.unstubAllGlobals();
            window.close();
        }
    });

    it('reads the new Home once for mounted surfaces and ignores the old Home’s late status', async () => {
        bridge.statusData = {
            ...bridge.statusData, daemonRunning: false, needsAuth: false, machineId: 'machine-home', daemonAccountId: 'account-home',
        };
        const { useThisComputerSetupPreflight } = await import('@/components/onboarding/checklists/setupThisComputer/useThisComputerSetupPreflight');
        const bannerTitle = vi.fn<(title: string | null) => void>();
        const pendingChecks = vi.fn<(relayUrl: string | null, checking: boolean | undefined) => void>();
        function SecondConsumer() {
            const preflight = useThisComputerSetupPreflight();
            bannerTitle(preflight.relayDriftBanner?.title ?? null);
            pendingChecks(preflight.activeRelayUrl, preflight.checking);
            return null;
        }
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><DesktopTrayRuntime /><SecondConsumer /></AuthProvider>);
        await vi.waitFor(() => expect(host.trayStates.at(-1)?.services?.status).toBe('listed'));
        expect(bannerTitle).toHaveBeenLastCalledWith('machine.thisComputer.title.daemon_not_running');
        const oldHome = createDeferred<Record<string, unknown>>();
        const newHome = createDeferred<Record<string, unknown>>();
        const readsBefore = bridge.statusReads;
        bridge.holdStatus = spec => (spec as { params: { relayUrl: string } }).params.relayUrl === 'https://work.example.test'
            ? newHome.promise : oldHome.promise;
        try {
            await act(async () => host.listeners.get('desktop_background_services_changed')?.(null));
            expect(bridge.statusReads).toBe(readsBefore + 1);
            const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
            await act(async () => { await setActiveServerId('work'); });
            expect(host.trayStates.at(-1)).toMatchObject({
                taskParams: { relayUrl: 'https://work.example.test' },
                services: { status: 'pending' },
                detail: 'status.unknown',
            });
            expect(bannerTitle).toHaveBeenLastCalledWith(null);
            const newHomeChecks = pendingChecks.mock.calls
                .filter(([relayUrl]) => relayUrl === 'https://work.example.test').map(([, checking]) => checking);
            expect(newHomeChecks).toEqual(expect.arrayContaining([true]));
            expect(newHomeChecks).not.toContain(false);
            expect(bridge.statusReads).toBe(readsBefore + 2);

            await act(async () => newHome.resolve({
                ...bridge.statusData, daemonRunning: true, daemonServerUrl: 'https://work.example.test',
                machineId: 'machine-work', daemonAccountId: 'account-work',
                serviceRows: [row('https://work.example.test')],
            }));
            expect(host.trayStates.at(-1)).toMatchObject({
                services: { status: 'listed', rows: [expect.objectContaining({ relayUrl: 'https://work.example.test', state: 'connected' })] },
                detail: 'status.unknown',
            });

            const healthy = host.trayStates.at(-1);
            await act(async () => oldHome.resolve(bridge.statusData));
            expect(host.trayStates.at(-1)).toBe(healthy);
            expect(bannerTitle).toHaveBeenLastCalledWith(null);
            expect(bridge.statusReads).toBe(readsBefore + 2);
        } finally {
            await act(async () => {
                oldHome.resolve(bridge.statusData);
                newHome.resolve(bridge.statusData);
                screen.tree.unmount();
            });
        }
    });

    it('suppresses redundant desktop_set_tray_state IPC pushes across unchanged status refreshes and pushes once on real change', async () => {
        const screen = await mountTray();
        try {
            const pushesAfterMount = host.trayStates.length;
            const readsAfterMount = bridge.statusReads;

            // Ten tray refresh requests whose daemon status payload is semantically identical must
            // not rebuild the native OS tray menu over IPC.
            for (let i = 0; i < 10; i += 1) {
                await act(async () => {
                    host.listeners.get('desktop_tray_refresh_requested')?.(null);
                });
                await vi.waitFor(() => expect(bridge.statusReads).toBe(readsAfterMount + i + 1));
            }
            await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
            expect(host.trayStates.length).toBe(pushesAfterMount);

            // A real service state change pushes exactly once.
            bridge.statusData = {
                ...bridge.statusData,
                serviceRows: [
                    row('https://home.example.test', { serviceTargetMode: 'default-following' }),
                    row('https://work.example.test', { state: 'connected', actions: ['restart', 'stop'] }),
                ],
            };
            await act(async () => {
                host.listeners.get('desktop_background_services_changed')?.(null);
            });
            await vi.waitFor(() => expect(host.trayStates.length).toBe(pushesAfterMount + 1));
            expect(host.trayStates.at(-1)?.services.rows[1]).toMatchObject({
                relayUrl: 'https://work.example.test',
                state: 'connected',
            });
        } finally {
            await act(async () => screen.tree.unmount());
        }
    });
});
