import Module, { createRequire } from 'node:module';
import { MMKV } from 'react-native-mmkv';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionStatus } from 'expo-modules-core';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import * as homes from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import { resetRuntimeFetch, setRuntimeFetch, type RuntimeFetch } from '@/utils/system/runtimeFetch';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';

const deviceStorage = vi.hoisted(() => ({
    values: new Map<string, string>(),
    readKeys: [] as string[],
}));

const clearActivityNotificationContextSpy = vi.hoisted(() => vi.fn());

vi.mock('../../../../modules/happier-activity-notifications', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../modules/happier-activity-notifications')>();
    return {
        ...actual,
        clearActivityNotificationContext: clearActivityNotificationContextSpy,
    };
});

vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => {
        deviceStorage.readKeys.push(key);
        return deviceStorage.values.get(key) ?? null;
    },
    setItemAsync: async (key: string, value: string) => {
        deviceStorage.values.set(key, value);
    },
    deleteItemAsync: async (key: string) => {
        deviceStorage.values.delete(key);
    },
}));

vi.mock('expo-notifications', () => ({
    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    getExpoPushTokenAsync: vi.fn(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});

vi.mock('expo-constants', () => ({
    default: { expoConfig: { extra: { eas: { projectId: 'test-project' } } } },
}));

// `pushTokenRegistration.ts` opens MMKV via a lazy CJS `require('react-native-mmkv')`.
// Bridge Node's CJS cache to Vitest's shared `reactNativeMmkvStub` so legacy scalar
// (`lastExpoPushTokenV1`) writes share the same backing store as production reads.
const requireForTest = createRequire(import.meta.url);
const mmkvModuleId = requireForTest.resolve('react-native-mmkv');
const previousMmkvModule = requireForTest.cache[mmkvModuleId];
const mmkvBridge = new Module(mmkvModuleId);
mmkvBridge.exports = { MMKV };
mmkvBridge.loaded = true;
requireForTest.cache[mmkvModuleId] = mmkvBridge;

const Notifications = await import('expo-notifications');
const {
    clearLastRegisteredExpoPushToken,
    loadRegisteredExpoPushTokenState,
    saveExpoPushTokenGeneration,
    saveLastRegisteredExpoPushToken,
} = await import('@/sync/domains/state/pushTokenRegistration');
const { registerPushTokenIfAvailable, stopPushTokenReconciliation } = await import('./syncAccount');

type PushRequest = {
    origin: string;
    method: 'POST' | 'DELETE';
    token: string;
    authorization: string | null;
    body?: unknown;
};

const pushRequests: PushRequest[] = [];
const createdHomeScopes: Array<{ serverUrl: string; serverId: string }> = [];
const cleanupFailures = new Set<string>();
const pushToken = 'ExponentPushToken[denied-cost-token]';
let deleteDelayMs = 0;
let inFlightDeletes = 0;
let maxConcurrentDeletes = 0;
let originalSecureStoreFallback: string | undefined;

function credentialsFor(accountId: string): AuthCredentials {
    return {
        token: [
            btoa(JSON.stringify({ alg: 'none' })),
            btoa(JSON.stringify({ sub: accountId })),
            'signature',
        ].join('.'),
    };
}

async function readColdCredentialLayout(serverUrl: string, serverId: string) {
    // A miss is never cached in TokenStorage's in-memory credential cache, so
    // writing the returned keys directly into SecureStore models a cold app boot.
    deviceStorage.readKeys.length = 0;
    expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toBeNull();
    const [primaryKey, ...legacyKeys] = [...deviceStorage.readKeys];
    expect(primaryKey).toBeDefined();
    deviceStorage.readKeys.length = 0;
    return { primaryKey: primaryKey!, legacyKeys };
}

async function addHome(serverUrl: string, accountId: string) {
    const home = await homes.upsertServerProfile({ serverUrl, name: accountId });
    const serverId = homes.resolveServerProfileScopeId(home);
    createdHomeScopes.push({ serverUrl, serverId });
    const credentials = credentialsFor(accountId);
    expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentials)).toBe(true);
    return { home, credentials, serverId };
}

