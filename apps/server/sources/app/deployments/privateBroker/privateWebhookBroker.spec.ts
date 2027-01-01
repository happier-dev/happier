import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { signAccountMlDsa65, deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';

import { BROKER_ENTRIES_PATH_V1, createBrokerEntrySealContextV1, computeBrokerSealedSecretDigestV1,
    createBrokerEntrySigningInputV1, computeBrokerEntryDigestV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { GITHUB_APP_BROKER_MODE_V1, GITHUB_APP_BROKER_SERVICE_V1 } from '@happier-dev/protocol/identity/githubApps';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from './privateDeploymentBroker';

it('verifies exact GitHub delivery bytes under the enrolled endpoint revision and keeps replay identity independent of Home', async () => {
    const storage = await createBrokerTestDatabase();
    const controller = randomBytes(32).toString('base64url');
    const binding = { brokerId: 'private-broker', homeId: `srv_${'e'.repeat(32)}`, accountId: 'account-a',
        tenantId: 'account-a', projectId: 'project', resourceId: 'broker:github-webhook', resourceRevision: 1 };
    const target = { provider: 'github-hmac', routeId: 'route-a', endpointId: 'endpoint-a', endpointRevision: 2 };
    const seed = randomBytes(32);
    const outsider = randomBytes(32);
    const signingKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'webhook-key', publicKey, privateKey };
    const proofLifetimeMs = 60_000;
    let closeBroker: (() => Promise<void>) | undefined;
    try {
        await registerPrivateBrokerCredential(storage.url, { binding, target, proofLifetimeMs, webhookSigningPublicKey: signingKey });
        const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: binding.brokerId,
            submissionTokens: [{ homeId: binding.homeId, token: controller }], key });
        closeBroker = broker.close;
        const post = (url: string, payload: object) => broker.app.inject({ method: 'POST', url, payload,
            headers: { authorization: `Bearer ${controller}` } });
        const webhookSecret = randomBytes(32).toString('base64url');
        const envelope = await sealPrivateBrokerCredentialV1(key, binding, webhookSecret, randomBytes);
        const lifecycle = async (operation: 'webhook.enroll' | 'webhook.withdraw', signingSeed: Uint8Array) => {
            const issuedAt = Date.now();
            const request = { ...binding, ...target, operation, issuedAt, expiresAt: issuedAt + proofLifetimeMs,
                ...(operation === 'webhook.enroll' ? { envelope } : {}) };
            const message = new TextEncoder().encode(`happier:private-deployment-broker:webhook:v1\0${createCanonicalJsonSigningInput(request)}`);
            const signature = encodeBase64(await signAccountMlDsa65(message, signingSeed, randomBytes), 'base64url');
            return post('/v1/private/webhooks/credential', { request, signature });
        };
        expect((await lifecycle('webhook.enroll', outsider)).statusCode).toBe(403);
        expect((await lifecycle('webhook.enroll', seed)).statusCode).toBe(200);

        const body = Buffer.from('{"action":"opened", "repository":{"id":123}}');
        const signature = `sha256=${createHmac('sha256', webhookSecret).update(body).digest('hex')}`;
        const verify = (overrides = {}) => post('/v1/private/webhooks/verify', { ...binding, ...target,
            rawBodyBase64: body.toString('base64'), signature, ...overrides });
        for (const substitution of [{ endpointRevision: 3 }, { routeId: 'route-b' }, { accountId: 'account-b' },
            { rawBodyBase64: Buffer.from('{"action":"closed"}').toString('base64') }, { signature: `sha256=${'0'.repeat(64)}` }]) {
            expect((await verify(substitution)).statusCode).toBe(403);
        }
        const accepted = await verify();
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.json()).toEqual({ ok: true, occurrenceId: createHash('sha256').update(body).digest('hex') });
        expect((await verify()).json()).toEqual(accepted.json());
        expect((await lifecycle('webhook.withdraw', seed)).statusCode).toBe(200);
        expect((await verify()).statusCode).toBe(403);
    } finally {
        seed.fill(0);
        outsider.fill(0);
        await closeBroker?.();
        await storage.close();
    }
});

