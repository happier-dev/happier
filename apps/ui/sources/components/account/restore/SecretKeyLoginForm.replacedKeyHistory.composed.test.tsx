import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PENDING_INPUT_PROTOCOL_VERSION_V6 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1 } from '@happier-dev/protocol/sessions';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { readStoredSessionMessages } from '@happier-dev/session-core/messages';

import { AuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createCompactSessionListRowFixture, createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { markSessionSurfaceVisible, resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import { ServerFetchReadTimeoutError } from '@/sync/http/client';
import { t } from '@/text';
import { createSessionDisplayCrypto } from '@/sync/encryption/sessionDisplayCrypto';
import { Encryption } from '@/sync/encryption/encryption';
import { readScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { SecretKeyLoginForm } from './SecretKeyLoginForm';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: vi.fn(async (..._args: unknown[]) => true) },
}).module);

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
afterEach(async () => { resetSessionSurfaceVisibilityForTests(); await screen?.unmount(); screen = undefined; });

// The person replaced the recovery key, turned encryption off, and signs in on a new device with the key they kept.
it('opens a chat from before the key replacement after a recovery-key sign-in on an Account without encryption', async () => {
    const sessionId = 'before-key-replacement';
    const accountId = 'replaced-then-plain';
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const serverUrl = 'https://replaced-then-plain.test';
    const previousSecret = getRandomBytes(32);
    const currentSecret = getRandomBytes(32);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });

    const dataKey = getRandomBytes(32);
    const writer = await Encryption.create(previousSecret);
    await writer.initializeSessions(new Map([[sessionId, dataKey]]));
    const sealed = writer.getSessionEncryption(sessionId);
    if (!sealed) throw new Error('Fixture Session writer unavailable');
    const { displayProjectionV1: _display, ...row } = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: sessionId, active: false, access: createSessionAccessFixture('view'), metadataVersion: 1, agentState: null,
    })).session;
    const session = { ...row, seq: 1, encryptionMode: 'e2ee' as const, metadataLayoutVersion: 0 as const,
        metadata: await sealed.encryptMetadata({ path: '/old', host: 'devbox', name: 'Before the replacement' }),
        dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })) };
    const message = await sealed.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'old encrypted text' } });

    const token = createServedHomeAccountToken(accountId);
    const homes = await serveAccountHomes({
        homes: [
            { key: 'signIn', serverUrl, serverIdentityId: homeId, accountId, accountMode: 'plain', credentials: { token } },
            { key: 'focus', serverUrl: 'https://replaced-focus.test', accountId: 'focus-account' },
        ],
        route: createSessionReadBatchHttpBoundary(request => {
            if (request.home === 'signIn') {
                if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                    auth: { keyChallenge: { v2: true } }, serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: serverUrl } } }));
                if (request.path === '/v1/auth/challenge') return Response.json({ challengeId: 'challenge', nonce: 'nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: serverUrl, serverIdentityId: homeId } });
                if (request.path === '/v1/auth') return Response.json({ token });
                if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return Response.json(rotated.historyResponse);
                if (request.path === `/v2/sessions/${sessionId}`) return Response.json({ session });
                if (request.path === `/v1/sessions/${sessionId}/messages`) return Response.json({
                    messages: [{ id: 'message-1', seq: 1, localId: null, content: { t: 'encrypted', c: message }, createdAt: 1, updatedAt: 1 }],
                    hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
                });
            }
            return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
        }).handle,
    });
    try {
        const { id: serverId, serverUrl: homeUrl } = homes.homes.signIn!;
        const onAuthenticated = vi.fn();
        const focusCredentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.focus!.serverUrl, { serverId: homes.homes.focus!.id });
        screen = await renderScreen(<AuthProvider initialCredentials={focusCredentials}>
            <SecretKeyLoginForm target={{ endpointUrl: homeUrl, canonicalServerUrl: homeUrl, serverId, serverIdentityId: homeId }} onAuthenticated={onAuthenticated} />
        </AuthProvider>);
        await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', formatRecoveryKey(currentSecret, rotated.locator)); });
        await screen.pressByTestIdAsync('restore-manual-submit');
        await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
        expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId })).toEqual({ token,
            secret: encodeBase64(currentSecret, 'base64url'), recoveryLocator: rotated.recoveryLocator, custody: 'historical' });

        const { sync } = await import('@/sync/sync');
        // Key history is read only for a chat that someone has open.
        markSessionSurfaceVisible(sessionId, serverId);
        let readReader: Parameters<NonNullable<NonNullable<Parameters<typeof sync.ensureSessionVisibleForMessageRoute>[1]>['onHydratedSessionReader']>>[0] = () => null;
        await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true, hydrateMessages: false,
            onHydratedSessionReader: read => { readReader = read; } });

        expect(storage.getState().sessions[sessionId]).toMatchObject({ encryptedContentAvailability: 'ready', historicalContentReadOnly: true,
            metadata: { name: 'Before the replacement', path: '/old' } });
        await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true, awaitMessageHydration: true });
        expect(readStoredSessionMessages(storage.getState(), sessionId).map(item => item.kind === 'user-text' ? item.text : null))
            .toEqual(['old encrypted text']);
        // The kept key reads. The Account stays without encryption, and nothing new is sealed.
        expect(readScopedAccountEncryption(serverId)).toBeNull();
        await expect(readReader()?.encryptRawRecord({ role: 'user', content: { type: 'text', text: 'new' } }))
            .rejects.toMatchObject({ code: 'encryption-material-unavailable' });
    } finally {
        await screen?.unmount();
        screen = undefined;
        await homes.dispose();
    }
}, 30_000);

