import type { BrowserControlViewState } from './state';

/**
 * Why a Chrome tab the agent worked in is no longer its to drive, as the daemon's Chrome adapter said it:
 *
 * - `offline`: Chrome on that Machine is not connected; the tab may still be open there.
 * - `tabClosed`: the person closed the tab in Chrome.
 * - `takenBack`: the person pressed Cancel on Chrome's own bar; the extension's Hand back returns it.
 * - `stopped`: Happier's hold on the tab ended another way (the tab left the group, Chrome let go).
 */
export type ChromeTabEnd = 'offline' | 'tabClosed' | 'takenBack' | 'stopped';

/** The one reading of a Chrome view's end; null while it is live and for every other kind of browser. */
export function readChromeTabEnd(view: Pick<BrowserControlViewState,
    'adapterKind' | 'adapterRefreshStatus' | 'adapterRefreshError'> | null | undefined): ChromeTabEnd | null {
    if (view?.adapterKind !== 'userBrowserExtension' || view.adapterRefreshStatus !== 'error') return null;
    switch (view.adapterRefreshError) {
        case 'extension_disconnected': return 'offline';
        case 'tab_closed': return 'tabClosed';
        case 'user_revoked': return 'takenBack';
        default: return 'stopped';
    }
}
