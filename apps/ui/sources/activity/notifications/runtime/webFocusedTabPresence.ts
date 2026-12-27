import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    isHostActivelyViewed,
    startRuntimeActiveGatedInterval,
    subscribeToRuntimeActiveChange,
} from '@/utils/runtime/isRuntimeActive';

const WEB_FOCUSED_TAB_PRESENCE_PREFIX = 'happier-web-notification-tab-focus-v1';
const WEB_FOCUSED_TAB_PRESENCE_TTL_MS = 45_000;
const WEB_FOCUSED_TAB_PRESENCE_HEARTBEAT_MS = 15_000;

function scopedPresenceKeyPrefix(scope: ServerAccountScope): string {
    return `${serverAccountScopedStorageKey(WEB_FOCUSED_TAB_PRESENCE_PREFIX, scope)}:`;
}

/** Reads physical focus from other tabs in the same Home Account. */
export function hasFocusedWebNotificationTab(
    scope: ServerAccountScope,
    currentTabId: string,
    nowMs = Date.now(),
): boolean {
    const prefix = scopedPresenceKeyPrefix(scope);
    const ownKey = `${prefix}${currentTabId}`;
    try {
        const store = globalThis.localStorage;
        if (!store) return false;
        const keyCount = store.length;
        for (let index = 0; index < keyCount; index += 1) {
            const key = store.key(index);
            if (!key?.startsWith(prefix) || key === ownKey) continue;

            const expiresAt = Number(store.getItem(key));
            if (expiresAt > nowMs && expiresAt <= nowMs + WEB_FOCUSED_TAB_PRESENCE_TTL_MS) return true;
        }
    } catch {
        // The current tab still knows its own focus when shared storage is unavailable.
    }
    return false;
}

/** Publishes focus for peers in the tab's current Home Account. */
export function publishWebFocusedTabPresence(params: Readonly<{
    tabId: string;
    readScope: () => ServerAccountScope | null;
}>): Readonly<{
    syncNow: () => void;
    dispose: () => void;
}> {
    let disposed = false;
    let pageHidden = false;
    let publishedKey: string | null = null;

    // Each publisher owns its key so there is no read-modify-delete race with a tab gaining focus.
    const clearPresence = () => {
        if (!publishedKey) return;
        try {
            globalThis.localStorage?.removeItem(publishedKey);
            publishedKey = null;
        } catch {
            // An observation that cannot be removed will expire.
        }
    };

    const syncNow = () => {
        if (disposed) return;
        const scope = !pageHidden && isHostActivelyViewed() ? params.readScope() : null;
        if (!scope) {
            clearPresence();
            return;
        }
        const key = `${scopedPresenceKeyPrefix(scope)}${params.tabId}`;
        if (key !== publishedKey) clearPresence();

        try {
            const store = globalThis.localStorage;
            if (!store) return;
            store.setItem(key, String(Date.now() + WEB_FOCUSED_TAB_PRESENCE_TTL_MS));
            publishedKey = key;
        } catch {
            // Storage can be unavailable in restricted browser contexts.
        }
    };

    syncNow();

    const detachRuntimeChange = subscribeToRuntimeActiveChange(syncNow, { includeWindowFocus: true });
    const stopHeartbeat = startRuntimeActiveGatedInterval(syncNow, WEB_FOCUSED_TAB_PRESENCE_HEARTBEAT_MS);
    const hostWindow = (globalThis as unknown as { window?: Window }).window;
    const hasWindowListeners = typeof hostWindow?.addEventListener === 'function' && typeof hostWindow?.removeEventListener === 'function';
    const handlePageHide = () => {
        pageHidden = true;
        clearPresence();
    };
    const handlePageShow = () => {
        pageHidden = false;
        syncNow();
    };
    if (hasWindowListeners) {
        hostWindow.addEventListener('pagehide', handlePageHide);
        hostWindow.addEventListener('pageshow', handlePageShow);
    }

    return {
        syncNow,
        dispose: () => {
            if (disposed) return;
            disposed = true;
            detachRuntimeChange();
            stopHeartbeat();
            if (hasWindowListeners) {
                hostWindow.removeEventListener('pagehide', handlePageHide);
                hostWindow.removeEventListener('pageshow', handlePageShow);
            }
            clearPresence();
        },
    };
}
