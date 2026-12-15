import type { ForegroundNotificationBehavior } from '../resolveForegroundNotificationBehavior';
import {
    isHostActivelyViewed,
    startRuntimeActiveGatedInterval,
    subscribeToRuntimeActiveChange,
} from '@/utils/runtime/isRuntimeActive';

export const WEB_FOCUSED_TAB_PRESENCE_KEY = 'happier-web-focused-tab-v1';
export const WEB_FOCUSED_TAB_PRESENCE_TTL_MS = 45_000;
export const WEB_FOCUSED_TAB_PRESENCE_HEARTBEAT_MS = 15_000;

type WebFocusedTabPresenceRecord = Readonly<{
    tabId: string;
    updatedAtMs: number;
    foregroundBehavior: ForegroundNotificationBehavior;
}>;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function readWebLocalStorage(): StorageLike | null {
    try {
        const candidate = (globalThis as { localStorage?: unknown }).localStorage as Partial<StorageLike> | undefined;
        if (
            candidate
            && typeof candidate.getItem === 'function'
            && typeof candidate.setItem === 'function'
            && typeof candidate.removeItem === 'function'
        ) {
            return candidate as StorageLike;
        }
    } catch {
        // Storage access can throw in restricted browser contexts.
    }
    return null;
}

function parsePresenceRecord(raw: string | null): WebFocusedTabPresenceRecord | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as Partial<WebFocusedTabPresenceRecord> | null;
        if (!parsed || typeof parsed !== 'object') return null;
        if (typeof parsed.tabId !== 'string' || parsed.tabId.trim().length === 0) return null;
        if (typeof parsed.updatedAtMs !== 'number' || !Number.isFinite(parsed.updatedAtMs)) return null;
        if (
            parsed.foregroundBehavior !== 'full'
            && parsed.foregroundBehavior !== 'silent'
            && parsed.foregroundBehavior !== 'off'
        ) {
            return null;
        }
        return {
            tabId: parsed.tabId,
            updatedAtMs: parsed.updatedAtMs,
            foregroundBehavior: parsed.foregroundBehavior,
        };
    } catch {
        return null;
    }
}

/**
 * Reads the active foreground notification policy advertised by another focused same-origin
 * Happier browser tab (excluding `excludeTabId` so a tab never reads its own stale record).
 */
export function readFocusedWebTabBehavior(
    options: Readonly<{ nowMs?: number; excludeTabId?: string }> = {},
): ForegroundNotificationBehavior | null {
    const store = readWebLocalStorage();
    if (!store) return null;
    try {
        const record = parsePresenceRecord(store.getItem(WEB_FOCUSED_TAB_PRESENCE_KEY));
        if (!record) return null;
        if (options.excludeTabId && record.tabId === options.excludeTabId) {
            return null;
        }
        const nowMs = options.nowMs ?? Date.now();
        const ageMs = nowMs - record.updatedAtMs;
        if (ageMs > WEB_FOCUSED_TAB_PRESENCE_TTL_MS || ageMs < -5_000) {
            return null;
        }
        return record.foregroundBehavior;
    } catch {
        return null;
    }
}

function clearPresenceIfOwned(store: StorageLike | null, tabId: string): void {
    if (!store) return;
    try {
        const existing = parsePresenceRecord(store.getItem(WEB_FOCUSED_TAB_PRESENCE_KEY));
        if (existing?.tabId === tabId) {
            store.removeItem(WEB_FOCUSED_TAB_PRESENCE_KEY);
        }
    } catch {
        // ignore
    }
}

/**
 * Publishes this browser tab's active-focus state and foreground notification preference so hidden
 * same-origin tabs honor `off` / `silent` while the user is actively looking at Happier in another tab.
 */
export function publishWebFocusedTabPresence(params: Readonly<{
    tabId: string;
    readBehavior: () => ForegroundNotificationBehavior;
}>): Readonly<{
    syncNow: () => void;
    dispose: () => void;
}> {
    let disposed = false;

    const syncNow = () => {
        if (disposed) return;
        const store = readWebLocalStorage();
        if (!store) return;
        if (!isHostActivelyViewed()) {
            clearPresenceIfOwned(store, params.tabId);
            return;
        }
        const record: WebFocusedTabPresenceRecord = {
            tabId: params.tabId,
            updatedAtMs: Date.now(),
            foregroundBehavior: params.readBehavior(),
        };
        try {
            store.setItem(WEB_FOCUSED_TAB_PRESENCE_KEY, JSON.stringify(record));
        } catch {
            // ignore storage quota / privacy mode failures
        }
    };

    const onHardHide = () => {
        if (disposed) return;
        clearPresenceIfOwned(readWebLocalStorage(), params.tabId);
    };

    syncNow();

    const detachRuntimeChange = subscribeToRuntimeActiveChange(syncNow, { includeWindowFocus: true });
    const stopHeartbeat = startRuntimeActiveGatedInterval(syncNow, WEB_FOCUSED_TAB_PRESENCE_HEARTBEAT_MS);
    const hostWindow = (globalThis as unknown as { window?: Window }).window;
    const hasWindowListeners = typeof hostWindow?.addEventListener === 'function' && typeof hostWindow?.removeEventListener === 'function';
    if (hasWindowListeners) {
        hostWindow.addEventListener('pagehide', onHardHide);
        hostWindow.addEventListener('beforeunload', onHardHide);
    }

    return {
        syncNow,
        dispose: () => {
            if (disposed) return;
            disposed = true;
            detachRuntimeChange();
            stopHeartbeat();
            if (hasWindowListeners) {
                hostWindow.removeEventListener('pagehide', onHardHide);
                hostWindow.removeEventListener('beforeunload', onHardHide);
            }
            clearPresenceIfOwned(readWebLocalStorage(), params.tabId);
        },
    };
}
