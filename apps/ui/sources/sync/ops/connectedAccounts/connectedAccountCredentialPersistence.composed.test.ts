import { computeMachineInstallationKeyFingerprintV1, MachineInstallationBindingPayloadV1Schema } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { Children, createElement, type ReactElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { SessionUsageLimitWaitV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';
import { t } from '@/text';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

const originalPlatform = Platform.OS;

afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    vi.restoreAllMocks();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
});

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
                    health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: expect.any(Number) } });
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
        expect(saved?.health).toEqual({ v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: expect.any(Number) });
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


it.each([
    { mode: 'plain', renewable: false, scenario: 'plain connected Account' },
    { mode: 'e2ee', renewable: false, scenario: 'encrypted connected Account' },
    { mode: 'plain', renewable: true, scenario: 'paired computer whose plain Account signer is elsewhere' },
    { mode: 'e2ee', renewable: true, scenario: 'paired computer and reconnected renewable Account' },
] as const)('uses the starter’s closed Broker answer for a $scenario', async ({ mode, renewable }) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountBroker } = await import('./connectedAccountBroker');
    const { createUiConnectedAccountCredentialPersistence } = await import('./connectedAccountCredentialPersistence');
    const { approveTerminalPairing } = await import('@/auth/terminal/approveTerminalPairing');
    const { buildEstablishedHomeTransportDescriptor } = await import('@/auth/enrollment/homeEnrollmentTransport');
    const appConfig = await import('@/sync/runtime/appConfig');
    const { tagMachineInstallationPairingCandidateV1, MachineInstallationBindingV1Schema } =
        await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const { deriveEd25519KeyPair } = await import('@happier-dev/protocol/crypto/ed25519');
    const { signAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { BrokerPermissionEnrollmentV1Schema, computeBrokerPermissionDigestV1, createBrokerPermissionDelegateContextV1,
        createBrokerPermissionWithdrawalReceiptSigningInputV1, createBrokerPermissionWithdrawalSigningInputV1,
        HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, SignedBrokerPermissionWithdrawalV1Schema } =
        await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { BrokerEntrySubmissionV1Schema, computeBrokerEntryDigestV1, createBrokerEntrySealContextV1,
        HOME_BROKER_ENTRIES_PATH_V1, readBrokerEntryHeaderV1, verifyBrokerOwnerSignatureV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const {
        ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1, SignedPlainBrokerSigningNominationV1Schema, verifyPlainBrokerSigningNominationV1,
    } = await import('@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1');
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
    if (mode === 'plain' && renewable) {
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse({
            features: { encryption: { plaintextStorage: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: homeId } },
        });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
    }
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
    let nominatedKey: string | undefined;
    let activationCount = 0;
    let saved: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | undefined;
    let writes = 0;
    const pairingSecret = new Uint8Array(32).fill(91);
    const terminalPublicKey = new Uint8Array(32).fill(67);
    const installationId = 'installed-full-computer';
    const machineId = 'machine-paired-by-app';
    const installationMlDsa65PublicKey = installationKeyPairFixture(new Uint8Array(32).fill(56)).publicKey;
    const candidate = tagMachineInstallationPairingCandidateV1({ terminalPublicKey, pairingSecret,
        candidate: { v: 1, machineId, installationId, installationMlDsa65Pk: encodeBase64(installationMlDsa65PublicKey, 'base64url'),
            installationXWingPk: pin.wrappingKey.publicKey, supportsAccountSigningKeyPin: true } });
    let machinePaired = false;
    let pairedBinding: ReturnType<typeof MachineInstallationBindingV1Schema.parse> | undefined;
    const permissions = new Map<string, ReturnType<typeof BrokerPermissionEnrollmentV1Schema.parse>>();
    const withdrawn: string[] = [];
    const missingPermissions: string[] = [];
    const hiddenPermissions = new Set<string>();
    let brokerAvailable = true;
    let cloudAllowed = false;
    const cloudResourceId = '93a8fd64-ae33-4a2d-b95d-818a96995aa0';
    const { SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretUpdateInputV1Schema } =
        await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
    const { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } =
        await import('@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1');
    const consent = { service: 'always_on', purpose: 'cloud_session' } as const;
    const cloudContent = { v: 3 as const, name: 'Codex Cloud', kind: 'token' as const,
        source: { kind: 'qualified-connected-account' as const, ref: {
            service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'selected-broker-connection',
        } }, hostedWorkerConsents: [consent] };
    let removed = false;
    const request = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true,
                installationBindingCandidate: candidate });
            if (path === '/v1/auth/response') {
                const response = await new Response(init?.body).json();
                if (mode === 'e2ee') pairedBinding = MachineInstallationBindingV1Schema.parse(response.installationBinding);
                else expect(response.installationBinding).toBeUndefined();
                machinePaired = true;
                return Response.json({ success: true, ...(pairedBinding ? { installationBinding: 'stored' } : {}), machineId });
            }
            if (path === '/v1/account/profile' && saved) return Response.json({ id: accountId, connectedAccountsV4: [{
                ref: saved.ref, credentialRevision: saved.credentialRevision, authenticationModeId: saved.authenticationModeId,
                configurationReady: true, configurationRevision: null, revisionSemantics: 'revisioned', status: 'connected',
                kind: 'oauth', secretLocation: 'broker', scopes: [],
            }] });
            const machine = machinePaired && { id: machineId, installationId, managedMachineRef: null,
                metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, active: false, accessClass: 'full',
                access: { custodian: { accountId, displayName: 'Test' }, role: 'manage', resourceMode: mode, accessState: 'ready' },
                installationMlDsa65PublicKey: encodeBase64(installationMlDsa65PublicKey, 'base64url'), installationXWingPublicKey: candidate.installationXWingPk,
                installationBinding: pairedBinding, ...(removed ? { revokedAt: 1 } : {}) };
            if (path === '/v1/machines') return Response.json(machine ? [machine] : []);
            if (path === `/v1/machines/${machineId}` && machine) return Response.json({ machine });
            if (path === `/v1/machines/${machineId}/revoke`) {
                if (removed) return Response.json({ error: 'machine_revoked' }, { status: 410 });
                removed = true;
                return Response.json({});
            }
            if (path === '/v1/machines/read-batch') return Response.json({ results: machine ? [{ machineId, status: 'found', machine }] : [] });
            if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && (!init?.method || init.method === 'GET')) {
                return Response.json({ status: 'absent' });
            }
            if (path === HOME_BROKER_PERMISSIONS_PATH_V1) {
                const body = await new Response(init?.body).json();
                return Response.json({ ok: true, permissions: body.machinePermissions.map((payload: unknown) => {
                    const enrollment = BrokerPermissionEnrollmentV1Schema.parse(payload);
                    const permissionId = enrollment.permission.permissionId;
                    permissions.set(permissionId, enrollment);
                    return { permissionId, permissionDigest: computeBrokerPermissionDigestV1(enrollment.permission) };
                }) }, { status: 201 });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1[SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1]) {
                return Response.json({ resources: cloudAllowed ? [{ resourceId: cloudResourceId, revision: 1,
                    source: 'qualified_connected_account', displayName: 'Codex Cloud' }] : [] });
            }
            if (path === '/v1/account/saved-secrets/resources/materials') {
                return Response.json({ resources: [{ resourceId: cloudResourceId, encryptionMode: 'plain',
                    recipientEnvelope: null, storedContent: { t: 'plain', v: cloudContent },
                    entry: { ref: `happier:shared-secret:v1:${cloudResourceId}`, source: 'shared_resource', relationship: 'owner',
                        ownerAccountId: accountId, name: cloudContent.name, kind: 'token', encryptionMode: 'plain', revision: 1,
                        materialStatus: 'ready', capabilities: { use: true, reveal: true, rename: true, rotate: true,
                            manageAccess: true, delete: true } } }] });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']) {
                const mutation = SharedSavedSecretUpdateInputV1Schema.parse(await new Response(init?.body).json());
                expect(mutation).toMatchObject({ resourceId: cloudResourceId, expectedRevision: 1 });
                expect(mutation.storedContent).not.toMatchObject({ v: { hostedWorkerConsents: [consent] } });
                cloudAllowed = false;
                return Response.json({ resourceId: cloudResourceId, revision: 2 });
            }
            if (path === HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1) {
                if (!brokerAvailable) return Response.json({ ok: false, errorCode: 'broker_operation_unavailable',
                    error: 'broker_operation_unavailable' }, { status: 503 });
                const signed = SignedBrokerPermissionWithdrawalV1Schema.parse(await new Response(init?.body).json());
                const { permissionId, permissionDigest } = signed.request;
                const enrollment = permissions.get(permissionId);
                if (!enrollment || hiddenPermissions.has(permissionId)) {
                    missingPermissions.push(permissionId);
                    return Response.json({ ok: false, error: 'broker_permission_not_found',
                        errorCode: 'broker_permission_not_found' }, { status: 404 });
                }
                if (permissionDigest !== computeBrokerPermissionDigestV1(enrollment.permission)
                    || !await verifyBrokerOwnerSignatureV1(enrollment.permission.withdrawalPublicKey, signed.signature,
                        createBrokerPermissionWithdrawalSigningInputV1(signed.request))) return new Response(null, { status: 403 });
                const { sealedDelegateDigest: _delegateDigest, ...permissionHeader } = enrollment.permission;
                const delegate = await openXWingBoxV1WithPortableKem({ recipient, purpose: 'private-deployment-broker',
                    context: createBrokerPermissionDelegateContextV1(permissionHeader, keyId),
                    envelope: decodeBase64(enrollment.sealedDelegate.ciphertext, 'base64url') });
                if (!delegate) throw new Error('Unopenable test permission');
                const seed = decodeBase64(JSON.parse(new TextDecoder().decode(delegate)).receiptSeed, 'base64url');
                delegate.fill(0);
                try {
                    const receipt = { v: 1 as const, homeId, brokerId: pin.brokerId, permissionId,
                        permissionDigest, state: 'withdrawn' as const };
                    const signature = await signAccountMlDsa65(createBrokerPermissionWithdrawalReceiptSigningInputV1(receipt),
                        seed, size => new Uint8Array(size).fill(13));
                    withdrawn.push(permissionId);
                    return Response.json({ ...receipt, receiptSignature: encodeBase64(signature, 'base64url') });
                } finally { seed.fill(0); }
            }
            if (path === ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1) {
                expect(init?.method).toBe('PUT');
                expect(new Headers(init?.headers).get('authorization') === `Bearer ${credentials.token}`).toBe(true);
                const nomination = SignedPlainBrokerSigningNominationV1Schema.parse(await new Response(init?.body).json());
                expect(nomination.statement).toMatchObject({ homeId, accountId, expectedPriorSigningPublicKey: null });
                expect(await verifyPlainBrokerSigningNominationV1(nomination)).toBe(true);
                nominatedKey = nomination.statement.signingPublicKey;
                return new Response(null, { status: 204 });
            }
            if (path === HOME_BROKER_ENTRIES_PATH_V1) {
                const submission = BrokerEntrySubmissionV1Schema.parse(await new Response(init?.body).json());
                const digest = computeBrokerEntryDigestV1(submission.entry);
                if (submission.sealedSecret) {
                    expect(nominatedKey !== undefined).toBe(mode === 'plain');
                    if (mode === 'plain') expect(nominatedKey === readBrokerEntryHeaderV1(submission.entry).ownerSigningPublicKey).toBe(true);
                    const secret = await openXWingBoxV1WithPortableKem({ recipient, purpose: 'private-deployment-broker',
                        context: createBrokerEntrySealContextV1(readBrokerEntryHeaderV1(submission.entry), keyId),
                        envelope: decodeBase64(submission.sealedSecret.ciphertext, 'base64url') });
                    if (!secret) throw new Error('Unopenable test enrollment');
                    const material = JSON.parse(new TextDecoder().decode(secret));
                    secret.fill(0);
                    if (typeof material.answerKey !== 'string') {
                        expect(material.credentialValues).toEqual({ accessToken: 'reconnected-test-access', refreshToken: 'reconnected-test-refresh' });
                        return Response.json({ ok: true, entryDigest: digest }, { status: 201 });
                    }
                    answerKey?.fill(0);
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
            if (path === '/v4/connect/qualified/credential/health' && saved) {
                const patch = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(await new Response(init?.body).json());
                expect(patch.expectedCredentialRevision).toEqual(saved.credentialRevision);
                saved = { ...saved, health: patch.health };
                return Response.json({ success: true, credentialRevision: saved.credentialRevision, configurationRevision: null });
            }
            if (path === '/v4/connect/qualified/credential') {
                if (init?.method !== 'POST') return saved ? Response.json(saved) : Response.json({ error: 'connect_credential_not_found' }, { status: 404 });
                const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init.body).json());
                expect(mutation.expectedCredentialRevision).toEqual(saved?.credentialRevision ?? null);
                const credentialRevision = `csr_${++writes}23456789ABCDEFGHJKMNPQRST`;
                saved = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: mutation.ref,
                    authenticationModeId: mutation.authenticationModeId, revisionSemantics: 'revisioned', credentialRevision,
                    configurationRevision: null, content: mutation.content, metadata: mutation.metadata });
                return Response.json({ success: true, credentialRevision, configurationRevision: null });
            }
            return homes.request(input, init);
    };
    vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: pin });
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary, request });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        expect(createUiConnectedAccountBroker(account, undefined, { ...pin, homeId: 'another-home' })).toBeNull();
        const broker = createUiConnectedAccountBroker(account, undefined, pin);
        if (!broker) throw new Error('Installed Broker unavailable');
        const ref = { service: renewable
            ? { pluginId: 'happier.agent.codex', localId: 'openai-codex' }
            : { pluginId: 'happier.social', localId: 'x' }, accountId: 'selected-broker-connection' };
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
        if (!renewable) return;
        const descriptor = buildEstablishedHomeTransportDescriptor({ canonicalServerUrl: serverUrl, homeServerIdentityId: homeId });
        if (!descriptor) throw new Error('Invalid test Home');
        function pairingRequest(path: string, init?: RequestInit): Promise<Response>;
        function pairingRequest<T>(path: string, init: RequestInit | undefined, options: unknown,
            consume: (response: Response) => Promise<T>): Promise<T>;
        async function pairingRequest<T>(path: string, init?: RequestInit, _options?: unknown,
            consume?: (response: Response) => Promise<T>) {
            const response = await request(new URL(path, serverUrl), init);
            return consume ? consume(response) : response;
        }
        const issuedAt = Date.now();
        await expect(approveTerminalPairing({ target: { descriptor, canonicalServerUrl: serverUrl,
            endpointUrl: serverUrl, homeServerIdentityId: homeId, runtimeOrigin: serverUrl,
            authenticatedCredentialDestination: null, carrier: 'https', close: async () => {},
            createRequest: () => pairingRequest },
            requesterPublicKey: terminalPublicKey, targetCredentials: credentials, supportsTokenOnly: true,
            pairingContext: { secret: pairingSecret, createdAtMs: issuedAt, expiresAtMs: issuedAt + 60_000 },
        })).resolves.toBe('approved');

        const persistence = createUiConnectedAccountCredentialPersistence(account);
        // A permission counts for the key it names: the same key keeps it, another key of the same computer replaces it.
        const pairedComputer = MachineInstallationBindingPayloadV1Schema.parse({ v: 1, homeId, accountId, machineId, installationId,
            installationMlDsa65Pk: candidate.installationMlDsa65Pk, installationXWingPk: candidate.installationXWingPk });
        const paired = await persistence.readBrokerCredentialSnapshot(ref);
        if (!paired) throw new Error('Pairing did not keep the account');
        const keptAtPairing = await persistence.openBrokerCredential(paired);
        await broker.computerPermissions.paired(pairedComputer);
        expect((await persistence.readBrokerCredential(ref))?.machinePermissions).toEqual(keptAtPairing.machinePermissions);
        await persistence.writeBrokerCredential({ ref, metadata: paired.metadata, expectedCredentialRevision: paired.credentialRevision,
            expectedConfigurationRevision: paired.configurationRevision, kept: { ...keptAtPairing, machinePermissions:
                keptAtPairing.machinePermissions?.map(permission => ({ ...permission, installationKeyFingerprint: 'A'.repeat(43) })) } });
        await broker.computerPermissions.paired(pairedComputer);

        const first = await persistence.readBrokerCredential(ref);
        const pinned = first?.machinePermissions?.[0];
        if (!pinned || !saved) throw new Error('Pairing did not persist its permission');
        const { permission: original } = pinned;
        expect(original.permissionId).not.toBe(keptAtPairing.machinePermissions?.[0]?.permission.permissionId);
        const enrollment = permissions.get(original.permissionId);
        expect(first?.machinePermissions).toEqual([{ installationId, permission: original,
            installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installationMlDsa65PublicKey),
            receiptPublicKey: enrollment?.permission.receiptPublicKey }]);
        expect(enrollment?.permission).toMatchObject({
            subject: { kind: 'machine', binding: { homeId, accountId, machineId, installationId } },
            entries: [{ entryDigest: attempt.entryDigest }],
        });

        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { machineRevokeWithProviderCleanup } = await import('@/sync/ops/machineAccount');
        const scope = getActiveServerAccountScope();
        if (mode === 'plain') {
            const { plainInstalledBrokerSignerKey } = await import('@/sync/ops/actions/plainInstalledBrokerSigner');
            const { removeDeviceLocalStorageString } = await import('@/auth/storage/deviceLocalStorage');
            await removeDeviceLocalStorageString(await plainInstalledBrokerSignerKey(homeId, accountId));
            await expect(machineRevokeWithProviderCleanup(machineId, scope)).resolves.toMatchObject({
                machineRevoked: true, providerCleanup: 'pending', permissionWithdrawalError: 'broker_signer_unavailable',
            });
            expect(removed).toBe(true);
            expect(withdrawn).toEqual([]);
            return;
        }

        brokerAvailable = false;
        await expect(broker.computerPermissions.allowExisting(ref)).rejects.toThrow('broker_operation_unavailable');
        expect(await persistence.readBrokerCredential(ref)).toEqual(first);
        brokerAvailable = true;

        // The Home claims the permission is absent while it still exists at the Broker.
        hiddenPermissions.add(original.permissionId);
        await broker.computerPermissions.allowExisting(ref);
        expect(missingPermissions).toEqual([original.permissionId]);
        const repaired = await persistence.readBrokerCredential(ref);
        expect(permissions.has(original.permissionId)).toBe(true);
        expect(repaired?.machinePermissions).toHaveLength(2);
        expect(repaired?.machinePermissions?.[1]).toEqual(first?.machinePermissions?.[0]);
        const repairedId = repaired?.machinePermissions?.[0]?.permission.permissionId;
        if (!repairedId) throw new Error('Allow did not keep the new permission');
        expect(repairedId).not.toBe(original.permissionId);
        expect(permissions.get(repairedId)?.permission.entries).toEqual([{ entryDigest: attempt.entryDigest }]);
        hiddenPermissions.delete(original.permissionId);
        await broker.computerPermissions.allowExisting(ref);
        expect(withdrawn.toSorted()).toEqual([repairedId, original.permissionId].sort());
        expect((await persistence.readBrokerCredential(ref))?.machinePermissions).toEqual([
            expect.objectContaining({ installationId, permission: expect.objectContaining({
                permissionId: expect.not.stringMatching(repairedId),
            }) }),
        ]);
        withdrawn.length = 0;
        if (!saved) throw new Error('Allow did not update the recorded revision');

        const reconnect = await broker.begin({ ref, modeId: 'oauth', authorizeOrigin: 'https://x.com',
            settings: { clientId: 'test-client' }, secrets: { clientSecret: 'test-secret' },
            expectedCredentialRevision: saved.credentialRevision, expectedConfigurationRevision: null });
        try {
            await expect(reconnect.complete(formatBrokerOAuthAppReturnV1(appCallbackUrl, reconnect.entryDigest, returnValue))).resolves.toEqual(ref);
        } finally { reconnect.close(); }
        const renewed = await persistence.readBrokerCredential(ref);
        const replacement = renewed?.machinePermissions?.[0]?.permission;
        if (!replacement) throw new Error('Reconnect did not grant the offline computer a replacement permission');
        expect(replacement.permissionId).not.toBe(original.permissionId);
        expect(permissions.get(replacement.permissionId)?.permission.entries).toEqual([{ entryDigest: reconnect.entryDigest }]);

        const { useHomeCloudConsent } = await import('@/components/settings/connectedServices/account/useHomeCloudConsent');
        const { renderHook } = await import('@/dev/testkit');
        const { act } = await import('react-test-renderer');
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        cloudAllowed = true;
        const hook = await renderHook(() => useHomeCloudConsent(scope, ref, 'settings'));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().canWithdraw).toBe(true));
            hiddenPermissions.add(replacement.permissionId);
            await act(async () => { await hook.getCurrent().change('withdraw'); });
            expect.soft(cloudAllowed).toBe(false);
            expect.soft(hook.getCurrent().canWithdraw).toBe(false);
            expect.soft(alert).toHaveBeenCalled();
            expect(withdrawn).toEqual([]);
            expect((await persistence.readBrokerCredential(ref))?.machinePermissions).toEqual(renewed?.machinePermissions);
        } finally {
            await hook.unmount();
            hiddenPermissions.delete(replacement.permissionId);
        }
        await broker.computerPermissions.end(ref);
        expect(withdrawn).toEqual([replacement.permissionId]);
        expect(await persistence.readBrokerCredential(ref)).toHaveProperty('machinePermissions', []);

        if (!saved) throw new Error('Reconnect did not commit its selection');
        await expect(broker.settleReconnect({ ...ref, intent: 'reconnect', authenticationModeId: 'oauth',
            credentialKind: 'oauth', expectedCredentialRevision: saved.credentialRevision,
            expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'test-attempt-configuration',
            sourceCustody: { kind: 'host' }, stagedCredentials: { accessToken: 'reconnected-test-access', refreshToken: 'reconnected-test-refresh' },
            displayName: 'Reconnected provider', scopes: [],
        }, async () => ({ settings: {}, secrets: {} }))).resolves.toEqual({ status: 'connected', account: ref });
        const imported = await persistence.readBrokerCredential(ref);
        const current = imported?.machinePermissions?.[0]?.permission;
        if (!imported || !current) throw new Error('Native reconnect did not keep its exact Broker entry and permission');
        expect(current.permissionId).not.toBe(replacement.permissionId);
        expect(permissions.get(current.permissionId)?.permission.entries).toEqual([{ entryDigest: imported.entryDigest }]);

        brokerAvailable = false;
        await expect(machineRevokeWithProviderCleanup(machineId, scope)).resolves.toMatchObject({
            error: 'provider_cleanup_pending', machineRevoked: true, providerCleanup: 'pending',
            permissionWithdrawalError: 'broker_operation_unavailable',
        });
        expect(removed).toBe(true);
        expect(withdrawn).toEqual([replacement.permissionId]);
        expect((await persistence.readBrokerCredential(ref))?.machinePermissions?.[0]?.permission).toEqual(current);

        brokerAvailable = true;
        hiddenPermissions.add(current.permissionId);
        await expect(machineRevokeWithProviderCleanup(machineId, scope)).resolves.toMatchObject({
            error: 'provider_cleanup_pending', machineRevoked: true, providerCleanup: 'pending',
            permissionWithdrawalError: 'broker_permission_not_found',
        });
        expect(permissions.has(current.permissionId)).toBe(true);
        expect(withdrawn).toEqual([replacement.permissionId]);
        expect((await persistence.readBrokerCredential(ref))?.machinePermissions?.[0]?.permission).toEqual(current);

        hiddenPermissions.delete(current.permissionId);
        await expect(machineRevokeWithProviderCleanup(machineId, scope)).resolves.toEqual({
            ok: true, machineAlreadyRevoked: true, providerCleanup: 'not_needed',
        });
        expect(withdrawn).toEqual([replacement.permissionId, current.permissionId]);
        expect(await persistence.readBrokerCredential(ref)).toHaveProperty('machinePermissions', []);
    } finally { account.dispose(); answerKey?.fill(0); recipient.secretKey.fill(0); }
});


