import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import { getPersistenceStorage, loadLocalSettings } from '@/sync/domains/state/persistence';
import { storage } from '@/sync/domains/state/storageStore';
import { readThemeProfileAppearance } from '@/sync/store/settingsWriters';
import { installSessionSettingsEntryModuleMocks, resetSessionSettingsEntryState, sessionSettingsEntryState } from './sessionSettingsEntryTestHelpers';

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

const shared = vi.hoisted(() => ({
    setAdaptiveThemes: vi.fn(),
    setTheme: vi.fn(),
    setRootViewBackgroundColor: vi.fn(),
    setStatusBarStyle: vi.fn(),
    setSystemBackgroundColorAsync: vi.fn(),
    startViewTransition: vi.fn(),
    documentElementAnimate: vi.fn(),
}));

installSessionSettingsEntryModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Appearance: { getColorScheme: () => 'light' },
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
    storageModule: importOriginal => importOriginal(),
    useDeviceType: 'desktop',
});

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }));
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: shared.setStatusBarStyle }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: shared.setSystemBackgroundColorAsync }));
vi.mock('@/theme', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/theme')>();
    return {
        ...actual,
        darkTheme: {
            ...actual.darkTheme,
            colors: {
                ...actual.darkTheme.colors,
                groupped: { background: '#000' },
            },
        },
        lightTheme: {
            ...actual.lightTheme,
            colors: {
                ...actual.lightTheme.colors,
                groupped: { background: '#fff' },
            },
        },
    };
});

const initialStorageState = storage.getState();

beforeEach(async () => {
    await storage.getState().applyLocalSettings({ themePreference: 'light' });
    shared.startViewTransition.mockImplementation((update: () => void | Promise<void>) => {
        const committed = Promise.resolve(update());
        return { ready: committed, updateCallbackDone: committed };
    });
});

afterEach(() => {
    standardCleanup();
    resetSessionSettingsEntryState();
    Reflect.deleteProperty(globalThis, 'document');
    getPersistenceStorage().clearAll();
    storage.setState(initialStorageState, true);
    shared.setAdaptiveThemes.mockClear();
    shared.setTheme.mockClear();
    shared.setRootViewBackgroundColor.mockClear();
    shared.setStatusBarStyle.mockClear();
    shared.setSystemBackgroundColorAsync.mockClear();
    shared.startViewTransition.mockReset();
    shared.documentElementAnimate.mockClear();
});

