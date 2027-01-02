import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';

import {
    AccountDirectoryMeResponseV1Schema,
    HomeConnectionDescriptorV1Schema,
} from '@happier-dev/protocol';
import {
    ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    PrivateLabelRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, AccountSignInsListOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import * as privacyKit from 'privacy-kit';
import {
    Agent as UndiciAgent,
    getGlobalDispatcher,
    setGlobalDispatcher,
    type Dispatcher,
} from 'undici';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1,
    AccountDirectoryHomesResponseV1Schema,
} from '@happier-dev/protocol/auth/accountDirectory';

import { createTestAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import {
    startHttpRequestRecordingProxy,
    type HttpRequestRecordingProxy,
} from '../../src/testkit/httpRequestRecordingProxy';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startFakeGitHubOAuthServer, type StopFn } from '../../src/testkit/oauth/fakeGithubOAuthServer';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';
import { createRunDirs } from '../../src/testkit/runDir';
import {
    createEphemeralTlsServerFixture,
    type EphemeralTlsServerFixture,
} from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';

/**
 * Lane 02 composed caller proof: the real production Account Directory enrollment
 * caller chain runs against a real Account Service and a real approval-gated Home.
 *
 * Production composition under test (no internal logic is mocked):
 *   AccountDirectorySession (real HTTP client + real credential namespace)
 *   → setAccountServiceEndpoint (the selected sign-in service owner binds the
 *     exact endpoint + stable identity; never a ServerProfile or focused Home)
 *   → provisionAuthenticatedHomeLink (authenticated Home link PUT through
 *     resolveHomeEnrollmentTransport, then Account
 *     Service directory Home PUT; the first published Home becomes preferred
 *     server-side as a consequence of that PUT)
 *   → refreshAccountHomeDirectory → completeAccountServicePostAuth → enrollDirectoryHome
 *   → continueHomeLoginEnrollment → resolveHomeEnrollmentTransport
 *   → frozen one-shot redeemHomeLoginAssertion → approval_required
 *   → homeDeviceApprovalClient list/decision through the real Home routes
 *   → resumePendingDirectoryHomeEnrollment → strict authorized response
 *   → sealed-token open → adoptHomeProfileWithCredentials (explicit target
 *     credential write + Lane 04 non-focusing adoption)
 *   → the enrollment intent finalizer: Settings enrollment never changes focus
 *
 * Requester and approver load separate production module graphs and use distinct
 * storage scopes, matching two client processes without reproducing any client
 * behavior in this test. Mocked boundaries (all genuine device/host persistence seams owned by the
 * shared vitest production hooks setup, never logic under test):
 *   - `expo-secure-store` (device keychain) via the shared ui dev vitestSetup
 *     in-memory backing. Credential assertions compare shape/values in memory
 *     and never log token bytes.
 *   - react-native/expo host modules stubbed by that same canonical setup.
 * The Welcome `enter/automatic` branch is exercised by the loaded browser E2E
 * because its canonical switch owner lazy-loads the React Native/Expo
 * application graph, which this Node module-isolation harness cannot load.
 * Everything else is real: Account Service, Home A, Home B processes, the fake
 * GitHub OAuth boundary, and all assertion/redemption/approval wire traffic.
 * No DTO or protocol logic is reproduced in this file.
 */
const run = createRunDirs({ runLabel: 'core' });

type OAuthTokenResponse = Readonly<{
    success?: boolean;
    token?: string;
}>;

function bearer(token: string): Readonly<Record<string, string>> {
    return { Authorization: `Bearer ${token}` };
}

async function followOAuthRedirect(url: string): Promise<URL> {
    const authorizeResponse = await fetch(url, { redirect: 'manual' });
    expect(authorizeResponse.status).toBe(302);
    const callbackUrl = authorizeResponse.headers.get('location');
    expect(callbackUrl).toBeTruthy();

    const callbackResponse = await fetch(callbackUrl!, { redirect: 'manual' });
    expect(callbackResponse.status).toBe(302);
    const completionUrl = callbackResponse.headers.get('location');
    expect(completionUrl).toBeTruthy();
    return new URL(completionUrl!);
}

async function acquireGitHubOAuthToken(params: Readonly<{
    accountServiceBaseUrl: string;
    proof: string;
    accountDirectoryTarget?: Readonly<{
        endpointUrl: string;
        serverIdentityId: string;
        canonicalServerUrl: string;
    }>;
}>): Promise<string> {
    const proofHash = createHash('sha256').update(params.proof, 'utf8').digest('hex');
    const query = new URLSearchParams({ mode: 'keyless', proofHash });
    if (params.accountDirectoryTarget) {
        query.set('purpose', 'account_directory');
        query.set('endpointUrl', params.accountDirectoryTarget.endpointUrl);
        query.set('endpointServerIdentityId', params.accountDirectoryTarget.serverIdentityId);
        query.set('canonicalServerUrl', params.accountDirectoryTarget.canonicalServerUrl);
    }

    const start = await fetchJson<{ url?: string }>(
        `${params.accountServiceBaseUrl}/v1/auth/external/github/params?${query.toString()}`,
    );
    expect(start.status).toBe(200);
    expect(start.data.url).toEqual(expect.any(String));

    const completionUrl = await followOAuthRedirect(start.data.url!);
    expect(completionUrl.searchParams.get('error')).toBeNull();
    const pending = completionUrl.searchParams.get('pending');
    expect(pending).toBeTruthy();

    const finalized = await fetchJson<OAuthTokenResponse>(
        `${params.accountServiceBaseUrl}/v1/auth/external/github/finalize-keyless`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pending, proof: params.proof }),
        },
    );
    expect(finalized.status).toBe(200);
    expect(finalized.data.success).toBe(true);
    expect(finalized.data.token).toEqual(expect.any(String));
    return finalized.data.token!;
}

/** One-time dynamic load of the production modules after the storage scope is pinned. */
async function loadProductionModules() {
    return {
        tokenStorage: await import('@/auth/storage/tokenStorage'),
        directoryKeyAuth: await import('@/auth/accountDirectory/accountDirectoryKeyAuth'),
        approvalClient: await import('@/auth/approval/homeDeviceApprovalClient'),
        homeEnrollmentTransport: await import('@/auth/enrollment/homeEnrollmentTransport'),
        serverFeatures: await import('@/sync/api/capabilities/serverFeaturesClient'),
        directorySession: await import('@/sync/domains/accountDirectory/accountDirectorySession'),
        serverProfiles: await import('@/sync/domains/server/serverProfiles'),
        adoptWithCredentials: await import('@/sync/domains/server/adoptHomeProfile'),
        refreshDirectory: await import('@/sync/ops/accountDirectory/refreshAccountHomeDirectory'),
        provisionHomeLink: await import('@/sync/ops/accountDirectory/provisionAuthenticatedHomeLink'),
        postAuth: await import('@/sync/ops/accountDirectory/completeAccountServicePostAuth'),
        enrollment: await import('@/sync/ops/accountDirectory/enrollDirectoryHome'),
    };
}

type ProductionModules = Awaited<ReturnType<typeof loadProductionModules>>;
type ProductionClient = Readonly<{
    storageScope: string;
    modules: ProductionModules;
}>;
type DirectoryCapability = NonNullable<
    ReturnType<ProductionModules['directorySession']['parseAccountDirectoryCapability']>
>;

async function createProductionClient(storageScope: string): Promise<ProductionClient> {
    process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = storageScope;
    vi.resetModules();
    return { storageScope, modules: await loadProductionModules() };
}

function useProductionClient(client: ProductionClient): ProductionModules {
    process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = client.storageScope;
    return client.modules;
}

