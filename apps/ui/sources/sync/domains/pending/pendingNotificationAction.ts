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

export type PendingNotificationAction = Readonly<{
    serverUrl: string;
    serverId?: string;
    sessionId: string;
    requestId: string;
    turnId?: string;
    action: 'allow' | 'deny';
}>;

const isWebRuntime = typeof window !== 'undefined' && typeof document !== 'undefined';
const scope = isWebRuntime ? null : readStorageScopeFromEnv();
const storageId = scopedStorageId('pending-notification-action', scope);
let storage: MMKV | null = null;
function getStorage(): MMKV {
    return (storage ??= new MMKV({ id: storageId }));
}

const KEY_RECORD_PREFIX = 'record:v2';
const KEY_SERVER_RECORD_PREFIX = 'record:server:v1';
const KEY_SERVER_URL = 'serverUrl';
const KEY_SESSION_ID = 'sessionId';
const KEY_REQUEST_ID = 'requestId';
const KEY_ACTION = 'action';

function normalizeUrl(raw: string): string {
    return normalizePendingServerUrl(raw) ?? '';
}

function readLegacyPendingNotificationAction(): PendingNotificationAction | null {
    const store = getStorage();
    const serverUrl = store.getString(KEY_SERVER_URL);
    const sessionId = store.getString(KEY_SESSION_ID);
    const requestId = store.getString(KEY_REQUEST_ID);
    const actionRaw = store.getString(KEY_ACTION);
    const action = actionRaw === 'allow' ? 'allow' : actionRaw === 'deny' ? 'deny' : null;
    if (!serverUrl || !sessionId || !requestId || !action) return null;
    return { serverUrl, sessionId, requestId, action };
}

function clearLegacyPendingNotificationAction(): void {
    const store = getStorage();
    store.delete(KEY_SERVER_URL);
    store.delete(KEY_SESSION_ID);
    store.delete(KEY_REQUEST_ID);
    store.delete(KEY_ACTION);
}

function readScopedPendingNotificationAction(key: string): PendingNotificationAction | null {
    const store = getStorage();
    const raw = store.getString(key);
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as Partial<PendingNotificationAction>;
        const serverUrl = normalizeUrl(parsed.serverUrl ?? '');
        const serverId = String(parsed.serverId ?? '').trim();
        const sessionId = String(parsed.sessionId ?? '').trim();
        const requestId = String(parsed.requestId ?? '').trim();
        const turnId = String(parsed.turnId ?? '').trim();
        const action = parsed.action === 'allow' ? 'allow' : parsed.action === 'deny' ? 'deny' : null;
        if (serverUrl && sessionId && requestId && action) {
            return {
                serverUrl,
                ...(serverId ? { serverId } : {}),
                sessionId,
                requestId,
                ...(turnId ? { turnId } : {}),
                action,
            };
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

export function setPendingNotificationAction(value: PendingNotificationAction): void {
    const serverUrl = normalizeUrl(value?.serverUrl ?? '');
    const serverId = String(value?.serverId ?? '').trim();
    const sessionId = String(value?.sessionId ?? '').trim();
    const requestId = String(value?.requestId ?? '').trim();
    const turnId = String(value?.turnId ?? '').trim();
    const action = value?.action === 'allow' ? 'allow' : value?.action === 'deny' ? 'deny' : '';
    const activeScope = getActiveServerAccountScope();
    if (!serverUrl || !sessionId || !requestId || !action) return;
    const record = JSON.stringify({
        serverUrl,
        ...(serverId ? { serverId } : {}),
        sessionId,
        requestId,
        ...(turnId ? { turnId } : {}),
        action,
    } satisfies PendingNotificationAction);
    const store = getStorage();
    if (activeScope && isPendingServerUrlActive(serverUrl)) {
        store.set(serverAccountScopedStorageKey(KEY_RECORD_PREFIX, activeScope), record);
        const serverScopedKey = resolveActiveServerScopedKey();
        if (serverScopedKey) store.delete(serverScopedKey);
        return;
    }
    store.set(pendingServerScopedKey(KEY_SERVER_RECORD_PREFIX, serverUrl), record);
}

export function getPendingNotificationAction(): PendingNotificationAction | null {
    const activeScope = getActiveServerAccountScope();
    const serverScopedKey = resolveActiveServerScopedKey();
    if (activeScope) {
        const scopedKey = serverAccountScopedStorageKey(KEY_RECORD_PREFIX, activeScope);
        const scoped = readScopedPendingNotificationAction(scopedKey);
        if (scoped) return scoped;
    } else if (serverScopedKey) {
        const serverScoped = readScopedPendingNotificationAction(serverScopedKey);
        if (serverScoped) return serverScoped;
    }

    const legacy = readLegacyPendingNotificationAction();
    if (!legacy) return null;
    if (!isPendingServerUrlActive(legacy.serverUrl)) return null;
    setPendingNotificationAction(legacy);
    clearLegacyPendingNotificationAction();
    return getPendingNotificationAction();
}

export function clearPendingNotificationAction(): void {
    const store = getStorage();
    const activeScope = getActiveServerAccountScope();
    if (activeScope) {
        store.delete(serverAccountScopedStorageKey(KEY_RECORD_PREFIX, activeScope));
    }
    const serverScopedKey = resolveActiveServerScopedKey();
    if (serverScopedKey) {
        store.delete(serverScopedKey);
    }
    const legacy = readLegacyPendingNotificationAction();
    if (!legacy || isPendingServerUrlActive(legacy.serverUrl)) {
        clearLegacyPendingNotificationAction();
    }
}

export function migratePendingNotificationActionScopes(
    scope: ServerAccountScope,
    legacyScopes: readonly ServerAccountScope[],
): void {
    const store = getStorage();
    const canonicalKey = serverAccountScopedStorageKey(KEY_RECORD_PREFIX, scope);
    let hasCanonicalRecord = readScopedPendingNotificationAction(canonicalKey) !== null;
    for (const legacyScope of legacyScopes) {
        if (legacyScope.serverId === scope.serverId && legacyScope.accountId === scope.accountId) continue;
        const legacyKey = serverAccountScopedStorageKey(KEY_RECORD_PREFIX, legacyScope);
        const legacyRecord = readScopedPendingNotificationAction(legacyKey);
        if (!hasCanonicalRecord && legacyRecord) {
            store.set(canonicalKey, JSON.stringify(legacyRecord));
            hasCanonicalRecord = true;
        }
        store.delete(legacyKey);
    }
}
