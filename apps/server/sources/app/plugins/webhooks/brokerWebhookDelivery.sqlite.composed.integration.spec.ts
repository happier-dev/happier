import { enrollInstalledBrokerWebhookVerifier } from '../../../../../ui/sources/sync/api/plugins/webhooks/brokerVerifier';
import { plainInstalledBrokerSignerKey } from '../../../../../ui/sources/sync/ops/actions/plainInstalledBrokerSigner';
import { writeDeviceLocalStorageString } from '../../../../../ui/sources/auth/storage/deviceLocalStorage';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import {
    HOME_BROKER_PERMISSIONS_PATH_V1,
    computeBrokerPermissionDelegateDigestV1,
    createBrokerPermissionDelegateContextV1,
    createBrokerPermissionSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
    BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_ENTRIES_PATH_V1,
    createBrokerEntrySealContextV1,
    computeBrokerSealedSecretDigestV1,
    createBrokerEntrySigningInputV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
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
import { db } from "@/storage/db";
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

    it('runs one signed push deployment through public ingress and refuses a different repository or ref', async () => {
        const { account, route, endpoint } = await seedCurrentTarget();
        const origin = 'https://private-broker.test';
        const submitToken = randomBytes(32).toString('base64url');
        const signer = randomBytes(32);
        const providerToken = 'push-deploy-provider-secret';
        const sha = 'b'.repeat(40);
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'private-webhook-key', publicKey, privateKey };
        const scope = { v: 1 as const, homeId: SERVER_IDENTITY_ID, brokerId: 'private-broker', accountId: account.id };
        const started = Promise.withResolvers<void>();
        const canComplete = Promise.withResolvers<void>();
        const fetchProvider = vi.fn<typeof fetch>(async (url, init) => {
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${providerToken}`);
            const { pathname } = new URL(String(url));
            if (pathname === '/v13/deployments') {
                expect(init?.method).toBe('POST');
                expect(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array))).toMatchObject({
                    project: 'prj_exact', gitSource: { repoId: '123', sha },
                });
                started.resolve();
                await canComplete.promise;
                return Response.json({ id: 'dpl_exact', projectId: 'prj_exact', name: 'backend',
                    target: 'production', readyState: 'READY', aliasAssigned: true, alias: ['backend.vercel.app'] });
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
        const env = { HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1' };
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            expect(url.origin).toBe(origin);
            expect(String(init?.body)).not.toContain(providerToken);
            const response = await broker.app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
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
            const installed = await enrollInstalledBrokerWebhookVerifier(await createWebhookEnrollmentAccount(home, scope, key, signer), {
                routeId: route.id, webhookEndpointId: endpoint.id, revision: endpoint.revision,
                contribution: { pluginId: endpoint.pluginId, localId: endpoint.webhookContributionId }, kind: 'github_hmac_sha256_v1',
            });
            const verifier = { entryDigest: installed.entryDigest };
            const { signingSecret: secret } = installed;
            const resourceId = randomUUID();
            const credentialHeader = { ...scope, entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                ref: { savedSecret: resourceId, revision: 1 }, destination: null, ownerSigningPublicKey, settings: {} };
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(credentialHeader, key.keyId), providerToken);
            const credentialEntry = { ...credentialHeader, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const credentialResponse = await broker.app.inject({ method: 'POST', url: BROKER_ENTRIES_PATH_V1,
                headers: { authorization: `Bearer ${submitToken}` },
                payload: { entry: credentialEntry, signature: await sign(createBrokerEntrySigningInputV1(credentialEntry)), sealedSecret } });
            expect(credentialResponse.statusCode, credentialResponse.body).toBe(201);
            const credential = { entryDigest: credentialResponse.json<{ entryDigest: string }>().entryDigest };
            const receiptSeed = randomBytes(32);
            const now = Date.now();
            const target = {
                target: 'happier.deploy.vercel/vercel', environmentId: randomUUID(), environmentRevision: 1,
                targetLinkId: randomUUID(), targetLinkRevision: 1, source: { id: randomUUID(), revision: 1 },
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
            const { accountId: _accountId, ...permissionScope } = scope;
            const header = { ...permissionScope, permissionId: randomUUID(), ownerAccountId: account.id,
                subject: { kind: 'event' as const, requester: { accountId: account.id, sessionId: null }, verifierEntryDigest: verifier.entryDigest,
                    endpoint: endpointPin, events: ['push'], filter: { ref: 'refs/heads/main' } },
                entries: [verifier, credential].sort((a,b) => a.entryDigest < b.entryDigest ? -1 : 1),
                actions: [{ actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, rule: { kind: 'event' as const,
                    targetDigest: computeActionInputApprovalDigestV1(DEPLOYMENT_DEPLOY_ACTION_ID_V1, target) } }],
                issuedAt: now, startsAt: now, endsAt: now + 60_000, withdrawalPublicKey: ownerSigningPublicKey,
                receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
            };
            const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, key.keyId),
                { receiptSeed: encodeBase64(receiptSeed, 'base64url'), target });
            const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
            const armed = await homeSubmit(HOME_BROKER_PERMISSIONS_PATH_V1, {
                permission, signature: await sign(createBrokerPermissionSigningInputV1(permission)), sealedDelegate,
            });
            expect(armed.statusCode, armed.body).toBe(201);
            const send = (payload: object, deliveryId = randomUUID(), event = 'issues') => {
                const body = JSON.stringify(payload);
                return home.inject({ method: 'POST', url: `/v1/plugins/webhooks/${route.opaqueRouteId}`, payload: body,
                    headers: { 'content-type': 'application/json', 'x-github-delivery': deliveryId, 'x-github-event': event,
                        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } });
            };
            const push = { repository: { id: 123, full_name: 'example/backend' }, ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha };
            const body = JSON.stringify(push);
            const verificationOnly = await broker.app.inject({
                method: 'POST', url: '/v1/private/webhooks/verify', headers: { authorization: `Bearer ${submitToken}` },
                payload: { ...scope, endpoint: endpointPin, verifierEntryDigest: verifier.entryDigest,
                    rawBodyBase64: Buffer.from(body).toString('base64'),
                    headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } },
            });
            expect(verificationOnly.statusCode, verificationOnly.body).toBe(200);
            expect(fetchProvider).not.toHaveBeenCalled();
            relay.mockClear();
            let acknowledged: number | undefined;
            const firstResponse = send(push).then(response => {
                acknowledged = response.statusCode;
                return response;
            });
            try {
                await started.promise;
                await vi.waitFor(() => expect(acknowledged).toBe(202), { timeout: 500 });
                expect((await send(push, randomUUID(), 'push')).statusCode).toBe(202);
            } finally {
                canComplete.resolve();
                await firstResponse;
            }
            expect((await firstResponse).body).not.toContain(providerToken);
            expect(relay.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
                '/v1/private/webhooks/verify', '/v1/private/webhooks/verify',
            ]);
            expect((await send({ ...push, ref: 'refs/heads/other' })).statusCode).toBe(202);
            expect((await send({ ...push, repository: { id: 124, full_name: 'example/backend' } })).statusCode).toBe(202);
            expect((await send({ repository: push.repository, action: 'opened', issue: { id: 2, number: 2, title: 'Push?', created_at: new Date().toISOString() } }, randomUUID(), 'push')).statusCode).toBe(202);
            expect(fetchProvider.mock.calls.filter(([url, init]) => new URL(String(url)).pathname === '/v13/deployments' && init?.method === 'POST')).toHaveLength(1);
        } finally {
            relay.mockRestore();
            vi.unstubAllEnvs();
            await home.close();
            await broker.close();
            await storage.close();
        }
    });

    it('binds a signed verifier entry through the Home and uses one private request to accept a public delivery', async () => {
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
            const send = (id: string, unsigned = 'home-request', signedId = id) => {
                const timestamp = String(Math.floor(Date.now() / 1000));
                const signature = signStandardWebhookV1({ secret, id: signedId, timestamp, body: payload });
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
            const installed = await enrollInstalledBrokerWebhookVerifier(await createWebhookEnrollmentAccount(home, scope, key, signer), {
                routeId: route.id, webhookEndpointId: endpoint.id, revision: endpoint.revision,
                contribution: { pluginId: endpoint.pluginId, localId: endpoint.webhookContributionId }, kind: verifierKind,
            });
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