it.each(['Social', 'non-Social'] as const)('starts Broker sign-in after the App registers the %s plugin', async plugin => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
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
    const serverUrl = 'https://api.happier.dev';
    const typedSecret = 'fixture-client-secret';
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
    let homeReceivedTypedSecret = false;
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
            const url = new URL(String(input));
            if ((await new Response(init?.body).text()).includes(typedSecret)) homeReceivedTypedSecret = true;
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
            const material = JSON.parse(new TextDecoder().decode(opened));
            const answerKey = decodeBase64(material.answerKey, 'base64url');
            opened.fill(0);
            try {
                if (social) expect(material.configurationValues).toEqual({ clientSecret: typedSecret });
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
                    values: { clientId: 'public-client' }, secretValues: { clientSecret: typedSecret } });
                if (replacement.status !== 'committed') throw new Error('Expected staged application configuration');
                await runtime.attempts.continueConnect({ attemptId, expectedConfigurationRevision: replacement.snapshot.revision });
            }
            const result = await runtime.attempts.read({ attemptId, waitForProviderStart: true });
            expect(enrollments, JSON.stringify(result)).toBe(1);
            expect(result).toMatchObject({ status: 'awaitingOAuth', callbackUrl: appCallbackUrl,
                authorizationUrl: expect.stringContaining(authorizationOrigin + '/authorize'),
                brokerEntryDigest: expect.any(String) });
            expect(mode.begin).not.toHaveBeenCalled();
            expect(homeReceivedTypedSecret).toBe(false);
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

