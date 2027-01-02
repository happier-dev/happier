// Initialize the storage owner before importing its Session domain consumers.
import { storage } from './domains/state/storageStore';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import * as React from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { encodeV2SessionListCursorV2} from '@happier-dev/protocol/sessions/control/contract';
import { projectLegacySessionAccessCapabilitiesV1} from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionAwarenessListResultV1Schema } from '@happier-dev/protocol/sessions/awareness/action';
import { SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createCompactSessionListFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createEmptyActionAutomationIndexHttpResponse } from '@/dev/testkit/fixtures/actionAutomationIndex';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Encryption } from '@/sync/encryption/encryption';
import { encodeBase64 } from '@/encryption/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import 'fake-indexeddb/auto';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';
import { SessionSystemRecordStoredSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { SessionBoardLayoutV1StoredSchema } from '@happier-dev/protocol/sessions/board/layout';
import { SessionCurrentProjectionRecordV1Schema, SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { PluginAccountDataEraseServerOutputV1Schema } from '@happier-dev/protocol/plugins/data/accountEraseV1';
import { V2SessionByIdNotFoundSchema, V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { parseToken } from '@/utils/auth/parseToken';
import { openSessionSystemRecord } from './domains/sessionSystemRecords/codec';
import { createPlainSessionCurrentProjectionRecordFixture, createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainAccountEncryptionCurrentnessFixture, createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { buildRenderableFromRowAndCache } from './engine/sessions/sessionSnapshot';
import { resolveSessionListDocumentAdmissionScopes } from './domains/session/sessionDocumentAdmission';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { SharedSavedSecretCreateInputV1Schema, SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { readSessionFullPublicationUpdatedAt } from '@/sync/domains/session/sessionRuntimeObservation';
import { hasAuthoritativeSessionRouteData, isHydratedSessionCurrentForListState } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';

installDisconnectedServerSocketBoundary();

// Static storage/runtime imports need the canonical Socket boundary during collection.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// Sync imports persistence, which instantiates MMKV. Mock it for deterministic tests.
const kvStore = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return kvStore.get(key);
        }
        getAllKeys() {
            return [...kvStore.keys()];
        }
        set(key: string, value: string) {
            kvStore.set(key, value);
        }
        delete(key: string) {
            kvStore.delete(key);
        }
        clearAll() {
            kvStore.clear();
        }
    }

    return { MMKV };
});

const appStateAddListener = vi.hoisted(() => vi.fn(() => ({ remove: vi.fn() })));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
            Platform: { OS: 'web' },
            AppState: { addEventListener: appStateAddListener },
        }
    );
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const requestMock = vi.hoisted(() => vi.fn());
const runtimeFetchMock = vi.hoisted(() => vi.fn());

// The callbacks describe external per-Session facts. The canonical adapter
// serves those same facts through either the single or current batch HTTP wire.
const sessionHttpBoundary = createCompactSessionListFetchBoundary(
    async (url, init) => new URL(String(url)).pathname === '/v2/sessions/read-batch'
        ? undefined
        : runtimeFetchMock(String(url), init),
);

import { createDeferred, renderHook, renderScreen } from '@/dev/testkit';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { setActiveServerId, upsertServerProfile } from './domains/server/serverProfiles';
import { getActiveServerSnapshot } from './domains/server/serverRuntime';
import { loadSessionMaterializedMaxSeqById } from './domains/state/persistence';
import type { AccountSettingsScope } from './domains/settings/scope/accountSettingsScope';
import type { Session } from './domains/state/storageTypes';
import { createReducer } from "@happier-dev/session-core/reducer";
import type { Message } from "@happier-dev/session-core/messages";
import { readStoredSessionMessages } from '@happier-dev/session-core/messages';
import { createNotAuthenticatedError } from '@/sync/runtime/connectivity/authErrors';
import { countTransportRequests } from '@/dev/testkit/performance/counts';
import {
    markSessionSurfaceHidden,
    markSessionSurfaceVisible,
    resetSessionSurfaceVisibilityForTests,
} from './domains/session/sessionSurfaceVisibility';

const initialStorageState = storage.getState();

function createSession(params: { sessionId: string; serverId?: string }): Session {
    const now = Date.now();
    return {
        id: params.sessionId,
        // Every row the store actually holds is addressed to the Home it came from
        // (`syncSessions` writes `serverId`); an unscoped fixture row is a shape the
        // runtime never produces and it refuses the message-route fast path.
        serverId: params.serverId ?? String(getActiveServerSnapshot().serverId ?? '').trim(),
        seq: 0,
        encryptionMode: 'e2ee',
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    };
}

/** The Session reads a case caused; the Account's metadata-upgrade census runs on its own. */
function sessionReads(): unknown[] {
    return requestMock.mock.calls.map(([path]) => path).filter(path => path !== '/v2/sessions/metadata-upgrades');
}

function tokenForSub(sub: string): string {
    const payload = globalThis.btoa(JSON.stringify({ sub }))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '');
    return `e30.${payload}.signature`;
}

async function waitForAssertion(assertion: () => void): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 50; attempt += 1) {
        try {
            assertion();
            return;
        } catch (error) {
            lastError = error;
            await new Promise<void>((resolve) => setTimeout(resolve, 10));
        }
    }
    throw lastError;
}

function expectRuntimeFetchWithBearer(url: string, token: string): void {
    const call = runtimeFetchMock.mock.calls.find(([requestedUrl]) => requestedUrl === url);
    expect(call).toBeDefined();
    const init = call?.[1] as RequestInit | undefined;
    expect(init).toEqual(expect.objectContaining({ method: 'GET' }));
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
}

async function applySelectedHomeForSessionListTest(
    credentials?: import('@/auth/storage/tokenStorage').AuthCredentials,
    configureSocket?: Parameters<typeof restoreServerAccountForTest>[0]['configureSocket'],
): Promise<void> {
    const { disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    const selected = getActiveServerSnapshot();
    const appliedCredentials = credentials ?? { token: tokenForSub('account-a') };
    if (configureSocket) {
        const originalFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (path === '/health') return Response.json({});
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, () => null);
            const response = await originalFetch(url, init);
            return response?.status === 404 ? createEmptyAccountBootstrapHttpResponse(path, init) ?? response : response;
        });
    }
    await TokenStorage.setCredentialsForServerUrl(selected.serverUrl, { serverId: selected.serverId }, appliedCredentials);
    const connection = await restoreServerAccountForTest({
        serverUrl: selected.serverUrl,
        credentials: appliedCredentials,
        request: sessionHttpBoundary,
        configureSocket: configureSocket ? (socket, serverUrl) => {
            configureSocket(socket, serverUrl);
            configureConnectedServerSocketBoundary(socket);
        } : undefined,
    });
    // Current restore harness uses real secure credential storage.
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(sessionHttpBoundary);
    onTestFinished(connection.dispose);
    const { sync } = await import('./sync');
    // Bootstrap starts its Session queue only after core/Profile settlement.
    // Join that phase before draining inventory, or its later reads can consume
    // a route's held response and replace state installed by the case.
    const settingsQueue = Reflect.get(sync, 'settingsSync') as import('@/utils/sessions/sync').InvalidateSync;
    const profileQueue = Reflect.get(sync, 'profileSync') as import('@/utils/sessions/sync').InvalidateSync;
    const sessionsQueue = Reflect.get(sync, 'sessionsSync') as import('@/utils/sessions/sync').InvalidateSync;
    await profileQueue.awaitQueue();
    await settingsQueue.awaitQueue();
    await waitForAssertion(() => expect(storage.getState().isDataReady).toBe(true));
    await sync.refreshSessions();
    await sessionsQueue.awaitQueue();
    requestMock.mockClear();
    runtimeFetchMock.mockClear();
}

async function createEncryptedSessionFixture(sessionId: string) {
    const secret = new Uint8Array(32).fill(7);
    const dataKey = new Uint8Array(32).fill(8);
    const encryption = await Encryption.create(secret);
    const writer = await Encryption.create(secret);
    await writer.initializeSessions(new Map([[sessionId, dataKey]]));
    const cipher = writer.getSessionEncryption(sessionId)!;
    const metadataValue = { path: '/repo', host: 'host' };
    const agentStateValue = { controlledByUser: true, requests: {}, completedRequests: {} };
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey, recipientPublicKey: encryption.contentDataKey,
        randomBytes: (length) => new Uint8Array(length).fill(3),
    }), 'base64');
    return {
        encryption, dataKey, credentials: { token: tokenForSub('account-a'), secret: encodeBase64(secret, 'base64url') },
        row: {
            id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
            encryptionMode: 'e2ee' as const, dataEncryptionKey,
            metadataVersion: 1, metadata: await cipher.encryptRaw(metadataValue),
            agentStateVersion: 1, agentState: await cipher.encryptRaw(agentStateValue), share: null,
        },
    };
}

async function applyEncryptedHomeForSessionListTest(credentials: import('@/auth/storage/tokenStorage').AuthCredentials): Promise<void> {
    const originalFetch = runtimeFetchMock.getMockImplementation()!;
    const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) });
    runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
        if (path === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') return Response.json({ content: null, version: 0 });
        return originalFetch(url, init);
    });
    await applySelectedHomeForSessionListTest(credentials);
}

