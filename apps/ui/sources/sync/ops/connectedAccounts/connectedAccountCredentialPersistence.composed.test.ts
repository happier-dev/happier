import { afterEach, expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

afterEach(async () => { await connection?.dispose(); connection = undefined; await homes.reset(); vi.restoreAllMocks(); });

it('lists identity candidates only for the captured Account and service', async () => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountCredentialPersistence } = await import('./connectedAccountCredentialPersistence');
    const { parseQualifiedConnectedAccountV4StructuredQueryValue } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec');
    const { QualifiedConnectedAccountServiceRefSchema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
    const accountId = 'provider-identity-owner';
    const credentials = { token: createAccountTokenForTests(accountId) };
    const serverUrl = 'https://provider-identity-owner.test';
    const service = { pluginId: 'happier.social', localId: 'mastodon' };
    const profile = { ref: { service, accountId: 'selected' }, authenticationModeId: 'token',
        status: 'connected', revisionSemantics: 'revisioned', credentialRevision: 'csr_123456789ABCDEFGHJKMNPQRST',
        configurationReady: true, configurationRevision: null, scopes: [],
        providerIdentity: { accountId: '123', organizationId: 'https://mastodon.example.test' } };
    const serverId = await homes.addHome({ name: 'Identity owner', serverUrl, accountId, credentials, accountEncryptionMode: 'plain' });
    connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const incoming = new URL(String(input));
            if (incoming.pathname.startsWith('/v1/machines')) return Response.json([]);
            if (incoming.pathname === '/v4/connect/qualified/accounts') {
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + credentials.token);
                expect(parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountServiceRefSchema, incoming.searchParams.get('service')!)).toEqual(service);
                return Response.json({ service, accounts: [profile] });
            }
            return homes.request(input, init);
        } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const persistence = createUiConnectedAccountCredentialPersistence(account);
        expect(await persistence.accounts.listProfiles(service)).toEqual([profile]);
    } finally { account.dispose(); }
});

