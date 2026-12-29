import * as React from 'react';
import { Platform, View } from 'react-native';
import { DEFAULT_HOME_ATMOSPHERE } from '@happier-dev/protocol/account/settings/accountSettings';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { BOT_FACE_PREVIEW_TILE_MIN_WIDTH_PX } from '@/components/settings/appearance/BotFaceStylePreview';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsParse } from '@/sync/domains/settings/settings';
import { localSettingsParse } from '@/sync/domains/settings/localSettings';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { renderSessionSettingsEntryView as renderBaseSettingsView, resetSessionSettingsEntryState } from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const shared = vi.hoisted(() => ({
    settingsState: {
        themePreference: 'adaptive',
        themeProfiles: { activeProfileIds: { light: null, dark: null }, profiles: [] },
        uiFontScale: 1,
        uiContentWidthMode: 'compact',
        uiItemDensity: 'comfortable',
        uiMultiPanePanelsEnabled: true,
        detailsPaneTabsBehavior: 'preview',
        settingsNavSidebarEnabled: true,
        avatarStyle: 'gradient',
        showFlavorIcons: true,
        preferredLanguage: null,
    } as Record<string, unknown>,
    setAdaptiveThemes: vi.fn(),
    setTheme: vi.fn(),
    setRootViewBackgroundColor: vi.fn(),
    setStatusBarStyle: vi.fn(),
    startViewTransition: vi.fn((update: () => void) => {
        update();
        return { ready: Promise.resolve() };
    }),
    documentElementAnimate: vi.fn(),
}));

const initialStorage = storage.getState();

async function renderSettingsView(element: React.ReactElement, options?: Parameters<typeof renderBaseSettingsView>[1]) {
    storage.setState({ settings: settingsParse(shared.settingsState), localSettings: localSettingsParse(shared.settingsState) });
    return renderBaseSettingsView(element, options);
}

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
await vi.hoisted(async () => {
    const { installSessionSettingsEntryModuleMocks } = await import('./sessionSettingsEntryTestHelpers');
    installSessionSettingsEntryModuleMocks({
        reactNative: async () => {
            const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
            const viewport = { width: 1200, height: 900, scale: 1, fontScale: 1 };
            return createReactNativeWebMock({
                Appearance: { getColorScheme: () => 'light' },
                Dimensions: { get: () => viewport },
            });
        },
        unistyles: async () => {
            const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
            return createUnistylesMock({
                theme: {
                    colors: {
                        accent: { blue: '#00f', orange: '#f90', indigo: '#6366f1' },
                        status: { connecting: '#09f' },
                    },
                },
                runtime: {
                    setAdaptiveThemes: shared.setAdaptiveThemes,
                    setTheme: shared.setTheme,
                    setRootViewBackgroundColor: shared.setRootViewBackgroundColor,
                },
            });
        },
        textModule: async () => {
            const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
            return {
                ...createTextModuleMock(),
                getLanguageNativeName: () => 'English',
                SUPPORTED_LANGUAGES: { en: true },
            };
        },
    });

});

// Keep real shell tail and docked panel nodes in the test renderer's tree.
vi.mock('@/utils/web/reactDomCjs', async () =>
    (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }));
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: shared.setStatusBarStyle }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn() }));

// Load the real screen once, after the shared boundary factories have their configuration. Its
// module graph belongs to test setup; the tests' deadlines measure rendering and interaction.
await initializeAuthRouteRuntimeForTests();
const { default: AppearanceSettingsScreen } = await import('@/app/(app)/settings/appearance');
const { Item } = await import('@/components/ui/lists/Item');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

// Load route graphs during collection; interaction deadlines measure the mounted contract.
await import('@/app/(app)/settings/appearance');
await import('@/app/(app)/settings/appearance/motion');

