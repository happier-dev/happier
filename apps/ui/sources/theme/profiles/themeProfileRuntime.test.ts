import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { registerNativeThemePreferenceTransitionController } from '@/components/settings/appearance/themePreferenceTransition';

const platformRuntime = vi.hoisted(() => ({
    themes: null as Record<'light' | 'dark', Theme> | null,
    updateTheme: vi.fn((mode: 'light' | 'dark', updater: (theme: Theme) => Theme) => {
        if (platformRuntime.themes) platformRuntime.themes[mode] = updater(platformRuntime.themes[mode]);
    }),
    setStatusBarStyle: vi.fn(),
    setTheme: vi.fn(),
    setRootViewBackgroundColor: vi.fn(),
}));
const nativeAppearance = vi.hoisted(() => {
    type Scheme = 'light' | 'dark';
    const listeners = new Set<(event: { colorScheme: Scheme }) => void>();
    let system: Scheme = 'light';
    let reported: Scheme = 'light';
    let override: Scheme | null = null;
    let pending: Scheme | null | undefined;
    const effective = () => override ?? system;
    const publish = (previous: Scheme) => {
        const colorScheme = effective();
        if (previous === colorScheme) return;
        reported = colorScheme;
        for (const listener of listeners) listener({ colorScheme });
    };
    const setColorScheme = vi.fn((scheme: Scheme | 'auto' | 'unspecified') => {
        pending = scheme === 'auto' || scheme === 'unspecified' ? null : scheme;
        reported = pending ?? effective();
    });
    return {
        api: {
            getColorScheme: () => reported,
            setColorScheme,
            addChangeListener: (listener: (event: { colorScheme: Scheme }) => void) => {
                listeners.add(listener);
                return { remove: () => listeners.delete(listener) };
            },
        },
        effective,
        flush: () => {
            if (pending === undefined) return;
            const previous = effective();
            override = pending;
            pending = undefined;
            publish(previous);
        },
        setSystem: (scheme: Scheme) => {
            const previous = effective();
            system = scheme;
            publish(previous);
        },
        reset: () => {
            reported = system = 'light';
            override = null;
            pending = undefined;
            setColorScheme.mockClear();
        },
    };
});
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios ?? values.default },
        Appearance: nativeAppearance.api,
    }));
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: platformRuntime.setStatusBarStyle }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn(async () => {}) }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({ runtime: {
        getTheme: (mode: 'light' | 'dark') => platformRuntime.themes?.[mode],
        updateTheme: platformRuntime.updateTheme,
        setTheme: platformRuntime.setTheme,
        setRootViewBackgroundColor: platformRuntime.setRootViewBackgroundColor,
    } });
});

import { darkTheme, lightTheme, type Theme } from '@/theme';
import {
    applyThemeRuntimeSelection,
    initializeThemeRuntimeAppearance,
    readSystemTheme,
    subscribeSystemTheme,
    transitionThemeRuntimeSelection,
    resolveEffectiveThemeRuntimeBackground,
    resolveThemeRuntimeStartupThemes,
    resolveThemeRuntimeThemes,
} from './themeProfileRuntime';
import { getBuiltInThemeProfileDefinition } from './builtInThemeProfiles';
import type { ThemeProfilesLocalStateV1 } from './themeProfileTypes';
import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import type { ThemeTryOnSnapshot } from './themeTryOn';

const profileState: ThemeProfilesLocalStateV1 = {
    activeProfileIds: { light: 'ocean', dark: 'ocean' },
    profiles: [{
        schemaVersion: 1,
        id: 'ocean',
        name: 'Ocean',
        createdAt: '2026-05-11T00:00:00.000Z',
        updatedAt: '2026-05-11T00:00:00.000Z',
        base: { light: 'light', dark: 'dark' },
        overrides: {
            light: { 'background.canvas': '#fafafa' },
            dark: { 'background.canvas': '#0a0a0a' },
        },
    }],
};