async function addColdHome(serverUrl: string, accountId: string) {
    const home = await homes.upsertServerProfile({ serverUrl, name: accountId });
    const serverId = homes.resolveServerProfileScopeId(home);
    createdHomeScopes.push({ serverUrl, serverId });
    const { primaryKey } = await readColdCredentialLayout(serverUrl, serverId);
    const credentials = credentialsFor(accountId);
    deviceStorage.values.set(primaryKey, JSON.stringify(credentials));
    return { home, credentials, serverId, primaryKey };
}

async function addColdLegacyKeychainHome(serverUrl: string, accountId: string) {
    // Seed credentials directly under the legacy anonymous URL-hash Keychain key
    // without warming TokenStorage's in-memory cache so the test exercises real
    // native SecureStore bridge reads and legacy -> primary migration.
    const home = await homes.upsertServerProfile({ serverUrl, name: accountId });
    const serverId = homes.resolveServerProfileScopeId(home);
    createdHomeScopes.push({ serverUrl, serverId });
    const { legacyKeys } = await readColdCredentialLayout(serverUrl, serverId);
    expect(legacyKeys.length).toBeGreaterThanOrEqual(1);
    const legacyKey = legacyKeys[0]!;
    expect(legacyKey.endsWith(`__srv_${serverId.toLowerCase()}`)).toBe(false);
    const credentials = credentialsFor(accountId);
    deviceStorage.values.set(legacyKey, JSON.stringify(credentials));
    return { home, credentials, serverId, legacyKey };
}

function seedLegacyScalarPushToken(token: string) {
    clearLastRegisteredExpoPushToken();
    const mmkv = new MMKV({ id: scopedStorageId('push-token-registration', readStorageScopeFromEnv()) });
    mmkv.set('lastExpoPushTokenV1', token);
}

function permission(status: PermissionStatus) {
    return {
        status,
        expires: 'never',
        granted: status === PermissionStatus.GRANTED,
        canAskAgain: status !== PermissionStatus.DENIED,
    } satisfies Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>;
}

const network: RuntimeFetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url.pathname === '/v1/push-tokens' && method === 'POST') {
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        pushRequests.push({
            origin: url.origin,
            method: 'POST',
            token: '',
            authorization: new Headers(init?.headers).get('Authorization'),
            body,
        });
        return new Response(null, { status: 204 });
    }
    if (url.pathname.startsWith('/v1/push-tokens/') && method === 'DELETE') {
        inFlightDeletes += 1;
        maxConcurrentDeletes = Math.max(maxConcurrentDeletes, inFlightDeletes);
        try {
            if (deleteDelayMs > 0) {
                await new Promise<void>((resolve) => setTimeout(resolve, deleteDelayMs));
            }
            pushRequests.push({
                origin: url.origin,
                method: 'DELETE',
                token: decodeURIComponent(url.pathname.slice('/v1/push-tokens/'.length)),
                authorization: new Headers(init?.headers).get('Authorization'),
            });
            return cleanupFailures.has(url.origin)
                ? new Response(null, { status: 503 })
                : Response.json({ success: true });
        } finally {
            inFlightDeletes -= 1;
        }
    }
    if (url.pathname === '/v1/account/encryption') {
        return Response.json(AccountEncryptionModeResponseSchema.parse({ mode: 'plain', updatedAt: 0 }));
    }
    if (url.pathname === '/v2/account/settings') {
        return Response.json(AccountSettingsV2GetResponseSchema.parse({
            content: { t: 'plain', v: {} },
            version: 1,
        }));
    }
    if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') {
        return Response.json({ success: true });
    }
    return new Response(null, { status: 404 });
};

async function resetDeviceState() {
    while (createdHomeScopes.length > 0) {
        const scope = createdHomeScopes.shift()!;
        await TokenStorage.removeCredentialsForServerUrl(scope.serverUrl, { serverId: scope.serverId });
    }
    await TokenStorage.removeCredentials();
    for (const home of homes.listServerProfiles()) {
        await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, {
            serverId: homes.resolveServerProfileScopeId(home),
        });
        await homes.removeServerProfile(home.id);
    }
    homes.resetServerProfilesRuntimeForTests();
    deviceStorage.values.clear();
    deviceStorage.readKeys.length = 0;
    storage.getState().clearSettingsScope();
    stopPushTokenReconciliation();
    clearLastRegisteredExpoPushToken();
    resetServerReachabilitySupervisors();
    resetServerFeaturesClientForTests();
    invalidateAccountEncryptionModeCache();
}