it.each([
    [503, 'welcome.serverUnavailableTitle'], [429, 'welcome.serverUnavailableTitle'],
    ['timeout', 'welcome.serverUnavailableTitle'],
    [401, 'errors.authenticationFailed'], ['wrong-key', 'errors.recoveryKeyDoesNotOpenAccount'],
] as const)('presents the cause of a recovery-key sign-in failure (%s)', async (failure, message) => {
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const accountId = 'rotated-sign-in-outage';
    const serverUrl = 'https://rotated-sign-in-outage.test';
    const currentSecret = getRandomBytes(32);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret: getRandomBytes(32), currentSecret });
    const token = createServedHomeAccountToken(accountId);
    let historyReads = 0;
    const homes = await serveAccountHomes({
        homes: [
            { key: 'signIn', serverUrl, serverIdentityId: homeId, accountId, accountMode: 'e2ee', credentials: { token },
                encryptionCurrentness: () => rotated.currentness },
            { key: 'focus', serverUrl: 'https://rotated-sign-in-focus.test', accountId: 'focus-account' },
        ],
        route: request => {
            if (request.home === 'signIn') {
                if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                    auth: { keyChallenge: { v2: true } }, serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: serverUrl } } }));
                if (request.path === '/v1/auth/challenge') return Response.json({ challengeId: 'challenge', nonce: 'nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: serverUrl, serverIdentityId: homeId } });
                if (request.path === '/v1/auth') {
                    return failure === 'wrong-key' ? Response.json({ error: 'invalid-signature' }, { status: 401 }) : Response.json({ token });
                }
                if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                    historyReads++;
                    if (failure === 'timeout') throw new ServerFetchReadTimeoutError();
                    return new Response(null, { status: typeof failure === 'number' ? failure : 401 });
                }
                if (request.path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) return Response.json({ status: 'signed_out' });
            }
            return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    try {
        const { id: serverId } = homes.homes.signIn!;
        const focusCredentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.focus!.serverUrl, { serverId: homes.homes.focus!.id });
        const onAuthenticated = vi.fn();
        screen = await renderScreen(<AuthProvider initialCredentials={focusCredentials}>
            <SecretKeyLoginForm target={{ endpointUrl: serverUrl, canonicalServerUrl: serverUrl, serverId, serverIdentityId: homeId }}
                onAuthenticated={onAuthenticated} />
        </AuthProvider>);
        const entered = formatRecoveryKey(failure === 'wrong-key' ? getRandomBytes(32) : currentSecret, rotated.locator);
        await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', entered); });
        await screen.pressByTestIdAsync('restore-manual-submit');
        expect(historyReads).toBe(failure === 'wrong-key' ? 0 : 1);
        await vi.waitFor(() => expect(screen!.findByTestId('restore-manual-secret-error')?.props.children).toBe(t(message)));
        expect(screen.findByTestId('restore-manual-secret-input')?.props.value === entered).toBe(true);
        expect(onAuthenticated).not.toHaveBeenCalled();
    } finally {
        await screen?.unmount();
        screen = undefined;
        await homes.dispose();
    }
}, 30_000);

