import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    CurrentRouteLocationProvider,
    type CurrentRouteLocation,
} from '@/components/appShell/workspace/currentRouteLocation';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    resetServerProfilesRuntimeForTests,
    setActiveServerId,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { storage } from '@/sync/domains/state/storageStore';
import type { CurrentUiContextReader } from './CurrentUiContextProvider';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routeState = vi.hoisted(() => ({
    pathname: '/machine/m1',
    params: { id: 'm1' } as Record<string, string>,
    segments: ['(app)', 'machine', '[id]'] as string[],
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web', select: (options: Record<string, unknown>) => options.web ?? options.default },
    });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: () => routeState.pathname,
        params: () => routeState.params,
        segments: () => routeState.segments,
    }).module;
});

vi.mock('@/utils/runtime/useHostActivelyViewed', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/runtime/useHostActivelyViewed')>()),
    readHostActivelyViewed: () => true,
    subscribeToHostActivelyViewed: () => () => {},
    useHostActivelyViewed: () => true,
}));

const EMPTY_COMMANDS = Object.freeze([]);
const STABLE_COMMAND_INVENTORY = Object.freeze({
    read: () => EMPTY_COMMANDS,
    subscribe: () => () => {},
});

vi.mock('./CurrentUiContextCommands', () => ({
    CurrentUiContextCommandsProvider: ({ children }: { children: React.ReactNode }) => children,
    CurrentUiContextWorkspaceCommandsBoundary: ({ children }: { children: React.ReactNode }) => children,
    useCurrentUiContextCommandInventory: () => STABLE_COMMAND_INVENTORY,
}));

vi.mock('@/modal', async () => ({
    ...(await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
    useVisibleModalKind: () => null,
}));

vi.mock('@/modal/ModalProvider', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/modal/ModalProvider')>()),
    useVisibleModalKind: () => null,
    useVisibleModalId: () => null,
    useModalContentId: () => null,
}));

const {
    CurrentUiContextProvider,
    useOptionalCurrentUiContextReader,
} = await import('./CurrentUiContextProvider');

const initialStorage = storage.getState();

afterEach(async () => {
    await standardCleanup();
    routeState.pathname = '/machine/m1';
    routeState.params = { id: 'm1' };
    routeState.segments = ['(app)', 'machine', '[id]'];
    storage.setState(initialStorage, true);
    resetServerProfilesRuntimeForTests();
});