it.each([['plain', 'healthy'], ['e2ee', 'healthy'], ['e2ee', 'lost-ack'], ['plain', 'conflict']] as const)('settles through the captured Account HTTP adapter (%s, %s)', async (mode, outcome) => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountCredentialPersistence } = await import('./connectedAccountCredentialPersistence');
    const accountId = `reconnect-${mode}`;
    const credentials = { token: createAccountTokenForTests(accountId),
        ...(mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url') } : {}) };
    const url = `https://reconnect-${mode}.test`;
    const serverId = await homes.addHome({ name: 'Reconnect', serverUrl: url, accountId, credentials, accountEncryptionMode: mode });
    if (mode === 'e2ee') {
        const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    }
    const ref = { service: { pluginId: 'acme.cloud', localId: 'api' }, accountId: 'selected' };
    const nextRevision = 'csr_123456789ABCDEFGHJKMNPQRST';
    const configurationRevision = outcome === 'lost-ack' ? null : 'configuration-1';
    let saved: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | undefined;
    let healthWrites = 0;
    let credentialWrites = 0;
    let transportRecovered = false;
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary,
        // HTTP and persistence are the boundaries; Account capture, encryption,
        // the physical adapter and shared settlement owner all remain real.
        request: async (input, init) => {
            const incoming = new URL(String(input));
            if (incoming.pathname.startsWith('/v1/machines')) return Response.json([]);
            if (incoming.pathname === '/v4/connect/qualified/credential' && init?.method === 'POST') {
                credentialWrites++;
                if (outcome === 'conflict') return Response.json({ error: 'connect_credential_mutation_superseded',
                    reason: 'credential_revision_mismatch', credentialRevision: nextRevision, configurationRevision }, { status: 409 });
                const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init.body).json());
                saved = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: mutation.ref,
                    authenticationModeId: mutation.authenticationModeId, revisionSemantics: 'revisioned', credentialRevision: nextRevision,
                    configurationRevision, content: mutation.content, metadata: mutation.metadata,
                    health: { v: 1, status: 'needs_reauth', reconnectRequired: true, providerErrorCode: 'login_failed' } });
                if (outcome === 'lost-ack') throw new Error('credential acknowledgement lost');
                return Response.json({ success: true, credentialRevision: nextRevision, configurationRevision });
            }
            if (incoming.pathname === '/v4/connect/qualified/credential' && init?.method === 'GET') {
                if (!transportRecovered) throw new Error('credential read unavailable');
                return Response.json(saved);
            }
            if (incoming.pathname === '/v4/connect/qualified/credential/health' && init?.method === 'PATCH') {
                const patch = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(await new Response(init.body).json());
                expect(patch).toEqual({ ref, expectedCredentialRevision: nextRevision, expectedConfigurationRevision: configurationRevision,
                    health: { v: 1, status: 'connected', reconnectRequired: false } });
                if (!saved) throw new Error('Health cannot precede credential settlement');
                saved = { ...saved, health: patch.health };
                healthWrites += 1;
                return Response.json({ success: true, credentialRevision: nextRevision, configurationRevision });
            }
            return homes.request(input, init);
        } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const persistence = createUiConnectedAccountCredentialPersistence(account);
        const request = { intent: outcome === 'lost-ack' ? 'connect' as const : 'reconnect' as const, service: ref.service, accountId: ref.accountId,
            authenticationModeId: 'api-key', expectedCredentialRevision: outcome === 'lost-ack' ? null : 'csr_0123456789ABCDEFGHJKMNPQRS',
            expectedCredentialConfigurationRevision: configurationRevision, expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'fixture-1', installSource: 'archive' as const },
            stagedCredentials: { token: 'verified-new' }, displayName: 'Cloud', scopes: [] };
        if (outcome === 'lost-ack') {
            await expect(persistence.settlement.settle(request)).rejects.toThrow('credential acknowledgement lost');
            transportRecovered = true;
            expect(await persistence.settlement.reconcile(request)).toEqual({ status: 'connected', account: ref });
            expect(saved?.content.t).toBe('encrypted');
            expect(credentialWrites).toBe(1);
            return;
        }
        const result = await persistence.settlement.settle(request);
        if (outcome === 'conflict') {
            const { readConnectedServiceSettingsErrorDetailsCode } = await import('@/components/settings/connectedServices/connectedServiceSettingsErrors');
            expect(result.status).toBe('conflict');
            expect(readConnectedServiceSettingsErrorDetailsCode(result)).toBe('connect_credential_mutation_superseded.credential_revision_mismatch');
            expect(healthWrites).toBe(0);
            return;
        }
        expect(result).toEqual({ status: 'connected', account: ref });
        expect(saved?.health).toEqual({ v: 1, status: 'connected', reconnectRequired: false });
        expect(saved?.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
        expect(healthWrites).toBe(1);
    } finally { account.dispose(); }
});

