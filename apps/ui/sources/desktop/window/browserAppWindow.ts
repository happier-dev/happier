import type { AppWindowAddress } from './appWindowBoot';
import { DESTINATION_WINDOW_PATH } from './isDesktopAuxiliaryWindowContext';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type BrowserAppWindowAddress = Extract<AppWindowAddress, { kind: 'destination' | 'paneTab' }>;

export function canOpenBrowserAppWindow(): boolean {
    return typeof window !== 'undefined' && typeof window.open === 'function' && !isDesktopHost();
}

/** Keep the browser's transient user activation and give the new realm no opener. */
export function openBrowserAppWindowHref(href: string): void {
    window.open(href, '_blank', 'popup,noopener');
}

export function openBrowserAppWindow(scope: ServerAccountScope, address: BrowserAppWindowAddress): void {
    const params = new URLSearchParams({ serverId: scope.serverId, accountId: scope.accountId, address: JSON.stringify(address) });
    openBrowserAppWindowHref(`${DESTINATION_WINDOW_PATH}?${params}`);
}