describe('Appearance settings theme preference', () => {
    const findDropdownByTriggerTestId = (
        screen: Awaited<ReturnType<typeof renderSettingsView>>,
        testID: string,
    ) => screen.findAllByType('DropdownMenu' as any)
        .find((node: any) => node.props?.itemTrigger?.itemProps?.testID === testID);

    it('renders one current-theme dropdown outside adaptive mode', async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        const currentThemeDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-selector-trigger');
        const lightDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-light-selector-trigger');
        const darkDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-dark-selector-trigger');

        expect(currentThemeDropdown).toBeTruthy();
        expect(lightDropdown).toBeUndefined();
        expect(darkDropdown).toBeUndefined();
        expect(currentThemeDropdown?.props.selectedId).toBe('light');
        expect(currentThemeDropdown?.props.items.map((item: any) => item.id)).toEqual([
            'adaptive',
            'light',
            'dark',
            ...BUILT_IN_THEME_PROFILES.map((definition) => definition.profile.id),
        ]);
    });

    it('shows light and dark slot dropdowns only when adaptive mode is selected', async () => {
        await storage.getState().applyLocalSettings({ themePreference: 'adaptive' });

        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        const currentThemeDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-selector-trigger');
        const lightDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-light-selector-trigger');
        const darkDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-dark-selector-trigger');

        expect(currentThemeDropdown).toBeTruthy();
        expect(lightDropdown).toBeTruthy();
        expect(darkDropdown).toBeTruthy();
        expect(currentThemeDropdown?.props.selectedId).toBe('adaptive');
        expect(lightDropdown?.props.selectedId).toBe('light');
        expect(darkDropdown?.props.selectedId).toBe('dark');
        expect(currentThemeDropdown?.props.items.map((item: any) => item.id)).toEqual([
            'adaptive',
            'light',
            'dark',
            ...BUILT_IN_THEME_PROFILES.map((definition) => definition.profile.id),
        ]);
        expect(lightDropdown?.props.items.map((item: any) => item.id)).toEqual([
            'light',
            ...BUILT_IN_THEME_PROFILES
                .filter((definition) => definition.preferredMode === 'light')
                .map((definition) => definition.profile.id),
        ]);
        expect(darkDropdown?.props.items.map((item: any) => item.id)).toEqual([
            'dark',
            ...BUILT_IN_THEME_PROFILES
                .filter((definition) => definition.preferredMode === 'dark')
                .map((definition) => definition.profile.id),
        ]);
    });

    it('applies status bar style immediately when selecting dark mode', async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        const themeDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-selector-trigger');

        await act(async () => {
            themeDropdown!.props.onSelect('dark');
        });

        expect(loadLocalSettings().themePreference).toBe('dark');
        expect(shared.setTheme).toHaveBeenCalledWith('dark');
        expect(shared.setStatusBarStyle).toHaveBeenCalledWith('light', true);
    });

    it('wraps web theme changes in a view transition', async () => {
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: {
                documentElement: {
                    animate: shared.documentElementAnimate,
                },
                startViewTransition: shared.startViewTransition,
            } as unknown as Document,
        });

        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        const themeDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-selector-trigger');

        await act(async () => {
            themeDropdown!.props.onSelect('dark');
        });

        expect(shared.startViewTransition).toHaveBeenCalledOnce();
        expect(shared.documentElementAnimate).toHaveBeenCalledWith(
            { clipPath: ['inset(0 0 100% 0)', 'inset(0)'] },
            expect.objectContaining({ pseudoElement: '::view-transition-new(root)' }),
        );
    });

    it('selects a curated dark theme from the current-theme dropdown for always-dark mode', async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        const themeDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-selector-trigger');

        await act(async () => {
            themeDropdown!.props.onSelect('premiumDark');
        });

        const themeProfiles = readThemeProfileAppearance().themeProfileView.state;
        expect(loadLocalSettings().themePreference).toBe('dark');
        expect(themeProfiles.activeProfileIds).toEqual({ light: null, dark: 'premiumDark' });
        expect(themeProfiles.profiles).toEqual([]);
        expect(shared.setTheme).toHaveBeenCalledWith('dark');
    });

    it('assigns a curated dark theme from the adaptive dark slot without changing appearance mode', async () => {
        await storage.getState().applyLocalSettings({ themePreference: 'adaptive' });

        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        const themeDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-dark-selector-trigger');

        await act(async () => {
            themeDropdown!.props.onSelect('nightDark');
        });

        const themeProfiles = readThemeProfileAppearance().themeProfileView.state;
        expect(loadLocalSettings().themePreference).toBe('adaptive');
        expect(themeProfiles.activeProfileIds).toEqual({ light: null, dark: 'nightDark' });
        expect(themeProfiles.profiles).toEqual([]);
        expect(shared.setAdaptiveThemes).toHaveBeenCalledWith(true);
    });

    it('animates same-mode built-in theme switches from the dark slot dropdown', async () => {
        await storage.getState().applyLocalSettings({ themePreference: 'dark', themeProfileSelection: { light: null, dark: 'premiumDark' } });
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: {
                documentElement: {
                    animate: shared.documentElementAnimate,
                },
                startViewTransition: shared.startViewTransition,
            } as unknown as Document,
        });

        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        const themeDropdown = findDropdownByTriggerTestId(screen, 'settings-theme-selector-trigger');

        await act(async () => {
            themeDropdown!.props.onSelect('nightDark');
        });

        expect(shared.startViewTransition).toHaveBeenCalledOnce();
        expect(shared.documentElementAnimate).toHaveBeenCalled();
        expect(readThemeProfileAppearance().themeProfileView.state.activeProfileIds).toEqual({
            light: null,
            dark: 'nightDark',
        });
    });

    it('opens theme profile management from the theme group', async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        const screen = await renderSettingsView(React.createElement(mod.default), {
            flushOptions: { cycles: 0 },
        });

        await act(async () => {
            screen.pressByTestId('settings-appearance-themeProfiles');
        });

        expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/settings/appearance/themes');
    });
});