const pairedProfileState = {
    activeProfileIds: {
        light: 'paper',
        dark: 'noir',
    },
    profiles: [
        {
            schemaVersion: 1,
            id: 'paper',
            name: 'Paper',
            createdAt: '2026-05-11T00:00:00.000Z',
            updatedAt: '2026-05-11T00:00:00.000Z',
            base: { light: 'light', dark: 'dark' },
            overrides: {
                light: { 'background.canvas': '#f8f6ef' },
                dark: { 'background.canvas': '#101010' },
            },
        },
        {
            schemaVersion: 1,
            id: 'noir',
            name: 'Noir',
            createdAt: '2026-05-11T00:00:00.000Z',
            updatedAt: '2026-05-11T00:00:00.000Z',
            base: { light: 'light', dark: 'dark' },
            overrides: {
                light: { 'background.canvas': '#eeeeee' },
                dark: { 'background.canvas': '#08090a' },
            },
        },
    ],
} as unknown as ThemeProfilesLocalStateV1;

describe('theme profile runtime', () => {
    it.each(['ios', 'android'])('applies the saved native appearance during %s startup', (platform) => {
        nativeAppearance.reset();
        const input = { platform, themePreference: 'dark', themeProfiles: pairedProfileState } as const;
        onTestFinished(() => {
            applyThemeRuntimeSelection({ ...input, themePreference: 'adaptive' });
            nativeAppearance.reset();
        });
        const { themes } = resolveThemeRuntimeStartupThemes(input);
        initializeThemeRuntimeAppearance(input, themes);
        nativeAppearance.flush();
        expect(nativeAppearance.effective()).toBe('dark');
    });

    it.each(['ios', 'android'])('keeps native appearance and system appearance distinct on %s', async (platform) => {
        nativeAppearance.reset();
        onTestFinished(nativeAppearance.reset);
        const input = { platform, themePreference: 'adaptive', themeProfiles: pairedProfileState, style: null } as const;
        const systemChanged = vi.fn();
        onTestFinished(subscribeSystemTheme(systemChanged));
        const { themes } = resolveThemeRuntimeStartupThemes(input);
        initializeThemeRuntimeAppearance(input, themes);
        expect(nativeAppearance.api.setColorScheme).not.toHaveBeenCalled();
        nativeAppearance.setSystem('dark');
        expect(platformRuntime.setTheme).toHaveBeenLastCalledWith('dark');
        nativeAppearance.setSystem('light');
        expect(platformRuntime.setTheme).toHaveBeenLastCalledWith('light');
        expect(systemChanged).toHaveBeenCalledTimes(2);

        const fixed = { ...input, themePreference: 'dark' } as const;
        await transitionThemeRuntimeSelection(fixed, true);
        nativeAppearance.flush();
        expect.soft(nativeAppearance.effective(), 'fixed appearance').toBe('dark');
        expect.soft(readSystemTheme(), 'system scheme after forcing dark').toBe('light');

        nativeAppearance.api.setColorScheme.mockClear();
        await transitionThemeRuntimeSelection(fixed, true);
        nativeAppearance.setSystem('dark');
        expect.soft(readSystemTheme(), 'last system scheme while fixed').toBe('light');
        expect.soft(systemChanged, 'native override is not a system change').toHaveBeenCalledTimes(2);
        expect.soft(platformRuntime.setTheme).toHaveBeenLastCalledWith('dark');
        expect.soft(nativeAppearance.api.setColorScheme, 'reapplied fixed scheme and native echoes').not.toHaveBeenCalled();
        nativeAppearance.setSystem('light');

        await transitionThemeRuntimeSelection(input, true);
        nativeAppearance.flush();
        expect.soft(nativeAppearance.api.setColorScheme.mock.calls).toEqual([['auto']]);
        expect.soft(nativeAppearance.effective()).toBe('light');
        expect.soft(platformRuntime.setTheme).toHaveBeenLastCalledWith('light');

        const preview: ThemeTryOnSnapshot = { mode: 'dark', document: null, selection: null,
            origin: { kind: 'editor' }, previewRef: 'base' };
        await transitionThemeRuntimeSelection({ ...input, preview }, true);
        nativeAppearance.flush();
        expect.soft(nativeAppearance.effective(), 'try-on appearance').toBe('dark');
        await transitionThemeRuntimeSelection(input, true);
        nativeAppearance.flush();
        expect.soft(nativeAppearance.effective(), 'appearance after leaving try-on').toBe('light');
    });

    it.each(['ios', 'android'])('releases to the current system scheme without an event on %s', async (platform) => {
        nativeAppearance.reset();
        const input = { platform, themePreference: 'adaptive', themeProfiles: pairedProfileState, style: null } as const;
        const systemChanged = vi.fn();
        onTestFinished(subscribeSystemTheme(systemChanged));
        applyThemeRuntimeSelection({ ...input, themePreference: 'dark' });
        nativeAppearance.flush();
        nativeAppearance.setSystem('dark');

        expect.soft(readSystemTheme(), 'system value retained while fixed').toBe('light');
        await transitionThemeRuntimeSelection(input, true);
        expect.soft(platformRuntime.setTheme).toHaveBeenLastCalledWith('dark');
        nativeAppearance.flush();
        expect.soft(readSystemTheme()).toBe('dark');
        expect.soft(systemChanged).not.toHaveBeenCalled();

        await transitionThemeRuntimeSelection(input, true);
        expect.soft(nativeAppearance.api.setColorScheme.mock.calls).toEqual([['dark'], ['auto']]);
    });

    it.each(['ios', 'android'])('reconciles a stale release read via one native event on %s', async (platform) => {
        nativeAppearance.reset();
        const input = { platform, themePreference: 'adaptive', themeProfiles: pairedProfileState, style: null } as const;
        const systemChanged = vi.fn(() => readSystemTheme());
        onTestFinished(subscribeSystemTheme(systemChanged));
        applyThemeRuntimeSelection(input);
        await transitionThemeRuntimeSelection({ ...input, themePreference: 'dark' }, true);
        nativeAppearance.flush();
        nativeAppearance.setSystem('dark');
        nativeAppearance.setSystem('light');

        await transitionThemeRuntimeSelection(input, true);
        expect.soft(readSystemTheme(), 'immediate release read').toBe('dark');
        expect.soft(platformRuntime.setTheme).toHaveBeenLastCalledWith('dark');
        nativeAppearance.flush();

        expect.soft(systemChanged.mock.results.map(result => result.value)).toEqual(['light']);
        expect.soft(platformRuntime.setTheme).toHaveBeenLastCalledWith('light');
        expect.soft(nativeAppearance.api.setColorScheme.mock.calls).toEqual([['dark'], ['auto']]);
    });

    it('applies the personal CSS after the selected theme and preserves the theme when disabled', async () => {
        await (await import('../css/cssTreeBoundary')).acquireThemeCssParser();
        const themeProfiles = { ...profileState, profiles: profileState.profiles.map(profile => ({
            ...profile, css: '[data-surface=composer] { padding: 3px; opacity: .8 !important; }',
        })) };
        const input = {
            themePreference: 'light', themeProfiles, platform: 'ios', systemTheme: 'light', style: null,
            customCss: { enabled: true, css: '[data-surface=composer] { padding: 7px; opacity: .4; }' },
        } as const;
        const applied = applyThemeRuntimeSelection(input);
        expect(applied.light.surfaces?.composer?.root?.base).toMatchObject({ paddingTop: 7, opacity: .8 });
        const disabled = applyThemeRuntimeSelection({ ...input, customCss: { ...input.customCss, enabled: false } });
        expect(disabled.light.surfaces?.composer?.root?.base).toMatchObject({ paddingTop: 3, opacity: .8 });
    });
    it('applies every settled draft once without a reveal, retaining discrete restore motion', async () => {
        platformRuntime.themes = { light: lightTheme, dark: darkTheme };
        const input = { themePreference: 'light' as const, themeProfiles: profileState, style: null, systemTheme: 'light' as const };
        applyThemeRuntimeSelection(input);
        const reveal = vi.fn((mutation: () => void) => mutation());
        onTestFinished(registerNativeThemePreferenceTransitionController({ run: reveal }));
        platformRuntime.updateTheme.mockClear();
        for (let index = 0; index < 3; index++) {
            const parsed = parseThemeProfileDocument({ ...profileState.profiles[0], overrides: {
                light: { 'background.canvas': `#12345${index}` }, dark: {},
            } });
            if (!parsed.ok) throw new Error('Invalid draft fixture');
            await transitionThemeRuntimeSelection({ ...input, preview: { document: parsed.document, mode: 'light',
                origin: { kind: 'editor' }, transition: 'none', previewRef: `draft-${index}` } }, false);
        }
        expect(platformRuntime.themes.light.colors.background.canvas).toBe('#123452');
        expect(platformRuntime.updateTheme).toHaveBeenCalledTimes(3);
        expect(reveal).not.toHaveBeenCalled();
        await transitionThemeRuntimeSelection(input, false);
        expect(reveal).toHaveBeenCalledTimes(1);
        expect(platformRuntime.updateTheme).toHaveBeenCalledTimes(4);
    });
    it.each([false, true])('keeps dark base text on system-dark startup with light-only selection %s', (selectLight) => {
        const themes = resolveThemeRuntimeStartupThemes({
            themePreference: 'adaptive', systemTheme: 'dark', platform: 'web',
            themeProfiles: {
                profiles: profileState.profiles,
                activeProfileIds: { light: selectLight ? 'ocean' : null, dark: null },
            },
        });
        expect(themes.themes.dark.colors.text.primary).toBe('#ECECEC');
        expect(themes.backgroundColor).toBe(darkTheme.colors.background.canvas);
    });
    it('renders one retained preview mode and restores the latest saved selection when it clears', () => {
        platformRuntime.setStatusBarStyle.mockClear();
        const parsed = parseThemeProfileDocument({ ...profileState.profiles[0],
            overrides: { light: { 'background.canvas': '#abc123' }, dark: { 'background.canvas': '#123abc' } },
            style: { radius: 'round' } });
        if (!parsed.ok) throw new Error('Invalid preview fixture');
        const preview: ThemeTryOnSnapshot = { document: parsed.document, mode: 'light', origin: { kind: 'editor' }, previewRef: 'preview' };
        const registered: Record<'light' | 'dark', Theme> = { light: lightTheme, dark: darkTheme };
        const updateTheme = vi.fn((mode: 'light' | 'dark', updater: (theme: Theme) => Theme) => { registered[mode] = updater(registered[mode]); });
        const input = {
            themePreference: 'dark' as const, themeProfiles: profileState, platform: 'ios', systemTheme: 'dark' as const,
            unistylesRuntime: { getTheme: (mode: 'light' | 'dark') => registered[mode], updateTheme,
                setAdaptiveThemes: vi.fn(), setTheme: vi.fn(), setRootViewBackgroundColor: vi.fn() },
            setSystemBackgroundColor: vi.fn(), recordBreadcrumb: vi.fn(), style: null,
        };
        const tried = applyThemeRuntimeSelection({ ...input, preview });
        expect(tried.light.colors.background.canvas).toBe('#abc123');
        expect(tried.dark.colors.background.canvas).toBe('#0a0a0a');
        expect(tried.light.borderRadius.xl).toBeGreaterThan(lightTheme.borderRadius.xl);
        expect(input.unistylesRuntime.setTheme).toHaveBeenLastCalledWith('light');
        expect(platformRuntime.setStatusBarStyle).toHaveBeenLastCalledWith('dark', true);
        expect(updateTheme).toHaveBeenCalledTimes(1);
        updateTheme.mockClear();
        applyThemeRuntimeSelection({ ...input, preview });
        expect(updateTheme).not.toHaveBeenCalled();
        const base: ThemeTryOnSnapshot = { document: null, selection: null, mode: 'light', origin: { kind: 'editor' }, previewRef: 'base' };
        expect(applyThemeRuntimeSelection({ ...input, preview: base }).light).toBe(lightTheme);
        const latest = { ...profileState, profiles: [{ ...profileState.profiles[0], overrides: {
            light: {}, dark: { 'background.canvas': '#334455' },
        } }] };
        const restored = applyThemeRuntimeSelection({ ...input, themeProfiles: latest, preview: null });
        expect(restored.dark.colors.background.canvas).toBe('#334455');
        expect(input.unistylesRuntime.setTheme).toHaveBeenLastCalledWith('dark');
        expect(platformRuntime.setStatusBarStyle).toHaveBeenLastCalledWith('light', true);
    });
    it('falls back to canonical base themes when startup effective theme resolution fails', () => {
        const result = resolveThemeRuntimeStartupThemes({
            themeProfiles: profileState,
            themePreference: 'light',
            systemTheme: 'light',
            resolveThemes: () => {
                throw new Error('resolver failed');
            },
        });

        expect(result.themes.light).toBe(lightTheme);
        expect(result.themes.dark).toBe(darkTheme);
        expect(result.backgroundColor).toBe(lightTheme.colors.background.canvas);
    });

    it('falls back to canonical base themes when startup background resolution fails', () => {
        const brokenTheme = {
            ...lightTheme,
            colors: {
                ...lightTheme.colors,
                background: undefined,
            },
        } as unknown as Theme;

        const result = resolveThemeRuntimeStartupThemes({
            themeProfiles: profileState,
            themePreference: 'light',
            systemTheme: 'light',
            resolveThemes: () => ({
                light: brokenTheme,
                dark: darkTheme,
            }),
        });

        expect(result.themes.light).toBe(lightTheme);
        expect(result.themes.dark).toBe(darkTheme);
        expect(result.backgroundColor).toBe(lightTheme.colors.background.canvas);
    });

    it('resolves startup themes from the active custom profile before runtime configuration', () => {
        const themes = resolveThemeRuntimeThemes(profileState);

        expect(themes.light.colors.background.canvas).toBe('#fafafa');
        expect(themes.dark.colors.background.canvas).toBe('#0a0a0a');
    });

    it('resolves light and dark runtime themes from independent active profile selections', () => {
        const themes = resolveThemeRuntimeThemes(pairedProfileState);

        expect(themes.light.colors.background.canvas).toBe('#f8f6ef');
        expect(themes.dark.colors.background.canvas).toBe('#08090a');
    });

    it('resolves startup themes from an active built-in preset without requiring a stored profile', () => {
        const themes = resolveThemeRuntimeThemes({
            activeProfileIds: { light: null, dark: 'premiumDark' },
            profiles: [],
        });
        const premiumDark = getBuiltInThemeProfileDefinition('premiumDark')?.profile;

        expect(themes.dark.colors.background.canvas).toBe(premiumDark?.overrides.dark['background.canvas']);
        expect(themes.light.colors.background.canvas).toBe(lightTheme.colors.background.canvas);
    });

    it('falls back to canonical base themes when the active profile id is missing', () => {
        const themes = resolveThemeRuntimeThemes({
            ...profileState,
            activeProfileIds: { light: 'missing', dark: 'missing' },
        });

        expect(themes.light).toBe(lightTheme);
        expect(themes.dark).toBe(darkTheme);
    });

    it('uses adaptive system mode to choose the effective root background', () => {
        const themes = resolveThemeRuntimeThemes(profileState);

        expect(resolveEffectiveThemeRuntimeBackground({
            themes,
            themePreference: 'adaptive',
            systemTheme: 'dark',
        })).toBe('#0a0a0a');
    });

    it('updates both registered Unistyles themes on web when applying a profile', () => {
        const updateTheme = vi.fn();
        const setAdaptiveThemes = vi.fn();
        const setTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'dark',
            themeProfiles: profileState,
            systemTheme: 'light',
            platform: 'web',
            unistylesRuntime: {
                getTheme: (name) => name === 'light' ? lightTheme : darkTheme,
                updateTheme,
                setAdaptiveThemes,
                setTheme,
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        expect(updateTheme).toHaveBeenCalledWith('light', expect.any(Function));
        expect(updateTheme).toHaveBeenCalledWith('dark', expect.any(Function));
        expect(setAdaptiveThemes).toHaveBeenCalledWith(false);
        expect(setTheme).toHaveBeenCalledWith('dark');
        expect(setRootViewBackgroundColor).not.toHaveBeenCalled();
    });

    it('updates only the visual Unistyles theme on native when applying a profile', () => {
        const updateTheme = vi.fn();
        const setAdaptiveThemes = vi.fn();
        const setTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();
        const recordBreadcrumb = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'dark',
            themeProfiles: profileState,
            systemTheme: 'light',
            platform: 'ios',
            unistylesRuntime: {
                getTheme: (name) => name === 'light' ? lightTheme : darkTheme,
                updateTheme,
                setAdaptiveThemes,
                setTheme,
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
            recordBreadcrumb,
        });

        expect(updateTheme).toHaveBeenCalledTimes(1);
        expect(updateTheme).toHaveBeenCalledWith('dark', expect.any(Function));
        expect(setAdaptiveThemes).toHaveBeenCalledWith(false);
        expect(setTheme).toHaveBeenCalledWith('dark');
        expect(setRootViewBackgroundColor).toHaveBeenCalledWith('#0a0a0a');
        expect(recordBreadcrumb).toHaveBeenCalledWith(expect.objectContaining({
            phase: 'update-visual-theme',
            visualTheme: 'dark',
            platform: 'ios',
        }));
    });

    it('updates only the visual native theme in adaptive mode; the OS observer applies the next mode', () => {
        const updateTheme = vi.fn();
        const setAdaptiveThemes = vi.fn();
        const setTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'adaptive',
            themeProfiles: pairedProfileState,
            systemTheme: 'light',
            platform: 'ios',
            unistylesRuntime: {
                getTheme: (name) => name === 'light' ? lightTheme : darkTheme,
                updateTheme,
                setAdaptiveThemes,
                setTheme,
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        expect(updateTheme).toHaveBeenCalledWith('light', expect.any(Function));
        expect(updateTheme).toHaveBeenCalledTimes(1);
        expect(setAdaptiveThemes).toHaveBeenCalledWith(false);
        expect(setTheme).toHaveBeenCalledWith('light');
        expect(setRootViewBackgroundColor).toHaveBeenCalledWith('#f8f6ef');
    });

    it('falls back to canonical base themes when profile resolution fails during application', () => {
        const updateTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'light',
            themeProfiles: profileState,
            systemTheme: 'light',
            resolveThemes: () => {
                throw new Error('resolver failed');
            },
            unistylesRuntime: {
                getTheme: (name) => name === 'light' ? darkTheme : lightTheme,
                updateTheme,
                setAdaptiveThemes: vi.fn(),
                setTheme: vi.fn(),
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        const firstLightUpdater = updateTheme.mock.calls.find(([themeName]) => themeName === 'light')?.[1];

        expect(typeof firstLightUpdater).toBe('function');
        expect(firstLightUpdater?.(profileState)).toBe(lightTheme);
        expect(setRootViewBackgroundColor).toHaveBeenCalledWith(lightTheme.colors.background.canvas);
    });

    it('reapplies canonical base themes when runtime theme application fails after custom themes resolve', () => {
        const registeredThemes: Record<'light' | 'dark', Theme> = { light: lightTheme, dark: darkTheme };
        const updateTheme = vi.fn((name: 'light' | 'dark', updater: (theme: Theme) => Theme) => {
            registeredThemes[name] = updater(registeredThemes[name]);
        });
        const setRootViewBackgroundColor = vi.fn();
        const setAdaptiveThemes = vi.fn(() => {
            throw new Error('runtime failed');
        });

        const result = applyThemeRuntimeSelection({
            themePreference: 'dark',
            themeProfiles: profileState,
            systemTheme: 'dark',
            unistylesRuntime: {
                getTheme: (name) => registeredThemes[name],
                updateTheme,
                setAdaptiveThemes,
                setTheme: vi.fn(),
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        expect(result.light).toBe(lightTheme);
        expect(result.dark).toBe(darkTheme);
        expect(updateTheme).toHaveBeenCalledWith('dark', expect.any(Function));
        expect(updateTheme).toHaveBeenCalledTimes(2);
        const finalDarkUpdater = updateTheme.mock.calls.filter(([themeName]) => themeName === 'dark').at(-1)?.[1];
        expect(finalDarkUpdater?.(registeredThemes.dark)).toBe(darkTheme);
    });


});
