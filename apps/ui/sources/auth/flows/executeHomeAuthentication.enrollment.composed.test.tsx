import React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, expect, it, vi } from 'vitest';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { AccountPqEnrollmentMutationRequestV1Schema, verifyAccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { finishLaunchCurtain, holdLaunchCurtain } from '@/boot/launchCurtain';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installTokenStorageWebPlatformMocks();
const browserStorage = installLocalStorageMock();
const browserStorageBackend = globalThis.localStorage;
afterAll(() => browserStorage.restore());
await initializeAuthRouteRuntimeForTests();

it.each(['switch', 'cold', 'same-Home descriptor reapply'] as const)('enrolls the generated-key Account once through the applied Home (%s)', async (entry) => {
    const reapplyDescriptor = entry === 'same-Home descriptor reapply';
    const fixtureKey = reapplyDescriptor ? 'descriptor-reapply' : entry;
    const homeId = `srv_first_create_${fixtureKey}`;
    const serverUrl = `https://first-create-${fixtureKey}.example.test`;
    const accountId = `created-${entry}`;
    const token = createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'created-sign-in' });
    const previousAccountId = 'previous-account';
    const previous = { token: createAccountTokenForTests(previousAccountId) };
    const provision = { id: 'provision', mode: 'keyed' } as const;
    const target = { kind: 'descriptor', authority: 'trusted_enrollment', descriptor: {
        v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
        endpoints: [{ kind: 'https', url: serverUrl }],
    } } as const;
    const request = {
        method: { id: 'key_challenge', enabledActions: [provision] }, action: provision,
        execution: { kind: 'generated_key' }, authority: { purpose: 'home', target }, intendedHome: target,
    } satisfies WelcomeAuthenticationMethod;
    let registered: { publicKey: string; contentPublicKey: string } | undefined;
    let prepareRequestCount = 0;
    let enrollRequestCount = 0;
    let verifiedEnrollment = false;
    const replyToFirstPrepare = createDeferred<void>();
    const replyToAuthenticatedFeatures = createDeferred<void>();
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(async (input, init) => {
        const { origin, pathname } = new URL(String(input));
        if (origin !== serverUrl) return new Response('{}', { status: 404 });
        const previousSignIn = new Headers(init?.headers).get('authorization') === `Bearer ${previous.token}`;
        if (pathname === '/health' || pathname === '/v1/auth/ping') return Response.json({ ok: true });
        if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
            const deliversExactDescriptor = reapplyDescriptor && !previousSignIn
                && pathname === '/v1/features/authenticated'
                && new Headers(init?.headers).get('authorization') === `Bearer ${token}`;
            if (deliversExactDescriptor) await replyToAuthenticatedFeatures.promise;
            return Response.json(createRootLayoutFeaturesResponse({
                ...(deliversExactDescriptor ? { homeConnectionDescriptor: { ...target.descriptor, revision: 2 } } : {}),
                features: { encryption: { plaintextStorage: { enabled: true } }, e2ee: { keylessAccounts: { enabled: true } } },
                capabilities: { auth: { keyChallenge: { v2: true } }, serverIdentity: { serverIdentityId: homeId } },
            }));
        }
        if (pathname === '/v1/auth/challenge') {
            return Response.json({ challengeId: 'first-create', nonce: 'first-create-nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: serverUrl, serverIdentityId: homeId } });
        }
        if (pathname === '/v1/auth') {
            const body = JSON.parse(String(init?.body)) as { publicKey: string; contentPublicKey: string };
            registered = { publicKey: body.publicKey, contentPublicKey: body.contentPublicKey };
            return Response.json({ token });
        }
        if (pathname === '/v1/account/encryption/currentness') {
            if (previousSignIn) return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (!registered) return new Response('{}', { status: 404 });
            return Response.json({
                mode: 'e2ee', version: 1, updatedAt: 1,
                signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(registered.publicKey)),
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(registered.contentPublicKey)),
                recipientEnvelopeReadiness: { status: 'available' },
            });
        }
        if (pathname === '/v1/account/encryption') {
            if (init?.method !== 'PATCH') return Response.json({ mode: previousSignIn ? 'plain' : 'e2ee', updatedAt: 1 });
            if (!registered) throw new Error('Enrollment ran before the Home registered the Account');
            expect(new Headers(init.headers).get('authorization') === `Bearer ${token}`).toBe(true);
            const body = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
            const facts = { homeId, accountId, ed25519Pk: encodeBase64(decodeBase64(registered.publicKey), 'base64url'), predecessorInstallations: [] };
            if (body.operation === 'prepare_pq_enrollment') {
                prepareRequestCount += 1;
                if (reapplyDescriptor && prepareRequestCount === 1) await replyToFirstPrepare.promise;
                return Response.json({ status: 'ready', ...facts });
            }
            const enrollment = {
                binding: { v: 1, ...facts, mlDsa65Pk: body.mlDsa65Pk, xWingDraft11Pk: body.xWingDraft11Pk },
                incumbentSignature: body.incumbentSignature,
                possessionSignature: body.possessionSignature,
            };
            enrollRequestCount += 1;
            verifiedEnrollment = Boolean(await verifyAccountPqEnrollmentV1(enrollment, facts));
            return Response.json({ status: 'enrolled', enrollment });
        }
        if (pathname === '/v1/account/profile') return Response.json({ id: previousSignIn ? previousAccountId : accountId });
        if (pathname === '/v1/account/settings') return Response.json({ settings: null, settingsVersion: 0 });
        if (pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
        return createEmptyAccountBootstrapHttpResponse(pathname, init) ?? new Response('{}', { status: 404 });
    });

    vi.stubGlobal('localStorage', browserStorageBackend);
    vi.stubGlobal('document', { documentElement: { classList: {
        contains: (name: string) => entry === 'switch' && name === 'launch-planet', remove: () => {},
    } } });
    const releaseLaunch = holdLaunchCurtain();
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const connection = await import('@/sync/runtime/orchestration/connectionManager');
    const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { executeHomeAuthentication } = await import('./executeHomeAuthentication');
    await profiles.upsertServerProfile({ serverUrl });
    const home = await profiles.setServerProfileIdentityForUrl(serverUrl, homeId);
    if (!home) throw new Error('Expected the Home profile to retain its identity');
    await profiles.setActiveServerId(home.id, { scope: 'device' });
    if (entry === 'switch') {
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: home.id }, previous)).toBe(true);
        await connection.restoreConnectionToActiveServer(previous);
    }

    const screen = await renderScreen(<AuthProvider initialCredentials={entry === 'switch' ? previous : null}>{null}</AuthProvider>);
    try {
        await act(async () => {
            const auth = getCurrentAuth();
            if (!auth) throw new Error('Expected the signed-out App to mount');
            await executeHomeAuthentication({ request, loginWithCredentials: auth.loginWithCredentials, returnTo: '/', keyChallengeV2Available: true });
            await connection.switchConnectionToActiveServer();
        });
        expect(getCurrentAuth()?.credentials?.token === token).toBe(true);
        if (entry === 'switch') expect(prepareRequestCount).toBe(0);
        finishLaunchCurtain();
        if (reapplyDescriptor) {
            // Let launch work reach its HTTP boundary even while exact Features is held.
            await vi.dynamicImportSettled();
            const first = connection.getAppliedActiveServerSnapshot();
            expect(first).toMatchObject({
                serverId: profiles.getActiveServerSnapshot().serverId,
                generation: profiles.getActiveServerSnapshot().generation,
            });
            replyToAuthenticatedFeatures.resolve();
            await act(async () => {
                await vi.waitFor(() => {
                    expect(profiles.getActiveServerSnapshot().connectionDescriptorRevision).toBe(2);
                    expect(connection.getAppliedActiveServerSnapshot()).toMatchObject({
                        serverId: first.serverId,
                        serverUrl: first.serverUrl,
                        generation: profiles.getActiveServerSnapshot().generation,
                    });
                    expect(connection.getAppliedActiveServerSnapshot().generation).toBeGreaterThan(first.generation);
                });
            });
            replyToFirstPrepare.resolve();
        }
        await vi.waitFor(() => expect(verifiedEnrollment).toBe(true));
        expect({ prepare: prepareRequestCount, enroll: enrollRequestCount }).toEqual({ prepare: 1, enroll: 1 });
    } finally {
        replyToFirstPrepare.resolve();
        replyToAuthenticatedFeatures.resolve();
        finishLaunchCurtain();
        releaseLaunch();
        await screen.unmount();
        await connection.disconnectActiveServerConnection();
        vi.unstubAllGlobals();
    }
});
