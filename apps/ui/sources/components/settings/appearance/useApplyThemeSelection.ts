import * as React from 'react';
import { Appearance, Platform } from 'react-native';
import { setStatusBarStyle } from 'expo-status-bar';
import { resolveStatusBarStyleForThemePreference, type ThemePreference } from '@/components/ui/layout/statusBarStyle';
import { readThemeProfileAppearance, type ThemeProfileWriter } from '@/sync/store/settingsWriters';
import type { ThemeProfilesLocalStateV1 } from '@/theme/profiles/themeProfileTypes';
import { applyThemeRuntimeSelection } from '@/theme/profiles/themeProfileRuntime';
import { runThemePreferenceChange } from './themePreferenceTransition';

export function useApplyThemeSelection(input: Readonly<{
    themePreference: ThemePreference;
    setThemeProfiles: ThemeProfileWriter;
    reduceMotion: boolean;
}>): (nextThemeProfiles: ThemeProfilesLocalStateV1, nextThemePreference?: ThemePreference) => void {
    const { themePreference, setThemeProfiles, reduceMotion } = input;
    return React.useCallback((nextThemeProfiles: ThemeProfilesLocalStateV1, nextThemePreference?: ThemePreference) => {
        const systemTheme = Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
        void runThemePreferenceChange({
            currentPreference: themePreference,
            nextPreference: nextThemePreference ?? themePreference,
            platform: Platform.OS,
            reduceMotion,
            forceAnimate: true,
            systemTheme,
            mutation: async () => {
                if (!await setThemeProfiles(nextThemeProfiles, nextThemePreference)) return;
                const { themePreference: committedPreference, themeProfileView } = readThemeProfileAppearance();
                applyThemeRuntimeSelection({
                    themePreference: committedPreference,
                    themeProfiles: themeProfileView.state,
                    systemTheme,
                });
                setStatusBarStyle(resolveStatusBarStyleForThemePreference(committedPreference, systemTheme), true);
            },
        });
    }, [reduceMotion, setThemeProfiles, themePreference]);
}
