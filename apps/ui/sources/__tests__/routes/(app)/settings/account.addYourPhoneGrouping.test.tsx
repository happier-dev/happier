import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The Account page is one virtualized page list (Devices can hold hundreds of sign-ins). This renderer has no
// viewport to window against, so the list renders every row, header and footer (as voice-history's route test does).
vi.mock('@/components/ui/lists/virtualized', async (importOriginal) => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  return { ...await importOriginal<Record<string, unknown>>(),
    VirtualizedList: createCapturingLegendListMock({ renderItems: true }).module.LegendList };
});
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsParse } from '@/sync/domains/settings/settings';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import {
    installSessionSettingsEntryModuleMocks,
    resetSessionSettingsEntryState,
    sessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const initialStorage = storage.getState();

async function renderScreen(element: React.ReactElement) {
    storage.setState({ settings: settingsParse({}), profile: { ...profileDefaults, id: 'p' } });
    const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
    return renderScreen(element);
}

async function openAddDeviceMenu(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await screen.pressByTestIdAsync('settings-account-add-device');
    // Dropdown triggers wait one foreground frame for their anchor to settle.
    await vi.waitFor(() => expect(screen.findAllByTestId('settings-account-add-device')
        .some(node => node.props.expanded === true || node.props.accessibilityState?.expanded === true)).toBe(true));
}

let windowDimensions: { width: number; height: number } = { width: 1200, height: 800 };
// What the page asked the modal boundary to show.
const shownModals = vi.hoisted(() => [] as Array<{ props?: unknown }>);
let runningOnMac = false;

installSessionSettingsEntryModuleMocks({
    modalModule: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: { show: ((config: { props?: unknown }) => { shownModals.push(config); return 'modal-id'; }) as never },
        }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Pressable: 'Pressable',
            Dimensions: {
                get: () => ({ width: windowDimensions.width, height: windowDimensions.height, scale: 2, fontScale: 1 }),
            },
            useWindowDimensions: () => ({
                width: windowDimensions.width,
                height: windowDimensions.height,
                scale: 2,
                fontScale: 1,
            }),
        });
    },
});

// The React Native renderer has no viewport or positioned export portal. Menu
// choices, selection and the route stay real while the host renders inline.
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(async () => {}),
}));

vi.mock('expo-image', () => ({
    Image: 'Image',
}));

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({
        isAuthenticated: true,
        credentials: { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
        logout: vi.fn(),
    }),
}));

vi.mock('@/sync/sync', () => ({
    sync: { anonID: 'anon', serverID: 'server' },
}));

vi.mock('@/utils/platform/platform', () => ({
    isRunningOnMac: () => runningOnMac,
}));

vi.mock('@/sync/domains/profiles/profile', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/profiles/profile')>();
    return {
        ...actual,
    };
});

vi.mock('@/hooks/server/useFriendsEnabled', () => ({
    useFriendsEnabled: () => false,
}));

vi.mock('@/hooks/server/useFriendsIdentityReadiness', () => ({
    useFriendsIdentityReadiness: () => ({ isLoadingFeatures: false, gate: { gateVariant: 'disabled' } }),
}));

vi.mock('@/components/account/ProviderIdentityItems', () => ({
    ProviderIdentityItems: () => null,
}));

// Sibling sections that start Home/Account Service feature or history network
// work on mount are outside this route's access-row grouping contract; keep
// the rendered tree bounded to the rows under test.
vi.mock('@/components/settings/SettingsCatalogOverviewGroup', () => ({
    SettingsCatalogPageChildren: () => null,
}));

vi.mock('@/components/settings/account/AccountServiceSettingsSection', () => ({
    AccountServiceSettingsSection: () => null,
}));

vi.mock('@/components/settings/account/SettingsHistorySection', () => ({
    SettingsHistorySection: () => null,
}));

// Load the route once during collection, before individual render lifetimes begin.
const { default: AccountScreen } = await import('@/app/(app)/settings/account');

