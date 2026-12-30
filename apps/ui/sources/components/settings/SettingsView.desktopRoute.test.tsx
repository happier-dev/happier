import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { installSettingsViewCommonModuleMocks } from './settingsViewTestHelpers';

const tauriDesktopState = vi.hoisted(() => ({ value: true }));
const routerPushSpy = vi.fn();

installSettingsViewCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
    storage: 'real',
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: {
                push: routerPushSpy,
                replace: vi.fn(),
                back: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
    },
});

// Install the boundary options before AuthContext's grown import graph reaches them.
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => tauriDesktopState.value,
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

vi.mock('@/hooks/server/useAutomationsSupport', () => ({
    useAutomationsSupport: () => ({ discoverable: false, blockedBy: null }),
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        refreshMachinesThrottled: vi.fn(async () => {}),
        presentPaywall: vi.fn(async () => ({ success: true })),
        refreshProfile: vi.fn(async () => {}),
    },
}));

vi.mock('@/track', () => ({
    tracking: null,
    trackWhatsNewClicked: vi.fn(),
}));

vi.mock('@/hooks/ui/useMultiClick', () => ({
    useMultiClick: (cb: () => void) => cb,
}));

vi.mock('@/hooks/ui/useHappyAction', () => ({
    useHappyAction: (fn: any) => [false, fn],
}));

vi.mock('@/utils/system/requestReview', () => ({
    canRequestReview: vi.fn(async () => false),
    requestReview: vi.fn(async () => {}),
}));

vi.mock('@/hooks/session/useConnectTerminal', () => ({
    useConnectTerminal: () => ({ connectTerminal: vi.fn(), connectWithUrl: vi.fn(), isLoading: false }),
}));

vi.mock('expo-image', () => ({
    Image: 'Image',
}));

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return { ...createReactNavigationNativeMock(), useFocusEffect: () => {} };
});

vi.mock('expo-constants', () => ({
    default: { expoConfig: { version: '0.0.0-test' } },
}));








vi.mock('@/components/sessions/new/components/MachineCliGlyphs', () => ({
    MachineCliGlyphs: (props: Record<string, unknown>) => React.createElement('MachineCliGlyphs', props),
}));


vi.mock('@/utils/system/bugReportActionTrail', () => ({
    recordBugReportUserAction: vi.fn(),
}));


// Load the real owner after boundaries during collection, outside behavior deadlines.
await import('./SettingsView');

const { storage } = await import('@/sync/domains/state/storageStore');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
beforeEach(() => {
    storage.setState({ settings: { ...settingsDefaults },
        profile: { ...profileDefaults, id: 'prof_1' }, machines: {},
        machineListByServerId: {}, machineListStatusByServerId: {} });
});

describe('SettingsView desktop route', () => {
    beforeEach(() => {
        tauriDesktopState.value = true;
        routerPushSpy.mockReset();
    });

    it.each([
        ['rail', false],
        ['sidebarTop', true],
        ['sidebarBottom', true],
    ] as const)('shows the Settings list on /settings with the Settings sidebar disabled in %s', async (navigationPresentation, columnVisible) => {
        const { WorkspaceRouteBody } = await import('@/app/(app)/settings');
        const { SettingsShell } = await import('./shell/SettingsShell');
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const { localSettings } = storage.getState();
        storage.getState().applyLocalSettings({
            navigationPresentation,
            settingsNavSidebarEnabled: false,
        }, { source: 'ui' });
        try {
            const screen = await renderSettingsView(
                <InjectedAuthProvider credentials={null}>
                    <AppShellColumnContext.Provider value={{ present: true, columnVisible }}>
                        <SettingsShell><WorkspaceRouteBody /></SettingsShell>
                    </AppShellColumnContext.Provider>
                </InjectedAuthProvider>,
            );
            await vi.waitFor(() => expect(screen.findRow('settings-desktop-entry')).toBeTruthy());
        } finally {
            await act(async () => {
                storage.getState().applyLocalSettings({
                    navigationPresentation: localSettings.navigationPresentation,
                    settingsNavSidebarEnabled: localSettings.settingsNavSidebarEnabled,
                }, { source: 'ui' });
            });
        }
    });

    it('renders the desktop settings entry and routes to the desktop settings page', async () => {
        const { SettingsView } = await import('./SettingsView');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const screen = await renderSettingsView(<InjectedAuthProvider credentials={null}><SettingsView /></InjectedAuthProvider>);

        // The System group renders in a deferred overview stage (`SettingsBelowFoldSections`).
        await vi.waitFor(() => expect(screen.findRowByTitle('settingsDesktop.title')).toBeTruthy());
        expect(screen.findRow('settings-desktop-entry')).toBeTruthy();

        screen.pressRow('settings-desktop-entry');
        // Web defers catalog navigation past the press (deferOnWeb).
        await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith('/settings/desktop'));
    });
});
