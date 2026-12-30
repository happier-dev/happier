import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup, pressTestInstanceAsync } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { useSettingsPreviewStore } from '@/sync/store/settingsPreview';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

import { installNavigationShellCommonModuleMocks } from '../navigationShellTestHelpers';

const routeParams = vi.hoisted(() => ({ setting: undefined as string | undefined }));
const pageColour = vi.hoisted(() => ({ translucent: false }));
const osLinking = vi.hoisted(() => ({ openSettings: vi.fn(async () => {}), sendIntent: vi.fn(async (_action: string) => {}) }));
const osFeedback = vi.hoisted(() => ({ alertAsync: vi.fn(async (_title: string, _message: string) => {}), desktop: false, hostKind: 'tauri' as 'tauri' | 'electron', platform: 'macos' as 'macos' | 'linux' }));

installDisconnectedServerSocketBoundary();
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// The real local-settings store: hiding the switch is a device-local preference the toggle must obey.
installNavigationShellCommonModuleMocks({
    storage: (importOriginal) => importOriginal(),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: { alertAsync: osFeedback.alertAsync } }).module;
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ params: () => routeParams }).module;
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        const opaque = await createUnistylesMock();
        const translucent = await createUnistylesMock({ theme: { colors: { surface: { base: 'rgba(255, 255, 255, 0.5)' } } } });
        return { ...opaque, useUnistyles: () => (pageColour.translucent ? translucent : opaque).useUnistyles() };
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Appearance: { getColorScheme: () => 'light' }, Linking: osLinking });
    },
});

// Only the OS host boundary is substituted; the desktop settings adapter remains real.
vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => osFeedback.desktop,
    desktopHostKind: () => osFeedback.desktop ? osFeedback.hostKind : null,
    desktopHostPlatform: () => osFeedback.platform,
    invokeDesktopHost: async () => false,
}));

// The real optional pane context and activity entry remain under their canonical owners.
vi.doUnmock('@/components/appShell/panes/AppPaneProvider');
// Native OS appearance paints are outside the renderer; keep the theme mutation real beneath them.
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: vi.fn() }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn(async () => {}) }));
// The popover's portal/measurement boundary renders the open menu inline; the menu itself is real.
vi.mock('@/components/ui/popover/Popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});

// Warm the real sync graph during collection; each fixture retains its own require bridge.
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');

let previousState: ReturnType<typeof storage.getState>;
let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
beforeEach(async () => {
    routeParams.setting = undefined;
    pageColour.translucent = false;
    osLinking.openSettings.mockClear();
    osLinking.sendIntent.mockClear();
    osFeedback.alertAsync.mockClear();
    osFeedback.desktop = false;
    osFeedback.hostKind = 'tauri';
    osFeedback.platform = 'macos';
    await loadSyncSingletonForTests();
    previousState = storage.getState();
    home = await serveActionHomes({
        homes: [{ key: 'appearance', serverUrl: 'https://appearance.test', accountId: 'appearance-account', currentAccount: true }],
        route: ({ path, method }) => path === '/v1/features' || path === '/v1/features/authenticated'
            ? Response.json(createRootLayoutFeaturesResponse())
            : createEmptyAccountBootstrapHttpResponse(path, { method }) ?? undefined,
    });
    await waitForHomeGovernance(() => {
        expect(storage.getState().settingsScope?.accountId).toBe('appearance-account');
        expect(storage.getState().settingsVersion).toBeTypeOf('number');
    });
});

afterEach(async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    // A chosen material shows at once and is held until its write is answered; it must not open the next case.
    await vi.waitFor(() => expect(Object.keys(useSettingsPreviewStore.getState().account)).toEqual([]), { timeout: 10_000 });
    standardCleanup();
    await home?.dispose();
    home = undefined;
    act(() => storage.setState(previousState, true));
});

/** The toggle's secondary invocations, as its press owner receives them. */
function toggleWith(screen: Awaited<ReturnType<typeof renderScreen>>, handler: 'onContextMenu' | 'onLongPress') {
    const node = screen.findAllByTestId('app-shell-theme-toggle').find((candidate) => typeof candidate.props[handler] === 'function');
    expect(node).toBeDefined();
    return node?.props[handler] as ((event?: unknown) => void) | undefined;
}

