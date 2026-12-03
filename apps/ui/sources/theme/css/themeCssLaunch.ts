import { isThemeCssRecoveryLaunch, withThemeCssRecovery } from '@happier-dev/protocol/themeCssLaunch';
import type { ThemeStylesheetInput } from './themeStylesheet';

type LaunchLocation = Readonly<{ href: string; replace: (href: string) => void }>;

export function resolveThemeCssLaunch(search: string, location?: LaunchLocation) {
    const recovering = isThemeCssRecoveryLaunch(search);
    return {
        recovering,
        select: (read: () => ThemeStylesheetInput): ThemeStylesheetInput | null => recovering ? null : read(),
        /** Opens this launch again with CSS applied (web and desktop; native launches never recover). */
        reloadWithCss: () => {
            if (location) location.replace(withThemeCssRecovery(location.href, false));
        },
    };
}

/** Recovery survives in-app navigation and is decided once when the app loads. */
export const themeCssLaunch = resolveThemeCssLaunch(globalThis.location?.search ?? '', globalThis.location);
