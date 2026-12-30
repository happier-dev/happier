import { MMKV } from 'react-native-mmkv';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import {
    getActivePendingServerUrl,
    isPendingServerUrlActive,
    normalizePendingServerUrl,
    pendingServerScopedKey,
} from './pendingServerScopedKeys';

import { readActivityQuestionTarget, type ActivityQuestionTarget } from '@/activity/actions/activityQuestionTarget';

export type PendingNotificationNav = Readonly<{
    serverUrl: string;
    serverId?: string;
    route: string;
    accountId?: string;
    questionTarget?: ActivityQuestionTarget;
}>;

const isWebRuntime = typeof window !== 'undefined' && typeof document !== 'undefined';
const scope = isWebRuntime ? null : readStorageScopeFromEnv();
const storageId = scopedStorageId('pending-notification-nav', scope);
let storage: MMKV | null = null;
function getStorage(): MMKV {
    return (storage ??= new MMKV({ id: storageId }));
}

const KEY_RECORD_PREFIX = 'record:v2';
const KEY_SERVER_RECORD_PREFIX = 'record:server:v1';
const KEY_SERVER_URL = 'serverUrl';
const KEY_ROUTE = 'route';

function normalizeUrl(raw: string): string {
    return normalizePendingServerUrl(raw) ?? '';
}

function readLegacyPendingNotificationNav(): PendingNotificationNav | null {
    const store = getStorage();
    const serverUrl = store.getString(KEY_SERVER_URL);
    const route = store.getString(KEY_ROUTE);
    if (!serverUrl || !route) return null;
    return { serverUrl, route };
}

function clearLegacyPendingNotificationNav(): void {
    const store = getStorage();
    store.delete(KEY_SERVER_URL);
    store.delete(KEY_ROUTE);
}

function readScopedPendingNotificationNav(key: string): PendingNotificationNav | null {
    const store = getStorage();
    const raw = store.getString(key);
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as Partial<PendingNotificationNav>;
        const serverUrl = normalizeUrl(parsed.serverUrl ?? '');
        const serverId = String(parsed.serverId ?? '').trim();
        const route = String(parsed.route ?? '').trim();
        const accountId = typeof parsed.accountId === 'string' ? parsed.accountId.trim() : '';
        if (parsed.accountId !== undefined && !accountId) {
            store.delete(key);
            return null;
        }
        if (serverUrl && route) {
            const questionTarget = readActivityQuestionTarget(parsed.questionTarget);
            return { serverUrl, ...(serverId ? { serverId } : {}), route, ...(accountId ? { accountId } : {}),
                ...(accountId && questionTarget ? { questionTarget } : {}) };
        }
    } catch {
        // ignore corrupt scoped payload
    }
    store.delete(key);
    return null;
}

function resolveActiveServerScopedKey(): string | null {
    const activeServerUrl = getActivePendingServerUrl();
    return activeServerUrl ? pendingServerScopedKey(KEY_SERVER_RECORD_PREFIX, activeServerUrl) : null;
}

export function setPendingNotificationNav(value: PendingNotificationNav): void {
    const serverUrl = normalizeUrl(value?.serverUrl ?? '');
    const serverId = String(value?.serverId ?? '').trim();
    const route = String(value?.route ?? '').trim();
    const accountId = typeof value.accountId === 'string' ? value.accountId.trim() : '';
    if (value.accountId !== undefined && !accountId) return;
    const activeScope = getActiveServerAccountScope();
    if (!serverUrl || !route) return;
    const record = JSON.stringify({
        serverUrl,
        ...(serverId ? { serverId } : {}),
        route,
        ...(accountId ? { accountId } : {}),
        ...(accountId && value.questionTarget ? { questionTarget: value.questionTarget } : {}),
    } satisfies PendingNotificationNav);
    const store = getStorage();
    if (activeScope && isPendingServerUrlActive(serverUrl)) {
        store.set(serverAccountScopedStorageKey(KEY_RECORD_PREFIX, activeScope), record);
        const serverScopedKey = resolveActiveServerScopedKey();
        if (serverScopedKey) store.delete(serverScopedKey);
        return;
    }
    store.set(pendingServerScopedKey(KEY_SERVER_RECORD_PREFIX, serverUrl), record);
}

export function getPendingNotificationNav(): PendingNotificationNav | null {
    const activeScope = getActiveServerAccountScope();
    const serverScopedKey = resolveActiveServerScopedKey();
    if (activeScope) {
        const scopedKey = serverAccountScopedStorageKey(KEY_RECORD_PREFIX, activeScope);
        const scoped = readScopedPendingNotificationNav(scopedKey);
        if (scoped) return scoped;
    }
    if (serverScopedKey) {
        const serverScoped = readScopedPendingNotificationNav(serverScopedKey);
        if (serverScoped && (!activeScope || serverScoped.accountId === activeScope.accountId)) return serverScoped;
    }

    const legacy = readLegacyPendingNotificationNav();
    if (!legacy) return null;
    if (!isPendingServerUrlActive(legacy.serverUrl)) return null;
    setPendingNotificationNav(legacy);
    clearLegacyPendingNotificationNav();
    return getPendingNotificationNav();
}

export function clearPendingNotificationNav(): void {
    const store = getStorage();
    const activeScope = getActiveServerAccountScope();
    if (activeScope) {
        store.delete(serverAccountScopedStorageKey(KEY_RECORD_PREFIX, activeScope));
    }
    const serverScopedKey = resolveActiveServerScopedKey();
    if (serverScopedKey) {
        store.delete(serverScopedKey);
    }
    const legacy = readLegacyPendingNotificationNav();
    if (!legacy || isPendingServerUrlActive(legacy.serverUrl)) {
        clearLegacyPendingNotificationNav();
    }
}

export function migratePendingNotificationNavScopes(
    scope: ServerAccountScope,
    legacyScopes: readonly ServerAccountScope[],
): void {
    const store = getStorage();
    const canonicalKey = serverAccountScopedStorageKey(KEY_RECORD_PREFIX, scope);
    let hasCanonicalRecord = readScopedPendingNotificationNav(canonicalKey) !== null;
    for (const legacyScope of legacyScopes) {
        if (legacyScope.serverId === scope.serverId && legacyScope.accountId === scope.accountId) continue;
        const legacyKey = serverAccountScopedStorageKey(KEY_RECORD_PREFIX, legacyScope);
        const legacyRecord = readScopedPendingNotificationNav(legacyKey);
        if (!hasCanonicalRecord && legacyRecord) {
            store.set(canonicalKey, JSON.stringify(legacyRecord));
            hasCanonicalRecord = true;
        }
        store.delete(legacyKey);
    }
}