it('stores public enrollment and uses Broker recovery only for an explicit recipient Share', async () => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { prepareInstalledBrokerOAuthEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
    const { createUiConnectedAccountBroker } = await import('./connectedAccountBroker');
    const { createUiConnectedAccountCredentialPersistence } = await import('./connectedAccountCredentialPersistence');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { BrokerPermissionEnrollmentV1Schema, computeBrokerPermissionDigestV1, HOME_BROKER_PERMISSIONS_PATH_V1 } =
        await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { TeamCredentialDirectMaterialUpsertRequestV1Schema, teamCredentialDirectMaterialPathV1 } =
        await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
    const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { createAccountKvHttpFixture } = await import('@/dev/testkit/fixtures/accountKvHttpFixture');
    const kv = createAccountKvHttpFixture();
    const { openTeamCredentialShareRecord } = await import('@/sync/ops/teams/teamCredentialShareRecord');
    const homeId = 'srv_team-share-home';
    const serverUrl = 'https://share-home.test';
    const accountId = 'team-sharer';
    const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(new Uint8Array(32).fill(27), 'base64url') };
    const serverId = await homes.addHome({ name: 'Broker', serverUrl, accountId, credentials, accountEncryptionMode: 'e2ee', serverIdentityId: homeId });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(42));
    const wrappingKey = { keyId: 'fixture-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') };
    const brokerId = 'installed-broker';
    const ref = { service: { pluginId: 'acme.hosted-auth', localId: 'directory' }, accountId: 'connected-account' };
    const teamId = 'team-1';
    const source = { v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
        credentialIncarnation: 'credential-instance', providerPurpose: { consumer: { pluginId: 'test.models', localId: 'test-models' }, purpose: 'model-inference' } } as const;
    const resourceId = '690f5a85-72f6-4ba1-ac4c-aaa1a2820498';
    const failedResourceId = '18ca7fdb-ed85-4be6-b914-b38fd042eb2b';
    const materialPath = teamCredentialDirectMaterialPathV1({ teamId, resourceId });
    const sourceVersion = 'csr_123456789ABCDEFGHJKMNPQRST';
    const sourceMemberKey = 'source-member';
    const memberSigningKey = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(new Uint8Array(32).fill(57))), 'base64url');
    const expectedRecipient = { accountId: 'team-member', signingPublicKey: memberSigningKey, recipientMode: 'e2ee',
        fingerprint: 'published-member-pin', previous: null, storedSourceVersion: null };
    let saved: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | undefined;
    let enrollment: ReturnType<typeof BrokerPermissionEnrollmentV1Schema.parse> | undefined;
    let stored: unknown;
    let puts = 0;
    let offered = false;
    let failedShare = false;
    let permissionRequests = 0;
    let preparationReads = 0;
    const latestPermissions = new Map<string, Readonly<{
        permission: ReturnType<typeof BrokerPermissionEnrollmentV1Schema.parse>['permission'];
        permissionId: string;
        permissionDigest: string;
    }>>();
    let awaiting: readonly (typeof expectedRecipient)[] = [];
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v4/connect/qualified/credential') {
                if (init?.method !== 'POST') return Response.json(saved);
                const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init.body).json());
                saved = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: mutation.ref,
                    authenticationModeId: mutation.authenticationModeId, revisionSemantics: 'revisioned',
                    credentialRevision: sourceVersion, configurationRevision: null, content: mutation.content, metadata: mutation.metadata });
                return Response.json({ success: true, credentialRevision: sourceVersion, configurationRevision: null });
            }
            if (url.pathname.startsWith('/v1/kv')) return kv.handleFetch(input, init);
            if (url.pathname === HOME_BROKER_PERMISSIONS_PATH_V1 && init?.method === 'POST') {
                const request = await new Response(init.body).json();
                const batch = Array.isArray(request.permissions) ? request.permissions : [request];
                permissionRequests += 1;
                const results = batch.map((submitted: unknown) => {
                    enrollment = BrokerPermissionEnrollmentV1Schema.parse(submitted);
                    const subject = enrollment.permission.subject;
                    const latest = subject.kind === 'person' ? latestPermissions.get(subject.accountId) : undefined;
                    if (latest && !enrollment.permission.replaces
                        && latest.permission.subject.kind === 'person'
                        && latest.permission.subject.signingPublicKey !== subject.signingPublicKey) {
                        const errorCode = 'broker_signer_unavailable';
                        return { status: 403, body: { ok: false, error: errorCode, errorCode,
                            details: { previousPermission: { permissionId: latest.permissionId, permissionDigest: latest.permissionDigest } } } };
                    }
                    const permissionId = enrollment.permission.permissionId;
                    const permissionDigest = computeBrokerPermissionDigestV1(enrollment.permission);
                    if (subject.kind === 'person') latestPermissions.set(subject.accountId,
                        { permission: enrollment.permission, permissionId, permissionDigest });
                    return { status: 201, body: { ok: true, permissionId: enrollment.permission.permissionId,
                        permissionDigest } };
                });
                return Array.isArray(request.permissions) ? Response.json({ ok: true, results })
                    : Response.json(results[0]!.body, { status: results[0]!.status });
            }
            if (init?.method === 'POST' && url.pathname === (await import('@happier-dev/protocol/actions/homeDomainActionFamily')).homeDomainActionTransportV1('teams.credentials.list').path) {
                expect(await new Response(init.body).json()).toMatchObject({ scope: 'custodian', projection: 'broker-permissions' });
                return Response.json({ resources: [], brokerPermissionSources: offered ? [
                    ...(failedShare ? [{ id: failedResourceId, teamId, source }] : []),
                    { id: resourceId, teamId, source },
                ] : [], nextCursor: null,
                    viewer: { manageCredentials: false, offerOwnCredential: true } });
            }
            if (url.pathname.includes(failedResourceId)) {
                return Response.json({ error: 'broker_unavailable' }, { status: 503 });
            }
            if (url.pathname === materialPath && url.searchParams.get('view') === 'broker-permission-preparation') {
                preparationReads += 1;
                return Response.json({ resourceRevision: 17, sourceVersion, sourceMemberKey, recipients: awaiting, nextCursor: null });
            }
            if (url.pathname === materialPath && init?.method === 'PUT') {
                const { items } = TeamCredentialDirectMaterialUpsertRequestV1Schema.parse(await new Response(init.body).json());
                stored = items;
                puts += 1;
                return Response.json({ results: [{ status: 'stored', recipientAccountId: expectedRecipient.accountId, sourceVersion, sourceMemberKey }] });
            }
            return homes.request(input, init);
        } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const selected = await prepareInstalledBrokerOAuthEntry({
            homeId, accountId, credentials, isCurrent: () => account.accountLifetime.isCurrent(), encryptionMode: 'e2ee',
        }, { brokerId, wrappingKey, callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
            authorizeOrigin: 'https://provider.test', configurationValues: {}, entry: {
            ref, entryId: 'b6fce6ec-9a9b-437a-83e4-8f7976610b34', entryVersion: 1, authenticationModeId: 'oauth',
            destination: null, settings: {},
        } });
        if (!selected) throw new Error('Expected the App to sign the entry');
        selected.close();
        const persistence = createUiConnectedAccountCredentialPersistence(account);
        await persistence.writeBrokerCredential({ ref, expectedCredentialRevision: null, expectedConfigurationRevision: null, kept: {
            v: 1, entryDigest: selected.entryDigest, signedEntry: { entry: selected.enrollment.entry, signature: selected.enrollment.signature },
            completion: { accountId: 'provider-account', displayName: 'Provider name' },
        } });
        const broker = createUiConnectedAccountBroker(account, undefined, { v: 1, brokerId, homeId, homeOrigin: serverUrl,
            appCallbackUrl: 'https://app.test/oauth/connected-account/callback', callbackUrl: 'https://broker.test/v1/broker/oauth/callback', proofLifetimeMs: 55_000, wrappingKey });
        if (!broker) throw new Error('Expected a Broker bound to the captured Home');
        await expect(broker.share({ source, teamId, resourceId })).rejects.toMatchObject({ errorCode: 'share_again_required' });
        expect(puts).toBe(0);
        offered = true;
        awaiting = [expectedRecipient];
        await broker.reconcilePermissions();
        expect.soft(enrollment).toBeUndefined();
        expect.soft(puts).toBe(0);
        const host = await openTeamCredentialShareRecord(account);
        if (host.mode !== 'e2ee') throw new Error('Expected the App to open its encrypted share record');
        const { executeTeamCredentialShareAction } = await import('@happier-dev/protocol/actions/executor/teamCredentialShare');
        const record = (everyone: boolean, recordedId = resourceId) => executeTeamCredentialShareAction({
            kind: 'create', openRecord: async () => host, readResource: async () => { throw new Error('Unexpected read'); },
            input: {
                teamId, resourceId: recordedId, source, brokerPlacement: null,
                displayName: 'Shared credential',
                deliveryPolicy: { preferredAllowedModes: ['brokered'] },
                sessionUsePolicy: 'personal_allowed',
                allMembersAllowedRoutes: everyone ? ['brokered'] : null,
                requestPolicy: null, usageLimits: [],
                groupGrants: [], memberGrants: everyone ? [] : [{ teamMembershipId: 'number-one', allowedRoutes: ['brokered'] }],
            },
            callHome: async () => ({ id: recordedId }),
        });
        expect(await record(false)).toEqual({ id: resourceId });
        const forgedAccountId = 'another-new-recipient';
        awaiting = [{ ...expectedRecipient, accountId: forgedAccountId }];
        await broker.reconcilePermissions();
        await broker.share({ source, teamId, resourceId, selectedAccountIds: [expectedRecipient.accountId] });
        expect.soft(enrollment).toBeUndefined();
        expect.soft(puts).toBe(0);
        await host.store.remove(resourceId);
        expect(await record(true)).toEqual({ id: resourceId });
        expect(await record(true)).toEqual({ id: resourceId });
        expect(await record(true, failedResourceId)).toEqual({ id: failedResourceId });
        failedShare = true;
        awaiting = [expectedRecipient];
        await expect(broker.reconcilePermissions()).rejects.toMatchObject({ errorCode: 'broker_unavailable' });
        failedShare = false;
        expect(enrollment?.permission.subject).toEqual({ kind: 'person', teamId, resourceId,
            accountId: expectedRecipient.accountId, signingPublicKey: memberSigningKey, rule: 'entry_hosted_operations' });
        expect(enrollment?.permission.entries).toEqual([{ entryDigest: selected.entryDigest }]);
        expect(stored).toEqual([{
            recipientAccountId: expectedRecipient.accountId, recipientMode: 'e2ee', sourceMemberKey, sourceVersion,
            recipientContentPublicKeyFingerprint: expectedRecipient.fingerprint, expectedResourceRevision: 17,
            expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null,
            stored: { t: 'broker_permission', permission: enrollment?.permission, signature: enrollment?.signature },
        }]);
        if (!enrollment) throw new Error('Expected the first recipient enrollment');
        const initialPermission = { t: 'broker_permission' as const, permission: enrollment.permission, signature: enrollment.signature };
        awaiting = [
            { ...expectedRecipient, storedSourceVersion: 'old-source-version', previous: initialPermission },
            { ...expectedRecipient, accountId: 'unchanged-source-member', storedSourceVersion: sourceVersion,
                previous: initialPermission },
        ];
        await broker.reconcilePermissions();
        expect(puts).toBe(2);
        expect(stored).toMatchObject([{ recipientAccountId: expectedRecipient.accountId, expectedStoredSourceVersion: 'old-source-version' }]);
        const latestPermission = { permissionId: enrollment.permission.permissionId,
            permissionDigest: computeBrokerPermissionDigestV1(enrollment.permission) };
        const changedMemberSigningKey = encodeBase64(
            await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(new Uint8Array(32).fill(58))), 'base64url',
        );
        awaiting = [{ ...expectedRecipient, signingPublicKey: changedMemberSigningKey,
            storedSourceVersion: 'changed-source-version', previous: initialPermission }];
        await broker.reconcilePermissions();
        expect(enrollment?.permission.replaces).toBeUndefined();
        expect(puts).toBe(2);
        awaiting = [{ ...expectedRecipient, signingPublicKey: changedMemberSigningKey },
            { ...expectedRecipient, accountId: 'another-new-recipient' }];
        await broker.share({ source, teamId, resourceId, shareAgainForAccountId: expectedRecipient.accountId });
        expect(enrollment?.permission.replaces).toEqual(latestPermission);
        expect(puts).toBe(3);
        expect(await executeTeamCredentialShareAction({
            kind: 'delete', input: { resourceId, expectedRevision: 17 }, openRecord: async () => host,
            readResource: async () => { throw new Error('Unexpected read'); }, callHome: async () => ({ ok: true }),
        })).toEqual({ ok: true });
        await broker.reconcilePermissions();
        expect(puts).toBe(3);

        expect(await record(false)).toEqual({ id: resourceId });
        for (const members of [2, 20]) {
            awaiting = Array.from({ length: members }, (_, index) => ({ ...expectedRecipient, accountId: `new-member-${index}` }));
            const before = { preparationReads, permissionRequests, puts };
            await broker.share({ source, teamId, resourceId, selectedAccountIds: awaiting.map(member => member.accountId) });
            expect.soft({ preparationReads: preparationReads - before.preparationReads,
                permissionRequests: permissionRequests - before.permissionRequests, puts: puts - before.puts })
                .toEqual({ preparationReads: 1, permissionRequests: 1, puts: 1 });
            expect(stored).toHaveLength(members);
        }
    } finally { account.dispose(); recipient.secretKey.fill(0); }
});