it.each([
    ['happier.agent.cursor', 'cursor-account', 'api-key', 'token', { apiKey: 'cursor-fixture' }],
    ['happier.agent.devin', 'devin-cloud-account', 'token', 'token', { token: 'devin-fixture', organizationId: 'fixture-org' }],
    ['happier.agent.droid', 'factory-cloud', 'token', 'token', { token: 'droid-fixture' }],
    ['happier.channel.email', 'email-imap-smtp', 'resend-password', 'token',
        { password: 'imap-smtp-fixture', authenticationMode: 'password', resendApiKey: 're_receiving_fixture' }, undefined,
        { resendApiKey: 're_receiving_fixture' }],
    ['happier.agent.cursor', 'cursor-account', 'subscription', 'oauth', { accessToken: 'access-fixture', refreshToken: 'refresh-fixture' }],
    ['happier.agent.cursor', 'cursor-account', 'api-key', 'token', { apiKey: 'cursor-fixture' }, 'https://api.happier.dev'],
    ['happier.agent.cursor', 'cursor-account', 'api-key', 'token', { apiKey: 'cursor-fixture' }, 'https://api-alpha.happier.dev'],
] as const)('opens a static consent credential only for an own Home (%s/%s %s %s %j %s)', async (
    pluginId, localId, authenticationModeId, kind, values, cloudUrl, expectedValues = values,
) => {
    const accountId = 'cloud-consent-credential';
    const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(new Uint8Array(32).fill(41), 'base64url') };
    const url = cloudUrl ?? 'https://cloud-consent-credential.test';
    const serverId = await homes.addHome({ name: 'Cloud consent', serverUrl: url, accountId, credentials, accountEncryptionMode: 'e2ee' });
    const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    let response: unknown;
    let credentialReads = 0;
    const sentBodies: string[] = [];
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const incoming = new URL(String(input));
            if (incoming.pathname.startsWith('/v1/machines')) return Response.json([]);
            if (init?.body != null) sentBodies.push(String(init.body));
            if (incoming.pathname === '/v4/connect/qualified/credential') {
                credentialReads++;
                return Response.json(response);
            }
            return homes.request(input, init);
        },
    });
    const ref = { service: { pluginId, localId }, accountId: 'picked-cloud-account' };
    const credentialRevision = 'csr_test_cloud_key_revision';
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountContent } = await import('./connectedAccountContent');
    const { prepareHomeCloudConsentCredentialCopy } = await import('./prepareHomeCloudConsentCredentialCopy');
    const scope = { serverId, accountId };
    const account = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
    try {
        const content = await createUiConnectedAccountContent(account).seal('credential', 'e2ee', { v: 1, values });
        expect(content.t).toBe('encrypted');
        response = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref, content,
            authenticationModeId, revisionSemantics: 'revisioned', credentialRevision, configurationRevision: null, metadata: { kind },
        });
        const result = await prepareHomeCloudConsentCredentialCopy({ scope, ref, requireFieldSelection: expectedValues !== values });
        if (cloudUrl) {
            expect.soft(result).toEqual({ ok: false, code: 'broker_operation_unavailable' });
            expect(credentialReads).toBe(0);
            expect(sentBodies.join('\n')).not.toContain('cursor-fixture');
        } else {
            expect(result).toEqual(kind === 'token' ? { ok: true, credentialCopy: { credentialRevision, values: expectedValues } }
                : { ok: false, code: 'secret_requires_home_managed_storage' });
            expect(credentialReads).toBe(1);
        }
    } finally { account.dispose(); }
});