describe('CurrentUiContextProvider machine presence cost contract', () => {
    it('keeps CurrentUiContextProvider at 0 commits across machine presence heartbeats while preserving changed-row, route/Home scope-switch, and recovery controls', async () => {
        const homeA = await upsertServerProfile({
            serverUrl: 'https://current-ui-home-a.test',
            name: 'Home A',
        });
        const homeB = await upsertServerProfile({
            serverUrl: 'https://current-ui-home-b.test',
            name: 'Home B',
        });
        await setActiveServerId(homeA.id, { scope: 'device' });

        const m1HomeA = createMachineFixture({
            id: 'm1',
            activeAt: 100,
            updatedAt: 100,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Studio Mac',
            },
        });
        const m2HomeA = createMachineFixture({
            id: 'm2',
            activeAt: 100,
            updatedAt: 100,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Build Box',
            },
        });
        const mOtherHomeA = createMachineFixture({
            id: 'm-other',
            activeAt: 100,
            updatedAt: 100,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Unrelated Mac',
            },
        });
        const m2HomeB = createMachineFixture({
            id: 'm2',
            activeAt: 200,
            updatedAt: 200,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Home B Build Box',
            },
        });

        await act(async () => {
            const state = storage.getState();
            state.applySettingsLocal(normalizeVoiceSettingsLocalDelta({
                voice: {
                    ...state.settings.voice,
                    privacy: {
                        ...state.settings.voice.privacy,
                        shareDeviceInventory: true,
                    },
                },
            }, state.settings));
            storage.setState({ profileScope: { serverId: homeA.id, accountId: 'account-a' } });
            storage.getState().applyMachines(
                [m1HomeA, m2HomeA, mOtherHomeA],
                true,
                { sourceServerId: homeA.id, sourceAccountId: 'account-a' },
            );
            storage.getState().markMachineListSettled(homeA.id);
            storage.getState().applyMachines(
                [m2HomeB],
                true,
                { sourceServerId: homeB.id, sourceAccountId: 'account-b' },
            );
            storage.getState().markMachineListSettled(homeB.id);
        });

        let capturedReader: CurrentUiContextReader | null = null;
        let setRoute!: (next: CurrentRouteLocation) => void;
        let commits = 0;

        function ReaderProbe() {
            capturedReader = useOptionalCurrentUiContextReader();
            return null;
        }

        function Harness() {
            const [location, setLocation] = React.useState<CurrentRouteLocation>({
                pathname: '/machine/m1',
                params: { id: 'm1' },
            });
            setRoute = setLocation;
            const stableTree = React.useMemo(
                () => (
                    <AppPaneProvider>
                        <MainAppTabStateProvider>
                            <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                                <React.Profiler id="current-ui-context" onRender={() => { commits += 1; }}>
                                    <CurrentUiContextProvider>
                                        <ReaderProbe />
                                    </CurrentUiContextProvider>
                                </React.Profiler>
                            </PluginSurfaceFocusEligibilityProvider>
                        </MainAppTabStateProvider>
                    </AppPaneProvider>
                ),
                [],
            );
            return (
                <CurrentRouteLocationProvider value={location}>
                    {stableTree}
                </CurrentRouteLocationProvider>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(capturedReader).not.toBeNull();
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'machine',
                title: 'Studio Mac',
            });

            // 1. Unrelated store mutations (routed machine presence heartbeats + unrelated machine churn) -> 0 commits.
            commits = 0;
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    const liveM1 = storage.getState().machines['m1']!;
                    const liveOther = storage.getState().machines['m-other']!;
                    storage.getState().applyMachines(
                        [
                            {
                                ...liveM1,
                                seq: (liveM1.seq ?? 1) + 1,
                                activeAt: 100 + step * 1000,
                                updatedAt: 100 + step * 1000,
                                daemonStateVersion: (liveM1.daemonStateVersion ?? 1) + 1,
                            },
                            {
                                ...liveOther,
                                seq: (liveOther.seq ?? 1) + 1,
                                activeAt: 100 + step * 1000,
                                updatedAt: 100 + step * 1000,
                                daemonStateVersion: (liveOther.daemonStateVersion ?? 1) + 1,
                                metadata: {
                                    ...liveOther.metadata!,
                                    displayName: `Unrelated Mac ${step}`,
                                },
                            },
                        ],
                        false,
                        { sourceServerId: homeA.id, sourceAccountId: 'account-a' },
                    );
                });
            }
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> rename and lock/unlock transitions update navigation.title immediately.
            await act(async () => {
                const liveM1 = storage.getState().machines['m1']!;
                storage.getState().applyMachines(
                    [{
                        ...liveM1,
                        seq: (liveM1.seq ?? 1) + 10,
                        activeAt: 30_000,
                        updatedAt: 30_000,
                        metadata: {
                            ...liveM1.metadata!,
                            displayName: 'Renamed Mac',
                        },
                    }],
                    false,
                    { sourceServerId: homeA.id, sourceAccountId: 'account-a' },
                );
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'machine',
                title: 'Renamed Mac',
            });

            await act(async () => {
                const liveM1 = storage.getState().machines['m1']!;
                storage.getState().applyMachines(
                    [{
                        ...liveM1,
                        seq: (liveM1.seq ?? 1) + 10,
                        availability: { kind: 'locked', reason: 'decryption_failed' },
                    }],
                    false,
                    { sourceServerId: homeA.id, sourceAccountId: 'account-a' },
                );
            });
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'machine',
                title: 'm1',
            });

            await act(async () => {
                const liveM1 = storage.getState().machines['m1']!;
                storage.getState().applyMachines(
                    [{
                        ...liveM1,
                        seq: (liveM1.seq ?? 1) + 10,
                        availability: undefined,
                        metadata: {
                            ...liveM1.metadata!,
                            displayName: 'Unlocked Mac',
                        },
                    }],
                    false,
                    { sourceServerId: homeA.id, sourceAccountId: 'account-a' },
                );
            });
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'machine',
                title: 'Unlocked Mac',
            });

            // 3. Scope switch control -> route switch (/machine/m1 -> /machine/m2) and Home/Account switch (Home A -> Home B).
            routeState.pathname = '/machine/m2';
            routeState.params = { id: 'm2' };
            await act(async () => {
                setRoute({ pathname: '/machine/m2', params: { id: 'm2' } });
            });
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'machine',
                title: 'Build Box',
            });

            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const liveM2 = storage.getState().machines['m2']!;
                    storage.getState().applyMachines(
                        [{
                            ...liveM2,
                            seq: (liveM2.seq ?? 1) + 1,
                            activeAt: 40_000 + step * 1000,
                            updatedAt: 40_000 + step * 1000,
                            daemonStateVersion: (liveM2.daemonStateVersion ?? 1) + 1,
                        }],
                        false,
                        { sourceServerId: homeA.id, sourceAccountId: 'account-a' },
                    );
                });
            }
            expect(commits).toBe(0);

            await act(async () => {
                await setActiveServerId(homeB.id, { scope: 'device' });
                storage.setState({ profileScope: { serverId: homeB.id, accountId: 'account-b' } });
                storage.getState().applyMachines(
                    [m2HomeB],
                    true,
                    { sourceServerId: homeB.id, sourceAccountId: 'account-b' },
                );
                storage.getState().markMachineListSettled(homeB.id);
            });
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'machine',
                title: 'Home B Build Box',
            });

            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const liveM2B = storage.getState().machines['m2']!;
                    storage.getState().applyMachines(
                        [{
                            ...liveM2B,
                            seq: (liveM2B.seq ?? 1) + 1,
                            activeAt: 60_000 + step * 1000,
                            updatedAt: 60_000 + step * 1000,
                            daemonStateVersion: (liveM2B.daemonStateVersion ?? 1) + 1,
                        }],
                        false,
                        { sourceServerId: homeB.id, sourceAccountId: 'account-b' },
                    );
                });
            }
            expect(commits).toBe(0);

            // 4. Recovery control -> removing machine withdraws machine area; re-seeding restores updated title and stays quiet on heartbeats.
            await act(async () => {
                storage.getState().applyMachines(
                    [],
                    true,
                    { sourceServerId: homeB.id, sourceAccountId: 'account-b' },
                );
                storage.getState().markMachineListSettled(homeB.id);
            });
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'app',
                screen: 'machine/:id',
            });
            expect(capturedReader!.readCurrentUiContext()?.navigation).not.toHaveProperty('title');

            await act(async () => {
                storage.getState().applyMachines(
                    [{
                        ...m2HomeB,
                        seq: 90,
                        activeAt: 90_000,
                        updatedAt: 90_000,
                        daemonStateVersion: 90,
                        metadata: {
                            ...m2HomeB.metadata!,
                            displayName: 'Recovered Build Box',
                        },
                    }],
                    true,
                    { sourceServerId: homeB.id, sourceAccountId: 'account-b' },
                );
                storage.getState().markMachineListSettled(homeB.id);
            });
            expect(capturedReader!.readCurrentUiContext()?.navigation).toMatchObject({
                area: 'machine',
                title: 'Recovered Build Box',
            });

            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const recoveredM2 = storage.getState().machines['m2']!;
                    storage.getState().applyMachines(
                        [{
                            ...recoveredM2,
                            seq: (recoveredM2.seq ?? 1) + 1,
                            activeAt: 100_000 + step * 1000,
                            updatedAt: 100_000 + step * 1000,
                            daemonStateVersion: (recoveredM2.daemonStateVersion ?? 1) + 1,
                        }],
                        false,
                        { sourceServerId: homeB.id, sourceAccountId: 'account-b' },
                    );
                });
            }
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
