import { afterEach, beforeEach, expect, vi } from 'vitest';
import React from 'react';
import 'fake-indexeddb/auto';
import type { Socket } from 'socket.io-client';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createArtifactListHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { RenderScreenResult } from '@/dev/testkit/render/renderScreen';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { SESSION_DRAFT_V2_ROUTE_LIST, SessionDraftListResponseV2Schema } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { ChangesCursorScope } from '@/sync/domains/state/persistence';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { FeedResponseSchema } from '@/sync/domains/social/feedTypes';
import type { InvalidateSync } from '@/utils/sessions/sync';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { installLocalStorageMock, installWebLockManagerMock, type LocalStorageMockHandle, type WebLockManagerMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';

export const ACCOUNT_ID = 'account-a';
export const ACCOUNT_TOKEN = 'hdr.eyJzdWIiOiJhY2NvdW50LWEifQ.sig';
export const AVAILABILITY_PLUGIN_ID = 'example.availability';

// Test-only narrow harness for the private canonical catch-up owner.
export type SyncAccountChangeCatchUpHarness = {
    credentials: AuthCredentials | null;
    serverID: string | null;
    changesCursor: string | null;
    getChangesCursorScope(): ChangesCursorScope | null;
    resumeViaChanges(options: { accountId: string; shouldContinue?: () => boolean }): Promise<unknown>;
    disconnectServer(): void;
};

export type SyncAccountChangeWakeSchedulingHarness = SyncAccountChangeCatchUpHarness & {
    resumeInFlight: Promise<void> | null;
    resumeViaChanges(options: { accountId: string; shouldContinue?: () => boolean }): Promise<unknown>;
    resumeSync(reason: 'app-foreground' | 'socket-reconnect' | 'changes-catch-up' | 'manual' | 'server-reachable'): Promise<void>;
    handleUpdate(update: unknown): Promise<void>;
};

// Sync imports persistence, which instantiates MMKV. Mock the device boundary.
const kvStore = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return kvStore.get(key);
        }
        set(key: string, value: string) {
            kvStore.set(key, value);
        }
        delete(key: string) {
            kvStore.delete(key);
        }
        getAllKeys() {
            return [...kvStore.keys()];
        }
        clearAll() {
            kvStore.clear();
        }
    }

    return { MMKV };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        AppState: {
            currentState: 'active',
            addEventListener: vi.fn(() => ({ remove: vi.fn() })),
        },
    });
});

// The SDK and HTTP leaves are the only replaced owners in the composed cases.
export const sockets: Socket[] = [];
let connectTestSockets = false;
let configureNextSocket: ((socket: Socket) => void) | undefined;
export function configureNextTestSocket(configure: ((socket: Socket) => void) | undefined): void {
    configureNextSocket = configure;
}
installDisconnectedServerSocketBoundary((socket) => {
    sockets.push(socket);
    if (connectTestSockets) configureConnectedServerSocketBoundary(socket);
    const configure = configureNextSocket;
    configureNextSocket = undefined;
    configure?.(socket);
});
const domainHttp = vi.hoisted(() => vi.fn<(params: { url: string; init?: RequestInit }) => Promise<Response>>());
const changesResponse = vi.hoisted(() => vi.fn());
// Holding the genuine profile HTTP response keeps the real change applier in flight.
const profileResponseGate = vi.hoisted(() => vi.fn<() => Promise<void>>());
export let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let authScreen: RenderScreenResult | undefined;
export let syncRuntime: typeof import('./syncEngine').sync | undefined;
let syncBridge: Awaited<ReturnType<typeof loadSyncSingletonForTests>> | undefined;

export async function loadTestSync(): Promise<void> {
    syncBridge = await loadSyncSingletonForTests();
    syncRuntime = (await import('./syncEngine')).sync;
}

await loadTestSync();

