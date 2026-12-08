import type { ThemePreference } from '@/components/ui/layout/statusBarStyle';

export type VisualTheme = 'light' | 'dark';

/**
 * The theme the app draws in: an explicit preference wins, `adaptive` follows the system. It imports nothing at
 * runtime, so the launch shell (`boot/launchShellTheme.web.ts`) decides its first frame with it too.
 */
export const resolveThemeRuntimeVisualTheme = (
    themePreference: ThemePreference,
    systemTheme: string | null | undefined,
): VisualTheme => {
    if (themePreference === 'adaptive') {
        return systemTheme === 'dark' ? 'dark' : 'light';
    }
    return themePreference;
};
