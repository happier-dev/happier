import { deriveNativeEmailPasswordAuthenticationKey, prepareNativeEmailPasswordSignInKey } from '../../../../apps/cli/src/auth/nativeEmailPasswordCrypto';
import { NativeEmailPasswordPreloginResponseV1Schema } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Agent as UndiciAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from 'undici';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installPasswordKdfWorkerBoundary, installProductionPasswordKdfWorkerBoundary } from '../../../../apps/ui/sources/dev/testkit/mocks/passwordKdfWorker';

import { createPqEnrolledTestAccount, createTestAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { startLoopbackAuthEmailSmtp } from '../../src/testkit/network/loopbackAuthEmailSmtp';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { createEphemeralTlsServerFixture, type EphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { startFakeGitHubOAuthServer, type StopFn } from '../../src/testkit/oauth/fakeGithubOAuthServer';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { parseRecoveryKey, formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import tweetnacl from 'tweetnacl';

const run = createRunDirs({ runLabel: 'core' });
const homeIdentity = 'srv_sameServiceBridgeE2e';
const storedContentHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
);

describe('core e2e: existing Account signs in to its Account Service and reaches the same Home', () => {
    let server: StartedServer | null = null;
    let ingress: HttpRequestRecordingProxy | null = null;
    let tlsFixture: EphemeralTlsServerFixture | null = null;
    let tlsDispatcher: UndiciAgent | null = null;
    let previousDispatcher: Dispatcher | null = null;
    let previousStorageScope: string | undefined;
    let stopOAuth: StopFn | null = null;
    let mail: Awaited<ReturnType<typeof startLoopbackAuthEmailSmtp>> | null = null;
    let baseUrl = '';

    async function authenticateWithOAuth(purpose: 'account' | 'account_directory'): Promise<string> {
        const proof = randomBytes(32).toString('base64');
        const query = new URLSearchParams({ mode: 'keyless', proofHash: createHash('sha256').update(proof).digest('hex') });
        if (purpose === 'account_directory') {
            query.set('purpose', purpose);
            query.set('endpointUrl', baseUrl);
            query.set('endpointServerIdentityId', homeIdentity);
            query.set('canonicalServerUrl', baseUrl);
        }
        const params = await fetchJson<{ url?: string }>(`${baseUrl}/v1/auth/external/github/params?${query}`);
        expect(params.status).toBe(200);
        expect(params.data.url).toEqual(expect.any(String));
        const authorizeResponse = await fetch(params.data.url!, { redirect: 'manual' });
        expect(authorizeResponse.status).toBe(302);
        const callbackResponse = await fetch(authorizeResponse.headers.get('location')!, { redirect: 'manual' });
        expect(callbackResponse.status).toBe(302);
        const pending = new URL(callbackResponse.headers.get('location')!).searchParams.get('pending');
        expect(pending).toBeTruthy();
        const finalized = await fetchJson<{ success?: boolean; token?: string }>(
            `${baseUrl}/v1/auth/external/github/finalize-keyless`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pending, proof }),
            },
        );
        expect(finalized.status).toBe(200);
        expect(finalized.data.success).toBe(true);
        expect(finalized.data.token).toEqual(expect.any(String));
        return finalized.data.token!;
    }

    async function createExistingSession(token: string, mode: 'e2ee' | 'plain', accountMachineKey?: Uint8Array,
        endpoint = baseUrl, dataKey = tweetnacl.randomBytes(32)): Promise<string> {
        const metadata = JSON.stringify({ v: 1 });
        const dataEncryptionKey = mode === 'e2ee' && accountMachineKey
            ? Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session',
                suite: 'legacy',
                dataKey,
                recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(accountMachineKey).publicKey,
                randomBytes: (length) => tweetnacl.randomBytes(length),
            })).toString('base64')
            : null;
        const created = await fetchJson<{ session?: { id?: string }; error?: string }>(`${endpoint}/v1/sessions`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...storedContentHeaders },
            body: JSON.stringify({
                tag: `same-service-bridge-${randomUUID()}`,
                metadataLayoutVersion: 1,
                sharedMetadata: { ciphertext: metadata },
                ownerMetadata: mode === 'plain'
                    ? { t: 'plain', v: { v: 1 } }
                    : { t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' },
                encryptionMode: mode,
                dataEncryptionKey,
                agentState: null,
            }),
        });
        expect(created.status, created.data.error).toBe(200);
        expect(created.data.session?.id).toEqual(expect.any(String));
        return created.data.session!.id!;
    }

    async function readVerificationMailToken(email: string, purpose: 'account_service' | null = 'account_service'): Promise<string> {
        const link = await vi.waitFor(() => {
            const received = mail?.findVerificationUrl(email);
            if (!received) throw new Error('Verification mail missing its link');
            return received;
        });
        const verification = new URL(link);
        expect(verification.origin).toBe(new URL(baseUrl).origin);
        expect(verification.searchParams.get('purpose')).toBe(purpose);
        const token = mail?.findVerificationToken(email);
        if (!token) throw new Error('Verification mail missing its link');
        return token;
    }

    async function provisionPasswordAccount(email: string, credentialTarget?: 'account_directory') {
        const request = await fetchJson<{ accepted?: boolean }>(`${baseUrl}/v1/auth/email/verify/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ v: 1, email, purpose: 'account_service' }),
        });
        expect(request.status).toBe(200);
        const bearer = await readVerificationMailToken(email);
        const password = 'Bridge password with spaces 42';
        const passwordKey = await prepareNativeEmailPasswordSignInKey(password);
        const provisioned = await fetchJson<{ token?: string; accountId?: string; error?: string }>(`${baseUrl}/v1/auth/email/provision`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                v: 1, email,
                admission: { kind: 'native_email_verification', token: bearer },
                account: { mode: 'plain', ...passwordKey },
                ...(credentialTarget ? { credentialTarget } : {}),
            }),
        });
        expect(provisioned.status, provisioned.data.error).toBe(200);
        expect(provisioned.data.token).toEqual(expect.any(String));
        return { token: provisioned.data.token!, password };
    }

    async function loginWithPassword(email: string, password: string, credentialTarget?: 'account_directory') {
        const prelogin = await fetchJson<unknown>(`${baseUrl}/v1/auth/email/prelogin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ v: 1, email }),
        });
        expect(prelogin.status).toBe(200);
        const { kdf } = NativeEmailPasswordPreloginResponseV1Schema.parse(prelogin.data);
        const authKey = await deriveNativeEmailPasswordAuthenticationKey({ password, kdf });
        const result = await fetchJson<{ token?: string; error?: string }>(`${baseUrl}/v1/auth/email/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ v: 1, email, authKey, ...(credentialTarget ? { credentialTarget } : {}) }),
        });
        expect(result.status, result.data.error).toBe(200);
        expect(result.data.token).toEqual(expect.any(String));
        return result.data.token!;
    }

    async function savePlainSettings(token: string) {
        const current = await fetchJson<{ version?: number }>(`${baseUrl}/v2/account/settings`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        expect(current.status).toBe(200);
        const content = { t: 'plain' as const, v: { schemaVersion: 2, backendEnabledById: {},
            notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: false } } };
        const saved = await fetchJson<{ success?: boolean }>(`${baseUrl}/v2/account/settings`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...storedContentHeaders },
            body: JSON.stringify({ expectedVersion: current.data.version ?? 0, content }),
        });
        expect(saved.status).toBe(200);
        expect(saved.data.success).toBe(true);
        return content;
    }

    async function enterFromFreshClient(directoryToken: string, expectedSessionId: string) {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `same_service_home_bridge_password_${randomUUID()}`;
        vi.resetModules();
        const ui = {
            serverFeatures: await import('@/sync/api/capabilities/serverFeaturesClient'),
            directorySession: await import('@/sync/domains/accountDirectory/accountDirectorySession'),
            postAuth: await import('@/sync/ops/accountDirectory/completeAccountServicePostAuth'),
            tokenStorage: await import('@/auth/storage/tokenStorage'),
            profiles: await import('@/sync/domains/server/serverProfiles'),
        };
        const observed = await ui.serverFeatures.probeServerFeaturesAtUrl({ endpointUrl: baseUrl, force: true });
        expect(observed.status).toBe('ready');
        if (observed.status !== 'ready') throw new Error('Account Service features unavailable');
        const capability = ui.directorySession.parseAccountDirectoryCapability(observed.features.capabilities.accountDirectory);
        expect(capability?.homeDirectory).toBe(true);
        if (!capability) throw new Error('Account Service directory unavailable');
        const service = { endpointUrl: baseUrl, serverIdentityId: homeIdentity, canonicalServerUrl: baseUrl,
            capability, snapshot: observed };
        const target = { endpoint: baseUrl, serverIdentityId: homeIdentity };
        const otherProfileIdsBefore = ui.profiles.listServerProfiles()
            .filter((profile) => profile.serverIdentityId !== homeIdentity)
            .map((profile) => profile.id).sort();
        expect(await ui.tokenStorage.TokenStorage.accountDirectoryAuthCredentials.set(target, { token: directoryToken })).toBe(true);
        const directory = await fetchJson<{ homes?: Array<{ homeServerIdentityId: string }>; preferredHomeServerIdentityId?: string }>(
            `${baseUrl}/v1/account-directory/homes`, { headers: { Authorization: `Bearer ${directoryToken}` } },
        );
        expect(directory.status).toBe(200);
        expect(directory.data.homes).toEqual([expect.objectContaining({ homeServerIdentityId: homeIdentity })]);
        expect(directory.data.preferredHomeServerIdentityId).toBe(homeIdentity);
        const result = await ui.postAuth.completeAccountServicePostAuth({
            service,
            session: ui.directorySession.createAccountDirectorySession(target, { capability }),
            credentialTokenDigest: await ui.tokenStorage.digestAccountDirectoryCredentialToken(directoryToken),
            intent: { kind: 'enter', target: { kind: 'automatic' } },
        });
        expect(result).toEqual({ kind: 'home_entered', homeServerIdentityId: homeIdentity, selection: 'preferred' });
        expect(ui.profiles.listServerProfiles().filter((profile) => profile.serverIdentityId === homeIdentity))
            .toHaveLength(1);
        expect(ui.profiles.listServerProfiles()
            .filter((profile) => profile.serverIdentityId !== homeIdentity)
            .map((profile) => profile.id).sort()).toEqual(otherProfileIdsBefore);
        const homeCredential = await ui.tokenStorage.TokenStorage.getCredentialsForServerUrl(baseUrl, { serverId: homeIdentity });
        expect(homeCredential?.token).toEqual(expect.any(String));
        const sessions = await fetchJson<{ sessions?: Array<{ id: string }> }>(`${baseUrl}/v2/sessions`, {
            headers: { Authorization: `Bearer ${homeCredential!.token}`, ...storedContentHeaders },
        });
        expect(sessions.status).toBe(200);
        expect(sessions.data.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: expectedSessionId })]));
        const settings = await fetchJson<{ content?: { t: string } }>(`${baseUrl}/v2/account/settings`, {
            headers: { Authorization: `Bearer ${homeCredential!.token}` },
        });
        expect(settings.status).toBe(200);
        expect(settings.data.content?.t).toBe('plain');
    }

    beforeAll(async () => {
        previousStorageScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `same_service_home_bridge_${randomUUID()}`;
        const testDir = run.testDir('same-service-home-bridge');
        const serverPort = await reserveAvailablePort();
        const internalUrl = `http://127.0.0.1:${serverPort}`;
        tlsFixture = await createEphemeralTlsServerFixture();
        const [key, cert, ca] = await Promise.all([
            readFile(tlsFixture.privateKeyPath),
            readFile(tlsFixture.leafCertificatePath),
            readFile(tlsFixture.caCertificatePath),
        ]);
        ingress = await startHttpRequestRecordingProxy({
            targetBaseUrl: internalUrl, tls: { key, cert },
            captureRequestBody: request => request.path.startsWith('/v1/auth/'),
        });
        baseUrl = ingress.baseUrl;
        const oauth = await startFakeGitHubOAuthServer();
        stopOAuth = oauth.stop;
        mail = await startLoopbackAuthEmailSmtp();
        server = await startServerLight({
            testDir: `${testDir}/dual-role-home`,
            dbProvider: 'sqlite',
            __portAllocator: async () => serverPort,
            extraEnv: {
                HAPPIER_SERVER_IDENTITY_ID: homeIdentity,
                HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
                HAPPIER_CANONICAL_SERVER_URL: baseUrl,
                HAPPIER_PUBLIC_SERVER_URL: baseUrl,
                HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: '0',
                AUTH_SIGNUP_PROVIDERS: 'github',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: '1',
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: 'github',
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: '1',
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: '1',
                HAPPIER_AUTH_EMAIL_SMTP_HOST: '127.0.0.1',
                HAPPIER_AUTH_EMAIL_SMTP_PORT: String(mail.port),
                HAPPIER_AUTH_EMAIL_FROM_ADDRESS: 'bridge@example.test',
                GITHUB_CLIENT_ID: 'same_service_bridge_client',
                GITHUB_CLIENT_SECRET: 'same_service_bridge_secret',
                GITHUB_REDIRECT_URL: `${baseUrl}/v1/oauth/github/callback`,
                HAPPIER_WEBAPP_URL: baseUrl,
                GITHUB_OAUTH_AUTHORIZE_URL: `${oauth.baseUrl}/login/oauth/authorize`,
                GITHUB_OAUTH_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
                GITHUB_API_USER_URL: `${oauth.baseUrl}/user`,
            },
        });
        previousDispatcher = getGlobalDispatcher();
        tlsDispatcher = new UndiciAgent({ connect: { ca } });
        setGlobalDispatcher(tlsDispatcher);
    }, 300_000);

    afterAll(async () => {
        if (previousDispatcher) setGlobalDispatcher(previousDispatcher);
        await tlsDispatcher?.close();
        await ingress?.stop();
        await server?.stop();
        await stopOAuth?.();
        await mail?.stop();
        await tlsFixture?.cleanup();
        if (previousStorageScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousStorageScope;
    });

    it('backfills the historical Home on key sign-in and enrolls it from a fresh client state', async () => {
        const oldHomeAuth = await createTestAuth(baseUrl);
        const oldSessionId = await createExistingSession(oldHomeAuth.token, 'e2ee', oldHomeAuth.accountMachineKey);
        const oldSettings = await fetchJson<Record<string, unknown>>(`${baseUrl}/v1/account/settings`, {
            headers: { Authorization: `Bearer ${oldHomeAuth.token}` },
        });
        expect(oldSettings.status).toBe(200);

        const ui = {
            keyAuth: await import('@/auth/accountDirectory/accountDirectoryKeyAuth'),
            serverFeatures: await import('@/sync/api/capabilities/serverFeaturesClient'),
            directorySession: await import('@/sync/domains/accountDirectory/accountDirectorySession'),
            postAuth: await import('@/sync/ops/accountDirectory/completeAccountServicePostAuth'),
            tokenStorage: await import('@/auth/storage/tokenStorage'),
            profiles: await import('@/sync/domains/server/serverProfiles'),
        };
        const observed = await ui.serverFeatures.probeServerFeaturesAtUrl({ endpointUrl: baseUrl, force: true });
        expect(observed.status).toBe('ready');
        if (observed.status !== 'ready') throw new Error('Account Service features unavailable');
        const capability = ui.directorySession.parseAccountDirectoryCapability(observed.features.capabilities.accountDirectory);
        expect(capability?.homeDirectory).toBe(true);
        if (!capability) throw new Error('Account Service directory unavailable');
        const service = { endpointUrl: baseUrl, serverIdentityId: homeIdentity, canonicalServerUrl: baseUrl,
            capability, snapshot: observed };
        const profilesBefore = new Set(ui.profiles.listServerProfiles().map((profile) => profile.id));

        const keyResult = await ui.keyAuth.authenticateSelectedAccountServiceWithKey({
            service, secret: oldHomeAuth.accountSigningSeed,
        });
        expect(keyResult.kind).toBe('authenticated');
        if (keyResult.kind !== 'authenticated') throw new Error(`Account Service key sign-in: ${keyResult.kind}`);
        const directory = await fetchJson<{ homes?: Array<{ homeServerIdentityId: string }>; preferredHomeServerIdentityId?: string }>(
            `${baseUrl}/v1/account-directory/homes`,
            { headers: { Authorization: `Bearer ${(await ui.tokenStorage.TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: baseUrl, serverIdentityId: homeIdentity }))?.token}` } },
        );
        expect(directory.status).toBe(200);
        expect(directory.data.homes).toEqual([expect.objectContaining({ homeServerIdentityId: homeIdentity })]);
        expect(directory.data.preferredHomeServerIdentityId).toBe(homeIdentity);

        const result = await ui.postAuth.completeAccountServicePostAuth({
            service, session: keyResult.session,
            credentialTokenDigest: keyResult.credentialTokenDigest,
            intent: { kind: 'enter', target: { kind: 'automatic' } },
        });
        expect(result).toEqual({ kind: 'home_entered', homeServerIdentityId: homeIdentity, selection: 'preferred' });
        const addedProfiles = ui.profiles.listServerProfiles().filter((profile) => !profilesBefore.has(profile.id));
        expect(addedProfiles).toEqual([expect.objectContaining({ serverIdentityId: homeIdentity })]);
        const homeCredential = await ui.tokenStorage.TokenStorage.getCredentialsForServerUrl(baseUrl, { serverId: homeIdentity });
        expect(homeCredential?.token).toEqual(expect.any(String));

        const newSettings = await fetchJson<Record<string, unknown>>(`${baseUrl}/v1/account/settings`, {
            headers: { Authorization: `Bearer ${homeCredential!.token}` },
        });
        expect(newSettings.status).toBe(200);
        expect(newSettings.data).toEqual(oldSettings.data);
        const sessions = await fetchJson<{ sessions?: Array<{ id: string }> }>(`${baseUrl}/v2/sessions`, {
            headers: { Authorization: `Bearer ${homeCredential!.token}`, ...storedContentHeaders },
        });
        expect(sessions.status).toBe(200);
        expect(sessions.data.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: oldSessionId })]));
    }, 180_000);

    it('backfills the historical Home after OAuth sign-in while keeping a preexisting local Home', async () => {
        const oldHomeToken = await authenticateWithOAuth('account');
        const oldSessionId = await createExistingSession(oldHomeToken, 'plain');
        const settingsBefore = await fetchJson<{ version?: number }>(`${baseUrl}/v2/account/settings`, {
            headers: { Authorization: `Bearer ${oldHomeToken}` },
        });
        expect(settingsBefore.status).toBe(200);
        const savedSettings = { schemaVersion: 2, backendEnabledById: {},
            notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: false } };
        const writeSettings = await fetchJson<{ success?: boolean }>(`${baseUrl}/v2/account/settings`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${oldHomeToken}`, 'Content-Type': 'application/json', ...storedContentHeaders },
            body: JSON.stringify({ expectedVersion: settingsBefore.data.version ?? 0, content: { t: 'plain', v: savedSettings } }),
        });
        expect(writeSettings.status).toBe(200);
        expect(writeSettings.data.success).toBe(true);
        const oldSettings = await fetchJson<Record<string, unknown>>(`${baseUrl}/v2/account/settings`, {
            headers: { Authorization: `Bearer ${oldHomeToken}` },
        });
        expect(oldSettings.status).toBe(200);
        expect(oldSettings.data).toMatchObject({ content: { t: 'plain', v: savedSettings } });

        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `same_service_home_bridge_oauth_${randomUUID()}`;
        vi.resetModules();
        // Entering a Home switches the running App to it, so its Sync must be loaded as at App start.
        await import('@/sync/syncEngine');
        const ui = {
            serverFeatures: await import('@/sync/api/capabilities/serverFeaturesClient'),
            directorySession: await import('@/sync/domains/accountDirectory/accountDirectorySession'),
            postAuth: await import('@/sync/ops/accountDirectory/completeAccountServicePostAuth'),
            tokenStorage: await import('@/auth/storage/tokenStorage'),
            profiles: await import('@/sync/domains/server/serverProfiles'),
        };
        const localIdentity = 'srv_existingLocalPersonalHome';
        const localUrl = 'https://local-personal-home.example.test';
        const localProfile = await ui.profiles.adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: localIdentity, canonicalServerUrl: localUrl,
                revision: 1, endpoints: [{ kind: 'https', url: localUrl }] },
            source: 'manual',
        });
        await ui.tokenStorage.TokenStorage.setCredentialsForServerUrl(localUrl, { serverId: localIdentity }, { token: 'local-home-token' });
        await ui.profiles.setActiveServerId(localProfile.id);
        const focusBefore = ui.profiles.getActiveServerSnapshot().serverId;
        expect(focusBefore).toBe(localIdentity);

        const observed = await ui.serverFeatures.probeServerFeaturesAtUrl({ endpointUrl: baseUrl, force: true });
        expect(observed.status).toBe('ready');
        if (observed.status !== 'ready') throw new Error('Account Service features unavailable');
        const capability = ui.directorySession.parseAccountDirectoryCapability(observed.features.capabilities.accountDirectory);
        expect(capability?.homeDirectory).toBe(true);
        if (!capability) throw new Error('Account Service directory unavailable');
        const service = { endpointUrl: baseUrl, serverIdentityId: homeIdentity, canonicalServerUrl: baseUrl,
            capability, snapshot: observed };
        const directoryToken = await authenticateWithOAuth('account_directory');
        const target = { endpoint: baseUrl, serverIdentityId: homeIdentity };
        expect(await ui.tokenStorage.TokenStorage.accountDirectoryAuthCredentials.set(target, { token: directoryToken })).toBe(true);
        const directory = await fetchJson<{ homes?: Array<{ homeServerIdentityId: string }> }>(`${baseUrl}/v1/account-directory/homes`, {
            headers: { Authorization: `Bearer ${directoryToken}` },
        });
        expect(directory.status).toBe(200);
        expect(directory.data.homes).toEqual([expect.objectContaining({ homeServerIdentityId: homeIdentity })]);

        const result = await ui.postAuth.completeAccountServicePostAuth({
            service,
            session: ui.directorySession.createAccountDirectorySession(target, { capability }),
            credentialTokenDigest: await ui.tokenStorage.digestAccountDirectoryCredentialToken(directoryToken),
            intent: { kind: 'enter', target: { kind: 'automatic' } },
        });
        expect(result).toEqual({ kind: 'home_entered', homeServerIdentityId: homeIdentity, selection: 'preferred' });
        expect(ui.profiles.resolveServerProfileForPortableIdentity(localIdentity).kind).toBe('resolved');
        expect(ui.profiles.resolveServerProfileForPortableIdentity(homeIdentity).kind).toBe('resolved');
        expect(ui.profiles.getActiveServerSnapshot().serverId).toBe(homeIdentity);
        const homeCredential = await ui.tokenStorage.TokenStorage.getCredentialsForServerUrl(baseUrl, { serverId: homeIdentity });
        expect(homeCredential?.token).toEqual(expect.any(String));
        const newSettings = await fetchJson<Record<string, unknown>>(`${baseUrl}/v2/account/settings`, {
            headers: { Authorization: `Bearer ${homeCredential!.token}` },
        });
        expect(newSettings.status).toBe(200);
        expect(newSettings.data).toEqual(oldSettings.data);
        const sessions = await fetchJson<{ sessions?: Array<{ id: string }> }>(`${baseUrl}/v2/sessions`, {
            headers: { Authorization: `Bearer ${homeCredential!.token}`, ...storedContentHeaders },
        });
        expect(sessions.status).toBe(200);
        expect(sessions.data.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: oldSessionId })]));
    }, 180_000);

    it('backfills the Home after existing native password sign-in and enters it on a fresh client', async () => {
        const email = `bridge-existing-${randomUUID()}@example.test`;
        const created = await provisionPasswordAccount(email);
        const oldSessionId = await createExistingSession(created.token, 'plain');
        await savePlainSettings(created.token);
        const directoryToken = await loginWithPassword(email, created.password, 'account_directory');
        await enterFromFreshClient(directoryToken, oldSessionId);
    }, 180_000);

    it('adds the Home during native account provision and enters it on a fresh client', async () => {
        const email = `bridge-new-${randomUUID()}@example.test`;
        const created = await provisionPasswordAccount(email, 'account_directory');
        const homeToken = await loginWithPassword(email, created.password);
        const sessionId = await createExistingSession(homeToken, 'plain');
        await savePlainSettings(homeToken);
        await enterFromFreshClient(created.token, sessionId);
    }, 180_000);

    it.each(['plain', 'e2ee'] as const)('signs in with the CLI from a fresh computer after the App creates a %s password Account', async (accountMode) => {
        if (!tlsFixture || !ingress) throw new Error('Home is unavailable');
        const email = `bridge-cli-${randomUUID()}@example.test`;
        const password = 'Bridge password for a fresh computer 42';
        ingress.clear();
        const requested = await fetchJson(`${baseUrl}/v1/auth/email/verify/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ v: 1, email, purpose: 'account_service' }),
        });
        expect(requested.status).toBe(200);
        const verificationToken = await readVerificationMailToken(email);
        try {
            await installProductionPasswordKdfWorkerBoundary();
            const { provisionEmailPasswordAccount } = await import('@/auth/password/provisionEmailPasswordAccount');
            const account = await provisionEmailPasswordAccount({
                target: { endpointUrl: baseUrl, canonicalServerUrl: baseUrl, addressAnchorUrl: baseUrl,
                    serverId: homeIdentity, serverIdentityId: homeIdentity },
                email, password, accountMode,
                admission: { kind: 'native_email_verification', token: verificationToken },
            });
            account.recoverySecret?.fill(0);
            const requestOffset = ingress.entries().length;
            const signedIn = await runCliJson({
                testDir: run.testDir(`password-cli-${accountMode}`),
                cliHomeDir: run.testDir(`fresh-computer-${accountMode}`),
                serverUrl: baseUrl, webappUrl: baseUrl, label: 'password-sign-in',
                env: { ...process.env, NODE_EXTRA_CA_CERTS: tlsFixture.caCertificatePath },
                launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
                args: ['auth', 'email', 'login', '--email', email, '--secrets-json-stdin', '--json'],
                stdin: JSON.stringify({ v: 1, secrets: { password } }),
                acceptedExitCodes: [1],
            });
            const failureCode = signedIn.error && typeof signedIn.error === 'object' && 'code' in signedIn.error
                ? signedIn.error.code
                : undefined;
            const cliRequests = ingress.entries().slice(requestOffset);
            const observedRoutes = cliRequests.map(request => `${request.method} ${request.path.split('?')[0]} ${request.statusCode}`).join(', ');
            expect(signedIn.ok, `CLI sign-in: ${typeof failureCode === 'string' ? failureCode : 'no error code'}. ${observedRoutes}`).toBe(true);
            expect(signedIn.data).toMatchObject({ accountId: account.accountId, machineId: expect.any(String) });
            const authRequests = ingress.entries().filter(request => request.method === 'POST' && request.path.startsWith('/v1/auth/'));
            expect(authRequests.some(request => request.path === '/v1/auth/email/provision')).toBe(true);
            expect(authRequests.some(request => request.path === (accountMode === 'plain' ? '/v1/auth/email/login' : '/v1/auth/email/unlock'))).toBe(true);
            expect(authRequests.every(request => request.body?.complete && !request.body.truncated && !request.body.text.includes(password))).toBe(true);
        } finally {
            vi.unstubAllGlobals();
        }
    }, 180_000);

    describe('independent Account Service and external Home recovery', () => {
        const selectedHomeId = 'srv_externalRecoveryHome';
        let homeIngress: HttpRequestRecordingProxy | undefined;
        let selectedHome: StartedServer | undefined;
        let scenario: Awaited<ReturnType<typeof prepareRecoveryScenario>>;
        const abortController = new AbortController();

        async function prepareRecoveryScenario(selectedHomeUrl: string) {
            installPasswordKdfWorkerBoundary();
            process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `external_recovery_link_${randomUUID()}`;
            vi.resetModules();
            const { accountDirectoryAuthClient, createVerifiedAccountServiceAuthority } = await import('../../../../apps/ui/sources/auth/accountDirectory/accountDirectoryAuthClient');
            const { authenticateSelectedAccountServiceWithKey } = await import('../../../../apps/ui/sources/auth/accountDirectory/accountDirectoryKeyAuth');
            const { prepareAccountRecoveryKeyRotation } = await import('../../../../apps/ui/sources/components/settings/account/prepareAccountRecoveryKeyRotation');
            const { withPasswordRecoveryEnvelope } = await import('../../../../apps/ui/sources/auth/password/recoverPasswordEnvelopeSecret');
            const { createServerFetchAtEndpoint } = await import('../../../../apps/ui/sources/sync/http/client');
            const { requestAccountPasswordEnrollmentEmail, prepareE2eeAccountPasswordEnroll, enrollAccountPassword } = await import('../../../../apps/ui/sources/sync/api/auth/accountSecurity');
            const { TokenStorage } = await import('../../../../apps/ui/sources/auth/storage/tokenStorage');
            const { observeAuthenticatedServerFeaturesFresh } = await import('../../../../apps/ui/sources/sync/api/capabilities/serverFeaturesClient');
            const { adoptHomeProfile } = await import('../../../../apps/ui/sources/sync/domains/server/serverProfiles');
            const { provisionAuthenticatedHomeLink } = await import('../../../../apps/ui/sources/sync/ops/accountDirectory/provisionAuthenticatedHomeLink');
            const { parseToken } = await import('../../../../apps/ui/sources/utils/auth/parseToken');
            const requestFor = (endpointUrl: string, serverId: string, token?: string) =>
                createServerFetchAtEndpoint({ endpointUrl, serverId, credentials: token ? { token } : null });
            const discovered = await accountDirectoryAuthClient.discoverAuthenticationMethods({ endpointUrl: baseUrl, expectedServerIdentityId: homeIdentity });
            if (discovered.kind !== 'supported_account_service') throw new Error(`Account Service discovery: ${discovered.kind}`);
            const service = createVerifiedAccountServiceAuthority(discovered);

            const { auth: directoryOwner } = await createPqEnrolledTestAccount(baseUrl, homeIdentity);
            const directoryAccountId = parseToken(directoryOwner.token);
            const email = `external-recovery-${randomUUID()}@example.test`;
            const password = 'Independent Account Service password';
            const directoryRequest = requestFor(baseUrl, homeIdentity, directoryOwner.token);
            await requestAccountPasswordEnrollmentEmail(directoryRequest, { email });
            const verificationToken = await readVerificationMailToken(email, null);
            await enrollAccountPassword(directoryRequest, await prepareE2eeAccountPasswordEnroll(directoryRequest, {
                accountId: directoryAccountId, email, normalizedNativeEmail: email, secret: directoryOwner.accountSigningSeed,
                newPassword: password, expectedAudience: { origin: baseUrl, serverIdentityId: homeIdentity }, verificationToken,
            }));
            const serviceBackup = await withPasswordRecoveryEnvelope({ request: requestFor(baseUrl, homeIdentity),
                readAddress: () => ({ serverUrl: baseUrl, runtimeOrigin: baseUrl, serverIdentityId: homeIdentity }), email, password }, async unlocked => {
                const replacement = await prepareAccountRecoveryKeyRotation({
                    request: directoryRequest, homeId: homeIdentity, homeOrigin: baseUrl, accountId: directoryAccountId,
                    currentBackup: formatRecoveryKey(unlocked.secret, unlocked.locator),
                    password: { authKey: unlocked.authKey, wrappingKey: unlocked.wrappingKey, kdf: unlocked.kdf },
                });
                expect(await replacement.commit()).toBe(true);
                return replacement.backup;
            });
            const serviceKey = parseRecoveryKey(serviceBackup);
            if (!serviceKey.ok || !serviceKey.locator) throw new Error('Expected the Account Service replacement key');
            const localSignIn = await authenticateSelectedAccountServiceWithKey({ service, secret: serviceKey.bytes, locator: serviceKey.locator, signal: abortController.signal });
            if (localSignIn.kind !== 'authenticated') throw new Error(`Account Service sign-in: ${localSignIn.kind}`);

            const incumbentHome = await createTestAuth(selectedHomeUrl);
            const oldDataKey = tweetnacl.randomBytes(32);
            const sessionId = await createExistingSession(incumbentHome.token, 'e2ee', incumbentHome.accountMachineKey, selectedHomeUrl, oldDataKey);
            const { auth: homeOwner } = await createPqEnrolledTestAccount(selectedHomeUrl, selectedHomeId, incumbentHome);
            const selectedAccountId = parseToken(homeOwner.token);
            expect(selectedAccountId).not.toBe(directoryAccountId);
            const homeObservation = await observeAuthenticatedServerFeaturesFresh({
                request: requestFor(selectedHomeUrl, selectedHomeId, homeOwner.token),
            });
            if (homeObservation.status !== 'ready' || !homeObservation.features.homeConnectionDescriptor) {
                throw new Error('Authenticated Home could not publish its canonical descriptor');
            }
            const homeDescriptor = homeObservation.features.homeConnectionDescriptor;
            expect(homeDescriptor.homeServerIdentityId).toBe(selectedHomeId);
            expect(homeDescriptor.canonicalServerUrl).toBe(selectedHomeUrl);
            const homeCredential = { token: homeOwner.token, secret: encodeBase64(homeOwner.accountSigningSeed, 'base64url') };
            await adoptHomeProfile({ descriptor: homeDescriptor, source: 'manual', descriptorAuthority: 'current_connection_observation' });
            await TokenStorage.setCredentialsForServerUrl(selectedHomeUrl, { serverId: selectedHomeId }, homeCredential);
            expect(await provisionAuthenticatedHomeLink({ session: localSignIn.session, homeServerIdentityId: selectedHomeId,
                issuerServerIdentityId: homeIdentity, capability: service.capability })).toMatchObject({ kind: 'linked' });

            const homeReplacement = await prepareAccountRecoveryKeyRotation({
                request: requestFor(selectedHomeUrl, selectedHomeId, homeOwner.token),
                homeId: selectedHomeId, homeOrigin: selectedHomeUrl, accountId: selectedAccountId,
                currentBackup: formatRecoveryKey(homeOwner.accountSigningSeed), password: null,
            });
            expect(await homeReplacement.commit()).toBe(true);
            const homeKey = parseRecoveryKey(homeReplacement.backup);
            if (!homeKey.ok || !homeKey.locator) throw new Error('Expected the selected Home replacement key');

            return { selectedHomeUrl, service, serviceKey, homeKey, selectedAccountId, sessionId, oldDataKey, email, password };
        }

        beforeAll(async () => {
            const homePort = await reserveAvailablePort();
            homeIngress = await startHttpRequestRecordingProxy({
                targetBaseUrl: `http://127.0.0.1:${homePort}`,
                tls: { key: await readFile(tlsFixture!.privateKeyPath), cert: await readFile(tlsFixture!.leafCertificatePath) },
            });
            const selectedHomeUrl = homeIngress.baseUrl;
            selectedHome = await startServerLight({
                testDir: run.testDir('external-recovery-home'),
                dbProvider: 'sqlite',
                port: homePort,
                extraEnv: {
                    HAPPIER_SERVER_IDENTITY_ID: selectedHomeId,
                    HAPPIER_CANONICAL_SERVER_URL: selectedHomeUrl,
                    HAPPIER_PUBLIC_SERVER_URL: selectedHomeUrl,
                    HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: '0',
                    HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'external',
                    HAPPIER_AUTH_SIGN_IN_SERVICE_URL: baseUrl,
                    HAPPIER_AUTH_SIGN_IN_SERVICE_SERVER_IDENTITY_ID: homeIdentity,
                },
            });
            scenario = await prepareRecoveryScenario(selectedHomeUrl);
        }, 300_000);

        afterAll(async () => {
            abortController.abort();
            await homeIngress?.stop();
            await selectedHome?.stop();
        });

        it.for(['key', 'password'] as const)('reopens the selected external Home from %s sign-in', async (method, { onTestFailed, signal }) => {
            const { selectedHomeUrl, service, serviceKey, homeKey, selectedAccountId, sessionId, oldDataKey, email, password } = scenario;
            let checkpoint = 'open a fresh client';
            installPasswordKdfWorkerBoundary();
            onTestFailed(() => { console.error(`External Home recovery checkpoint: ${checkpoint}`); });
            process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `external_recovery_${method}_${randomUUID()}`;
            vi.resetModules();
            const auth = await import('../../../../apps/ui/sources/auth/accountDirectory/accountDirectoryKeyAuth');
            const postAuth = await import('../../../../apps/ui/sources/sync/ops/accountDirectory/completeAccountServicePostAuth');
            const { AccountDirectoryRequestError, AccountDirectoryResponseError } = await import('../../../../apps/ui/sources/sync/api/accountDirectory/accountDirectoryClient');
            const { TokenStorage: freshStorage } = await import('../../../../apps/ui/sources/auth/storage/tokenStorage');
            expect(await freshStorage.getCredentialsForServerUrl(selectedHomeUrl, { serverId: selectedHomeId })).toBeNull();
            ingress!.clear();
            homeIngress!.clear();
            checkpoint = 'sign in to Account Service';
            const signedIn = method === 'key'
                ? await auth.authenticateSelectedAccountServiceWithKey({ service, secret: serviceKey.bytes, locator: serviceKey.locator, signal })
                : await auth.authenticateSelectedAccountServiceWithPassword({ service, email, password, signal });
            if (signedIn.kind !== 'authenticated') throw new Error(`Fresh ${method} sign-in: ${signedIn.kind}`);
            const input = { ...signedIn, signal, intent: { kind: 'enroll' as const, homeServerIdentityId: selectedHomeId } };
            checkpoint = 'redeem the selected Home enrollment';
            const paused = await postAuth.completeAccountServicePostAuth(input);
            if (paused.kind === 'failure') {
                const { status, reconciliation, error } = signedIn.session.snapshot;
                const failure = error instanceof AccountDirectoryRequestError ? { status: error.status, code: error.code }
                    : error instanceof AccountDirectoryResponseError ? { operation: error.operation }
                    : error instanceof Error ? { name: error.name, frames: error.stack?.split('\n').slice(1, 5) } : null;
                const safeRequests = (proxy: HttpRequestRecordingProxy) => proxy.entries().map(({ method, path, statusCode }) => ({
                    method, pathname: new URL(path, proxy.baseUrl).pathname, statusCode,
                }));
                throw new Error(JSON.stringify({ kind: paused.kind, stage: paused.stage, code: paused.code, recovery: paused.recovery,
                    homeCredentialCommitted: paused.homeCredentialCommitted, hasHomeTarget: !!paused.targetHomeServerIdentityId,
                    status, reconciliation: reconciliation.kind, failure, directoryRequests: safeRequests(ingress!), homeRequests: safeRequests(homeIngress!) }));
            }
            expect(paused).toMatchObject({ kind: 'home_material_required', homeAccountId: selectedAccountId, homeServerIdentityId: selectedHomeId });
            if (paused.kind !== 'home_material_required') throw new Error('Expected the selected Home key prompt');
            checkpoint = 'refuse the Account Service key at the Home';
            expect(await postAuth.supplyAccountServiceHomeMaterial(input, paused, { secret: serviceKey.bytes, locator: serviceKey.locator }))
                .toMatchObject({ kind: 'home_material_required', reason: 'invalid_material' });
            checkpoint = 'read Home history and install Home credentials';
            expect(await postAuth.supplyAccountServiceHomeMaterial(input, paused, { secret: homeKey.bytes, locator: homeKey.locator }))
                .toEqual({ kind: 'home_enrolled', homeServerIdentityId: selectedHomeId });
            expect(ingress!.entries().filter(call => call.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1).map(call => call.statusCode)).toEqual([200]);
            expect(homeIngress!.entries().filter(call => call.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1).map(call => call.statusCode)).toEqual([200]);

            checkpoint = 'reopen a Session created before rotation';
            vi.resetModules();
            const { parseToken } = await import('../../../../apps/ui/sources/utils/auth/parseToken');
            const { TokenStorage: reopenedStorage } = await import('../../../../apps/ui/sources/auth/storage/tokenStorage');
            const { resolveServerAccountRequestContext } = await import('../../../../apps/ui/sources/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext');
            const { resolveScopedSessionCryptoContext } = await import('../../../../apps/ui/sources/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey');
            const saved = await reopenedStorage.getCredentialsForServerUrl(selectedHomeUrl, { serverId: selectedHomeId });
            if (!saved || !('legacyContentKey' in saved) || !saved.legacyContentKey) throw new Error('Reopened Home credential lacks historical content key');
            expect(parseToken(saved.token)).toBe(selectedAccountId);
            const context = await resolveServerAccountRequestContext({ serverId: selectedHomeId, signal });
            if (context.scope !== 'scoped') throw new Error('No scoped reader for the selected Home');
            try {
                const { encryption, readTransport } = context;
                if (!encryption || !readTransport) throw new Error('The saved Home credential has no E2EE reader');
                expect(context.targetAccountId).toBe(selectedAccountId);
                const opened = await resolveScopedSessionCryptoContext({
                    sessionId, serverId: context.targetServerId, serverUrl: context.targetServerUrl,
                    token: context.token, credentials: context.credentials, signal, readTransport, timeoutMs: context.timeoutMs,
                    decryptEncryptionKey: (value, scope) => encryption.decryptEncryptionKey(value, { ...scope, serverId: context.targetServerId }),
                });
                expect(opened.encryptionMode).toBe('e2ee');
                if (opened.encryptionMode !== 'e2ee') throw new Error('The saved Home credential cannot reopen the older Session');
                expect(Buffer.from(opened.sessionDataKey).equals(oldDataKey)).toBe(true);
                expect(homeIngress!.entries().filter(call => call.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1).map(call => call.statusCode)).toEqual([200, 200]);
            } finally {
                await context.release?.();
            }
        });
    });
});
