import React, { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import nacl from 'tweetnacl';
import type { Socket } from 'socket.io-client';
import { REQUEST_ORIGIN_HEADER, readRequestOrigin } from '@happier-dev/protocol/telemetryRequestOrigin';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { AccountPqEnrollmentMutationRequestV1Schema, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createArtifactStoreBoundary, createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { configureConnectedServerSocketBoundary, createServerAccountConnectionProbeHttpResponse, deliverServerSocketUpdate, installDisconnectedServerSocketBoundary, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { finishLaunchCurtain } from '@/boot/launchCurtain';
import { setActiveServer, upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { AuthProvider, getCurrentAuth, InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { disconnectActiveServerConnection, switchConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { Modal, ModalProvider } from '@/modal';
import { t } from '@/text';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { HomeHub } from '@/components/hub/HomeHub';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { readScopedAccountEncryptionIdentity } from '@/sync/encryption/scopedAccountEncryption';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { clearPendingSetupIntent, getPendingSetupIntent } from '@/sync/domains/pending/pendingSetupIntent';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { openAskHappierDraft } from '@/components/sessions/bots/happierGuideDraft';
import * as guideDraft from '@/components/sessions/bots/happierGuideDraft';
import * as promptDocs from '@/sync/ops/promptLibrary/promptDocs';
import { Home } from './index';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: navigation }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

// The modal owner and copy are real. Its Radix host needs a browser DOM.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => {
    await standardCleanup();
    clearPendingSetupIntent();
    await home?.dispose(); home = undefined;
    resetSessionDraftRepositoryForTests();
    navigation.push.mockReset(); navigation.replace.mockReset();
    vi.restoreAllMocks();
});

it('continues an explicit pre-auth Ask Happier Start through the authenticated root into its ordinary draft, never machine setup', async () => {
    const catalog = createPromptLibraryCatalogBoundary();
    home = await createPlainArtifactHomeFixture('https://ask-happier-auth.test', { currentAccount: true, handleRequest: async (path, init) => {
        // MainView loads the Account's tab through the real KV reader; an empty Home is valid.
        if (path === '/v1/kv/bulk' && init?.method === 'POST') return Response.json({ values: [] });
        return await catalog.handle(path, init);
    } });
    // Route consumers require prepared large browser records. This mounted-Web fixture
    // uses the real preparation owner with IndexedDB mocked only at its database boundary.
    await prepareSessionDraftPersistenceStorage();
    clearPendingSetupIntent();
    const admittedScope = getActiveServerAccountScope();
    if (!admittedScope) throw new Error('Expected fixture Account');
    storage.getState().clearProfileScope();
    storage.getState().clearSettingsScope();
    const started = await openAskHappierDraft({ lifetime: null,
        context: { kind: 'release', release: { id: 'selected', versionLabel: 'v1', date: '2026-10-09', markdown: 'Selected update' } },
        currentUiContext: { navigation: { area: 'settings', screen: 'machines' }, commands: [] },
    });
    expect(started).toMatchObject({ kind: 'authenticationRequired', guideRef: null });
    expect(getPendingSetupIntent()).toMatchObject({ branch: 'askHappier', phase: 'awaiting_auth' });
    expect(home.boundary.list()).toEqual([]);
    navigation.push.mockClear(); navigation.replace.mockClear();
    const credentials = await TokenStorage.getCredentialsForServerUrl('https://ask-happier-auth.test');
    if (!credentials) throw new Error('Expected fixture credentials');
    storage.getState().activateProfileScope(admittedScope);
    await storage.getState().activateSettingsScope(admittedScope);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected admitted Account lifetime');
    const openedDraft = new Promise<Readonly<{ pathname: '/new'; params: Readonly<{ draftId: string }> }>>(resolve => {
        // Router arrival is this operation's completion boundary. The runner owns the test budget.
        navigation.push.mockImplementation((value: unknown) => {
            if (!value || typeof value !== 'object' || !('pathname' in value) || value.pathname !== '/new'
                || !('params' in value) || !value.params || typeof value.params !== 'object'
                || !('draftId' in value.params) || typeof value.params.draftId !== 'string') return;
            resolve({ pathname: '/new', params: { draftId: value.params.draftId } });
        });
    });
    // Observe the real continuation result, so lost readiness fails at its owner
    // instead of timing out while waiting for navigation that can no longer occur.
    const continuation = vi.spyOn(guideDraft, 'openAskHappierDraft');
    const createGuide = vi.spyOn(promptDocs, 'createPromptDoc');
    await renderScreen(<InjectedAuthProvider credentials={credentials}><MainAppTabStateProvider><Home /></MainAppTabStateProvider></InjectedAuthProvider>);
    await vi.waitFor(() => expect(continuation).toHaveBeenCalled());
    const result = await continuation.mock.results[0].value;
    const guideActionFailure = await createGuide.mock.results[0]?.value.catch((cause: unknown) => cause instanceof Error
        ? { message: cause.message, code: 'code' in cause ? cause.code : undefined } : cause);
    expect(result, JSON.stringify({ guideActionFailure })).toMatchObject({ kind: 'opened' });
    const route = await openedDraft;
    expect(home.boundary.list()).toHaveLength(1);
    expect(lifetime.isCurrent(), 'The authenticated Home must remain admitted while its guide draft opens').toBe(true);
    expect(route.pathname).toBe('/new');
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Expected admitted Account');
    expect(readNewSessionDraftFromRepository({ scope, draftId: route.params.draftId })).toMatchObject({ sessionName: 'Happier', initialSessionFacts: { bot: { kind: 'bot' } } });
    expect(getPendingSetupIntent()).toBeNull();
    expect(navigation.push).toHaveBeenCalledTimes(1);
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(home.requests.some(request => request.path.includes('/sessions') && request.method === 'POST')).toBe(false);
});

it.each(['new', 'failed', 'plain', 'already-enrolled', 'key-only'] as const)('continues a waiting guide through sign-in and Account setup (%s)', async (result) => {
    const serverUrl = `https://ask-happier-${result}.test`;
    const homeId = `srv_ask_happier_${result}`;
    const accountId = `guide-account-${result}`;
    const secret = Buffer.alloc(32, 7);
    const isPlain = result === 'plain';
    const needsEnrollment = result === 'new' || result === 'failed';
    const token = createAccountTokenForTests(accountId, { currentAccount: true, signInId: `guide-sign-in-${result}` });
    const credentials: AuthCredentials = result === 'key-only' ? { token, encryption: {
        publicKey: Buffer.from(nacl.box.keyPair.fromSecretKey(secret).publicKey).toString('base64'),
        machineKey: secret.toString('base64'),
        contentRoot: Buffer.from(deriveAccountContentRootV2(secret)).toString('base64'),
    } } : isPlain ? { token } : { token, secret: secret.toString('base64url') };
    const incumbent = Buffer.from(nacl.sign.keyPair.fromSeed(secret).publicKey).toString('base64url');
    const beforeEnrollment = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } } as const;
    const afterEnrollment = { ...beforeEnrollment, version: beforeEnrollment.version + 1,
        pqEnrollmentAvailable: true, recipientEnvelopeReadiness: { status: 'available' } } as const;
    const existingRecipient = needsEnrollment || isPlain ? null
        : await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId, accountId });
    const initialCurrentness = isPlain ? createPlainAccountEncryptionCurrentnessFixture() : needsEnrollment ? beforeEnrollment : {
        ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
        pqEnrollmentAvailable: true as const,
    };
    const sockets: Socket[] = [];
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: isPlain ? 'plain' : 'e2ee' });
    const catalog = createPromptLibraryCatalogBoundary();
    const profileStarted = vi.fn();
    const finishProfile = createDeferred<void>();
    const featuresStarted = vi.fn();
    const allowFeatures = createDeferred<void>();
    const holdFeatures = needsEnrollment || result === 'already-enrolled';
    const patchStarted = vi.fn();
    const finishPatch = createDeferred<void>();
    const fields = { homeId, accountId, ed25519Pk: incumbent, predecessorInstallations: [] };
    let enrollment: AccountPqEnrollmentV1 | undefined;
    const atProfileScope = vi.fn();
    const stopObservingScope = storage.subscribe((state, previous) => {
        if (state.profileScope?.accountId === accountId && previous.profileScope !== state.profileScope) {
            atProfileScope(getCurrentAuth()?.isAuthenticated, captureActiveServerAccountScopeLifetime(), getPendingSetupIntent());
        }
    });
    const webLocks = typeof globalThis.navigator?.locks?.request === 'function' ? null : installWebLockManagerMock();
    const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        sockets.push(socket);
    }, { serverUrl, token: credentials.token });
    setSocketInitialCurrentnessBoundary(() => initialCurrentness);
    try {
        await import('@/sync/syncEngine');
        await disconnectActiveServerConnection();
        await prepareSessionDraftPersistenceStorage();
        setRuntimeFetch(async (url, init) => {
            const { pathname, search } = new URL(String(url));
            const probe = createServerAccountConnectionProbeHttpResponse(pathname);
            if (probe) return probe;
            if (pathname === '/v1/features') {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            }
            if (pathname === '/v1/features/authenticated') {
                featuresStarted();
                if (holdFeatures) await allowFeatures.promise;
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            }
            if (pathname === '/v1/account/profile') {
                profileStarted();
                await finishProfile.promise;
                return Response.json({ ...profileDefaults, id: accountId });
            }
            if (pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (pathname === '/v1/account/encryption/currentness') {
                const origin = readRequestOrigin(new Headers(init?.headers).get(REQUEST_ORIGIN_HEADER));
                const confirmRecipient = origin?.owner === 'account-encryption' && origin.purpose === 'fresh-authority';
                return Response.json(enrollment ? { ...afterEnrollment,
                    ...(search ? { signedXWingRecipient: enrollment, recipientEd25519Pk: incumbent } : {}),
                } : { ...initialCurrentness, ...((search || confirmRecipient) && existingRecipient ? {
                    signedXWingRecipient: existingRecipient.signedXWingRecipient,
                    recipientEd25519Pk: existingRecipient.recipientEd25519Pk,
                } : {}) });
            }
            if (pathname === '/v1/account/encryption' && init?.method === 'PATCH') {
                expect(needsEnrollment).toBe(true);
                const request = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
                if (request.operation === 'prepare_pq_enrollment') {
                    patchStarted();
                    await finishPatch.promise;
                    if (result === 'failed') return Response.json({ error: 'invalid_request' }, { status: 400 });
                    return Response.json({ status: 'ready', ...fields });
                }
                if (request.operation !== 'enroll_pq') throw new Error(`Unexpected enrollment: ${request.operation}`);
                const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
                enrollment = { binding: { v: 1, ...fields, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
                for (const socket of sockets) {
                    if (socket.connected && typeof socket.auth === 'object' && socket.auth.clientPurpose === 'sync') {
                        deliverServerSocketUpdate(socket, { id: 'enrollment-currentness', seq: 2, createdAt: 2,
                            body: { t: 'update-account', id: accountId, encryptionCurrentness: afterEnrollment } });
                    }
                }
                return Response.json({ status: 'enrolled', enrollment });
            }
            if (pathname === '/v1/account/encryption') return Response.json({ mode: isPlain ? 'plain' : 'e2ee', updatedAt: 1 });
            return await boundary.handle(pathname + search, init) ?? await catalog.handle(pathname + search, init)
                ?? createEmptyAccountBootstrapHttpResponse(pathname + search, init)
                ?? Response.json({ error: 'not_found' }, { status: 404 });
        });
        await upsertServerProfileOnly({ serverUrl, name: 'Guide Home' });
        const savedHome = await setServerProfileIdentityForUrl(serverUrl, homeId);
        if (!savedHome) throw new Error('Expected the guide Home');
        await setActiveServer({ serverId: savedHome.id, scope: 'device' });
        expect(captureActiveServerAccountScopeLifetime()).toBeNull();
        expect(await openAskHappierDraft({ lifetime: null })).toMatchObject({ kind: 'authenticationRequired' });
        finishLaunchCurtain();
        navigation.push.mockClear();
        const continuation = vi.spyOn(guideDraft, 'openAskHappierDraft');
        const confirm = vi.spyOn(Modal, 'confirm');
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <ModalProvider><InboxSummaryProvider><MainAppTabStateProvider><Home /></MainAppTabStateProvider></InboxSummaryProvider></ModalProvider>
        </AuthProvider>);
        expect(getCurrentAuth()?.isAuthenticated).toBe(false);
        await act(async () => {
            await expect(getCurrentAuth()!.loginWithCredentials(credentials)).resolves.toEqual({ kind: 'completed' });
        });
        await act(async () => { await vi.waitFor(() => expect(profileStarted).toHaveBeenCalled()); });
        expect(getCurrentAuth()?.isAuthenticated).toBe(true);
        // Profile follow can be scheduled after create's queue observation. Observe the actual scope
        // publication so the test always checks the create phase while Home is already mounted.
        expect(atProfileScope).toHaveBeenCalledWith(true, null, expect.objectContaining({ branch: 'askHappier' }));
        expect(storage.getState().profileScope).toMatchObject({ accountId });

        await act(async () => {
            finishProfile.resolve();
            await switchConnectionToActiveServer();
            await vi.waitFor(() => expect(featuresStarted).toHaveBeenCalled());
        });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the new Account to be admitted on its Home');
        if (needsEnrollment) {
            expect(getPendingSetupIntent(), 'Home consumed Ask Happier before authenticated Features completed')
                .toMatchObject({ branch: 'askHappier' });
            expect(continuation).not.toHaveBeenCalled();
            await act(async () => {
                allowFeatures.resolve();
                await vi.waitFor(() => expect(patchStarted).toHaveBeenCalled());
            });
            expect(getPendingSetupIntent()).toMatchObject({ branch: 'askHappier' });
            expect(screen.findAllByType(HomeHub)).toHaveLength(1);
            expect(boundary.list()).toEqual([]);
            expect(navigation.push).not.toHaveBeenCalled();

            await act(async () => { finishPatch.resolve(); });
            if (result === 'failed') {
                await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('bots.guide.unavailable')));
                await screen.pressByTestIdAsync('web-modal-cancel');
                expect(await continuation.mock.results[0].value).toMatchObject({ kind: 'documentUnavailable' });
                expect(getPendingSetupIntent()).toBeNull();
                expect(continuation).toHaveBeenCalledOnce();
                expect(boundary.list()).toEqual([]);
                expect(navigation.push).not.toHaveBeenCalled();
                return;
            }
            await vi.waitFor(() => expect(enrollment).toBeDefined());
            await vi.waitFor(() => expect(readScopedAccountEncryptionIdentity(lifetime.scope.serverId, credentials))
                .toMatchObject({ pqEnrollmentAvailable: true }));
        }
        await vi.waitFor(() => expect(continuation, 'An already available recipient must not wait for enrollment verification')
            .toHaveBeenCalledOnce());
        await act(async () => {
            allowFeatures.resolve();
            expect(await continuation.mock.results[0].value).toMatchObject({ kind: 'opened' });
        });
        expect(navigation.push).toHaveBeenCalledOnce();
        expect(boundary.list()).toHaveLength(1);
        expect(lifetime.isCurrent()).toBe(true);
        const [route] = navigation.push.mock.calls[0];
        expect(route).toMatchObject({ pathname: '/new', params: { draftId: expect.any(String) } });
        expect(readNewSessionDraftFromRepository({ scope: lifetime.scope, draftId: route.params.draftId }))
            .toMatchObject({ sessionName: 'Happier', initialSessionFacts: { bot: { kind: 'bot' } } });
        expect(getPendingSetupIntent()).toBeNull();
    } finally {
        stopObservingScope();
        await standardCleanup();
        finishProfile.resolve();
        allowFeatures.resolve();
        finishPatch.resolve();
        clearPendingSetupIntent();
        await disconnectActiveServerConnection();
        socketBoundary.dispose();
        resetRuntimeFetch();
        webLocks?.restore();
    }
});