async function serveHistoryOutageSession(scenario: 'list' | 'route' | 'spawn') {
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const accountId = `history-outage-${scenario}`;
    const serverUrl = `https://${accountId}.test`;
    const previousSecret = getRandomBytes(32);
    const currentSecret = getRandomBytes(32);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const credentials = { token: createServedHomeAccountToken(accountId), secret: encodeBase64(currentSecret, 'base64url'),
        recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey };
    const writer = await Encryption.create(previousSecret);
    const id = `${scenario}-older-owner`;
    const dataKey = getRandomBytes(32);
    await writer.initializeSessions(new Map([[id, dataKey]]));
    const sessionEncryption = writer.getSessionEncryption(id)!;
    const { ownerMetadata: _owner, displayProjectionV1: _display, ...base } = createPlainSessionCurrentProjectionRecordFixture({
        id, active: false, metadataVersion: 1,
    });
    const ownerMetadata = { v: 1 as const, workspace: { name: 'Older Session', path: '/older', host: 'devbox' } };
    const sharedMetadata = { v: 1 as const };
    const material = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(previousSecret) };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const display = projectSessionDisplayV1({ ownerMetadata, sharedMetadata });
    const crypto = createSessionDisplayCrypto({ sessionMode: 'e2ee', accountMode: 'e2ee', credentials, sessionEncryption,
        accountOwnerContent: { material, writePolicy } });
    const session = { ...base, encryptionMode: 'e2ee' as const, metadataLayoutVersion: 1 as const,
        viewer: createSessionOwnerViewerFixture(createSessionFixture({ id, access: createSessionAccessFixture('owner') })),
        dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { purpose: 'session', suite: 'legacy' })),
        metadata: await sessionEncryption.encryptRaw(sharedMetadata), agentState: null,
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy, material, ownerMetadata, randomBytes: getRandomBytes }),
        displayProjectionV1: { v: 1 as const, metadataLayoutVersion: 1 as const, sourceMetadataVersion: 1,
            shared: await crypto.encodeSharedDisplay(display.shared), owner: crypto.encodeOwnerDisplay(display.owner!) } };
    writer.retireAccountMaterial();
    const currentBase = createPlainSessionCurrentProjectionRecordFixture({ id: `${scenario}-current`, active: false });
    const currentOwner = { v: 1 as const, workspace: { name: 'Current Session', path: '/current', host: 'devbox' } };
    const currentMaterial = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(currentSecret) };
    const currentCrypto = createSessionDisplayCrypto({ sessionMode: 'plain', accountMode: 'e2ee', credentials,
        accountOwnerContent: { material: currentMaterial, writePolicy } });
    const currentDisplay = projectSessionDisplayV1({ ownerMetadata: currentOwner, sharedMetadata });
    const current = { ...currentBase, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
        writePolicy, material: currentMaterial, ownerMetadata: currentOwner, randomBytes: getRandomBytes,
    }), viewer: createSessionOwnerViewerFixture(createSessionFixture({ id: currentBase.id, access: createSessionAccessFixture('owner') })),
        displayProjectionV1: { v: 1 as const, metadataLayoutVersion: 1 as const, sourceMetadataVersion: currentBase.metadataVersion,
            shared: await currentCrypto.encodeSharedDisplay(currentDisplay.shared), owner: currentCrypto.encodeOwnerDisplay(currentDisplay.owner!) } };
    const pending = createSessionPendingHttpBoundary(current.id);
    let includeOlder = false;
    let includeCurrent = scenario !== 'spawn';
    let listUnavailable = false;
    let failures = 0;
    let historyReads = 0;
    let listReads = 0;
    const homes = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl, serverIdentityId: homeId, accountId, accountMode: 'e2ee', credentials,
            encryptionCurrentness: () => rotated.currentness }],
        route: createSessionReadBatchHttpBoundary(request => {
            if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                historyReads++;
                return failures-- > 0 ? new Response(null, { status: 503 }) : Response.json(rotated.historyResponse);
            }
            if (request.path === '/v2/sessions') {
                if (includeOlder) listReads++;
                if (listUnavailable) return new Response(null, { status: 503 });
                return Response.json({ sessions: [...(includeCurrent ? [current] : []), ...(includeOlder ? [session] : [])]
                    .map(createCompactSessionListRowFixture) });
            }
            if (request.path === `/v2/sessions/${id}`) return Response.json({ session });
            if (request.path === `/v2/sessions/${current.id}` && includeCurrent) return Response.json({ session: current });
            if (scenario === 'spawn' && request.path === '/v1/features') {
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: { session: {
                    ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V6 },
                } } }));
            }
            const pendingResponse = pending.handle(request.url, { method: request.method, body: JSON.stringify(request.body) });
            if (pendingResponse) return pendingResponse;
            return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers }) ?? undefined;
        }).handle,
    });
    return { homes, id, serverId: homes.homes.home!.id, currentId: current.id,
        includeOlderInList() { includeOlder = true; }, failHistory(times: number) { failures = times; },
        publishSpawnedSession() { includeCurrent = true; },
        setListUnavailable(unavailable: boolean) { listUnavailable = unavailable; },
        historyReads: () => historyReads, listReads: () => listReads, pending: pending.enqueued };
}