it('verifies signed Standard Webhooks against an ordinary entry without writing or trusting an unsigned header', async () => {
    const storage = await createBrokerTestDatabase();
    const controller = randomBytes(32).toString('base64url');
    const seed = randomBytes(32);
    const secretBytes = randomBytes(32);
    const scope = { v: 1 as const, homeId: `srv_${'e'.repeat(32)}`, brokerId: 'private-broker', accountId: 'account-a' };
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'webhook-key', publicKey, privateKey };
    const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: scope.brokerId,
        submissionTokens: [{ homeId: scope.homeId, token: controller }], key, proofLifetimeMs: 60_000 });
    try {
        const post = (url: string, payload: object) => broker.app.inject({ method: 'POST', url, payload,
            headers: { authorization: `Bearer ${controller}` } });
        const endpoint = { routeId: 'route-a', endpointId: 'endpoint-a', endpointRevision: 2 };
        const header = {
            ...scope, entryId: randomUUID(), entryVersion: 1,
            ownerSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'),
            ref: { service: { pluginId: 'happier.fixture.webhook', localId: 'events' }, accountId: 'endpoint-a' },
            authenticationModeId: 'webhook', destination: null,
            settings: { webhookVerifier: { ...endpoint, kind: 'standard_webhooks_v1' } },
        };
        const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), {
            signingSecret: `whsec_${secretBytes.toString('base64')}`,
        });
        const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
        const entryDigest = computeBrokerEntryDigestV1(entry);
        const signature = encodeBase64(await signAccountMlDsa65(createBrokerEntrySigningInputV1(entry), seed, randomBytes), 'base64url');
        expect((await post(BROKER_ENTRIES_PATH_V1, { entry, signature, sealedSecret })).statusCode).toBe(201);

        const rawBody = Buffer.from('{"id":"other","type":"received"}');
        const timestamp = String(Math.floor(Date.now() / 1000));
        const digest = createHmac('sha256', secretBytes).update(`event-1.${timestamp}.`).update(rawBody).digest('base64');
        const headers = { 'webhook-id': 'event-1', 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${digest}` };
        const body = { ...scope, endpoint, verifierEntryDigest: entryDigest, rawBodyBase64: rawBody.toString('base64'), headers };
        const snapshot = () => storage.database.query('SELECT *, xmin::text FROM broker_credential_binding ORDER BY resource_id');
        const outcomes = () => storage.database.query('SELECT * FROM broker_operation');
        const before = await snapshot();
        const beforeOutcomes = await outcomes();
        const accepted = await post('/v1/private/webhooks/verify', body);
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.json()).toEqual({ ok: true, occurrenceId: 'event-1', signedAt: Number(timestamp) * 1000 });
        const replay = await post('/v1/private/webhooks/verify', { ...body, headers: { ...headers, 'x-request-id': 'other' } });
        expect(replay.json()).toEqual(accepted.json());
        const refused = await post('/v1/private/webhooks/verify', { ...body, headers: { ...headers, 'webhook-id': 'changed' } });
        expect(refused.statusCode).toBe(403);
        const retargeted = await post('/v1/private/webhooks/verify', { ...body, endpoint: { ...endpoint, endpointRevision: 3 } });
        expect(retargeted.json()).toEqual(accepted.json());
        expect((await post('/v1/private/webhooks/verify', { ...body, endpoint: { ...endpoint, endpointId: 'other' } })).statusCode).toBe(403);
        expect((await post('/v1/private/webhooks/verify', { ...body, accountId: 'other' })).statusCode).toBe(403);
        expect((await outcomes()).rows).toEqual(beforeOutcomes.rows);
        expect((await snapshot()).rows).toEqual(before.rows);
    } finally {
        seed.fill(0);
        secretBytes.fill(0);
        await broker.close();
        await storage.close();
    }
});


it('verifies a shared GitHub App webhook from the Home-owned sealed entry', async () => {
    const storage = await createBrokerTestDatabase();
    const token = randomBytes(32).toString('base64url');
    const otherToken = randomBytes(32).toString('base64url');
    const seed = randomBytes(32);
    const homeId = `srv_${'e'.repeat(32)}`;
    const brokerId = 'private-broker';
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'webhook-key', publicKey, privateKey };
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: storage.url, brokerId, key, proofLifetimeMs: 60_000,
        submissionTokens: [{ homeId, token }, { homeId: `srv_${'c'.repeat(32)}`, token: otherToken }],
    });
    try {
        const post = (url: string, payload: object, bearer = token) => broker.app.inject({
            method: 'POST', url, payload, headers: { authorization: `Bearer ${bearer}` },
        });
        const webhookSecret = randomBytes(32).toString('base64url');
        const ownerSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        const writeApp = async (owner: { kind: 'home' } | { kind: 'team'; teamId: string }) => {
            const header = {
                v: 1 as const, homeId, brokerId, owner, ownerSigningPublicKey,
                entryId: randomUUID(), entryVersion: 1,
                ref: { service: GITHUB_APP_BROKER_SERVICE_V1, accountId: randomUUID() },
                authenticationModeId: GITHUB_APP_BROKER_MODE_V1, destination: 'https://github.com',
                settings: { githubAppId: '123' },
            };
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), {
                credentialValues: { webhookSecret }, configurationValues: {},
            });
            const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const signature = encodeBase64(await signAccountMlDsa65(createBrokerEntrySigningInputV1(entry), seed, randomBytes), 'base64url');
            const written = await post(BROKER_ENTRIES_PATH_V1, { entry, signature, sealedSecret });
            expect(written.statusCode, written.body).toBe(201);
            return computeBrokerEntryDigestV1(entry);
        };
        const entryDigest = await writeApp({ kind: 'home' });
        const teamEntry = await writeApp({ kind: 'team', teamId: randomUUID() });
        const body = Buffer.from('{"installation":{"id":123},"repository":{"id":456}}');
        const signature = `sha256=${createHmac('sha256', webhookSecret).update(body).digest('hex')}`;
        const submission = {
            operator: 'github', v: 1, brokerId, homeId, entryDigest,
            rawBodyBase64: body.toString('base64'), headers: { 'x-hub-signature-256': signature },
        };
        const verify = (overrides = {}, bearer = token) => post('/v1/private/webhooks/verify', { ...submission, ...overrides }, bearer);
        const accepted = await verify();
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.json()).toEqual({ ok: true, occurrenceId: createHash('sha256').update(body).digest('hex') });
        expect((await verify({}, otherToken)).statusCode).toBe(403);
        expect((await verify({ entryDigest: teamEntry })).statusCode).toBe(403);
        expect((await verify({ rawBodyBase64: Buffer.from('{}').toString('base64') })).statusCode).toBe(403);
    } finally {
        seed.fill(0);
        await broker.close();
        await storage.close();
    }
});
