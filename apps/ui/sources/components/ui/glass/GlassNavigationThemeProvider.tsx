import * as React from 'react';
import { DarkTheme, DefaultTheme, ThemeProvider, useTheme, type Theme } from 'expo-router/build/react-navigation/native/index';
import { useUnistyles } from 'react-native-unistyles';

import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';

import { useGlassRuntimeEnvironment } from './glassRuntimeEnvironment';
import { glassNavigationBackgroundColor } from './glassSurfacePaint';

export type GlassNavigationTheme = Omit<Theme, 'colors'> & Readonly<{
    colors: { [Color in keyof Theme['colors']]: string };
}>;

/** Read the root theme without losing its producer's string-color contract. */
export function useGlassNavigationTheme(): GlassNavigationTheme {
    // Both app-root branches publish the producer below; the SDK context widens its colors to ColorValue.
    return useTheme() as GlassNavigationTheme;
}

/**
 * The navigation stack background clears only while the atmosphere paints behind the active route.
 * This leaf owns that one runtime-environment subscription, so atmosphere and transparency changes
 * reach only navigation theme readers instead of re-rendering the app tree passed as children.
 */
export function GlassNavigationThemeProvider(props: Readonly<{ children: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const environment = useGlassRuntimeEnvironment();
    const background = glassNavigationBackgroundColor(theme.colors.background.canvas, environment, resolveDesktopWindowContext().role === 'presenter');
    const navigationTheme = React.useMemo<GlassNavigationTheme>(() => {
        const base = theme.dark ? DarkTheme : DefaultTheme;
        // SDK58's bundled light/dark palettes contain string colors; our only override is a string background.
        return { ...base, colors: { ...base.colors, background } } as GlassNavigationTheme;
    }, [background, theme.dark]);
    return <ThemeProvider value={navigationTheme}>{props.children}</ThemeProvider>;
}