it.each(['plain', 'e2ee'] as const)('uses the starter’s closed Broker answer to save a connected Account (%s)', async mode => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountBroker } = await import('./connectedAccountBroker');
    const { BrokerEntrySubmissionV1Schema, computeBrokerEntryDigestV1, createBrokerEntrySealContextV1,
        HOME_BROKER_ENTRIES_PATH_V1, readBrokerEntryHeaderV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { BROKER_OAUTH_STATE_PLACEHOLDER_V1, formatBrokerOAuthAppReturnV1, sealBrokerOAuthAnswerV1 }
        = await import('@happier-dev/protocol/broker/brokerOAuthV1');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { openXWingBoxV1WithPortableKem } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
    const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const accountId = 'broker-sign-in';
    const credentials = { token: createAccountTokenForTests(accountId),
        ...(mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(27), 'base64url') } : {}) };
    const serverUrl = 'https://broker-home.test';
    const homeId = 'srv_installed-home';
    const serverId = await homes.addHome({ name: 'Broker', serverUrl, accountId, credentials, accountEncryptionMode: mode, serverIdentityId: homeId });
    if (mode === 'e2ee') {
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    }
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(46));
    const keyId = 'fixture-key';
    const callbackUrl = 'https://broker.test/v1/broker/oauth/callback';
    const appCallbackUrl = 'https://app.test/oauth/connected-account/callback';
    const returnValue = encodeBase64(new Uint8Array(32).fill(73), 'base64url');
    const pin = { v: 1 as const, homeOrigin: serverUrl, homeId, brokerId: 'installed-broker', callbackUrl, appCallbackUrl,
        proofLifetimeMs: 55_000, wrappingKey: { keyId, publicKey: encodeBase64(recipient.publicKey, 'base64url') } };
    let answerKey: Uint8Array | undefined;
    let activationCount = 0;
    let saved: ReturnType<typeof QualifiedConnectedAccountCredentialMutationV4Schema.parse> | undefined;
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials, configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === HOME_BROKER_ENTRIES_PATH_V1) {
                const submission = BrokerEntrySubmissionV1Schema.parse(await new Response(init?.body).json());
                const digest = computeBrokerEntryDigestV1(submission.entry);
                if (submission.sealedSecret) {
                    const secret = await openXWingBoxV1WithPortableKem({ recipient, purpose: 'private-deployment-broker',
                        context: createBrokerEntrySealContextV1(readBrokerEntryHeaderV1(submission.entry), keyId),
                        envelope: decodeBase64(submission.sealedSecret.ciphertext, 'base64url') });
                    if (!secret) throw new Error('Unopenable test enrollment');
                    const material = JSON.parse(new TextDecoder().decode(secret));
                    secret.fill(0);
                    answerKey = decodeBase64(material.answerKey, 'base64url');
                    expect(material.configurationValues).toEqual({ clientSecret: 'test-secret' });
                    expect(submission.entry.settings).toEqual({ clientId: 'test-client' });
                    const authorize = new URL('https://x.com/authorize');
                    authorize.search = new URLSearchParams({ redirect_uri: callbackUrl,
                        state: BROKER_OAUTH_STATE_PLACEHOLDER_V1 }).toString();
                    return Response.json(sealBrokerOAuthAnswerV1(answerKey, digest, {
                        status: 'awaitingOAuth', authorizationUrl: authorize.href,
                    }, size => new Uint8Array(size).fill(1)));
                }
                activationCount++;
                expect(submission.returnValue).toBe(returnValue);
                if (!answerKey) throw new Error('Activation preceded enrollment');
                return Response.json(sealBrokerOAuthAnswerV1(answerKey, digest, {
                    status: 'connected', providerAccountId: 'x-provider', displayName: 'Private provider identity',
                }, size => new Uint8Array(size).fill(2)));
            }
            if (path === '/v4/connect/qualified/credential' && init?.method === 'POST') {
                saved = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init.body).json());
                return Response.json({ success: true, credentialRevision: 'csr_123456789ABCDEFGHJKMNPQRST', configurationRevision: null });
            }
            return homes.request(input, init);
        } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        expect(createUiConnectedAccountBroker(account, undefined, { ...pin, homeId: 'another-home' })).toBeNull();
        const broker = createUiConnectedAccountBroker(account, undefined, pin);
        if (!broker) throw new Error('Installed Broker unavailable');
        const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'selected-broker-connection' };
        const attempt = await broker.begin({ ref, modeId: 'oauth', authorizeOrigin: 'https://x.com',
            settings: { clientId: 'test-client' }, secrets: { clientSecret: 'test-secret' },
            expectedCredentialRevision: null, expectedConfigurationRevision: null });
        try {
            expect(saved).toBeUndefined();
            await expect(attempt.complete(formatBrokerOAuthAppReturnV1(appCallbackUrl,
                encodeBase64(new Uint8Array(32).fill(14), 'base64url'), returnValue))).rejects.toMatchObject({
                code: 'connected_account_oauth_completion_invalid',
            });
            expect(activationCount).toBe(0);
            await expect(attempt.complete(formatBrokerOAuthAppReturnV1(appCallbackUrl, attempt.entryDigest, returnValue))).resolves.toEqual(ref);
            expect(activationCount).toBe(1);
            expect(saved?.ref).toEqual(ref);
            expect(saved?.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
            expect(saved?.metadata.secretLocation).toBe('broker');
            if (mode === 'e2ee') expect(JSON.stringify(saved)).not.toContain('Private provider identity');
        } finally { attempt.close(); }
    } finally { account.dispose(); answerKey?.fill(0); recipient.secretKey.fill(0); }
});

