import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import * as SecureStore from 'expo-secure-store';
import tweetnacl from 'tweetnacl';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { AccountDirectorySession } from '@/sync/domains/accountDirectory/accountDirectorySession';
import { TokenStorage, withAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { createDirectoryHttpFixture, toAccountDirectoryHomeWire } from './accountDirectoryTestFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

installDisconnectedServerSocketBoundary();
const { completeAccountServicePostAuth, resumeAccountServicePostAuth, supplyAccountServiceHomeMaterial } = await import('./completeAccountServicePostAuth');
const { adoptHomeProfile, buildHomeConnectionDescriptorForProfile, getActiveServerSnapshot, listServerProfiles, resolveServerProfileForPortableIdentity, resolveServerProfileScopeId, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { cancelPendingDirectoryHomeEnrollment, resumePendingDirectoryHomeEnrollment } = await import('./enrollDirectoryHome');
const activeServerSwitch = await import('@/sync/domains/server/activeServerSwitch');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
beforeAll(loadSyncSingletonForTests);

/** Non-secret binding to the Account credential that created the continuation. */
const TEST_CREDENTIAL_TOKEN_DIGEST = 'sha256:test-account-credential';
const realisticJWT = (subject = 'account-directory') => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: subject })), 'base64')}.signature`;


const request = vi.hoisted(() => vi.fn());

const service = {
    endpointUrl: 'https://directory.test',
    serverIdentityId: 'srv_directory',
    canonicalServerUrl: 'https://directory.test',
    capability: {
        version: 1 as const, homeDirectory: true, homeEnrollment: true,
        homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
    },
    snapshot: { status: 'ready' as const, features: createRootLayoutFeaturesResponse() },
};

const currentness = (mode: 'plain' | 'e2ee', secretByte = 7) => ({ mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: mode === 'plain' ? null : computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(secretByte))).publicKey), updatedAt: 0 });

function session(identity = service.serverIdentityId) {
    return new AccountDirectorySession({ endpoint: service.endpointUrl, serverIdentityId: identity }, { capability: service.capability });
}

describe('exact Account post-auth continuation', () => {
    beforeEach(async () => {
        request.mockReset();
        request.mockResolvedValue(new Response(JSON.stringify({ v: 1, homes: [], preferredHomeServerIdentityId: null })));
        setRuntimeFetch(async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === '/v1/auth/ping') return Response.json({});
            // Cold Socket.IO never connects; unrelated background readers have
            // no published domain rows in this Account-continuation fixture.
            if (['/v1/profile', '/v2/account/settings', '/v2/sessions', '/v1/machines'].includes(url.pathname)) {
                return Response.json({}, { status: 404 });
            }
            return request(`${url.pathname}${url.search}`, init);
        });
        await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId }, { token: realisticJWT() });
    });
    afterEach(async () => {
        await disconnectActiveServerConnection();
        resetRuntimeFetch();
        vi.restoreAllMocks();
    });

    it('rejects mismatched service custody before any request', async () => {
        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session('srv_other'), intent: { kind: 'enter', target: { kind: 'automatic' } } }))
            .toMatchObject({ kind: 'failure', code: { source: 'local', code: 'session_mismatch' }, recovery: 'stop' });
        expect(request).not.toHaveBeenCalled();
    });

    it('stops an aborted intent before any request', async () => {
        const abort = new AbortController();
        abort.abort();
        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent: { kind: 'enter', target: { kind: 'automatic' } }, signal: abort.signal }))
            .toEqual({ kind: 'stopped', reason: 'cancelled' });
        expect(request).not.toHaveBeenCalled();
    });

    it('refreshes and adopts Directory Homes for account-only Settings authentication without entering a Home', async () => {
        const focusSwitch = vi.spyOn(activeServerSwitch, 'setActiveServerAndSwitch');
        const fixture = createDirectoryHttpFixture();
        fixture.state.approval = 'approved';
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : fixture.home.canonicalServerUrl,
            path,
            init,
        ));
        const focus = getActiveServerSnapshot();

        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST,
            service,
            session: session(),
            intent: { kind: 'refresh' },
        })).toEqual({ kind: 'account_connected' });
        expect(resolveServerProfileForPortableIdentity(fixture.home.homeServerIdentityId).kind).toBe('resolved');
        expect(getActiveServerSnapshot()).toMatchObject({
            serverId: focus.serverId,
            serverUrl: focus.serverUrl,
            isSelectionExplicit: focus.isSelectionExplicit,
        });
        expect(focusSwitch).not.toHaveBeenCalled();
        expect(fixture.state.calls.map(({ path }) => path)).toEqual([
            '/v1/account-directory/homes', '/v1/account-directory/me',
        ]);
        focusSwitch.mockRestore();
    });

    it('keeps account-only Settings authentication non-focusing when the Directory has no Homes', async () => {
        const focusSwitch = vi.spyOn(activeServerSwitch, 'setActiveServerAndSwitch');
        const focus = getActiveServerSnapshot();

        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST,
            service,
            session: session(),
            intent: { kind: 'refresh' },
        })).toEqual({ kind: 'account_connected_no_homes' });
        expect(getActiveServerSnapshot()).toMatchObject({
            serverId: focus.serverId,
            serverUrl: focus.serverUrl,
            isSelectionExplicit: focus.isSelectionExplicit,
        });
        expect(focusSwitch).not.toHaveBeenCalled();
        expect(request.mock.calls.map(([path]) => path)).toEqual(['/v1/account-directory/homes']);
        focusSwitch.mockRestore();
    });

    it('enters the sole same-service Home without creating a local Home', async () => {
        const fixture = createDirectoryHttpFixture({ sameServiceHome: true });
        fixture.state.preferredHomeServerIdentityId = null;
        fixture.state.homes = [{ ...fixture.home, preferred: false }];
        fixture.state.approval = 'approved';
        const profilesBefore = new Set(listServerProfiles().map((profile) => profile.id));
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            fixture.service.endpointUrl, path, init,
        ));
        const result = await completeAccountServicePostAuth({
            credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST,
            service, session: session(),
            intent: { kind: 'enter', target: { kind: 'automatic' } },
        });

        expect(result).toEqual({
            kind: 'home_entered', homeServerIdentityId: service.serverIdentityId, selection: 'sole',
        });
        const addedProfiles = listServerProfiles().filter((profile) => !profilesBefore.has(profile.id));
        expect(addedProfiles).toEqual([expect.objectContaining({ serverIdentityId: service.serverIdentityId })]);
        expect(await TokenStorage.getCredentialsForServerUrl(service.endpointUrl, { serverId: service.serverIdentityId }))
            .toEqual({ token: fixture.token });
        expect(getActiveServerSnapshot().serverId).toBe(service.serverIdentityId);
    });

    it('adds and enters the same-service Home from a desktop with an existing local Home', async () => {
        const localIdentity = 'srv_existing_personal_home';
        const localUrl = 'https://personal-home.test';
        const localProfile = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: localIdentity, canonicalServerUrl: localUrl,
                revision: 1, endpoints: [{ kind: 'https', url: localUrl }] },
            source: 'manual',
        });
        await TokenStorage.setCredentialsForServerUrl(localUrl, { serverId: localIdentity }, { token: 'local-home-token' });
        await setActiveServerId(localProfile.id);
        const fixture = createDirectoryHttpFixture({ sameServiceHome: true });
        fixture.state.preferredHomeServerIdentityId = null;
        fixture.state.homes = [{ ...fixture.home, preferred: false }];
        fixture.state.approval = 'approved';
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            fixture.service.endpointUrl, path, init,
        ));

        const result = await completeAccountServicePostAuth({
            credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST,
            service, session: session(),
            intent: { kind: 'enter', target: { kind: 'automatic' } },
        });

        expect(result).toEqual({
            kind: 'home_entered', homeServerIdentityId: service.serverIdentityId, selection: 'sole',
        });
        expect(resolveServerProfileForPortableIdentity(localIdentity).kind).toBe('resolved');
        expect(resolveServerProfileForPortableIdentity(service.serverIdentityId).kind).toBe('resolved');
        expect(await TokenStorage.getCredentialsForServerUrl(localUrl, { serverId: localIdentity }))
            .toEqual({ token: 'local-home-token' });
        expect(getActiveServerSnapshot().serverId).toBe(service.serverIdentityId);
    });

    it('still focuses the exact Home for an explicit enter intent', async () => {
        const focusSwitch = vi.spyOn(activeServerSwitch, 'setActiveServerAndSwitch').mockResolvedValue('switched');
        const fixture = createDirectoryHttpFixture();
        fixture.state.approval = 'approved';
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : fixture.home.canonicalServerUrl,
            path,
            init,
        ));

        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST,
            service,
            session: session(),
            intent: {
                kind: 'enter',
                target: { kind: 'explicit', homeServerIdentityId: fixture.home.homeServerIdentityId },
            },
        })).toEqual({
            kind: 'home_entered',
            homeServerIdentityId: fixture.home.homeServerIdentityId,
            selection: 'explicit',
        });
        const resolved = resolveServerProfileForPortableIdentity(fixture.home.homeServerIdentityId);
        expect(resolved.kind).toBe('resolved');
        expect(focusSwitch).toHaveBeenCalledOnce();
        expect(focusSwitch).toHaveBeenCalledWith(expect.objectContaining({
            serverId: resolved.kind === 'resolved' ? resolveServerProfileScopeId(resolved.profile) : '',
        }));
    });

    it('does not request an assertion when adoption of the selected Home fails', async () => {
        const fixture = createDirectoryHttpFixture();
        const conflictingIdentity = 'srv_conflicting_home';
        await adoptHomeProfile({
            descriptor: {
                ...fixture.home.connectionDescriptor,
                homeServerIdentityId: conflictingIdentity,
            },
            source: 'qr',
        });
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : fixture.home.canonicalServerUrl,
            path,
            init,
        ));

        const result = await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST,
            service,
            session: session(),
            intent: { kind: 'enter', target: { kind: 'automatic' } },
        });

        expect(result).toMatchObject({
            kind: 'failure',
            stage: 'refresh',
            targetHomeServerIdentityId: fixture.home.homeServerIdentityId,
            homeCredentialCommitted: false,
        });
        expect(fixture.state.calls.map(({ path }) => path)).toEqual([
            '/v1/account-directory/homes', '/v1/account-directory/me',
        ]);
    });

    it('refreshes and re-resolves the exact Home before a new enrollment retry', async () => {
        const fixture = createDirectoryHttpFixture();
        let failNextAssertion = true;
        request.mockImplementation((path: string, init?: RequestInit) => {
            if (path.includes('/login-assertion') && failNextAssertion) {
                failNextAssertion = false;
                throw new TypeError('Network request failed');
            }
            return fixture.request(
                path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : fixture.state.homes[0]!.canonicalServerUrl,
                path,
                init,
            );
        });
        const intent = { kind: 'enroll' as const, homeServerIdentityId: fixture.home.homeServerIdentityId };
        const input = { service, session: session(), credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, intent };
        const first = await completeAccountServicePostAuth(input);
        expect(first).toMatchObject({ kind: 'failure', stage: 'enroll', recovery: 'retry_stage' });

        const freshHome = {
            ...fixture.home,
            canonicalServerUrl: 'https://home-b-fresh.test',
            updatedAtMs: 2,
            connectionDescriptor: {
                ...fixture.home.connectionDescriptor,
                canonicalServerUrl: 'https://home-b-fresh.test',
                revision: 2,
                endpoints: [{ kind: 'https' as const, url: 'https://home-b-fresh.test' }],
            },
        };
        fixture.state.homes = [freshHome];
        fixture.state.approval = 'approved';

        expect(await resumeAccountServicePostAuth(input, first)).toEqual({
            kind: 'home_enrolled',
            homeServerIdentityId: fixture.home.homeServerIdentityId,
        });
        expect(fixture.state.calls.map(({ path }) => path).filter((path) => path === '/v1/account-directory/homes')).toHaveLength(2);
        expect(fixture.state.calls.filter(({ path }) => path === '/v1/auth/home-login').at(-1)?.endpoint)
            .toBe('https://home-b-fresh.test');
        const resolved = resolveServerProfileForPortableIdentity(fixture.home.homeServerIdentityId);
        if (resolved.kind !== 'resolved') throw new Error('Expected refreshed Home profile');
        expect(buildHomeConnectionDescriptorForProfile(resolved.profile))
            .toMatchObject({ revision: 2, canonicalServerUrl: 'https://home-b-fresh.test' });
    });

    it.each(['different-account-token', 'renewed-same-account-token', null])('stops a held Directory response after credential replacement or logout (%s)', async (replacement) => {
        const fixture = createDirectoryHttpFixture();
        let release!: (response: Response) => void;
        request.mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
        const original = session();
        const result = completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: original, intent: { kind: 'enter', target: { kind: 'automatic' } } });
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
        if (replacement) await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: realisticJWT(replacement) });
        else await TokenStorage.accountDirectoryAuthCredentials.logout(target);
        release(new Response(JSON.stringify({ v: 1, homes: [toAccountDirectoryHomeWire(fixture.home)], preferredHomeServerIdentityId: fixture.home.homeServerIdentityId })));
        expect(await result).toEqual({ kind: 'stopped', reason: 'superseded' });
        expect(request.mock.calls.map(([path]) => path)).toEqual(['/v1/account-directory/homes']);
        expect(original.snapshot.homes).toEqual([]);
        // An obsolete session must not remove the replacement credential.
        await original.logout();
        expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toEqual(replacement ? { token: realisticJWT(replacement) } : null);
        if (replacement) {
            request.mockResolvedValue(new Response(JSON.stringify({ v: 1, homes: [], preferredHomeServerIdentityId: null })));
            expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent: { kind: 'enter', target: { kind: 'automatic' } } }))
                .toEqual({ kind: 'account_connected_no_homes' });
        }
    });

    it.each(['plain', 'e2ee'] as const)('commits a freshly redeemed same-Account bearer with mode-correct %s material', async (mode) => {
        const fixture = createDirectoryHttpFixture();
        fixture.state.approval = 'approved';
        fixture.state.mode = mode;
        const descriptor = fixture.home.connectionDescriptor;
        await adoptHomeProfile({ descriptor, source: 'qr' });
        const oldToken = fixture.token.replace('signature', 'revoked-signature');
        const material = { secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        const initialCredentials = mode === 'plain'
            ? withAccountE2eeCustody({ token: oldToken, ...material }, 'historical')
            : { token: oldToken, ...material };
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, initialCredentials);
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : descriptor.canonicalServerUrl, path, init));
        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent: { kind: 'enroll', homeServerIdentityId: descriptor.homeServerIdentityId } }))
            .toEqual({ kind: 'home_enrolled', homeServerIdentityId: descriptor.homeServerIdentityId });
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .toMatchObject(mode === 'plain'
                ? withAccountE2eeCustody({ token: fixture.token, ...material }, 'historical')
                : { token: fixture.token, ...material });
    });

    it.each(['legacy secret', 'current encryption'] as const)('retains historical %s material when authoritative Home Account mode is plain', async (shape) => {
        const fixture = createDirectoryHttpFixture();
        fixture.state.approval = 'approved';
        fixture.state.mode = 'plain';
        const descriptor = fixture.home.connectionDescriptor;
        await adoptHomeProfile({ descriptor, source: 'qr' });
        const initialCredentials = shape === 'legacy secret'
            ? { token: fixture.token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') }
            : { token: fixture.token, encryption: {
                machineKey: encodeBase64(new Uint8Array(32).fill(7), 'base64'),
                publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7)).publicKey, 'base64'),
            } };
        await TokenStorage.setCredentialsForServerUrl(
            descriptor.canonicalServerUrl,
            { serverId: descriptor.homeServerIdentityId },
            withAccountE2eeCustody(initialCredentials, 'historical'),
        );
        const historicalCredentials = await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId });
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : descriptor.canonicalServerUrl,
            path,
            init,
        ));
        const intent = { kind: 'enroll' as const, homeServerIdentityId: descriptor.homeServerIdentityId };

        expect(await resumeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent }, {
            kind: 'home_material_required',
            homeServerIdentityId: descriptor.homeServerIdentityId,
            homeAccountId: 'account-home',
            intent,
            reason: 'missing_material',
        })).toEqual({ kind: 'home_enrolled', homeServerIdentityId: descriptor.homeServerIdentityId });
        expect(request.mock.calls.map(([path]) => path)).toEqual(['/v1/account/encryption/currentness']);
        expect(await TokenStorage.getCredentialsForServerUrl(
            descriptor.canonicalServerUrl,
            { serverId: descriptor.homeServerIdentityId },
        )).toEqual(historicalCredentials);
    });

    it('finishes plain-mode recovery without rewriting historical custody when token-only writes would fail', async () => {
        const fixture = createDirectoryHttpFixture();
        fixture.state.approval = 'approved';
        fixture.state.mode = 'plain';
        const descriptor = fixture.home.connectionDescriptor;
        await adoptHomeProfile({ descriptor, source: 'qr' });
        await TokenStorage.setCredentialsForServerUrl(
            descriptor.canonicalServerUrl,
            { serverId: descriptor.homeServerIdentityId },
            withAccountE2eeCustody({ token: fixture.token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') }, 'historical'),
        );
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : descriptor.canonicalServerUrl,
            path,
            init,
        ));
        const persistSecureStoreValue = SecureStore.setItemAsync;
        vi.spyOn(SecureStore, 'setItemAsync').mockImplementation(async (key, value, options) => {
            const parsed = JSON.parse(value) as unknown;
            if (
                key.includes('auth_credentials')
                && typeof parsed === 'object'
                && parsed !== null
                && !Array.isArray(parsed)
                && Object.keys(parsed).length === 1
                && (parsed as Record<string, unknown>).token === fixture.token
            ) {
                throw new Error('secure storage unavailable');
            }
            await persistSecureStoreValue(key, value, options);
        });
        const intent = { kind: 'enroll' as const, homeServerIdentityId: descriptor.homeServerIdentityId };

        expect(await resumeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent }, {
            kind: 'home_material_required',
            homeServerIdentityId: descriptor.homeServerIdentityId,
            homeAccountId: 'account-home',
            intent,
            reason: 'missing_material',
        })).toEqual({ kind: 'home_enrolled', homeServerIdentityId: descriptor.homeServerIdentityId });
        expect(request.mock.calls.map(([path]) => path)).toEqual(['/v1/account/encryption/currentness']);
        expect(await TokenStorage.getCredentialsForServerUrl(
            descriptor.canonicalServerUrl,
            { serverId: descriptor.homeServerIdentityId },
        )).toMatchObject({ token: fixture.token, secret: expect.any(String), custody: 'historical' });
    });

    it('commits the fresh same-Account bearer and retains invalid material for pinned recovery', async () => {
        const fixture = createDirectoryHttpFixture();
        fixture.state.approval = 'approved';
        fixture.state.mode = 'e2ee';
        const descriptor = fixture.home.connectionDescriptor;
        await adoptHomeProfile({ descriptor, source: 'qr' });
        const encryption = {
            machineKey: encodeBase64(new Uint8Array(32).fill(7), 'base64'),
            publicKey: encodeBase64(new Uint8Array(32).fill(8), 'base64'),
        };
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, {
            token: fixture.token.replace('signature', 'revoked-signature'), encryption,
        });
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : descriptor.canonicalServerUrl, path, init));
        const intent = { kind: 'enter' as const, target: { kind: 'explicit' as const, homeServerIdentityId: descriptor.homeServerIdentityId } };
        const focus = getActiveServerSnapshot();
        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent })).toEqual({
            kind: 'home_material_required', homeServerIdentityId: descriptor.homeServerIdentityId, homeAccountId: 'account-home', intent, reason: 'invalid_material',
        });
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .toMatchObject({ token: fixture.token, encryption });
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId }))
            .toEqual({ token: realisticJWT() });
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: focus.serverId, serverUrl: focus.serverUrl });
        expect(fixture.state.calls.filter((call) => call.path === '/v1/account/encryption/currentness'))
            .toEqual([expect.objectContaining({ endpoint: descriptor.canonicalServerUrl })]);
    });

    it('keeps material recovery bound to the originally enrolled Home Account across calls', async () => {
        const fixture = createDirectoryHttpFixture();
        fixture.state.approval = 'approved';
        fixture.state.mode = 'e2ee';
        const descriptor = fixture.home.connectionDescriptor;
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(
            path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : descriptor.canonicalServerUrl,
            path,
            init,
        ));
        const intent = { kind: 'enroll' as const, homeServerIdentityId: descriptor.homeServerIdentityId };
        const input = { credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent };
        // The real enrollment commits Account X's token and pauses for its key.
        const paused = await completeAccountServicePostAuth(input);
        expect(paused).toMatchObject({ kind: 'home_material_required', homeServerIdentityId: descriptor.homeServerIdentityId });
        if (paused.kind !== 'home_material_required') return;

        // While X's recovery card is retained, the same Home is signed in as
        // Account Y through an unrelated Home sign-in.
        const tokenFor = (sub: string) => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub })), 'base64')}.signature`;
        const accountY = { token: tokenFor('account-other'), secret: encodeBase64(new Uint8Array(32).fill(9), 'base64url') };
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, accountY);
        const callsBefore = fixture.state.calls.length;

        // Neither Y's valid material nor a retry may complete X's continuation.
        expect(await supplyAccountServiceHomeMaterial(input, paused, { homeServerIdentityId: descriptor.homeServerIdentityId,
            credentials: accountY })).toEqual({ kind: 'stopped', reason: 'superseded' });
        expect(await supplyAccountServiceHomeMaterial(input, paused, new Uint8Array(32).fill(9)))
            .toEqual({ kind: 'stopped', reason: 'superseded' });
        expect(await resumeAccountServicePostAuth(input, paused)).toEqual({ kind: 'stopped', reason: 'superseded' });
        expect(fixture.state.calls.slice(callsBefore).map(({ path }) => path)).not.toContain('/v1/auth');
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .toMatchObject(accountY);

        // A same-Account credential refresh is still the same continuation.
        const refreshedX = fixture.token.replace(/\.signature$/, '.refreshed-signature');
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, { token: refreshedX });
        const secretX = encodeBase64(new Uint8Array(32).fill(8), 'base64url');
        request.mockImplementation((path: string, init?: RequestInit) => path === '/v1/account/encryption/currentness'
            ? Promise.resolve(new Response(JSON.stringify(currentness('e2ee', 8))))
            : fixture.request(path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : descriptor.canonicalServerUrl, path, init));
        expect(await supplyAccountServiceHomeMaterial(input, paused, { homeServerIdentityId: descriptor.homeServerIdentityId,
            credentials: { token: refreshedX, secret: secretX } })).toEqual({ kind: 'home_enrolled', homeServerIdentityId: descriptor.homeServerIdentityId });
    });

    it('completes material when the app renews the same Account\'s Home sign-in during the mode lookup', async () => {
        const fixture = createDirectoryHttpFixture();
        const descriptor = fixture.home.connectionDescriptor;
        await adoptHomeProfile({ descriptor, source: 'qr' });
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, { token: fixture.token });
        // The connection claims its refresh credential as soon as the enrolled Home is applied.
        const renewed = { token: fixture.token.replace(/\.signature$/, '.renewed-signature'), refreshCredential: 'test-only-refresh' };
        request.mockImplementation(async (path: string) => {
            if (path !== '/v1/account/encryption/currentness') throw new Error(`Unexpected request ${path}`);
            await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, renewed);
            return new Response(JSON.stringify(currentness('plain')));
        });
        const intent = { kind: 'enroll' as const, homeServerIdentityId: descriptor.homeServerIdentityId };
        expect(await resumeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent }, {
            kind: 'home_material_required', homeServerIdentityId: descriptor.homeServerIdentityId, homeAccountId: 'account-home', intent, reason: 'missing_material',
        })).toEqual({ kind: 'home_enrolled', homeServerIdentityId: descriptor.homeServerIdentityId });
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId })).toEqual(renewed);
    });

    it('stops material completion when the Home credential changes during its mode lookup', async () => {
        const fixture = createDirectoryHttpFixture();
        const descriptor = fixture.home.connectionDescriptor;
        await adoptHomeProfile({ descriptor, source: 'qr' });
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, { token: fixture.token });
        let release!: (response: Response) => void;
        request.mockImplementation((path: string) => {
            if (path === '/v1/account/encryption/currentness') return new Promise<Response>((resolve) => { release = resolve; });
            throw new Error(`Unexpected request ${path}`);
        });
        const intent = { kind: 'enroll' as const, homeServerIdentityId: descriptor.homeServerIdentityId };
        const result = resumeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent }, {
            kind: 'home_material_required', homeServerIdentityId: descriptor.homeServerIdentityId, homeAccountId: 'account-home', intent, reason: 'missing_material',
        });
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, { token: 'replacement-home-token' });
        release(new Response(JSON.stringify(currentness('plain'))));
        expect(await result).toEqual({ kind: 'stopped', reason: 'superseded' });
    });

    it('refuses a held resumed Home approval after Directory credential replacement', async () => {
        await cancelPendingDirectoryHomeEnrollment();
        const fixture = createDirectoryHttpFixture();
        request.mockImplementation((path: string, init?: RequestInit) => fixture.request(path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : fixture.home.canonicalServerUrl, path, init));
        const enrolled = await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent: { kind: 'enroll', homeServerIdentityId: fixture.home.homeServerIdentityId } });
        expect(enrolled.kind).toBe('approval_required');
        fixture.state.approval = 'approved';
        let release!: () => void;
        request.mockImplementation(async (path: string, init?: RequestInit) => {
            const response = await fixture.request(path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : fixture.home.canonicalServerUrl, path, init);
            if (path === '/v1/auth/home-login') await new Promise<void>((resolve) => { release = resolve; });
            return response;
        });
        const resumed = resumePendingDirectoryHomeEnrollment();
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        const before = await TokenStorage.getCredentialsForServerUrl(fixture.home.canonicalServerUrl, { serverId: fixture.home.homeServerIdentityId });
        await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId }, { token: realisticJWT('replacement-account') });
        release();
        expect(await resumed).toMatchObject({ kind: 'stopped' });
        expect(await TokenStorage.getCredentialsForServerUrl(fixture.home.canonicalServerUrl, { serverId: fixture.home.homeServerIdentityId })).toEqual(before);
        expect(fixture.state.calls.filter((call) => call.path === '/v1/features/authenticated')).toEqual([]);
        await cancelPendingDirectoryHomeEnrollment();
    });

    it.each([
        ['directory_link_not_found', 'use_home_auth'],
        ['invalid_issuer', 'use_home_auth'],
        ['invalid_subject', 'use_home_auth'],
        ['invalid_audience', 'stop'],
        ['approval_rejected', 'stop'],
        ['approval_expired', 'stop'],
    ])('preserves terminal Home error %s for canonical recovery %s', async (code, recovery) => {
        const fixture = createDirectoryHttpFixture();
        request.mockImplementation((path: string, init?: RequestInit) => path === '/v1/auth/home-login'
            ? Promise.resolve(new Response(JSON.stringify({ error: code }), { status: 403 }))
            : fixture.request(path.startsWith('/v1/account-directory/') ? fixture.service.endpointUrl : fixture.home.canonicalServerUrl, path, init));
        const result = await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent: { kind: 'enroll', homeServerIdentityId: fixture.home.homeServerIdentityId } });
        expect(result).toMatchObject({ kind: 'failure', stage: 'enroll', recovery, targetHomeServerIdentityId: fixture.home.homeServerIdentityId });
        if (code === 'approval_rejected' || code === 'approval_expired') {
            expect(result).toMatchObject({ code: { source: 'home', code: code === 'approval_rejected' ? 'rejected' : 'expired' } });
        } else expect(result).toMatchObject({ code: { source: 'directory', code } });
    });

    it('completes explicit Home authentication without repeating a missing Directory target lookup or enrollment', async () => {
        const homeServerIdentityId = 'srv_direct_home';
        const endpoint = 'https://direct-home.test';
        await adoptHomeProfile({ descriptor: { v: 1, homeServerIdentityId, canonicalServerUrl: endpoint,
            revision: 1, endpoints: [{ kind: 'https', url: endpoint }] },
            source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
        const credentials = { token: `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'direct-account' })), 'base64')}.signature` };
        const renewed = { token: credentials.token.replace(/\.signature$/, '.renewed'), refreshCredential: 'test-only-refresh' };
        await TokenStorage.setCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId }, renewed);
        request.mockImplementation(async (path: string) => {
            if (path === '/v1/account/encryption/currentness') return new Response(JSON.stringify(currentness('plain')));
            throw new Error(`Unexpected repeated ceremony: ${path}`);
        });
        const input = { service, session: session(), credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, intent: { kind: 'enroll' as const, homeServerIdentityId } };
        const previous = { kind: 'explicit_target_not_linked' as const, homeServerIdentityId };
        expect(await resumeAccountServicePostAuth(input, previous, { homeServerIdentityId, credentials }))
            .toEqual({ kind: 'home_enrolled', homeServerIdentityId });
        expect(request.mock.calls.every(([path]) => path === '/v1/account/encryption/currentness')).toBe(true);
        expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual(renewed);
        expect(await resumeAccountServicePostAuth(input, previous, { homeServerIdentityId: 'srv_other', credentials }))
            .toEqual({ kind: 'stopped', reason: 'superseded' });
        await TokenStorage.setCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId }, { token: realisticJWT('another-account') });
        expect(await resumeAccountServicePostAuth(input, previous, { homeServerIdentityId, credentials }))
            .toEqual({ kind: 'stopped', reason: 'superseded' });
        await TokenStorage.removeCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId });
        expect(await resumeAccountServicePostAuth(input, previous, { homeServerIdentityId, credentials }))
            .toEqual({ kind: 'stopped', reason: 'superseded' });
    });

    it.each([
        { refusedBy: 'the Home', path: '/v1/account/directory-links/', recovery: 'use_home_auth' },
        { refusedBy: 'the Account Service', path: '/v1/account-directory/homes/', recovery: 'reauthenticate_account' },
    ] as const)('asks to sign in again where the sign-in ended when $refusedBy refuses it during a link', async ({ path: refusedPath, recovery }) => {
        const fixture = createDirectoryHttpFixture();
        const profile = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor, source: 'account-directory' });
        await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: fixture.home.homeServerIdentityId }, { token: fixture.token });
        request.mockImplementation(async (path: string) => {
            if (path.startsWith(refusedPath)) return Response.json({ error: 'invalid_token' }, { status: 401 });
            if (path === '/v1/account-directory/homes') return fixture.request(service.endpointUrl, path);
            if (path === '/v1/account-directory/me') return Response.json({ v: 1, accountId: 'directory-subject', encryptionMode: 'plain',
                displayName: null, avatar: null, linkedAuthenticationMethods: [] });
            if (path === '/v1/account-directory/private-labels/recipient-census') return Response.json({ contentEncryptionMode: 'plain', recipients: [] });
            if (path.startsWith('/v1/account/directory-links/')) return Response.json({ v: 1, issuerServerIdentityId: service.serverIdentityId,
                issuerSubjectId: 'directory-subject', issuerSigningKeyId: service.capability.homeLoginAssertion.keyId,
                issuerSigningPublicKeyBase64Url: service.capability.homeLoginAssertion.publicKeyBase64Url });
            throw new Error(`Unexpected request ${path}`);
        });
        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(),
            intent: { kind: 'link', homeServerIdentityId: fixture.home.homeServerIdentityId } }))
            .toMatchObject({ kind: 'failure', stage: 'link', recovery, targetHomeServerIdentityId: fixture.home.homeServerIdentityId });
        expect(request.mock.calls.some(([path]) => String(path).startsWith(refusedPath))).toBe(true);
    });

    it('retains account sign-in with no Homes and preserves an absent explicit target', async () => {
        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent: { kind: 'enter', target: { kind: 'automatic' } } }))
            .toEqual({ kind: 'account_connected_no_homes' });
        request.mockResolvedValue(new Response(JSON.stringify({ v: 1, homes: [], preferredHomeServerIdentityId: null })));
        expect(await completeAccountServicePostAuth({ credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, service, session: session(), intent: { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: 'srv_a' } } }))
            .toEqual({ kind: 'explicit_target_not_linked', homeServerIdentityId: 'srv_a' });
    });

    it.each(['unrotated', 'obsolete', 'rotated', 'rotated_history_unavailable'] as const)('validates %s Home material before exact Account-bound authentication', async (variant) => {
        const homeServerIdentityId = 'srv_material_home';
        const endpoint = 'https://material-home.test';
        const descriptor = { v: 1 as const, homeServerIdentityId, canonicalServerUrl: endpoint, revision: 1,
            endpoints: [{ kind: 'https' as const, url: endpoint }] };
        await adoptHomeProfile({ descriptor, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-bound' })), 'base64')}.signature`;
        expect(await TokenStorage.setCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId }, { token })).toBe(true);
        expect(resolveServerProfileForPortableIdentity(homeServerIdentityId).kind).toBe('resolved');
        expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual({ token });
        const intent = { kind: 'enroll' as const, homeServerIdentityId };
        const input = { service, session: session(), credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, intent };
        const previous = { kind: 'home_material_required' as const, homeServerIdentityId, homeAccountId: 'account-bound', intent, reason: 'missing_material' as const };
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: homeServerIdentityId }, auth: { keyChallenge: { v2: true } },
            accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1' },
        } });
        const secret = new Uint8Array(32).fill(variant === 'unrotated' ? 7 : 8);
        const rotated = variant === 'rotated' || variant === 'rotated_history_unavailable'
            ? await createRotatedRecoveryAccountFixture({ homeId: homeServerIdentityId, accountId: 'account-bound',
                previousSecret: new Uint8Array(32).fill(7), currentSecret: secret })
            : null;
        const locator = rotated?.locator;
        const homeCurrentness = rotated?.currentness ?? currentness('e2ee');
        request.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') return Response.json(homeCurrentness);
            if (path === '/v1/features') return new Response(JSON.stringify(features), { headers: { 'Content-Type': 'application/json' } });
            if (path === '/v1/auth/challenge') {
                expect(JSON.parse(String(init?.body))).toEqual({ expectedAccountId: 'account-bound' });
                return new Response(JSON.stringify({ challengeId: 'material-challenge', nonce: 'nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: endpoint, serverIdentityId: homeServerIdentityId } }));
            }
            if (path === '/v1/auth') {
                if (locator) expect(JSON.parse(String(init?.body))).toMatchObject({
                    proofSuite: 'ml-dsa-65', expectedAccountId: 'account-bound', requireExistingAccount: true,
                });
                return Response.json({ token });
            }
            if (rotated && path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
                return variant === 'rotated' ? Response.json(rotated.historyResponse) : Response.json({ error: 'unavailable' }, { status: 503 });
            }
            throw new Error(`Unexpected material request: ${path}`);
        });
        const parsed = parseRecoveryKey(formatRecoveryKey(secret, locator));
        if (!parsed.ok) throw new Error('Expected the recovery form input to parse');
        const result = await supplyAccountServiceHomeMaterial(input, previous, parsed.locator
            ? { secret: parsed.bytes, locator: parsed.locator } : parsed.bytes);
        if (variant === 'obsolete') {
            expect(result).toMatchObject({ kind: 'home_material_required', reason: 'invalid_material' });
            expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual({ token });
            expect(request.mock.calls.map(([path]) => path)).not.toContain('/v1/auth');
            return;
        }
        if (variant === 'rotated_history_unavailable') {
            // The key was right; the Home could not serve what older content needs, so nothing is saved half-readable.
            expect(result).toMatchObject({ kind: 'failure', stage: 'material', recovery: 'retry_stage' });
            expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual({ token });
            return;
        }
        expect(request.mock.calls.map(([path]) => path)).toContain('/v1/auth');
        expect(result).toEqual({ kind: 'home_enrolled', homeServerIdentityId });
        expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual({
            token, secret: encodeBase64(secret, 'base64url'),
            ...(rotated ? { recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey } : {}),
            encryptionOffAtMs: expect.any(Number),
        });
    });

    it.each([false, true])('accepts paired material only for the retained exact Home and Account (rotated=%s)', async (rotated) => {
        const homeServerIdentityId = 'srv_paired_material';
        const endpoint = 'https://paired-material.test';
        await adoptHomeProfile({ descriptor: { v: 1, homeServerIdentityId, canonicalServerUrl: endpoint, revision: 1,
            endpoints: [{ kind: 'https', url: endpoint }] }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
        const tokenFor = (sub: string) => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub })), 'base64')}.signature`;
        const token = tokenFor('retained-account');
        await TokenStorage.setCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId }, { token });
        const recoverySecret = new Uint8Array(32).fill(8);
        const locator = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7)).publicKey;
        const material = { secret: encodeBase64(recoverySecret, 'base64url'),
            ...(rotated ? { recoveryLocator: encodeBase64(locator, 'base64url') } : {}) };
        const observed = currentness('e2ee', rotated ? 7 : 8);
        const rotatedCurrentness = rotated ? {
            signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator),
            rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
                (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)))).publicKey),
        } : {};
        request.mockImplementation(async (path: string) => {
            expect(path).toBe('/v1/account/encryption/currentness');
            return Response.json({ ...observed, ...rotatedCurrentness });
        });
        const intent = { kind: 'enroll' as const, homeServerIdentityId };
        const input = { service, session: session(), credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, intent };
        const previous = { kind: 'home_material_required' as const, homeServerIdentityId, homeAccountId: 'retained-account', intent, reason: 'missing_material' as const };
        expect(await supplyAccountServiceHomeMaterial(input, previous, { homeServerIdentityId,
            credentials: { token: tokenFor('other-account'), ...material } })).toMatchObject({ kind: 'home_material_required', reason: 'invalid_material' });
        expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual({ token });
        expect(await supplyAccountServiceHomeMaterial(input, previous, { homeServerIdentityId: 'srv_other',
            credentials: { token, ...material } })).toMatchObject({ kind: 'home_material_required', reason: 'invalid_material' });
        expect(await supplyAccountServiceHomeMaterial(input, previous, { homeServerIdentityId,
            credentials: { token, ...material } })).toEqual({ kind: 'home_enrolled', homeServerIdentityId });
        expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual({ token, ...material, encryptionOffAtMs: expect.any(Number) });
    });

    it('keeps plaintext token-only and retries mode outages without authenticating the service again', async () => {
        const homeServerIdentityId = 'srv_plain_material';
        const endpoint = 'https://plain-material.test';
        const profile = await adoptHomeProfile({ descriptor: { v: 1, homeServerIdentityId, canonicalServerUrl: endpoint, revision: 1,
            endpoints: [{ kind: 'https', url: endpoint }] }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
        expect(buildHomeConnectionDescriptorForProfile(profile)?.homeServerIdentityId).toBe(homeServerIdentityId);
        // A committed Home credential always names its Account.
        const plainToken = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'plain-account' })), 'base64')}.signature`;
        await TokenStorage.setCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId }, { token: plainToken });
        const intent = { kind: 'enroll' as const, homeServerIdentityId };
        const input = { service, session: session(), credentialTokenDigest: TEST_CREDENTIAL_TOKEN_DIGEST, intent };
        const previous = { kind: 'home_material_required' as const, homeServerIdentityId, homeAccountId: 'plain-account', intent, reason: 'missing_material' as const };
        request.mockImplementation(async (path: string) => {
            expect(path).toBe('/v1/account/encryption/currentness');
            return new Response('{}', { status: 503 });
        });
        const unavailable = await resumeAccountServicePostAuth(input, previous);
        expect(unavailable).toMatchObject({ kind: 'failure', stage: 'material', recovery: 'retry_stage', homeCredentialCommitted: true });
        request.mockImplementation(async (path: string) => {
            expect(path).toBe('/v1/account/encryption/currentness');
            return new Response(JSON.stringify(currentness('plain')));
        });
        expect(await resumeAccountServicePostAuth(input, unavailable)).toEqual({ kind: 'home_enrolled', homeServerIdentityId });
        expect(await TokenStorage.getCredentialsForServerUrl(endpoint, { serverId: homeServerIdentityId })).toEqual({ token: plainToken });
    });
});