it.each(['e2ee', 'plain'] as const)('uses the exact Team credential through the installed Action host (%s)', async mode => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { createUiConnectedAccountActionServices } = await import('./connectedAccountActionServices');
    const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
    const { prepareInstalledBrokerPermission } = await import('@/sync/ops/actions/actionBrokerSchedulePermission');
    const { enrollPlainInstalledBrokerSigningSeed, plainInstalledBrokerSignerKey } = await import('@/sync/ops/actions/plainInstalledBrokerSigner');
    const { removeDeviceLocalStorageString } = await import('@/auth/storage/deviceLocalStorage');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { openXWingBoxV1WithPortableKem } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
    const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
    const { sealBrokerAnswerV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
    const { ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1, SignedPlainBrokerSigningNominationV1Schema, verifyPlainBrokerSigningNominationV1 } =
        await import('@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1');
    const { HOME_BROKER_JOBS_PATH_V1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { BROKER_PERSON_JOB_ANSWER_KIND_V1, BrokerPersonJobInputV1Schema, BrokerPersonJobV1Schema, createBrokerPersonInputContextV1 } =
        await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { teamCredentialDirectMaterialPathV1 } = await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
    const { getRandomBytes } = await import('@/platform/cryptoRandom');
    const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/social/src/manifest');
    const { SOCIAL_ACTIONS, SOCIAL_PURPOSE } = await import('@happier-dev/plugins-social/action-ids');
    const appConfig = await import('@/sync/runtime/appConfig');
    const homeId = `srv_team-use-${mode}`;
    const serverUrl = `https://team-use-${mode}.test`;
    const brokerId = 'installed-team-use';
    const memberId = `member-${mode}`;
    const memberSecret = new Uint8Array(32).fill(61);
    const ownerSecret = new Uint8Array(32).fill(62);
    const credentials = { token: createAccountTokenForTests(memberId),
        ...(mode === 'e2ee' ? { secret: encodeBase64(memberSecret, 'base64url') } : {}) };
    const serverId = await homes.addHome({ name: 'Team Use', serverUrl, accountId: memberId, credentials,
        accountEncryptionMode: mode, serverIdentityId: homeId });
    if (mode === 'e2ee') {
        const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    }
    const manifestResult = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!manifestResult.ok) throw new Error(JSON.stringify(manifestResult.diagnostics));
    const { manifest } = manifestResult;
    const actionId = formatQualifiedPluginActionId({ pluginId: manifest.id, localId: SOCIAL_ACTIONS.publish });
    const ref = { service: { pluginId: manifest.id, localId: 'bluesky' }, accountId: 'the-owner-shared-this' };
    const sameServicePrivate = { service: ref.service, accountId: 'my-private-account' };
    const teamId = 'team-shared';
    const resourceId = 'a6bd955b-5e86-444e-86a8-07e94500e9cd';
    const materialPath = teamCredentialDirectMaterialPathV1({ teamId, resourceId });
    const wrapping = await createXWingDraft11Recipient(new Uint8Array(32).fill(63));
    const wrappingKey = { keyId: 'use-test', publicKey: encodeBase64(wrapping.publicKey, 'base64url') };
    vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: { v: 1, brokerId, homeId, homeOrigin: serverUrl,
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback', callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
        proofLifetimeMs: 55_000, wrappingKey } });
    const plainKey = mode === 'plain' ? await plainInstalledBrokerSignerKey(homeId, memberId) : undefined;
    const memberSigningSeed = plainKey ? await enrollPlainInstalledBrokerSigningSeed(plainKey) : deriveAccountSigningSeedV2(memberSecret);
    const owner = { homeId, accountId: 'owner', encryptionMode: 'e2ee' as const, isCurrent: () => true,
        credentials: { token: createAccountTokenForTests('owner'), secret: encodeBase64(ownerSecret, 'base64url') } };
    const entry = await prepareInstalledBrokerEntry(owner, {
        brokerId, wrappingKey, entry: { entryId: '36edfc38-6e91-400c-aa1e-1d48967724d6', entryVersion: 1, ref,
            authenticationModeId: 'token', destination: null, settings: {} },
        secret: { credentialValues: { apiKey: 'chosen-connection' }, configurationValues: {} },
    });
    if (!entry) throw new Error('Expected the owner entry');
    const permission = await prepareInstalledBrokerPermission(owner, { brokerId, wrappingKey, entries: [entry],
        subject: { kind: 'person', teamId, resourceId, accountId: memberId,
            signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(memberSigningSeed), 'base64url') },
    });
    memberSigningSeed.fill(0);
    if (!permission) throw new Error('Expected the member permission');
    let memberPermission = permission;
    const ownerSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(ownerSecret)), 'base64url');
    let active = true;
    let privateReads = 0;
    let presses = 0;
    let candidate = encodeBase64(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(77)), 'base64url');
    const directoryRequests: string[] = [];
    let candidateChanged = mode === 'plain';
    const operationId = 'c3bc4e9d-8282-4830-aabf-fdc92e4cfcdd';
    const sessionId = '91d318d8-cfd6-4016-a036-b9e13d5bba0d';
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId: memberId, credentials,
        configureSocket: configureConnectedServerSocketBoundary, request: async (target, init) => {
            const url = new URL(String(target));
            if (url.pathname === materialPath && url.searchParams.get('view') === 'broker-permission') {
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                const { permission: shared, signature } = memberPermission.enrollment;
                return active ? Response.json({ account: ref, ownerSigningPublicKey, stored: { t: 'broker_permission', permission: shared, signature } })
                    : Response.json({ error: 'resource_not_found' }, { status: 404 });
            }
            if (url.pathname === ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1) {
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                directoryRequests.push(init?.method ?? 'GET');
                if (init?.method !== 'PUT') return Response.json({ signingPublicKey: candidate });
                const nomination = SignedPlainBrokerSigningNominationV1Schema.parse(await new Response(init.body).json());
                expect(nomination.statement).toMatchObject({ homeId, accountId: memberId, expectedPriorSigningPublicKey: candidate });
                expect(await verifyPlainBrokerSigningNominationV1(nomination)).toBe(true);
                if (candidateChanged) {
                    candidateChanged = false;
                    candidate = encodeBase64(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(78)), 'base64url');
                    return Response.json({ error: 'plain_broker_signer_changed' }, { status: 409 });
                }
                candidate = nomination.statement.signingPublicKey;
                return new Response(null, { status: 204 });
            }
            if (url.pathname === HOME_BROKER_JOBS_PATH_V1) {
                presses += 1;
                const job = BrokerPersonJobV1Schema.parse(await new Response(init?.body).json());
                expect(job).toMatchObject({ teamId, resourceId, permission: memberPermission.ref,
                    press: { request: { operationId, requester: { accountId: memberId, sessionId }, entries: [{ entryDigest: entry.entryDigest }] } } });
                const box = await openXWingBoxV1WithPortableKem({
                    envelope: decodeBase64(job.sealedInput.ciphertext, 'base64url'), recipient: wrapping,
                    purpose: 'private-deployment-broker', context: createBrokerPersonInputContextV1(job.press.request, wrappingKey.keyId),
                });
                if (!box) throw new Error('Expected the exact member input');
                const opened = BrokerPersonJobInputV1Schema.parse(JSON.parse(new TextDecoder().decode(box)));
                expect(opened.input).toEqual({ text: 'member input' });
                return Response.json({ ok: true, futureReceiptField: true, result: { sealedAnswer: sealBrokerAnswerV1(
                    decodeBase64(opened.answerKey, 'base64url'), operationId, BROKER_PERSON_JOB_ANSWER_KIND_V1,
                    { posted: ref.accountId }, getRandomBytes,
                ) } });
            }
            if (url.pathname.startsWith('/v4/connect/qualified')) {
                privateReads += 1;
                return Response.json({ ref: sameServicePrivate, displayName: 'Private account' });
            }
            return homes.request(target, init);
        } });
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the installed member Account');
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: manifest.id, version: manifest.version }, normalizedManifest: manifest,
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }],
        } });
        const installed = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(manifest.id);
        if (installed.kind !== 'available') throw new Error(JSON.stringify(installed));
        const invocation = { pluginId: manifest.id, actionId: SOCIAL_ACTIONS.publish,
            actionInput: { account: { teamId, selection: { source: 'team_resource', resourceId, deliveryMode: 'brokered' } } },
            occurrenceId: installed.custodyId, accountLifetime, sessionId, signal: new AbortController().signal,
            isCurrent: () => true, registerRawForRedaction: () => {} };
        const service = createUiConnectedAccountActionServices(invocation);
        const binding = await service.getBinding(SOCIAL_PURPOSE, { observation: true });
        expect(binding).toEqual({ purpose: SOCIAL_PURPOSE, account: ref, service: ref.service,
            target: { kind: 'account', displayName: '' }, secretLocation: 'broker' });
        const request = { account: ref, purpose: SOCIAL_PURPOSE, operationId, input: { text: 'member input' } };
        await expect(service.runBrokerOperation({ ...request, account: sameServicePrivate }))
            .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
        await expect(service.runBrokerOperation(request)).resolves.toEqual({ kind: 'broker', result: { posted: ref.accountId } });
        if (plainKey) {
            await removeDeviceLocalStorageString(plainKey);
            const refusal = { code: 'plain_broker_signer_on_another_device', details: { recoveryAction: 'use_this_device' } };
            await expect(service.runBrokerOperation(request)).rejects.toMatchObject(refusal);
            expect(directoryRequests).toEqual([]);
            const { useThisDeviceForPlainBrokerSigning } = await import('./connectedAccountBroker');
            await expect(useThisDeviceForPlainBrokerSigning(accountLifetime.scope))
                .rejects.toMatchObject({ errorCode: 'plain_broker_signer_changed' });
            expect(directoryRequests).toEqual(['GET', 'PUT']);
            await expect(useThisDeviceForPlainBrokerSigning(accountLifetime.scope)).resolves.toBeUndefined();
            expect(directoryRequests).toEqual(['GET', 'PUT', 'GET', 'PUT']);
            await expect(service.runBrokerOperation(request)).rejects.toMatchObject(refusal);
            await expect(useThisDeviceForPlainBrokerSigning(accountLifetime.scope)).resolves.toBeUndefined();
            expect(directoryRequests).toEqual(['GET', 'PUT', 'GET', 'PUT', 'GET']);

            // On the person's screen: the refusal offers this device, the owner shares again, and the same button goes through.
            candidate = encodeBase64(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(79)), 'base64url');
            const { renderScreen } = await import('@/dev/testkit');
            const { createActionInputForm } = await import('@/components/plugins/actions/actionInputForm');
            const { ActionInputFormModal } = await import('@/components/plugins/actions/ActionInputFormModal');
            const { projectPluginActionFailure } = await import('@/components/plugins/surfaces/actionFailure');
            const { readPresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
            const form = createActionInputForm({
                presentation: { title: 'Publish', description: null, inputHints: { fields: [] } },
                submit: () => service.runBrokerOperation(request).then(() => ({ ok: true }), projectPluginActionFailure),
            });
            const onClose = vi.fn();
            const setChrome = vi.fn();
            const screen = await renderScreen(createElement(ActionInputFormModal, { form, onClose, setChrome }));
            const publish = async () => {
                const buttons = Children.toArray(setChrome.mock.lastCall?.[0].footer.props.children) as ReactElement<{ testID?: string; onPress: () => void }>[];
                const submit = buttons.find(button => button.props.testID === 'plugin-contributed-action-form-submit');
                await act(async () => { submit?.props.onPress(); });
            };
            await publish();
            await vi.waitFor(() => expect(screen.findByTestId('plugin-contributed-action-form-recovery')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('errors.sharedAccountOtherDevice'));
            await screen.pressByTestIdAsync('plugin-contributed-action-form-recovery');
            await vi.waitFor(() => expect(readPresentationNotice()?.message).toBe(t('teams.credentials.share.askAgain')));
            expect(onClose).not.toHaveBeenCalled();
            const sharedAgain = await prepareInstalledBrokerPermission(owner, { brokerId, wrappingKey, entries: [entry],
                subject: { kind: 'person', teamId, resourceId, accountId: memberId, signingPublicKey: candidate } });
            if (!sharedAgain) throw new Error('Expected the account to be shared again');
            memberPermission = sharedAgain;
            await publish();
            await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        }
        active = false;
        await expect(service.getBinding(SOCIAL_PURPOSE)).resolves.toBeNull();
        await expect(service.resolveSelection(SOCIAL_PURPOSE)).rejects.toMatchObject({ code: 'plugin_connected_account_binding_unavailable' });
        await expect(service.runBrokerOperation(request)).rejects.toMatchObject({ code: 'plugin_connected_account_binding_unavailable' });
        expect(privateReads).toBe(0);
        expect(presses).toBe(mode === 'plain' ? 2 : 1);
    } finally {
        if (plainKey) await removeDeviceLocalStorageString(plainKey);
        wrapping.secretKey.fill(0);
    }
});

