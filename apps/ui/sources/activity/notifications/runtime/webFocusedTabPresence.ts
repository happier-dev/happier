import { ForegroundBehaviorSchema } from '@happier-dev/protocol';
import { z } from 'zod';

import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    isHostActivelyViewed,
    startRuntimeActiveGatedInterval,
    subscribeToRuntimeActiveChange,
} from '@/utils/runtime/isRuntimeActive';

const WEB_FOCUSED_TAB_PRESENCE_PREFIX = 'happier-web-focused-tab-v2';
const WEB_FOCUSED_TAB_PRESENCE_TTL_MS = 45_000;
const WEB_FOCUSED_TAB_PRESENCE_HEARTBEAT_MS = 15_000;

const WebFocusedTabPreferencesSchema = z.object({
    localNotificationsEnabled: z.boolean().optional(),
    localNotificationsForegroundBehavior: ForegroundBehaviorSchema.optional(),
    accountForegroundBehavior: ForegroundBehaviorSchema.optional(),
});

type WebFocusedTabPreferences = z.infer<typeof WebFocusedTabPreferencesSchema>;

const WebFocusedTabPresenceSchema = z.object({
    updatedAtMs: z.number().finite(),
    preferences: WebFocusedTabPreferencesSchema,
});

type WebFocusedTabPresence = z.infer<typeof WebFocusedTabPresenceSchema>;

function scopedPresenceKeyPrefix(scope: ServerAccountScope): string {
    return `${serverAccountScopedStorageKey(WEB_FOCUSED_TAB_PRESENCE_PREFIX, scope)}:`;
}

function parsePresence(raw: string | null): WebFocusedTabPresence | null {
    if (!raw) return null;
    try {
        const parsed = WebFocusedTabPresenceSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Reads the newest fresh focus observation from another tab using the same server and account. */
export function readFocusedWebTabPreferences(params: Readonly<{
    scope: ServerAccountScope;
    excludeTabId: string;
    nowMs?: number;
}>): WebFocusedTabPreferences | null {
    const prefix = scopedPresenceKeyPrefix(params.scope);
    const ownKey = `${prefix}${params.excludeTabId}`;
    const nowMs = params.nowMs ?? Date.now();
    let newest: WebFocusedTabPresence | null = null;
    try {
        const store = globalThis.localStorage;
        if (!store) return null;
        const keyCount = store.length;
        for (let index = 0; index < keyCount; index += 1) {
            const key = store.key(index);
            if (!key?.startsWith(prefix) || key === ownKey) continue;

            const presence = parsePresence(store.getItem(key));
            if (!presence) continue;
            const ageMs = nowMs - presence.updatedAtMs;
            if (ageMs > WEB_FOCUSED_TAB_PRESENCE_TTL_MS || ageMs < -5_000) continue;
            if (!newest || presence.updatedAtMs > newest.updatedAtMs) newest = presence;
        }
    } catch {
        // Storage can be unavailable in restricted browser contexts.
        return null;
    }
    return newest?.preferences ?? null;
}

/** Publishes focus and its preference inputs for peers in the tab's current server and account. */
export function publishWebFocusedTabPresence(params: Readonly<{
    tabId: string;
    readScope: () => ServerAccountScope | null;
    readPreferences: () => WebFocusedTabPreferences;
}>): Readonly<{
    syncNow: () => void;
    dispose: () => void;
}> {
    let disposed = false;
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
        const scope = isHostActivelyViewed() ? params.readScope() : null;
        if (!scope) {
            clearPresence();
            return;
        }
        const key = `${scopedPresenceKeyPrefix(scope)}${params.tabId}`;
        if (key !== publishedKey) clearPresence();

        const presence = { updatedAtMs: Date.now(), preferences: params.readPreferences() };
        try {
            const store = globalThis.localStorage;
            if (!store) return;
            store.setItem(key, JSON.stringify(presence));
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
    if (hasWindowListeners) {
        hostWindow.addEventListener('pagehide', clearPresence);
    }

    return {
        syncNow,
        dispose: () => {
            if (disposed) return;
            disposed = true;
            detachRuntimeChange();
            stopHeartbeat();
            if (hasWindowListeners) {
                hostWindow.removeEventListener('pagehide', clearPresence);
            }
            clearPresence();
        },
    };
}