it('brings older owner Sessions into the open ordinary list after two history failures', async () => {
    const fixture = await serveHistoryOutageSession('list');
    try {
        const { sync } = await import('@/sync/sync');
        await sync.refreshSessions();
        fixture.includeOlderInList();
        fixture.failHistory(2);
        const row = (id: string) => storage.getState().sessionListRowsByServerId[fixture.serverId]?.[id];
        const reload = sync.refreshSessions();
        await vi.waitFor(() => {
            expect(fixture.historyReads()).toBe(1);
            expect(isUserFacingSession(row(fixture.currentId)!)).toBe(true);
            expect(isUserFacingSession(row(fixture.id)!)).toBe(false);
        });
        await vi.waitFor(() => {
            expect(isUserFacingSession(row(fixture.id)!)).toBe(true);
            expect(row(fixture.id)?.metadata?.name).toBe('Older Session');
        }, { timeout: 15_000 });
        await reload;
        expect(fixture.historyReads()).toBe(3);
        expect(fixture.listReads()).toBe(3);
    } finally { await fixture.homes.dispose(); }
}, 30_000);

it('lets a newly spawned Session send its first text while older history stays unavailable', async () => {
    const fixture = await serveHistoryOutageSession('spawn');
    const syncBanners: string[] = [];
    const unsubscribe = storage.subscribe((state, previous) => {
        if (state.syncError !== previous.syncError && /recovery history/i.test(state.syncError?.message ?? '')) {
            syncBanners.push('recovery history');
        }
        const listPhase = state.concurrentSessionListCacheByServerId[fixture.serverId]?.listObservation?.phase;
        if (listPhase === 'error') syncBanners.push('Session list error');
    });
    try {
        const { sync } = await import('@/sync/sync');
        const { followUpSpawnedSessionWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession');
        await sync.refreshSessions();
        fixture.includeOlderInList();
        fixture.failHistory(Infinity);
        // The Computer has created this Session. Wait for the list refresh before
        // handing the first text to the real post-spawn sender.
        fixture.publishSpawnedSession();
        const followedUp = sync.refreshSessions().then(() => followUpSpawnedSessionWithServerScope({
            sessionId: fixture.currentId, targetServerId: fixture.serverId, initialMessageText: 'First text from the new Session',
            messageLocalId: 'first-text',
        }));
        void followedUp.catch(() => {});
        await vi.waitFor(() => expect(fixture.historyReads()).toBeGreaterThan(0));
        await vi.waitFor(() => expect(fixture.pending.get('first-text')?.content).toMatchObject({
            t: 'plain', v: { role: 'user', content: { type: 'text', text: 'First text from the new Session' } },
        }), { timeout: 3_000 });
        await followedUp;
        const row = () => storage.getState().sessionListRowsByServerId[fixture.serverId]?.[fixture.id];
        expect(isUserFacingSession(row()!)).toBe(false);
        const beforeSecondRefresh = fixture.listReads();
        await sync.refreshSessions();
        expect(fixture.listReads()).toBeGreaterThan(beforeSecondRefresh);
        expect(syncBanners).toEqual([]);

        fixture.failHistory(0);
        await vi.waitFor(() => expect(isUserFacingSession(row()!)).toBe(true), { timeout: 15_000 });
        expect(fixture.pending.size).toBe(1);
    } finally {
        unsubscribe();
        await fixture.homes.dispose();
    }
}, 30_000);

it('keeps waiting when the Home rejects the entire list read', async () => {
    const fixture = await serveHistoryOutageSession('list');
    try {
        const { sync } = await import('@/sync/sync');
        await sync.refreshSessions();
        fixture.includeOlderInList();
        fixture.setListUnavailable(true);
        let done = false;
        const refresh = sync.refreshSessions().then(() => { done = true; });
        await vi.waitFor(() => expect(fixture.listReads()).toBeGreaterThan(1), { timeout: 5_000 });
        expect(done).toBe(false);
        expect(fixture.historyReads()).toBe(0);
        fixture.setListUnavailable(false);
        await refresh;
        expect(done).toBe(true);
    } finally { await fixture.homes.dispose(); }
}, 30_000);

it('offers a route retry when predecessor history is unavailable, then opens the Session', async () => {
    const fixture = await serveHistoryOutageSession('route');
    try {
        const { sync } = await import('@/sync/sync');
        fixture.failHistory(1);
        markSessionSurfaceVisible(fixture.id, fixture.serverId);
        const open = () => sync.ensureSessionVisibleForMessageRoute(fixture.id, {
            serverId: fixture.serverId, forceRefresh: true, hydrateMessages: false,
        });
        await expect(open()).resolves.toMatchObject({ kind: 'retryable_failure', cause: 'server_unavailable' });
        expect(storage.getState().sessions[fixture.id]).toBeUndefined();
        expect(fixture.historyReads()).toBe(1);
        await expect(open()).resolves.toMatchObject({ kind: 'available' });
        expect(storage.getState().sessions[fixture.id]?.ownerMetadataView?.path).toBe('/older');
        expect(fixture.historyReads()).toBe(2);
    } finally { await fixture.homes.dispose(); }
}, 30_000);