beforeEach(async () => {
    originalSecureStoreFallback = process.env.EXPO_PUBLIC_HAPPIER_NATIVE_SECURE_STORE_DEV_FALLBACK;
    process.env.EXPO_PUBLIC_HAPPIER_NATIVE_SECURE_STORE_DEV_FALLBACK = '0';
    setRuntimeFetch(network);
    await resetDeviceState();
    pushRequests.length = 0;
    cleanupFailures.clear();
    deleteDelayMs = 0;
    inFlightDeletes = 0;
    maxConcurrentDeletes = 0;
    clearActivityNotificationContextSpy.mockReset();
    vi.mocked(Notifications.getPermissionsAsync).mockReset();
    vi.mocked(Notifications.requestPermissionsAsync).mockReset();
    vi.mocked(Notifications.getExpoPushTokenAsync).mockReset();
});

afterEach(async () => {
    await resetDeviceState();
    resetRuntimeFetch();
    if (originalSecureStoreFallback === undefined) {
        delete process.env.EXPO_PUBLIC_HAPPIER_NATIVE_SECURE_STORE_DEV_FALLBACK;
    } else {
        process.env.EXPO_PUBLIC_HAPPIER_NATIVE_SECURE_STORE_DEV_FALLBACK = originalSecureStoreFallback;
    }
    vi.clearAllMocks();
});

afterAll(() => {
    if (previousMmkvModule) requireForTest.cache[mmkvModuleId] = previousMmkvModule;
    else delete requireForTest.cache[mmkvModuleId];
});