describe('Settings → Account (grouping)', () => {
    beforeEach(() => { installReactDomPortalBoundaryForTests(); });

    afterEach(() => {
        runningOnMac = false;
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        resetSessionSettingsEntryState();
        shownModals.length = 0;
        standardCleanup();
        storage.setState(initialStorage, true);
    });

    it('shows add-phone and link-new-device actions on desktop web when camera APIs are available', async () => {
        windowDimensions = { width: 1200, height: 800 };
        vi.stubGlobal('navigator', {
            maxTouchPoints: 0,
            userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
            mediaDevices: { getUserMedia: async () => ({}) },
        } as any);
        const screen = await renderScreen(<AccountScreen />);
        expect(screen.findAllHostsByTestId('settings-account-add-your-phone')).toHaveLength(0);
        await openAddDeviceMenu(screen);
        expect(screen.findByTestId('settings-account-add-your-phone')).toBeTruthy();
        expect(screen.findByTestId('settings-account-link-new-device')).toBeTruthy();
        expect(screen.findByTestId('settings-account-add-home')).toBeTruthy();

        await screen.pressByTestIdAsync('settings-account-add-your-phone');

        // The QR opens over the Account page.
        await vi.waitFor(() => expect(shownModals.map((config) => config.props)).toEqual([{ purpose: 'phone' }]));
        expect(sessionSettingsEntryState.routerPushSpy).not.toHaveBeenCalledWith('/settings/add-phone');

        await openAddDeviceMenu(screen);
        await screen.pressByTestIdAsync('settings-account-add-home');

        await vi.waitFor(() => expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/restore?entryIntent=add_home'));
    });

    it('hides "Add your phone" on phone-sized web but keeps "Add another Home" without a camera', async () => {
        windowDimensions = { width: 360, height: 800 };
        vi.stubGlobal('navigator', { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' } as any);

        const screen = await renderScreen(<AccountScreen />);
        await openAddDeviceMenu(screen);
        expect(screen.findByTestId('settings-account-add-your-phone')).toBeNull();
        expect(screen.findByTestId('settings-account-link-new-device')).toBeTruthy();
        expect(screen.findByTestId('settings-account-add-home')).toBeTruthy();
    });

    it('keeps "Link new device" reachable on a desktop browser without a camera, where the link can be pasted', async () => {
        windowDimensions = { width: 1200, height: 800 };
        vi.stubGlobal('navigator', { maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' } as any);

        const screen = await renderScreen(<AccountScreen />);
        await openAddDeviceMenu(screen);
        expect(screen.findByTestId('settings-account-add-your-phone')).toBeTruthy();
        expect(screen.findByTestId('settings-account-link-new-device')).toBeTruthy();
        expect(screen.findByTestId('settings-account-add-home')).toBeTruthy();

        await screen.pressByTestIdAsync('settings-account-link-new-device');
        await vi.waitFor(() => expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/scan/account'));

        await openAddDeviceMenu(screen);
        await screen.pressByTestIdAsync('settings-account-add-home');

        await vi.waitFor(() => expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/restore?entryIntent=add_home'));
    });

    it('keeps "Add another Home" reachable on macOS where the device scanner is never offered', async () => {
        runningOnMac = true;
        windowDimensions = { width: 1200, height: 800 };
        vi.stubGlobal('navigator', {
            maxTouchPoints: 0,
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
            mediaDevices: { getUserMedia: async () => ({}) },
        } as any);

        const screen = await renderScreen(<AccountScreen />);
        await openAddDeviceMenu(screen);
        expect(screen.findByTestId('settings-account-add-your-phone')).toBeTruthy();
        expect(screen.findByTestId('settings-account-link-new-device')).toBeTruthy();
        expect(screen.findByTestId('settings-account-add-home')).toBeTruthy();
    });

    it('leaves out "Add another Home" while the organization policy fixes the Home', async () => {
        windowDimensions = { width: 1200, height: 800 };
        vi.stubGlobal('navigator', { maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' } as any);
        // Native startup hands the policy to the renderer through the web runtime config.
        vi.stubGlobal('isTauri', true);
        if (typeof document === 'undefined') vi.stubGlobal('document', {});
        if (typeof window === 'undefined') vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        const runtime = window as unknown as { __HAPPIER_WEB_RUNTIME_CONFIG__?: unknown };
        runtime.__HAPPIER_WEB_RUNTIME_CONFIG__ = { organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Example Co',
            home: { url: 'https://home.example.test', locked: true } }) };
        try {
            const screen = await renderScreen(<AccountScreen />);
            await openAddDeviceMenu(screen);
            expect(screen.findByTestId('settings-account-add-your-phone')).toBeTruthy();
            expect(screen.findByTestId('settings-account-add-home')).toBeNull();
        } finally {
            delete runtime.__HAPPIER_WEB_RUNTIME_CONFIG__;
        }
    });

    it('shows "Add your phone" on desktop-sized web even when the viewport is narrow', async () => {
        windowDimensions = { width: 480, height: 700 };
        vi.stubGlobal('navigator', { maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' } as any);
        Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });

        const screen = await renderScreen(<AccountScreen />);
        await openAddDeviceMenu(screen);
        expect(screen.findByTestId('settings-account-add-your-phone')).toBeTruthy();
    });
});