it.each(['Social', 'non-Social'] as const)('starts Broker sign-in after the App registers the %s plugin', async plugin => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountAuthenticationRuntime } = await import('./connectedAccountAuthenticationRuntime');
    const appConfig = await import('@/sync/runtime/appConfig');
    const { PluginConnectedAccountDescriptorContributionV2Schema } =
        await import('@happier-dev/protocol/connect/plugin-connected-account-authentication-v2');
    const { BrokerEntrySubmissionV1Schema, computeBrokerEntryDigestV1, createBrokerEntrySealContextV1,
        HOME_BROKER_ENTRIES_PATH_V1, readBrokerEntryHeaderV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { BROKER_OAUTH_STATE_PLACEHOLDER_V1, sealBrokerOAuthAnswerV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { openXWingBoxV1WithPortableKem } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
    const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { createPluginUiClientExecutableRegistrationIndex, resolvePluginUiAccountConnectedAccountRegistration } =
        await import('@/components/plugins/reactNative/clientExecutableContributions');
    const { createLazyPluginUiExecutable } = await import('@/components/plugins/reactNative/lazyAccountExecutable');
    const { answerAttemptTransaction } = await import('@/dev/testkit/fixtures/connectedAccountAuthentication');
    const social = plugin === 'Social' ? await import('@happier-dev/plugins-social/happier-plugin-ui/connected-account-authentication') : null;
    const service = social ? { pluginId: social.SOCIAL_PLUGIN_ID, localId: 'x' } : { pluginId: 'acme.hosted-auth', localId: 'directory' };
    const modeId = social ? social.connectedAccounts.x.declaration.authentication.defaultModeId : 'custom-sign-in';
    const authorizationOrigin = social ? 'https://x.com' : 'https://directory.example.test';
    const artifact = { artifactId: 'connected-account-authentication', exportName: 'activate' };
    const target = { ...artifact, realm: 'account', platform: 'web' } as const;
    const definition = PluginConnectedAccountDescriptorContributionV2Schema.parse(social
        ? { id: service.localId, ...social.connectedAccounts.x.declaration }
        : { id: service.localId, title: 'Directory', authentication: { account: artifact, defaultModeId: modeId, modes: [{
            id: modeId, kind: 'oauthAuthorizationCode', callbackUrl: 'https://directory-home.test/oauth/callback',
            pkce: 'required', outcomeReconciliation: 'none',
        }] } });
    const contributes = { connectedAccountDescriptors: social
        ? Object.entries(social.connectedAccounts).map(([id, account]) => PluginConnectedAccountDescriptorContributionV2Schema.parse({ id, ...account.declaration }))
        : [definition] };
    const homeId = 'srv_hosted-auth-home';
    const serverUrl = 'https://directory-home.test';
    const accountId = 'directory-owner';
    const credentials = { token: createAccountTokenForTests(accountId) };
    const serverId = await homes.addHome({ name: 'Directory Home', serverUrl, accountId, credentials,
        accountEncryptionMode: 'plain', serverIdentityId: homeId });
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(42));
    const keyId = 'fixture-key';
    const callbackUrl = 'https://broker.test/v1/broker/oauth/callback';
    const appCallbackUrl = 'https://app.test/oauth/connected-account/callback';
    vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: {
        v: 1, brokerId: 'installed-broker', homeId, homeOrigin: serverUrl, callbackUrl, appCallbackUrl,
        proofLifetimeMs: 55_000, wrappingKey: { keyId, publicKey: encodeBase64(recipient.publicKey, 'base64url') },
    } });
    const transactions: Parameters<typeof answerAttemptTransaction>[2] = new Map();
    let enrollments = 0;
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname !== HOME_BROKER_ENTRIES_PATH_V1) {
                return (await answerAttemptTransaction(url, init, transactions)) ?? homes.request(input, init);
            }
            enrollments += 1;
            const submission = BrokerEntrySubmissionV1Schema.parse(await new Response(init?.body).json());
            expect(submission.entry).toMatchObject({ ref: { service }, authenticationModeId: modeId });
            if (!submission.sealedSecret) throw new Error('Expected Broker OAuth enrollment');
            const opened = await openXWingBoxV1WithPortableKem({ recipient, purpose: 'private-deployment-broker',
                context: createBrokerEntrySealContextV1(readBrokerEntryHeaderV1(submission.entry), keyId),
                envelope: decodeBase64(submission.sealedSecret.ciphertext, 'base64url') });
            if (!opened) throw new Error('Could not open fixture enrollment');
            const answerKey = decodeBase64(JSON.parse(new TextDecoder().decode(opened)).answerKey, 'base64url');
            opened.fill(0);
            try {
                const authorizationUrl = new URL('/authorize', authorizationOrigin);
                authorizationUrl.search = new URLSearchParams({ redirect_uri: callbackUrl,
                    state: BROKER_OAUTH_STATE_PLACEHOLDER_V1 }).toString();
                return Response.json(sealBrokerOAuthAnswerV1(answerKey, computeBrokerEntryDigestV1(submission.entry),
                    { status: 'awaitingOAuth', authorizationUrl: authorizationUrl.href }, size => new Uint8Array(size).fill(1)));
            } finally { answerKey.fill(0); }
        } });
    const account = await captureLazyActionAccountContext(serverId);
    const mode = {
        kind: 'oauthAuthorizationCode' as const, hostedAuthorizationOrigin: authorizationOrigin,
        begin: vi.fn(async () => { throw new Error('App-local OAuth started'); }),
        async complete() { throw new Error('App-local OAuth completed'); },
        async cancel() {},
    };
    const index = createPluginUiClientExecutableRegistrationIndex();
    const occurrenceId = 'broker-sign-in-fixture';
    const authority = { kind: 'account' as const, serverId: account.accountLifetime.scope.serverId, accountId, custodyId: occurrenceId };
    const hostAccountOrigin = { ...authority, sourceCustody: { kind: 'bundled_first_party' as const,
        packagedRuntime: { kind: 'source_declaration' as const, packageName: social ? '@happier-dev/plugins-social' : '@acme/hosted-auth' } } };
    const lazy = createLazyPluginUiExecutable({ pluginId: service.pluginId, contributes, target,
        isCurrent: () => account.accountLifetime.isCurrent(),
        async load() {
            if (social) return { ok: true, exported: social.activate };
            return { ok: true, exported: (api: import('@happier-dev/plugin-sdk').PluginAccountApi) => {
                api.connectedAccounts.register(service.localId, { authentication: { modes: { [modeId]: mode } } });
            } };
        } });
    const scope = index.createScope({ pluginId: service.pluginId, contributes, target, occurrenceId,
        executionOrigin: null, pluginVersion: '1.0.0', authority, accountLifetime: account.accountLifetime,
        lifecycle: { signal: new AbortController().signal, isCurrent: () => account.accountLifetime.isCurrent() },
        prepareRegistration: lazy.prepareRegistration });
    const disposeActivation = lazy.activate(scope.api);
    try {
        scope.commit();
        const selected = await resolvePluginUiAccountConnectedAccountRegistration({ descriptor: {
            id: service.localId, pluginId: service.pluginId, occurrenceId, definition, hostAccountOrigin,
        }, platform: target.platform, reader: index });
        if (!selected) throw new Error('Expected the App to select the registered Account runtime');
        const runtime = await createUiConnectedAccountAuthenticationRuntime({
            declaration: { service, occurrenceId, sourceCustody: { kind: 'host' }, descriptor: definition }, selected,
        });
        try {
            const start = await runtime.attempts.beginConnect({ service, modeId });
            const { attemptId } = start;
            if (!attemptId) throw new Error('Expected a sign-in attempt');
            if (social) {
                expect(start.status).toBe('configurationRequired');
                const control = await runtime.attempts.resolveConfigurationControlTarget({ attemptId });
                if (!control) throw new Error('Expected Social application configuration');
                const replacement = await runtime.configuration.replaceForControl({ ...control, expectedRevision: null,
                    values: { clientId: 'public-client' }, secretValues: { clientSecret: 'fixture-secret' } });
                if (replacement.status !== 'committed') throw new Error('Expected staged application configuration');
                await runtime.attempts.continueConnect({ attemptId, expectedConfigurationRevision: replacement.snapshot.revision });
            }
            const result = await runtime.attempts.read({ attemptId, waitForProviderStart: true });
            expect(enrollments, JSON.stringify(result)).toBe(1);
            expect(result).toMatchObject({ status: 'awaitingOAuth', callbackUrl: appCallbackUrl,
                authorizationUrl: expect.stringContaining(authorizationOrigin + '/authorize'),
                brokerEntryDigest: expect.any(String) });
            expect(mode.begin).not.toHaveBeenCalled();
        } finally { runtime.dispose(); }
    } finally {
        await scope.unwind();
        await disposeActivation();
        account.dispose();
        recipient.secretKey.fill(0);
    }
});