describe('registerPushTokenIfAvailable denied-permission native Keychain bridge cost contract', () => {
    it('skips all native SecureStore reads across saved Homes (including legacy Keychain entries) when authoritatively no push token is registered', async () => {
        for (let index = 1; index <= 4; index += 1) {
            await addColdHome(`https://home-${index}.example.test`, `account-${index}`);
        }
        await addColdLegacyKeychainHome('https://home-legacy.example.test', 'account-legacy');
        clearLastRegisteredExpoPushToken();
        deviceStorage.readKeys.length = 0;
        clearActivityNotificationContextSpy.mockClear();

        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(PermissionStatus.DENIED));
        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(PermissionStatus.UNDETERMINED));
        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        expect(pushRequests).toEqual([]);
        expect(deviceStorage.readKeys).toHaveLength(0);
        expect(clearActivityNotificationContextSpy).toHaveBeenCalledTimes(2);
    });

    it('registers cleanly when granted, withdraws across current and saved Homes when permission flips to denied, and skips Keychain on subsequent denied cycles', async () => {
        const activeHome = await addHome('https://active-home.example.test', 'account-active');
        const savedHome = await addHome('https://saved-home.example.test', 'account-saved');
        await homes.setActiveServerId(activeHome.home.id, { scope: 'device' });

        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(PermissionStatus.GRANTED));
        vi.mocked(Notifications.getExpoPushTokenAsync).mockResolvedValue({ type: 'expo', data: pushToken });
        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        const posts = pushRequests.filter((entry) => entry.method === 'POST');
        expect(posts).toHaveLength(2);
        expect(posts).toEqual(expect.arrayContaining([
            {
                origin: 'https://active-home.example.test',
                method: 'POST',
                token: '',
                authorization: `Bearer ${activeHome.credentials.token}`,
                body: { token: pushToken, clientServerUrl: 'https://active-home.example.test' },
            },
            {
                origin: 'https://saved-home.example.test',
                method: 'POST',
                token: '',
                authorization: `Bearer ${savedHome.credentials.token}`,
                body: { token: pushToken, clientServerUrl: 'https://saved-home.example.test' },
            },
        ]));
        expect(loadRegisteredExpoPushTokenState()).toEqual({ current: pushToken, cleanupPending: null });

        // Permission flips to denied -> MUST clean up on BOTH current and saved Homes.
        pushRequests.length = 0;
        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(PermissionStatus.DENIED));
        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        const deletes = pushRequests.filter((entry) => entry.method === 'DELETE');
        expect(deletes).toHaveLength(2);
        expect(deletes).toEqual(expect.arrayContaining([
            {
                origin: 'https://active-home.example.test',
                method: 'DELETE',
                token: pushToken,
                authorization: `Bearer ${activeHome.credentials.token}`,
            },
            {
                origin: 'https://saved-home.example.test',
                method: 'DELETE',
                token: pushToken,
                authorization: `Bearer ${savedHome.credentials.token}`,
            },
        ]));
        expect(loadRegisteredExpoPushTokenState()).toEqual({ current: null, cleanupPending: null });

        // Once cleanup settled, the next denied reconciliation reads zero Keychain entries.
        pushRequests.length = 0;
        deviceStorage.readKeys.length = 0;
        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        expect(pushRequests).toEqual([]);
        expect(deviceStorage.readKeys).toHaveLength(0);
    });

    it('preserves revoked-token cleanup for old Keychain URL-hash state and legacy MMKV scalar push tokens across saved Homes', async () => {
        const primaryHome = await addColdHome('https://primary-home.example.test', 'account-primary');
        const legacyKeychainHome = await addColdLegacyKeychainHome('https://legacy-keychain.example.test', 'account-legacy');
        const legacyPushToken = 'ExponentPushToken[legacy-scalar-token]';
        seedLegacyScalarPushToken(legacyPushToken);
        expect(loadRegisteredExpoPushTokenState()).toEqual({ current: legacyPushToken, cleanupPending: null });
        deviceStorage.readKeys.length = 0;

        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(PermissionStatus.DENIED));
        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        expect(deviceStorage.readKeys).toContain(primaryHome.primaryKey);
        expect(deviceStorage.readKeys).toContain(legacyKeychainHome.legacyKey);
        const deletes = pushRequests.filter((entry) => entry.method === 'DELETE');
        expect(deletes).toHaveLength(2);
        expect(deletes).toEqual(expect.arrayContaining([
            {
                origin: 'https://primary-home.example.test',
                method: 'DELETE',
                token: legacyPushToken,
                authorization: `Bearer ${primaryHome.credentials.token}`,
            },
            {
                origin: 'https://legacy-keychain.example.test',
                method: 'DELETE',
                token: legacyPushToken,
                authorization: `Bearer ${legacyKeychainHome.credentials.token}`,
            },
        ]));
        expect(loadRegisteredExpoPushTokenState()).toEqual({ current: null, cleanupPending: null });
    });

    it('unregisters current and cleanupPending tokens concurrently across saved Homes and retains cleanup state on partial failure', async () => {
        const homeUrls = [1, 2, 3, 4].map((index) => `https://home-${index}.example.test`);
        for (let index = 0; index < homeUrls.length; index += 1) {
            await addHome(homeUrls[index]!, `account-${index + 1}`);
        }
        const priorToken = 'ExponentPushToken[prior-rotated-token]';

        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(PermissionStatus.DENIED));
        saveExpoPushTokenGeneration({ current: pushToken, cleanupPending: priorToken });
        deleteDelayMs = 40;

        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        const deletes = pushRequests.filter((entry) => entry.method === 'DELETE');
        expect(deletes).toHaveLength(homeUrls.length * 2);
        for (const origin of homeUrls) {
            expect(deletes).toContainEqual(expect.objectContaining({ origin, method: 'DELETE', token: pushToken }));
            expect(deletes).toContainEqual(expect.objectContaining({ origin, method: 'DELETE', token: priorToken }));
        }
        expect(loadRegisteredExpoPushTokenState()).toEqual({ current: null, cleanupPending: null });
        expect(maxConcurrentDeletes).toBeGreaterThanOrEqual(2);

        // Partial cleanup failure still attempts every Home and retains cleanup custody.
        pushRequests.length = 0;
        deleteDelayMs = 0;
        cleanupFailures.add(homeUrls[1]!);
        saveLastRegisteredExpoPushToken(pushToken);

        await registerPushTokenIfAvailable({ log: { log: () => {} } });

        const retryDeletes = pushRequests.filter((entry) => entry.method === 'DELETE');
        expect(retryDeletes.map((entry) => entry.origin).sort()).toEqual([...homeUrls].sort());
        expect(loadRegisteredExpoPushTokenState()).toEqual({ current: pushToken, cleanupPending: null });
    });
});
