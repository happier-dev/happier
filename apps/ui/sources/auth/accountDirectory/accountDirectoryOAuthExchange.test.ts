import { createDirectoryEnrollmentFixture } from '@/dev/testkit/fixtures/directoryEnrollment';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock, type LocalStorageMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import {
    ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY,
    PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY,
    captureAccountDirectoryCredentialCustody,
    TokenStorage,
} from '@/auth/storage/tokenStorage';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { Modal } from '@/modal';
import type { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import type { ComponentProps } from 'react';
import { createExternalOAuthFinalizeContinuationV1, ExternalOAuthFinalizeAuthRequestSchema } from '@happier-dev/protocol/auth/externalOAuth';
import { createKeyChallengeProofSigningInputV3 } from '@happier-dev/protocol/auth/keyChallenge';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { adoptHomeProfile, removeServerProfile } from '@/sync/domains/server/serverProfiles';
import { IrohError } from '@happier-dev/iroh-native';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';

installTokenStorageWebPlatformMocks();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const certificate = vi.hoisted(() => ({ origin: '', prepared: [] as string[] }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(origin: string): Promise<HomeCertificateBindingResolution> {
            certificate.prepared.push(origin);
            return origin === certificate.origin
                ? { status: 'ready', bindingId: 'directory-binding' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'directory-listener', port: 49176, capability: 'directory-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));
const boundary = vi.hoisted(() => ({ request: vi.fn<(endpoint: string, path: string, init?: RequestInit) => Promise<Response>>() }));
vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
        runtimeFetch: async (input: RequestInfo | URL, init?: RequestInit, onIssued?: () => void) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            onIssued?.();
            return boundary.request(url.origin, `${url.pathname}${url.search}`, init);
        },
        resetRuntimeFetch: () => {},
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});
import { AUTHENTICATED_ACCOUNT_ENTRY_ROUTE, parseAuthenticatedAccountEntryRoute } from '@/components/navigation/accountEntry/authenticatedAccountEntryRoute';
import { accountDirectoryAuthClient, acquireAccountServiceAuthTransport } from './accountDirectoryAuthClient';

describe('Account Directory OAuth exchange custody', () => {
    let restore: () => void;
    let restoreLocks: () => void;
    let storage: LocalStorageMockHandle;
    let fixture: ReturnType<typeof createDirectoryHttpFixture>;
    beforeEach(() => {
        storage = installLocalStorageMock();
        restore = storage.restore;
        restoreLocks = installWebLockManagerMock().restore;
        fixture = createDirectoryHttpFixture();
        boundary.request.mockReset();
        boundary.request.mockImplementation(fixture.request);
    });
    afterEach(() => {
        certificate.origin = '';
        certificate.prepared.length = 0;
        vi.unstubAllGlobals();
        vi.mocked(Modal.show).mockReset();
        vi.mocked(Modal.confirm).mockReset();
        restoreLocks();
        restore();
    });

    it('uses the public Account Service certificate for both legs of a provider sign-in', async () => {
        const { service } = fixture;
        const canonicalServerUrl = 'https://canonical-directory.test';
        certificate.origin = service.endpointUrl;
        boundary.request.mockImplementation(async (endpoint, path, init) => {
            if (endpoint !== 'http://127.0.0.1:49176'
                || new Headers(init?.headers).get('x-happier-home-client-certificate-admission') !== 'directory-admission') {
                return Response.json({ error: 'client_certificate_required' }, { status: 403 });
            }
            if (path.includes('/params?')) return Response.json({
                url: 'https://github.com/login/oauth/authorize', purpose: 'account_directory', credentialTarget: 'account_directory',
                endpointUrl: service.endpointUrl, endpointServerIdentityId: service.serverIdentityId,
                canonicalServerUrl, expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
            if (path === '/v1/features') return Response.json({
                ...service.snapshot.features,
                capabilities: { ...service.snapshot.features.capabilities, server: { canonicalServerUrl } },
            });
            return fixture.request(service.endpointUrl, path, init);
        });
        const started = await accountDirectoryAuthClient.startOAuth({
            endpointUrl: service.endpointUrl, endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl, providerId: 'github', mode: 'keyless',
            entryIntent: { kind: 'refresh' }, returnTo: '/settings/account',
        });
        const result = await accountDirectoryAuthClient.exchangeOAuth({
            providerId: 'github', purpose: 'account_directory', credentialTarget: 'account_directory',
            endpointUrl: service.endpointUrl, serverIdentityId: service.serverIdentityId, canonicalServerUrl,
            pendingKey: 'server-pending', mode: 'keyless', pending: started.pending,
        });
        expect(result).toMatchObject({ kind: 'authenticated' });
        expect(certificate.prepared).toEqual([service.endpointUrl, service.endpointUrl]);
    });
    it('stops after native self transport rejects the exact descriptor instead of offering retry', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => { throw new IrohError('invalid_descriptor', 'Rejected descriptor'); } });
        const profile = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: fixture.service.serverIdentityId,
                canonicalServerUrl: fixture.service.canonicalServerUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] },
            source: 'account-directory', descriptorAuthority: 'current_connection_observation',
        });
        try {
            await expect(acquireAccountServiceAuthTransport(fixture.service))
                .rejects.toMatchObject({ canTryAgain: false, code: 'iroh_transport_failed_closed' });
            expect(boundary.request).not.toHaveBeenCalled();
        } finally {
            await removeServerProfile(profile.id);
        }
    });
    it('uses the invoking self transport for OAuth initiation without persisting its runtime origin', async () => {
        boundary.request.mockImplementation(async () => new Response(JSON.stringify({
            url: 'https://github.com/login/oauth/authorize', purpose: 'account_directory', credentialTarget: 'account_directory',
            endpointUrl: fixture.service.endpointUrl, endpointServerIdentityId: fixture.service.serverIdentityId,
            canonicalServerUrl: fixture.service.canonicalServerUrl, expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }), { headers: { 'Content-Type': 'application/json' } }));
        const input = { endpointUrl: fixture.service.endpointUrl, endpointServerIdentityId: fixture.service.serverIdentityId,
            canonicalServerUrl: fixture.service.canonicalServerUrl, providerId: 'github', mode: 'keyless' as const,
            entryIntent: { kind: 'enter' as const, target: { kind: 'automatic' as const } }, returnTo: '/setup/wizard',
            transport: { runtimeOrigin: 'https://connection.directory.example.test' },
        };
        const started = await accountDirectoryAuthClient.startOAuth(input);
        expect(boundary.request.mock.calls.map(([endpoint]) => endpoint)).toEqual([input.transport.runtimeOrigin]);
        const stored = await TokenStorage.getPendingAccountDirectoryAuth({
            endpoint: input.endpointUrl,
            serverIdentityId: input.endpointServerIdentityId,
        });
        expect(stored).toEqual(started.pending);
        expect(JSON.stringify(stored)).not.toContain(input.transport.runtimeOrigin);
    });
    it('returns from the browser to the exact link opened signed out, with the Home address it names', async () => {
        const entry = `/?${new URLSearchParams({
            server: 'https://home.example.test:3005/base',
            onboardingDestination: JSON.stringify(['/session/shared%2F1', 'https://home.example.test:3005', true, null]),
        })}`;
        const providerStart = Response.json({
            url: 'https://github.com/login/oauth/authorize', purpose: 'account_directory', credentialTarget: 'account_directory',
            endpointUrl: fixture.service.endpointUrl, endpointServerIdentityId: fixture.service.serverIdentityId,
            canonicalServerUrl: fixture.service.canonicalServerUrl, expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        boundary.request.mockImplementation(async (endpoint, path, init) => path.includes('/params?')
            ? providerStart.clone() : await fixture.request(endpoint, path, init));
        const start = {
            endpointUrl: fixture.service.endpointUrl, endpointServerIdentityId: fixture.service.serverIdentityId,
            canonicalServerUrl: fixture.service.canonicalServerUrl, providerId: 'github', mode: 'keyless' as const,
            entryIntent: { kind: 'enter' as const, target: { kind: 'automatic' as const } }, returnTo: AUTHENTICATED_ACCOUNT_ENTRY_ROUTE,
        };
        const target = { endpoint: start.endpointUrl, serverIdentityId: start.endpointServerIdentityId };
        await accountDirectoryAuthClient.startOAuth({ ...start, accountEntryReturnTo: entry });
        const first = await TokenStorage.getPendingAccountDirectoryAuth(target);
        expect(first?.accountEntryReturnTo).toBe(entry);
        // Trying again starts from what the first attempt stored.
        await accountDirectoryAuthClient.startOAuth({ ...start, accountEntryReturnTo: first!.accountEntryReturnTo });

        const result = await accountDirectoryAuthClient.exchangeOAuth({
            providerId: 'github', purpose: 'account_directory', credentialTarget: 'account_directory',
            endpointUrl: start.endpointUrl, serverIdentityId: start.endpointServerIdentityId, canonicalServerUrl: start.canonicalServerUrl,
            pendingKey: 'server-pending', mode: 'keyless', pending: await TokenStorage.getPendingAccountDirectoryAuth(target),
        });
        if (result.kind !== 'authenticated') throw new Error(JSON.stringify(result));
        // The address the browser holds, read back the way the route reads it.
        const address = new URL(`${result.destination.pathname}?${new URLSearchParams(result.destination.params)}`, 'https://app.example.test');
        expect(parseAuthenticatedAccountEntryRoute(Object.fromEntries(address.searchParams))?.returnTo).toBe(entry);
    });
    async function storedInput(service = fixture.service) {
        const record = {
            endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            provider: 'github', purpose: 'account_directory' as const, credentialTarget: 'account_directory' as const,
            entryIntent: { kind: 'enter' as const, target: { kind: 'explicit' as const, homeServerIdentityId: fixture.home.homeServerIdentityId } },
            mode: 'keyless' as const, proof: 'bound-proof', createdAt: Date.now(), expiresAt: Date.now() + 60_000,
            returnTo: '/setup/wizard',
        };
        expect(await TokenStorage.setPendingAccountDirectoryAuth(record)).toBe(true);
        return {
            providerId: 'github', purpose: 'account_directory', credentialTarget: 'account_directory',
            endpointUrl: record.endpoint, serverIdentityId: record.serverIdentityId, canonicalServerUrl: record.canonicalServerUrl,
            pendingKey: 'server-pending', mode: 'keyless', pending: await TokenStorage.getPendingAccountDirectoryAuth(record),
        };
    }

    it('commits only restricted credentials and returns to the recorded surface without Directory or Home work', async () => {
        const input = await storedInput();
        const result = await accountDirectoryAuthClient.exchangeOAuth(input);
        expect(result).toMatchObject({ kind: 'authenticated', destination: { pathname: '/setup/wizard', params: { mode: 'account-entry', accountServiceReturn: '1' } } });
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId })).toEqual({ token: fixture.directoryToken });
        expect(await TokenStorage.getPendingAccountDirectoryAuth({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId })).toBeNull();
        expect(fixture.state.calls.map(({ path }) => path)).toEqual(['/v1/features', '/v1/auth/external/github/finalize-keyless']);
        expect(JSON.stringify(result)).not.toContain('bound-proof');
        expect(await accountDirectoryAuthClient.exchangeOAuth(input)).toMatchObject({ kind: 'failed', code: 'invalid-pending' });
        // The replayed callback is refused from local custody alone, without any network request.
        expect(fixture.state.calls).toHaveLength(2);
    });

    it.each(['HTTPS link', 'automatic address', 'loopback link'] as const)(
        'finishes the provider return at the entered service despite an advisory Home (%s)', async (saved) => {
            const service = fixture.service;
            const loopback = 'http://127.0.0.1:49191';
            if (saved === 'loopback link') {
                boundary.request.mockImplementation(async (endpoint, path, init) => {
                    if (endpoint !== loopback) return Response.json({}, { status: 503 });
                    if (path === '/v1/features') return Response.json({
                        ...service.snapshot.features,
                        capabilities: { ...service.snapshot.features.capabilities, server: { canonicalServerUrl: loopback } },
                    });
                    return fixture.request(service.endpointUrl, path, init);
                });
            }
            const input = await storedInput(saved === 'loopback link'
                ? { ...service, endpointUrl: loopback, canonicalServerUrl: loopback } : service);
            const advisoryAddress = 'https://other-sign-in.example.test';
            const profile = await adoptHomeProfile({
                descriptor: { v: 1, revision: 1, homeServerIdentityId: input.serverIdentityId,
                    canonicalServerUrl: input.canonicalServerUrl, endpoints: [{ kind: 'https', url: advisoryAddress }] },
                source: 'qr', descriptorAuthority: 'advisory',
                ...(saved === 'automatic address' ? {
                    addressSelection: { serverIdentityId: input.serverIdentityId, canonicalServerUrl: input.canonicalServerUrl,
                        enteredUrl: advisoryAddress, useCanonical: false, selectedBy: 'automatic' },
                } : {}),
            });
            try {
                const result = await accountDirectoryAuthClient.exchangeOAuth(input);
                expect(boundary.request.mock.calls.map(([endpoint, path]) => [endpoint, path])).toEqual([
                    [input.endpointUrl, '/v1/features'],
                    [input.endpointUrl, '/v1/auth/external/github/finalize-keyless'],
                ]);
                expect(result).toMatchObject({ kind: 'authenticated' });
            } finally {
                await removeServerProfile(profile.id);
            }
        },
    );

    it('finishes the provider return through Iroh when the kept private address cannot serve enrollment', async () => {
        const { getIrohHomeTunnelRuntime, disposeIrohHomeTunnelRuntime } = await import('@/sync/runtime/nativeIrohTunnels/runtime');
        await disposeIrohHomeTunnelRuntime();
        const { createDesktopSecureStorageBoundary } = await import('@/dev/testkit/mocks/desktopSecureStorage');
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        const service = fixture.service;
        const endpoint = 'http://127.0.0.1:49191';
        const listener = 'http://127.0.0.1:49192';
        const homeEndpointId = 'a'.repeat(64);
        const input = await storedInput({ ...service, endpointUrl: endpoint, canonicalServerUrl: endpoint });
        const profile = await adoptHomeProfile({
            source: 'url', descriptorAuthority: 'current_connection_observation',
            descriptor: { v: 1, revision: 1, homeServerIdentityId: service.serverIdentityId, canonicalServerUrl: endpoint,
                endpoints: [{ kind: 'iroh', endpointId: homeEndpointId }] },
            addressSelection: { serverIdentityId: service.serverIdentityId, canonicalServerUrl: endpoint,
                enteredUrl: 'http://192.168.10.8:4000', useCanonical: false, selectedBy: 'person' },
        });
        getIrohHomeTunnelRuntime({ native: {
            ensureHomeTunnel: async () => ({
                leaseId: 'directory-tunnel', runtimeOrigin: listener, homeServerIdentityId: service.serverIdentityId,
                homeEndpointId, carrier: 'iroh', observedPath: 'direct', startedAtMs: 1,
            }),
            releaseHomeTunnel: async () => {},
        } });
        boundary.request.mockImplementation(async (origin, path, init) => {
            if (origin !== listener) return Response.json({}, { status: 503 });
            if (path === '/health') return Response.json({});
            if (path === '/v1/features') return Response.json({
                ...service.snapshot.features,
                capabilities: { ...service.snapshot.features.capabilities, server: { canonicalServerUrl: endpoint } },
            });
            return fixture.request(service.endpointUrl, path, init);
        });
        try {
            const result = await accountDirectoryAuthClient.exchangeOAuth(input);
            expect(result.kind, result.kind === 'failed' ? `${result.code}: ${String(result.error)}; requests: ${JSON.stringify(
                boundary.request.mock.calls.map(([origin, path]) => [origin, path]),
            )}` : undefined).toBe('authenticated');
            expect(boundary.request.mock.calls.map(([origin]) => origin)).not.toContain(endpoint);
            expect(boundary.request.mock.calls.map(([origin, path]) => [origin, path])).toContainEqual(
                [listener, '/v1/auth/external/github/finalize-keyless'],
            );
        } finally {
            await disposeIrohHomeTunnelRuntime();
            await removeServerProfile(profile.id);
        }
    });

    it('announces credential commit after the final cancellation check and before persistence', async () => {
        const input = await storedInput();
        const controller = new AbortController();
        const persistCredential = vi.spyOn(TokenStorage.accountDirectoryAuthCredentials, 'set');
        const onCredentialCommitStarted = vi.fn(() => {
            expect(controller.signal.aborted).toBe(false);
            expect(persistCredential).not.toHaveBeenCalled();
        });

        await expect(accountDirectoryAuthClient.exchangeOAuth({
            ...input,
            signal: controller.signal,
            onCredentialCommitStarted,
        })).resolves.toMatchObject({ kind: 'authenticated' });
        expect(onCredentialCommitStarted).toHaveBeenCalledOnce();
    });

    it('retains the recorded continuation when cancellation arrives after credential commit starts', async () => {
        const input = await storedInput();
        const controller = new AbortController();
        const result = await accountDirectoryAuthClient.exchangeOAuth({
            ...input,
            signal: controller.signal,
            onCredentialCommitStarted: () => controller.abort('late route teardown'),
        });

        expect(result).toEqual({ kind: 'cancelled', accountCredentialCommitted: true });
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        })).toEqual({ token: fixture.directoryToken });
        expect(TokenStorage.readAccountDirectoryOAuthReturn({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
            intent: input.pending!.entryIntent,
            invokingSurface: '/setup/wizard',
        })).toMatchObject({ entryIntent: input.pending!.entryIntent });
    });

    it('does not let a redeemed callback overwrite credentials after a newer OAuth start replaces custody', async () => {
        const input = await storedInput();
        if (!input.pending) throw new Error('Missing custody');
        const replacement = { ...input.pending, pending: 'replacement-provider-pending' };
        let replacementWrite: Promise<boolean> | null = null;

        expect(await accountDirectoryAuthClient.exchangeOAuth({
            ...input,
            onCredentialCommitStarted: () => {
                replacementWrite = TokenStorage.setPendingAccountDirectoryAuth(replacement);
            },
        })).toMatchObject({
            kind: 'failed',
            code: 'invalid-pending',
            accountCredentialCommitted: false,
        });
        await expect(replacementWrite).resolves.toBe(true);
        expect(await TokenStorage.getPendingAccountDirectoryAuth(replacement)).toEqual(replacement);
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        })).toBeNull();
        expect(TokenStorage.readAccountDirectoryOAuthReturn({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
            intent: input.pending.entryIntent,
            invokingSurface: '/setup/wizard',
        })).toBeNull();
    });

    it('does not let stale callback cleanup remove newer pending custody for the same service', async () => {
        const input = await storedInput();
        if (!input.pending) throw new Error('Missing custody');
        const replacement = { ...input.pending, pending: 'replacement-provider-pending' };
        const target = {
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        };
        expect(await TokenStorage.setPendingAccountDirectoryAuth(replacement)).toBe(true);

        expect(await TokenStorage.clearPendingAccountDirectoryAuth(target, {
            expected: input.pending,
        })).toBe(true);
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toEqual(replacement);
    });

    it('restores the prior credential and retains exact pending custody when pending removal fails', async () => {
        const input = await storedInput();
        if (!input.pending) throw new Error('Missing custody');
        const target = {
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        };
        await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: 'previous-directory-token' });
        storage.removeItemMock.mockImplementation((key) => {
            if (key.includes(PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY)) {
                throw new Error('pending storage unavailable');
            }
            storage.store.delete(key);
        });

        await expect(accountDirectoryAuthClient.exchangeOAuth(input)).resolves.toMatchObject({
            kind: 'failed',
            code: 'credential-storage-failed',
            accountCredentialCommitted: false,
        });
        await expect(TokenStorage.accountDirectoryAuthCredentials.get(target)).resolves.toEqual({
            token: 'previous-directory-token',
        });
        await expect(TokenStorage.getPendingAccountDirectoryAuth(target)).resolves.toEqual(input.pending);
        expect(TokenStorage.readAccountDirectoryOAuthReturn({
            ...target,
            intent: input.pending.entryIntent,
            invokingSurface: '/setup/wizard',
        })).toBeNull();
    });

    it('reports a committed partial result when pending removal and credential rollback both fail', async () => {
        const input = await storedInput();
        if (!input.pending) throw new Error('Missing custody');
        const target = {
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        };
        await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: 'previous-directory-token' });
        let credentialWrites = 0;
        storage.setItemMock.mockImplementation((key, value) => {
            if (key.includes(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY)) {
                credentialWrites += 1;
                if (credentialWrites === 2) throw new Error('credential rollback unavailable');
            }
            storage.store.set(key, value);
        });
        storage.removeItemMock.mockImplementation((key) => {
            if (key.includes(PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY)) {
                throw new Error('pending storage unavailable');
            }
            storage.store.delete(key);
        });

        await expect(accountDirectoryAuthClient.exchangeOAuth(input)).resolves.toMatchObject({
            kind: 'failed',
            code: 'credential-storage-failed',
            accountCredentialCommitted: true,
        });
        await expect(TokenStorage.accountDirectoryAuthCredentials.get(target)).resolves.toEqual({
            token: fixture.directoryToken,
        });
        await expect(TokenStorage.getPendingAccountDirectoryAuth(target)).resolves.toEqual(input.pending);
        expect(TokenStorage.readAccountDirectoryOAuthReturn({
            ...target,
            intent: input.pending.entryIntent,
            invokingSurface: '/setup/wizard',
        })).toBeNull();
    });

    it('returns only the original sanitized account-entry exit destination from custody', async () => {
        const input = await storedInput();
        if (!input.pending) throw new Error('Missing custody');
        await TokenStorage.setPendingAccountDirectoryAuth({ ...input.pending, accountEntryReturnTo: '/settings/account' });
        const pending = await TokenStorage.getPendingAccountDirectoryAuth(input.pending);
        const result = await accountDirectoryAuthClient.exchangeOAuth({ ...input, pending });
        expect(result).toMatchObject({ kind: 'authenticated', destination: { params: { accountEntryReturnTo: '/settings/account' } } });
        expect(await TokenStorage.setPendingAccountDirectoryAuth({ ...input.pending, accountEntryReturnTo: 'https://attacker.test' })).toBe(false);
    });

    it('releases recorded return custody once, only to its invoking surface', async () => {
        const input = await storedInput();
        const exchanged = await accountDirectoryAuthClient.exchangeOAuth(input);
        if (exchanged.kind !== 'authenticated') throw new Error('Exchange failed');
        const { consumeAccountServiceOAuthReturn } = await import('@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn');
        const options = { invokingSurface: '/setup/wizard', signal: new AbortController().signal };
        expect(await consumeAccountServiceOAuthReturn(exchanged.destination.params, { ...options, invokingSurface: '/settings/account' })).toEqual({ kind: 'invalid' });
        const consumed = await consumeAccountServiceOAuthReturn(exchanged.destination.params, options);
        expect(consumed).toMatchObject({ kind: 'consumed', input: { intent: input.pending!.entryIntent }, result: { kind: 'approval_required' } });
        const calls = fixture.state.calls.length;
        expect(await consumeAccountServiceOAuthReturn(exchanged.destination.params, options)).toEqual({ kind: 'invalid' });
        expect(fixture.state.calls).toHaveLength(calls);
    });

    it('attributes an unlinked Home to the provider recorded in the claimed exchange', async () => {
        const input = await storedInput();
        fixture.state.homes = [];
        fixture.state.preferredHomeServerIdentityId = null;
        const exchanged = await accountDirectoryAuthClient.exchangeOAuth(input);
        if (exchanged.kind !== 'authenticated') throw new Error('Exchange failed');
        const { consumeAccountServiceOAuthReturn } = await import('@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn');

        const consumed = await consumeAccountServiceOAuthReturn(
            { ...exchanged.destination.params, provider: 'untrusted-query-provider' },
            { invokingSurface: '/setup/wizard', signal: new AbortController().signal },
        );
        expect(consumed).toMatchObject({
            kind: 'consumed',
            input: { signInProvider: { id: 'github' } },
            result: { kind: 'explicit_target_not_linked', homeServerIdentityId: fixture.home.homeServerIdentityId },
        });
    });

    it('retries return discovery without repeating authentication or losing invoking custody', async () => {
        const input = await storedInput();
        const exchanged = await accountDirectoryAuthClient.exchangeOAuth(input);
        if (exchanged.kind !== 'authenticated') throw new Error('Exchange failed');
        const { consumeAccountServiceOAuthReturn } = await import('@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn');
        const options = { invokingSurface: '/setup/wizard', signal: new AbortController().signal };
        boundary.request.mockImplementationOnce(async () => { throw new TypeError('Network request failed'); });
        expect(await consumeAccountServiceOAuthReturn(exchanged.destination.params, options)).toEqual({ kind: 'retryable' });
        expect(await consumeAccountServiceOAuthReturn(exchanged.destination.params, options)).toMatchObject({ kind: 'consumed', result: { kind: 'approval_required' } });
        expect(fixture.state.calls.filter(({ path }) => path.includes('/finalize'))).toHaveLength(1);
        expect(await consumeAccountServiceOAuthReturn(exchanged.destination.params, options)).toEqual({ kind: 'invalid' });
    });

    it.each([403, 429, 503])('preserves discovery HTTP %s instead of treating every response failure as retryable', async (status) => {
        const input = await storedInput();
        const exchanged = await accountDirectoryAuthClient.exchangeOAuth(input);
        if (exchanged.kind !== 'authenticated') throw new Error('Exchange failed');
        boundary.request.mockImplementationOnce(async () => new Response('{}', { status }));
        const { consumeAccountServiceOAuthReturn } = await import('@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn');
        const result = await consumeAccountServiceOAuthReturn(exchanged.destination.params, { invokingSurface: '/setup/wizard', signal: new AbortController().signal });
        expect(result).toEqual({ kind: status === 403 ? 'invalid' : 'retryable' });
    });

    it.each([true, false])('keeps keyed OAuth material only for confirmed creation (%s)', async (accountCreated) => {
        const input = await storedInput();
        const secret = new Uint8Array(32).fill(23);
        const record = { ...input.pending!, mode: 'keyed' as const, proof: undefined, secret: encodeBase64(secret, 'base64url') };
        expect(await TokenStorage.setPendingAccountDirectoryAuth(record)).toBe(true);
        const shownKeys: Uint8Array[] = [];
        vi.mocked(Modal.show).mockImplementation(({ props }) => {
            const { secret, onSaved } = props as ComponentProps<typeof SecretKeyBackupModal>;
            if (!(secret instanceof Uint8Array)) throw new Error('Expected the recovery key bytes');
            shownKeys.push(secret.slice());
            queueMicrotask(() => { void onSaved?.(); });
            return 'recovery-key';
        });
        const operation = createExternalOAuthFinalizeContinuationV1({ providerId: input.providerId, pending: input.pendingKey });
        const challenge = {
            challengeId: 'directory-oauth-proof',
            nonce: 'cHJvb2Y',
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: fixture.service.canonicalServerUrl, serverIdentityId: fixture.service.serverIdentityId },
        };
        let issued = false;
        const enrollment = createDirectoryEnrollmentFixture(fixture.service.serverIdentityId, fixture.state.me.accountId, fixture.directoryToken);
        boundary.request.mockImplementation(async (endpoint, path, init) => {
            if (path === '/v1/account/encryption') return enrollment.request(init);
            if (path === '/v1/auth/challenge') {
                const payload: unknown = JSON.parse(String(init?.body));
                expect(payload).toEqual({ continuation: operation });
                issued = true;
                return new Response(JSON.stringify(challenge), { headers: { 'Content-Type': 'application/json' } });
            }
            if (path === '/v1/auth/external/github/finalize') {
                const parsed = ExternalOAuthFinalizeAuthRequestSchema.safeParse(JSON.parse(String(init?.body)));
                if (!issued || !parsed.success || parsed.data.challengeId !== challenge.challengeId || parsed.data.proofSuite !== 'ed25519') {
                    return new Response(JSON.stringify({ error: 'invalid-signature' }), { status: 400 });
                }
                const locator = decodeBase64(parsed.data.publicKey);
                const transcript = createKeyChallengeProofSigningInputV3({
                    proofSuite: 'ed25519', purpose: operation.kind, credentialKind: 'account_directory',
                    locator, challenge, continuation: operation.digest,
                });
                if (!sodium.crypto_sign_verify_detached(decodeBase64(parsed.data.signature), transcript, locator)) {
                    return new Response(JSON.stringify({ error: 'invalid-signature' }), { status: 400 });
                }
                if (accountCreated) enrollment.created(parsed.data.publicKey);
                const accepted = await fixture.request(endpoint, path, init);
                return Response.json({ ...await accepted.json(), ...(accountCreated ? { accountCreated: true } : {}) });
            }
            return fixture.request(endpoint, path, init);
        });
        const exchanged = await accountDirectoryAuthClient.exchangeOAuth({ ...input, mode: 'keyed', pending: await TokenStorage.getPendingAccountDirectoryAuth(record) });
        expect(enrollment.read() !== null).toBe(accountCreated);
        expect(shownKeys).toEqual(accountCreated ? [secret] : []);
        if (exchanged.kind !== 'authenticated') throw new Error('Exchange failed');
        expect(JSON.stringify(exchanged)).not.toContain(record.secret);
        const { consumeAccountServiceOAuthReturn } = await import('@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn');
        const consumed = await consumeAccountServiceOAuthReturn(exchanged.destination.params, { invokingSurface: '/setup/wizard', signal: new AbortController().signal });
        if (consumed.kind !== 'consumed') throw new Error('Return failed');
        expect(consumed.input.session.takeKeyAuthSecret()).toEqual(accountCreated ? secret : null);
        expect(consumed.input.session.takeKeyAuthSecret()).toBeNull();
        const custody = captureAccountDirectoryCredentialCustody(record);
        expect(await custody.readXWingPublicKey?.()).toEqual(accountCreated
            ? await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(secret)) : null);
    });

    it.each([
        { scenario: 'lost reply with an Account', answer: 'lost', accountExists: true, probes: 1, disclosed: true, kind: 'authenticated' },
        { scenario: 'lost reply without an Account', answer: 'lost', accountExists: false, probes: 1, disclosed: false, kind: 'failed', code: 'token-exchange-failed' },
        { scenario: 'lost reply and unreachable probe', answer: 'lost', accountExists: true, probes: 1, disclosed: true, kind: 'failed', code: 'token-exchange-failed', probeUnavailable: true },
        { scenario: 'the browser sent the request twice and the Account exists', answer: 'invalid-pending', accountExists: true, probes: 1, disclosed: true, kind: 'authenticated' },
        { scenario: 'the proof counts as used and the Account exists', answer: 'invalid-signature', accountExists: true, probes: 1, disclosed: true, kind: 'authenticated' },
        { scenario: 'the sign-in ran out before an Account was made', answer: 'invalid-pending', accountExists: false, probes: 1, disclosed: false, kind: 'failed', code: 'invalid-pending' },
        { scenario: 'credential saving fails', answer: 'created', probes: 0, disclosed: true, kind: 'failed', code: 'credential-storage-failed', failSave: true, later: true },
        { scenario: 'page leaves after submission', answer: 'created', probes: 0, disclosed: true, kind: 'cancelled', leavePage: true },
        { scenario: 'created with an unusable answer', answer: 'invalid', probes: 0, disclosed: true, kind: 'failed', code: 'invalid-response' },
        { scenario: 'typed refusal', answer: 'refused', probes: 0, disclosed: false, kind: 'failed', code: 'not-eligible' },
        { scenario: 'ordinary success', answer: 'created', probes: 0, disclosed: true, kind: 'authenticated' },
        { scenario: 'the person saves the key later', answer: 'created', probes: 0, disclosed: true, kind: 'authenticated', later: true },
        { scenario: 'the page closes while disclosure is open', answer: 'created', probes: 0, disclosed: true, kind: 'authenticated', interrupted: true },
        { scenario: 'enrollment is unavailable', answer: 'created', probes: 0, disclosed: true, kind: 'failed', code: 'token-exchange-failed', refuseEnrollment: true },
    ])('protects the generated key when $scenario', async ({
        answer, accountExists, probes, disclosed, kind, code, probeUnavailable, failSave, leavePage, refuseEnrollment, later, interrupted,
    }) => {
        fixture = createDirectoryHttpFixture({ sameServiceHome: true });
        const input = await storedInput();
        const controller = new AbortController();
        const target = { endpoint: input.endpointUrl, serverIdentityId: input.serverIdentityId };
        let signingPublicKey: string | undefined;
        const enrollment = createDirectoryEnrollmentFixture(input.serverIdentityId, fixture.state.me.accountId, fixture.directoryToken);
        let finalizations = 0;
        let existingAccountProbes = 0;
        let homeSilent = probeUnavailable;
        const reminder = { kind: 'account_service' as const, serverIdentityId: input.serverIdentityId };
        let pendingAtDisclosure: Promise<boolean> | undefined;
        const shownKeys: Uint8Array[] = [];
        vi.mocked(Modal.show).mockImplementation((modal) => {
            const { secret, onSaved, onDefer } = modal.props as ComponentProps<typeof SecretKeyBackupModal>;
            if (!(secret instanceof Uint8Array) || !onSaved || !onDefer) throw new Error('Expected the generated key bytes and a save step');
            shownKeys.push(secret.slice());
            pendingAtDisclosure = TokenStorage.getRecoveryKeyReminderPending(reminder);
            void pendingAtDisclosure.then(async () => {
                if (interrupted) modal.onHostUnmount?.();
                else if (later) await onDefer();
                else await onSaved();
            });
            return 'recovery-key';
        });
        if (later) vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        if (failSave) {
            storage.setItemMock.mockImplementation((key, value) => {
                if (key.includes(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY)) throw new Error('credential storage unavailable');
                storage.store.set(key, value);
            });
        }
        boundary.request.mockImplementation(async (endpoint, path, init) => {
            if (path === '/v1/account/encryption') return refuseEnrollment
                ? Response.json({ error: 'temporary_unavailable' }, { status: 503 })
                : enrollment.request(init);
            if (path === '/v1/auth/challenge' || path === '/v1/auth/account-directory/challenge') {
                return Response.json({
                    challengeId: path.includes('account-directory') ? 'existing-account-proof' : 'oauth-proof',
                    nonce: 'cHJvb2Y', issuedAt: new Date().toISOString(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: input.canonicalServerUrl, serverIdentityId: input.serverIdentityId },
                });
            }
            if (path === '/v1/auth/external/github/finalize') {
                finalizations += 1;
                const body = ExternalOAuthFinalizeAuthRequestSchema.parse(JSON.parse(String(init?.body)));
                expect(body.contentPublicKey).toBeTruthy();
                expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toEqual(input.pending);
                signingPublicKey = body.publicKey;
                enrollment.created(body.publicKey);
                if (answer === 'lost') throw new TypeError('Network request failed');
                if (answer === 'invalid-pending' || answer === 'invalid-signature') return Response.json({ error: answer }, { status: 400 });
                if (answer === 'refused') return Response.json({ error: 'not-eligible' }, { status: 403 });
                if (leavePage) {
                    controller.abort();
                    init?.signal?.throwIfAborted();
                }
                return Response.json({ accountCreated: true, ...(answer === 'invalid' ? {} : { token: fixture.directoryToken }) });
            }
            if (path === '/v1/auth/account-directory') {
                existingAccountProbes += 1;
                const body = JSON.parse(String(init?.body));
                expect(body.requireExistingAccount).toBe(true);
                if (body.proofSuite !== 'ed25519') {
                    return Response.json({ error: 'Invalid signature' }, { status: 401 });
                }
                expect(body.publicKey).toBe(signingPublicKey);
                if (homeSilent) throw new TypeError('Network request failed');
                return accountExists
                    ? Response.json({ success: true, token: fixture.directoryToken })
                    : Response.json({ error: 'account-not-found' }, { status: 401 });
            }
            return fixture.request(endpoint, path, init);
        });
        const result = await accountDirectoryAuthClient.exchangeOAuth({
            ...input, provisioningMode: 'e2ee', signal: controller.signal,
        });
        expect(result).toMatchObject({ kind, ...(code ? { code } : {}),
            ...(probeUnavailable ? { retryable: false } : answer === 'lost' && !accountExists ? { retryable: true } : {}) });
        expect(finalizations).toBe(1);
        expect(existingAccountProbes).toBe(probes);
        expect(shownKeys.length).toBe(disclosed ? 1 : 0);
        expect(Modal.confirm).toHaveBeenCalledTimes(later ? 1 : 0);
        expect(await TokenStorage.getRecoveryKeyReminderPending(reminder)).toBe(later === true || interrupted === true);
        if (disclosed) {
            expect(await pendingAtDisclosure, 'reminder persisted before the dialog opened').toBe(true);
            expect(encodeBase64(deriveAccountSigningPublicKey(shownKeys[0]!))).toBe(signingPublicKey);
            const modalProps = vi.mocked(Modal.show).mock.calls[0]?.[0].props as ComponentProps<typeof SecretKeyBackupModal> | undefined;
            const displayedBytes = modalProps?.secret;
            expect(displayedBytes instanceof Uint8Array && displayedBytes.every((byte) => byte === 0)).toBe(true);
        }
        if (probeUnavailable) {
            expect(vi.mocked(Modal.show).mock.calls[0]?.[0].props).toMatchObject({ description: expect.any(String) });
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toBeNull();

            // The Home answers when the person comes back with the key from the card.
            homeSilent = false;
            fixture.state.mode = 'e2ee';
            expect(await accountDirectoryAuthClient.loginWithKey({
                endpointUrl: input.endpointUrl, endpointServerIdentityId: input.serverIdentityId,
                canonicalServerUrl: input.canonicalServerUrl, secret: shownKeys[0]!,
                verifiedServerFeaturesSnapshot: fixture.service.snapshot,
            })).toEqual({ token: fixture.directoryToken });
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toEqual({ token: fixture.directoryToken });
            expect(finalizations).toBe(1);
        }
        if (result.kind === 'authenticated') {
            const { consumeAccountServiceOAuthReturn } = await import('@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn');
            const consumed = await consumeAccountServiceOAuthReturn(result.destination.params, {
                invokingSurface: '/setup/wizard', signal: new AbortController().signal,
            });
            if (consumed.kind !== 'consumed') throw new Error('Return failed');
            const secret = consumed.input.session.takeKeyAuthSecret();
            expect(secret).not.toBeNull();
            expect(encodeBase64(deriveAccountSigningPublicKey(secret!))).toBe(signingPublicKey);
            expect(consumed.input.session.takeKeyAuthSecret() === null).toBe(true);
            secret?.fill(0);
        } else {
            expect(TokenStorage.readAccountDirectoryOAuthReturn({
                ...target, intent: input.pending!.entryIntent, invokingSurface: '/setup/wizard',
            })).toBeNull();
        }
        if (interrupted) {
            const { TokenStorage: reloadedStorage } = await vi.importActual<typeof import('@/auth/storage/tokenStorage')>(
                '@/auth/storage/tokenStorage?reload',
            );
            expect(reloadedStorage === TokenStorage).toBe(false);
            expect(await reloadedStorage.getRecoveryKeyReminderPending(reminder)).toBe(true);
        }
    });

    it('does not resume recorded intent against a subsequently replaced Account credential', async () => {
        const input = await storedInput();
        const exchanged = await accountDirectoryAuthClient.exchangeOAuth(input);
        if (exchanged.kind !== 'authenticated') throw new Error('Exchange failed');
        await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId }, { token: 'another-account' });
        const calls = fixture.state.calls.length;
        const { consumeAccountServiceOAuthReturn } = await import('@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn');
        expect(await consumeAccountServiceOAuthReturn(exchanged.destination.params, { invokingSurface: '/setup/wizard', signal: new AbortController().signal })).toEqual({ kind: 'invalid' });
        expect(fixture.state.calls).toHaveLength(calls);
    });

    it('preserves exact relink-conflict provenance instead of offering a transient retry', async () => {
        const input = await storedInput();
        fixture.state.exchangeStatus = 409;
        expect(await accountDirectoryAuthClient.exchangeOAuth(input)).toMatchObject({ kind: 'relink_required', error: { status: 409, code: 'invalid_request' } });
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId })).toBeNull();
    });

    it('rejects callback endpoint and mode tampering before any exchange', async () => {
        const input = await storedInput();
        expect(await accountDirectoryAuthClient.exchangeOAuth({ ...input, endpointUrl: 'not a URL' })).toMatchObject({ kind: 'failed', code: 'invalid-pending', retryable: false });
        expect(await accountDirectoryAuthClient.exchangeOAuth({ ...input, endpointUrl: 'https://other.test' })).toMatchObject({ kind: 'failed', code: 'invalid-pending' });
        expect(await accountDirectoryAuthClient.exchangeOAuth({ ...input, mode: 'keyed' })).toMatchObject({ kind: 'failed', code: 'invalid-pending' });
        expect(boundary.request).not.toHaveBeenCalled();
    });
});