export async function restoreTestAccount(options: {
    connectedSocket?: boolean;
    requestOwnsReachabilityProbes?: true;
    mountAuth?: boolean;
    credentials?: AuthCredentials;
    accountMode?: 'plain' | 'e2ee';
    draftsEnabled?: boolean;
    serverIdentityId?: string;
    followingEnabled?: boolean;
    onRequest?: (path: string) => void;
    runtimeRequest?: (path: string, init?: RequestInit) => Response | undefined;
    physicalRequest?: (url: string, init?: RequestInit) => Promise<Response> | undefined;
} = {}): Promise<void> {
    connectTestSockets = options.connectedSocket === true;
    await loadTestSync();
    const { profileDefaults } = await import('./domains/profiles/profile');
    let bootstrapping = true;
    account = await restoreServerAccountForTest({
        serverUrl: 'http://localhost:53288',
        serverIdentityId: options.serverIdentityId,
        accountId: ACCOUNT_ID,
        credentials: options.credentials ?? { token: ACCOUNT_TOKEN },
        ...(options.requestOwnsReachabilityProbes ? { requestOwnsReachabilityProbes: true } : {}),
        request: (url, init) => options.physicalRequest?.(String(url), init) ?? sessionBoundary(url, init),
    });
    async function sessionBoundary(...args: Parameters<ReturnType<typeof createSessionReadBatchFetchBoundary>>) {
        return createSessionReadBatchFetchBoundary((url, init) => waitForNetworkResponseForTests((async () => {
            const path = new URL(String(url)).pathname;
            options.onRequest?.(path);
            if (!bootstrapping) {
                const response = options.runtimeRequest?.(path, init);
                if (response) return response;
            }
            if (path === '/health') return jsonResponse({});
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                features: { sessions: { drafts: { enabled: options.draftsEnabled === true },
                    ...(options.followingEnabled === undefined ? {} : { enabled: true, following: { enabled: options.followingEnabled } }) } },
            }));
            if (path === '/v1/account/encryption') return jsonResponse({ mode: options.accountMode ?? 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return jsonResponse(options.accountMode === 'e2ee'
                ? createAccountEncryptionCurrentnessFixtureForCredentials(options.credentials ?? { token: ACCOUNT_TOKEN })
                : createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return jsonResponse({ content: null, version: 0 });
            if (path === '/v1/account/profile') {
                await profileResponseGate();
                return jsonResponse({ ...profileDefaults, id: ACCOUNT_ID });
            }
            if (path === AUTHORING_MEMORY_ROUTE_V1) return jsonResponse(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return jsonResponse(options.accountMode === 'e2ee'
                ? { status: 'listed', coverage: 'complete', rows: [] } : createPlainProjectAccountRowListFixture());
            if (path === SESSION_DRAFT_V2_ROUTE_LIST) return jsonResponse(SessionDraftListResponseV2Schema.parse({ items: [] }));
            if (path === '/v2/sessions' || path === '/v2/sessions/active') return jsonResponse({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v1/artifacts') return createArtifactListHttpResponse(new URL(String(url)), []);
            if (path === '/v1/machines') return jsonResponse([]);
            if (path === '/v1/friends' || path === '/v1/friends/requests') return jsonResponse({ friends: [], requests: [] });
            if (path === '/v1/kv') return jsonResponse({ items: [] });
            if (path === '/v1/account/saved-secrets/resources') return jsonResponse(SharedSavedSecretListOutputV1Schema.parse({ resources: [] }));
            if (path === '/v1/account/saved-secrets/resources/materials') return jsonResponse({ resources: [] });
            if (path === '/v1/feed') return jsonResponse(FeedResponseSchema.parse({ items: [], hasMore: false }));
            if (bootstrapping && path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) return jsonResponse({ availabilityCursor: 0, snapshots: [] });
            if (bootstrapping && path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) return jsonResponse({ availabilityCursor: 0, pluginIds: [], intentReads: [], failedPluginIds: [] });
            // Account bootstrap continues after core readiness. Its independent
            // inventory reads need real empty protocol replies throughout the test.
            if (path === '/v2/session-organization' || path === '/v2/sessions/metadata-upgrades' || path === '/v1/account/pets') {
                return createEmptyAccountBootstrapHttpResponse(path, init)!;
            }
            if (path === '/v2/cursor') return jsonResponse({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') {
                const page = await changesResponse({ url: String(url), init });
                return jsonResponse({ changes: page?.changes ?? [], nextCursor: Number(page?.nextCursor ?? 0) });
            }
            return domainHttp({ url: String(url), init });
        })(), init?.signal))(...args);
    }
    const { storage } = await import('./domains/state/storage');
    await waitForHomeGovernance(() => {
        expect(storage.getState().isDataReady).toBe(true);
        expect(storage.getState().profile.id).toBe(ACCOUNT_ID);
    });
    const { sync } = await import('./syncEngine');
    const bootstrap = sync as unknown as {
        sessionsSync: Pick<InvalidateSync, 'awaitQueue'>;
        pluginAvailabilitySync: Pick<InvalidateSync, 'awaitQueue'>;
        resumeInFlight: Promise<void> | null;
        ensureSessionDraftRepositoryRuntimeReady(): Promise<void>;
    };
    await sync.awaitBootstrapForegroundAcquisition();
    // Core readiness deliberately precedes the independent background readers.
    // Finish their initial empty census before a case installs held domain replies.
    await bootstrap.ensureSessionDraftRepositoryRuntimeReady();
    await Promise.all([bootstrap.sessionsSync.awaitQueue(), bootstrap.pluginAvailabilitySync.awaitQueue()]);
    await bootstrap.resumeInFlight;
    if (options.connectedSocket) {
        const binding = sync.getAccountEncryptionObservationBinding(account.credentials);
        if (!binding) throw new Error('Expected connected Account observation');
        await binding.read();
    }
    bootstrapping = false;
    if (!options.mountAuth) return;
    const { AuthProvider } = await import('@/auth/context/AuthContext');
    const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
    authScreen = await renderScreen(React.createElement(AuthProvider, {
        initialCredentials: account.credentials, children: null,
    }));
}

export function jsonResponse(value: unknown): Response {
    return new Response(JSON.stringify(value), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

export async function prepareAccountChangeWakeSchedulingHarness(): Promise<SyncAccountChangeWakeSchedulingHarness> {
    // These cases start with an acquired Account snapshot. Let the real
    // missing-cursor repair finish before installing held change-page replies.
    domainHttp.mockImplementation(async ({ url, init }) =>
        createEmptyAccountBootstrapHttpResponse(new URL(url).pathname, init) ?? Response.json({}, { status: 404 }));
    await restoreTestAccount();
    const { sync } = await import('./syncEngine');
    const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
    await waitForHomeGovernance(() => expect(getActiveServerAccountScope()).not.toBeNull());
    const harness = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
    await harness.resumeViaChanges({ accountId: ACCOUNT_ID });
    expect(harness.changesCursor).toBe('0');
    changesResponse.mockClear();
    return harness;
}

export function accountChangeWake(id: string): Readonly<{
    id: string;
    seq: number;
    createdAt: number;
    body: { t: 'account-change' };
}> {
    return {
        id,
        seq: 9,
        createdAt: 9,
        body: { t: 'account-change' },
    };
}

export { changesResponse, domainHttp, kvStore, profileResponseGate };

let localStorage: LocalStorageMockHandle | null = null;
let webLocks: WebLockManagerMockHandle | null = null;

beforeEach(async () => {
    vi.resetModules();
    kvStore.clear();
    localStorage = installLocalStorageMock();
    webLocks = installWebLockManagerMock();
    sockets.length = 0;
    connectTestSockets = false;
    domainHttp.mockReset();
    domainHttp.mockImplementation(async () => Response.json({}, { status: 404 }));
    changesResponse.mockReset();
    profileResponseGate.mockReset();
    profileResponseGate.mockResolvedValue(undefined);
});

afterEach(async () => {
    await authScreen?.unmount();
    authScreen = undefined;
    // Retire the fixture's runtime before its HTTP/credential boundary.
    // Do not import a new Engine during cleanup of a failed import.
    syncRuntime?.disposeEmbedSession();
    syncRuntime?.disconnectServer();
    const { abortServerFetches } = await import('./http/client');
    abortServerFetches();
    await account?.dispose();
    account = undefined;
    // A reset while a background reader is still importing can strand the
    // next Engine import in a half-retired module graph.
    await vi.dynamicImportSettled();
    syncBridge?.dispose();
    syncBridge = undefined;
    syncRuntime = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage?.restore();
    localStorage = null;
    webLocks?.restore();
    webLocks = null;
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

export function availabilityMaterializationsResponse(): Response {
    return jsonResponse({
        availabilityCursor: 9,
        snapshots: [],
    });
}

export function availabilityIntentDiscoveryResponse(): Response {
    return jsonResponse({
        availabilityCursor: 9,
        pluginIds: [AVAILABILITY_PLUGIN_ID],
        intentReads: [{ pluginId: AVAILABILITY_PLUGIN_ID, response: availabilityIntentValue(AVAILABILITY_PLUGIN_ID) }],
        failedPluginIds: [],
    });
}

export function availabilityIntentValue(pluginId: string) {
    return {
        availabilityCursor: 9,
        packageAssets: [],
        hostingCapability: { enabled: false },
        intent: {
            pluginId,
            desiredVersion: '1.2.3',
            enabled: true,
            offlineUiHosting: 'disabled',
            writableCollections: [],
            revision: '1',
        },
        release: null,
        uiArtifacts: [],
    };
}

export function currentAccountStoredContentCompatibilityFeaturesResponse(): Response {
    return jsonResponse({
        features: {},
        capabilities: {
            accountStoredContentCompatibility: {
                v: 1,
                minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            },
        },
    });
}
