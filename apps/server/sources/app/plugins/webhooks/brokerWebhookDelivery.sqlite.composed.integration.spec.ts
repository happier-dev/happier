import { prepareInstalledBrokerPersonPermissions, prepareInstalledBrokerPersonPress, signInstalledBrokerPermissionWithdrawal }
    from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';
import { enrollInstalledBrokerWebhookVerifier, withdrawInstalledBrokerWebhookVerifier } from '../../../../../ui/sources/sync/api/plugins/webhooks/brokerVerifier';
import { plainInstalledBrokerSignerKey } from '../../../../../ui/sources/sync/ops/actions/plainInstalledBrokerSigner';
import { writeDeviceLocalStorageString } from '../../../../../ui/sources/auth/storage/deviceLocalStorage';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import {
    BROKER_BUILD_LOG_READ_PATH_V1, BrokerBuildLogReadSuccessV1Schema,
    BROKER_PERMISSIONS_PATH_V1,
    BROKER_WITHDRAW_PERMISSION_PATH_V1,
    BrokerEventPermissionV1Schema,
    BrokerEventWorkflowTriggerV1Schema,
    HOME_BROKER_PERMISSIONS_PATH_V1,
    HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
    computeBrokerPermissionDelegateDigestV1,
    computeBrokerPermissionDigestV1,
    createBrokerPermissionDelegateContextV1,
    createBrokerPermissionSigningInputV1,
    createBrokerPermissionWithdrawalSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { GITHUB_APP_BROKER_MODE_V1, GITHUB_APP_BROKER_SERVICE_V1 } from '@happier-dev/protocol/identity/githubApps';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { renderPrismaCompatibleSqliteDatabaseUrl } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { Pool } from 'pg';
import { SignedBrokerEntryV1Schema } from '@happier-dev/protocol/broker/brokerEntryV1';
import {
    BROKER_ENTRIES_PATH_V1,
    BROKER_JOBS_PATH_V1,
    BROKER_WITHDRAW_ENTRY_PATH_V1,
    HOME_BROKER_ENTRIES_PATH_V1,
    createBrokerEntrySealContextV1,
    computeBrokerEntryDigestV1,
    computeBrokerSealedSecretDigestV1,
    createBrokerEntrySigningInputV1,
    createBrokerWithdrawalSealContextV1,
    createBrokerWithdrawalSigningInputV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BrokerWebhookEventResultV1Schema,
    BrokerWebhookVerificationResultV1Schema,
    BrokerWebhookEventSubmissionV1Schema,
    PRIVATE_WEBHOOK_VERIFICATION_PATH_V1,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { completeHomeWebhookEventEnrollment } from './privateWebhookCredential';
import { registerPluginWebhookEndpointRoutes } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes';
import { PluginWebhookActionHttpPathsV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { sealBrokerEntrySecret } from '@/app/deployments/privateBroker/privateBrokerEntrySecret';
import { signStandardWebhookV1 } from './verifiers/catalog';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db, initDbSqlite, shutdownDbClient } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPluginWebhookDeliveryIdentityDigestV1 } from "./deliveryIdentity";
import { rotatePluginWebhookCredentialV1 } from "./credentialStore";
import { seedCurrentTarget, SERVER_IDENTITY_ID } from './deliveryStore.testkit';

vi.mock('@react-native-async-storage/async-storage', () => {
    const stored = new Map<string, string>();
    return { default: {
        getItem: async (key: string) => stored.get(key) ?? null,
        setItem: async (key: string, value: string) => { stored.set(key, value); },
        removeItem: async (key: string) => { stored.delete(key); },
    } };
});

vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});

vi.mock('expo-secure-store', () => {
    const stored = new Map<string, string>();
    return {
        getItemAsync: async (key: string) => stored.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { stored.set(key, value); },
        deleteItemAsync: async (key: string) => { stored.delete(key); },
    };
});