function homeDescriptor(input: Readonly<{ homeServerIdentityId: string; baseUrl: string }>) {
    return HomeConnectionDescriptorV1Schema.parse({
        v: 1,
        homeServerIdentityId: input.homeServerIdentityId,
        canonicalServerUrl: input.baseUrl,
        revision: 1,
        endpoints: [{ kind: 'https', url: input.baseUrl }],
    });
}

describe('core e2e: Account Directory Home enrollment through the production caller', () => {
    let accountService: StartedServer | null = null;
    let homeA: StartedServer | null = null;
    let homeB: StartedServer | null = null;
    let homeAIngress: HttpRequestRecordingProxy | null = null;
    let homeBIngress: HttpRequestRecordingProxy | null = null;
    let stopOAuth: StopFn | null = null;
    let tlsFixture: EphemeralTlsServerFixture | null = null;
    let exactCaDispatcher: UndiciAgent | null = null;
    let previousDispatcher: Dispatcher | null = null;

    let requesterClient!: ProductionClient;
    let approverClient!: ProductionClient;
    let directoryCapability!: DirectoryCapability;
    let directoryService!: Parameters<ProductionModules['postAuth']['completeAccountServicePostAuth']>[0]['service'];
    let previousStorageScope: string | undefined;

    let accountServiceBaseUrl = '';
    let accountServiceIdentity = '';
    let homeABaseUrl = '';
    let homeAIdentity = '';
    let homeBBaseUrl = '';
    let homeBIdentity = '';
    let accountAAccountId = '';
    let accountAFullToken = '';
    let directoryToken = '';
    let approverHomeBToken = '';
    let homeACredentialToken = '';
    let directoryTarget: Readonly<{ endpoint: string; serverIdentityId: string }> | null = null;
    let activeBefore: Readonly<{ serverId: string; serverUrl: string }> = { serverId: '', serverUrl: '' };
    let focusedServerId = '';
    let firstApprovalId = '';
    let enrolledHomeBToken = '';

    beforeAll(async () => {
        previousStorageScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        const clientScopeSuffix = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        requesterClient = await createProductionClient(
            `account_directory_home_enrollment_requester_${clientScopeSuffix}`,
        );
        approverClient = await createProductionClient(
            `account_directory_home_enrollment_approver_${clientScopeSuffix}`,
        );
        const modules = useProductionClient(requesterClient);

        const testDir = run.testDir('account-directory-home-enrollment-composed-caller');
        const oauth = await startFakeGitHubOAuthServer();
        stopOAuth = oauth.stop;

        const accountServicePort = await reserveAvailablePort();
        accountServiceBaseUrl = `http://127.0.0.1:${accountServicePort}`;
        accountService = await startServerLight({
            testDir: `${testDir}/account-service`,
            dbProvider: 'sqlite',
            __portAllocator: async () => accountServicePort,
            extraEnv: {
                HAPPIER_SERVER_IDENTITY_ID: 'srv_accountDirectoryComposedCallerA1',
                HAPPIER_PUBLIC_SERVER_URL: accountServiceBaseUrl,
                HAPPIER_CANONICAL_SERVER_URL: accountServiceBaseUrl,
                AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
                HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: '0',
                AUTH_SIGNUP_PROVIDERS: 'github',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: '1',
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: 'github',
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: '1',
                GITHUB_CLIENT_ID: 'account_directory_composed_client',
                GITHUB_CLIENT_SECRET: 'account_directory_composed_secret',
                GITHUB_REDIRECT_URL: `${accountServiceBaseUrl}/v1/oauth/github/callback`,
                HAPPIER_WEBAPP_URL: accountServiceBaseUrl,
                GITHUB_OAUTH_AUTHORIZE_URL: `${oauth.baseUrl}/login/oauth/authorize`,
                GITHUB_OAUTH_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
                GITHUB_API_USER_URL: `${oauth.baseUrl}/user`,
            },
        });
        const homeAPort = await reserveAvailablePort();
        const homeAInternalBaseUrl = `http://127.0.0.1:${homeAPort}`;
        const homeBPort = await reserveAvailablePort();
        const homeBInternalBaseUrl = `http://127.0.0.1:${homeBPort}`;
        tlsFixture = await createEphemeralTlsServerFixture();
        const [tlsKey, tlsCert, tlsCa] = await Promise.all([
            readFile(tlsFixture.privateKeyPath),
            readFile(tlsFixture.leafCertificatePath),
            readFile(tlsFixture.caCertificatePath),
        ]);
        const ingressTls = { key: tlsKey, cert: tlsCert };
        homeAIngress = await startHttpRequestRecordingProxy({
            targetBaseUrl: homeAInternalBaseUrl,
            tls: ingressTls,
        });
        homeABaseUrl = homeAIngress.baseUrl;
        homeBIngress = await startHttpRequestRecordingProxy({
            targetBaseUrl: homeBInternalBaseUrl,
            tls: ingressTls,
        });
        homeBBaseUrl = homeBIngress.baseUrl;

        homeA = await startServerLight({
            testDir: `${testDir}/home-a`,
            dbProvider: 'sqlite',
            __portAllocator: async () => homeAPort,
            extraEnv: {
                HAPPIER_SERVER_IDENTITY_ID: 'srv_accountDirectoryComposedHomeAA1',
                HAPPIER_PUBLIC_SERVER_URL: homeABaseUrl,
                HAPPIER_CANONICAL_SERVER_URL: homeABaseUrl,
                HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: '0',
            },
        });
        homeB = await startServerLight({
            testDir: `${testDir}/home-b`,
            dbProvider: 'sqlite',
            __portAllocator: async () => homeBPort,
            extraEnv: {
                HAPPIER_SERVER_IDENTITY_ID: 'srv_accountDirectoryComposedHomeBA1',
                HAPPIER_PUBLIC_SERVER_URL: homeBBaseUrl,
                HAPPIER_CANONICAL_SERVER_URL: homeBBaseUrl,
                // Home-owned approval policy: the v1 source of truth.
                HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: '1',
            },
        });

        // Install the fixture CA only after startServerLight has completed both internal HTTP
        // readiness probes. All subsequent production and direct Home requests use the published
        // HTTPS ingresses with normal certificate validation still enabled.
        previousDispatcher = getGlobalDispatcher();
        exactCaDispatcher = new UndiciAgent({ connect: { ca: tlsCa } });
        setGlobalDispatcher(exactCaDispatcher);

        // Real production feature probe (the same caller the Account Service
        // settings surface uses) establishes identities and capabilities.
        const directoryProbe = await modules.serverFeatures.probeServerFeaturesAtUrl({
            endpointUrl: accountServiceBaseUrl,
            force: true,
        });
        expect(directoryProbe.status).toBe('ready');
        if (directoryProbe.status !== 'ready') throw new Error('unreachable');
        expect(directoryProbe.serverIdentityId).toBe('srv_accountDirectoryComposedCallerA1');
        accountServiceIdentity = directoryProbe.serverIdentityId!.trim();
        directoryCapability = modules.directorySession.parseAccountDirectoryCapability(
            directoryProbe.features.capabilities.accountDirectory,
        )!;
        expect(directoryCapability.homeDirectory).toBe(true);
        expect(directoryCapability.homeEnrollment).toBe(true);
        expect(directoryCapability.homeLoginAssertion.keyId).toEqual(expect.any(String));
        directoryService = {
            endpointUrl: accountServiceBaseUrl,
            serverIdentityId: accountServiceIdentity,
            canonicalServerUrl: accountServiceBaseUrl,
            capability: directoryCapability,
            snapshot: directoryProbe,
        };

        const homeAProbe = await modules.serverFeatures.probeServerFeaturesAtUrl({
            endpointUrl: homeABaseUrl,
            force: true,
        });
        expect(homeAProbe.status).toBe('ready');
        expect(homeAProbe.serverIdentityId).toBe('srv_accountDirectoryComposedHomeAA1');
        homeAIdentity = homeAProbe.serverIdentityId!.trim();

        const homeBProbe = await modules.serverFeatures.probeServerFeaturesAtUrl({
            endpointUrl: homeBBaseUrl,
            force: true,
        });
        expect(homeBProbe.status).toBe('ready');
        expect(homeBProbe.serverIdentityId).toBe('srv_accountDirectoryComposedHomeBA1');
        homeBIdentity = homeBProbe.serverIdentityId!.trim();

        // A trusted, already-enrolled full Home B user (the approver). The token
        // is server-side state captured here; the Home B profile and its
        // ordinary full Home credential are adopted inside the test body
        // because client-local storage is scoped per test.
        const approver = await createTestAuth(homeBBaseUrl);
        approverHomeBToken = approver.token;
    }, 300_000);

    async function readAccountKeys(token: string, mode: 'e2ee' | 'plain', homeIds: string[] = []) {
        const response = await fetchJson<unknown>(`${accountServiceBaseUrl}/v1/account-directory/me`, {
            headers: bearer(token),
        });
        expect(response.status).toBe(200);
        const account = AccountDirectoryMeResponseV1Schema.parse(response.data);
        expect(account.encryptionMode).toBe(mode);
        const homes = await fetchJson<unknown>(`${accountServiceBaseUrl}${ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1}`, {
            headers: bearer(token),
        });
        expect(homes.status).toBe(200);
        expect(AccountDirectoryHomesResponseV1Schema.parse(homes.data).homes.map(home => home.homeServerIdentityId)).toEqual(homeIds);

        if (!accountService?.databaseUrl) throw new Error('Missing Account Service database URL');
        const database = await createServerLightDatabaseClient('sqlite', accountService.databaseUrl);
        try {
            const rows = await database.$queryRawUnsafe(
                'SELECT "pqSigningPublicKey", "xWingContentPublicKey" FROM "Account" WHERE "id" = ?',
                account.accountId,
            ) as ReadonlyArray<{
                pqSigningPublicKey: Uint8Array | null;
                xWingContentPublicKey: Uint8Array | null;
            }>;
            if (rows.length !== 1) throw new Error('Account Service did not store the Account');
            const row = rows[0]!;
            return { accountId: account.accountId, signing: row.pqSigningPublicKey, recipient: row.xWingContentPublicKey };
        } finally {
            await database.$disconnect();
        }
    }

    async function readDirectoryLabelRecipient(token: string, accountId: string) {
        const response = await fetchJson<unknown>(`${accountServiceBaseUrl}${ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH}`, {
            method: 'POST',
            headers: { ...bearer(token), 'Content-Type': 'application/json' },
            body: JSON.stringify({ owner: { kind: 'account', accountId } }),
        });
        expect(response.status).toBe(200);
        const census = PrivateLabelRecipientCensusResponseV1Schema.parse(response.data);
        return census.recipients.find(recipient => recipient.account.accountId === accountId);
    }

    function expectEncryptedAccountKeys(keys: Awaited<ReturnType<typeof readAccountKeys>>) {
        expect({ signing: Boolean(keys.signing?.length), recipient: Boolean(keys.recipient?.length) })
            .toEqual({ signing: true, recipient: true });
    }

    function expectUnchangedAccountKeys(
        before: Awaited<ReturnType<typeof readAccountKeys>>,
        after: Awaited<ReturnType<typeof readAccountKeys>>,
    ) {
        expect(after.accountId === before.accountId).toBe(true);
        expect(Buffer.from(after.signing ?? []).equals(Buffer.from(before.signing ?? []))).toBe(true);
        expect(Buffer.from(after.recipient ?? []).equals(Buffer.from(before.recipient ?? []))).toBe(true);
    }

    it('enrolls a new App Account before linking any Home and preserves its keys after sign-in', async () => {
        const client = await createProductionClient(`${requesterClient.storageScope}_new_key`);
        const created = await client.modules.directoryKeyAuth.authenticateSelectedAccountServiceWithGeneratedKey({
            service: directoryService,
        });
        expect(created.kind).toBe('authenticated');
        if (created.kind !== 'authenticated') throw new Error('Account Service creation failed');
        const target = { endpoint: accountServiceBaseUrl, serverIdentityId: accountServiceIdentity };
        try {
            const credential = await client.modules.tokenStorage.accountDirectoryAuthCredentials.get(target);
            if (!credential) throw new Error('Account Service credential was not stored');
            const before = await readAccountKeys(credential.token, 'e2ee');
            expectEncryptedAccountKeys(before);

            const reloaded = await createProductionClient(client.storageScope);
            const session = reloaded.modules.directorySession.createAccountDirectorySession(target, {
                capability: directoryCapability,
            });
            expect((await session.readAccountSummary()).accountId === before.accountId).toBe(true);
            const realFetch = globalThis.fetch;
            const proofs: Array<{ suite: unknown; contentKeyBinding: boolean }> = [];
            const observeProof: typeof fetch = async (input, init) => {
                const request = new Request(input, init);
                if (request.url === `${accountServiceBaseUrl}/v1/auth/account-directory` && request.method === 'POST') {
                    const body = await request.json() as Record<string, unknown>;
                    proofs.push({
                        suite: body.proofSuite,
                        contentKeyBinding: 'contentPublicKey' in body || 'contentPublicKeySig' in body,
                    });
                }
                return await realFetch(input, init);
            };
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(observeProof);
            const signedIn = await reloaded.modules.directoryKeyAuth.authenticateSelectedAccountServiceWithKey({
                service: directoryService,
                secret: created.recoverySecret,
            }).finally(() => fetchSpy.mockRestore());
            expect(proofs).toEqual([{ suite: 'ml-dsa-65', contentKeyBinding: false }]);
            expect(signedIn.kind).toBe('authenticated');
            if (signedIn.kind !== 'authenticated') throw new Error('App Account Service sign-in failed');
            const renewed = await reloaded.modules.tokenStorage.accountDirectoryAuthCredentials.get(target);
            if (!renewed) throw new Error('Renewed App Account Service credential was not stored');
            expect(renewed.token !== credential.token).toBe(true);
            expectUnchangedAccountKeys(before, await readAccountKeys(renewed.token, 'e2ee'));

            try {
                const home = await createTestAuth(homeABaseUrl);
                await reloaded.modules.adoptWithCredentials.adoptHomeProfileWithCredentials({
                    descriptor: homeDescriptor({ homeServerIdentityId: homeAIdentity, baseUrl: homeABaseUrl }),
                    source: 'manual',
                    credentials: { token: home.token },
                });
                const linked = await reloaded.modules.provisionHomeLink.provisionAuthenticatedHomeLink({
                    session: signedIn.session,
                    homeServerIdentityId: homeAIdentity,
                    issuerServerIdentityId: accountServiceIdentity,
                    capability: directoryCapability,
                });
                expect(linked.kind).toBe('linked');
                expectUnchangedAccountKeys(before, await readAccountKeys(renewed.token, 'e2ee', [homeAIdentity]));
            } finally {
                signedIn.session.takeKeyAuthSecret()?.fill(0);
            }
        } finally {
            created.session.takeKeyAuthSecret()?.fill(0);
            created.recoverySecret.fill(0);
        }
    });

    function cliService() {
        return {
            endpoint: accountServiceBaseUrl,
            serverIdentityId: accountServiceIdentity,
            canonicalServerUrl: accountServiceBaseUrl,
            advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
        };
    }

    it('enrolls a new CLI Account before linking any Home and preserves its keys after sign-in', async () => {
        const cliHomeDir = run.testDir('account-directory-key-enrollment-cli');
        await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
        vi.stubEnv('HAPPIER_HOME_DIR', cliHomeDir);
        const service = cliService();
        try {
            const { createCliAccountServiceSessionOwner } = await import('../../../../apps/cli/src/auth/accountService/cliAccountServiceSession');
            const { authenticateCliAccountService } = await import('../../../../apps/cli/src/auth/accountService/cliAccountServiceAuth');
            const session = createCliAccountServiceSessionOwner({ happyHomeDir: cliHomeDir });
            await session.selectService(service);
            const created = await session.authenticate({
                service,
                timeoutMs: 30_000,
                acquireCredential: async signal => {
                    const result = await authenticateCliAccountService({
                        service, method: { kind: 'key', action: 'provision', mode: 'keyed' }, signal,
                    }, { write: () => {} });
                    if (result.kind !== 'authenticated') throw new Error(`CLI Account Service creation failed (${result.kind})`);
                    result.recoveryKey?.fill(0);
                    return result.credential;
                },
            });
            expect(created.kind).toBe('authenticated');
            if (created.kind !== 'authenticated') throw new Error('CLI Account Service creation failed');
            const before = await readAccountKeys(created.credential.token, 'e2ee');
            expectEncryptedAccountKeys(before);

            const env = {
                ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHomeDir,
                HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
            };
            const launch = await resolveCliTestLaunchSpec({ testDir: cliHomeDir, env }, { preferSourceEntrypoint: true });
            const signedIn = await new Promise<boolean>(resolve => {
                execFile(launch.command, [...launch.args, 'auth', 'service', 'use', accountServiceBaseUrl],
                    { cwd: launch.cwd, env: { ...env, ...launch.env } }, error => resolve(!error));
            });
            expect(signedIn).toBe(true);
            const reloaded = createCliAccountServiceSessionOwner({ happyHomeDir: cliHomeDir });
            const renewed = await reloaded.readCredential(service);
            if (!renewed) throw new Error('Renewed CLI Account Service credential was not stored');
            expect(Boolean(renewed.refreshCredential)).toBe(true);
            expect(renewed.token !== created.credential.token).toBe(true);
            expectUnchangedAccountKeys(before, await readAccountKeys(renewed.token, 'e2ee'));
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('uses the kept App recovery key to finish enrollment before linking a Home', async () => {
        const client = await createProductionClient(`${requesterClient.storageScope}_interrupted_key`);
        const realFetch = globalThis.fetch;
        let failEnrollment = true;
        let enrollmentRequests = 0;
        let replaceCredentialAfterPrepare: (() => Promise<void>) | undefined;
        const fetchWithEnrollmentFailure: typeof fetch = async (input, init) => {
            const request = new Request(input, init);
            if (request.url === `${accountServiceBaseUrl}/v1/account/encryption` && request.method === 'PATCH') {
                enrollmentRequests += 1;
                if (failEnrollment) return new Response(null, { status: 503 });
                if (replaceCredentialAfterPrepare) {
                    const replaceCredential = replaceCredentialAfterPrepare;
                    replaceCredentialAfterPrepare = undefined;
                    const response = await realFetch(input, init);
                    await replaceCredential();
                    return response;
                }
            }
            return await realFetch(input, init);
        };
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(fetchWithEnrollmentFailure);
        let secret: Uint8Array | undefined;
        try {
            const created = await client.modules.directoryKeyAuth.authenticateSelectedAccountServiceWithGeneratedKey({
                service: directoryService,
            });
            secret = created.recoverySecret;
            expect(created.kind).toBe('failed');
            if (!secret) throw new Error('The App did not retain the recovery key');

            const recoveryKey = secret;
            const target = { endpoint: accountServiceBaseUrl, serverIdentityId: accountServiceIdentity };
            const signInAfterRestart = async (replacementToken?: string) => {
                const reloaded = await createProductionClient(client.storageScope);
                const storage = reloaded.modules.tokenStorage.accountDirectoryAuthCredentials;
                if (replacementToken) {
                    replaceCredentialAfterPrepare = async () => {
                        await storage.set(target, { token: replacementToken });
                    };
                }
                const signedIn = await reloaded.modules.directoryKeyAuth.authenticateSelectedAccountServiceWithKey({
                    service: directoryService, secret: recoveryKey,
                });
                expect(signedIn.kind).toBe('authenticated');
                if (signedIn.kind !== 'authenticated') throw new Error('The recovery key did not sign in');
                signedIn.session.takeKeyAuthSecret()?.fill(0);
                const credential = await storage.get(target);
                if (!credential) throw new Error('The App did not store the recovered sign-in');
                return credential.token;
            };

            const firstToken = await signInAfterRestart();
            const before = await readAccountKeys(firstToken, 'e2ee');
            expect((await readDirectoryLabelRecipient(firstToken, before.accountId))?.readiness)
                .toEqual({ status: 'unavailable', reason: 'encryption_setup_required' });

            failEnrollment = false;
            const requestsBeforeReplacement = enrollmentRequests;
            const replacedToken = await signInAfterRestart(firstToken);
            expect(replacedToken === firstToken).toBe(true);
            expect(enrollmentRequests - requestsBeforeReplacement).toBe(1);
            const afterReplacement = await readAccountKeys(replacedToken, 'e2ee');
            expectUnchangedAccountKeys(before, afterReplacement);

            const recoveredToken = await signInAfterRestart();
            const keys = await readAccountKeys(recoveredToken, 'e2ee');
            expect(keys.accountId === before.accountId).toBe(true);
            expectEncryptedAccountKeys(keys);
            expect(Boolean((await readDirectoryLabelRecipient(recoveredToken, keys.accountId))?.signedXWingRecipient)).toBe(true);

            const requestsAfterRecovery = enrollmentRequests;
            const repeatedToken = await signInAfterRestart();
            expect(enrollmentRequests).toBe(requestsAfterRecovery);
            expectUnchangedAccountKeys(keys, await readAccountKeys(repeatedToken, 'e2ee'));
        } finally {
            fetchSpy.mockRestore();
            secret?.fill(0);
        }
    });

    it.each(['enrollment failure', 'abort after creation'] as const)(
        'finishes CLI enrollment with the recovery key after %s before linking a Home',
        async interruption => {
            const { authenticateCliAccountService, parseCliAccountServiceRecoveryKey } =
                await import('../../../../apps/cli/src/auth/accountService/cliAccountServiceAuth');
            const service = cliService();
            const controller = new AbortController();
            const disclosure: { key?: ReturnType<typeof parseCliAccountServiceRecoveryKey> } = {};
            let askedAgain = false;
            const recoveryKeyPrefix = 'Account recovery key: ';
            const request = async (path: string, init?: RequestInit): Promise<Response> => {
                if (interruption === 'enrollment failure' && path === '/v1/account/encryption') {
                    return new Response(null, { status: 503 });
                }
                const response = await fetch(`${accountServiceBaseUrl}${path}`, init);
                if (interruption === 'abort after creation' && path === '/v1/auth/account-directory' && response.ok) {
                    controller.abort();
                    controller.signal.throwIfAborted();
                }
                return response;
            };
            const created = await authenticateCliAccountService({
                service, method: { kind: 'key', action: 'provision', mode: 'keyed' }, signal: controller.signal,
            }, {
                request,
                prompt: async () => { askedAgain = true; return 'n'; },
                write: line => {
                    if (line.startsWith(recoveryKeyPrefix)) disclosure.key = parseCliAccountServiceRecoveryKey(line.slice(recoveryKeyPrefix.length));
                },
            });
            const shownKey = disclosure.key;
            if (!shownKey) throw new Error('The CLI did not show the recovery key');
            try {
                expect(created.kind).not.toBe('authenticated');
                if (interruption === 'abort after creation') expect(created.kind).toBe('cancelled');
                expect(askedAgain).toBe(false);
                const cliHomeDir = run.testDir(`account-directory-interrupted-cli-${interruption.replaceAll(' ', '-')}`);
                const { createCliAccountServiceSessionOwner } =
                    await import('../../../../apps/cli/src/auth/accountService/cliAccountServiceSession');
                let failEnrollment = true;
                let enrollmentRequests = 0;
                const signInAfterRestart = async () => {
                    const session = createCliAccountServiceSessionOwner({ happyHomeDir: cliHomeDir });
                    const signedIn = await session.authenticate({
                        service, timeoutMs: 30_000,
                        acquireCredential: async signal => {
                            const result = await authenticateCliAccountService({
                                service, method: { kind: 'key', action: 'login', mode: 'keyed' }, key: shownKey, signal,
                            }, {
                                request: async (path, init) => {
                                    if (path === '/v1/account/encryption' && init?.method === 'PATCH') {
                                        enrollmentRequests += 1;
                                        if (failEnrollment) return new Response(null, { status: 503 });
                                    }
                                    return await fetch(`${accountServiceBaseUrl}${path}`, init);
                                },
                            });
                            if (result.kind !== 'authenticated') throw new Error(`CLI recovery sign-in failed (${result.kind})`);
                            return result.credential;
                        },
                    });
                    expect(signedIn.kind).toBe('authenticated');
                    const stored = await session.readCredential(service);
                    if (!stored) throw new Error('The CLI did not store the recovered sign-in');
                    return stored.token;
                };

                const firstToken = await signInAfterRestart();
                const before = await readAccountKeys(firstToken, 'e2ee');
                expect((await readDirectoryLabelRecipient(firstToken, before.accountId))?.readiness)
                    .toEqual({ status: 'unavailable', reason: 'encryption_setup_required' });

                failEnrollment = false;
                const recoveryCancellation = new AbortController();
                const cancelled = await authenticateCliAccountService({
                    service, method: { kind: 'key', action: 'login', mode: 'keyed' },
                    key: shownKey, signal: recoveryCancellation.signal,
                }, {
                    request: async (path, init) => {
                        const response = await fetch(`${accountServiceBaseUrl}${path}`, init);
                        if (path === '/v1/account/encryption' && init?.method === 'PATCH') {
                            enrollmentRequests += 1;
                            recoveryCancellation.abort();
                        }
                        return response;
                    },
                });
                expect(cancelled.kind).toBe('cancelled');
                expectUnchangedAccountKeys(before, await readAccountKeys(firstToken, 'e2ee'));

                const recoveredToken = await signInAfterRestart();
                const keys = await readAccountKeys(recoveredToken, 'e2ee');
                expect(keys.accountId === before.accountId).toBe(true);
                expectEncryptedAccountKeys(keys);
                expect(Boolean((await readDirectoryLabelRecipient(recoveredToken, keys.accountId))?.signedXWingRecipient)).toBe(true);

                const requestsAfterRecovery = enrollmentRequests;
                const repeatedToken = await signInAfterRestart();
                expect(enrollmentRequests).toBe(requestsAfterRecovery);
                expectUnchangedAccountKeys(keys, await readAccountKeys(repeatedToken, 'e2ee'));
            } finally {
                if (shownKey instanceof Uint8Array) shownKey.fill(0);
                else shownKey.bytes.fill(0);
            }
        },
    );

    it('enrolls without focus on Settings intent, rejects a second request, and survives Account Service outage', async () => {
        const requesterModules = useProductionClient(requesterClient);

        // --- Focused Home A with existing credentials and group selection ---
        const homeAAccount = await createTestAuth(homeABaseUrl);
        homeACredentialToken = homeAAccount.token;
        const adoptedA = await requesterModules.adoptWithCredentials.adoptHomeProfileWithCredentials({
            descriptor: homeDescriptor({ homeServerIdentityId: homeAIdentity, baseUrl: homeABaseUrl }),
            source: 'manual',
            credentials: { token: homeAAccount.token },
        });
        requesterModules.serverProfiles.setActiveServerId(adoptedA.id);
        const snapshotBefore = requesterModules.serverProfiles.getActiveServerSnapshot();
        activeBefore = { serverId: snapshotBefore.serverId, serverUrl: snapshotBefore.serverUrl };
        focusedServerId = snapshotBefore.serverId;
        expect(focusedServerId).toBe(homeAIdentity);
        requesterModules.serverProfiles.saveHomeViewState({
            version: 1,
            activeTargetKind: 'server',
            activeTargetId: focusedServerId,
            groups: [{ id: 'g', name: 'Homes', serverIds: [focusedServerId] }],
        });

        // --- A separate trusted client is already enrolled in Home B. Its
        // production module graph and credential/profile storage are disjoint
        // from the requester, as they would be in a separate client process. ---
        const approverModules = useProductionClient(approverClient);
        const adoptedB = await approverModules.adoptWithCredentials.adoptHomeProfileWithCredentials({
            descriptor: homeDescriptor({ homeServerIdentityId: homeBIdentity, baseUrl: homeBBaseUrl }),
            source: 'manual',
            credentials: { token: approverHomeBToken },
            suggestedName: 'Home B',
        });
        expect(adoptedB.serverIdentityId).toBe(homeBIdentity);
        const storedApproverHomeB = await approverModules.tokenStorage.TokenStorage
            .getCredentialsForServerUrl(homeBBaseUrl, { serverId: homeBIdentity });
        expect(storedApproverHomeB?.token).toBe(approverHomeBToken);
        const approvalTransportResolution = await approverModules.homeEnrollmentTransport
            .resolveHomeEnrollmentTransport(
                homeDescriptor({ homeServerIdentityId: homeBIdentity, baseUrl: homeBBaseUrl }),
            );
        expect(approvalTransportResolution.ok).toBe(true);
        if (!approvalTransportResolution.ok) throw new Error('unreachable');
        const approvalTarget = {
            transport: approvalTransportResolution.transport,
            credentials: { token: approverHomeBToken },
        };

        // The trusted, already-enrolled client observes its own Home through the
        // production authenticated feature observation (the same caller the
        // enrollment observation uses). A fresh Home publishes no public
        // connection descriptor until its durable descriptor continuity has been
        // committed by an authenticated publication read, so this real
        // current-connection observation is what makes the requester's
        // first-contact enrollment observation decidable.
        for (let observationAttempt = 0; observationAttempt < 2; observationAttempt += 1) {
            const ownHomeObservation = await approverModules.serverFeatures
                .observeAuthenticatedServerFeaturesFresh({
                    request: approvalTarget.transport.createRequest({
                        serverId: homeBIdentity,
                        credentials: { token: approverHomeBToken },
                    }),
                });
            expect(ownHomeObservation.status).toBe('ready');
            expect(ownHomeObservation.serverIdentityId).toBe(homeBIdentity);
        }

        // --- Directory facts: account A signs in; the full-account OAuth first
        // creates the Account Service account, then the restricted Directory
        // credential for the continuation is stored in its dedicated namespace.
        // The Home relationship itself is never prepared manually. ---
        accountAFullToken = await acquireGitHubOAuthToken({
            accountServiceBaseUrl,
            proof: privacyKit.encodeBase64(randomBytes(32)),
        });
        // Directory routes admit only the restricted account_directory credential;
        // the ordinary full-account OAuth credential is denied there (Lane 02).
        const fullTokenOnDirectoryMe = await fetchJson<unknown>(
            `${accountServiceBaseUrl}/v1/account-directory/me`,
            { headers: bearer(accountAFullToken) },
        );
        expect([401, 403]).toContain(fullTokenOnDirectoryMe.status);

        directoryToken = await acquireGitHubOAuthToken({
            accountServiceBaseUrl,
            proof: privacyKit.encodeBase64(randomBytes(32)),
            accountDirectoryTarget: {
                endpointUrl: accountServiceBaseUrl,
                serverIdentityId: accountServiceIdentity,
                canonicalServerUrl: accountServiceBaseUrl,
            },
        });
        const meResponse = await fetchJson<unknown>(`${accountServiceBaseUrl}/v1/account-directory/me`, {
            headers: bearer(directoryToken),
        });
        expect(meResponse.status).toBe(200);
        accountAAccountId = AccountDirectoryMeResponseV1Schema.parse(meResponse.data).accountId;
        const keylessKeys = await readAccountKeys(directoryToken, 'plain');
        expect({ signing: Boolean(keylessKeys.signing), recipient: Boolean(keylessKeys.recipient) })
            .toEqual({ signing: false, recipient: false });
        directoryTarget = { endpoint: accountServiceBaseUrl, serverIdentityId: accountServiceIdentity };
        const storedApproverDirectory = await approverModules.tokenStorage.TokenStorage
            .accountDirectoryAuthCredentials
            .set(directoryTarget, { token: directoryToken });
        expect(storedApproverDirectory).toBe(true);

        // --- The already-trusted client provisions the Home relationship
        // through the production operation —
        // authenticated Home link PUT via the canonical enrollment transport,
        // then the Account Service directory Home PUT. The captured stable Home
        // B identity is passed explicitly; no mutable-focus lookup and no
        // manual relationship or preference writes. ---
        const provisioningSession = approverModules.directorySession.createAccountDirectorySession(
            directoryTarget,
            { capability: directoryCapability },
        );
        const provisioned = await approverModules.provisionHomeLink.provisionAuthenticatedHomeLink({
            session: provisioningSession,
            homeServerIdentityId: homeBIdentity,
            issuerServerIdentityId: accountServiceIdentity,
            capability: directoryCapability,
        });
        expect(provisioned).toEqual({ kind: 'linked', homeServerIdentityId: homeBIdentity });

        const readHomeBSignIns = async (token: string) => {
            const result = await fetchJson<unknown>(`${homeBBaseUrl}${ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1}`, {
                method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: '{}',
            });
            expect(result.status).toBe(200);
            return AccountSignInsListOutputSchema.parse(result.data).signIns;
        };
        const readHomeBNotices = async (token: string) => {
            const kinds = encodeURIComponent(JSON.stringify([ACCOUNT_NOTICE_ARTIFACT_KIND_V1]));
            const result = await fetchJson<{ items: Array<{ id: string }> }>(`${homeBBaseUrl}/v1/artifacts?limit=30&kinds=${kinds}`, { headers: bearer(token) });
            expect(result.status).toBe(200);
            return result.data!.items.map(({ id }) => id);
        };
        const approverProfile = await fetchJson<{ id: string }>(`${homeBBaseUrl}/v1/account/profile`, {
            headers: bearer(approverHomeBToken),
        });
        expect(approverProfile.status).toBe(200);
        const homeBAccountId = approverProfile.data?.id;
        expect(homeBAccountId).toEqual(expect.any(String));
        const beforeIds = (await readHomeBSignIns(approverHomeBToken)).map(({ id }) => id);
        expect(beforeIds).toHaveLength(1);
        await expect.poll(async () => (await readHomeBNotices(approverHomeBToken)).length, { timeout: 15_000 }).toBe(1);
        const beforeNoticeIds = await readHomeBNotices(approverHomeBToken);

        // The second client receives only the restricted Account Service
        // credential. It has no Home B credential before enrollment.
        useProductionClient(requesterClient);
        const storedRequesterDirectory = await requesterModules.tokenStorage.TokenStorage
            .accountDirectoryAuthCredentials
            .set(directoryTarget, { token: directoryToken });
        expect(storedRequesterDirectory).toBe(true);
        const requesterHomeBBeforeEnrollment = await requesterModules.tokenStorage.TokenStorage
            .getCredentialsForServerUrl(homeBBaseUrl, { serverId: homeBIdentity });
        expect(requesterHomeBBeforeEnrollment).toBeNull();

        // --- The selected sign-in service owner binds the exact endpoint and
        // stable identity before any continuation exists (A7/G02-1). The
        // selection is client-local: it never becomes a ServerProfile or the
        // focused Home. ---
        requesterModules.serverProfiles.setAccountServiceEndpoint({
            url: accountServiceBaseUrl,
            serverIdentityId: accountServiceIdentity,
            source: 'user',
        });
        expect(requesterModules.serverProfiles.getAccountServiceEndpointSnapshot()).toEqual({
            url: accountServiceBaseUrl,
            serverIdentityId: accountServiceIdentity,
            source: 'user',
        });
        expect(requesterModules.serverProfiles.listServerProfiles().filter(
            (profile) => profile.serverIdentityId === accountServiceIdentity
                || profile.serverUrl === accountServiceBaseUrl,
        )).toEqual([]);

        const session = requesterModules.directorySession.createAccountDirectorySession(
            directoryTarget,
            { capability: directoryCapability },
        );

        // --- Directory refresh: the first published Home became preferred
        // server-side as a consequence of the directory Home PUT, and the
        // canonical profile owner re-adopts it idempotently without touching
        // focus or duplicating the profile ---
        const refreshed = await requesterModules.refreshDirectory.refreshAccountHomeDirectory(session);
        expect(refreshed.status).toBe('ready');
        expect(refreshed.preferredHomeServerIdentityId).toBe(homeBIdentity);
        expect(refreshed.homes).toHaveLength(1);
        expect(refreshed.homes[0]).toMatchObject({
            homeServerIdentityId: homeBIdentity,
            label: 'Home B',
            preferred: true,
        });
        const homeBProfiles = requesterModules.serverProfiles.listServerProfiles().filter(
            (profile) => profile.serverIdentityId === homeBIdentity,
        );
        expect(homeBProfiles).toHaveLength(1);
        expect(homeBProfiles[0]!.name).toBe('Home B');
        expect(requesterModules.serverProfiles.getActiveServerSnapshot()).toMatchObject({
            serverId: activeBefore.serverId,
            serverUrl: activeBefore.serverUrl,
        });

        // Settings-style enrollment uses the production post-auth coordinator
        // with an enroll intent, which must never change focus.
        const enrollment = await requesterModules.postAuth.completeAccountServicePostAuth({
            service: directoryService,
            session,
            intent: { kind: 'enroll', homeServerIdentityId: homeBIdentity },
        });
        expect(enrollment.kind, `enrollment result: ${JSON.stringify(enrollment)}`).toBe('approval_required');
        if (enrollment.kind !== 'approval_required') throw new Error('unreachable');
        expect(enrollment.homeServerIdentityId).toBe(homeBIdentity);
        expect(enrollment.expiresAtMs).toBeGreaterThan(Date.now());

        // Pending state is published for Lane 05 scheduling; no token exists.
        const pending = requesterModules.enrollment.getPendingDirectoryHomeEnrollment();
        expect(pending?.kind).toBe('approval_required');
        if (pending?.kind !== 'approval_required') throw new Error('unreachable');
        expect(pending.approvalId).toEqual(expect.any(String));
        firstApprovalId = pending.approvalId;
        expect(pending.homeServerIdentityId).toBe(homeBIdentity);
        expect(pending.entryIntent).toEqual({ kind: 'enroll', homeServerIdentityId: homeBIdentity });

        // --- The separate trusted Home B client lists the request. Its module
        // singleton cannot observe the requester's continuation state. ---
        useProductionClient(approverClient);
        expect(approverModules.enrollment.getPendingDirectoryHomeEnrollment()).toBeNull();
        const listedBeforeDecision = await approverModules.approvalClient.listHomeDeviceApprovals(approvalTarget);
        expect(listedBeforeDecision.ok).toBe(true);
        if (!listedBeforeDecision.ok) throw new Error('unreachable');
        expect(listedBeforeDecision.items).toHaveLength(1);
        const listed = listedBeforeDecision.items[0]!;
        expect(listed.approvalId).toBe(firstApprovalId);
        expect(listed.flow).toBe('account_assertion');
        expect(listed.status).toBe('pending');
        expect(listed.issuerServerIdentityId).toBe(accountServiceIdentity);
        expect(listed.issuerSubjectId).toBe(accountAAccountId);
        expect(listed.expiresAtMs).toBe(enrollment.expiresAtMs);

        const decision = await approverModules.approvalClient.decideHomeDeviceApproval(
            approvalTarget,
            firstApprovalId,
            'approve',
        );
        expect(decision).toMatchObject({ ok: true, status: 'approved' });

        // --- Lane 05 resume: same assertion + approval id, strict authorized response ---
        useProductionClient(requesterClient);
        const resumed = await requesterModules.enrollment.resumePendingDirectoryHomeEnrollment();
        // The Home credential commit succeeded; the default-E2EE Home then reports
        // the exact A12 material stage instead of claiming token-only is ready.
        expect(resumed).toEqual({
            kind: 'home_material_required',
            homeServerIdentityId: homeBIdentity,
            homeAccountId: homeBAccountId,
            reason: 'missing_material',
            intent: { kind: 'enroll', homeServerIdentityId: homeBIdentity },
        });
        expect(requesterModules.enrollment.getPendingDirectoryHomeEnrollment()).toBeNull();

        // --- Non-focusing adoption and explicit target credential write ---
        expect(requesterModules.serverProfiles.listServerProfiles().filter(
            (profile) => profile.serverIdentityId === homeBIdentity,
        )).toHaveLength(1);
        expect(requesterModules.serverProfiles.listServerProfiles()).toEqual(expect.arrayContaining([
            expect.objectContaining({
                serverIdentityId: homeBIdentity,
                name: 'Home B',
            }),
        ]));
        expect(requesterModules.serverProfiles.getActiveServerSnapshot()).toMatchObject({
            serverId: activeBefore.serverId,
            serverUrl: activeBefore.serverUrl,
        });
        expect(requesterModules.serverProfiles.loadHomeViewState()).toMatchObject({
            activeTargetId: focusedServerId,
            groups: [{ id: 'g', serverIds: [focusedServerId] }],
        });

        // The requester's new B credential is token-only and never contains
        // Directory material.
        const storedB = await requesterModules.tokenStorage.TokenStorage.getCredentialsForServerUrl(
            homeBBaseUrl,
            { serverId: homeBIdentity },
        );
        expect(storedB).not.toBeNull();
        expect(Object.keys(storedB!)).toEqual(['token']);
        expect(storedB!.token).toEqual(expect.any(String));
        expect(storedB!.token!.length).toBeGreaterThan(0);
        expect(storedB!.token).not.toBe(approverHomeBToken);
        expect(storedB!.token).not.toBe(directoryToken);
        enrolledHomeBToken = storedB!.token!;

        // The restricted Account Service credential is reachable only through
        // its dedicated namespace: the Account Service origin holds no Home
        // credential slot at all, while the restricted token stays under its
        // exact signed endpoint/identity target.
        expect(await requesterModules.tokenStorage.TokenStorage.getCredentialsForServerUrl(
            accountServiceBaseUrl,
            { serverId: accountServiceIdentity },
        )).toBeNull();
        expect(await requesterModules.tokenStorage.TokenStorage
            .accountDirectoryAuthCredentials
            .get(directoryTarget!)).toEqual({ token: directoryToken });

        // Requester persistence cannot overwrite the approver's ordinary Home
        // credential in the other client storage scope.
        useProductionClient(approverClient);
        const approverHomeBAfterRequesterEnrollment = await approverModules.tokenStorage.TokenStorage
            .getCredentialsForServerUrl(homeBBaseUrl, { serverId: homeBIdentity });
        expect(approverHomeBAfterRequesterEnrollment?.token).toBe(approverHomeBToken);

        // Home A credentials and selection state remain untouched.
        useProductionClient(requesterClient);
        const storedA = await requesterModules.tokenStorage.TokenStorage.getCredentialsForServerUrl(
            homeABaseUrl,
            { serverId: homeAIdentity },
        );
        expect(storedA?.token).toBe(homeACredentialToken);

        // --- The enrolled credential reaches the real ordinary Home API ---
        const profileWithEnrolledToken = await fetchJson<{ id: string }>(`${homeBBaseUrl}/v1/account/profile`, {
            headers: bearer(enrolledHomeBToken),
        });
        expect(profileWithEnrolledToken.status).toBe(200);
        expect(profileWithEnrolledToken.data?.id).toBe(homeBAccountId);

        const homeBSignIns = await readHomeBSignIns(enrolledHomeBToken);
        expect(homeBSignIns).toHaveLength(beforeIds.length + 1);
        expect(homeBSignIns.filter(({ id }) => !beforeIds.includes(id))).toEqual([
            expect.objectContaining({ current: true, method: 'account_directory', kind: 'account' }),
        ]);
        await expect.poll(async () => (await readHomeBNotices(approverHomeBToken)).length, { timeout: 15_000 })
            .toBe(beforeNoticeIds.length + 1);
        const noticesAfterApproval = await readHomeBNotices(approverHomeBToken);
        expect(noticesAfterApproval).toEqual(expect.arrayContaining(beforeNoticeIds));
        expect(await readHomeBNotices(enrolledHomeBToken)).toEqual(noticesAfterApproval);

        // --- A Directory credential cannot use ordinary Home APIs or approvals ---
        const directoryOnOrdinaryHomeApi = await fetchJson<unknown>(`${homeBBaseUrl}/v1/account/profile`, {
            headers: bearer(directoryToken),
        });
        expect([401, 403]).toContain(directoryOnOrdinaryHomeApi.status);
        const directoryOnApprovalList = await fetchJson<unknown>(
            `${homeBBaseUrl}/v1/auth/home-login/approvals`,
            { headers: bearer(directoryToken) },
        );
        expect([401, 403]).toContain(directoryOnApprovalList.status);
        const directoryOnApprovalDecision = await fetchJson<unknown>(
            `${homeBBaseUrl}/v1/auth/home-login/approvals/${firstApprovalId}/decision`,
            {
                method: 'POST',
                headers: { ...bearer(directoryToken), 'Content-Type': 'application/json' },
                body: JSON.stringify({ decision: 'approve' }),
            },
        );
        expect([401, 403]).toContain(directoryOnApprovalDecision.status);

        expect(directoryTarget).not.toBeNull();
        const directoryCredentialsBeforeRetry = await requesterModules.tokenStorage.TokenStorage
            .accountDirectoryAuthCredentials.get(directoryTarget!);
        expect(directoryCredentialsBeforeRetry?.token === directoryToken).toBe(true);

        // Second enrollment round against the same directory: new assertion,
        // new requester key, fresh pending approval.
        const retrySession = requesterModules.directorySession.createAccountDirectorySession(
            directoryTarget!,
            { capability: directoryCapability },
        );
        const retryRefresh = await requesterModules.refreshDirectory.refreshAccountHomeDirectory(retrySession);
        expect(retryRefresh).toMatchObject({ status: 'ready' });
        expect(retryRefresh.preferredHomeServerIdentityId).toBe(homeBIdentity);
        const retryEnrollment = await requesterModules.postAuth.completeAccountServicePostAuth({
            service: directoryService,
            session: retrySession,
            intent: { kind: 'enroll', homeServerIdentityId: homeBIdentity },
        });
        expect(retryEnrollment).toMatchObject({ kind: 'approval_required' });
        if (retryEnrollment.kind !== 'approval_required') throw new Error('unreachable');
        const retryPending = requesterModules.enrollment.getPendingDirectoryHomeEnrollment();
        expect(retryPending?.kind).toBe('approval_required');
        if (retryPending?.kind !== 'approval_required') throw new Error('unreachable');
        expect(retryPending.approvalId).toEqual(expect.any(String));
        expect(retryPending.approvalId).not.toBe(firstApprovalId);

        useProductionClient(approverClient);
        const retryListed = await approverModules.approvalClient.listHomeDeviceApprovals(approvalTarget);
        expect(retryListed.ok).toBe(true);
        if (!retryListed.ok) throw new Error('unreachable');
        expect(retryListed.items.map((item) => item.approvalId)).toEqual([retryPending.approvalId]);

        const rejected = await approverModules.approvalClient.decideHomeDeviceApproval(
            approvalTarget,
            retryPending.approvalId,
            'reject',
        );
        expect(rejected).toMatchObject({ ok: true, status: 'rejected' });

        useProductionClient(requesterClient);
        const resumedAfterReject = await requesterModules.enrollment.resumePendingDirectoryHomeEnrollment();
        expect(resumedAfterReject).toMatchObject({
            kind: 'failure',
            stage: 'enroll',
            code: { source: 'home', code: 'rejected' },
        });
        expect(requesterModules.enrollment.getPendingDirectoryHomeEnrollment()).toBeNull();

        // Rejection issued no second credential: the enrolled token from the
        // positive round is still the only Home B credential in storage.
        const storedBAfterReject = await requesterModules.tokenStorage.TokenStorage.getCredentialsForServerUrl(
            homeBBaseUrl,
            { serverId: homeBIdentity },
        );
        expect(storedBAfterReject?.token).toBe(enrolledHomeBToken);
        expect((await readHomeBSignIns(enrolledHomeBToken)).map(({ id }) => id)).toEqual(homeBSignIns.map(({ id }) => id));
        expect(await readHomeBNotices(enrolledHomeBToken)).toEqual(noticesAfterApproval);

        // --- Directory mutations are idempotent Account Service metadata only. ---
        // Exercise the production session/client/routes twice per mutation and prove
        // that removing the Directory row does not remove the already adopted Home,
        // its Home-local credential, or the independently focused Home state.
        const updatedHomeB = {
            homeServerIdentityId: homeBIdentity,
            label: 'Home B updated',
            connectionDescriptor: homeDescriptor({ homeServerIdentityId: homeBIdentity, baseUrl: homeBBaseUrl }),
        };
        const firstUpdate = await session.putHome(updatedHomeB);
        const secondUpdate = await session.putHome(updatedHomeB);
        expect(firstUpdate).toMatchObject({
            homeServerIdentityId: homeBIdentity,
            label: 'Home B updated',
            preferred: true,
        });
        expect(secondUpdate).toMatchObject({
            homeServerIdentityId: homeBIdentity,
            label: 'Home B updated',
            preferred: true,
        });
        expect(secondUpdate.createdAtMs).toBe(firstUpdate.createdAtMs);
        expect(secondUpdate.updatedAtMs).toBeGreaterThanOrEqual(firstUpdate.updatedAtMs);

        const firstPreferred = await session.setPreferredHome(homeBIdentity);
        const secondPreferred = await session.setPreferredHome(homeBIdentity);
        expect(firstPreferred).toEqual(secondPreferred);
        expect(secondPreferred.preferredHomeServerIdentityId).toBe(homeBIdentity);

        const afterUpdates = await requesterModules.refreshDirectory.refreshAccountHomeDirectory(session);
        expect(afterUpdates.status).toBe('ready');
        expect(afterUpdates.preferredHomeServerIdentityId).toBe(homeBIdentity);
        expect(afterUpdates.homes).toEqual([
            expect.objectContaining({
                homeServerIdentityId: homeBIdentity,
                label: 'Home B updated',
                preferred: true,
            }),
        ]);

        const firstDelete = await session.deleteHome(homeBIdentity);
        const secondDelete = await session.deleteHome(homeBIdentity);
        expect(firstDelete).toEqual(secondDelete);
        expect(secondDelete).toMatchObject({
            deleted: true,
            homeServerIdentityId: homeBIdentity,
            preferredHomeServerIdentityId: null,
        });

        const afterDeletes = await requesterModules.refreshDirectory.refreshAccountHomeDirectory(session);
        expect(afterDeletes).toMatchObject({
            status: 'ready',
            preferredHomeServerIdentityId: null,
            homes: [],
        });
        expect(requesterModules.serverProfiles.listServerProfiles().filter(
            (profile) => profile.serverIdentityId === homeBIdentity,
        )).toHaveLength(1);
        const storedBAfterDirectoryDelete = await requesterModules.tokenStorage.TokenStorage.getCredentialsForServerUrl(
            homeBBaseUrl,
            { serverId: homeBIdentity },
        );
        expect(storedBAfterDirectoryDelete?.token).toBe(enrolledHomeBToken);
        const profileAfterDirectoryDelete = await fetchJson<unknown>(`${homeBBaseUrl}/v1/account/profile`, {
            headers: bearer(enrolledHomeBToken),
        });
        expect(profileAfterDirectoryDelete.status).toBe(200);
        // Directory mutations cannot move focus away from the independently
        // selected Home A, and the saved view state stays untouched.
        expect(requesterModules.serverProfiles.getActiveServerSnapshot()).toMatchObject(activeBefore);
        expect(requesterModules.serverProfiles.loadHomeViewState()).toMatchObject({
            activeTargetId: focusedServerId,
            groups: [{ id: 'g', serverIds: [focusedServerId] }],
        });
        const storedAAfterDirectoryDelete = await requesterModules.tokenStorage.TokenStorage.getCredentialsForServerUrl(
            homeABaseUrl,
            { serverId: homeAIdentity },
        );
        expect(storedAAfterDirectoryDelete?.token).toBe(homeACredentialToken);

        // --- Account Service outage: the enrolled Home credential keeps working ---
        await accountService!.stop();
        accountService = null;
        const profileAfterOutage = await fetchJson<unknown>(`${homeBBaseUrl}/v1/account/profile`, {
            headers: bearer(enrolledHomeBToken),
        });
        expect(profileAfterOutage.status).toBe(200);
        expect(requesterModules.serverProfiles.getActiveServerSnapshot()).toMatchObject(activeBefore);
        await approvalTransportResolution.transport.close();
    }, 300_000);

    afterAll(async () => {
        await accountService?.stop().catch(() => {});
        await homeA?.stop().catch(() => {});
        await homeB?.stop().catch(() => {});
        await homeAIngress?.stop().catch(() => {});
        await homeBIngress?.stop().catch(() => {});
        await stopOAuth?.().catch(() => {});
        if (previousDispatcher) setGlobalDispatcher(previousDispatcher);
        await exactCaDispatcher?.close().catch(() => {});
        await tlsFixture?.cleanup().catch(() => {});
        if (previousStorageScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousStorageScope;
    });
});