it('refuses a shared Machine account pick while an interrupted message waits at a usage limit', async () => {
    const { preparePickedSessionConnectedAccount } = await import('./renewLentConnectedAccounts');
    const { SESSION_USAGE_LIMIT_WAITS_PATH_V1 } = await import('@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery');
    const accountId = 'usage-limit-session-owner';
    const credentials = { token: createAccountTokenForTests(accountId) };
    const serverUrl = 'https://usage-limit-session-owner.test';
    const sessionId = 'usage-limit-session';
    const serverId = await homes.addHome({ name: 'Session Home', serverUrl, accountId, credentials, accountEncryptionMode: 'plain' });
    const waiting = { sessionId, intentRevision: 7, status: 'armed', dueAtMs: 42 } as const;
    let wait: SessionUsageLimitWaitV1 = { ...waiting };
    const writes: string[] = [];
    async function request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        const url = new URL(String(input));
        if (url.pathname.startsWith('/v1/machines')) return Response.json([]);
        if (url.pathname === SESSION_USAGE_LIMIT_WAITS_PATH_V1 && init?.method === 'GET') {
            expect(url.searchParams.get('sessionId')).toBe(sessionId);
            expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + credentials.token);
            return Response.json({ waits: [wait], nextCursor: null });
        }
        if (init?.method && init.method !== 'GET' && url.pathname.includes('session')) writes.push(url.pathname);
        if (url.pathname.endsWith('/machine-secret-grants/lent')) return Response.json({ lent: null });
        return homes.request(input, init);
    }
    connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request,
        configureSocket: configureConnectedServerSocketBoundary });
    const session = { scope: { serverId, accountId }, sessionId, encryptionMode: 'plain' as const };
    const pick = { machineId: 'other-persons-machine', ref: { service: { pluginId: 'acme.cloud', localId: 'api' }, accountId: 'alternative' } };
    await expect(preparePickedSessionConnectedAccount({ ...session, pick })).resolves.toMatchObject({
        ok: false, errorCode: 'session_connected_account_new_session_required', effectAttempted: false,
    });
    expect(writes).toEqual([]);
    expect(wait).toEqual(waiting);
    await expect(preparePickedSessionConnectedAccount(session)).resolves.toMatchObject({
        ok: false, errorCode: 'session_connected_account_new_session_required', effectAttempted: false,
    });
    expect(writes).toEqual([]);
    expect(wait).toEqual(waiting);

    wait = { ...waiting, intentRevision: 8, status: 'cleared', dueAtMs: null };
    await expect(preparePickedSessionConnectedAccount({ ...session, pick })).resolves.toMatchObject({
        ok: false, errorCode: 'target_unavailable', effectAttempted: false,
    });
    expect(writes).toEqual([]);
    await expect(preparePickedSessionConnectedAccount(session)).resolves.toBeUndefined();
    wait = { ...waiting, intentRevision: 9, dueAtMs: null };
    await expect(preparePickedSessionConnectedAccount(session)).resolves.toBeUndefined();
});
