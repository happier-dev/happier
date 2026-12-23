import { createHash, createHmac, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';

import { signAccountMlDsa65, deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';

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