/** The toggle stands at the column's foot (`AppSidebarNavigation`); it is rendered alone, as the foot hosts it. */
async function renderStrip() {
    const { AppShellThemeToggle } = await import('./AppShellThemeToggle');
    return renderScreen(<AppShellThemeToggle buttonSize={32} glyphSize={16} placement="top" />);
}

describe('AppShellThemeToggle', () => {
    it('changes the sidebar from Appearance and follows the same device preference when reopened', async () => {
        const screen = await renderStrip();
        await screen.pressByTestIdAsync('app-shell-theme-toggle');
        await screen.pressByTestIdAsync('settings-appearance-navigationPresentation:sidebarBottom');
        await vi.waitFor(() => expect(storage.getState().localSettings.navigationPresentation).toBe('sidebarBottom'));
        await screen.pressByTestIdAsync('app-shell-theme-toggle');
        act(() => storage.getState().applyLocalSettings({ navigationPresentation: 'rail' }));
        await screen.pressByTestIdAsync('app-shell-theme-toggle');
        expect(screen.findAllByTestId('settings-appearance-navigationPresentation:rail').some(
            row => row.props.accessibilityState?.checked || row.props['aria-checked'],
        )).toBe(true);
        await screen.pressByTestIdAsync('settings-appearance-navigationPresentation:sidebarTop');
        await vi.waitFor(() => expect(storage.getState().localSettings.navigationPresentation).toBe('sidebarTop'));
    });

    it('offers one Appearance settings path and an honest browser state in the popover', async () => {
        const screen = await renderStrip();
        await screen.pressByTestIdAsync('app-shell-theme-toggle');
        expect(screen.findByTestId('appearance-material:custom')).toBeNull();
        expect(screen.findByTestId('appearance-customize-link')).toBeNull();
        expect(screen.findByTestId('appearance-more-settings')).not.toBeNull();
        expect(screen.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveBrowser' }).length).toBeGreaterThan(0);
        expect(screen.findByTestId('appearance-desktop-download')).not.toBeNull();
        await screen.pressByTestIdAsync('appearance-material:solid');
        await vi.waitFor(() => expect(screen.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveBrowserSolid' }).length).toBeGreaterThan(0));
        expect(screen.findByTestId('appearance-desktop-download')).not.toBeNull();
    });

    it('keeps the effective state visible for every preset and names native window unavailability', async () => {
        const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ desktopWindow: true }}><GlassAppearanceSection /></GlassRuntimeEnvironmentProvider>);
        expect(screen.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveUnavailable' }).length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('appearance-material:solid');
        await vi.waitFor(() => expect(screen.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveSolid' }).length).toBeGreaterThan(0));
        await screen.pressByTestIdAsync('appearance-material:everywhere');
        await vi.waitFor(() => expect(screen.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveUnavailable' }).length).toBeGreaterThan(0));
    });

    it.each([
        { desktopWindow: false, form: 'floating' },
        { desktopWindow: true, form: 'desktop' },
    ])('mounts one Planet surface per Glass preset in the $form form', async ({ desktopWindow }) => {
        const { GlassAppearanceControls, GlassPresetPreview } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { AtmospherePreview } = await import('@/components/atmosphere/look/AtmospherePreview');
        const { GlyphSurface } = await import('@/components/atmosphere/glyph/GlyphSurface');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        act(() => storage.setState(state => ({
            settings: { ...state.settings, homeAtmosphere: { ...state.settings.homeAtmosphere, source: 'planet' } },
        })));
        const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ desktopWindow }}>
            <GlassAppearanceControls presentation="tiles" />
        </GlassRuntimeEnvironmentProvider>);
        const tiles = screen.findAllByType(GlassPresetPreview);
        expect(tiles).toHaveLength(4);
        const previews = screen.findAllByType(AtmospherePreview);
        await act(async () => {
            for (const preview of previews) {
                const frame = preview.findAllByType('View').find(node => typeof node.props.onLayout === 'function');
                frame!.props.onLayout({ nativeEvent: { layout: { width: 120, height: 80 } } });
            }
        });
        expect(screen.findAllByType(GlyphSurface)).toHaveLength(4);
    });

    it.each([
        { page: 'opaque', desktopWindow: false, perTile: 1 },
        { page: 'opaque', desktopWindow: true, perTile: 1 },
        // A see-through page shows the backdrop behind itself and behind its floating bar.
        { page: 'translucent', desktopWindow: false, perTile: 2 },
        { page: 'translucent', desktopWindow: true, perTile: 1 },
    ])('draws no backdrop behind the one a Glass preset draws itself ($page page, desktop: $desktopWindow)', async ({ page, desktopWindow, perTile }) => {
        pageColour.translucent = page === 'translucent';
        const { GlassAppearanceControls, GlassPresetPreview } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { AtmospherePreview } = await import('@/components/atmosphere/look/AtmospherePreview');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ desktopWindow }}>
            <GlassAppearanceControls presentation="tiles" />
        </GlassRuntimeEnvironmentProvider>);
        const tiles = screen.findAllByType(GlassPresetPreview);
        expect(tiles).toHaveLength(4);
        expect(screen.findAllByType(AtmospherePreview)).toHaveLength(tiles.length * perTile);
    });

    it('describes a Custom browser material without claiming background blur when it is off', async () => {
        const { GlassEffectiveStateLine } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { glassPresetMaterials } = await import('@/components/ui/glass/glassMaterial');
        const screen = await renderScreen(<GlassEffectiveStateLine settings={{ glassSurfaceMaterials: {
            ...glassPresetMaterials('everywhere'), floating: { blur: 'off', opacity: 0.4 },
        } }} />);
        expect(screen.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveBrowserCustom' }).length).toBeGreaterThan(0);
        expect(screen.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveBrowser' })).toHaveLength(0);
    });

    it('distinguishes Android tint fallback from an opaque Custom floating coat', async () => {
        const { Platform } = await import('react-native');
        const previousOS = Platform.OS;
        Platform.OS = 'android';
        try {
            const { GlassEffectiveStateLine } = await import('@/components/settings/appearance/GlassAppearanceControls');
            const { glassPresetMaterials } = await import('@/components/ui/glass/glassMaterial');
            for (const opacity of [1, 0.4]) {
                const screen = await renderScreen(<GlassEffectiveStateLine settings={{ glassSurfaceMaterials: {
                    ...glassPresetMaterials('everywhere'), floating: { blur: 'off', opacity },
                } }} />);
                expect(screen.findAllByProps({ title: `settingsAppearance.glassControls.${opacity === 1 ? 'effectiveFloatingSolid' : 'effectiveTint'}` }).length).toBeGreaterThan(0);
                standardCleanup();
            }
            // A named preset asks for blur, which Android lacks: its floating controls are solid there.
            const named = await renderScreen(<GlassEffectiveStateLine settings={{ glassSurfaceMaterials: glassPresetMaterials('everywhere') }} />);
            expect(named.findAllByProps({ title: 'settingsAppearance.glassControls.effectiveFloatingSolid' }).length).toBeGreaterThan(0);
            standardCleanup();
        } finally {
            Platform.OS = previousOS;
        }
    });

    it.each(['tiles', 'compact', 'panel'] as const)('hides ineffective Android blur controls in the %s presentation while retaining tint choices', async (presentation) => {
        const { Platform } = await import('react-native');
        const previousOS = Platform.OS;
        Platform.OS = 'android';
        try {
            const { GlassAppearanceControls } = await import('@/components/settings/appearance/GlassAppearanceControls');
            const screen = await renderScreen(<GlassAppearanceControls presentation={presentation} />);
            expect(screen.findByTestId('appearance-material:everywhere')).not.toBeNull();
            expect(screen.findByTestId('appearance-tint-track')).not.toBeNull();
            expect(screen.findByTestId('appearance-blur:regular')).toBeNull();
        } finally {
            Platform.OS = previousOS;
        }
    });

    it.each(['ios', 'web'] as const)('retains effective %s blur controls alongside material and tint choices', async (platform) => {
        const { Platform } = await import('react-native');
        const previousOS = Platform.OS;
        Platform.OS = platform;
        try {
            const { GlassAppearanceControls } = await import('@/components/settings/appearance/GlassAppearanceControls');
            const screen = await renderScreen(<GlassAppearanceControls presentation="compact" />);
            expect(screen.findByTestId('appearance-material:everywhere')).not.toBeNull();
            expect(screen.findByTestId('appearance-tint-track')).not.toBeNull();
            expect(screen.findByTestId('appearance-blur:regular')).not.toBeNull();
        } finally {
            Platform.OS = previousOS;
        }
    });

    it('opens Appearance on an ordinary press and changes materials through the shared account owner', async () => {
        const screen = await renderStrip();
        await screen.pressByTestIdAsync('app-shell-theme-toggle');
        expect(screen.findByTestId('appearance-material:everywhere')).not.toBeNull();
        await screen.pressByTestIdAsync('appearance-material:solid');
        const { storage } = await import('@/sync/domains/state/storage');
        await vi.waitFor(() => expect(storage.getState().settings.glassBlurEnabled).toBe(false));
        await vi.waitFor(() => {
            const blur = screen.findByTestId('appearance-blur:regular');
            expect(blur?.props.accessibilityState?.disabled ?? blur?.props.disabled).toBe(true);
        });
        await screen.pressByTestIdAsync('appearance-material:everywhere');
        await vi.waitFor(() => expect(storage.getState().settings.glassSurfaceMaterials?.content.blur).not.toBe('off'));
        await screen.pressByTestIdAsync('appearance-material:clear');
        await vi.waitFor(() => expect(storage.getState().settings.glassSurfaceMaterials?.floating).toEqual({ blur: 'strong', opacity: 0.02 }));
        await vi.waitFor(() => expect(storage.getState().settings.glassBlurIntensity).toBe('strong'));
    });
    it.each(['light', 'dark', 'adaptive'] as const)('marks only the stored %s mode as selected', async (mode) => {
        const { storage } = await import('@/sync/domains/state/storage');
        act(() => storage.getState().applyLocalSettings({ themePreference: mode }));
        const screen = await renderStrip();
        await act(async () => { toggleWith(screen, 'onLongPress')?.(); });
        for (const id of ['light', 'dark', 'adaptive']) {
            const rows = screen.findAllByTestId(`app-shell-theme-menu:${id}`);
            expect(rows.some(row => row.props['aria-checked'] === (id === mode)
                || row.props.accessibilityState?.checked === (id === mode))).toBe(true);
        }
    });

    it('opens its menu on a long press and on a right click, and hides itself from the toolbar on request', async () => {
        const screen = await renderStrip();
        expect(screen.findByTestId('app-shell-theme-menu-hide')).toBeNull();

        await act(async () => { toggleWith(screen, 'onContextMenu')?.({ preventDefault: () => {} }); });
        expect(screen.findByTestId('app-shell-theme-menu-hide')).not.toBeNull();
        expect(screen.findByTestId('app-shell-theme-menu:adaptive')).not.toBeNull();
        await act(async () => { toggleWith(screen, 'onContextMenu')?.({ preventDefault: () => {} }); });

        await act(async () => { toggleWith(screen, 'onLongPress')?.(); });
        await screen.pressByTestIdAsync('app-shell-theme-menu-hide');
        const { storage } = await import('@/sync/domains/state/storage');
        expect(storage.getState().localSettings.titleStripThemeToggleVisible).toBe(false);
        expect(screen.findByTestId('app-shell-theme-toggle')).toBeNull();
    });

    it('stays out of the toolbar while the device preference hides it', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        act(() => { storage.getState().applyLocalSettings({ titleStripThemeToggleVisible: false }); });
        const screen = await renderStrip();
        expect(screen.findByTestId('app-shell-theme-toggle')).toBeNull();
    });

    it('edits Elements without leaving Auto and keeps non-card layer choices Custom', async () => {
        const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const screen = await renderScreen(<GlassAppearanceSection />);
        expect(screen.findByTestId('appearance-customize')).toBeNull();
        expect(screen.findByTestId('appearance-content:glass')).toBeNull();
        await screen.pressByTestIdAsync('appearance-card:solid');
        const { storage } = await import('@/sync/domains/state/storage');
        const { readGlassPreset, readGlassMaterials } = await import('@/components/ui/glass/glassMaterial');
        expect(readGlassPreset(storage.getState().settings)).toBe('auto');
        await vi.waitFor(() => expect(readGlassMaterials(storage.getState().settings).card).toEqual({ blur: 'off', opacity: 1 }));
        await screen.pressByTestIdAsync('appearance-card:glass');
        await vi.waitFor(() => expect(readGlassMaterials(storage.getState().settings).card.blur).not.toBe('off'));
        expect(readGlassPreset(storage.getState().settings)).toBe('auto');
        await screen.pressByTestIdAsync('appearance-sidebar:solid');
        await vi.waitFor(() => expect(readGlassPreset(storage.getState().settings)).toBe('custom'));
        await vi.waitFor(() => expect(readGlassMaterials(storage.getState().settings).sidebar).toEqual({ blur: 'off', opacity: 1 }));
    });

    it('disables web New Session backdrop strength while Menus and dialogs is Solid', async () => {
        const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { GlassMaterialSettingsProvider } = await import('@/components/ui/glass/useGlassMaterialSettings');
        const { glassPresetMaterials } = await import('@/components/ui/glass/glassMaterial');
        const auto = glassPresetMaterials('auto');
        const view = (floating: typeof auto.floating) => <GlassMaterialSettingsProvider value={{ glassSurfaceMaterials: { ...auto, floating } }}>
            <GlassAppearanceSection />
        </GlassMaterialSettingsProvider>;
        const screen = await renderScreen(view(auto.floating));
        const strength = () => screen.findByTestId('appearance-new-session-backdrop:rich')?.props.accessibilityState?.disabled;
        expect(strength()).toBe(false);

        await screen.update(view(glassPresetMaterials('solid').floating));
        expect.soft(strength()).toBe(true);
        await screen.update(view(auto.floating));
        expect(strength()).toBe(false);
    });

    it('reports a deliberately solid desktop shell as configured and reports missing backing again on Auto', async () => {
        const { GlassEffectiveStateLine } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const { glassPresetMaterials } = await import('@/components/ui/glass/glassMaterial');
        const auto = glassPresetMaterials('auto');
        const solidShell = { ...glassPresetMaterials('solid'), floating: auto.floating };
        const view = (glassSurfaceMaterials: typeof auto) => <GlassRuntimeEnvironmentProvider value={{ desktopWindow: true, nativeWindowMaterialLive: false }}>
            <GlassEffectiveStateLine settings={{ glassSurfaceMaterials }} />
        </GlassRuntimeEnvironmentProvider>;
        const screen = await renderScreen(view(solidShell));
        const shows = (state: string) => screen.findAllByProps({ title: `settingsAppearance.glassControls.${state}` }).length > 0;
        expect.soft(shows('effectiveCustom')).toBe(true);
        expect.soft(shows('effectiveUnavailable')).toBe(false);

        await screen.update(view(auto));
        expect(shows('effectiveUnavailable')).toBe(true);
    });

    it('sets Tint as a whole number from the slider (default 12 + one step) and keeps it disabled for Solid', async () => {
        const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { storage } = await import('@/sync/domains/state/storage');
        const screen = await renderScreen(<GlassAppearanceSection />);
        const slider = screen.findByTestId('appearance-tint');
        await act(async () => { slider?.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }); });
        await vi.waitFor(() => expect(storage.getState().settings.glassTintIntensity).toBe(13));
        await screen.pressByTestIdAsync('appearance-material:solid');
        await vi.waitFor(() => expect(storage.getState().settings.glassBlurEnabled).toBe(false));
        await act(async () => { screen.findByTestId('appearance-tint')?.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }); });
        expect(storage.getState().settings.glassTintIntensity).toBe(13);
    });

    it('shows the Window layer only in a desktop app', async () => {
        const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ desktopWindow: true }}><GlassAppearanceSection /></GlassRuntimeEnvironmentProvider>);
        expect(screen.findByTestId('appearance-content:glass')).not.toBeNull();
        expect(screen.findByTestId('appearance-chrome:glass')).not.toBeNull();
        expect(screen.findByTestId('appearance-floating:glass')).not.toBeNull();
    });

    it('reveals a requested layer directly from settings search', async () => {
        routeParams.setting = 'appearance.glassElements';
        const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const screen = await renderScreen(<GlassAppearanceSection />);
        expect(screen.findByTestId('appearance-card:glass')).not.toBeNull();
    });

    it('opens Android accessibility settings from the Reduce Transparency notice, not app settings', async () => {
        const { Platform } = await import('react-native');
        const previousOS = Platform.OS;
        Platform.OS = 'android';
        try {
            const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
            const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
            const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ reduceTransparency: true }}>
                <GlassAppearanceSection />
            </GlassRuntimeEnvironmentProvider>);
            const notice = screen.findAllByProps({ title: 'settingsAppearance.glassControls.reduceTransparency' }).find(node => typeof node.props.onPress === 'function');
            await pressTestInstanceAsync(notice, 'Reduce Transparency notice');
            expect(osLinking.sendIntent).toHaveBeenCalledWith('android.settings.ACCESSIBILITY_SETTINGS');
            expect(osLinking.openSettings).not.toHaveBeenCalled();
            expect(osFeedback.alertAsync).not.toHaveBeenCalled();
        } finally {
            Platform.OS = previousOS;
        }
    });

    it('gives the manual iOS accessibility path without offering app settings as that control', async () => {
        const { Platform } = await import('react-native');
        const previousOS = Platform.OS;
        Platform.OS = 'ios';
        try {
            const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
            const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
            const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ reduceTransparency: true }}><GlassAppearanceSection /></GlassRuntimeEnvironmentProvider>);
            const notices = screen.findAllByProps({ title: 'settingsAppearance.glassControls.reduceTransparency' });
            expect(notices.length).toBeGreaterThan(0);
            expect(notices.every(node => node.props.onPress === undefined)).toBe(true);
            expect(notices[0]?.props.subtitle).toBe('settingsAppearance.glassControls.iosReduceTransparencyPath');
            expect(osLinking.openSettings).not.toHaveBeenCalled();
        } finally { Platform.OS = previousOS; }
    });

    it('shows an error when Android cannot open accessibility settings', async () => {
        const { Platform } = await import('react-native');
        const previousOS = Platform.OS;
        Platform.OS = 'android';
        osLinking.sendIntent.mockRejectedValueOnce(new Error('No matching activity'));
        try {
            const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
            const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
            const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ reduceTransparency: true }}>
                <GlassAppearanceSection />
            </GlassRuntimeEnvironmentProvider>);
            const notice = screen.findAllByProps({ title: 'settingsAppearance.glassControls.reduceTransparency' }).find(node => typeof node.props.onPress === 'function');
            await pressTestInstanceAsync(notice, 'Reduce Transparency notice');
            expect(osFeedback.alertAsync).toHaveBeenCalledWith('common.error', 'settingsAppearance.glassControls.osSettingsUnavailable');
            expect(osLinking.openSettings).not.toHaveBeenCalled();
        } finally {
            Platform.OS = previousOS;
        }
    });

    it.each([
        { hostKind: 'tauri', platform: 'macos', path: '/desktop/app-window' },
        { hostKind: 'tauri', platform: 'macos', path: '/desktop/capture' },
        { hostKind: 'tauri', platform: 'linux', path: '/' },
        { hostKind: 'electron', platform: 'macos', path: '/' },
    ] as const)('omits the OS settings shortcut on $hostKind $platform $path', async ({ hostKind, platform, path }) => {
        osFeedback.desktop = true;
        osFeedback.hostKind = hostKind;
        osFeedback.platform = platform;
        vi.stubGlobal('window', { location: new URL(path, 'https://app.example') });
        try {
            const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
            const { GlassEffectiveStateLine } = await import('@/components/settings/appearance/GlassAppearanceControls');
            const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ reduceTransparency: true, desktopWindow: true }}>
                <GlassEffectiveStateLine settings={{}} />
            </GlassRuntimeEnvironmentProvider>);
            const notices = screen.findAllByProps({ title: 'settingsAppearance.glassControls.reduceTransparency' });
            expect(notices.length).toBeGreaterThan(0);
            expect(notices.some(node => typeof node.props.onPress === 'function')).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('shows unavailable when the primary desktop settings bridge cannot open the OS pane', async () => {
        osFeedback.desktop = true;
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const { GlassAppearanceSection } = await import('@/components/settings/appearance/GlassAppearanceControls');
        const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ reduceTransparency: true, desktopWindow: true }}>
            <GlassAppearanceSection />
        </GlassRuntimeEnvironmentProvider>);
        const notice = screen.findAllByProps({ title: 'settingsAppearance.glassControls.reduceTransparency' }).find(node => typeof node.props.onPress === 'function');
        await pressTestInstanceAsync(notice, 'Reduce Transparency notice');
        expect(osFeedback.alertAsync).toHaveBeenCalledWith('common.error', 'settingsAppearance.glassControls.osSettingsUnavailable');
    });
});
