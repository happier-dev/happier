import { DISABLE_THEME_CSS_QUERY } from '@happier-dev/protocol/themeCssLaunch';
import type { ThemeStylesheetInput } from './themeStylesheet';

export function resolveThemeCssLaunch(search: string) {
    const recovering = new URLSearchParams(search).get(DISABLE_THEME_CSS_QUERY) === '1';
    return {
        recovering,
        select: (read: () => ThemeStylesheetInput): ThemeStylesheetInput | null => recovering ? null : read(),
    };
}

/** Recovery survives in-app navigation and is decided once when the app loads. */
export const themeCssLaunch = resolveThemeCssLaunch(globalThis.location?.search ?? '');