describe('sync.ensureSessionVisibleForMessageRoute', () => {
    it('preserves the metadata privacy refusal when opening a readable Session in Side Chat', async () => {
        const sessionId = 'side-chat-metadata-privacy-refusal';
        const row = createPlainSessionWithDisplayRecordFixture({ id: sessionId });
        let metadataWriteRefused = false;
        requestMock.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path.split('?')[0] !== `/v2/sessions/${sessionId}`) return undefined;
            if (init?.method !== 'PATCH') return Response.json({ session: row });
            metadataWriteRefused = true;
            return Response.json({ error: 'Session metadata privacy upgrade required', code: 'metadata_privacy_upgrade_required' }, { status: 409 });
        });
        const { sync } = await import('./sync');
        const { claimSideChatCurrentUiRoute } = await import('@/components/appShell/currentUiContext/sideChatCurrentUiRoute');
        const { createSideChatPresentation } = await import('@/components/sessions/sideChat/sideChatPresentation');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected authenticated Home scope');
        const address = { serverId: lifetime.scope.serverId, sessionId };
        const presentation = createSideChatPresentation(address.serverId, true);

        await expect(presentation.openExisting(address, undefined, {
            isCurrent: lifetime.isCurrent,
            resolve: async () => {
                await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false }))
                    .resolves.toMatchObject({ kind: 'available' });
                return null;
            },
            claim: target => claimSideChatCurrentUiRoute({ ...lifetime.scope, ...target }),
        })).resolves.toEqual({ status: 'unavailable', reason: 'metadata_privacy_upgrade_required' });
        expect(metadataWriteRefused).toBe(true);
        expect(presentation.read()).toEqual([]);
    });

    it('reclaims a Side Chat without writing its stale local record pin back to the Session', async () => {
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const { claimSideChatCurrentUiRoute } = await import('@/components/appShell/currentUiContext/sideChatCurrentUiRoute');
        const { createSideChatPresentation } = await import('@/components/sessions/sideChat/sideChatPresentation');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
        const { sync } = await import('./sync');
        const sessionId = 'occupied-side-chat';
        const firstPin = { kind: 'design-work' as const, id: 'previous-design' };
        const currentPin = { kind: 'design-work' as const, id: 'current-design' };
        const chosenPin = { kind: 'design-work' as const, id: 'chosen-design' };
        const home = createSessionMetadataHttpBoundary(() => ({}));
        const seed = (recordPin: typeof firstPin, metadataVersion: number) => home.replaceSession(sessionId,
            createPlainSessionWithDisplayRecordFixture({
                id: sessionId, metadataVersion,
                metadata: { path: '/repo', host: 'host', sideChatUiRouteV1: { rendererId: 'other-window', recordPin } },
            }));
        requestMock.mockImplementation(async (path: string, init?: RequestInit) =>
            home.handle(new URL(path, getActiveServerSnapshot().serverUrl), init));
        await applySelectedHomeForSessionListTest(undefined, socket => {
            if (typeof socket.auth === 'object' && socket.auth.clientPurpose === 'sync') socket.id = 'this-window';
        });
        seed(firstPin, 1);

        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const address = { serverId: lifetime.scope.serverId, sessionId };
        const presentation = createSideChatPresentation(address.serverId, true);
        const loadSession = () => sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false });
        const savedPin = () => readSessionOwnerMetadataView(storage.getState().sessions[sessionId]!)?.sideChatUiRouteV1?.recordPin;
        const open = () => presentation.openExisting(address, undefined, {
            isCurrent: lifetime.isCurrent,
            resolve: async () => {
                await expect(loadSession()).resolves.toMatchObject({ kind: 'available' });
                return null;
            },
            claim: target => claimSideChatCurrentUiRoute({ ...lifetime.scope, ...target }),
            readSavedRecord: savedPin,
        });
        await expect(open()).resolves.toEqual({ status: 'unavailable', reason: 'route_claim_refused' });
        expect(presentation.read()[0]?.recordRef).toEqual(firstPin);

        seed(currentPin, 2);
        await loadSession();
        expect(savedPin()).toEqual(currentPin);
        const rememberedPin = presentation.read()[0]?.recordRef;
        await expect(claimSideChatCurrentUiRoute({
            ...lifetime.scope, ...address, reclaim: true, recordPin: rememberedPin,
        })).resolves.toEqual({ status: 'applied' });
        await loadSession();
        expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId]!)?.sideChatUiRouteV1)
            .toEqual({ rendererId: 'this-window', recordPin: currentPin });

        await expect(claimSideChatCurrentUiRoute({
            ...lifetime.scope, ...address, recordPin: chosenPin,
        })).resolves.toEqual({ status: 'applied' });
        await loadSession();
        expect(savedPin()).toEqual(chosenPin);
    });

    it.each(['plain', 'e2ee'] as const)('shares a mounted %s transcript acquisition with live admission and reopens without a snapshot', async (mode) => {
        const { createSocketIoBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
        const { RPC_ERROR_CODES } = await import('@happier-dev/protocol/rpc');
        const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
        const acknowledgements = createSocketIoBoundaryStub().socket.emitWithAck;
        const sessionId = 'live-admission-open';
        const encrypted = mode === 'e2ee' ? await createEncryptedSessionFixture(sessionId) : null;
        if (encrypted) {
            const originalFetch = runtimeFetchMock.getMockImplementation()!;
            runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) }));
                if (path === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') return Response.json({ content: null, version: 0 });
                return originalFetch(url, init);
            });
        }
        await applySelectedHomeForSessionListTest(encrypted?.credentials, (socket) => {
            socket.emitWithAck = vi.fn(async (event: string, payload?: unknown) => event === SOCKET_RPC_EVENTS.CALL
                ? { ok: false, error: 'Session runner is unavailable', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }
                : acknowledgements(event, payload));
        });
        const serverId = getActiveServerSnapshot().serverId!;
        const plainRow = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 1 });
        const row = encrypted ? { ...plainRow, ...encrypted.row } : plainRow;
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) return Response.json({ session: row });
            if (path === `/v1/sessions/${sessionId}/turns`) return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 1, turns: [] }));
            if (path.startsWith(`/v1/sessions/${sessionId}/messages`)) return Response.json({
                messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
            return undefined;
        });
        const transport = countTransportRequests(sessionHttpBoundary, (input, init) =>
            `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(transport.request);
        onTestFinished(() => { setRuntimeFetch(sessionHttpBoundary); markSessionSurfaceHidden(sessionId, serverId); });
        const { sync } = await import('./sync');
        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        const open = async () => {
            const hook = await renderHook(() => {
                React.useEffect(() => {
                    markSessionSurfaceVisible(sessionId, serverId);
                    return () => markSessionSurfaceHidden(sessionId, serverId);
                }, []);
                return useHydrateSessionForRoute(sessionId, 'live-admission-test', { serverId });
            });
            await waitForAssertion(() => expect(hook.getCurrent().kind).toBe('available'));
            await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, includeTurnsProjection: true,
                hydrateMessages: true, awaitMessageHydration: true });
            const { sessionExecutionRunList } = await import('@/sync/ops/sessionExecutionRuns');
            // SessionView and the SCM comparison's launchability independently
            // inspect historical runs; neither creates new snapshot demand.
            await sessionExecutionRunList(sessionId, {}, { serverId });
            await sessionExecutionRunList(sessionId, {}, { serverId });
            // Mounted Actions prepare their declared exact Session target;
            // identity resolution consumes the same admitted hydration.
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const prepared = await createFrontDoorActionExecute().prepare('session.open', {
                sessionId: { selector: 'self', of: sessionId },
            }, { serverId });
            expect(prepared.kind).toBe('ready');
            await hook.rerender();
            return hook;
        };
        const first = await open();
        const firstReads = transport.read()['POST /v2/sessions/read-batch'] ?? 0;
        await first.unmount();
        transport.reset();
        const reopened = await open();
        const reopenReads = transport.read()['POST /v2/sessions/read-batch'] ?? 0;
        await reopened.unmount();
        expect({ firstReads, reopenReads }).toEqual({ firstReads: 1, reopenReads: 0 });
    });

    it('FLOWBUDGET reads no unopened bodies, one body on open, and none on return', async () => {
        const sessionId = 'flowbudget-open';
        const row = createPlainSessionWithDisplayRecordFixture({ id: sessionId, seq: 1 });
        const withAutomationIndex: typeof sessionHttpBoundary = async (input, init) =>
            createEmptyActionAutomationIndexHttpResponse(new URL(String(input)).pathname)
            ?? await sessionHttpBoundary(input, init);
        const transport = countTransportRequests(withAutomationIndex, (input, init) =>
            `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(transport.request);
        onTestFinished(() => setRuntimeFetch(sessionHttpBoundary));
        requestMock.mockImplementation(async (path: string) => {
            if (path === `/v2/sessions/${sessionId}`) return Response.json({ session: row });
            if (path.startsWith(`/v1/sessions/${sessionId}/messages`)) return Response.json({
                messages: [{ id: 'flowbudget-message', seq: 1, localId: null, sidechainId: null,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Measured transcript' } } },
                    createdAt: 1, updatedAt: 1 }], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
            return undefined;
        });
        const { sync } = await import('./sync');
        const open = () => sync.ensureSessionVisibleForMessageRoute(sessionId, {
            hydrateMessages: true, awaitMessageHydration: true,
        });
        expect(transport.read()[`GET /v1/sessions/${sessionId}/messages`] ?? 0).toBe(0);
        await expect(open()).resolves.toMatchObject({ kind: 'available' });
        expect(readStoredSessionMessages(storage.getState(), sessionId)).toEqual([
            expect.objectContaining({ realID: 'flowbudget-message', kind: 'user-text', text: 'Measured transcript' }),
        ]);
        console.info('FLOWBUDGET_OPEN_COLD', JSON.stringify(transport.read()));
        // One demanded Session snapshot and one transcript page each cross HTTP once.
        expect(transport.read()['POST /v2/sessions/read-batch']).toBe(1);
        expect(transport.read()[`GET /v1/sessions/${sessionId}/messages`]).toBe(1);
        const retained = readStoredSessionMessages(storage.getState(), sessionId)[0];
        // History navigates to the ordinary Session route. Its hydration can
        // finish before SessionView mounts and announces visibility.
        const serverId = getActiveServerSnapshot().serverId;
        markSessionSurfaceVisible(sessionId, serverId);
        onTestFinished(() => markSessionSurfaceHidden(sessionId, serverId));
        sync.onSessionVisible(sessionId);
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const { warmUiActionAutomationIndexV1 } = await import('./ops/actions/actionAutomations');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected authenticated Home scope');
        // Settle the Home's independent index before measuring the return.
        await warmUiActionAutomationIndexV1(scope);
        // Await the actual loader rather than guessing its completion from elapsed time.
        const queues = Reflect.get(sync, 'messagesSync') as ReadonlyMap<string, { awaitQueue(): Promise<void> }>;
        await act(async () => { await queues.get(sessionId)?.awaitQueue(); });
        expect(transport.read()[`GET /v1/sessions/${sessionId}/messages`]).toBe(1);
        await act(async () => { markSessionSurfaceHidden(sessionId, serverId); });
        transport.reset();
        await expect(open()).resolves.toMatchObject({ kind: 'available' });
        markSessionSurfaceVisible(sessionId, serverId);
        sync.onSessionVisible(sessionId);
        await act(async () => { await queues.get(sessionId)?.awaitQueue(); });
        expect(readStoredSessionMessages(storage.getState(), sessionId)[0]).toBe(retained);
        console.info('FLOWBUDGET_OPEN_WARM', JSON.stringify(transport.read()));
        expect(transport.read()).toEqual({});
    });

    it.each(['pending', 'retained'] as const)('opens an encrypted scheduled reply after a %s details-only read', async (detailsState) => {
        const sessionId = `scheduled-reply-${detailsState}`;
        const fixture = await createEncryptedSessionFixture(sessionId);
        await applyEncryptedHomeForSessionListTest(fixture.credentials);
        const { sync } = await import('./sync');
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const writer = fixture.encryption;
        await writer.initializeSessions(new Map([[sessionId, fixture.dataKey]]));
        const answer = 'Scheduled work is complete';
        const encrypted = await writer.getSessionEncryption(sessionId)!.encryptRaw({
            role: 'agent', content: { type: 'output', data: {
                type: 'assistant', uuid: 'scheduled-answer',
                message: { role: 'assistant', content: [{ type: 'text', text: answer }] },
            } },
        });
        const row = { ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 3 }), ...fixture.row };
        const detailsRequested = createDeferred<void>();
        const releaseDetails = createDeferred<void>();
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) {
                detailsRequested.resolve();
                await releaseDetails.promise;
                return Response.json({ session: row });
            }
            if (path === `/v1/sessions/${sessionId}/turns`) {
                return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: row.updatedAt, turns: [] }));
            }
            if (path.startsWith(`/v1/sessions/${sessionId}/messages`)) {
                return Response.json({ messages: [{
                    id: 'scheduled-answer', localId: null, sidechainId: null, seq: 3,
                    content: { t: 'encrypted', c: encrypted }, createdAt: 2, updatedAt: 2,
                }], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
            }
            return undefined;
        });
        const serverId = getActiveServerSnapshot().serverId;
        const details = sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId, includeTurnsProjection: true, hydrateMessages: false,
        });
        onTestFinished(() => { releaseDetails.resolve(); });
        await detailsRequested.promise;
        if (detailsState === 'retained') {
            releaseDetails.resolve();
            await expect(details).resolves.toMatchObject({ kind: 'available' });
        }
        const open = sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, includeTurnsProjection: true });
        releaseDetails.resolve();
        await expect(details).resolves.toMatchObject({ kind: 'available' });
        await expect(open).resolves.toMatchObject({ kind: 'available' });
        const queues = Reflect.get(sync, 'messagesSync') as ReadonlyMap<string, { awaitQueue(): Promise<void> }>;
        await queues.get(sessionId)?.awaitQueue();
        expect(readStoredSessionMessages(storage.getState(), sessionId)).toEqual([
            expect.objectContaining({ kind: 'agent-text', text: answer }),
        ]);
    });

    it.each(['title-first', 'title-settles-after-route'] as const)('reveals a deep-linked Session without re-reading it after its title read and route read (%s)', async (order) => {
        const sessionId = `deeplink-reveal-${order}`;
        const titleResponse = createDeferred<void>();
        let sessionReads = 0;
        const row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 1 });
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const transport = countTransportRequests(sessionHttpBoundary, (input, init) =>
            `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(transport.request);
        onTestFinished(() => setRuntimeFetch(sessionHttpBoundary));
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) {
                // The chrome's read is issued first; on a busy cold open its response settles last.
                if (++sessionReads === 1 && order === 'title-settles-after-route') await titleResponse.promise;
                return Response.json({ session: row });
            }
            if (path === `/v1/sessions/${sessionId}/turns`) return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 1, turns: [] }));
            if (path.startsWith(`/v1/sessions/${sessionId}/messages`)) return Response.json({
                messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
            return undefined;
        });
        const { sync } = await import('./sync');
        const { retainVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const serverId = getActiveServerSnapshot().serverId;
        // A cold deep link: a chrome surface names the Session first (list-display demand) ...
        const release = retainVisibleSessionListSurfaces([{ serverId, sessionId }], 'list-display');
        onTestFinished(release);
        const titleRead = sync.hydrateSessionListRows([{ serverId, sessionId }], { contentDemand: 'list-display' });
        if (order === 'title-first') await titleRead;
        else await waitForAssertion(() => expect(sessionReads).toBe(1));
        const titleReads = transport.read()['POST /v2/sessions/read-batch'] ?? 0;
        // ... then the route owner reads the Session it opens and the mounted view reveals it.
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false, includeTurnsProjection: true }))
            .resolves.toMatchObject({ kind: 'available' });
        titleResponse.resolve();
        await titleRead;
        const routeReads = (transport.read()['POST /v2/sessions/read-batch'] ?? 0) - titleReads;
        markSessionSurfaceVisible(sessionId, serverId);
        onTestFinished(() => markSessionSurfaceHidden(sessionId, serverId));
        sync.onSessionVisible(sessionId);
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        const revealReads = (transport.read()['POST /v2/sessions/read-batch'] ?? 0) - titleReads - routeReads;
        expect({ titleReads, routeReads, revealReads }).toEqual({ titleReads: 1, routeReads: 1, revealReads: 0 });
    });

    it.each([['plain', 'route-only'], ['plain', 'list-page-after-route'], ['e2ee', 'route-only'], ['e2ee', 'list-page-after-route']] as const)(
        'lets a mounted %s Session record observer borrow the route read instead of reading the Session again (%s)', async (mode, order) => {
        const sessionId = `deeplink-record-observer-${mode}-${order}`;
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const { sync } = await import('./sync');
        const selected = getActiveServerSnapshot();
        const serverId = selected.serverId!;
        const encrypted = await createEncryptedSessionFixture(sessionId);
        const credentials = mode === 'plain' ? { token: tokenForSub('account-a') } : encrypted.credentials;
        const currentness = mode === 'plain' ? createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 0 })
            : createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) });
        const plain = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 1 });
        const row = mode === 'plain' ? plain : { ...encrypted.row, effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: createSessionAccessFixture().capabilities } };
        if (mode === 'e2ee') {
            // The deep link opens on an end-to-end encrypted Account, like the cold-open fixture.
            Reflect.set(sync, 'credentials', credentials);
            Reflect.set(sync, 'encryption', encrypted.encryption);
        }
        const transport = countTransportRequests(sessionHttpBoundary, (input, init) =>
            `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
        const originalFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            new URL(url).pathname === '/v1/account/encryption/currentness' ? Response.json(currentness) : originalFetch(url, init));
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(transport.request);
        onTestFinished(() => setRuntimeFetch(sessionHttpBoundary));
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) return Response.json({ session: row });
            if (path === `/v1/sessions/${sessionId}/turns`) return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 1, turns: [] }));
            if (path.startsWith(`/v1/sessions/${sessionId}/messages`)) return Response.json({
                messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
            return undefined;
        });
        // The route owner reads the deep-linked Session it opens ...
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false, includeTurnsProjection: true }))
            .resolves.toMatchObject({ kind: 'available' });
        const routeReads = transport.read()['POST /v2/sessions/read-batch'] ?? 0;
        if (order === 'list-page-after-route') {
            // ... the Session list's first page lands with the same server state for this row ...
            storage.getState().applyServerScopedSessionListRows(serverId,
                [buildRenderableFromRowAndCache(createCompactSessionListRowFixture(V2SessionRecordSchema.parse(row)), credentials, currentness,
                    undefined, storage.getState().sessions[sessionId], undefined,
                    resolveSessionListDocumentAdmissionScopes(serverId, credentials, currentness))],
                { source: 'ordinary', mode: 'append' });
        }
        // ... then a mounted surface binds its Session records through the same exact-Session owner.
        await expect(sync.withSessionSystemRecordRuntime({ serverId, sessionId }, async runtime => runtime.session.id))
            .resolves.toEqual({ status: 'ok', value: sessionId });
        const observerReads = (transport.read()['POST /v2/sessions/read-batch'] ?? 0) - routeReads;
        expect({ routeReads, observerReads }).toEqual({ routeReads: 1, observerReads: 0 });
    });

    it.each(['plain', 'e2ee'] as const)('presents a freshly created %s Session regardless of list order or stored witness', async (mode) => {
        const { sync } = await import('./sync');
        for (const order of ['list-first', 'detail-first'] as const) {
            for (const storedWitness of [false, true]) {
                const sessionId = `staleresp-${mode}-${order}-${storedWitness}`;
                const encrypted = await createEncryptedSessionFixture(sessionId);
                const credentials = mode === 'plain' ? { token: tokenForSub('account-a') } : encrypted.credentials;
                const currentness = mode === 'plain' ? createPlainAccountEncryptionCurrentnessFixture()
                    : createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) });
                const plain = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, updatedAt: 20 });
                let row = mode === 'plain' ? plain : { ...plain, encryptionMode: 'e2ee' as const,
                    dataEncryptionKey: encrypted.row.dataEncryptionKey,
                    metadata: await (async () => {
                        const writer = await Encryption.create(new Uint8Array(32).fill(7));
                        await writer.initializeSessions(new Map([[sessionId, encrypted.dataKey]]));
                        return writer.getSessionEncryption(sessionId)!.encryptRaw(JSON.parse(plain.metadata));
                    })(),
                    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        material: resolveAccountScopedCryptoMaterialFromCredentials(credentials),
                        ownerMetadata: plain.ownerMetadata!.t === 'plain' ? plain.ownerMetadata!.v : { v: 1 },
                        randomBytes: length => new Uint8Array(length).fill(3),
                    }),
                };
                Reflect.set(sync, 'credentials', credentials);
                Reflect.set(sync, 'encryption', encrypted.encryption);
                const serverId = getActiveServerSnapshot().serverId!;
                const publishList = (updatedAt = row.updatedAt) => storage.getState().applyServerScopedSessionListRows(serverId,
                    [buildRenderableFromRowAndCache(createCompactSessionListRowFixture({ ...row, updatedAt }), credentials, currentness,
                        undefined, storage.getState().sessions[sessionId], undefined,
                        resolveSessionListDocumentAdmissionScopes(serverId, credentials, currentness))],
                    { source: 'ordinary', mode: 'append' });
                const originalFetch = runtimeFetchMock.getMockImplementation()!;
                runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
                    new URL(url).pathname === '/v1/account/encryption/currentness' ? Response.json(currentness) : originalFetch(url, init));
                requestMock.mockImplementation(async (path: string) => path === `/v2/sessions/${sessionId}`
                    ? Response.json({ session: row }) : undefined);
                if (storedWitness) await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false }))
                    .resolves.toMatchObject({ kind: 'available' });
                requestMock.mockClear();
                if (order === 'list-first') publishList();
                const result = await sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false });
                if (order === 'detail-first') publishList();
                expect(result, `${mode}/${order}/witness=${storedWitness}`).toMatchObject({ kind: 'available' });
                expect(hasAuthoritativeSessionRouteData(storage.getState().sessions[sessionId], {
                    hasSessionEncryption: mode === 'e2ee',
                })).toBe(true);
                if (order === 'list-first' && !storedWitness) {
                    publishList(row.updatedAt + 1);
                    await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false }))
                        .resolves.toMatchObject({ kind: 'available' });
                    row = { ...row, updatedAt: row.updatedAt + 1 };
                    await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false }))
                        .resolves.toMatchObject({ kind: 'available' });
                }
            }
        }
    });

    it('keeps a newly created Session route available while its first turn advances the compact list', async () => {
        const { sync } = await import('./sync');
        const sessionId = 'spawned-first-turn-list-advance';
        const row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, updatedAt: 20, seq: 1 });
        const credentials = { token: tokenForSub('account-a') };
        const currentness = createPlainAccountEncryptionCurrentnessFixture();
        Reflect.set(sync, 'credentials', credentials);
        const serverId = getActiveServerSnapshot().serverId!;
        const requested = createDeferred<void>();
        const response = createDeferred<void>();
        requestMock.mockImplementation(async (path: string) => {
            if (path !== `/v2/sessions/${sessionId}`) return undefined;
            requested.resolve();
            await response.promise;
            return Response.json({ session: row });
        });
        const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false });
        await requested.promise;
        storage.getState().applyServerScopedSessionListRows(serverId,
            [buildRenderableFromRowAndCache(createCompactSessionListRowFixture({ ...row, updatedAt: 21, seq: 2 }), credentials,
                currentness, undefined, undefined, undefined,
                resolveSessionListDocumentAdmissionScopes(serverId, credentials, currentness))],
            { source: 'ordinary', mode: 'append' });
        expect(readSessionFullPublicationUpdatedAt({ id: sessionId, serverId })).toBe(0);
        response.resolve();
        await expect(hydration).resolves.toMatchObject({ kind: 'available', sessionId });
        expect(hasAuthoritativeSessionRouteData(storage.getState().sessions[sessionId])).toBe(true);
    });

    it('keeps a created Session route available after a socket lifecycle publication advances its shell', async () => {
        const { sync } = await import('./sync');
        const sessionId = 'spawned-socket-lifecycle-advance';
        const row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, updatedAt: 20, seq: 1 });
        requestMock.mockImplementation(async (path: string) => path === `/v2/sessions/${sessionId}`
            ? Response.json({ session: row }) : undefined);
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false }))
            .resolves.toMatchObject({ kind: 'available' });
        const requested = createDeferred<void>();
        const response = createDeferred<void>();
        requestMock.mockImplementation(async (path: string) => {
            if (path !== `/v2/sessions/${sessionId}`) return undefined;
            requested.resolve();
            await response.promise;
            return Response.json({ session: row });
        });
        const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false });
        await requested.promise;
        const socketOwner = sync as unknown as { handleUpdate(update: unknown): Promise<void> };
        await socketOwner.handleUpdate({ id: 'socket-lifecycle-advance', seq: 2, createdAt: 21,
            body: { t: 'update-session', id: sessionId, active: true, activeAt: 21 } });
        await waitForAssertion(() => expect(storage.getState().sessions[sessionId]?.updatedAt).toBe(21));
        response.resolve();
        await expect(hydration).resolves.toMatchObject({ kind: 'available', sessionId });
        expect(readSessionFullPublicationUpdatedAt({ id: sessionId, serverId: getActiveServerSnapshot().serverId })).toBe(20);
    });

    it('opens a newly created Session when its compact publication supersedes the first detail read', async () => {
        const { sync } = await import('./sync');
        const { requireSpawnedSessionVisibleForRoute } = await import('./runtime/orchestration/serverScopedRpc/localSessionRouteReadiness');
        const sessionId = 'created-route-during-read';
        const serverId = getActiveServerSnapshot().serverId!;
        const credentials = { token: tokenForSub('account-a') };
        const currentness = createPlainAccountEncryptionCurrentnessFixture();
        Reflect.set(sync, 'credentials', credentials);
        const first = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, updatedAt: 20, metadataVersion: 1 });
        const arrived = { ...first, updatedAt: 21, metadataVersion: 2 };
        const requested = createDeferred<void>();
        const response = createDeferred<void>();
        let detailReads = 0;
        requestMock.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path !== `/v2/sessions/${sessionId}` || (init?.method ?? 'GET') !== 'GET') return undefined;
            detailReads++;
            if (detailReads !== 1) return Response.json({ session: arrived });
            requested.resolve();
            await response.promise;
            return Response.json({ session: first });
        });
        const firstRead = sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: false });
        await requested.promise;
        const readiness = requireSpawnedSessionVisibleForRoute({ sessionId, serverId,
            getStoredSession: id => storage.getState().sessions[id] ?? null,
            ensureSessionVisibleForMessageRoute: (id, options) => sync.ensureSessionVisibleForMessageRoute(id, { ...options, hydrateMessages: false }),
        });
        void readiness.catch(() => undefined);
        expect(storage.getState().sessions[sessionId]).toBeUndefined();
        const stopArrival = storage.subscribe((state) => {
            if (!state.sessions[sessionId]) return;
            stopArrival();
            // This list publication is newer than the detail read that was just applied.
            state.applyServerScopedSessionListRows(serverId,
                [buildRenderableFromRowAndCache(createCompactSessionListRowFixture(arrived), credentials, currentness,
                    undefined, undefined, undefined, resolveSessionListDocumentAdmissionScopes(serverId, credentials, currentness))],
                { source: 'ordinary', mode: 'append' });
        }, { sessions: [sessionId] });
        try {
            response.resolve();
            await expect(firstRead).resolves.toMatchObject({ kind: 'awaiting_push', sessionId });
            await expect(readiness).resolves.toMatchObject({ id: sessionId, serverId, metadataVersion: 2 });
            expect(detailReads).toBe(2);
        } finally { stopArrival(); }
    });

    it('retains newer exact reads across an older omitted list snapshot without reading each Session again', async () => {
        const { sync } = await import('./sync');
        const rows = Array.from({ length: 16 }, (_, index) => createPlainSessionByIdResponseFixture(
            createSessionFixture({ id: `snapshot-exact-${index}`, access: { ...createSessionAccessFixture('view'),
                sources: [{ kind: 'direct', shareId: `snapshot-share-${index}` }] } }),
        ).session);
        const snapshotPageRequested = createDeferred<void>();
        const snapshotPageResponse = createDeferred<void>();
        const reads = new Map<string, number>();
        const snapshotOwner = createPlainSessionCurrentProjectionRecordFixture({ id: 'snapshot-unrelated-owner' });
        requestMock.mockImplementation(async (path: string) => {
            if (path.startsWith('/v2/sessions?')) {
                snapshotPageRequested.resolve();
                await snapshotPageResponse.promise;
                return Response.json({ sessions: [createCompactSessionListRowFixture(snapshotOwner)], nextCursor: null, hasNext: false, observationCursor: 10 });
            }
            if (path === `/v2/sessions/${snapshotOwner.id}`) return Response.json({ session: snapshotOwner });
            const row = rows.find(row => path === `/v2/sessions/${row.id}`);
            if (!row) return undefined;
            reads.set(row.id, (reads.get(row.id) ?? 0) + 1);
            return Response.json({ session: row, observationCursor: 11 });
        });
        const snapshot = sync.refreshSessions({ awaitSessionListHydration: true });
        // The Home read this page before the exact reads below and answers it after
        // them, so they observe genuinely newer data.
        await snapshotPageRequested.promise;
        for (const row of rows) {
            await expect(sync.ensureSessionVisibleForMessageRoute(row.id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        }
        snapshotPageResponse.resolve();
        await snapshot;
        for (const row of rows) {
            await expect(sync.ensureSessionVisibleForMessageRoute(row.id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
            expect(reads.get(row.id), row.id).toBe(1);
            expect(storage.getState().sessions[row.id]?.metadataVersion).toBe(row.metadataVersion);
        }
    });

    it.each((['plain', 'e2ee'] as const).flatMap(mode =>
        (['snapshot-first', 'exact-first', 'exact-completes-first', 'snapshot-completes-first'] as const).map(order => ({ mode, order }))))(
        'opens a newly created Session omitted by a paginated snapshot ($mode/$order)', async ({ mode, order }) => {
        const { sync } = await import('./sync');
        const { requireSpawnedSessionVisibleForRoute } = await import('./runtime/orchestration/serverScopedRpc/localSessionRouteReadiness');
        const createdId = `snapshot-new-${mode}-${order}`;
        const encrypted = mode === 'e2ee' ? await createEncryptedSessionFixture(createdId) : null;
        if (encrypted) {
            Reflect.set(sync, 'credentials', encrypted.credentials);
            Reflect.set(sync, 'encryption', encrypted.encryption);
            const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) });
            const originalFetch = runtimeFetchMock.getMockImplementation()!;
            runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
                new URL(url).pathname === '/v1/account/encryption/currentness' ? Response.json(currentness) : originalFetch(url, init));
        }
        const snapshotRequested = createDeferred<void>();
        const snapshotResponse = createDeferred<Response>();
        const exactRequested = createDeferred<void>();
        const exactResponse = createDeferred<Response>();
        const metadataBoundary = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
        let row: ReturnType<typeof createPlainSessionByIdResponseFixture>['session'] | undefined;
        let exactReads = 0;
        let successfulMaintenance = 0;
        requestMock.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path.startsWith('/v2/sessions?')) {
                snapshotRequested.resolve();
                return snapshotResponse.promise;
            }
            if (!row || path !== `/v2/sessions/${row.id}`) return undefined;
            if (init?.method === 'PATCH') {
                const response = metadataBoundary.handle(new URL(path, getActiveServerSnapshot().serverUrl), init);
                if (response?.ok) successfulMaintenance += 1;
                return response;
            }
            if (init?.method && init.method !== 'GET') return undefined;
            exactReads += 1;
            exactRequested.resolve();
            return exactReads === 1 ? exactResponse.promise : Response.json({ session: row, observationCursor: 11 });
        });
        let snapshot: ReturnType<typeof sync.refreshSessions> | undefined;
        if (order !== 'exact-first') {
            snapshot = sync.refreshSessions({ awaitSessionListHydration: true });
            await snapshotRequested.promise;
        }
        // The server creates the Session after taking this list page's cut.
        // Neither page omission nor client acquisition order proves revocation.
        row = encrypted ? { ...encrypted.row, effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: createSessionAccessFixture().capabilities } }
            : createPlainSessionByIdResponseFixture(createSessionFixture({ id: createdId })).session;
        const sessionId = row.id;
        metadataBoundary.replaceSession(sessionId, SessionCurrentProjectionRecordV1Schema.parse({
            ...row, responsibleAccountId: null, responsibleAccount: null,
        }));
        const exact = sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false });
        await exactRequested.promise;
        if (!snapshot) {
            snapshot = sync.refreshSessions({ awaitSessionListHydration: true });
            await snapshotRequested.promise;
        }
        const presentation = requireSpawnedSessionVisibleForRoute({ sessionId,
            getStoredSession: id => storage.getState().sessions[id] ?? null,
            ensureSessionVisibleForMessageRoute: (id, options) => sync.ensureSessionVisibleForMessageRoute(id, { ...options, hydrateMessages: false }),
        });
        // Observe rejection immediately as the old code can settle before the
        // deferred exact response; the deciding assertion remains below.
        void presentation.catch(() => undefined);
        if (order === 'exact-completes-first') {
            exactResponse.resolve(Response.json({ session: row, observationCursor: 11 }));
            await exact;
        }
        snapshotResponse.resolve(Response.json({ sessions: [], nextCursor: null, hasNext: false, observationCursor: 10 }));
        if (order !== 'snapshot-first') await snapshot;
        exactResponse.resolve(Response.json({ session: row, observationCursor: 11 }));
        await expect(exact).resolves.toMatchObject({ kind: 'available' });
        await snapshot;
        await expect(presentation).resolves.toMatchObject({ id: sessionId });
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false }))
            .resolves.toMatchObject({ kind: 'available' });
        expect(exactReads).toBe(1);
        expect(successfulMaintenance).toBe(metadataBoundary.writes.length);
        if (successfulMaintenance > 0) {
            const committed = await metadataBoundary.handle(new URL(`/v2/sessions/${sessionId}`, getActiveServerSnapshot().serverUrl))!.json();
            expect(SessionCurrentProjectionRecordV1Schema.parse(committed.session).metadataVersion).toBeGreaterThan(row.metadataVersion);
        } else {
            expect(storage.getState().sessions[sessionId]?.metadataVersion).toBe(row.metadataVersion);
        }
    });

    it('retains a readable Session and its held exact response when a newer complete snapshot omits it', async () => {
        const { sync } = await import('./sync');
        const row = createPlainSessionCurrentProjectionRecordFixture({ id: 'snapshot-covered-withdrawal' });
        const heldRequested = createDeferred<void>();
        const heldResponse = createDeferred<Response>();
        let holdExact = false;
        requestMock.mockImplementation(async (path: string) => {
            if (path.startsWith('/v2/sessions?')) return Response.json({ sessions: [], nextCursor: null, hasNext: false, observationCursor: 20 });
            if (path.split('?')[0] !== `/v2/sessions/${row.id}`) return undefined;
            if (!holdExact) return Response.json({ session: row, observationCursor: 10 });
            heldRequested.resolve();
            return heldResponse.promise;
        });
        await expect(sync.ensureSessionVisibleForMessageRoute(row.id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        const serverId = storage.getState().sessions[row.id]!.serverId!;
        holdExact = true;
        const exact = sync.ensureSessionVisibleForMessageRoute(row.id, { forceRefresh: true, hydrateMessages: false });
        await heldRequested.promise;
        await sync.refreshSessions({ awaitSessionListHydration: true });
        const afterSnapshot = storage.getState();
        heldResponse.resolve(Response.json({ session: row, observationCursor: 10 }));
        await exact;
        expect(afterSnapshot.sessions[row.id]).toMatchObject({ id: row.id });
        expect(afterSnapshot.sessionListRowsByServerId[serverId]?.[row.id]).toMatchObject({ id: row.id });
        expect(storage.getState().sessions[row.id]).toMatchObject({ id: row.id });
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[row.id]).toMatchObject({ id: row.id });
    });

    it('retains a readable Session outside a bounded snapshot even when the snapshot observation is newer', async () => {
        const { sync } = await import('./sync');
        const row = { ...createPlainSessionCurrentProjectionRecordFixture({ id: 'snapshot-outside-coverage' }), meaningfulActivityAt: 1 };
        const boundary = { ...createPlainSessionCurrentProjectionRecordFixture({ id: 'snapshot-page-boundary' }), meaningfulActivityAt: 20 };
        const nextCursor = encodeV2SessionListCursorV2({ sessionId: boundary.id, meaningfulActivityAt: boundary.meaningfulActivityAt });
        const metadataBoundary = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
        metadataBoundary.replaceSession(row.id, row);
        metadataBoundary.replaceSession(boundary.id, boundary);
        let exactReads = 0;
        requestMock.mockImplementation(async (path: string, init?: RequestInit) => {
            if (init?.method === 'PATCH') return metadataBoundary.handle(new URL(path, getActiveServerSnapshot().serverUrl), init);
            if (path.startsWith('/v2/sessions?')) return Response.json({
                sessions: [createCompactSessionListRowFixture(boundary)], nextCursor, hasNext: true, observationCursor: 20,
            });
            if (path === `/v2/sessions/${boundary.id}`) return Response.json({ session: boundary, observationCursor: 20 });
            if (path.split('?')[0] !== `/v2/sessions/${row.id}`) return undefined;
            exactReads += 1;
            return Response.json({ session: row, observationCursor: 10 });
        });
        await expect(sync.ensureSessionVisibleForMessageRoute(row.id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        await sync.refreshSessions({ awaitSessionListHydration: true });
        await expect(sync.ensureSessionVisibleForMessageRoute(row.id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        expect(storage.getState().sessions[row.id]).toBeDefined();
        expect(exactReads).toBe(1);
    });

    it.each(['session-share-revoked', 'delete-session'] as const)('retires a readable Session through the real %s socket ingress and fences a held exact read', async event => {
        const sockets: import('socket.io-client').Socket[] = [];
        await applySelectedHomeForSessionListTest(undefined, socket => { sockets.push(socket); });
        await waitForAssertion(() => expect(sockets.some(candidate => candidate.listenersAny().length > 0)).toBe(true));
        const socket = sockets.find(candidate => candidate.listenersAny().length > 0);
        expect(socket).toBeDefined();
        const { sync } = await import('./sync');
        const row = createPlainSessionByIdResponseFixture(createSessionFixture({ id: `withdrawn-${event}`,
            access: { ...createSessionAccessFixture('view'), sources: [{ kind: 'direct', shareId: 'withdrawn-direct-share' }] } })).session;
        const heldRequested = createDeferred<void>();
        const heldResponse = createDeferred<Response>();
        let holdExact = false;
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] !== `/v2/sessions/${row.id}`) return undefined;
            if (!holdExact) return Response.json({ session: row, observationCursor: 10 });
            heldRequested.resolve();
            return heldResponse.promise;
        });
        await expect(sync.ensureSessionVisibleForMessageRoute(row.id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        const serverId = storage.getState().sessions[row.id]!.serverId!;
        holdExact = true;
        const held = sync.ensureSessionVisibleForMessageRoute(row.id, { forceRefresh: true, hydrateMessages: false });
        await heldRequested.promise;
        const body = event === 'delete-session' ? { t: event, sid: row.id }
            : { t: event, sessionId: row.id, shareId: 'withdrawn-direct-share' };
        for (const listener of socket!.listenersAny()) listener('update', { id: `event-${event}`, seq: 20, createdAt: 20, body });
        await waitForAssertion(() => expect(storage.getState().sessions[row.id]).toBeUndefined());
        heldResponse.resolve(Response.json({ session: row, observationCursor: 10 }));
        await held;
        expect(storage.getState().sessions[row.id]).toBeUndefined();
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[row.id]).toBeUndefined();
    });

    it.each([
        { route: 'Team membership', level: 'view', source: { kind: 'team', teamId: 'withdrawn-team', requiredByTeamPolicy: false } },
        { route: 'Group membership', level: 'view', source: { kind: 'group', teamId: 'withdrawn-team', groupId: 'withdrawn-group' } },
        { route: 'Account suspension', level: 'owner', source: { kind: 'owner' } },
    ] as const)('retires $route access loss from a bodyless Session AccountChange through the real socket and exact read', async ({ route, level, source }) => {
        const sockets: import('socket.io-client').Socket[] = [];
        const originalFetch = runtimeFetchMock.getMockImplementation()!;
        const row = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: `${route.replaceAll(' ', '-')}-access-withdrawn`,
            access: { ...createSessionAccessFixture(level), sources: [source] },
        })).session;
        let withdrawn = false;
        let exactAbsences = 0;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const target = new URL(url);
            if (target.pathname === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (target.pathname === '/v2/changes') return Response.json({
                changes: withdrawn && Number(target.searchParams.get('after') ?? 0) < 20
                    ? [{ kind: 'session', entityId: row.id, cursor: 20, changedAt: 20, hint: null }] : [],
                nextCursor: withdrawn ? 20 : 0,
            });
            return originalFetch(url, init);
        });
        await applySelectedHomeForSessionListTest(undefined, socket => { sockets.push(socket); });
        await waitForAssertion(() => expect(sockets.some(candidate => candidate.listenersAny().length > 0)).toBe(true));
        const socket = sockets.find(candidate => candidate.listenersAny().length > 0);
        expect(socket).toBeDefined();
        const { sync } = await import('./sync');
        requestMock.mockImplementation(async (path: string) => {
            // Collective-only rows are outside the legacy ordinary list scope.
            if (path.startsWith('/v2/sessions?')) return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path.split('?')[0] !== `/v2/sessions/${row.id}`) return undefined;
            if (withdrawn) {
                exactAbsences += 1;
                return Response.json(V2SessionByIdNotFoundSchema.parse({ error: 'Session not found' }), { status: 404 });
            }
            return Response.json({ session: row, observationCursor: 10 });
        });
        await expect(sync.ensureSessionVisibleForMessageRoute(row.id, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        const serverId = storage.getState().sessions[row.id]!.serverId!;
        withdrawn = true;
        for (const listener of socket!.listenersAny()) listener('update', { id: 'collective-loss-wake', seq: 20, createdAt: 20,
            body: { t: 'account-change', changeKinds: ['session'], entityIds: [row.id] } });
        await waitForHomeGovernance(() => expect(storage.getState().sessions[row.id]).toBeUndefined());
        expect(exactAbsences).toBeGreaterThan(0);
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[row.id]).toBeUndefined();
    });

    it('presents an unchanged encrypted row on its first authoritative publication and then needs no route refetch', async () => {
        const sessionId = 'postsend_publication_retained_content';
        const fixture = await createEncryptedSessionFixture(sessionId);
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', fixture.credentials);
        Reflect.set(sync, 'encryption', fixture.encryption);
        let row = fixture.row;
        requestMock.mockImplementation(async (path: string) => path === `/v2/sessions/${sessionId}`
            ? Response.json({ session: row }) : undefined);
        const options = { forceRefresh: true, hydrateMessages: false };
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, options)).resolves.toMatchObject({ kind: 'available' });
        // Warm the same exact read before exercising a clock-only publication.
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, options)).resolves.toMatchObject({ kind: 'available' });
        const retained = storage.getState().sessions[sessionId];
        expect(hasAuthoritativeSessionRouteData(retained, { hasSessionEncryption: true })).toBe(true);
        expect(fixture.encryption.getSessionEncryption(sessionId)).not.toBeNull();

        row = { ...row, updatedAt: 200 };
        requestMock.mockClear();
        const presented = await sync.ensureSessionVisibleForMessageRoute(sessionId, options);
        expect(storage.getState().sessions[sessionId].updatedAt).toBe(retained.updatedAt);
        expect(readSessionFullPublicationUpdatedAt(storage.getState().sessions[sessionId])).toBe(200);
        expect(presented).toMatchObject({ kind: 'available', sessionId });
        requestMock.mockClear();
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
        expect(requestMock).not.toHaveBeenCalled();
        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        const observedStates: string[] = [];
        const hook = await renderHook(() => {
            const state = useHydrateSessionForRoute(sessionId, 'postsend-publication', { hydrateMessages: false });
            observedStates.push(state.kind);
            return state;
        });
        try {
            expect(observedStates[0]).toBe('available');
            expect(hook.getCurrent()).toMatchObject({ kind: 'available', sessionId });
            expect(requestMock).not.toHaveBeenCalled();
        } finally { await hook.unmount(); }
    });

    it('does not let an older in-flight route response borrow a later full-publication witness', async () => {
        const sessionId = 'postsend_publication_delayed_response';
        const fixture = await createEncryptedSessionFixture(sessionId);
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', fixture.credentials);
        Reflect.set(sync, 'encryption', fixture.encryption);
        requestMock.mockImplementation(async (path: string) => path === `/v2/sessions/${sessionId}`
            ? Response.json({ session: fixture.row }) : undefined);
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false }))
            .resolves.toMatchObject({ kind: 'available' });
        const requested = createDeferred<void>();
        const response = createDeferred<Response>();
        requestMock.mockImplementation(async (path: string) => {
            if (path !== `/v2/sessions/${sessionId}`) return undefined;
            requested.resolve();
            return await response.promise;
        });
        const delayed = sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false });
        await requested.promise;
        storage.getState().applySessions([{ ...storage.getState().sessions[sessionId], updatedAt: 300, activeAt: 300 }]);
        response.resolve(Response.json({ session: { ...fixture.row, updatedAt: 200, activeAt: 200 } }));
        expect(await delayed).toMatchObject({ kind: 'awaiting_push', sessionId, errorCode: 'stale_response' });
        expect(readSessionFullPublicationUpdatedAt(storage.getState().sessions[sessionId])).toBe(300);
    });

    it('refuses a genuinely stale route tuple even when its publication timestamp is current', async () => {
        const sessionId = 'postsend_publication_stale_tuple';
        const fixture = await createEncryptedSessionFixture(sessionId);
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', fixture.credentials);
        Reflect.set(sync, 'encryption', fixture.encryption);
        requestMock.mockImplementation(async (path: string) => path === `/v2/sessions/${sessionId}`
            ? Response.json({ session: fixture.row }) : undefined);
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false }))
            .resolves.toMatchObject({ kind: 'available' });
        const state = storage.getState();
        const serverId = state.sessions[sessionId].serverId!;
        const current = state.sessionListRowsByServerId[serverId][sessionId];
        state.mergeSessionListRowsForServerScope(serverId, [{ ...current, metadataVersion: current.metadataVersion + 1 }]);
        const stale = storage.getState().sessions[sessionId];
        expect(isHydratedSessionCurrentForListState(stale,
            () => storage.getState().sessionListRowsByServerId[serverId][sessionId], readSessionFullPublicationUpdatedAt(stale))).toBe(false);
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false }))
            .resolves.toMatchObject({ kind: 'awaiting_push', sessionId, errorCode: 'stale_response' });
    });

    it.each(['list-tuple', 'retired-reader'] as const)('settles stale document demand without polling and accepts a fresh publication (%s)', async (cause) => {
        const sessionId = 'staleresp-await-push';
        const fixture = await createEncryptedSessionFixture(sessionId);
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', fixture.credentials);
        Reflect.set(sync, 'encryption', fixture.encryption);
        requestMock.mockImplementation(async (path: string) => path === `/v2/sessions/${sessionId}`
            ? Response.json({ session: fixture.row }) : undefined);
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false }))
            .resolves.toMatchObject({ kind: 'available' });
        const state = storage.getState();
        const serverId = state.sessions[sessionId].serverId!;
        const row = state.sessionListRowsByServerId[serverId][sessionId];
        if (cause === 'retired-reader') fixture.encryption.retireAccountMaterial();
        else state.mergeSessionListRowsForServerScope(serverId, [{ ...row, metadataVersion: row.metadataVersion + 1 }]);
        const { useHydrateSession } = await import('@/hooks/session/useHydrateSessionForRoute');
        const { flushHookEffects } = await import('@/dev/testkit');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const hook = await renderHook(() => useHydrateSession(sessionId, 'staleresp-await-push', { hydrateMessages: false }));
        try {
            await act(async () => {
                const refusal = await sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false });
                expect(refusal).toMatchObject({ kind: 'awaiting_push', errorCode: 'stale_response' });
            });
            await flushHookEffects();
            expect(hook.getCurrent()).toMatchObject({ kind: 'retrying' });
            const countDetailReads = () => requestMock.mock.calls.filter(([path]) => path === `/v2/sessions/${sessionId}`).length;
            const reads = countDetailReads();
            await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
            expect(countDetailReads()).toBe(reads);
            const { requireSpawnedSessionVisibleForRoute } = await import('./runtime/orchestration/serverScopedRpc/localSessionRouteReadiness');
            let presentationSettled = false;
            const spawned = requireSpawnedSessionVisibleForRoute({ sessionId, serverId,
                getStoredSession: id => storage.getState().sessions[id] ?? null,
                ensureSessionVisibleForMessageRoute: sync.ensureSessionVisibleForMessageRoute,
            }).finally(() => { presentationSettled = true; });
            void spawned.catch(() => undefined);
            await flushHookEffects();
            const settledReads = countDetailReads();
            await act(async () => {
                storage.getState().applySessions([createSession({ sessionId: 'unrelated-session', serverId })]);
                await vi.advanceTimersByTimeAsync(1_000);
            });
            expect(presentationSettled).toBe(false);
            expect(countDetailReads()).toBe(settledReads);
            await act(async () => {
                if (cause === 'retired-reader') Reflect.set(sync, 'encryption', await Encryption.create(new Uint8Array(32).fill(7)));
                requestMock.mockImplementation(async (path: string) => path === `/v2/sessions/${sessionId}`
                    ? Response.json({ session: { ...fixture.row, metadataVersion: row.metadataVersion + 1, updatedAt: 300 } }) : undefined);
                await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { hydrateMessages: false }))
                    .resolves.toMatchObject({ kind: 'available' });
            });
            await flushHookEffects();
            expect(hook.getCurrent()).toMatchObject({ kind: 'available' });
            await expect(spawned).resolves.toMatchObject({ id: sessionId, serverId, metadataVersion: row.metadataVersion + 1 });
            expect(countDetailReads()).toBe(settledReads + 1);
        } finally { await hook.unmount(); vi.useRealTimers(); }
    });

    it('opens encrypted System Records for both concurrent observers and again after route re-entry', async () => {
        const sessionId = 'encrypted_board_reentry';
        const home = await upsertServerProfile({ serverUrl: 'https://encrypted-board-reentry.test', name: 'Board re-entry' });
        const fixture = await createEncryptedSessionFixture(sessionId);
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, fixture.credentials);
        const { sync } = await import('./sync');
        const held = createDeferred<Response>();
        let reads = 0;
        runtimeFetchMock.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/auth/ping') return Response.json({ success: true });
            if (path === '/v1/account/encryption/currentness') return Response.json(
                createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) }));
            if (path === `/v2/sessions/${sessionId}`) { reads += 1; return (await held.promise).clone(); }
            return new Response(null, { status: 404 });
        });
        const payload = { v: 1, tabs: [] };
        const writer = await Encryption.create(new Uint8Array(32).fill(7));
        await writer.initializeSessions(new Map([[sessionId, fixture.dataKey]]));
        const encrypted = await writer.getSessionEncryption(sessionId)!.encryptRaw(payload);
        const record = SessionSystemRecordStoredSchema.parse({ id: 'layout',
            address: { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
            content: { t: 'encrypted', c: encrypted }, revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
            createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' });
        const recordAddress = record.address;
        if (recordAddress.owner !== 'host') throw new Error('Expected the host layout fixture');
        const address = { serverId: home.id, sessionId };
        const open = () => sync.withSessionSystemRecordRuntime(address, async runtime => {
            return await openSessionSystemRecord({ record, address: recordAddress, context: runtime.readContentContext(),
                decode: value => {
                    const parsed = SessionBoardLayoutV1StoredSchema.safeParse(value);
                    return parsed.success ? { status: 'ready', value: parsed.data } : { status: 'malformed' };
                } });
        });
        const first = open();
        const second = open();
        await waitForAssertion(() => expect(reads).toBeGreaterThan(0));
        held.resolve(Response.json({ session: { ...fixture.row,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], audienceContext: null,
                capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'owner' }) } } }));
        expect(await Promise.all([first, second])).toEqual([{ status: 'ok', value: { status: 'ready', value: payload } },
            { status: 'ok', value: { status: 'ready', value: payload } }]);
        expect(await open()).toEqual({ status: 'ok', value: { status: 'ready', value: payload } });
    });

    it.each([['current', true], ['retired', true], ['current', false]] as const)(
        'upgrades discovered legacy public-linked Sessions through the real tuple writer only for a current Account (Account=%s, demanded=%s)',
        async (lifetime, demanded) => {
        const home = await upsertServerProfile({ serverUrl: 'https://owner-first-visit.example.test', name: 'First visit' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest({ token: tokenForSub('owner-first-visit') });
        const { sync } = await import('./syncEngine');
        const credentials = { token: tokenForSub('owner-first-visit') };
        Reflect.set(sync, 'credentials', credentials);
        Reflect.set(sync, 'encryption', null);
        storage.setState({ profileScope: { serverId: home.id, accountId: 'owner-first-visit' } });
        const legacyMetadata = { path: '/owner/private', host: 'owner-host', name: 'Retained session' };
        const patches: unknown[] = [];
        const discovery = createDeferred<Response>();
        const discoveryRequested = createDeferred<void>();
        const request = async (path: string, init?: RequestInit): Promise<Response> => {
            const route = path.split('?')[0];
            if (route === '/v2/sessions/metadata-upgrades') {
                discoveryRequested.resolve();
                return patches.length ? Response.json({ sessionIds: [] }) : discovery.promise;
            }
            if (route === '/v2/sessions/legacy-offscreen' && init?.method === 'PATCH') {
                patches.push(JSON.parse(String(init.body)));
                return Response.json({ success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 4 }, agentState: { version: 6 } });
            }
            if (route === '/v2/sessions/legacy-offscreen') return Response.json({ session: SessionCurrentProjectionRecordV1Schema.parse({
                id: 'legacy-offscreen', seq: 1, createdAt: 1, updatedAt: 2, active: false, activeAt: 2,
                archivedAt: 3, encryptionMode: 'plain', dataEncryptionKey: null, metadataLayoutVersion: 0,
                metadata: JSON.stringify(legacyMetadata), metadataVersion: 3, agentState: null, agentStateVersion: 5, share: null,
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], audienceContext: null,
                    capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'owner', canApprovePermissions: true }) },
                responsibleAccountId: null, responsibleAccount: null,
            }) });
            if (route === '/v2/sessions/query') return Response.json(SessionListQueryResponseV1Schema.parse({
                sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
            }));
            if (route === '/v2/sessions' || route === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            return new Response(null, { status: 404 });
        };
        requestMock.mockImplementation(request);
        if (demanded) {
            markSessionSurfaceVisible('legacy-offscreen', home.id);
            onTestFinished(() => markSessionSurfaceHidden('legacy-offscreen', home.id));
        }
        const refreshing = sync.refreshSessions({ awaitSessionListHydration: true });
        try {
            await waitForAssertion(() => expect(storage.getState().concurrentSessionListCacheByServerId[home.id]?.listObservation?.phase).toBe('ready'));
            // The Account-wide census starts after ready publication. Retire
            // the lifetime of an issued request, not a later capture's input.
            await discoveryRequested.promise;
            expect(patches).toEqual([]);
            if (lifetime === 'retired') storage.setState({ profileScope: { serverId: home.id, accountId: 'different-account' } });
            discovery.resolve(Response.json({ sessionIds: ['legacy-offscreen'] }));
            await refreshing;
            if (lifetime === 'retired') {
                expect(patches).toEqual([]);
                expect(requestMock.mock.calls.some(([path]) => path === '/v2/sessions/legacy-offscreen')).toBe(false);
                return;
            }
            expect(patches).toHaveLength(1);
            expect(patches[0]).toMatchObject({ mode: 'owner_migration', expectedAccountEncryptionMode: 'plain',
                source: { metadata: { version: 3, ciphertext: JSON.stringify(legacyMetadata) } },
                target: { ownerMetadata: { t: 'plain', v: { workspace: { path: '/owner/private', host: 'owner-host' } } } },
            });
            const patch = patches[0] as { target: { sharedMetadata: { ciphertext: string } } };
            expect(patch.target.sharedMetadata.ciphertext).not.toContain('/owner/private');
            await sync.refreshSessions({ awaitSessionListHydration: true });
            expect(patches).toHaveLength(1);
        } finally {
            discovery.resolve(Response.json({ sessionIds: [] }));
            await refreshing;
        }
    });
    it.each([
        ['retired', 'applied'], ['retired', 'conflict'], ['retired', 'outcomeUnknown'],
        ['advanced', 'applied'], ['erase-retired', 'applied'], ['erase-retired', 'outcomeUnknown'],
        ['data-retired', 'applied'], ['data-retired', 'outcomeUnknown'],
        ['cancel-before-data', 'applied'],
        ['cancel-after-data-submission', 'applied'],
        ['advanced-ui', 'applied'],
        ['advanced-projection', 'applied'],
    ] as const)('retains plugin secret settlement after %s Account presentation (%s)', async (presentation, outcome) => {
        const { createDeferred } = await import('@/dev/testkit');
        const isCancellation = presentation === 'cancel-before-data' || presentation === 'cancel-after-data-submission';
        const isDataErase = presentation === 'erase-retired' || presentation === 'data-retired' || isCancellation;
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { scopedPluginAccountSecretSettingsAdapter } = await import('@/sync/domains/plugins/settings/scopedPluginSettingsRuntime');
        const { executeAccountPluginDataEraseAction } = await import('@/sync/domains/plugins/settings/accountPluginDataEraseAction');
        const [{ applyAccountSettingsSavedSecretMutation}, { PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1}] = await Promise.all([import('@happier-dev/protocol/account/settings/savedSecretMutationOwner'), import('@happier-dev/protocol/plugins/data/accountEraseV1')]);
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { loadAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { sync } = await import('./sync');
        const originalSecretKey = Reflect.get(sync, 'settingsSecretsKey');
        const originalSecretReadKeys = Reflect.get(sync, 'settingsSecretsReadKeys');
        onTestFinished(() => {
            Reflect.set(sync, 'settingsSecretsKey', originalSecretKey);
            Reflect.set(sync, 'settingsSecretsReadKeys', originalSecretReadKeys);
        });
        const serverIdentityId = 'srv_secret_settlement';
        const profile = await adoptHomeProfile({ source: 'manual', descriptor: {
            serverUrl: 'https://secret-settlement.example.test', homeServerIdentityId: serverIdentityId,
        } });
        await setActiveServerId(profile.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const scope = { serverId: serverIdentityId, accountId: 'account-a' };
        const credentials = { token: tokenForSub(scope.accountId) };
        Reflect.set(sync, 'credentials', credentials);
        Reflect.set(sync, 'encryption', null);
        // Plain Accounts have no Account E2EE material, but local Settings
        // persistence still seals SavedSecret values with a device-local key.
        const localSecretKey = new Uint8Array(32).fill(17);
        Reflect.set(sync, 'settingsSecretsKey', localSecretKey);
        Reflect.set(sync, 'settingsSecretsReadKeys', [localSecretKey]);
        Reflect.set(sync, 'pendingSettingsScope', scope);
        Reflect.set(sync, 'pendingSettings', {});
        let baseline = presentation === 'data-retired' ? {} : applyAccountSettingsSavedSecretMutation({
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: {
                'secrets.shared.create': ['ui'],
                'plugins.settings.secret.bind': ['ui'],
            } },
            secrets: [{ id: 'existing-plugin-secret', name: 'Existing token', kind: 'other',
            encryptedValue: { _isSecretValue: true, value: 'old-secret-not-for-renderer' }, createdAt: 1, updatedAt: 1 }] }, {
            kind: 'bindPluginSecret', target: { pluginId: 'acme.settings', localId: 'apiToken' },
            expectedSecretId: null, expectedSecretUpdatedAt: null,
            secretId: 'existing-plugin-secret',
        }).settings;
        if (presentation === 'advanced-ui') {
            const saved = settingsParse(baseline).secrets[0]!;
            baseline = applyAccountSettingsSavedSecretMutation(baseline, {
                kind: 'unbindPluginSecret', target: { pluginId: 'acme.settings', localId: 'apiToken' },
                expectedSecretId: saved.id, expectedSecretUpdatedAt: saved.updatedAt,
            }).settings;
        }
        const { recordAccountStoredContentServerRequirements } = await import('@/sync/http/accountStoredContentCompatibility');
        recordAccountStoredContentServerRequirements({ serverUrl: profile.serverUrl, requirements: {
            v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
            declarationTransport: 'http-header-and-socket-auth-v1',
        } });
        storage.setState({ profileScope: scope, settingsScope: scope, settings: settingsParse(baseline), settingsVersion: 5 });
        const issued = createDeferred<void>();
        const response = createDeferred<Response>();
        const postPaths: string[] = [];
        let resourceCreates = 0;
        const cancellation = new AbortController();
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (init?.method === 'POST' && (path === '/v2/account/settings' || path === PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1)) postPaths.push(path);
            if (path === '/v1/auth/ping') return Response.json({ success: true });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 5 }));
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'] && init?.method === 'POST') {
                const resource = SharedSavedSecretCreateInputV1Schema.parse(JSON.parse(String(init.body)));
                resourceCreates++;
                return Response.json({ resourceId: resource.resourceId, revision: 1 });
            }
            if (path === PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1) {
                expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${credentials.token}`);
                issued.resolve();
                return response.promise.then((result) => result.clone());
            }
            if (path === '/v2/account/settings' && init?.method === 'POST') {
                expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${credentials.token}`);
                issued.resolve();
                return response.promise.then((result) => result.clone());
            }
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: baseline }, version: 5 });
            // A peripheral bootstrap route may be unsupported while this Home
            // is reachable; throwing here would manufacture a network outage.
            return new Response(null, { status: 404 });
        });
        let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
        let secretProjection: import('./domains/plugins/settings/scopedPluginSettingsProjection').ScopedPluginSettingsProjection | null = null;
        const fieldId = 'settings.plugins.detail.acme.settings.settings.secrets.apiToken';
        const bindId = `${fieldId}.bind`;
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        if (presentation === 'advanced-ui') {
            const { PluginPortableReleaseManifestV1Schema, PluginAccountAvailabilityIntentReadResponseV1Schema, createPackageAssetArchiveV1 } = await import('@happier-dev/protocol/plugins/availability');
            const { projectPluginSettingsContributionV2 } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
            const { mapV2EditableSettingsGroup } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
            const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
            // The Action front door reads the admitted declaration, independently
            // of the Settings surface's presentation projection.
            const manifest = PluginPortableReleaseManifestV1Schema.parse({
                schemaVersion: 2, id: 'acme.settings', version: '1.0.0', displayName: 'Settings',
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                contributes: { settings: [{ id: 'secrets', title: 'Secrets', scope: 'account', target: { kind: 'plugin' },
                    fields: [{ id: 'apiToken', title: 'API key', schema: { type: 'string' }, secret: { custody: 'account' } }] }] },
            });
            const archive = createPackageAssetArchiveV1({ manifest, files: [] });
            if (!archive) throw new Error('Expected the Settings declaration archive');
            replacePluginAccountAvailabilityProjection({ scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: manifest.id,
                    response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
                        availabilityCursor: 1, packageAssets: [], uiArtifacts: [],
                        hostingCapability: { enabled: false },
                        intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                            offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1' },
                        release: { ref: { pluginId: manifest.id, version: manifest.version },
                            archiveDigestSha256: archive.descriptor.archiveDigestSha256, normalizedManifest: manifest,
                            collectionContracts: [], uiSlots: [], packageAssetArchive: archive.descriptor },
                    }),
                }],
            } });
            onTestFinished(clearPluginAccountAvailabilityProjection);
            const { PluginDetailGenericSettingsSection } = await import('@/components/settings/plugins/detail/PluginDetailGenericSettingsSection');
            screen = await renderScreen(React.createElement(PluginDetailGenericSettingsSection, {
                pluginId: 'acme.settings', machineId: null, serverId: profile.id,
                accountServerIdentityId: serverIdentityId, daemonOperationsAvailable: false,
                projection: {
                    pluginId: 'acme.settings', immutableGenerationId: 'secret-ui-generation',
                    title: 'Settings', description: null, version: '1.0.0', enabled: true,
                    generation: 1, generationLabel: '1', status: null, provenance: null,
                    diagnostics: [], actions: [], resources: [],
                    editableSettingsGroups: manifest.contributes.settings.map(definition => mapV2EditableSettingsGroup(
                        projectPluginSettingsContributionV2({ pluginId: manifest.id, definition }))),
                },
            }));
            await waitForAssertion(() => expect(screen!.findByTestId(bindId)?.props.disabled).toBe(false));
        }
        if (presentation === 'advanced-projection') {
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { useScopedPluginSettingsProjection } = await import('./domains/plugins/settings/scopedPluginSettingsProjection');
            const params = {
                pluginId: 'acme.settings', scope: { kind: 'account' as const },
                target: { kind: 'account' as const, serverIdentityId },
                accountLifetime: captureActiveServerAccountScopeLifetime(),
                fields: [{ key: 'apiToken', redacted: true }],
                perActiveServerIdentityId: null, enabled: true, adapter: scopedPluginAccountSecretSettingsAdapter,
            };
            await renderHook(() => { secretProjection = useScopedPluginSettingsProjection(params); });
            await waitForAssertion(() => expect(secretProjection?.state.ready).toBe(true));
            await act(async () => { secretProjection!.setDraft('apiToken', 'secret-not-for-renderer'); });
        }
        if (presentation === 'cancel-before-data') cancellation.abort();
        const write = presentation === 'advanced-ui'
            ? (async () => {
                await act(async () => { screen!.pressByTestId(bindId); });
                const sheet = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as {
                    props?: Pick<import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal').ConnectSheetContentProps, 'onResult'>;
                } | undefined;
                expect(sheet?.props).toBeDefined();
                await act(async () => { sheet!.props!.onResult({ kind: 'selected', secretRef: settingsParse(baseline).secrets[0]!.id }); });
                await waitForAssertion(() => expect(postPaths).toContain('/v2/account/settings'));
                return await issued.promise;
            })()
            : presentation === 'advanced-projection'
            ? secretProjection!.commit({ fieldId: 'apiToken', mutation: { kind: 'set', value: 'secret-not-for-renderer' } })
            : isDataErase
            ? executeAccountPluginDataEraseAction({ pluginId: 'acme.settings' }, { signal: cancellation.signal })
            : scopedPluginAccountSecretSettingsAdapter.write({
            pluginId: 'acme.settings', scope: { kind: 'account' }, target: { kind: 'account', serverIdentityId },
            fields: [{ key: 'apiToken', redacted: true }], fieldId: 'apiToken',
            mutation: { kind: 'set', value: 'secret-not-for-renderer' },
            expectedRevision: { kind: 'account-secret', value: 5 },
        });
        if (presentation === 'cancel-before-data') {
            expect(await write).toEqual({ status: 'partial',
                settings: { status: 'pending', reason: 'unavailable' },
                data: { status: 'pending', reason: 'unavailable' },
            });
            expect(postPaths).toEqual([]);
            return;
        }
        await Promise.race([
            issued.promise,
            write.then((result) => { throw new Error(`Secret mutation settled before issuing a POST: ${JSON.stringify(result)}; HTTP: ${JSON.stringify(runtimeFetchMock.mock.calls.map(([url]) => url))}`); }),
        ]);
        if (!isDataErase) expect(resourceCreates).toBe(presentation === 'advanced-ui' ? 0 : 1);
        if (presentation === 'cancel-after-data-submission') {
            cancellation.abort();
            response.resolve(Response.json(PluginAccountDataEraseServerOutputV1Schema.parse({ status: 'erased', changed: true })));
            const cancelled = await write;
            expect(postPaths).toEqual([PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1]);
            expect(cancelled).toEqual({ status: 'partial',
                settings: { status: 'pending', reason: 'unavailable' },
                // The cancelled request ends unread; what the Home did stays unknown, and erasing again is safe.
                data: { status: 'pending', reason: 'outcome-unknown' },
            });
            return;
        }
        const isAdvanced = presentation === 'advanced' || presentation === 'advanced-ui' || presentation === 'advanced-projection';
        const nextScope = !isAdvanced ? { ...scope, accountId: 'account-b' } : scope;
        const nextSettings = settingsParse({ analyticsOptOut: true });
        const publishNewerSettings = () => storage.setState({
            profileScope: nextScope, settingsScope: nextScope, settings: nextSettings, settingsVersion: 20,
        });
        const stopAdvancement = isAdvanced
            ? storage.subscribe((state) => { if (state.settingsVersion === 6) publishNewerSettings(); })
            : () => {};
        onTestFinished(stopAdvancement);
        if (!isAdvanced) {
            storage.setState({ profileScope: nextScope, settingsScope: nextScope });
            storage.getState().applySettingsForScope(nextScope, nextSettings, 20);
            Reflect.set(sync, 'credentials', { token: tokenForSub('account-b') });
            Reflect.set(sync, 'pendingSettingsScope', nextScope);
            retireActiveServerAccountScopeLifetime();
        }
        const persistedAccountB = !isAdvanced ? loadAccountSettings(nextScope) : null;
        if (persistedAccountB) {
            expect(persistedAccountB).toMatchObject({ version: 20, settings: { analyticsOptOut: true } });
        }
        if (outcome === 'outcomeUnknown') response.reject(new Error('acknowledgement lost'));
        else response.resolve(Response.json(isDataErase
            ? PluginAccountDataEraseServerOutputV1Schema.parse({ status: 'erased', changed: true })
            : outcome === 'applied'
            ? { success: true, version: 6 }
            : { success: false, error: 'version-mismatch', currentVersion: 6, currentContent: { t: 'plain', v: {} } }));
        const result = await write;
        if (presentation === 'advanced-projection') {
            await waitForAssertion(() => {
                expect(secretProjection!.state.revision).toEqual({ kind: 'account-secret', value: 20 });
                expect(secretProjection!.state.drafts.apiToken).not.toBe('secret-not-for-renderer');
                expect(secretProjection!.state.error).toBeNull();
            });
        }
        if (presentation === 'advanced-ui') {
            await waitForAssertion(() => {
                expect(screen!.findByTestId(`${fieldId}.status`)).toBeNull();
                expect(screen!.findByTestId(bindId)?.props.disabled).toBe(false);
            });
            stopAdvancement();
            expect(postPaths).toEqual(['/v2/account/settings']);
            return;
        }
        stopAdvancement();
        expect(result).toEqual(isDataErase
            ? { status: 'partial', settings: { status: 'pending', reason: 'unavailable' },
                data: { status: 'pending', reason: 'outcome-unknown' } }
            : outcome === 'applied'
            ? { status: 'applied', revision: { kind: 'account-secret', value: 6 } }
            : { status: outcome });
        expect(postPaths).toEqual([isDataErase ? PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1 : '/v2/account/settings']);
        expect(storage.getState().settingsScope).toEqual(nextScope);
        expect(storage.getState().settingsVersion).toBe(20);
        expect(storage.getState().settings).toEqual(nextSettings);
        if (persistedAccountB) expect(loadAccountSettings(nextScope)).toEqual(persistedAccountB);
    });

    it('drops a held hydration response when the captured encryption instance is replaced', async () => {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { sealEncryptedDataKeyEnvelopeV1} = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { createDeferred } = await import('@/dev/testkit');
        const home = await upsertServerProfile({ serverUrl: 'https://hydration-instance.example.test', name: 'Hydration instance' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applyEncryptedHomeForSessionListTest({ token: tokenForSub('reader'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        const sessionId = 'hydration-instance';
        const secret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(secret);
        const replacement = await Encryption.create(secret);
        const writer = await Encryption.create(secret);
        const sessionKey = new Uint8Array(32).fill(8);
        await writer.initializeSessions(new Map([[sessionId, sessionKey]]));
        const metadata = await writer.getSessionEncryption(sessionId)!.encryptRaw({ path: '/repo', host: 'host' });
        const envelope = sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session',
            suite: 'legacy',
            dataKey: sessionKey, recipientPublicKey: encryption.contentDataKey,
            randomBytes: (length) => new Uint8Array(length).fill(3),
        });
        const requested = createDeferred<void>();
        const response = createDeferred<Response>();
        requestMock.mockImplementation(async () => { requested.resolve(); return response.promise; });
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('reader'), secret: encodeBase64(secret, 'base64') });
        Reflect.set(sync, 'encryption', encryption);
        const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, hydrateMessages: false });
        await requested.promise;
        Reflect.set(sync, 'encryption', replacement);
        response.resolve(Response.json({ session: {
            id: sessionId, seq: 1, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
            encryptionMode: 'e2ee', dataEncryptionKey: encodeBase64(envelope, 'base64'),
            metadata, metadataVersion: 1, agentState: null, agentStateVersion: 0, share: null,
        } }));
        const result = await hydration;
        expect(result.kind).not.toBe('available');
        expect(replacement.getSessionEncryption(sessionId)).toBeNull();
        expect(storage.getState().sessions[sessionId]).toBeUndefined();
    });

    it.each(['current', 'account_changed', 'home_changed', 'generation_changed', 'cipher_replaced'] as const)(
        'applies transcript authentication failure only to its current Account and Session cipher (%s)',
        async (change) => {
            const { Encryption } = await import('@/sync/encryption/encryption');
            const { encodeBase64 } = await import('@/encryption/base64');
            const { createDeferred } = await import('@/dev/testkit');
            const home = await upsertServerProfile({ serverUrl: 'https://content-failure.example.test', name: 'Content failure' });
            await setActiveServerId(home.id, { scope: 'device' });
            await applyEncryptedHomeForSessionListTest({ token: tokenForSub('reader'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
            const scope = { serverId: home.id, accountId: 'reader' };
            storage.setState({ profileScope: scope });
            const sessionId = 'content-failure';
            const secret = new Uint8Array(32).fill(7);
            const { captureServerRequestAuthorityForServerAccountScope } = await import('./runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
            const { apiSocket } = await import('./api/session/apiSocket');
            const authority = await captureServerRequestAuthorityForServerAccountScope({
                scope,
                activeRequest: apiSocket.request,
            });
            onTestFinished(authority.release);
            const encryption = authority.context.encryption;
            if (!encryption) throw new Error('Expected the captured Account encryption fixture.');
            const wrongWriter = await Encryption.create(secret);
            await encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(8)]]));
            await wrongWriter.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(9)]]));
            const ciphertext = await wrongWriter.getSessionEncryption(sessionId)!.encryptRaw({
                role: 'user', content: { type: 'text', text: 'unreadable' },
            });
            const validCiphertext = await encryption.getSessionEncryption(sessionId)!.encryptRaw({
                role: 'user', content: { type: 'text', text: 'valid row' },
            });
            const credentials = { token: tokenForSub('reader'), secret: encodeBase64(secret, 'base64') };
            const response = createDeferred<Response>();
            const requested = createDeferred<void>();
            const defaultFetch = runtimeFetchMock.getMockImplementation()!;
            runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
                const requestUrl = new URL(url);
                if (requestUrl.origin === new URL(home.serverUrl).origin && requestUrl.pathname === `/v1/sessions/${sessionId}/messages`) {
                    requested.resolve();
                    return response.promise;
                }
                return defaultFetch(url, init);
            });
            const { sync } = await import('./syncEngine');
            Reflect.set(sync, 'credentials', credentials);
            Reflect.set(sync, 'encryption', encryption);
            storage.getState().applySessions([{
                ...createSession({ sessionId }), serverId: home.id,
                encryptedContentAvailability: 'ready',
            }]);

            const refresh = sync.refreshSessionMessages(sessionId, { authority });
            await requested.promise;
            if (change === 'account_changed') {
                storage.setState({ profileScope: { ...scope, accountId: 'replacement' } });
            } else if (change === 'home_changed') {
                const replacement = await upsertServerProfile({ serverUrl: 'https://replacement.example.test', name: 'Replacement' });
                await setActiveServerId(replacement.id, { scope: 'device' });
                // Selection alone stages a Home. Apply its real Account lifetime
                // and current same-id shell before releasing the old Home's page.
                await applyEncryptedHomeForSessionListTest({ token: tokenForSub('replacement'), secret: encodeBase64(secret, 'base64url') });
                const replacementEncryption = Reflect.get(sync, 'encryption') as Encryption;
                await replacementEncryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(10)]]));
                storage.getState().applySessions([{
                    ...createSession({ sessionId, serverId: replacement.id }),
                    encryptedContentAvailability: 'ready',
                }]);
            } else if (change === 'generation_changed') {
                Reflect.set(sync, 'serverScopeGeneration', Number(Reflect.get(sync, 'serverScopeGeneration')) + 1);
            } else if (change === 'cipher_replaced') {
                await encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(10)]]));
            }
            response.resolve(Response.json({ messages: [{
                id: 'unreadable-row', seq: 1, localId: null, createdAt: 1, updatedAt: 1,
                content: { t: 'encrypted', c: ciphertext },
            }, {
                id: 'valid-row', seq: 2, localId: null, createdAt: 2, updatedAt: 2,
                content: { t: 'encrypted', c: validCiphertext },
            }] }));
            if (change === 'current') {
                await expect(refresh).rejects.toMatchObject({ name: 'SessionMessagePageDecryptionError' });
            } else {
                await refresh;
            }

            expect(storage.getState().sessions[sessionId]?.encryptedContentAvailability).toBe(
                change === 'current' ? 'encrypted_content_unavailable' : 'ready',
            );
            expect(Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {})).toHaveLength(change === 'current' ? 1 : 0);
        },
    );

    it('preserves metadata omissions in mixed and empty canonical Home awareness pages without transcript acquisition', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://awareness.example.test', name: 'Awareness' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const otherHomeId = 'other-awareness-home';
        storage.setState((state) => ({
            ...state,
            sessionListRowsByServerId: {
                [otherHomeId]: {
                    'page-awareness': {
                        id: 'page-awareness', updatedAt: 1, active: true, presence: null,
                        metadata: { summaryText: 'Same Session id on another Home' },
                    },
                },
            },
            ordinarySessionListMembershipByServerId: {
                [home.id]: ['ordinary-member'],
                [otherHomeId]: ['page-awareness'],
            },
            archivedSessionListMembershipByServerId: {
                [home.id]: ['archived-member'],
                [otherHomeId]: [],
            },
            sessionListIndexByServerId: {
                [home.id]: [{ type: 'session', sessionId: 'ordinary-member', serverId: home.id, serverName: 'Awareness' }],
                [otherHomeId]: [{ type: 'session', sessionId: 'page-awareness', serverId: otherHomeId, serverName: 'Other Awareness' }],
            },
        }) as never);
        const membershipBefore = {
            ordinary: storage.getState().ordinarySessionListMembershipByServerId,
            archived: storage.getState().archivedSessionListMembershipByServerId,
            index: storage.getState().sessionListIndexByServerId,
        };
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        const ordinaryCursor = encodeV2SessionListCursorV2({ sessionId: 'page-awareness', meaningfulActivityAt: 2 });
        const attentionCursor = encodeV2SessionListCursorV2({ sessionId: 'attention-awareness', meaningfulActivityAt: 1 });
        requestMock.mockImplementation(async (_path, init) => {
            const requestBody = JSON.parse(String(init?.body ?? '{}')) as { cursor?: string; attentionCursor?: string };
            return new Response(JSON.stringify({
                sessions: requestBody.cursor || requestBody.attentionCursor ? [] : [{
                id: 'page-awareness', createdAt: 1, updatedAt: 2, seq: 3,
                active: false, activeAt: 2, encryptionMode: 'plain', dataEncryptionKey: null,
                metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'host' }),
                agentStateVersion: 0, agentState: null, share: null,
                latestTurnStatus: 'failed', latestTurnStatusObservedAt: 2,
                effectiveAccess: {
                    v: 1, level: 'owner', sources: [{ kind: 'owner' }],
                    capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'owner' }),
                },
                viewer: {
                    latestFailureSeq: null,
                    readState: { state: 'not_started' },
                    relevance: { relevant: true, reasons: ['owned_by_me'] },
                    attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
                    follow: { follows: false, notificationLevel: null },
                    notification: { level: 'none', source: 'none' },
                },
                responsibleAccountId: null, responsibleAccount: null,
                }],
                nextCursor: requestBody.cursor || requestBody.attentionCursor ? null : ordinaryCursor,
                hasNext: !requestBody.cursor && !requestBody.attentionCursor,
                attentionNextCursor: attentionCursor, attentionHasNext: true,
                // Only the ordinary page withheld a row. The supplemental family
                // stays incomplete but must not duplicate that fixture observation.
                ...(requestBody.attentionCursor ? {} : { metadataUpgradeRequiredCount: 1 }),
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        });
        const { listSessionsForVoiceTool } = await import('@/voice/tools/actionImpl/sessionList');
        const query = {
            v: 1 as const,
            storage: 'active' as const,
            includeInactive: false,
            scope: 'my_work' as const,
            attention: 'needs_my_attention' as const,
            includeAttention: true,
            audiences: { include: [], exclude: [] },
            tagIds: { include: [], exclude: [] },
            limit: 7,
        };
        const result = await listSessionsForVoiceTool({ view: 'awareness', serverId: home.id, query });
        const continuedResult = await listSessionsForVoiceTool({
            view: 'awareness', serverId: home.id, query, cursor: ordinaryCursor,
        });
        expect(storage.getState().sessionListRowsByServerId).toEqual(expect.objectContaining({
            [home.id]: expect.objectContaining({ 'page-awareness': expect.anything() }),
            [otherHomeId]: expect.objectContaining({
                'page-awareness': expect.objectContaining({
                    metadata: { summaryText: 'Same Session id on another Home' },
                }),
            }),
        }));
        expect({
            ordinary: storage.getState().ordinarySessionListMembershipByServerId,
            archived: storage.getState().archivedSessionListMembershipByServerId,
            index: storage.getState().sessionListIndexByServerId,
        }).toEqual(membershipBefore);
        expect(result).toMatchObject({
            view: 'awareness', projectionVersion: 1, nextCursor: ordinaryCursor, hasNext: true,
            attentionNextCursor: attentionCursor, attentionHasNext: true,
            metadataUpgradeRequiredCount: 1,
            sessions: [{ sessionId: 'page-awareness', lifecycle: 'failed' }],
        });
        expect(continuedResult).toMatchObject({
            view: 'awareness', projectionVersion: 1, nextCursor: null, hasNext: false,
            attentionNextCursor: attentionCursor, attentionHasNext: true,
            metadataUpgradeRequiredCount: 1,
            sessions: [],
        });
        expect(SessionAwarenessListResultV1Schema.parse(result)).toEqual(result);
        expect(SessionAwarenessListResultV1Schema.parse(continuedResult)).toEqual(continuedResult);
        expect(Object.keys(result).sort()).toEqual([
            'attentionHasNext', 'attentionNextCursor', 'hasNext', 'metadataUpgradeRequiredCount', 'nextCursor', 'projectionVersion', 'sessions', 'view',
        ]);
        expect(requestMock.mock.calls.every(([path]) => !String(path).includes('/messages') && !String(path).includes('/turns'))).toBe(true);
        expect(requestMock).toHaveBeenCalledWith('/v2/sessions/query', expect.objectContaining({
            method: 'POST',
            body: JSON.stringify(query),
        }));
    });

    it('Voice semantic discovery preserves metadata omissions through its marked awareness Action result', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://voice-awareness.example.test', name: 'Voice Awareness' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest({ token: tokenForSub('awareness-account') });
        storage.setState((state) => ({ settings: { ...state.settings, experiments: true, featureToggles: { ...state.settings.featureToggles, voice: true } } }));
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('awareness-account'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        // Voice dispatches through the shared Action executor, which captures a real Home/Account
        // authority first. Supply that authority rather than relaxing it.
        runtimeFetchMock.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/auth/ping') return Response.json({ success: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 });
            if (path.startsWith('/v2/sessions')) return requestMock(path);
            return new Response(null, { status: 404 });
        });
        requestMock.mockImplementation(async () => new Response(JSON.stringify({
            sessions: [{
                id: 'voice-awareness', createdAt: 1, updatedAt: 2, seq: 3,
                active: false, activeAt: 2, encryptionMode: 'plain', dataEncryptionKey: null,
                metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'host' }),
                agentStateVersion: 0, agentState: null, share: null,
                latestTurnStatus: 'failed', latestTurnStatusObservedAt: 2,
            }], nextCursor: null, hasNext: false, metadataUpgradeRequiredCount: 1,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
        const handlers = createVoiceToolHandlers({ resolveSessionId: () => null });
        const result = JSON.parse(await handlers.listSessions({ limit: 7 }));
        expect(result).toMatchObject({
            ok: true,
            view: 'awareness', projectionVersion: 1, nextCursor: null, hasNext: false,
            metadataUpgradeRequiredCount: 1, serverId: home.id,
            sessions: [{ sessionId: 'voice-awareness', lifecycle: 'failed' }],
        });
        storage.setState({ socketStatus: 'connected' });
        const { acquireAdmittedSessionReferenceCorpusOptions } = await import('@/voice/tools/actionImpl/admittedSessionReferenceCorpus');
        const corpus = await acquireAdmittedSessionReferenceCorpusOptions(storage.getState());
        expect(corpus).toMatchObject({
            knownServerIds: [home.id],
            coverage: 'incomplete',
            addresses: [{ serverId: home.id, sessionId: 'voice-awareness' }],
        });
    });

    it.each(['query', 'retained'] as const)('preserves shared Bot cosmetics, metadata omissions and permitted previews for a %s summary', async (view) => {
        const home = await upsertServerProfile({ serverUrl: 'https://summary-query.example.test', name: 'Summary Query' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        const sharedIdentity = SessionSharedMetadataV1Schema.parse({ v: 1, bot: { kind: 'bot' }, botFace: { style: 'planet', seed: 'summary-query-face' } });
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a') });
        storage.setState((state) => ({
            settings: { ...state.settings, voice: { ...state.settings.voice, privacy: { ...state.settings.voice.privacy, shareRecentMessages: true } } },
            sessionMessages: { ...state.sessionMessages, 'query-summary': { messages: [{ id: 'm1', kind: 'user-text', text: 'Retained preview', createdAt: 10 }] } },
        }) as never);
        requestMock.mockImplementation(async () => new Response(JSON.stringify({
            sessions: [{
                ...createPlainSessionWithDisplayRecordFixture({
                    id: 'query-summary', createdAt: 1, updatedAt: 2, seq: 3,
                    metadata: { path: '/repo', host: 'host', bot: sharedIdentity.bot, botFace: sharedIdentity.botFace },
                }),
                viewer: {
                    latestFailureSeq: null,
                    readState: { state: 'not_started' },
                    relevance: { relevant: true, reasons: ['owned_by_me'] },
                    attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
                    follow: { follows: false, notificationLevel: null },
                    notification: { level: 'none', source: 'none' },
                },
                responsibleAccountId: null, responsibleAccount: null,
            }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
            metadataUpgradeRequiredCount: 1,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const { listSessionsForVoiceTool } = await import('@/voice/tools/actionImpl/sessionList');
        if (view === 'retained') {
            storage.setState({ socketStatus: 'connected' });
            await sync.refreshSessions({ awaitSessionListHydration: true });
        }
        const result = await listSessionsForVoiceTool(view === 'query' ? {
            view: 'summary', serverId: home.id, includeLastMessagePreview: true,
            query: { v: 1, storage: 'active', includeInactive: false, scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } },
        } : { includeLastMessagePreview: true });
        expect(result).toMatchObject({
            ok: true,
            ...(view === 'query' ? { queryVersion: 1, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } : {}),
            metadataUpgradeRequiredCount: view === 'query' ? 1 : 2,
            sessions: [{ id: 'query-summary', bot: sharedIdentity.bot, botFace: sharedIdentity.botFace, lastMessagePreview: { text: 'Retained preview' } }],
        });
    });

    it('preserves metadata omissions from the ordinary lifecycle in a retained summary and clears them after refresh', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://retained-summary.example.test', name: 'Retained Summary' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a') });
        let withheld = true;
        requestMock.mockImplementation(async (path: string) => Response.json({
            sessions: [], nextCursor: null, hasNext: false,
            ...(withheld && !path.startsWith('/v2/sessions/active') ? { metadataUpgradeRequiredCount: 1 } : {}),
        }));
        const { listSessionsForVoiceTool } = await import('@/voice/tools/actionImpl/sessionList');
        await sync.refreshSessions({ awaitSessionListHydration: true });

        const withheldResult = await listSessionsForVoiceTool({});
        expect(withheldResult).toMatchObject({ ok: true, sessions: [], nextCursor: null, metadataUpgradeRequiredCount: 1 });
        expect(sync.readOrdinarySessionListCoverage()).toEqual({ serverId: home.id, coverage: 'incomplete' });

        withheld = false;
        await sync.refreshSessions({ awaitSessionListHydration: true });
        const refreshedResult = await listSessionsForVoiceTool({});
        expect(refreshedResult).toMatchObject({ ok: true, sessions: [], nextCursor: null });
        expect(refreshedResult).not.toHaveProperty('metadataUpgradeRequiredCount');
        expect(sync.readOrdinarySessionListCoverage()).toEqual({ serverId: home.id, coverage: 'complete' });
    });

    it('serves uncached activity through exact Home acquisition without reading turns', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://awareness.example.test', name: 'Awareness' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        // Both reads acquire for themselves, so each needs its own response body: one shared
        // `Response` instance is consumed by the first read and fails the second as malformed.
        requestMock.mockImplementation(async () => new Response(JSON.stringify({ session: {
            id: 'uncached-awareness', createdAt: 1, updatedAt: 2, seq: 3,
            active: false, activeAt: 2, encryptionMode: 'plain', dataEncryptionKey: null,
            metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'host' }),
            agentStateVersion: 0, agentState: null, share: null,
            latestTurnStatus: 'failed', latestTurnStatusObservedAt: 2,
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const { getSessionActivityForVoiceTool } = await import('@/voice/tools/actionImpl/sessionActivity');
        const result = await getSessionActivityForVoiceTool({ sessionId: 'uncached-awareness', serverId: home.id });
        const explicitSummary = await getSessionActivityForVoiceTool({
            sessionId: 'uncached-awareness', serverId: home.id, view: 'summary',
        });
        expect(result).toMatchObject({ ok: true, sessionId: 'uncached-awareness', working: false });
        expect(explicitSummary).toEqual(result);
        expect(requestMock.mock.calls.map(([path]) => path)).toEqual([
            '/v2/sessions/uncached-awareness',
            '/v2/sessions/uncached-awareness',
        ]);
        expect(result).not.toHaveProperty('messageCounts');
    });

    it('lets Voice read an unopened Session shared with view-only access', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://voice-recipient.example.test', name: 'Recipient Home' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest({ token: tokenForSub('voice-recipient') });
        const sessionId = 'shared-voice-read';
        const row = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: sessionId, accessLevel: 'view',
            access: { ...createSessionAccessFixture('view'), sources: [{ kind: 'direct', shareId: 'owner-grant' }] },
        }));
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) return Response.json(row);
            if (path.split('?')[0] !== `/v1/sessions/${sessionId}/messages`) return undefined;
            return Response.json({
                messages: [{
                    id: 'owners-message', seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'The shared runbook is ready.' } } },
                }],
                hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
        });
        expect(storage.getState().sessions[sessionId]).toBeUndefined();
        const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
        const tools = createVoiceToolHandlers({
            resolveSessionId: explicit => explicit ?? sessionId,
            currentSessionAddress: { serverId: home.id, sessionId },
        });
        const result = await tools.getSessionTranscript({ sessionId, limit: 1 }, { serverId: home.id });
        expect(JSON.parse(result)).toMatchObject({
            ok: true, sessionId, items: [{ id: 'owners-message', text: 'The shared runbook is ready.' }],
        });
        expect(requestMock.mock.calls.map(([path]) => path.split('?')[0])).toContain(`/v2/sessions/${sessionId}`);
    });

    it.each([true, false])('settles a cold activity recap with delivered worker update %s', async (hasUpdate) => {
        const home = await upsertServerProfile({ serverUrl: 'https://activity-recap.example.test', name: 'Activity recap' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const sessionId = 'uncached-recap';
        const row = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: sessionId, seq: hasUpdate ? 1 : 0,
        }, { memoryEnabled: false }));
        const messagesPath = `/v1/sessions/${sessionId}/messages`;
        let bodyReads = 0;
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) return Response.json(row);
            if (path.split('?')[0] !== messagesPath) return undefined;
            bodyReads += 1;
            return Response.json({
                messages: hasUpdate ? [{
                    id: 'worker-update', seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'worker-event',
                        data: { type: 'worker-update', update: { v: 1, workerKind: 'session', workerId: 'worker',
                            ownerState: 'settled', wake: 'finished', headline: 'Worker finished', canInspect: true,
                            result: 'The runbook is ready.' } } } } },
                }] : [],
                hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
        });
        expect(storage.getState().sessionMessages[sessionId]).toBeUndefined();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const recap = () => createDefaultActionExecutor().execute('session.activity.get', { sessionId, view: 'recap' },
            { surface: 'ui', serverId: home.id });
        const expected = hasUpdate
            ? { status: 'ready', recap: { source: 'worker_update', body: 'The runbook is ready.', workerSessionId: 'worker' } }
            : { status: 'empty', recap: null };
        const result = await recap();
        expect(result).toMatchObject({ ok: true, result: expected });
        if (hasUpdate) {
            const { projectVoiceToolResultsForDelivery } = await import('@/voice/context/buildVoiceToolResultsFollowUp');
            const args = { actionId: 'session.activity.get', input: { sessionId, view: 'recap' } } as const;
            const [delivered] = projectVoiceToolResultsForDelivery([{ t: 'action_execute', args, result }], {
                shareFilePaths: false, shareSessionSummary: true, sharePermissionRequests: false,
            });
            expect(delivered.result).toMatchObject({ summary: expect.stringMatching(/recent.*older/i) });
        }
        expect(bodyReads).toBe(1);
        expect(storage.getState().sessionMessages[sessionId]).toBeUndefined();

        const { sync } = await import('./sync');
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: home.id, forceRefresh: true, hydrateMessages: true, awaitMessageHydration: true,
        })).resolves.toMatchObject({ kind: 'available' });
        expect(storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(true);
        const readsAfterOpening = bodyReads;
        await expect(recap()).resolves.toMatchObject({ ok: true, result: expected });
        expect(bodyReads).toBe(readsAfterOpening);
    });

    it('tells Voice when an empty recap only covers recent transcript messages', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://bounded-recap.example.test', name: 'Bounded recap' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const sessionId = 'bounded-recap';
        const row = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: sessionId, seq: 101,
        }, { memoryEnabled: false }));
        requestMock.mockImplementation(async (path: string) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) return Response.json(row);
            if (path.split('?')[0] !== `/v1/sessions/${sessionId}/messages`) return undefined;
            return Response.json({
                messages: Array.from({ length: 100 }, (_, i) => ({
                    id: `message-${i + 2}`, seq: i + 2, localId: null, sidechainId: null, createdAt: i + 2, updatedAt: i + 2,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'A recent message' } } },
                })),
                hasMore: true, nextBeforeSeq: 2, nextAfterSeq: null,
            });
        });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { projectVoiceToolResultsForDelivery } = await import('@/voice/context/buildVoiceToolResultsFollowUp');
        const args = { actionId: 'session.activity.get', input: { sessionId, view: 'recap' } } as const;
        const result = await createDefaultActionExecutor().execute(args.actionId, args.input, { surface: 'ui', serverId: home.id });
        expect(result).toMatchObject({ ok: true, result: { status: 'empty' } });
        const [delivered] = projectVoiceToolResultsForDelivery([{ t: 'action_execute', args, result }], {
            shareFilePaths: false, shareSessionSummary: true, sharePermissionRequests: false,
        });
        expect(delivered.result).toMatchObject({ summary: expect.stringMatching(/recent.*older/i) });
    });

    it('settles a cancelled cold recap while its transcript read waits', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://cancel-recap.example.test', name: 'Cancel recap' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const sessionId = 'cancel-recap';
        const row = createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, seq: 1 }, { memoryEnabled: false }));
        let transcriptSignal: AbortSignal | null | undefined;
        requestMock.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) return Response.json(row);
            if (path.split('?')[0] !== `/v1/sessions/${sessionId}/messages`) return undefined;
            transcriptSignal = init?.signal;
            return await new Promise<Response>((_resolve, reject) => {
                transcriptSignal?.addEventListener('abort', () => reject(transcriptSignal?.reason), { once: true });
            });
        });
        const controller = new AbortController();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const recap = createDefaultActionExecutor().execute('session.activity.get', { sessionId, view: 'recap' },
            { surface: 'ui', serverId: home.id, signal: controller.signal });
        await waitForAssertion(() => expect(transcriptSignal).toBeDefined());
        controller.abort();
        await expect(recap).rejects.toMatchObject({ name: 'AbortError' });
        expect(transcriptSignal?.aborted).toBe(true);
    });

    it('returns the canonical marked awareness projection when activity explicitly requests it', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://activity-awareness-view.example.test', name: 'Activity Awareness View' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest({ token: tokenForSub('awareness-account') });
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('awareness-account'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        // The shared Action executor captures a real Home/Account authority before it dispatches.
        // Supply that authority instead of relaxing it, so this exercises the production path.
        runtimeFetchMock.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/auth/ping') return Response.json({ success: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 });
            if (path.startsWith('/v2/sessions')) return requestMock(path);
            return new Response(null, { status: 404 });
        });
        requestMock.mockResolvedValue(new Response(JSON.stringify({ session: {
            id: 'activity-awareness-view', createdAt: 1, updatedAt: 2, seq: 3,
            active: false, activeAt: 2, encryptionMode: 'plain', dataEncryptionKey: null,
            metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'host' }),
            agentStateVersion: 0, agentState: null, share: null,
            latestTurnStatus: 'failed', latestTurnStatusObservedAt: 2,
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');

        const execution = await createDefaultActionExecutor().execute('session.activity.get', {
            sessionId: 'activity-awareness-view', view: 'awareness',
        }, { surface: 'ui', serverId: home.id });

        expect(execution).toMatchObject({
            ok: true,
            result: {
                v: 1,
                sessionId: 'activity-awareness-view',
                lifecycle: 'failed',
            },
        });
        expect(execution.ok && execution.result).not.toHaveProperty('ok');
        expect(execution.ok && execution.result).not.toHaveProperty('messageCounts');
        expect(requestMock.mock.calls.map(([path]) => path)).toEqual(['/v2/sessions/activity-awareness-view']);
    });

    it('refuses an unqualified activity read when the session id exists on more than one known Home', async () => {
        const homeA = await upsertServerProfile({ serverUrl: 'https://activity-home-a.example.test', name: 'Activity Home A' });
        const homeB = await upsertServerProfile({ serverUrl: 'https://activity-home-b.example.test', name: 'Activity Home B' });
        await setActiveServerId(homeA.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        storage.setState(() => ({
            ordinarySessionListMembershipByServerId: {
                [homeA.id]: ['shared-activity'],
                [homeB.id]: ['shared-activity'],
            },
        }) as never);
        const { getSessionActivityForVoiceTool } = await import('@/voice/tools/actionImpl/sessionActivity');

        // Ambiguity is settled before acquisition: the focused Home is never substituted for the
        // Home the caller failed to qualify, and nothing is read from either Home.
        await expect(getSessionActivityForVoiceTool({ sessionId: 'shared-activity' })).resolves.toEqual({
            ok: false, errorCode: 'session_ambiguous', errorMessage: 'session_ambiguous', sessionId: 'shared-activity',
        });
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('omits permission identities when exact-Home activity observes only pending counts', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://awareness-counts.example.test', name: 'Awareness Counts' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        storage.setState((state) => ({
            settings: { ...state.settings, voice: { ...state.settings.voice, privacy: {
                ...state.settings.voice.privacy, sharePermissionRequests: true,
            } } },
        }) as never);
        const now = Date.now();
        requestMock.mockResolvedValue(new Response(JSON.stringify({ session: {
            id: 'counts-only-awareness', createdAt: 1, updatedAt: now, seq: 3,
            active: true, activeAt: now, encryptionMode: 'plain', dataEncryptionKey: null,
            metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'host' }),
            agentStateVersion: 0, agentState: null, share: null,
            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0,
            pendingRequestObservedAt: now,
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

        const { getSessionActivityForVoiceTool } = await import('@/voice/tools/actionImpl/sessionActivity');
        const result = await getSessionActivityForVoiceTool({ sessionId: 'counts-only-awareness', serverId: home.id });

        expect(result).toMatchObject({ ok: true, permissionRequired: true, blocked: true });
        expect(result).not.toHaveProperty('permissionRequestIds');
    });

    it('keeps retained-window counts ancillary to acquired activity', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://retained-awareness.example.test', name: 'Retained Awareness' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        requestMock.mockImplementation(async () => new Response(JSON.stringify({ session: {
            id: 'retained-awareness', createdAt: 1, updatedAt: 2, seq: 3,
            active: false, activeAt: 2, encryptionMode: 'plain', dataEncryptionKey: null,
            metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'host' }),
            agentStateVersion: 0, agentState: null, share: null,
            latestTurnStatus: 'failed', latestTurnStatusObservedAt: 2,
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const { getSessionActivityForVoiceTool } = await import('@/voice/tools/actionImpl/sessionActivity');
        const before = await getSessionActivityForVoiceTool({ sessionId: 'retained-awareness', serverId: home.id });
        expect(before).toMatchObject({ ok: true });
        const messages: Message[] = [
            { id: 'm1', kind: 'user-text', text: 'Hi', localId: null, createdAt: 1 },
            { id: 'm2', kind: 'agent-text', text: 'Hello', localId: null, createdAt: 2 },
        ];
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        storage.setState((state) => ({ sessionMessages: { ...state.sessionMessages, 'retained-awareness': {
            messageIdsOldestFirst: messages.map((message) => message.id), messagesById, messagesMap: messagesById,
            reducerState: createReducer(), latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null,
            messagesVersion: 0, isLoaded: true,
        } } }));
        const retained = await getSessionActivityForVoiceTool({ sessionId: 'retained-awareness', serverId: home.id });
        expect(retained).toMatchObject({ ...before, messageCounts: { total: 2, user: 1, assistant: 1 } });
    });

    it('bounds the retained-window counts by the requested activity window', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://windowed-awareness.example.test', name: 'Windowed Awareness' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        requestMock.mockImplementation(async () => new Response(JSON.stringify({ session: {
            id: 'windowed-awareness', createdAt: 1, updatedAt: 2, seq: 3,
            active: false, activeAt: 2, encryptionMode: 'plain', dataEncryptionKey: null,
            metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'host' }),
            agentStateVersion: 0, agentState: null, share: null,
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const now = Date.now();
        const messages: Message[] = [
            { id: 'm1', kind: 'user-text', text: 'An hour ago', localId: null, createdAt: now - 3_600_000 },
            { id: 'm2', kind: 'agent-text', text: 'Just now', localId: null, createdAt: now },
        ];
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        storage.setState((state) => ({ sessionMessages: { ...state.sessionMessages, 'windowed-awareness': {
            messageIdsOldestFirst: messages.map((message) => message.id), messagesById, messagesMap: messagesById,
            reducerState: createReducer(), latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null,
            messagesVersion: 0, isLoaded: true,
        } } }));
        const { getSessionActivityForVoiceTool } = await import('@/voice/tools/actionImpl/sessionActivity');

        // The released field counts what this host retains. `windowSeconds` narrows that same
        // retained window rather than being accepted and ignored, and never fetches history.
        const windowed = await getSessionActivityForVoiceTool({
            sessionId: 'windowed-awareness', serverId: home.id, windowSeconds: 60,
        });
        expect(windowed).toMatchObject({ messageCounts: { total: 1, user: 0, assistant: 1 } });

        const unbounded = await getSessionActivityForVoiceTool({ sessionId: 'windowed-awareness', serverId: home.id });
        expect(unbounded).toMatchObject({ messageCounts: { total: 2, user: 1, assistant: 1 } });
    });

    it('preserves malformed acquisition errors in the activity Action', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://awareness.example.test', name: 'Awareness' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        requestMock.mockImplementation(async () => new Response('{}', {
            status: 200, headers: { 'Content-Type': 'application/json' },
        }));
        const { getSessionActivityForVoiceTool } = await import('@/voice/tools/actionImpl/sessionActivity');
        await expect(getSessionActivityForVoiceTool({ sessionId: 'malformed-awareness', serverId: home.id }))
            .resolves.toMatchObject({ ok: false, errorCode: 'invalid_response' });
    });

    it('settles caller cancellation while shared activity hydration remains pending', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://cancel-awareness.example.test', name: 'Cancel Awareness' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        let finishRequest!: (response: Response) => void;
        requestMock.mockImplementation(() => new Promise<Response>((resolve) => { finishRequest = resolve; }));
        const { getSessionActivityForVoiceTool } = await import('@/voice/tools/actionImpl/sessionActivity');
        const controller = new AbortController();
        const result = getSessionActivityForVoiceTool({ sessionId: 'cancel-awareness', serverId: home.id, signal: controller.signal });
        await waitForAssertion(() => expect(requestMock).toHaveBeenCalled());
        controller.abort();
        try {
            const settlement = await Promise.race([result, new Promise((resolve) => setTimeout(() => resolve('still_pending'), 50))]);
            expect(settlement).toMatchObject({ ok: false, errorCode: 'tool_cancelled' });
        } finally {
            requestMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }));
            finishRequest(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }));
            await result;
        }
    });

    beforeEach(async () => {
        storage.setState(initialStorageState, true);
        kvStore.clear();
        appStateAddListener.mockClear();
        requestMock.mockReset();
        runtimeFetchMock.mockReset();
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const target = new URL(url);
            if (target.pathname === '/v2/session-organization') return Response.json(SessionOrganizationSnapshotResponseSchema.parse({
                snapshot: { schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION, version: 0, pins: [], folders: [],
                    folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] },
            }));
            if (target.pathname === '/v1/auth/ping') return Response.json({ success: true });
            if (target.pathname === '/v1/account/profile') {
                const authorization = new Headers(init?.headers).get('authorization');
                const accountId = authorization?.startsWith('Bearer ') ? parseToken(authorization.slice(7)) : null;
                return accountId ? Response.json(AccountProfileSchema.parse({ id: accountId }))
                    : Response.json({ error: 'invalid_token' }, { status: 401 });
            }
            if (target.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (target.pathname === '/v1/account/encryption/currentness') return Response.json({
                mode: 'plain', version: 1, updatedAt: 0, signingKeyFingerprint: null, contentKeyFingerprint: null,
            });
            if (target.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
            // The route spy owns Session HTTP; unrelated real restore readers use
            // the same network boundary without contaminating route assertions.
            if (!/^\/v[12]\/sessions(?:\/|$)/.test(target.pathname)) return new Response('{}', { status: 404 });
            const response = await requestMock(target.pathname + target.search, init);
            if (response) return response;
            if (target.pathname === '/v2/sessions' || target.pathname === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (target.pathname === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
            return new Response('{}', { status: 404 });
        });
        resetSessionSurfaceVisibilityForTests();

        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
        const { sync } = await import('./sync');
        sync.disconnectServer();
        await applySelectedHomeForSessionListTest();
    });

    it('keeps a wake reconciliation open until its real message hydration completes', async () => {
        const sessionId = 'await_muted_wake_messages';
        const home = await upsertServerProfile({ serverUrl: 'https://wake.example', name: 'Wake Home' });
        await setActiveServerId(home.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a') });
        Reflect.set(sync, 'encryption', null);
        Reflect.set(sync, 'messagesSync', new Map());
        let releaseMessages!: (value: Response) => void;
        const messages = new Promise<Response>((resolve) => { releaseMessages = resolve; });
        let messageRequestStarted = false;
        requestMock.mockImplementation(async (path: string) => {
            if (path === `/v2/sessions/${sessionId}`) return Response.json({
                session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, updatedAt: 2 }),
            });
            messageRequestStarted = true;
            return messages;
        });
        let settled = false;
        const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, {
            forceRefresh: true, hydrateMessages: true, awaitMessageHydration: true,
        }).then((result) => { settled = true; return result; });
        try {
            await vi.waitFor(() => expect(messageRequestStarted).toBe(true));
            expect(settled).toBe(false);
        } finally {
            releaseMessages(new Response(JSON.stringify({ messages: [], hasMore: false, nextBeforeSeq: null }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }));
            await hydration;
        }
        expect(settled).toBe(true);
        expect(storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(true);
    });

    it('clears server-scoped session-list row/index caches on disconnect', async () => {
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://server-a.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(activeServerId).toBeTruthy();

        const cachedSession = createSession({ sessionId: 's_cached_1' });
        storage.getState().applySessions([{ ...cachedSession, serverId: activeServerId }]);
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        storage.getState().applyServerScopedSessionListRows(activeServerId, [
            buildSessionListRenderableFromSession({ ...cachedSession, serverId: activeServerId }),
        ], { source: 'ordinary', mode: 'append' });
        expect(storage.getState().sessionListRowsByServerId?.[activeServerId]).toBeDefined();
        expect(storage.getState().sessionListIndexByServerId?.[activeServerId]).toBeDefined();

        const { sync } = await import('./sync');
        sync.disconnectServer();

        expect(storage.getState().sessionListRowsByServerId?.[activeServerId]).toBeUndefined();
        expect(storage.getState().sessionListIndexByServerId?.[activeServerId]).toBeUndefined();
    });

    it('clears stale transcript array caches on disconnect', async () => {
        const { useSessionMessages } = await import('./domains/state/storage');
        const sessionId = 'cached_transcript_session';
        const messagesById = {
            'm-old': { id: 'm-old', kind: 'user-text', localId: null, createdAt: 1, text: 'cached' } as any,
        };
        storage.setState((state) => ({
            ...state,
            sessionMessages: {
                ...state.sessionMessages,
                [sessionId]: {
                    messageIdsOldestFirst: ['m-old'],
                    messagesById,
                    messagesMap: messagesById,
                    reducerState: {} as any,
                    latestThinkingMessageId: null,
                    latestThinkingMessageActivityAtMs: null,
                    messagesVersion: 1,
                    isLoaded: true,
                },
            },
        }));
        const hook = await renderHook(() => useSessionMessages(sessionId), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        const cached = hook.getCurrent().messages;
        expect(cached).toHaveLength(1);

        const { sync } = await import('./sync');
        await act(async () => {
            sync.disconnectServer();
            storage.getState().resetSessionMessages(sessionId);
        });

        const afterDisconnectReset = (await hook.rerender()).messages;
        expect(hook.getCurrent().isLoaded).toBe(false);
        expect(afterDisconnectReset).toEqual([]);

        await hook.unmount();
    });

    it('keeps the current transcript visible while pinned catch-up refreshes in the background', async () => {
        const sessionId = 'pinned_tail_reset_session';
        storage.getState().applySessions([{ ...createSession({ sessionId }), seq: 100 }]);
        storage.getState().resetSessionMessages(sessionId);

        const transcriptMessagesById = {
            'm-old': { id: 'm-old', kind: 'user-text', localId: null, seq: 1, createdAt: 1, text: 'cached' } as any,
        };
        storage.setState((state) => ({
            ...state,
            sessionMessages: {
                ...state.sessionMessages,
                [sessionId]: {
                    ...(state.sessionMessages[sessionId] as any),
                    messageIdsOldestFirst: ['m-old'],
                    messagesById: transcriptMessagesById,
                    messagesMap: transcriptMessagesById,
                    latestThinkingMessageId: null,
                    latestThinkingMessageActivityAtMs: null,
                    messagesVersion: 1,
                    isLoaded: true,
                },
            },
        }));


        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).isForeground = true;
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).sessionMaterializedMaxSeqById = { [sessionId]: 1 };
        (sync as any).syncTuning = {
            ...(sync as any).syncTuning,
            messageLargeGapSeq: 1,
            messageMaxIncrementalPagesOnResume: 1,
            messageForceSnapshotOfflineMs: 30 * 60 * 1000,
        };
        const fixture = await createEncryptedSessionFixture(sessionId);
        await fixture.encryption.initializeSessions(new Map([[sessionId, fixture.dataKey]]));
        Reflect.set(sync, 'encryption', fixture.encryption);
        const freshCiphertext = await fixture.encryption.getSessionEncryption(sessionId)!.encryptRaw({
            role: 'agent', content: { type: 'output', data: {
                type: 'user', uuid: 'uuid_fresh_1', parentUuid: null, isSidechain: false,
                message: { role: 'user', content: 'fresh' },
            } }, meta: { source: 'cli' },
        });
        let resolveRequest!: (response: Response) => void;
        const requestPromise = new Promise<Response>((resolve) => {
            resolveRequest = resolve;
        });
        requestMock.mockReturnValueOnce(requestPromise);

        markSessionSurfaceVisible(sessionId);
        const fetchPromise = (sync as any).fetchMessages(sessionId);

        expect(storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst).toEqual(['m-old']);

        resolveRequest(
            new Response(
                JSON.stringify({
                    messages: [
                        {
                            id: 'm-new',
                            seq: 125,
                            localId: null,
                            content: { t: 'encrypted', c: freshCiphertext },
                            createdAt: 2,
                            updatedAt: 2,
                        },
                    ],
                    hasMore: false,
                    nextBeforeSeq: null,
                    nextAfterSeq: null,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        try {
            await fetchPromise;

            expect(storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst).toHaveLength(2);
            expect(storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst?.[0]).toBe('m-old');
        } finally {
            markSessionSurfaceHidden(sessionId);
        }
    });

    it('persists session materialization progress in the active account/server scope', async () => {
        const scope: AccountSettingsScope = { serverId: 'server-a', accountId: 'account-a' };
        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.pendingSettingsScope = scope;
        syncInternals.sessionMaterializedMaxSeqById = {};
        syncInternals.sessionMaterializedMaxSeqDirty = false;

        syncInternals.markSessionMaterializedMaxSeq('session-a', 7);
        syncInternals.flushSessionMaterializedMaxSeq();

        expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({ 'session-a': 7 });
        expect(loadSessionMaterializedMaxSeqById()).toEqual({});
    });

    it('flushes pending session materialization progress before clearing the account/server scope', async () => {
        const scope: AccountSettingsScope = { serverId: 'server-a', accountId: 'account-a' };
        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.pendingSettingsScope = scope;
        syncInternals.sessionMaterializedMaxSeqById = {};
        syncInternals.sessionMaterializedMaxSeqDirty = false;

        syncInternals.markSessionMaterializedMaxSeq('session-a', 9);
        syncInternals.clearActiveAccountSettingsScope();

        expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({ 'session-a': 9 });
        expect(loadSessionMaterializedMaxSeqById()).toEqual({});
        expect(syncInternals.sessionMaterializedMaxSeqById).toEqual({});
        expect(syncInternals.sessionMaterializedMaxSeqFlushTimer).toBeNull();
    });

    it('resets account settings sync status when clearing the account/server scope', async () => {
        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        storage.getState().setAccountSettingsSyncStatus({
            state: 'failed',
            message: 'stale settings sync failure',
            retryable: true,
            kind: 'network',
            at: 123,
        });

        syncInternals.clearActiveAccountSettingsScope();

        expect(storage.getState().accountSettingsSyncStatus).toEqual({ state: 'idle', lastSyncedAt: null });
    });

    it('flushes old session materialization progress before activating a new account/server scope', async () => {
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://server-a.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(serverId).toBeTruthy();

        const oldScope: AccountSettingsScope = { serverId, accountId: 'account-a' };
        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.pendingSettingsScope = oldScope;
        syncInternals.sessionMaterializedMaxSeqById = {};
        syncInternals.sessionMaterializedMaxSeqDirty = false;

        syncInternals.markSessionMaterializedMaxSeq('session-a', 11);
        await syncInternals.activateAccountSettingsScope('account-b');

        expect(loadSessionMaterializedMaxSeqById(oldScope)).toEqual({ 'session-a': 11 });
        expect(syncInternals.pendingSettingsScope).toEqual({ serverId, accountId: 'account-b' });
        expect(syncInternals.sessionMaterializedMaxSeqById).toEqual({});
        expect(syncInternals.sessionMaterializedMaxSeqFlushTimer).toBeNull();
    });

    it('resets stale account settings sync status when activating a new account/server scope', async () => {
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://server-a.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        storage.getState().setAccountSettingsSyncStatus({
            state: 'retrying',
            message: 'previous scope retry',
            retryable: true,
            kind: 'server',
            at: 123,
            failuresCount: 2,
            nextRetryAt: 456,
        });

        await syncInternals.activateAccountSettingsScope('account-b');

        expect(storage.getState().accountSettingsSyncStatus).toEqual({ state: 'idle', lastSyncedAt: null });
    });

    it('refuses an immutable account-settings mutation when the account changes during preflush', async () => {
        const { sync } = await import('./sync');
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' };
        const requested = createDeferred<void>();
        const response = createDeferred<Response>();
        Reflect.set(sync, 'pendingSettingsScope', scope);
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (path === '/v1/auth/ping') return Response.json({ success: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') { requested.resolve(); return response.promise; }
            return defaultFetch(url, init);
        });
        const operation = sync.applyAccountSettingsMutation({
            operations: [{ op: 'set', key: 'analyticsOptOut', value: true }],
        }, scope);
        const refusal = expect(operation).rejects.toThrow('Account settings scope changed while mutating settings');
        await requested.promise;
        await (sync as any).activateAccountSettingsScope('account-b');
        response.resolve(Response.json({ content: { t: 'plain', v: {} }, version: 7 }));
        await refusal;
        expect(runtimeFetchMock.mock.calls.some(([url, init]) => new URL(String(url)).pathname === '/v2/account/settings'
            && init?.method === 'POST')).toBe(false);
    });

    it('refuses a retained one-shot mutation before preflush when its rendered Account scope retired', async () => {
        const { sync } = await import('./sync');
        const serverId = getActiveServerSnapshot().serverId;
        await (sync as any).activateAccountSettingsScope('account-b');
        runtimeFetchMock.mockClear();
        await expect(sync.mutateAccountSettingsOnce({
            expectedSettingsScope: { serverId, accountId: 'account-a' },
            expectedSettingsVersion: 7,
            mutate: (raw) => ({ settings: { ...raw, analyticsOptOut: true }, value: undefined }),
        })).rejects.toThrow('Account settings scope changed before mutating settings');
        expect(runtimeFetchMock).not.toHaveBeenCalled();
    });

    it('hydrates e2ee session encryption on deep link before sessions snapshot fetch', async () => {
        const sessionId = 'deep_link_session';
        const encryptedFixture = await createEncryptedSessionFixture(sessionId);
        await applyEncryptedHomeForSessionListTest(encryptedFixture.credentials);
        storage.getState().applySessions([{ ...createSession({ sessionId }), createdAt: 1, updatedAt: 1, activeAt: 1 }]);
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');

        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;

        requestMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    session: {
                        id: sessionId,
                        createdAt: 1,
                        updatedAt: 2,
                        seq: 3,
                        active: true,
                        activeAt: 2,
                        encryptionMode: 'e2ee',
                        dataEncryptionKey: encryptedFixture.row.dataEncryptionKey,
                        metadataVersion: 1,
                        metadata: encryptedFixture.row.metadata,
                        agentStateVersion: 1,
                        agentState: encryptedFixture.row.agentState,
                        share: null,
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });

        const sessionByIdCalls = requestMock.mock.calls.filter(
            (call) => call?.[0] === `/v2/sessions/${sessionId}`,
        );
        expect(sessionByIdCalls).toHaveLength(1);
        expect((sync as any).activeServerSessionIds.has(sessionId)).toBe(true);
    });

    it.each(['available', 'forbidden', 'account_retired'] as const)(
        'keeps a missing transcript reader loading until exact hydration settles %s',
        async (outcome) => {
            const sessionId = `transcript_reader_pending_${outcome}`;
            const fixture = await createEncryptedSessionFixture(sessionId);
            const { sync } = await import('./sync');
            Reflect.set(sync, 'credentials', fixture.credentials);
            Reflect.set(sync, 'encryption', fixture.encryption);
            Reflect.set(sync, 'activeServerSessionIds', new Set([sessionId]));
            storage.getState().applySessions([createSession({ sessionId })]);
            const requested = createDeferred<void>();
            const response = createDeferred<Response>();
            requestMock.mockImplementation(async (path: string) => {
                if (path === `/v2/sessions/${sessionId}`) {
                    requested.resolve();
                    return response.promise;
                }
                if (path.startsWith(`/v1/sessions/${sessionId}/messages`)) {
                    return Response.json({ messages: [], hasMore: false, nextBeforeSeq: null });
                }
                return new Response(null, { status: 404 });
            });
            const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, {
                forceRefresh: true, hydrateMessages: false,
            });
            await requested.promise;
            const fetchMessages = Reflect.get(sync, 'fetchMessages') as (id: string) => Promise<void>;
            let readSettled = false;
            const reading = fetchMessages(sessionId).then(
                () => { readSettled = true; return null; },
                (error: unknown) => { readSettled = true; return error; },
            );
            try {
                // Let the real page pipeline reach its missing-reader boundary while
                // the by-ID HTTP response, and therefore reader installation, is held.
                await new Promise<void>((resolve) => setTimeout(resolve, 0));
                expect(readSettled).toBe(false);
                expect(storage.getState().getSessionTranscriptLoadIssue(sessionId)).toBeNull();
                expect(storage.getState().sessionMessages[sessionId]?.isLoaded).not.toBe(true);
                if (outcome === 'account_retired') {
                    const scope = storage.getState().profileScope;
                    if (!scope) throw new Error('Expected the restored Account scope');
                    storage.setState({ profileScope: { ...scope, accountId: 'replacement-account' } });
                }
            } finally {
                response.resolve(outcome !== 'forbidden'
                    ? Response.json({ session: fixture.row })
                    : Response.json({ error: 'forbidden' }, { status: 403 }));
                await hydration;
                await reading;
            }
            if (outcome === 'available') {
                expect(await reading).toBeNull();
                expect(storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(true);
                expect(storage.getState().getSessionTranscriptLoadIssue(sessionId)).toBeNull();
            } else if (outcome === 'forbidden') {
                expect(await reading).toMatchObject({ code: 'session_encryption_not_found' });
                expect(storage.getState().sessionMessages[sessionId]?.isLoaded).not.toBe(true);
                expect(storage.getState().getSessionTranscriptLoadIssue(sessionId)).toEqual({
                    kind: 'read_failed', errorCode: 'session_encryption_not_found',
                });
            } else {
                expect(await reading).toBeNull();
                expect(storage.getState().sessionMessages[sessionId]?.isLoaded).not.toBe(true);
                expect(storage.getState().getSessionTranscriptLoadIssue(sessionId)).toBeNull();
            }
        },
    );

    it('keeps retry semantics for missing encryption during a same-ID Session hydration on another Home', async () => {
        const sessionId = 'transcript_reader_other_home';
        const fixture = await createEncryptedSessionFixture(sessionId);
        const otherHome = await upsertServerProfile({ serverUrl: 'https://other-reader-home.test', name: 'Other Home' });
        const { sync } = await import('./sync');
        await applyEncryptedHomeForSessionListTest(fixture.credentials);
        Reflect.set(sync, 'encryption', fixture.encryption);
        Reflect.set(sync, 'activeServerSessionIds', new Set([sessionId]));
        storage.getState().applySessions([createSession({ sessionId })]);
        await TokenStorage.setCredentialsForServerUrl(otherHome.serverUrl, { serverId: otherHome.id }, fixture.credentials);
        const requested = createDeferred<void>();
        const response = createDeferred<Response>();
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const target = new URL(url);
            if (target.origin === otherHome.serverUrl && target.pathname === `/v2/sessions/${sessionId}`) {
                requested.resolve();
                return response.promise;
            }
            return defaultFetch(url, init);
        });
        const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: otherHome.id, forceRefresh: true, hydrateMessages: false,
        });
        await Promise.race([requested.promise, hydration.then(result => {
            throw new Error(`Hydration settled before its held HTTP response: ${JSON.stringify(result)}`);
        })]);
        const fetchMessages = Reflect.get(sync, 'fetchMessages') as (id: string) => Promise<void>;
        try {
            await expect(fetchMessages(sessionId)).rejects.toMatchObject({ code: 'session_encryption_not_found' });
            expect(storage.getState().getSessionTranscriptLoadIssue(sessionId)).toEqual({
                kind: 'read_failed', errorCode: 'session_encryption_not_found',
            });
        } finally {
            response.resolve(Response.json({ error: 'forbidden' }, { status: 403 }));
            await hydration;
        }
    });

    it('keeps a recipient with a missing envelope locked after exact-route hydration', async () => {
        const sessionId = 'recipient_missing_envelope_route';
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { sync } = await import('./sync');
        const secret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(secret);
        await encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(9)]]));
        await applyEncryptedHomeForSessionListTest({ token: tokenForSub('account-a'), secret: encodeBase64(secret, 'base64url') });
        Reflect.set(sync, 'encryption', encryption);
        Reflect.set(sync, 'activeServerSessionIds', new Set<string>());
        requestMock.mockImplementation(async (path: string) => new Response(JSON.stringify(
            path === '/v1/account/encryption/currentness'
                ? {
                    mode: 'e2ee', version: 1, updatedAt: 1,
                    signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'content-current',
                    recipientEnvelopeReadiness: { status: 'available' },
                }
                : {
                    session: {
                        id: sessionId, createdAt: 1, updatedAt: 2, seq: 3,
                        active: true, activeAt: 2, encryptionMode: 'e2ee', dataEncryptionKey: null,
                        metadataLayoutVersion: 0, metadataVersion: 1, metadata: 'encrypted-metadata',
                        agentStateVersion: 1, agentState: null,
                        share: { accessLevel: 'view', canApprovePermissions: false },
                    },
                },
        ), { status: 200, headers: { 'Content-Type': 'application/json' } }));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available', sessionId,
        });
        expect(storage.getState().sessions[sessionId]).toMatchObject({
            encryptedContentAvailability: 'encrypted_access_pending', metadata: null,
        });
        expect(encryption.getSessionEncryption(sessionId)).toBeNull();
    });

    it.each([
        { scenario: 'encrypted Account', mode: 'e2ee', availability: 'encrypted_access_pending' },
        { scenario: 'plain Account', mode: 'plain', availability: 'recipient_encryption_setup_required' },
        { scenario: 'absent or inaccessible Session', mode: 'e2ee', availability: null },
    ] as const)('settles a cold Team Session link for $scenario', async ({ mode, availability }) => {
        const sessionId = availability ? `team-shared-pending-${mode}` : 'team-session-not-found';
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { resolveSessionBlockedSurfaceState } = await import('@/components/sessions/shell/sessionBlockedSurfaceState');
        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        const fixture = await createEncryptedSessionFixture(sessionId);
        if (mode === 'e2ee') {
            await applyEncryptedHomeForSessionListTest(fixture.credentials);
        } else {
            const originalFetch = runtimeFetchMock.getMockImplementation()!;
            runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
                new URL(url).pathname === '/v1/account/encryption/currentness'
                    ? Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 0 }))
                    : originalFetch(url, init));
            await applySelectedHomeForSessionListTest();
        }
        const { serverId, serverUrl } = getActiveServerSnapshot();
        deleteServerFeaturesSnapshot({ serverId });
        const originalFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const target = new URL(url);
            return target.origin === serverUrl && target.pathname === '/v1/features'
                ? Response.json(createRootLayoutFeaturesResponse())
                : originalFetch(url, init);
        });
        const capabilities = projectLegacySessionAccessCapabilitiesV1({ level: 'edit' });
        const session = SessionCurrentProjectionRecordV1Schema.parse({
            ...fixture.row, metadataLayoutVersion: 1, agentState: null, dataEncryptionKey: null,
            responsibleAccountId: null, responsibleAccount: null,
            share: { accessLevel: 'edit', canApprovePermissions: false },
            effectiveAccess: {
                v: 1, level: 'edit', capabilities,
                sources: [{ kind: 'team', teamId: 'invited-team', requiredByTeamPolicy: false }],
            },
        });
        requestMock.mockImplementation(async (path: string) => {
            const target = new URL(path, serverUrl);
            if (target.pathname === `/v1/sessions/${sessionId}/turns`) {
                return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 2, turns: [] }));
            }
            if (target.pathname !== `/v2/sessions/${sessionId}`) return undefined;
            // The Home's legacy owner/direct negotiation hides Team-only Sessions.
            if (!availability || target.searchParams.get('accessProjectionVersion') !== '1') {
                return Response.json({ error: 'Session not found' }, { status: 404 });
            }
            return Response.json({ session });
        });

        const hook = await renderHook(() => useHydrateSessionForRoute(sessionId, 'cold-team-link', { serverId }));
        try {
            await vi.waitFor(() => {
                const route = hook.getCurrent();
                const session = storage.getState().sessions[sessionId];
                if (!availability) {
                    expect(route).toMatchObject({ kind: 'missing', sessionId, cause: 'not_found' });
                    expect(session).toBeUndefined();
                    return;
                }
                expect(route).toMatchObject({ kind: 'available', sessionId });
                expect(resolveSessionBlockedSurfaceState({
                    authSurfaceState: null, routeHydrationState: route, sessionPresent: Boolean(session),
                    contentAvailability: session?.encryptedContentAvailability,
                })).toEqual({ kind: 'content_blocked', availability });
                expect(session?.metadata).toBeNull();
            });
        } finally {
            await hook.unmount();
        }
    });

    it('settles a known locked recipient route and hook without a content cipher', async () => {
        const sessionId = 'settled_locked_recipient_route';
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { sync } = await import('./sync');
        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        Reflect.set(sync, 'encryption', await Encryption.create(new Uint8Array(32).fill(7)));
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a') });
        Reflect.set(sync, 'activeServerSessionIds', new Set([sessionId]));
        storage.getState().applySessions([{
            ...createSession({ sessionId }),
            metadataLayoutVersion: 0,
            accessLevel: 'view',
            encryptedContentAvailability: 'encrypted_access_pending',
        }]);

        const hook = await renderHook(() => useHydrateSessionForRoute(sessionId, 'locked-route'));
        try {
            expect(hook.getCurrent()).toMatchObject({ kind: 'available', sessionId });
            await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
                kind: 'available', sessionId,
            });
            expect(sessionReads()).toEqual([]);
        } finally {
            await hook.unmount();
        }
    });

    it('returns a retryable result when credentials are not yet available', async () => {
        const sessionId = 'deep_link_missing_creds';
        storage.getState().applySessions([createSession({ sessionId })]);
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');
        (sync as any).credentials = null;
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = null;

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'retryable_failure',
            sessionId,
            cause: 'unknown',
        });
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('falls back to a session-list snapshot when socket new-session hydration cannot prove active-list visibility', async () => {
        const sessionId = 'socket_new_session_needs_snapshot_reconcile';
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://active.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(activeServerId).toBeTruthy();

        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.credentials = { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        syncInternals.activeServerSessionIds = new Set<string>(['older-session']);
        syncInternals.hasFetchedSessionsSnapshotForActiveServer = true;
        syncInternals.encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockImplementation(async (path: string) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(path)
            ? Response.json({ sessions: [], nextCursor: null, hasNext: false })
            : new Response('temporary session hydrate failure', { status: 503 }));

        // Exact content hydration follows a live consumer, not an unseen socket row.
        markSessionSurfaceVisible(sessionId);
        onTestFinished(() => markSessionSurfaceHidden(sessionId));
        await syncInternals.handleUpdate({
            id: 'u_socket_new_session_reconcile',
            seq: 10,
            createdAt: 100,
            body: {
                t: 'new-session',
                id: sessionId,
                seq: 1,
                metadata: 'encrypted-metadata',
                metadataVersion: 2,
                agentState: 'encrypted-agent-state',
                agentStateVersion: 3,
                dataEncryptionKey: 'encrypted-data-key',
                encryptionMode: 'e2ee',
                active: true,
                activeAt: 100,
                createdAt: 90,
                updatedAt: 100,
            },
        });

        await waitForAssertion(() => {
            expect(requestMock).toHaveBeenCalledWith(
                `/v2/sessions/${sessionId}`,
                expect.objectContaining({ method: 'GET' }),
            );
        });
        await waitForAssertion(() => {
            expect(requestMock.mock.calls.some(([path]) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(String(path)))).toBe(true);
        });
    });

    it('refreshes the active session-list snapshot after socket new-session hydration even when the by-id row is locally indexed', async () => {
        const sessionId = 'socket_new_session_indexed_but_visible_list_stale';
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://active.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(activeServerId).toBeTruthy();

        storage.getState().applySessions([
            {
                ...createSession({ sessionId }),
                encryptionMode: 'plain',
                serverId: activeServerId,
            } as Session & { serverId: string },
        ]);
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const indexedSession = storage.getState().sessions[sessionId];
        if (!indexedSession) throw new Error('Expected indexed session fixture.');
        storage.getState().applyServerScopedSessionListRows(activeServerId, [
            buildSessionListRenderableFromSession(indexedSession),
        ], { source: 'ordinary', mode: 'append' });
        expect(
            storage.getState().sessionListIndexByServerId?.[activeServerId]?.some((item) => (
                item.type === 'session' && item.sessionId === sessionId
            )),
        ).toBe(true);

        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.credentials = { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        syncInternals.activeServerSessionIds = new Set<string>(['older-session']);
        syncInternals.hasFetchedSessionsSnapshotForActiveServer = true;
        syncInternals.encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockImplementation(async (path: string) => {
            if (path === `/v2/sessions/${sessionId}`) {
                return new Response(JSON.stringify({ session: {
                    id: sessionId,
                    seq: 2,
                    encryptionMode: 'plain',
                    dataEncryptionKey: null,
                    share: null,
                    metadata: JSON.stringify({ path: '/tmp/socket-indexed', host: 'local' }),
                    metadataVersion: 1,
                    agentState: null,
                    agentStateVersion: 1,
                    active: true,
                    activeAt: 120,
                    createdAt: 100,
                    updatedAt: 120,
                } }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (/^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(path)) return Response.json({
                sessions: [], nextCursor: null, hasNext: false,
            });
            return new Response('unexpected request', { status: 404 });
        });

        await syncInternals.hydrateSessionFromSocketUpdate(
            sessionId,
            'socket-new-session-reconcile',
            activeServerId,
        );

        expect(requestMock).toHaveBeenCalledWith(
            `/v2/sessions/${sessionId}`,
            expect.objectContaining({ method: 'GET' }),
        );
        expect(requestMock.mock.calls.some(([path]) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(String(path)))).toBe(true);
    });

    it('keeps the exact socket-created active row visible when the reconcile list refresh omits it', async () => {
        const sessionId = 'socket_new_session_exact_row_retained_after_stale_refresh';
        const olderSessionId = 'socket_new_session_stale_refresh_older_row';
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://active.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(activeServerId).toBeTruthy();

        storage.getState().applySessions([
            {
                ...createSession({ sessionId: olderSessionId }),
                encryptionMode: 'plain',
                serverId: activeServerId,
                metadata: { path: '/tmp/older-row', host: 'local' },
                metadataVersion: 1,
            } as Session & { serverId: string },
        ]);

        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.credentials = { token: tokenForSub('account-a') };
        syncInternals.activeServerSessionIds = new Set<string>([olderSessionId]);
        syncInternals.hasFetchedSessionsSnapshotForActiveServer = true;
        syncInternals.encryption = await Encryption.create(new Uint8Array(32).fill(7));

        const olderRow = createPlainSessionCurrentProjectionRecordFixture({
            id: olderSessionId, seq: 1, createdAt: 100, updatedAt: 100, active: true, activeAt: 100,
            archivedAt: null, metadata: { path: '/tmp/older-row', host: 'local' }, metadataVersion: 1,
            agentStateVersion: 0,
        });
        requestMock.mockImplementation(async (path: string) => {
            if (path === `/v2/sessions/${sessionId}`) {
                return new Response(JSON.stringify({
                    session: {
                        id: sessionId,
                        seq: 2,
                        encryptionMode: 'plain',
                        dataEncryptionKey: null,
                        metadata: JSON.stringify({ path: '/tmp/exact-socket-row', host: 'local' }),
                        metadataVersion: 1,
                        agentState: null,
                        agentStateVersion: 1,
                        active: true,
                        activeAt: 140,
                        archivedAt: null,
                        createdAt: 130,
                        updatedAt: 140,
                    },
                    observationCursor: 11,
                }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (path === `/v2/sessions/${olderSessionId}`) return Response.json({ session: olderRow, observationCursor: 10 });
            if (/^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(path)) return Response.json({
                sessions: [createCompactSessionListRowFixture(olderRow)], nextCursor: null, hasNext: false, observationCursor: 10,
            });
            return new Response('unexpected request', { status: 404 });
        });

        await syncInternals.hydrateSessionFromSocketUpdate(
            sessionId,
            'socket-new-session-reconcile',
            activeServerId,
        );

        expect(requestMock.mock.calls.some(([path]) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(String(path)))).toBe(true);
        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows[sessionId]).find(Boolean)?.metadata?.path).toBe('/tmp/exact-socket-row');
        expect(
            storage.getState().sessionListIndexByServerId?.[activeServerId]?.some((item) => (
                item.type === 'session' && item.sessionId === sessionId
            )),
        ).toBe(true);
    });

    it('replaces an older turn snapshot once when a terminal update needs its final anchors', async () => {
        const sessionId = 'terminal-turn-during-initial-read';
        const serverId = getActiveServerSnapshot().serverId!;
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const { sync } = await import('./sync');
        const readStarted = createDeferred<void>();
        const olderTurns = createDeferred<Response>();
        const completedTurns = buildSessionTurnsProjectionV1({ sessionId, updatedAt: 3, latestTurnId: 'turn-1', turns: [{
            turnId: 'turn-1', status: 'completed', startedAt: 1, updatedAt: 3, terminalAt: 3,
            transcriptAnchors: { startUserMessageSeq: 2, finalAssistantMessageSeq: 3 },
        }] });
        let turnsReads = 0;
        let firstSignal: AbortSignal | null | undefined;
        const initialSession = createSessionFixture({ id: sessionId, serverId, encryptionMode: 'plain',
            latestTurnId: 'turn-1', latestTurnStatus: 'in_progress' });
        storage.getState().applySessions([initialSession]);
        requestMock.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(
                storage.getState().sessions[sessionId]!,
            ));
            if (path === `/v1/sessions/${sessionId}/turns`) {
                turnsReads += 1;
                if (turnsReads === 1) {
                    firstSignal = init?.signal;
                    readStarted.resolve();
                    return olderTurns.promise;
                }
                return Response.json(completedTurns);
            }
            if (path.startsWith(`/v1/sessions/${sessionId}/messages`)) return Response.json({
                messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
            return undefined;
        });
        const initialRead = sync.ensureSessionVisibleForMessageRoute(sessionId, {
            forceRefresh: true, includeTurnsProjection: true, hydrateMessages: false,
        });
        const hydrate = Reflect.get(sync, 'hydrateSessionFromSocketUpdate') as (
            id: string, reason: 'socket-update-turn-projection', sourceServerId: string,
        ) => Promise<void>;
        try {
            await readStarted.promise;
            storage.getState().applySessions([{ ...storage.getState().sessions[sessionId]!,
                latestTurnStatus: 'completed', latestTurnStatusObservedAt: 3 }]);
            const terminalRead = hydrate(sessionId, 'socket-update-turn-projection', serverId);
            // Retire the older HTTP response after the push, as a slow server may do.
            olderTurns.resolve(Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 1, turns: [] })));
            await terminalRead;
            await initialRead;
            expect(storage.getState().sessions[sessionId]?.sessionTurns).toEqual(completedTurns);
            expect(firstSignal?.aborted).toBe(true);
            expect(turnsReads).toBe(2);
            expect(requestMock.mock.calls.some(([path]) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(String(path)))).toBe(false);
        } finally {
            olderTurns.resolve(Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 1, turns: [] })));
            await initialRead;
        }
    });

    it('fetches only delta turns when a turn ends while open or during reconnect instead of re-downloading full history', async () => {
        const sessionId = 'session_turn_delta_open_and_reconnect';
        const serverId = getActiveServerSnapshot().serverId!;
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const { sync } = await import('./sync');
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        const initialTurns = buildSessionTurnsProjectionV1({
            sessionId,
            updatedAt: 3000,
            latestTurnId: 'turn-3',
            turns: [
                {
                    turnId: 'turn-1', turnNumber: 1, status: 'completed', startedAt: 1000, updatedAt: 1500, terminalAt: 1500,
                    transcriptAnchors: { startUserMessageSeq: 1, finalAssistantMessageSeq: 2 },
                    rollback: { state: 'eligible', updatedAt: 1500 },
                },
                {
                    turnId: 'turn-2', turnNumber: 2, status: 'completed', startedAt: 2000, updatedAt: 2500, terminalAt: 2500,
                    transcriptAnchors: { startUserMessageSeq: 3, finalAssistantMessageSeq: 4 },
                },
                {
                    turnId: 'turn-3', turnNumber: 3, status: 'in_progress', startedAt: 3000, updatedAt: 3000,
                    transcriptAnchors: { startUserMessageSeq: 5 },
                },
            ],
        });
        const baseSession = createSessionFixture({
            id: sessionId,
            serverId,
            encryptionMode: 'plain',
            metadata: { path: '/tmp/turn-delta', host: 'local' },
            metadataVersion: 1,
            agentStateVersion: 1,
            agentState: { requests: { 'req-old': { tool: 'ask', arguments: {}, createdAt: 1200, turnId: 'turn-1' } } },
            latestTurnId: 'turn-3',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 3000,
            rollbackEligibleTurnStarts: [1],
            sessionTurns: initialTurns,
        });
        storage.getState().applySessions([baseSession]);

        const seenPaths: string[] = [];
        requestMock.mockImplementation(async (path: string) => {
            seenPaths.push(path);
            if (path.startsWith(`/v1/sessions/${sessionId}/turns`)) {
                const url = new URL(path, 'https://turn-delta.example.test');
                const updatedAfter = Number(url.searchParams.get('updatedAfter'));
                if (updatedAfter === 3000) {
                    return Response.json(buildSessionTurnsProjectionV1({
                        sessionId,
                        updatedAt: 4000,
                        latestTurnId: 'turn-3',
                        turns: [{
                            turnId: 'turn-3', turnNumber: 3, status: 'completed', startedAt: 3000, updatedAt: 4000, terminalAt: 4000,
                            transcriptAnchors: { startUserMessageSeq: 5, finalAssistantMessageSeq: 6 },
                        }],
                    }));
                }
                return Response.json(buildSessionTurnsProjectionV1({
                    sessionId,
                    updatedAt: 5000,
                    latestTurnId: 'turn-4',
                    turns: [{
                        turnId: 'turn-4', turnNumber: 4, status: 'completed', startedAt: 4500, updatedAt: 5000, terminalAt: 5000,
                        transcriptAnchors: { startUserMessageSeq: 7, finalAssistantMessageSeq: 8 },
                    }],
                }));
            }
            if (path.split('?')[0] === `/v2/sessions/${sessionId}`) {
                return Response.json(createPlainSessionByIdResponseFixture(storage.getState().sessions[sessionId]!));
            }
            return undefined;
        });

        // 1. Turn ends while Session is open (socket update + targeted turn-projection hydration).
        storage.getState().applySessions([{
            ...storage.getState().sessions[sessionId]!,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 4000,
        }], 'projection');
        const hydrate = Reflect.get(sync, 'hydrateSessionFromSocketUpdate') as (
            id: string, reason: 'socket-update-turn-projection', sourceServerId: string,
        ) => Promise<void>;
        await hydrate(sessionId, 'socket-update-turn-projection', serverId);

        expect(seenPaths.some(p => p.startsWith('/v2/sessions/'))).toBe(false);
        const firstTurnPaths = seenPaths.filter(p => p.includes('/turns'));
        expect(firstTurnPaths).toHaveLength(1);
        const firstUrl = new URL(firstTurnPaths[0]!, 'https://turn-delta.example.test');
        expect(firstUrl.pathname).toBe(`/v1/sessions/${sessionId}/turns`);
        expect(firstUrl.searchParams.get('updatedAfter')).toBe('3000');
        expect(firstUrl.searchParams.getAll('turnIds')).toEqual(expect.arrayContaining(['turn-3', 'turn-1']));
        const afterEnd = storage.getState().sessions[sessionId]!;
        expect(afterEnd.sessionTurns?.turns.map(t => [t.turnId, t.status, t.turnNumber])).toEqual([
            ['turn-1', 'completed', 1],
            ['turn-2', 'completed', 2],
            ['turn-3', 'completed', 3],
        ]);
        expect(afterEnd.rollbackEligibleTurnStarts).toEqual([1]);

        // 2. Turn ends during reconnect (projection updated latestTurnId/Status, route asks ensureSessionVisibleForMessageRoute).
        seenPaths.length = 0;
        storage.getState().applySessions([{
            ...storage.getState().sessions[sessionId]!,
            latestTurnId: 'turn-4',
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 5000,
        }], 'projection');
        const reconnectResult = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            hydrateMessages: false,
            includeTurnsProjection: true,
        });
        expect(reconnectResult.kind).toBe('available');
        expect(seenPaths.some(p => p.startsWith('/v2/sessions/'))).toBe(false);
        const secondTurnPaths = seenPaths.filter(p => p.includes('/turns'));
        expect(secondTurnPaths).toHaveLength(1);
        const secondUrl = new URL(secondTurnPaths[0]!, 'https://turn-delta.example.test');
        expect(secondUrl.pathname).toBe(`/v1/sessions/${sessionId}/turns`);
        expect(secondUrl.searchParams.get('updatedAfter')).toBe('4000');
        expect(secondUrl.searchParams.getAll('turnIds')).toEqual(expect.arrayContaining(['turn-4', 'turn-1']));
        const afterReconnect = storage.getState().sessions[sessionId]!;
        expect(afterReconnect.sessionTurns?.turns.map(t => [t.turnId, t.status, t.turnNumber])).toEqual([
            ['turn-1', 'completed', 1],
            ['turn-2', 'completed', 2],
            ['turn-3', 'completed', 3],
            ['turn-4', 'completed', 4],
        ]);
        expect(afterReconnect.rollbackEligibleTurnStarts).toEqual([1]);
    });

    it('keeps visible cached socket update hydration targeted instead of refreshing the active session-list snapshot', async () => {
        const sessionId = 'socket_visible_cached_update_targeted_hydration';
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://active.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(activeServerId).toBeTruthy();

        storage.getState().applyServerScopedSessionListRows(activeServerId, [
            {
                id: sessionId,
                seq: 1,
                createdAt: 100,
                updatedAt: 100,
                active: true,
                activeAt: 100,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp/visible-cached-update', host: 'local' },
                thinking: true,
                thinkingAt: 100,
                presence: 'online',
                hasUnreadMessages: false,
            },
        ], { source: 'ordinary', mode: 'replace' });
        markSessionSurfaceVisible(sessionId, activeServerId);

        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.credentials = { token: tokenForSub('account-a') };
        syncInternals.activeServerSessionIds = new Set<string>(['older-session']);
        syncInternals.hasFetchedSessionsSnapshotForActiveServer = true;
        syncInternals.encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockImplementation(async (path: string) => {
            if (path === `/v2/sessions/${sessionId}`) {
                return new Response(JSON.stringify({ session: {
                    id: sessionId,
                    seq: 2,
                    encryptionMode: 'plain',
                    dataEncryptionKey: null,
                    share: null,
                    metadata: JSON.stringify({ path: '/tmp/visible-cached-update', host: 'local' }),
                    metadataVersion: 2,
                    agentState: null,
                    agentStateVersion: 1,
                    active: false,
                    activeAt: 120,
                    createdAt: 100,
                    updatedAt: 120,
                } }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (/^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(path)) return Response.json({
                sessions: [], nextCursor: null, hasNext: false,
            });
            return new Response('unexpected request', { status: 404 });
        });

        try {
            await syncInternals.hydrateSessionFromSocketUpdate(
                sessionId,
                'socket-update-missing-session',
                activeServerId,
            );

            expect(requestMock).toHaveBeenCalledWith(
                `/v2/sessions/${sessionId}`,
                expect.objectContaining({ method: 'GET' }),
            );
            expect(requestMock.mock.calls.some(([path]) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(String(path)))).toBe(false);
        } finally {
            markSessionSurfaceHidden(sessionId);
        }
    });

    it('keeps shared-session visibility hydration targeted instead of refreshing the active session-list snapshot', async () => {
        const sessionId = 'share_visibility_targeted_hydration_only';
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://active.example.test', scope: 'tab' });
        await applySelectedHomeForSessionListTest();
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        expect(activeServerId).toBeTruthy();

        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.credentials = { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        syncInternals.activeServerSessionIds = new Set<string>();
        syncInternals.hasFetchedSessionsSnapshotForActiveServer = true;
        syncInternals.encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockResolvedValue(new Response(JSON.stringify({
            session: {
                id: sessionId,
                seq: 2,
                encryptionMode: 'plain',
                metadata: { path: '/tmp/share-targeted', host: 'local' },
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 1,
                active: true,
                activeAt: 120,
                createdAt: 100,
                updatedAt: 120,
                share: { id: 'share-targeted', accessLevel: 'edit' },
            },
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));

        await syncInternals.hydrateSessionFromSocketUpdate(
            sessionId,
            'share-visibility-change',
            activeServerId,
        );

        expect(requestMock).toHaveBeenCalledWith(
            `/v2/sessions/${sessionId}`,
            expect.objectContaining({ method: 'GET' }),
        );
        expect(requestMock.mock.calls.some(([path]) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(String(path)))).toBe(false);
    });

    it('does not refresh the active session-list snapshot after hydrating a non-active source-server socket update', async () => {
        const sessionId = 'socket_foreign_server_targeted_hydration';
        const scopedToken = tokenForSub('scoped-account');
        const activeServer = await upsertServerProfile({ serverUrl: 'https://active.example', name: 'Active' });
        const ownerServer = await upsertServerProfile({ serverUrl: 'https://scoped.example', name: 'Owner' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();

        const { sync } = await import('./sync');
        const syncInternals = sync as any;

        syncInternals.credentials = { token: tokenForSub('account-a') };
        syncInternals.activeServerSessionIds = new Set<string>();
        syncInternals.hasFetchedSessionsSnapshotForActiveServer = true;
        syncInternals.encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockRejectedValue(new Error('active request should not be used'));
        await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, { token: scopedToken });
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            new URL(url).pathname === `/v2/sessions/${sessionId}`
                ? Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                    id: sessionId, seq: 2, active: true, activeAt: 120, createdAt: 100, updatedAt: 120,
                    metadata: { path: '/tmp/foreign-targeted', host: 'owner' },
                }) })
                : defaultFetch(url, init));

        await syncInternals.hydrateSessionFromSocketUpdate(
            sessionId,
            'socket-new-session-reconcile',
            ownerServer.id,
        );

        expect(requestMock).not.toHaveBeenCalled();
        expectRuntimeFetchWithBearer(
            `https://scoped.example/v2/sessions/${sessionId}`,
            scopedToken,
        );
        expect(requestMock.mock.calls.some(([path]) => /^\/v2\/sessions(?:\/active)?(?:\?|$)/.test(String(path)))).toBe(false);
    });

    it('fast-paths a known encrypted session with metadata, encryption, and null agent state', async () => {
        const sessionId = 'known_session_null_agent_state';
        storage.getState().applySessions([
            {
                ...createSession({ sessionId }),
                metadata: { path: '/tmp/demo', host: 'local' },
                agentState: null,
            },
        ]);
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));
        await (sync as any).encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(8)]]));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('keeps a layout-v1 owner list row retryable when its by-id 404 is unparseable', async () => {
        const sessionId = 'layout1_owner_list_shell';
        storage.getState().applySessions([{
            ...createSession({ sessionId }),
            encryptionMode: 'plain',
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                summary: { text: 'Shared title', updatedAt: 1 },
            } as unknown as Session['metadata'],
            ownerMetadataView: null,
        }]);

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).encryption = null;
        requestMock.mockResolvedValue(new Response('missing', { status: 404 }));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'retryable_failure',
            sessionId,
            cause: 'unknown',
        });
        expect(storage.getState().sessions[sessionId]).toBeDefined();
        expect(requestMock).toHaveBeenCalledWith(
            `/v2/sessions/${sessionId}`,
            expect.objectContaining({ method: 'GET' }),
        );
    });

    it('fast-paths a layout-v1 participant from strict shared metadata without owner data', async () => {
        const sessionId = 'layout1_shared_participant';
        storage.getState().applySessions([{
            ...createSession({ sessionId }),
            encryptionMode: 'plain',
            accessLevel: 'view',
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                summary: { text: 'Shared title', updatedAt: 1 },
            } as unknown as Session['metadata'],
            ownerMetadataView: null,
        }]);

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).encryption = null;

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('classifies session-by-id reachability failures as server unavailable retry results', async () => {
        const sessionId = 'deep_link_server_unavailable';
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));

        const connectivityError = new TypeError('Network request failed');
        requestMock.mockRejectedValue(connectivityError);

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'retryable_failure',
            sessionId,
            cause: 'server_unavailable',
        });
    });

    it('returns a retryable result for an unparseable not-found body so deep links can recover', async () => {
        const sessionId = 'deep_link_missing_session';

        const { sync } = await import('./sync');

        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockResolvedValue(new Response('not found', { status: 404 }));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'retryable_failure',
            sessionId,
            cause: 'unknown',
        });
    });

    it.each(['plain', 'e2ee'] as const)(
        'does not restore a cross-device-deleted %s session from an older in-flight by-id hydration',
        async (encryptionMode) => {
            const sessionId = `voice_history_deleted_during_${encryptionMode}_hydration`;
            const fixture = await createEncryptedSessionFixture(sessionId);
            const { sync } = await import('./sync');
            Reflect.set(sync, 'credentials', fixture.credentials);
            Reflect.set(sync, 'encryption', fixture.encryption);
            Reflect.set(sync, 'activeServerSessionIds', new Set([sessionId]));
            await fixture.encryption.initializeSessions(new Map([[sessionId, fixture.dataKey]]));
            Reflect.set(sync, 'sessionDataKeys', new Map([[sessionId, fixture.dataKey]]));
            Reflect.set(sync, 'sessionDataKeyEnvelopes', new Map([[sessionId, fixture.row.dataEncryptionKey]]));
            storage.getState().applySessions([{ ...createSession({ sessionId }), encryptionMode }]);
            const requested = createDeferred<void>();
            const response = createDeferred<Response>();
            const decrypting = createDeferred<void>();
            const decryptRelease = createDeferred<void>();
            if (encryptionMode === 'e2ee') {
                const { subtle } = globalThis.crypto;
                const decrypt = subtle.decrypt.bind(subtle);
                const boundary = vi.spyOn(subtle, 'decrypt').mockImplementation(async (...args) => {
                    decrypting.resolve();
                    await decryptRelease.promise;
                    return decrypt(...args);
                });
                onTestFinished(() => boundary.mockRestore());
            }
            requestMock.mockImplementation(async () => { requested.resolve(); return response.promise; });
            const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true });
            await requested.promise;
            const staleResponse = Response.json({ session: encryptionMode === 'e2ee' ? fixture.row : {
                ...fixture.row, encryptionMode: 'plain', dataEncryptionKey: null,
                metadata: JSON.stringify({ path: '/repo', host: 'host' }), agentState: JSON.stringify({ controlledByUser: true }),
            } });
            if (encryptionMode === 'e2ee') {
                response.resolve(staleResponse);
                await decrypting.promise;
            }
            await (sync as any).handleUpdate({
                id: `delete-${encryptionMode}`, seq: 10, createdAt: 10,
                body: { t: 'delete-session', sid: sessionId },
            });
            expect(storage.getState().sessions[sessionId]).toBeUndefined();
            expect(fixture.encryption.getSessionEncryption(sessionId)).toBeNull();
            if (encryptionMode === 'plain') response.resolve(staleResponse);
            else decryptRelease.resolve();
            await expect(hydration).resolves.toMatchObject({ kind: 'awaiting_push', sessionId, errorCode: 'stale_response' });
            expect(storage.getState().sessions[sessionId]).toBeUndefined();
            expect((sync as any).sessionDataKeys.has(sessionId)).toBe(false);
            expect((sync as any).sessionDataKeyEnvelopes.has(sessionId)).toBe(false);
            expect(fixture.encryption.getSessionEncryption(sessionId)).toBeNull();
        },
    );

    it('requires fresh hydration when encryption changes during metadata decryption', async () => {
        const sessionId = 'deep_link_session_swap';
        const fixture = await createEncryptedSessionFixture(sessionId);
        const replacement = await Encryption.create(new Uint8Array(32).fill(7));
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', fixture.credentials);
        Reflect.set(sync, 'encryption', fixture.encryption);
        Reflect.set(sync, 'activeServerSessionIds', new Set<string>());
        storage.getState().applySessions([createSession({ sessionId })]);
        requestMock.mockImplementation(async () => Response.json({ session: fixture.row }));
        // The platform's asynchronous AES is the boundary.
        // Keep its actual implementation while replacing Account presentation.
        const { subtle } = globalThis.crypto;
        const decrypt = subtle.decrypt.bind(subtle);
        const boundary = vi.spyOn(subtle, 'decrypt').mockImplementation(async (...args) => {
            Reflect.set(sync, 'encryption', replacement);
            return decrypt(...args);
        });
        onTestFinished(() => boundary.mockRestore());
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'awaiting_push', sessionId, errorCode: 'stale_response',
        });
        expect(Reflect.get(sync, 'encryption')).toBe(replacement);
        expect(replacement.getSessionEncryption(sessionId)).toBeNull();
    });

    it('re-fetches a known session when forceRefresh is requested', async () => {
        const sessionId = 'known_session_force_refresh';
        const encryptedFixture = await createEncryptedSessionFixture(sessionId);
        await applyEncryptedHomeForSessionListTest(encryptedFixture.credentials);
        storage.getState().applySessions([{ ...createSession({ sessionId }), createdAt: 1, updatedAt: 1, activeAt: 1 }]);
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');

        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        requestMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    session: {
                        id: sessionId,
                        createdAt: 1,
                        updatedAt: 2,
                        seq: 3,
                        active: true,
                        activeAt: 2,
                        encryptionMode: 'e2ee',
                        dataEncryptionKey: encryptedFixture.row.dataEncryptionKey,
                        metadataVersion: 1,
                        metadata: encryptedFixture.row.metadata,
                        agentStateVersion: 1,
                        agentState: encryptedFixture.row.agentState,
                        share: null,
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const hydrated = await sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true });
        expect(hydrated, JSON.stringify(hydrated)).toMatchObject({
            kind: 'available',
            sessionId,
        });

        const sessionByIdCalls = requestMock.mock.calls.filter(
            (call) => call?.[0] === `/v2/sessions/${sessionId}`,
        );
        expect(sessionByIdCalls).toHaveLength(1);
    });

    it('uses its applied Home rather than staged selection for unqualified message-route hydration', async () => {
        const sessionId = 'unqualified_applied_route';
        const appliedCredentials = {
            token: tokenForSub('applied-account'),
        };
        const appliedSession = createPlainSessionCurrentProjectionRecordFixture({
            id: sessionId,
            createdAt: 1,
            updatedAt: 2,
            seq: 3,
            active: true,
            activeAt: 2,
            archivedAt: null,
            metadataVersion: 1,
            metadata: { path: '/repo', host: 'host' },
            agentStateVersion: 1,
        });
        const appliedHome = await upsertServerProfile({
            serverUrl: 'https://applied-route.example.test',
            name: 'Applied route',
        });
        const stagedHome = await upsertServerProfile({
            serverUrl: 'https://staged-route.example.test',
            name: 'Staged route',
        });
        await setActiveServerId(appliedHome.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest(appliedCredentials);
        await setActiveServerId(stagedHome.id, { scope: 'device' });

        const { sync } = await import('./sync');
        (sync as any).credentials = appliedCredentials;
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = null;
        requestMock.mockRejectedValue(new Error('the unavailable singleton must not be used'));
        runtimeFetchMock.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/auth/ping') {
                return Response.json({ success: true });
            }
            if (path === '/v1/account/encryption/currentness') {
                return Response.json({
                    mode: 'plain',
                    version: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                });
            }
            if (path === '/v2/sessions') {
                return Response.json({ sessions: [appliedSession], nextCursor: null, hasNext: false });
            }
            if (path !== `/v2/sessions/${sessionId}`) {
                return new Response(null, { status: 404 });
            }
            return Response.json({
                session: appliedSession,
            });
        });
        const {
            resetServerReachabilitySupervisors,
            startServerReachabilitySupervisor,
            waitForServerReachable,
        } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        await resetServerReachabilitySupervisors();
        onTestFinished(async () => {
            await resetServerReachabilitySupervisors();
        });
        await startServerReachabilitySupervisor({
            serverUrl: appliedHome.serverUrl,
            token: appliedCredentials.token,
        });
        await waitForServerReachable({
            serverUrl: appliedHome.serverUrl,
            token: appliedCredentials.token,
            timeoutMs: 1_000,
        });

        const result = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            forceRefresh: true,
            scopeCurrentness: () => true,
        });
        expect(result, JSON.stringify(result)).toMatchObject({ kind: 'available', sessionId, serverId: appliedHome.id });
        expect(requestMock).not.toHaveBeenCalled();
        expectRuntimeFetchWithBearer(
            `https://applied-route.example.test/v2/sessions/${sessionId}`,
            appliedCredentials.token,
        );
        expect(runtimeFetchMock.mock.calls.some(([url]) => (
            String(url).startsWith(stagedHome.serverUrl)
        ))).toBe(false);
    });

    it('re-fetches a known encrypted session when the stored record is still partially hydrated', async () => {
        const sessionId = 'known_session_partial_refresh';
        const encryptedFixture = await createEncryptedSessionFixture(sessionId);
        await applyEncryptedHomeForSessionListTest(encryptedFixture.credentials);
        storage.getState().applySessions([{ ...createSession({ sessionId }), updatedAt: 1 }]);
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');


        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).encryption = encryptedFixture.encryption;
        (sync as any).credentials = encryptedFixture.credentials;

        requestMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    session: {
                        id: sessionId,
                        createdAt: 1,
                        updatedAt: 2,
                        seq: 3,
                        active: true,
                        activeAt: 2,
                        encryptionMode: 'e2ee',
                        dataEncryptionKey: encryptedFixture.row.dataEncryptionKey,
                        metadataVersion: 1,
                        metadata: encryptedFixture.row.metadata,
                        agentStateVersion: 1,
                        agentState: encryptedFixture.row.agentState,
                        share: null,
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });

        expect(requestMock).toHaveBeenCalledWith(
            `/v2/sessions/${sessionId}`,
            expect.objectContaining({ method: 'GET' }),
        );
        const request = requestMock.mock.calls.find(([path]) => path === `/v2/sessions/${sessionId}`);
        expect(new Headers(request?.[1]?.headers).get('Authorization')).toBe(`Bearer ${tokenForSub('account-a')}`);
        expect(storage.getState().sessions[sessionId]?.metadata).toMatchObject({ path: '/repo', host: 'host' });
        expect(encryptedFixture.encryption.getSessionEncryption(sessionId)).not.toBeNull();
    });

    it('keeps a fully hydrated known encrypted session on the fast path', async () => {
        const sessionId = 'known_session_fast_path';
        storage.getState().applySessions([
            {
                ...createSession({ sessionId }),
                metadataVersion: 1,
                metadata: {
                    path: '/repo',
                    host: 'host',
                    machineId: 'machine-1',
                },
                agentStateVersion: 1,
                agentState: {
                    controlledByUser: true,
                    requests: {},
                    completedRequests: {},
                },
            } as Session,
        ]);
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');

        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));
        await (sync as any).encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(8)]]));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('keeps a fully hydrated known plaintext session on the fast path without an encryption lookup', async () => {
        const sessionId = 'known_plain_session_fast_path';
        storage.getState().applySessions([
            {
                ...createSession({ sessionId }),
                encryptionMode: 'plain',
                metadataVersion: 1,
                metadata: {
                    path: '/repo',
                    host: 'host',
                    machineId: 'machine-1',
                },
                agentStateVersion: 1,
                agentState: {
                    controlledByUser: true,
                    requests: {},
                    completedRequests: {},
                },
            } as Session,
        ]);
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');

        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).encryption = null;

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });
        expect(requestMock).not.toHaveBeenCalled();
        expect((sync as any).encryption).toBeNull();
    });

    it('hydrates through the preferred owner server when local cache maps the session to a non-active server', async () => {
        const sessionId = 'deep_link_scoped_owner';
        const scopedToken = tokenForSub('scoped-account');
        const activeServer = await upsertServerProfile({ serverUrl: 'https://active.example', name: 'Active' });
        const ownerServer = await upsertServerProfile({ serverUrl: 'https://scoped.example', name: 'Owner' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();

        storage.getState().applySessions([
            {
                ...createSession({ sessionId, serverId: ownerServer.id }),
                updatedAt: 1,
                encryptionMode: 'plain',
            },
        ]);
        storage.getState().resetSessionMessages(sessionId);
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const renderable = buildSessionListRenderableFromSession(storage.getState().sessions[sessionId] as Session);
        storage.getState().applyServerScopedSessionListRows(ownerServer.id, [renderable], {
            source: 'query',
            mode: 'append',
        });

        const { sync } = await import('./sync');

        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockRejectedValue(new Error('active request should not be used'));
        await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, { token: scopedToken });
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            new URL(url).pathname === `/v2/sessions/${sessionId}`
                ? Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                    id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                }) })
                : defaultFetch(url, init));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true })).resolves.toMatchObject({
            kind: 'available',
            sessionId,
            serverId: ownerServer.id,
        });

        expect(requestMock).not.toHaveBeenCalled();
        expectRuntimeFetchWithBearer(
            `https://scoped.example/v2/sessions/${sessionId}`,
            scopedToken,
        );
        expect(storage.getState().sessions[sessionId]?.serverId).toBe(ownerServer.id);
        expect(storage.getState().sessionListRowsByServerId?.[activeServer.id]?.[sessionId]).toBeUndefined();
        expect(
            storage.getState().sessionListIndexByServerId?.[activeServer.id]?.some(
                (item) => item.type === 'session' && item.sessionId === sessionId,
            ) ?? false,
        ).toBe(false);
        expect(storage.getState().sessionListRowsByServerId?.[ownerServer.id]?.[sessionId]).toBeDefined();
        expect(storage.getState().ordinarySessionListMembershipByServerId?.[ownerServer.id] ?? []).not.toContain(sessionId);
        expect((sync as any).activeServerSessionIds.has(sessionId)).toBe(false);
        expect((sync as any).encryption.getSessionEncryption(sessionId)).toBeNull();
    });

    it.each(['owner', 'active'] as const)('hydrates through an explicit serverId override with a retained row from the %s Home', async (retainedHome) => {
        const sessionId = 'deep_link_explicit_server';
        const scopedToken = tokenForSub('scoped-account');
        const activeServer = await upsertServerProfile({ serverUrl: 'https://active.example', name: 'Active' });
        const ownerServer = await upsertServerProfile({ serverUrl: 'https://scoped.example', name: 'Owner' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();

        storage.getState().applySessions([
            {
                ...createSession({ sessionId, serverId: retainedHome === 'owner' ? ownerServer.id : activeServer.id }),
                updatedAt: 1,
                encryptionMode: 'plain',
            },
        ]);
        const activeRowBefore = storage.getState().sessionListRowsByServerId[activeServer.id]?.[sessionId];
        if (retainedHome === 'active') expect(activeRowBefore).toBeDefined();
        const activeIndexHasSessionBefore = storage.getState().sessionListIndexByServerId[activeServer.id]?.some(
            (item) => item.type === 'session' && item.sessionId === sessionId,
        ) ?? false;
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');

        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockRejectedValue(new Error('active request should not be used'));
        await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, { token: scopedToken });
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            new URL(url).pathname === `/v2/sessions/${sessionId}`
                ? Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                    id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                }) })
                : defaultFetch(url, init));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true, serverId: ownerServer.id })).resolves.toMatchObject({
            kind: 'available',
            sessionId,
            serverId: ownerServer.id,
        });

        expect(requestMock).not.toHaveBeenCalled();
        expectRuntimeFetchWithBearer(
            `https://scoped.example/v2/sessions/${sessionId}`,
            scopedToken,
        );
        expect(storage.getState().sessions[sessionId]?.serverId).toBe(ownerServer.id);
        expect(storage.getState().sessionListRowsByServerId?.[activeServer.id]?.[sessionId]).toBe(activeRowBefore);
        expect(
            storage.getState().sessionListIndexByServerId?.[activeServer.id]?.some(
                (item) => item.type === 'session' && item.sessionId === sessionId,
            ) ?? false,
        ).toBe(activeIndexHasSessionBefore);
        expect(storage.getState().sessionListRowsByServerId?.[ownerServer.id]?.[sessionId]).toBeDefined();
        expect(storage.getState().ordinarySessionListMembershipByServerId?.[ownerServer.id] ?? []).not.toContain(sessionId);
        expect((sync as any).activeServerSessionIds.has(sessionId)).toBe(false);
        expect((sync as any).encryption.getSessionEncryption(sessionId)).toBeNull();
    });

    it('keeps exact-Home System Record runtime authority independent from focus and reuses its hydrated Session', async () => {
        const sessionId = 'system_record_scoped_owner';
        const scopedToken = tokenForSub('scoped-account');
        const activeServer = await upsertServerProfile({ serverUrl: 'https://active-system-record.example', name: 'Active' });
        const ownerServer = await upsertServerProfile({ serverUrl: 'https://scoped-system-record.example', name: 'Owner' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest({ token: tokenForSub('active-account') });
        storage.setState({ profileScope: { serverId: activeServer.id, accountId: 'active-account' } });

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('active-account'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = null;

        requestMock.mockRejectedValue(new Error('active request should not be used'));
        await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, { token: scopedToken });
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string) => {
            if (new URL(url).pathname === '/v1/auth/ping') {
                return Response.json({ success: true });
            }
            if (url !== `https://scoped-system-record.example/v2/sessions/${sessionId}`) {
                return defaultFetch(url);
            }
            return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                metadata: { path: '/repo', host: 'owner' },
            }) });
        });

        const address = { serverId: ownerServer.id, sessionId };
        await expect(sync.withSessionSystemRecordRuntime(address, async (runtime) => ({
            accountId: runtime.scope.accountId,
            serverId: runtime.session.serverId,
            contentContext: runtime.readContentContext(),
        }))).resolves.toEqual({
            status: 'ok',
            value: {
                accountId: 'scoped-account',
                serverId: ownerServer.id,
                contentContext: { mode: 'plain' },
            },
        });
        await expect(sync.withSessionSystemRecordRuntime(address, async (runtime) => runtime.session.id)).resolves.toEqual({
            status: 'ok',
            value: sessionId,
        });

        // A caller's captured request can reject before producing a response; the
        // real authority owner must retain its closed code without exposing detail.
        await expect(sync.withSessionSystemRecordRuntime(address, async () => {
            throw Object.assign(new Error('private request detail'), { code: 'forbidden' });
        })).resolves.toEqual({ status: 'forbidden' });
        await expect(sync.withSessionSystemRecordRuntime(address, async () => {
            throw new Error('private unexpected detail');
        })).resolves.toEqual({ status: 'server_error', retryable: false });

        expect(requestMock).not.toHaveBeenCalled();
        const detailReads = () => runtimeFetchMock.mock.calls.filter(([url, init]) =>
            url === `https://scoped-system-record.example/v2/sessions/${sessionId}` && init?.method === 'GET');
        expect(detailReads()).toHaveLength(1);

        const { createDeferred } = await import('@/dev/testkit');
        const refresh = createDeferred<Response>();
        runtimeFetchMock.mockImplementation(async (url: string) => {
            if (new URL(url).pathname === '/v1/auth/ping') {
                return Response.json({ success: true });
            }
            if (url !== `https://scoped-system-record.example/v2/sessions/${sessionId}`) {
                return defaultFetch(url);
            }
            return await refresh.promise.then((response) => response.clone());
        });

        const firstRefresh = sync.withSessionSystemRecordRuntime(
            address,
            async (runtime) => runtime.session.id,
            { forceSessionRefresh: true },
        );
        const secondRefresh = sync.withSessionSystemRecordRuntime(
            address,
            async (runtime) => runtime.session.id,
            { forceSessionRefresh: true },
        );
        await waitForAssertion(() => expect(detailReads()).toHaveLength(2));
        refresh.resolve(new Response(JSON.stringify({
            session: createPlainSessionCurrentProjectionRecordFixture({
                id: sessionId, createdAt: 1, updatedAt: 4, seq: 4, active: true, activeAt: 4,
            }),
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

        await expect(Promise.all([firstRefresh, secondRefresh])).resolves.toEqual([
            { status: 'ok', value: sessionId },
            { status: 'ok', value: sessionId },
        ]);
        expect(detailReads()).toHaveLength(2);
    });

    it.each(['focus-switch', 'credential-replacement'] as const)(
      'fences an in-flight exact-Home System Record acquisition across %s', async (change) => {
        const { createDeferred } = await import('@/dev/testkit');
        const sessionId = 'system_record_scoped_during_active_reset';
        const scopedToken = tokenForSub('scoped-account');
        const activeServer = await upsertServerProfile({ serverUrl: 'https://active-reset.example', name: 'Active' });
        const ownerServer = await upsertServerProfile({ serverUrl: 'https://scoped-reset.example', name: 'Owner' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest({ token: tokenForSub('active-account') });
        storage.setState({ profileScope: { serverId: activeServer.id, accountId: 'active-account' } });

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('active-account'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = null;

        requestMock.mockRejectedValue(new Error('active request should not be used'));
        await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, { token: scopedToken });
        const response = createDeferred<Response>();
        runtimeFetchMock.mockImplementation(async (url: string) => {
            if (new URL(url).pathname === '/v1/auth/ping') {
                return Response.json({ success: true });
            }
            if (url === 'https://scoped-reset.example/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (url === `https://scoped-reset.example/v2/sessions/${sessionId}`) return await response.promise;
            return new Response(null, { status: 404 });
        });

        const address = { serverId: ownerServer.id, sessionId };
        const acquisition = sync.withSessionSystemRecordRuntime(address, async (runtime) => runtime.scope.accountId);
        await waitForAssertion(() => expect(runtimeFetchMock.mock.calls.some(
            ([url]) => url === `https://scoped-reset.example/v2/sessions/${sessionId}`,
        )).toBe(true));

        // Switching focus is presentation. The already captured exact-Home
        // credential remains the operation authority while Sync replaces the
        // focused Account runtime around it.
        await setActiveServerId(ownerServer.id, { scope: 'device' });
        (sync as any).resetServerScopedRuntimeState();
        if (change === 'credential-replacement') {
            // This is an actual Home credential mutation, not an encryption-cache
            // invalidation or a manually retired callback supplied by the test.
            await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, {
                token: tokenForSub('replacement-account'),
            });
        }
        response.resolve(Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
            id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
            metadataVersion: 0, metadata: { path: '/private/captured-account', host: 'owner' }, agentStateVersion: 1,
        }) }));

        if (change === 'credential-replacement') {
            await expect(acquisition).resolves.toEqual({ status: 'forbidden' });
            expect(storage.getState().sessions[sessionId]).toBeUndefined();
            expect(sync.readSessionSystemRecordObservation(address)).toBeNull();
        } else {
            await expect(acquisition).resolves.toEqual({ status: 'ok', value: 'scoped-account' });
            expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId])?.path).toBe('/private/captured-account');
        }
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('retains an observed exact-Home System Record repository across an active-Home switch', async () => {
        const sessionId = 'system_record_repository_across_active_reset';
        const scopedToken = tokenForSub('scoped-account');
        const activeServer = await upsertServerProfile({ serverUrl: 'https://active-repository-reset.example', name: 'Active' });
        const ownerServer = await upsertServerProfile({ serverUrl: 'https://scoped-repository-reset.example', name: 'Owner' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest({ token: tokenForSub('active-account') });
        storage.setState({ profileScope: { serverId: activeServer.id, accountId: 'active-account' } });

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('active-account'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = null;

        requestMock.mockRejectedValue(new Error('active request should not be used'));
        await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, { token: scopedToken });
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string) => {
            if (new URL(url).pathname === '/v1/auth/ping') {
                return Response.json({ success: true });
            }
            if (url !== `https://scoped-repository-reset.example/v2/sessions/${sessionId}`) {
                return defaultFetch(url);
            }
            return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
            }) });
        });

        const address = { serverId: ownerServer.id, sessionId };
        let firstRepository: unknown;
        let firstCurrentness: (() => boolean) | undefined;
        await expect(sync.withSessionSystemRecordRuntime(address, async (runtime) => {
            firstRepository = runtime.repository;
            firstCurrentness = runtime.isCurrent;
            return runtime.scope.accountId;
        })).resolves.toEqual({ status: 'ok', value: 'scoped-account' });

        await setActiveServerId(ownerServer.id, { scope: 'device' });
        (sync as any).resetServerScopedRuntimeState();

        expect(firstCurrentness?.()).toBe(true);
        await expect(sync.withSessionSystemRecordRuntime(address, async (runtime) => runtime.repository === firstRepository)).resolves.toEqual({
            status: 'ok',
            value: true,
        });
    });

    it('retires Side Chat state for the Account that observed authoritative Session absence', async () => {
        const sessionId = 'side_chat_absent_through_captured_reader';
        const home = await upsertServerProfile({ serverUrl: 'https://side-chat-scope.example', name: 'Same Home' });
        await setActiveServerId(home.id, { scope: 'device' });
        const { disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        const captured = { serverId: home.id, accountId: 'side-chat-requester' };
        const installed = { serverId: home.id, accountId: 'side-chat-installed' };
        storage.setState({ profileScope: captured });
        const credentials = { token: tokenForSub(captured.accountId) };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
        const { captureServerRequestAuthorityForServerAccountScope } = await import('./runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
        const { apiSocket } = await import('./api/session/apiSocket');
        const authority = await captureServerRequestAuthorityForServerAccountScope({ scope: captured, activeRequest: apiSocket.request });
        onTestFinished(authority.release);

        const { readSideChatDeviceState, saveSideChatDeviceState } = await import('@/components/sessions/sideChat/sideChatDeviceState');
        const target = { serverId: home.id, sessionId };
        const saved = { recents: [target], rects: { [sessionId]: { x: 0, y: 0, width: 410, height: 480 } } };
        saveSideChatDeviceState(captured, saved);
        saveSideChatDeviceState(installed, saved);
        expect(readSideChatDeviceState(captured)).toMatchObject(saved);
        expect(readSideChatDeviceState(installed)).toMatchObject(saved);
        storage.getState().activateSessionLocalStateScope(installed);
        const request = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (new URL(url).pathname === `/v2/sessions/${sessionId}`) {
                return Response.json(V2SessionByIdNotFoundSchema.parse({ error: 'Session not found' }), { status: 404 });
            }
            return request(url, init);
        });

        const { sync } = await import('./sync');
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
            forceRefresh: true, serverId: home.id, authority, scopeCurrentness: () => true,
        })).resolves.toMatchObject({ kind: 'missing', sessionId, cause: 'not_found' });
        expectRuntimeFetchWithBearer(`${home.serverUrl}/v2/sessions/${sessionId}`, credentials.token);
        expect.soft(readSideChatDeviceState(captured)).toMatchObject({ recents: [], rects: {} });
        expect(readSideChatDeviceState(installed)).toMatchObject(saved);
    });

    it('does not recreate active message synchronization after captured-authority hydration completes following a reset', async () => {
        const sessionId = 'captured_authority_after_reset';
        const activeServer = await upsertServerProfile({
            serverUrl: 'https://same-server.example',
            name: 'Same server',
        });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        const { disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        const scope = {
            serverId: activeServer.id,
            accountId: 'account-a',
        };
        storage.setState({ profileScope: scope });
        const credentials = { token: tokenForSub(scope.accountId) };
        await TokenStorage.setCredentialsForServerUrl(activeServer.serverUrl, { serverId: activeServer.id }, credentials);
        const { subscribeHomeCredentialChange } = await import('./runtime/orchestration/homeAccountChange');
        let credentialCurrent = true;
        const unsubscribe = subscribeHomeCredentialChange(({ serverId }) => {
            if (serverId === activeServer.id) credentialCurrent = false;
        });
        onTestFinished(unsubscribe);
        const { captureServerRequestAuthorityForServerAccountScope } = await import('./runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
        const { apiSocket } = await import('./api/session/apiSocket');
        const authority = await captureServerRequestAuthorityForServerAccountScope({
            scope,
            activeRequest: apiSocket.request,
        });
        onTestFinished(authority.release);
        const hydrationResponse = createDeferred<Response>();
        const requested = createDeferred<void>();
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (path === `/v2/sessions/${sessionId}`) {
                requested.resolve();
                return hydrationResponse.promise;
            }
            return defaultFetch(url, init);
        });

        const { sync } = await import('./sync');

        const hydration = sync.ensureSessionVisibleForMessageRoute(sessionId, {
            forceRefresh: true,
            serverId: activeServer.id,
            authority,
            scopeCurrentness: () => credentialCurrent,
        });
        await requested.promise;

        (sync as any).messagesSync.clear();
        storage.getState().resetSessionMessages(sessionId);
        hydrationResponse.resolve(new Response(JSON.stringify({
            session: createPlainSessionCurrentProjectionRecordFixture({
                id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, activeAt: 2,
            }),
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));

        await expect(hydration).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });
        expect((sync as any).messagesSync.has(sessionId)).toBe(false);
        expect(requestMock).not.toHaveBeenCalled();
        expect(storage.getState().sessionMessages[sessionId]).toBeUndefined();
        expectRuntimeFetchWithBearer(`${activeServer.serverUrl}/v2/sessions/${sessionId}`, credentials.token);

        const ordinarySessionId = 'ordinary_hydration_after_reset';
        runtimeFetchMock.mockImplementation(defaultFetch);
        await applySelectedHomeForSessionListTest(credentials);
        requestMock.mockImplementation(async (path: string) => {
            if (path === `/v2/sessions/${ordinarySessionId}`) {
                return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                    id: ordinarySessionId, createdAt: 1, updatedAt: 2, seq: 3, activeAt: 2,
                }) });
            }
            return new Response(JSON.stringify({
                messages: [],
                hasMore: false,
                nextBeforeSeq: null,
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        });

        await expect(sync.ensureSessionVisibleForMessageRoute(ordinarySessionId, {
            forceRefresh: true,
        })).resolves.toMatchObject({
            kind: 'available',
            sessionId: ordinarySessionId,
        });
        expect((sync as any).messagesSync.has(ordinarySessionId)).toBe(true);
    });

    it('initializes encrypted explicit-server route hydration with the owner server scope', async () => {
        const sessionId = 'deep_link_explicit_server_encrypted';
        const activeServer = await upsertServerProfile({ serverUrl: 'https://active.example', name: 'Active' });
        const ownerServer = await upsertServerProfile({ serverUrl: 'https://scoped.example', name: 'Owner' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const fixture = await createEncryptedSessionFixture(sessionId);
        const scopedCredentials = { ...fixture.credentials, token: tokenForSub('scoped-account') };
        await TokenStorage.setCredentialsForServerUrl(ownerServer.serverUrl, { serverId: ownerServer.id }, scopedCredentials);
        const { sync } = await import('./sync');
        const activeEncryption = await Encryption.create(new Uint8Array(32).fill(9));
        Reflect.set(sync, 'encryption', activeEncryption);
        requestMock.mockRejectedValue(new Error('active request should not be used'));
        const defaultFetch = runtimeFetchMock.getMockImplementation()!;
        const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) });
        runtimeFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (path === `/v2/sessions/${sessionId}`) return Response.json({ session: fixture.row });
            return defaultFetch(url, init);
        });
        const result = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            forceRefresh: true, serverId: ownerServer.id,
        });
        expect(result, JSON.stringify(result)).toMatchObject({ kind: 'available', sessionId, serverId: ownerServer.id });
        expectRuntimeFetchWithBearer(`https://scoped.example/v2/sessions/${sessionId}`, scopedCredentials.token);
        expect(storage.getState().sessions[sessionId]).toMatchObject({
            serverId: ownerServer.id, metadata: { path: '/repo', host: 'host' }, agentState: { controlledByUser: true },
        });
        expect(activeEncryption.getSessionEncryption(sessionId)).toBeNull();
        expect(requestMock.mock.calls.filter(([path]) => String(path).startsWith(`/v2/sessions/${sessionId}`) || String(path).startsWith(`/v1/sessions/${sessionId}/`))).toEqual([]);
        const transport = countTransportRequests(sessionHttpBoundary, (input, init) =>
            `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(transport.request);
        onTestFinished(() => setRuntimeFetch(sessionHttpBoundary));
        const { useHydrateSession } = await import('@/hooks/session/useHydrateSessionForRoute');
        for (const tag of ['first', 'reopen']) {
            const hook = await renderHook(() => useHydrateSession(sessionId, `scoped-cipher-${tag}`, {
                serverId: ownerServer.id, hydrateMessages: false,
            }));
            await waitForAssertion(() => expect(hook.getCurrent()).toMatchObject({
                kind: 'available', sessionId, serverId: ownerServer.id,
            }));
            await hook.unmount();
        }
        expect(transport.read()['POST /v2/sessions/read-batch'] ?? 0).toBe(0);
        // Recovery is new demand: it observes changed server facts even while
        // ordinary route mounts reuse the admitted row and Account reader.
        fixture.row.seq += 1;
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: ownerServer.id, fresh: true, hydrateMessages: false,
        })).resolves.toMatchObject({ kind: 'available', sessionId });
        expect(transport.read()['POST /v2/sessions/read-batch']).toBe(1);
        expect(storage.getState().sessions[sessionId]?.seq).toBe(fixture.row.seq);
        expect(activeEncryption.getSessionEncryption(sessionId)).toBeNull();
    });

    it.each([
        { cause: 'team_authentication_required', status: 403, signInTeamId: 'team-acme' },
        { cause: 'team_authentication_unavailable', status: 503, signInTeamId: 'team-acme' },
        { cause: 'client_e2ee_required', status: 200, signInTeamId: undefined },
    ] as const)('settles a Session link after one read for $cause', async ({ cause, status, signInTeamId }) => {
        const sessionId = `deep_link_${cause}`;
        const activeServer = await upsertServerProfile({ serverUrl: 'http://localhost:52753', name: 'Active' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        Reflect.set(sync, 'encryption', await Encryption.create(new Uint8Array(32).fill(7)));
        const settings = storage.getState().settings;
        if (cause === 'client_e2ee_required') {
            storage.setState({ settings: { ...settings, clientEncryptionRequirementV1: 'require_e2ee' } });
            onTestFinished(() => storage.setState({ settings }));
        }
        const body = status === 200
            ? { session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }) }
            : { error: cause, signInTeamId };
        requestMock.mockImplementation(async (path: string) => path.endsWith('/v2/sessions/read-batch')
            ? Response.json({ results: [{ sessionId, detail: { status, body } }] })
            : Response.json(body, { status }));

        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        const hook = await renderHook(() => useHydrateSessionForRoute(sessionId, 'settled-refusal', {
            serverId: activeServer.id, hydrateMessages: false,
        }));
        try {
            await waitForAssertion(() => expect(hook.getCurrent()).toMatchObject({
                kind: 'missing', sessionId, cause, ...(signInTeamId ? { signInTeamId } : {}),
            }));
            expect(sessionReads()).toHaveLength(1);
        } finally {
            await hook.unmount();
        }
    });

    it('fails closed on an unknown explicit route Home without requesting the active Home', async () => {
        const sessionId = 'deep_link_stale_route_server_id';
        const activeServer = await upsertServerProfile({ serverUrl: 'http://localhost:52753', name: 'Active' });
        await setActiveServerId(activeServer.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        storage.getState().resetSessionMessages(sessionId);

        const { sync } = await import('./sync');

        (sync as any).credentials = { token: tokenForSub('account-a'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));

        requestMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    session: {
                        id: sessionId,
                        createdAt: 1,
                        updatedAt: 2,
                        seq: 3,
                        active: true,
                        activeAt: 2,
                        encryptionMode: 'plain',
                        dataEncryptionKey: null,
                        metadataVersion: 0,
                        metadata: 'null',
                        agentStateVersion: 0,
                        agentState: null,
                        share: null,
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
            forceRefresh: true,
            serverId: '127.0.0.1-52753',
        })).resolves.toMatchObject({
            kind: 'missing',
            sessionId,
            serverId: '127.0.0.1-52753',
            cause: 'not_found',
        });

        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(requestMock).not.toHaveBeenCalled();
        expect((sync as any).activeServerSessionIds.has(sessionId)).toBe(false);
    });

    it('keeps an explicit route Home through missing credentials despite a hydrated same-ID Session on the active Home', async () => {
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        const requested = await upsertServerProfile({ serverUrl: 'https://route-a.example.test', name: 'A' });
        const active = await upsertServerProfile({ serverUrl: 'https://route-b.example.test', name: 'B' });
        await setActiveServerId(active.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        const { sync } = await import('./sync');
        Reflect.set(sync, 'credentials', null);
        const session = createSessionFixture({ id: 'duplicate-route', serverId: active.id, encryptionMode: 'plain' });
        storage.setState({ sessions: { [session.id]: session } });

        const hook = await renderHook(() => useHydrateSessionForRoute(session.id, 'exact-home', { serverId: requested.id }));

        await waitForAssertion(() => expect(hook.getCurrent()).toMatchObject({
            kind: 'retrying', sessionId: session.id, serverId: requested.id,
        }));
        expect(storage.getState().sessions[session.id].serverId).toBe(active.id);
        expect(requestMock).not.toHaveBeenCalled();
        expect(runtimeFetchMock.mock.calls.filter(([url]) => /^\/v[12]\/sessions(?:\/|$)/.test(new URL(String(url)).pathname))).toEqual([]);
    });

    it('accepts a profile-proven canonical alias for an already hydrated route Home', async () => {
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        const { adoptHomeProfile, areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
        const legacy = await upsertServerProfile({ serverUrl: 'https://route-alias.example.test', name: 'Alias' });
        const canonical = await adoptHomeProfile({ source: 'manual', descriptor: {
            serverUrl: legacy.serverUrl, homeServerIdentityId: 'srv_route_alias',
        } });
        await setActiveServerId(canonical.id, { scope: 'device' });
        await applySelectedHomeForSessionListTest();
        expect(areServerProfileIdentifiersEquivalent(legacy.id, canonical.id)).toBe(true);
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const session = createSessionFixture({ id: 'alias-route', serverId: canonical.id, encryptionMode: 'plain',
            sessionTurns: buildSessionTurnsProjectionV1({ sessionId: 'alias-route', updatedAt: 0, turns: [] }),
        });
        storage.setState({ sessions: { [session.id]: session } });

        const hook = await renderHook(() => useHydrateSessionForRoute(session.id, 'alias-home', { serverId: legacy.id }));

        expect(hook.getCurrent()).toMatchObject({ kind: 'available', sessionId: session.id, serverId: legacy.id });
        expect(sessionReads()).toEqual([]);
    });

    it('ignores localStorage read errors while evaluating debug hydration logging', async () => {
        const sessionId = 'deep_link_local_storage_error';
        storage.getState().applySessions([
            {
                ...createSession({ sessionId }),
                metadataVersion: 1,
                metadata: {
                    path: '/repo',
                    host: 'host',
                    machineId: 'machine-1',
                },
                agentStateVersion: 1,
                agentState: {
                    controlledByUser: true,
                    requests: {},
                    completedRequests: {},
                },
            } as Session,
        ]);

        const localStorageMock = {
            getItem: vi.fn(() => {
                throw new Error('storage blocked');
            }),
        };
        vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
        onTestFinished(() => {
            vi.unstubAllGlobals();
        });

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: tokenForSub('account-a') };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).encryption = await Encryption.create(new Uint8Array(32).fill(7));
        await (sync as any).encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(8)]]));

        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId)).resolves.toMatchObject({
            kind: 'available',
            sessionId,
        });
        expect(localStorageMock.getItem).toHaveBeenCalledWith('happier.debug.sessionHydrate');
    });

    it('records terminal auth and stops route hydration when session-by-id returns 401', async () => {
        const sessionId = 'deep_link_auth_failed';
        storage.getState().resetSessionMessages(sessionId);
        const home = getActiveServerSnapshot();
        const { disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        const credentials = { token: tokenForSub('deep-link-account') };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.serverId }, credentials);
        const { subscribeHomeCredentialChange } = await import('./runtime/orchestration/homeAccountChange');
        let credentialCurrent = true;
        const unsubscribe = subscribeHomeCredentialChange(({ serverId }) => {
            if (serverId === home.serverId) credentialCurrent = false;
        });
        onTestFinished(unsubscribe);
        const { captureServerRequestAuthorityForServerAccountScope } = await import('./runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
        const { apiSocket } = await import('./api/session/apiSocket');
        const authority = await captureServerRequestAuthorityForServerAccountScope({
            serverId: home.serverId,
            activeRequest: apiSocket.request,
        });
        onTestFinished(authority.release);
        const { sync } = await import('./sync');
        runtimeFetchMock.mockImplementation(async (url: string) => {
            if (new URL(url).pathname === '/v1/auth/ping') return Response.json({ success: true });
            return Response.json({ error: 'invalid_token' }, { status: 401 });
        });
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: home.serverId,
            authority,
            scopeCurrentness: () => credentialCurrent,
        })).resolves.toMatchObject({
            kind: 'missing',
            sessionId,
            cause: 'unauthorized',
        });

        expect(storage.getState().syncError).toMatchObject({
            kind: 'auth',
            retryable: false,
            message: createNotAuthenticatedError().message,
        });
        expectRuntimeFetchWithBearer(`${home.serverUrl}/v2/sessions/${sessionId}`, credentials.token);
        expect(requestMock).not.toHaveBeenCalled();
    });
});