async function createWebhookEnrollmentAccount(home: ReturnType<typeof createAuthenticatedTestApp>,
    scope: Readonly<{ homeId: string; accountId: string; brokerId: string }>,
    key: { keyId: string; publicKey: Uint8Array }, signer: Uint8Array) {
    await writeDeviceLocalStorageString(await plainInstalledBrokerSignerKey(scope.homeId, scope.accountId),
        encodeBase64(signer, 'base64url'));
    const token = await createAccountTokenForTests(scope.accountId, { kind: 'account', authority: 'present_user' });
    return {
        authority: async () => ({ ...scope, isCurrent: () => true, encryptionMode: 'plain' as const, credentials: { token } }),
        pin: { brokerId: scope.brokerId, proofLifetimeMs: 60_000,
            wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') } },
        async post(url: string, payload: unknown) {
            const response = await home.inject({ method: 'POST', url, payload: JSON.stringify(payload),
                headers: { 'x-test-user-id': scope.accountId, 'content-type': 'application/json' } });
            expect(response.statusCode, response.body).toBe(201);
            return response.json();
        },
    };
}

describe("Broker webhook delivery through the App and Home", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-webhook-broker-delivery-",
            initAuth: true,
            initEncrypt: true,
            sqliteConnectionLimit: 2,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it.each([
        { name: 'ignores pushes to both branches when enrollment fails after a branch edit', variant: 'edited' },
        { name: 'deploys a signed push once and keeps its verifier working after either restore', variant: 'single' },
        { name: 'accepts a signed push and returns the later workflow trigger after a deployment entry is refused', variant: 'withdrawn' },
        { name: 'admits another deployment before returning a store failure and only invokes the missing deployment on retry', variant: 'transient' },
        { name: 'returns healthy shared GitHub admissions with a retry response and ignores a withdrawn sibling key', variant: 'shared' },
    ])('$name', async ({ variant }) => {
        const { account, route, endpoint } = await seedCurrentTarget();
        const origin = 'https://private-broker.test';
        const submitToken = randomBytes(32).toString('base64url');
        const signer = randomBytes(32);
        const providerToken = 'push-deploy-provider-secret';
        const sha = 'b'.repeat(40);
        const lostPushSha = 'd'.repeat(40);
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'private-webhook-key', publicKey, privateKey };
        const scope = { v: 1 as const, homeId: SERVER_IDENTITY_ID, brokerId: 'private-broker', accountId: account.id };
        const started = Promise.withResolvers<void>();
        const canComplete = Promise.withResolvers<void>();
        let loseResponseFor: string | undefined;
        let providerStatus: 'READY' | 'UNRECOGNIZED' = 'READY';
        const fetchProvider = vi.fn<typeof fetch>(async (url, init) => {
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${providerToken}`);
            const { pathname, searchParams } = new URL(String(url));
            if (pathname === '/v7/deployments') {
                expect(init?.method).toBe('GET');
                expect(searchParams.get('meta-happierDeploymentOperationId')).toBe(loseResponseFor);
                expect(searchParams.get('projectId')).toBe('prj_exact');
                expect(searchParams.get('teamId')).toBe('team_exact');
                return Response.json({ pagination: { next: null }, deployments: [{
                    uid: 'dpl_exact', projectId: 'prj_exact', meta: { happierDeploymentOperationId: loseResponseFor },
                }] });
            }
            if (pathname === '/v13/deployments' || pathname === '/v13/deployments/dpl_exact') {
                if (pathname === '/v13/deployments/dpl_exact') {
                    expect(init?.method).toBe('GET');
                } else {
                    expect(init?.method).toBe('POST');
                    const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
                    expect(body).toMatchObject({
                        project: 'prj_exact', gitSource: { repoId: '123', sha: loseResponseFor ? lostPushSha : sha },
                    });
                    started.resolve();
                    await canComplete.promise;
                    if (loseResponseFor) {
                        expect(body.meta?.happierDeploymentOperationId).toBe(loseResponseFor);
                        throw new TypeError('Connection lost after Vercel created the push deployment');
                    }
                }
                return Response.json({ id: 'dpl_exact', projectId: 'prj_exact', name: 'backend',
                    target: 'production', readyState: providerStatus, aliasAssigned: providerStatus === 'READY', alias: ['backend.vercel.app'] });
            }
            if (pathname === '/v3/deployments/dpl_exact/events') {
                return Response.json([{ type: 'stdout', text: `Push build output: ${providerToken}` }]);
            }
            if (pathname === '/v9/projects/prj_exact') return Response.json({ id: 'prj_exact', accountId: 'team_exact',
                name: 'backend', link: { type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' },
                targets: { production: { id: 'dpl_exact', aliasAssigned: true } } });
            expect(pathname).toBe('/v1/integrations/search-repo');
            return Response.json({ repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'backend' }] });
        });
        const storage = await createBrokerTestDatabase();
        const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: scope.brokerId, key,
            proofLifetimeMs: 60_000, submissionTokens: [{ homeId: scope.homeId, token: submitToken }],
            fetchProvider, resolveProviderAddresses: async () => ['93.184.215.14'] });
        const home = createAuthenticatedTestApp();
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
        const env = { ...process.env, HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1' };
        let brokerResponseBody = '';
        let restored: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
        let restoredBroker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
        let refusePermissionEnrollment = false;
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            expect(url.origin).toBe(origin);
            expect(String(init?.body)).not.toContain(providerToken);
            if (refusePermissionEnrollment && url.pathname === BROKER_PERMISSIONS_PATH_V1) {
                return new Response(null, { status: 503 });
            }
            const response = await (restoredBroker ?? broker).app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            brokerResponseBody = response.body;
            return new Response(response.body, { status: response.statusCode });
        });
        try {
            registerHomeBrokerRoutes(home);
            registerPluginWebhookIngressRoute(home, { env });
            const endpointPin = { routeId: route.id, endpointId: endpoint.id, endpointRevision: endpoint.revision };
            const ownerSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signer), 'base64url');
            const sign = async (input: Uint8Array) => encodeBase64(await signAccountMlDsa65(input, signer, randomBytes), 'base64url');
            const homeSubmit = (url: string, payload: object) => home.inject({ method: 'POST', url, payload,
                headers: { 'x-test-user-id': account.id } });
            const brokerPost = (url: string, payload: object) => broker.app.inject({ method: 'POST', url, payload,
                headers: { authorization: `Bearer ${submitToken}` } });
            const writeBrokerEntry = async (header: Parameters<typeof createBrokerEntrySealContextV1>[0], value: Parameters<typeof sealBrokerEntrySecret>[2]) => {
                const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), value);
                const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
                const signedEntry = { entry, signature: await sign(createBrokerEntrySigningInputV1(entry)) };
                const written = await brokerPost(BROKER_ENTRIES_PATH_V1, { ...signedEntry, sealedSecret });
                expect(written.statusCode, written.body).toBe(201);
                return { entryDigest: computeBrokerEntryDigestV1(entry), signedEntry };
            };
            const { accountId: _accountId, ...permissionScope } = scope;
            const installationId = '456';
            const installed = variant === 'shared' ? await (async () => {
                const signingSecret = randomBytes(32).toString('base64url');
                const verifier = await writeBrokerEntry({ ...permissionScope, entryId: randomUUID(), entryVersion: 1,
                    owner: { kind: 'home' }, ownerSigningPublicKey, authenticationModeId: GITHUB_APP_BROKER_MODE_V1,
                    ref: { service: GITHUB_APP_BROKER_SERVICE_V1, accountId: randomUUID() },
                    destination: 'https://github.com', settings: { githubAppId: '123' },
                }, { credentialValues: { webhookSecret: signingSecret }, configurationValues: {} });
                return { ...verifier, signingSecret };
            })() : await enrollInstalledBrokerWebhookVerifier(await createWebhookEnrollmentAccount(home, scope, key, signer), {
                routeId: route.id, webhookEndpointId: endpoint.id, revision: endpoint.revision,
                contribution: { pluginId: endpoint.pluginId, localId: endpoint.webhookContributionId }, kind: 'github_hmac_sha256_v1',
            });
            const verifier = { entryDigest: installed.entryDigest };
            const { signingSecret: secret } = installed;
            const enrollCredential = async (resourceId: string) => {
                const header = { ...scope, entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                    ref: { savedSecret: resourceId, revision: 1 }, destination: null, ownerSigningPublicKey, settings: {} };
                const selected = await writeBrokerEntry(header, providerToken);
                return { header, entry: { entryDigest: selected.entryDigest }, selected };
            };
            const resourceId = randomUUID();
            const { header: credentialHeader, entry: credential } = await enrollCredential(resourceId);
            const withdrawCredential = async () => {
                const issuedAt = Date.now();
                const entryWithdrawalScope = { ...scope, entryId: credentialHeader.entryId, entryVersion: credentialHeader.entryVersion,
                    entryDigest: credential.entryDigest, savedSecret: credentialHeader.ref, issuedAt, expiresAt: issuedAt + 60_000 };
                const answerKey = await sealBrokerEntrySecret(key, createBrokerWithdrawalSealContextV1(entryWithdrawalScope, key.keyId),
                    encodeBase64(randomBytes(32), 'base64url'));
                const request = { ...entryWithdrawalScope, answerKey };
                const withdrawn = await brokerPost(BROKER_WITHDRAW_ENTRY_PATH_V1, {
                    request, signature: await sign(createBrokerWithdrawalSigningInputV1(request)),
                });
                expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            };
            const now = Date.now();
            const target = {
                target: 'happier.deploy.vercel/vercel', environmentId: randomUUID(), environmentRevision: 1,
                targetLinkId: randomUUID(), targetLinkRevision: 1,
                source: { id: randomUUID(), revision: 1 },
                repositoryId: '123', claim: {
                    sourceMethod: 'gitIntegration', credentialPrincipal: {
                        kind: 'account', accountId: account.id,
                        purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                        target: { kind: 'hosted', hostedCredential: { resourceId, resourceRevision: 1 } },
                    },
                    providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
                    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                    repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' } },
                    preparedNative: { projectName: 'backend', gitSource: { type: 'github', repoId: '123' }, gitBranch: 'main' },
                },
            };
            const automation = variant === 'edited' ? await db.automation.create({ data: {
                accountId: account.id, enabled: true, name: 'Push deployment', templateCiphertext: '{}', templateVersion: 1,
            } }) : undefined;
            const savedTrigger = automation ? await db.automationTrigger.create({ data: {
                automationId: automation.id, enabled: true, kind: 'pluginEvent',
                eventPluginId: endpoint.pluginId, eventLocalId: endpoint.webhookContributionId,
                sourceSelectorId: 'source-selector', sourceContractVersion: 1, observationTransport: 'checkpointedPull',
                definitionEnvelope: '{}',
            } }) : undefined;
            const enrollDeployment = async (deploymentTarget: typeof target, pin = credential, replacement?: {
                revision: number; ref: string; replaces: { permissionId: string; permissionDigest: string };
            }) => {
                const receiptSeed = randomBytes(32);
                const header = { ...permissionScope, permissionId: randomUUID(), ownerAccountId: account.id,
                    ...(replacement ? { replaces: replacement.replaces } : {}),
                    subject: { kind: 'event' as const, requester: { accountId: account.id, sessionId: null }, verifierEntryDigest: verifier.entryDigest,
                        endpoint: endpointPin, events: ['push'], filter: { ref: replacement?.ref ?? 'refs/heads/main' },
                        ...(automation && savedTrigger ? { trigger: { automationId: automation.id, triggerId: savedTrigger.id,
                            triggerRevision: replacement?.revision ?? savedTrigger.revision, automationTemplateVersion: automation.templateVersion } } : {}),
                        ...(variant === 'shared' ? { githubInstallationId: installationId,
                            trigger: { automationId: randomUUID(), triggerId: randomUUID(), triggerRevision: 1 } } : {}) },
                    entries: variant === 'shared' ? [pin] : [verifier, pin].sort((a, b) => a.entryDigest < b.entryDigest ? -1 : 1),
                    actions: [{ actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, rule: { kind: 'event' as const,
                        targetDigest: computeActionInputApprovalDigestV1(DEPLOYMENT_DEPLOY_ACTION_ID_V1, deploymentTarget) } }],
                    issuedAt: now, startsAt: now, endsAt: now + 60_000, withdrawalPublicKey: ownerSigningPublicKey,
                    receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
                };
                const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, key.keyId),
                    { receiptSeed: encodeBase64(receiptSeed, 'base64url'), target: deploymentTarget });
                const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
                BrokerEventPermissionV1Schema.parse(permission);
                const payload = { permission, signature: await sign(createBrokerPermissionSigningInputV1(permission)), sealedDelegate };
                const armed = variant === 'shared' ? await brokerPost(BROKER_PERMISSIONS_PATH_V1, payload)
                    : await homeSubmit(HOME_BROKER_PERMISSIONS_PATH_V1, payload);
                expect(armed.statusCode, armed.body).toBe(replacement ? 409 : 201);
                return { header, permission, armed };
            };
            const { header, permission, armed } = await enrollDeployment(target);
            const send = (payload: object, deliveryId = randomUUID(), event = 'issues') => {
                const body = JSON.stringify(payload);
                return home.inject({ method: 'POST', url: `/v1/plugins/webhooks/${route.opaqueRouteId}`, payload: body,
                    headers: { 'content-type': 'application/json', 'x-github-delivery': deliveryId, 'x-github-event': event,
                        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } });
            };
            const push = { repository: { id: 123, full_name: 'example/backend', pushed_at: Math.ceil(now / 1000) }, ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha };
            if (variant === 'withdrawn') {
                const automation = await db.automation.create({ data: {
                    accountId: account.id, enabled: true, name: 'Push workflow', templateCiphertext: '{}',
                } });
                const savedTrigger = await db.automationTrigger.create({ data: {
                    automationId: automation.id, enabled: true, kind: 'pluginEvent',
                    eventPluginId: endpoint.pluginId, eventLocalId: endpoint.webhookContributionId,
                    sourceSelectorId: 'source-selector', sourceContractVersion: 1, observationTransport: 'checkpointedPull',
                    definitionEnvelope: '{}',
                } });
                const trigger = BrokerEventWorkflowTriggerV1Schema.parse({
                    automationId: automation.id, triggerId: savedTrigger.id, triggerRevision: savedTrigger.revision,
                });
                const workflowReceiptSeed = randomBytes(32);
                const workflowHeader = { ...header, permissionId: randomUUID(), subject: { ...header.subject, trigger },
                    entries: [verifier], actions: [{ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, rule: { kind: 'event' as const,
                        targetDigest: computeActionInputApprovalDigestV1(WORKFLOW_RUN_START_ACTION_ID_V1, trigger) } }],
                    receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(workflowReceiptSeed), 'base64url'),
                };
                const workflowDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(workflowHeader, key.keyId),
                    { receiptSeed: encodeBase64(workflowReceiptSeed, 'base64url'), target: trigger });
                const workflowPermission = BrokerEventPermissionV1Schema.parse({
                    ...workflowHeader, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(workflowDelegate),
                });
                const workflowRef = { permissionId: workflowPermission.permissionId,
                    permissionDigest: computeBrokerPermissionDigestV1(workflowPermission) };
                // GitHub enrollment accepts deployment permissions only. Seed a mixed permission list at the storage boundary.
                await storage.database.query(`
                    INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                    VALUES ($1, 1, $2, $3, $4, $5)
                `, [`permission:${workflowRef.permissionId}`, { homeId: scope.homeId, brokerId: scope.brokerId, accountId: scope.accountId },
                    { kind: 'permission', permission: workflowPermission, digest: workflowRef.permissionDigest },
                    ownerSigningPublicKey, workflowDelegate]);
                const published = await completeHomeWebhookEventEnrollment({
                    permission: workflowPermission, signature: await sign(createBrokerPermissionSigningInputV1(workflowPermission)),
                    sealedDelegate: workflowDelegate,
                }, { status: 201, body: { ok: true, ...workflowRef } });
                expect(published.status).toBe(201);

                await withdrawCredential();

                relay.mockClear();
                const mixed = await send(push, randomUUID(), 'push');
                expect(relay).toHaveBeenCalledTimes(1);
                const event = BrokerWebhookEventSubmissionV1Schema.parse(JSON.parse(String(relay.mock.lastCall?.[1]?.body)));
                expect(event.eventPermissions).toEqual([
                    { permissionId: permission.permissionId, permissionDigest: armed.json<{ permissionDigest: string }>().permissionDigest },
                    workflowRef,
                ]);
                expect(mixed.statusCode, mixed.body).toBe(202);
                expect(BrokerWebhookEventResultV1Schema.parse(JSON.parse(brokerResponseBody)).workflowTriggers).toEqual([trigger]);
                expect(fetchProvider).not.toHaveBeenCalled();
                expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toEqual([]);
                return;
            }

            const evidence = (payload: object) => {
                const body = JSON.stringify(payload);
                return { rawBodyBase64: Buffer.from(body).toString('base64'),
                    headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } };
            };
            if (variant !== 'shared') {
                const verificationOnly = await brokerPost(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, {
                    ...scope, endpoint: endpointPin, verifierEntryDigest: verifier.entryDigest, ...evidence(push),
                });
                expect(verificationOnly.statusCode, verificationOnly.body).toBe(200);
                expect(fetchProvider).not.toHaveBeenCalled();
            }
            if (savedTrigger) {
                canComplete.resolve();
                // Start at the persisted result of a branch edit. The Home still has the previous permission.
                const edited = await db.automationTrigger.update({
                    where: { id: savedTrigger.id }, data: { revision: { increment: 1 } },
                });
                refusePermissionEnrollment = true;
                const newRef = 'refs/heads/release';
                await enrollDeployment(target, credential, { revision: edited.revision, ref: newRef,
                    replaces: { permissionId: permission.permissionId,
                        permissionDigest: armed.json<{ permissionDigest: string }>().permissionDigest } });
                const responses = [];
                for (const ref of [push.ref, newRef]) {
                    responses.push(await send({ ...push, ref }, randomUUID(), 'push'));
                }
                expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(0);
                expect(fetchProvider).not.toHaveBeenCalled();
                expect(responses.map(response => response.statusCode)).toEqual([202, 202]);
                return;
            }

            // Fail the real Broker insert once. Postgres sequences advance even when the insert rolls back.
            await storage.database.exec(`
                CREATE SEQUENCE push_admission_attempt;
                CREATE FUNCTION reject_first_push_admission() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF nextval('push_admission_attempt') = 1 THEN
                        RAISE EXCEPTION 'Push admission temporarily unavailable';
                    END IF;
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER reject_first_push_admission BEFORE INSERT ON broker_operation
                    FOR EACH ROW EXECUTE FUNCTION reject_first_push_admission();
            `);
            if (variant === 'shared') {
                const secondResourceId = randomUUID();
                const { entry, selected } = await enrollCredential(secondResourceId);
                const teamId = randomUUID();
                const teamCredentialResourceId = randomUUID();
                const secondTarget = { ...target, environmentId: randomUUID(), targetLinkId: randomUUID(),
                    claim: { ...target.claim, credentialPrincipal: { ...target.claim.credentialPrincipal,
                        target: { kind: 'hosted', hostedCredential: {
                            resourceId: secondResourceId, resourceRevision: 1, teamCredentialResourceId,
                        } } } } };
                const second = await enrollDeployment(secondTarget, entry);
                const permissions = [armed, second.armed].map(response => response.json<{ permissionId: string; permissionDigest: string }>())
                    .map(({ permissionId, permissionDigest }) => ({ permissionId, permissionDigest }));
                const verifyShared = (commit: string, eventPermissions = permissions) => brokerPost(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, {
                    ...permissionScope, operator: 'github', entryDigest: verifier.entryDigest,
                    event: { accountId: account.id, endpoint: endpointPin, eventPermissions },
                    ...evidence({ ...push, after: commit, installation: { id: Number(installationId) } }),
                });
                const partial = await verifyShared(sha);
                expect(partial.statusCode, partial.body).toBe(503);
                const partialAdmissions = BrokerWebhookEventResultV1Schema.parse(partial.json()).hostedPush ?? [];
                expect(partialAdmissions).toEqual([expect.objectContaining({ environmentId: secondTarget.environmentId })]);
                const retry = await verifyShared(sha);
                expect(retry.statusCode, retry.body).toBe(200);
                const retriedAdmissions = BrokerWebhookEventResultV1Schema.parse(retry.json()).hostedPush;
                expect(retriedAdmissions).toEqual([
                    expect.objectContaining({ environmentId: target.environmentId }),
                    ...partialAdmissions,
                ]);
                expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(2);

                await withdrawCredential();
                const nextPush = await verifyShared('c'.repeat(40));
                expect(nextPush.statusCode, nextPush.body).toBe(200);
                expect(BrokerWebhookEventResultV1Schema.parse(nextPush.json()).hostedPush).toEqual([
                    expect.objectContaining({ environmentId: secondTarget.environmentId }),
                ]);
                expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(3);
                expect(fetchProvider).not.toHaveBeenCalled();

                const runPush = (operationId: string | undefined) => brokerPost(BROKER_JOBS_PATH_V1, { kind: 'deployment.push', operationId });
                const startedOperationId = partialAdmissions[0]?.operationId;
                const waitingOperationId = BrokerWebhookEventResultV1Schema.parse(nextPush.json()).hostedPush?.[0]?.operationId;
                canComplete.resolve();
                const deployed = await runPush(startedOperationId);
                expect(deployed.statusCode, deployed.body).toBe(200);
                if (!startedOperationId) throw new Error('Expected the retained push operation');
                const personalTarget = { ...target, environmentId: randomUUID(), targetLinkId: randomUUID(),
                    claim: { ...target.claim, credentialPrincipal: { ...target.claim.credentialPrincipal,
                        target: { kind: 'hosted', hostedCredential: { resourceId: secondResourceId, resourceRevision: 1 } },
                    } } };
                const personalPermission = await enrollDeployment(personalTarget, entry);
                const { permissionId, permissionDigest } = personalPermission.armed.json<{ permissionId: string; permissionDigest: string }>();
                const admittedPersonal = await verifyShared(sha, [{ permissionId, permissionDigest }]);
                expect(admittedPersonal.statusCode, admittedPersonal.body).toBe(200);
                const [personalDeployment] = BrokerWebhookEventResultV1Schema.parse(admittedPersonal.json()).hostedPush ?? [];
                if (!personalDeployment) throw new Error('Expected the retained personal push operation');
                expect(personalDeployment.environmentId).toBe(personalTarget.environmentId);
                const deployedPersonal = await runPush(personalDeployment.operationId);
                expect(deployedPersonal.statusCode, deployedPersonal.body).toBe(200);

                const member = await db.account.create({ data: { encryptionMode: 'plain' } });
                const memberSeed = randomBytes(32);
                try {
                    const ownerDevice = await createWebhookEnrollmentAccount(home, scope, key, signer);
                    const memberDevice = await createWebhookEnrollmentAccount(home, { ...scope, accountId: member.id }, key, memberSeed);
                    const [share] = (await prepareInstalledBrokerPersonPermissions(await ownerDevice.authority(),
                        { ...ownerDevice.pin, entries: [{ ...selected, signedEntry: SignedBrokerEntryV1Schema.parse(selected.signedEntry) }] }, [{ subject: { kind: 'person', teamId,
                            resourceId: teamCredentialResourceId, accountId: member.id,
                            savedSecret: { resourceId: secondResourceId, resourceRevision: 1,
                                name: { content: { t: 'plain', v: 'Push deployment credential' }, recipientEnvelope: null } },
                            signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(memberSeed), 'base64url'),
                        } }])) ?? [];
                    if (!share?.withdrawalSeed) throw new Error('Expected a signed Team Deploy permission');
                    const granted = await brokerPost(BROKER_PERMISSIONS_PATH_V1, share.enrollment);
                    expect(granted.statusCode, granted.body).toBe(201);
                    const selection = { serverId: SERVER_IDENTITY_ID, environmentId: secondTarget.environmentId,
                        deploymentId: startedOperationId, targetLinkId: secondTarget.targetLinkId, kind: 'build', tail: true };
                    const memberAuthority = await memberDevice.authority();
                    const prepareRead = (input: typeof selection) => prepareInstalledBrokerPersonPress(memberAuthority, {
                        enrollment: share.enrollment, ownerSigningPublicKey, wrappingKey: memberDevice.pin.wrappingKey,
                        actionId: DEPLOYMENT_LOGS_READ_ACTION_ID_V1, operationId: randomUUID(), sessionId: null,
                        input, expiresAt: Date.now() + memberDevice.pin.proofLifetimeMs,
                    });
                    const press = await prepareRead(selection);
                    if (!press) throw new Error('Expected the installed Team member’s signed log read');
                    try {
                        const read = () => brokerPost(BROKER_BUILD_LOG_READ_PATH_V1, { original: { operationId: startedOperationId },
                            reader: { kind: 'person', job: press.job }, selection });
                        const sealed = await read();
                        expect(sealed.statusCode, sealed.body).toBe(200);
                        expect(sealed.body).not.toContain('Push build output');
                        const { sealedAnswer } = BrokerBuildLogReadSuccessV1Schema.parse(sealed.json());
                        expect(press.openResult({ sealedAnswer })?.result).toMatchObject({
                            ok: true, logs: { page: { text: 'Push build output: [REDACTED]\n' } },
                        });
                        const personalSelection = { ...selection, environmentId: personalTarget.environmentId,
                            deploymentId: personalDeployment.operationId, targetLinkId: personalTarget.targetLinkId };
                        const personalPress = await prepareRead(personalSelection);
                        if (!personalPress) throw new Error('Expected a signed log read for the personal deployment');
                        try {
                            const callsBeforeRead = fetchProvider.mock.calls.length;
                            const rejected = await brokerPost(BROKER_BUILD_LOG_READ_PATH_V1, {
                                original: { operationId: personalDeployment.operationId },
                                reader: { kind: 'person', job: personalPress.job }, selection: personalSelection,
                            });
                            const providerEvents = fetchProvider.mock.calls.slice(callsBeforeRead)
                                .map(([url]) => new URL(String(url)).pathname)
                                .filter(path => path === '/v3/deployments/dpl_exact/events');
                            expect({ status: rejected.statusCode, result: rejected.json(), providerEvents }).toMatchObject({
                                status: 403, result: { ok: false, errorCode: 'broker_signer_unavailable' }, providerEvents: [],
                            });
                            expect(rejected.body).not.toContain('Push build output');
                        } finally { personalPress.close(); }

                        const withdrawal = await signInstalledBrokerPermissionWithdrawal({
                            ...permissionScope, ownerAccountId: account.id, ...share.ref,
                        }, share.withdrawalSeed);
                        if (!withdrawal) throw new Error('Expected a signed Team permission withdrawal');
                        const withdrawn = await brokerPost(BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal);
                        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                        const refused = await read();
                        expect(refused.statusCode, refused.body).toBe(403);
                        expect(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    } finally { press.close(); }
                } finally { memberSeed.fill(0); }
                const request = { ...permissionScope, ownerAccountId: account.id, permissionId: second.permission.permissionId,
                    permissionDigest: computeBrokerPermissionDigestV1(second.permission), issuedAt: Date.now() };
                const off = await brokerPost(BROKER_WITHDRAW_PERMISSION_PATH_V1, {
                    request, signature: await sign(createBrokerPermissionWithdrawalSigningInputV1(request)),
                });
                expect(off.statusCode, off.body).toBe(200);
                fetchProvider.mockClear();
                // The accepted push that never started is refused, also when asked again. The finished one keeps its result.
                for (let attempt = 0; attempt < 2; attempt += 1) {
                    const refused = await runPush(waitingOperationId);
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                }
                expect((await runPush(startedOperationId)).json()).toEqual(deployed.json());
                expect(fetchProvider).not.toHaveBeenCalled();

                const admittedLostPush = await verifyShared(lostPushSha, [{ permissionId, permissionDigest }]);
                expect(admittedLostPush.statusCode, admittedLostPush.body).toBe(200);
                const [lostDeployment] = BrokerWebhookEventResultV1Schema.parse(admittedLostPush.json()).hostedPush ?? [];
                if (!lostDeployment) throw new Error('Expected the new personal push operation');
                expect(lostDeployment.environmentId).toBe(personalTarget.environmentId);
                loseResponseFor = lostDeployment.operationId;
                const lostResult = await runPush(lostDeployment.operationId);
                expect(lostResult.json()).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
                const callsAfterCreate = fetchProvider.mock.calls.length;
                const original = { kind: 'deployment.push', operationId: lostDeployment.operationId };
                const cancelUnknown = await brokerPost(BROKER_JOBS_PATH_V1, { ...original, cancel: true });
                expect(cancelUnknown.statusCode).toBe(403);
                expect(fetchProvider.mock.calls).toHaveLength(callsAfterCreate);
                const checkStatus = () => brokerPost(BROKER_JOBS_PATH_V1, { ...original, observe: true });
                providerStatus = 'UNRECOGNIZED';
                const unknown = await checkStatus();
                expect(unknown.statusCode, unknown.body).toBe(200);
                const unknownOutcome = { ok: true, result: { providerDeploymentId: 'dpl_exact', state: 'outcome_unknown' } };
                expect(unknown.json()).toMatchObject(unknownOutcome);
                const { rows } = await storage.database.query(
                    'SELECT result FROM broker_operation WHERE operation_id = $1', [lostDeployment.operationId]);
                expect(rows).toMatchObject([{ result: { outcome: unknownOutcome } }]);

                providerStatus = 'READY';
                const callsBeforeReady = fetchProvider.mock.calls.length;
                const observed = await checkStatus();
                expect(observed.statusCode, observed.body).toBe(200);
                expect.soft(observed.json()).toMatchObject({ ok: true, result: { providerDeploymentId: 'dpl_exact', state: 'succeeded' } });
                expect.soft(fetchProvider.mock.calls.slice(callsBeforeReady, callsBeforeReady + 1)
                    .map(([url, init]) => [init?.method, new URL(String(url)).pathname])).toEqual([['GET', '/v13/deployments/dpl_exact']]);
                expect(fetchProvider.mock.calls.filter(([url, init]) =>
                    new URL(String(url)).pathname === '/v13/deployments' && init?.method === 'POST')).toHaveLength(1);
                expect(fetchProvider.mock.calls.slice(callsAfterCreate).filter(([, init]) => init?.method !== 'GET')).toEqual([]);
                expect(fetchProvider.mock.calls.slice(callsAfterCreate).filter(([url]) => new URL(String(url)).pathname === '/v7/deployments')).toHaveLength(1);
                return;
            }
            if (variant === 'transient') {
                await enrollDeployment({ ...target, environmentId: randomUUID(), targetLinkId: randomUUID() });
                canComplete.resolve();
                const deliveryId = randomUUID();
                const transient = await send(push, deliveryId, 'push');
                expect(transient.statusCode, transient.body).toBe(503);
                expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(1);
                const retry = await send(push, deliveryId, 'push');
                expect(retry.statusCode, retry.body).toBe(202);
                expect((await send(push, deliveryId, 'push')).statusCode).toBe(202);
                await vi.waitFor(async () => {
                    const { rows } = await storage.database.query('SELECT result FROM broker_operation');
                    expect(rows).toEqual([
                        { result: expect.objectContaining({ ok: true }) },
                        { result: expect.objectContaining({ ok: true }) },
                    ]);
                });
                expect(fetchProvider.mock.calls.filter(([url, init]) =>
                    new URL(String(url)).pathname === '/v13/deployments' && init?.method === 'POST')).toHaveLength(2);
                return;
            }
            const deliveryId = randomUUID();
            const refused = await send(push, deliveryId, 'push');
            expect(fetchProvider).not.toHaveBeenCalled();
            expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(0);
            expect(refused.statusCode, refused.body).toBe(503);

            if (!harness || !process.env.DATABASE_URL) throw new Error('Expected the Home database');
            const liveHomeUrl = process.env.DATABASE_URL;
            const beforePush = join(harness.baseDir, 'home-before-push.sqlite');
            const source = new DatabaseSync(harness.dbPath);
            try {
                source.prepare('VACUUM INTO ?').run(beforePush);
            } finally {
                source.close();
            }
            const restoredHomeUrl = renderPrismaCompatibleSqliteDatabaseUrl({ dbPath: beforePush, platform: process.platform });
            const useHome = async (url: string) => {
                await shutdownDbClient();
                process.env.DATABASE_URL = url;
                await initDbSqlite();
            };
            const beforeDeployment = await storage.database.dumpDataDir();
            relay.mockClear();
            let acknowledged: number | undefined;
            const firstResponse = send(push, deliveryId, 'push').then(response => {
                acknowledged = response.statusCode;
                return response;
            });
            try {
                await started.promise;
                await vi.waitFor(() => expect(acknowledged).toBe(202), { timeout: 500 });
                expect((await send(push, deliveryId, 'push')).statusCode).toBe(202);
            } finally {
                canComplete.resolve();
                await firstResponse;
            }
            expect((await firstResponse).body).not.toContain(providerToken);
            expect(relay.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
                '/v1/private/webhooks/verify', '/v1/private/webhooks/verify',
            ]);
            await vi.waitFor(async () => {
                const { rows } = await storage.database.query('SELECT result FROM broker_operation');
                expect(rows).toEqual([{ result: expect.objectContaining({ ok: true }) }]);
            });
            expect((await send(push, deliveryId, 'push')).statusCode).toBe(202);
            expect((await send({ ...push, ref: 'refs/heads/other' })).statusCode).toBe(202);
            expect((await send({ ...push, repository: { id: 124, full_name: 'example/backend' } })).statusCode).toBe(202);
            expect((await send({ repository: push.repository, action: 'opened', issue: { id: 2, number: 2, title: 'Push?', created_at: new Date().toISOString() } }, randomUUID(), 'push')).statusCode).toBe(202);
            expect(fetchProvider.mock.calls.filter(([url, init]) => new URL(String(url)).pathname === '/v13/deployments' && init?.method === 'POST')).toHaveLength(1);

            // GitHub signs a push with its time in whole seconds. One from before this permission stays outside it.
            const beforePermission = await send({ ...push, after: 'd'.repeat(40),
                repository: { ...push.repository, pushed_at: Math.floor(now / 1000) - 1 } }, randomUUID(), 'push');
            expect(beforePermission.statusCode, beforePermission.body).toBe(202);
            expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(1);

            const withdrawal = { ...permissionScope, ownerAccountId: account.id, permissionId: permission.permissionId,
                permissionDigest: armed.json<{ permissionDigest: string }>().permissionDigest, issuedAt: Date.now() };
            const withdrawn = await homeSubmit(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, {
                webhookEndpointId: endpoint.id, request: withdrawal,
                signature: await sign(createBrokerPermissionWithdrawalSigningInputV1(withdrawal)),
            });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            fetchProvider.mockClear();
            const ignored = await send({ ...push, after: 'c'.repeat(40) }, randomUUID(), 'push');
            expect(ignored.statusCode, ignored.body).toBe(202);
            expect(fetchProvider).not.toHaveBeenCalled();
            expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(1);

            const assertVerifiedWithoutDeploy = async (hasEventPermissions = true) => {
                for (const [payload, id] of [[push, deliveryId], [{ ...push, after: 'e'.repeat(40) }, randomUUID()]] as const) {
                    brokerResponseBody = '';
                    const response = await send(payload, id, 'push');
                    expect(response.statusCode, response.body).toBe(202);
                    const result: unknown = JSON.parse(brokerResponseBody);
                    if (hasEventPermissions) {
                        const verified = BrokerWebhookEventResultV1Schema.parse(result);
                        expect(verified.hostedPush ?? []).toEqual([]);
                        expect(verified.hostedPushApprovals ?? []).toEqual([]);
                    } else {
                        BrokerWebhookVerificationResultV1Schema.parse(result);
                    }
                }
            };
            try {
                // The old Home still offers the withdrawn permission to the live Broker.
                await useHome(restoredHomeUrl);
                await assertVerifiedWithoutDeploy();
                expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(1);

                restored = await createBrokerTestDatabase(beforeDeployment);
                restoredBroker = await createPrivateDeploymentBroker({
                    databaseUrl: restored.url, brokerId: scope.brokerId, key, restoredAt: withdrawal.issuedAt,
                    proofLifetimeMs: 60_000, submissionTokens: [{ homeId: scope.homeId, token: submitToken }],
                    fetchProvider, resolveProviderAddresses: async () => ['93.184.215.14'],
                });
                // Keep the original permission inside its validity window while exercising the cutoff.
                const clock = vi.spyOn(Date, 'now').mockReturnValue(Math.max(Math.ceil(now / 1000) * 1000, now + 1));
                try {
                    await assertVerifiedWithoutDeploy();
                    await useHome(liveHomeUrl);
                    await assertVerifiedWithoutDeploy(false);
                } finally {
                    clock.mockRestore();
                }
            } finally {
                if (process.env.DATABASE_URL !== liveHomeUrl) await useHome(liveHomeUrl);
            }
            expect(fetchProvider).not.toHaveBeenCalled();
            expect((await restored.database.query('SELECT operation_id FROM broker_operation')).rows).toHaveLength(0);
        } finally {
            relay.mockRestore();
            await restoredBroker?.close();
            await restored?.close();
            vi.unstubAllEnvs();
            await home.close();
            await broker.close();
            await storage.close();
        }
    });

    it('verifies public deliveries with a signed entry while the computer is offline, replaces the secret and turns delivery off', async () => {
        const verifierKind = 'standard_webhooks_v1';
        const { account, route, endpoint } = await seedCurrentTarget(verifierKind);
        const origin = 'https://private-broker.test';
        const submitToken = randomBytes(32).toString('base64url');
        const signer = randomBytes(32);
        let secret = `whsec_${randomBytes(32).toString('base64')}`;
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'private-webhook-key', publicKey, privateKey };
        const scope = { v: 1 as const, homeId: SERVER_IDENTITY_ID, brokerId: 'private-broker', accountId: account.id };
        const storage = await createBrokerTestDatabase();
        const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: scope.brokerId, key,
            proofLifetimeMs: 60_000, submissionTokens: [{ homeId: scope.homeId, token: submitToken }] });
        const home = createAuthenticatedTestApp();
        const env = { HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1' };
        const privateCalls: string[] = [];
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            expect(url.origin).toBe(origin);
            privateCalls.push(url.pathname);
            const response = await broker.app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            return new Response(response.body, { status: response.statusCode });
        });
        try {
            registerHomeBrokerRoutes(home);
            registerPluginWebhookIngressRoute(home, { env });
            registerPluginWebhookEndpointRoutes(home, undefined, env);
            const signing = { routeId: route.id, endpointId: endpoint.id, endpointRevision: endpoint.revision,
                kind: 'standard_webhooks_v1' };
            const ownerSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signer), 'base64url');
            const submitTestEntry = async (webhookVerifier: object, url = HOME_BROKER_ENTRIES_PATH_V1) => {
                const header = { ...scope, entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'webhook',
                    ref: { service: { pluginId: endpoint.pluginId, localId: endpoint.webhookContributionId }, accountId: endpoint.id },
                    destination: null, ownerSigningPublicKey, settings: { webhookVerifier } };
                const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), { signingSecret: secret });
                const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
                const signature = encodeBase64(await signAccountMlDsa65(createBrokerEntrySigningInputV1(entry), signer, randomBytes), 'base64url');
                const request = { method: 'POST' as const, url, payload: { entry, signature, sealedSecret } };
                return url === HOME_BROKER_ENTRIES_PATH_V1
                    ? home.inject({ ...request, headers: { 'x-test-user-id': account.id } })
                    : broker.app.inject({ ...request, headers: { authorization: `Bearer ${submitToken}` } });
            };
            const payload = JSON.stringify({ type: 'payment.received' });
            const send = (id: string, unsigned = 'home-request', signedId = id, signingSecret = secret) => {
                const timestamp = String(Math.floor(Date.now() / 1000));
                const signature = signStandardWebhookV1({ secret: signingSecret, id: signedId, timestamp, body: payload });
                return home.inject({ method: 'POST', url: `/v1/plugins/webhooks/${route.opaqueRouteId}`, payload,
                    headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp,
                        'webhook-signature': signature, 'x-request-id': unsigned } });
            };
            await rotatePluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: 'benchmark-home', secret, requestedPreviousAcceptUntil: new Date(0) });
            const warm = async (expectedCalls: number) => {
                expect((await send('warm')).statusCode).toBe(202);
                privateCalls.length = 0;
                const sql = vi.spyOn(Pool.prototype, 'query');
                const samples: number[] = [];
                try {
                    for (let i = 0; i < 50; i++) {
                        const started = performance.now();
                        const result = await send('warm');
                        samples.push(performance.now() - started);
                        expect(result.statusCode, result.body).toBe(202);
                    }
                    const statements = sql.mock.calls.length;
                    expect(privateCalls).toEqual(Array(expectedCalls).fill('/v1/private/webhooks/verify'));
                    expect(statements).toBe(expectedCalls);
                    const sorted = samples.toSorted((a, b) => a - b);
                    return { requests: privateCalls.length, statements,
                        meanMs: samples.reduce((sum, item) => sum + item, 0) / samples.length, p95Ms: sorted[47] };
                } finally {
                    sql.mockRestore();
                }
            };
            const today = await warm(0);
            const addUnrelatedEntries = async (count: number) => {
                for (let i = 0; i < count; i++) {
                    const unrelated = await submitTestEntry({ ...signing, endpointId: randomUUID() }, BROKER_ENTRIES_PATH_V1);
                    expect(unrelated.statusCode, unrelated.body).toBe(201);
                }
            };
            await addUnrelatedEntries(1);
            const installedAccount = await createWebhookEnrollmentAccount(home, scope, key, signer);
            const target = {
                routeId: route.id, webhookEndpointId: endpoint.id, revision: endpoint.revision,
                contribution: { pluginId: endpoint.pluginId, localId: endpoint.webhookContributionId }, kind: verifierKind,
            } as const;
            const installed = await enrollInstalledBrokerWebhookVerifier(installedAccount, target);
            const previousSecret = secret;
            secret = installed.signingSecret;
            expect(secret).not.toBe(previousSecret);
            expect(await db.pluginWebhookCredential.count({ where: { routeId: route.id } })).toBe(0);
            privateCalls.length = 0;
            expect((await send('event-1')).statusCode).toBe(202);
            expect((await send('event-1', 'other-request')).statusCode).toBe(202);
            expect((await send('changed', 'other-request', 'event-1')).statusCode).toBe(401);
            expect(privateCalls).toEqual(Array(3).fill('/v1/private/webhooks/verify'));
            expect(await db.pluginWebhookDelivery.count({ where: { deliveryIdentityDigest: createPluginWebhookDeliveryIdentityDigestV1({ verifierKind, routeId: route.id,
                providerDeliveryId: 'event-1' }) } })).toBe(1);
            const twoEntries = await warm(50);
            await addUnrelatedEntries(18);
            const twentyEntries = await warm(50);
            console.info('Webhook warm ingress (50 each)', JSON.stringify({ today, twoEntries, twentyEntries }));
            const wrongRevision = await submitTestEntry({ ...signing, endpointRevision: endpoint.revision + 1 });
            expect(wrongRevision.statusCode).toBe(403);
            const rotated = await enrollInstalledBrokerWebhookVerifier(installedAccount, {
                ...target, replaces: installed,
            });
            secret = rotated.signingSecret;
            expect((await send('old-secret', undefined, undefined, installed.signingSecret)).statusCode).toBe(401);
            expect((await send('new-secret')).statusCode).toBe(202);
            await withdrawInstalledBrokerWebhookVerifier({
                ...installedAccount,
                async post(url, payload) {
                    const response = await home.inject({ method: 'POST', url, payload: JSON.stringify(payload),
                        headers: { 'x-test-user-id': account.id, 'content-type': 'application/json' } });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                },
            }, rotated);
            const revoke = await home.inject({
                method: 'POST', url: PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.revoke'],
                headers: { 'x-test-user-id': account.id },
                payload: { webhookEndpointId: endpoint.id, expectedRevision: rotated.endpointRevision,
                    idempotencyKey: randomUUID() },
            });
            expect(revoke.statusCode, revoke.body).toBe(200);
            expect(revoke.json()).toMatchObject({ kind: 'revoked' });
            expect((await send('after-revocation')).statusCode).toBe(404);
        } finally {
            relay.mockRestore();
            vi.unstubAllEnvs();
            signer.fill(0);
            await home.close();
            await broker.close();
            await storage.close();
        }
    }, 60_000);
});
