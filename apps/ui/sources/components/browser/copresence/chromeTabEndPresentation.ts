import type { HappierPresenceEnded } from '@happier-dev/plugin-ui/presentation';

import type { BrowserOpenEngineOverride } from '@/sync/domains/browser/adapters/selection';
import type { ChromeTabEnd } from '@/sync/domains/browser/control/chromeTabEnd';
import { t } from '@/text';

/** Which browser opens the page again, where the person can do that from here; taking a tab back ends in Chrome. */
const WAY_BACK: Record<ChromeTabEnd, Extract<BrowserOpenEngineOverride, 'userBrowser' | 'managed'> | null> = {
    offline: 'managed',
    tabClosed: 'userBrowser',
    stopped: 'userBrowser',
    takenBack: null,
};

/** What a Chrome tab's end says, and its one way back, for every place the pane shows it. */
export function presentChromeTabEnd(input: Readonly<{
    end: ChromeTabEnd;
    machineName: string | null;
    /** A phone's one-line footer takes the short verb. */
    phone: boolean;
    openPageIn?: (browser: 'userBrowser' | 'managed') => void;
    opening?: boolean;
}>): HappierPresenceEnded {
    const { end, machineName, openPageIn } = input;
    const wayBack = WAY_BACK[end];
    const action = wayBack && openPageIn ? {
        label: wayBack === 'userBrowser' ? t('browserPresence.chromeEnd.reopen')
            : input.phone ? t('browserPresence.chromeEnd.useManagedShort') : t('browserPresence.chromeEnd.useManaged'),
        onPress: () => openPageIn(wayBack),
        disabled: input.opening === true,
    } : undefined;
    switch (end) {
        case 'offline': return { title: t('browserPresence.chromeEnd.offlineTitle'), action,
            detail: machineName ? t('browserPresence.chromeEnd.offlineDetail', { machine: machineName })
                : t('browserPresence.chromeEnd.offlineDetailUnnamed') };
        case 'tabClosed': return { title: t('browserPresence.chromeEnd.tabClosed'), action,
            detail: t('browserPresence.chromeEnd.tabClosedDetail') };
        case 'takenBack': return { title: t('browserPresence.chromeEnd.takenBackTitle'), detail: t('browserPresence.chromeEnd.takenBackDetail') };
        case 'stopped': return { title: t('browserPresence.chromeEnd.stoppedTitle'), action,
            detail: t('browserPresence.chromeEnd.stoppedDetail') };
    }
}
