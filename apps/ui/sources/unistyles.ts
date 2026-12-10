import * as SystemUI from 'expo-system-ui';
import { StyleSheet, UnistylesRuntime } from 'react-native-unistyles';

import { loadThemeRuntimeLocalState } from './sync/domains/state/persistence';
import {
    resolveThemeRuntimeStartupThemes,
    resolveThemeRuntimeVisualTheme,
    readSystemTheme,
    initializeThemeRuntimeAppearance,
} from './theme/profiles/themeProfileRuntime';
import { fireAndForget } from './utils/system/fireAndForget';
import { themeStyleSelectionFromSurfaceFinish } from './theme/themeStyleScales';

type AppThemeName = 'light' | 'dark';

const themeRuntimeLocalState = loadThemeRuntimeLocalState();
const themePreference = themeRuntimeLocalState.themePreference;
const initialSystemTheme = readSystemTheme();
const initialStyle = themeStyleSelectionFromSurfaceFinish(themeRuntimeLocalState);
const startupThemes = resolveThemeRuntimeStartupThemes({
    themeProfiles: themeRuntimeLocalState.themeProfiles,
    themePreference,
    systemTheme: initialSystemTheme,
    style: initialStyle,
});
const appThemes = startupThemes.themes;

const breakpoints = {
    xs: 0, // <-- make sure to register one breakpoint with value 0
    sm: 300,
    md: 500,
    lg: 800,
    xl: 1200
};

const settings = {
    initialTheme: resolveThemeRuntimeVisualTheme(themePreference, initialSystemTheme),
    CSSVars: true,
};

StyleSheet.configure({
    settings,
    breakpoints,
    themes: appThemes,
});

const DESKTOP_TRANSPARENT_OVERLAY_PATHS = new Set([
    '/desktop/activity-overlay',
    '/desktop/pet-overlay',
    '/desktop/capture',
    '/desktop/capture-selection',
    '/desktop/opening',
]);

function isDesktopTransparentOverlayWindow(): boolean {
    if (typeof window === 'undefined' || typeof window.location?.pathname !== 'string') {
        return false;
    }

    return DESKTOP_TRANSPARENT_OVERLAY_PATHS.has(window.location.pathname.replace(/\/+$/u, ''));
}

const setRootBackgroundColor = () => {
    if (isDesktopTransparentOverlayWindow()) {
        UnistylesRuntime.setRootViewBackgroundColor('transparent');
        return;
    }

    const color = startupThemes.backgroundColor;
    UnistylesRuntime.setRootViewBackgroundColor(color);
    fireAndForget(SystemUI.setBackgroundColorAsync(color), { tag: 'unistyles.setRootBackgroundColor' });
};

setRootBackgroundColor();

initializeThemeRuntimeAppearance({ ...themeRuntimeLocalState, style: initialStyle }, appThemes);
