import * as React from 'react';
import { Appearance, Platform } from 'react-native';
import { setStatusBarStyle } from 'expo-status-bar';
import { resolveStatusBarStyleForThemePreference, type ThemePreference } from '@/components/ui/layout/statusBarStyle';
import type { ThemeProfileView } from '@/sync/domains/settings/themeProfiles';
import { readThemeProfileAppearance } from '@/sync/store/settingsWriters';
import type { ThemeProfilesLocalStateV1 } from '@/theme/profiles/themeProfileTypes';
import { applyThemeRuntimeSelection } from '@/theme/profiles/themeProfileRuntime';
import { runThemePreferenceChange } from './themePreferenceTransition';

export function useApplyThemeSelection(input: Readonly<{
    themePreference: ThemePreference;
    setThemePreference: (value: ThemePreference) => void | Promise<void>;
    setThemeProfiles: (value: ThemeProfilesLocalStateV1) => ThemeProfileView | Promise<ThemeProfileView>;
    reduceMotion: boolean;
}>): (nextThemePreference: ThemePreference, nextThemeProfiles: ThemeProfilesLocalStateV1) => void {
    const { themePreference, setThemePreference, setThemeProfiles, reduceMotion } = input;
    return React.useCallback((nextThemePreference: ThemePreference, nextThemeProfiles: ThemeProfilesLocalStateV1) => {
        const systemTheme = Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
        void runThemePreferenceChange({
            currentPreference: themePreference,
            nextPreference: nextThemePreference,
            platform: Platform.OS,
            reduceMotion,
            forceAnimate: true,
            systemTheme,
            mutation: async () => {
                await setThemeProfiles(nextThemeProfiles);
                await setThemePreference(nextThemePreference);
                const { themePreference: committedPreference, themeProfileView } = readThemeProfileAppearance();
                applyThemeRuntimeSelection({
                    themePreference: committedPreference,
                    themeProfiles: themeProfileView.state,
                    systemTheme,
                });
                setStatusBarStyle(resolveStatusBarStyleForThemePreference(committedPreference, systemTheme), true);
            },
        });
    }, [reduceMotion, setThemePreference, setThemeProfiles, themePreference]);
}