it.each(['plain', 'e2ee'] as const)('keeps the Broker entry in the existing protected credential record (%s)', async mode => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountCredentialPersistence } = await import('./connectedAccountCredentialPersistence');
    const { computeBrokerEntryDigestV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { parseQualifiedConnectedAccountCredentialPlaintextV1 }
        = await import('@happier-dev/protocol/connect/legacyConnectedServiceCompatibility');
    const accountId = `broker-${mode}`;
    const credentials = { token: createAccountTokenForTests(accountId),
        ...(mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(27), 'base64url') } : {}) };
    const serverUrl = `https://broker-${mode}.test`;
    const serverId = await homes.addHome({ name: 'Broker', serverUrl, accountId, credentials, accountEncryptionMode: mode });
    if (mode === 'e2ee') {
        const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    }
    const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'selected' };
    const digest = encodeBase64(new Uint8Array(32).fill(3), 'base64url');
    const entry = { v: 1 as const, homeId: 'home', brokerId: 'broker', accountId,
        entryId: '6a258628-a381-4d55-ab11-c52aa74c2177', entryVersion: 1, ref, authenticationModeId: 'oauth',
        destination: null, settings: {}, ownerSigningPublicKey: 'key', sealedSecretDigest: digest,
        completion: { stateDigest: digest, callbackUrl: 'https://broker.test/callback' } };
    const kept = { v: 1 as const, signedEntry: { entry, signature: 'signature' },
        entryDigest: computeBrokerEntryDigestV1(entry), completion: { accountId: 'provider-account', displayName: 'Provider name' } };
    let saved: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | undefined;
    connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials, configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            if (new URL(String(input)).pathname !== '/v4/connect/qualified/credential') return homes.request(input, init);
            if (init?.method !== 'POST') return Response.json(saved);
            const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init.body).json());
            expect(mutation.expectedCredentialRevision).toBeNull();
            expect(mutation.metadata).toEqual({ kind: 'oauth', scopes: [], secretLocation: 'broker' });
            saved = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: mutation.ref,
                authenticationModeId: mutation.authenticationModeId, revisionSemantics: 'revisioned',
                credentialRevision: 'csr_123456789ABCDEFGHJKMNPQRST', configurationRevision: null,
                content: mutation.content, metadata: mutation.metadata });
            return Response.json({ success: true, credentialRevision: saved.credentialRevision, configurationRevision: null });
        } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const persistence = createUiConnectedAccountCredentialPersistence(account);
        await persistence.writeBrokerCredential({ ref, expectedCredentialRevision: null, expectedConfigurationRevision: null, kept });
        expect(saved?.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
        if (mode === 'e2ee') expect(JSON.stringify(saved)).not.toContain('Provider name');
        expect(await persistence.readBrokerCredential(ref)).toEqual(kept);
        expect(() => parseQualifiedConnectedAccountCredentialPlaintextV1({
            ref, authenticationModeId: 'oauth', plaintext: kept, metadata: saved?.metadata,
        })).toThrow(expect.objectContaining({ code: 'connected_account_credential_secret_unavailable' }));
    } finally { account.dispose(); }
});