afterEach(() => {
    standardCleanup();
    storage.setState(initialStorage, true);
    resetSessionSettingsEntryState();
    shared.settingsState.themePreference = 'adaptive';
    shared.settingsState.themeProfiles = { activeProfileIds: { light: null, dark: null }, profiles: [] };
    shared.settingsState.uiContentWidthMode = 'compact';
    shared.settingsState.uiItemDensity = 'comfortable';
    shared.setAdaptiveThemes.mockClear();
    shared.setTheme.mockClear();
    shared.setRootViewBackgroundColor.mockClear();
    shared.setStatusBarStyle.mockClear();
    shared.startViewTransition.mockImplementation((update: () => void) => {
        update();
        return { ready: Promise.resolve() };
    });
    shared.documentElementAnimate.mockClear();
});

describe('Appearance settings item density', () => {
    it('offers docked right-panel placement only where the host applies it', async () => {
        const { AppShellMaterialFrame } = await import('@/components/navigation/shell/AppShellMaterialFrame');
        const { PaneColumnsHost } = await import('@/components/appShell/panes/PaneColumnsHost');
        const { LookPanel } = await import('@/components/atmosphere/look/LookPanel');
        const { WorkspaceRouteBody } = await import('@/app/(app)/settings/appearance');
        const previousOS = Platform.OS;
        const previousIsPad = Object.getOwnPropertyDescriptor(Platform, 'isPad');
        const frame = <AppShellMaterialFrame showChrome dragEnabled={false} leftOffsetPx={0} sidebarWidth={0}
            rightPanelPlacement="shadow" titleStrip={null} rail={null} column={null} peek={null}>
            <PaneColumnsHost rightOpen arrangement="session" rightPane={<View testID="placement-test-right" />}
                main={<><WorkspaceRouteBody /><LookPanel editor={{ value: DEFAULT_HOME_ATMOSPHERE, update: () => {} }} /></>} />
        </AppShellMaterialFrame>;
        async function renderOn(OS: 'ios' | 'web') {
            Object.assign(Platform, { OS });
            Object.defineProperty(Platform, 'isPad', { configurable: true, value: OS === 'ios' });
            const screen = await renderSettingsView(frame);
            try {
                const has = (testID: string) => screen.tree.findAll(node => node.props.testID === testID).length > 0;
                expect(has('multi-pane-right-docked')).toBe(true);
                return { appearance: has('settings-appearance-rightPanelPlacement:shadow'),
                    look: has('look-right-panel-placement'), shadow: has('multi-pane-right-joined-shade') };
            } finally { await screen.unmount(); }
        }
        try {
            expect(await renderOn('ios')).toEqual({ appearance: false, look: false, shadow: false });
            expect(await renderOn('web')).toEqual({ appearance: true, look: true, shadow: true });
        } finally {
            Object.assign(Platform, { OS: previousOS });
            if (previousIsPad) Object.defineProperty(Platform, 'isPad', previousIsPad);
            else Reflect.deleteProperty(Platform, 'isPad');
        }
    });

    it('shows every item density as a visible choice and updates the local setting', async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default));

        const itemDensityChoice = screen.findByProps({ testIDPrefix: 'settings-appearance-itemDensity' });
        expect(itemDensityChoice.props.value).toBe('comfortable');
        expect(itemDensityChoice.props.options.map((option: any) => option.id)).toEqual(['comfortable', 'cozy', 'compact']);

        await act(async () => {
            itemDensityChoice.props.onChange('cozy');
        });

        await vi.waitFor(() => expect(storage.getState().localSettings.uiItemDensity).toBe('cozy'));
    });

    it('shows every loading indicator preview and stores the selected style on this device', async () => {
        const mod = await import('@/app/(app)/settings/appearance/motion');
        const screen = await renderSettingsView(React.createElement(mod.default));
        const row = screen.findRowByTitle('settingsAppearance.loadingIndicatorStyle');
        expect(row).not.toBeNull();
        // The real row exposes its mounted tile control as its accessory.
        const picker = row!.props.rightElement;
        expect(picker.props.value).toBe('wave');
        expect(picker.props.options.map((option: { id: string }) => option.id)).toEqual([
            'wave', 'handwritten', 'buildAndRelease', 'relay', 'twinStems', 'slowBreath',
            'starfield', 'sweep', 'radar', 'ripple', 'aurora',
            'hWave', 'hHandwritten', 'hBuildAndRelease', 'hRelay', 'hTwinStems', 'hSlowBreath',
            'hStarfield', 'hSweep', 'hRadar', 'hRipple', 'hAurora', 'classicRing',
        ]);
        expect(picker.props.options.find((option: { id: string }) => option.id === 'radar')?.preview.props.styleId).toBe('radar');
        await act(async () => { picker.props.onChange('notAStyle'); });
        expect(storage.getState().localSettings.loadingIndicatorStyle).toBe('wave');
        await act(async () => { picker.props.onChange('hWave'); });
        await vi.waitFor(() => expect(storage.getState().localSettings.loadingIndicatorStyle).toBe('hWave'));
        delete shared.settingsState.loadingIndicatorStyle;
    });

    it('chooses the loading indicator speed and pause beside the style and stores them on this device', async () => {
        const mod = await import('@/app/(app)/settings/appearance/motion');
        const screen = await renderSettingsView(React.createElement(mod.default));

        const speed = screen.findByProps({ testIDPrefix: 'settings-appearance-loadingIndicatorSpeed' });
        const pause = screen.findByProps({ testIDPrefix: 'settings-appearance-loadingIndicatorPause' });
        expect(speed.props.value).toBe('normal');
        expect(speed.props.options.map((option: { id: string }) => option.id)).toEqual(['slow', 'normal', 'fast']);
        expect(pause.props.value).toBe('short');
        expect(pause.props.options.map((option: { id: string }) => option.id)).toEqual(['none', 'short', 'long']);
        expect(speed.props.disabled).toBeFalsy();
        expect(pause.props.disabled).toBeFalsy();

        await act(async () => { speed.props.onChange('fast'); });
        await act(async () => { pause.props.onChange('long'); });
        await vi.waitFor(() => {
            expect(storage.getState().localSettings.loadingIndicatorSpeed).toBe('fast');
            expect(storage.getState().localSettings.loadingIndicatorPause).toBe('long');
        });
        delete shared.settingsState.loadingIndicatorSpeed;
        delete shared.settingsState.loadingIndicatorPause;
    });

    it.each([
        ['radar', { speed: false, pause: true }],
        ['hRadar', { speed: false, pause: true }],
        ['classicRing', { speed: true, pause: true }],
    ] as const)('says when the %s style ignores a timing choice instead of offering it', async (styleId, disabled) => {
        shared.settingsState.loadingIndicatorStyle = styleId;
        try {
            const mod = await import('@/app/(app)/settings/appearance/motion');
            const screen = await renderSettingsView(React.createElement(mod.default));

            const speed = screen.findByProps({ testIDPrefix: 'settings-appearance-loadingIndicatorSpeed' });
            const pause = screen.findByProps({ testIDPrefix: 'settings-appearance-loadingIndicatorPause' });
            expect(Boolean(speed.props.disabled)).toBe(disabled.speed);
            expect(Boolean(pause.props.disabled)).toBe(disabled.pause);
            // One reason per state: the ring's note sits on Speed and covers Pause too.
            const reasons = [speed.props.subtitle, pause.props.subtitle];
            expect(reasons).toEqual(styleId === 'classicRing'
                ? ['settingsAppearance.loadingIndicatorSpeedUnavailable', 'settingsAppearance.loadingIndicatorPauseDescription']
                : ['settingsAppearance.loadingIndicatorSpeedDescription', 'settingsAppearance.loadingIndicatorPauseUnavailable']);
        } finally {
            delete shared.settingsState.loadingIndicatorStyle;
        }
    });

    it('keeps the loading indicator previews out of the accessibility tree, since the option title already names the style', async () => {
        const { LoadingIndicatorStylePreview } = await import('@/components/settings/appearance/LoadingIndicatorStylePreview');
        const screen = await renderSettingsView(React.createElement(LoadingIndicatorStylePreview, { styleId: 'radar' }));

        const root = screen.findAllByType('View' as any)[0];
        expect(root?.props).toEqual(expect.objectContaining({
            'aria-hidden': true,
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants',
        }));
    });

    it('shows every content width as a visible choice and updates the local setting', async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default));

        const contentWidthChoice = screen.findByProps({ testIDPrefix: 'settings-appearance-contentWidth' });
        expect(contentWidthChoice.props.value).toBe('compact');
        expect(contentWidthChoice.props.options.map((option: any) => option.id)).toEqual(['compact', 'medium', 'full']);

        await act(async () => {
            contentWidthChoice.props.onChange('full');
        });

        await vi.waitFor(() => expect(storage.getState().localSettings.uiContentWidthMode).toBe('full'));
    });

    it('offers the section style as two tiles, flat until chosen otherwise, and stores the pressed one on this device', async () => {
        const screen = await renderSettingsView(React.createElement(AppearanceSettingsScreen));
        expect(storage.getState().localSettings.uiPageSectionSurface).toBe('flat');

        await screen.pressByTestIdAsync('settings-appearance-pageSectionSurface:sheet');
        await vi.waitFor(() => expect(storage.getState().localSettings.uiPageSectionSurface).toBe('sheet'));

        await screen.pressByTestIdAsync('settings-appearance-pageSectionSurface:flat');
        await vi.waitFor(() => expect(storage.getState().localSettings.uiPageSectionSurface).toBe('flat'));
    });

    it('lets each Bot face tile keep the width of its three faces on a phone, dropping a column rather than cutting the side faces', async () => {
        const screen = await renderSettingsView(React.createElement(AppearanceSettingsScreen));
        const tile = () => screen.tree.findAll((node: any) => node.props?.testID === 'settings-appearance-botFaceStyle:dither'
            && typeof node.props?.style === 'function')[0]!;
        let grid: any = tile().parent;
        while (grid && !grid.props?.onLayout) grid = grid.parent;
        // A phone's section column: five tiles at an equal share would each be about 55 px, narrower than the faces.
        await act(async () => { grid.props.onLayout({ nativeEvent: { layout: { width: 318, height: 120, x: 0, y: 0 } } }); });
        const resolved = tile().props.style({ pressed: false });
        const width = Object.assign({}, ...(Array.isArray(resolved) ? resolved.flat(Infinity).filter(Boolean) : [resolved])).width;
        expect(width === '100%' || width >= BOT_FACE_PREVIEW_TILE_MIN_WIDTH_PX).toBe(true);
    });

    it('renders the settings navigation sidebar toggle and updates the local setting', async () => {
        const screen = await renderSettingsView(React.createElement(AppearanceSettingsScreen));

        const row = screen.findRow('settings-appearance-settings-nav-sidebar-enabled') as any;
        expect(row).toBeTruthy();
        expect(row.props?.rightElement).toBeTruthy();
        expect(row.props.rightElement.props?.value).toBe(true);

        await act(async () => {
            row.props.rightElement.props.onValueChange(false);
        });

        await vi.waitFor(() => expect(storage.getState().localSettings.settingsNavSidebarEnabled).toBe(false));
    });

    it('does not surface the mobile workspace experience setting from appearance settings', async () => {
        const screen = await renderSettingsView(React.createElement(AppearanceSettingsScreen));

        const dropdowns = screen.findAllByType(DropdownMenu);
        const workspaceModeDropdown = dropdowns.find((node: any) => node.props?.itemTrigger?.title === 'settingsAppearance.mobileWorkspaceExperience');
        expect(workspaceModeDropdown).toBeUndefined();
    });

    it('keeps session list organisation on the Sessions page, not Appearance', async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default));

        const titles = screen.findAllByType(Item).map((node) => node.props.title);
        expect(titles).not.toContain('settingsFeatures.hideInactiveSessions');
        expect(titles).not.toContain('settingsFeatures.sessionListActiveGrouping');
        expect(titles).not.toContain('settingsFeatures.sessionListInactiveGrouping');
    });
});
