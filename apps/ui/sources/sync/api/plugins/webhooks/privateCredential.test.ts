import { afterEach, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';

import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { deriveAccountMlDsa65PublicKey, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createPrivateWebhookSigningInputV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const initialPlatform = Platform.OS;
installHomeGovernanceBoundaries(homes);
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { prepareInstalledPrivateWebhookCredential } = await import('./privateCredential');
const { withInstalledBrokerJobSigningSeed } = await import('@/sync/ops/actions/actionAccountAutomationArming');

afterEach(async () => {
    await homes.reset();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: initialPlatform });
});

it('relays one exact sealed webhook credential only after native approval', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const homeId = 'srv_private_webhook_broker_test';
    const accountId = 'owner';
    const secret = new Uint8Array(32).fill(27);
    const serverId = await homes.addHome({ name: 'Webhook private credential', serverUrl: 'https://private-webhook-broker.test',
        serverIdentityId: homeId, accountId, currentAccount: true, active: false, accountEncryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') } });
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
    });
    const account = await captureLazyActionAccountContext(serverId);
    const seed = deriveAccountSigningSeedV2(secret);
    const key = await createXWingDraft11Recipient(new Uint8Array(32).fill(19));
    try {
        const signingKey = await deriveAccountMlDsa65PublicKey(seed);
        const binding = { brokerId: 'broker-test', homeId, accountId, tenantId: 'tenant', projectId: 'project',
            resourceId: 'broker:webhook', resourceRevision: 1 };
        const target = { provider: 'github-hmac', routeId: 'route', endpointId: 'webhook-endpoint', endpointRevision: 1 };
        const wrappingKey = { keyId: 'test-wrap', publicKey: encodeBase64(key.publicKey, 'base64url') };
        const enrollment = { v: 1, binding, target, wrappingKey, proofLifetimeMs: 60_000,
            accountSigningPublicKey: encodeBase64(signingKey, 'base64url') };
        const providerSigningSecret = 'synthetic-provider-webhook-secret';
        const { signed } = await prepareInstalledPrivateWebhookCredential({
            lifetime: account.accountLifetime, enrollment, operation: 'webhook.enroll',
            webhookEndpointId: target.endpointId, endpointRevision: target.endpointRevision, providerSigningSecret,
        });
        expect(signed.request).toMatchObject({ ...binding, ...target, operation: 'webhook.enroll' });
        if (signed.request.operation !== 'webhook.enroll') throw new Error('Expected the credential enrollment');
        await expect(openPrivateBrokerCredentialV1({ publicKey: key.publicKey, keyId: wrappingKey.keyId, privateKey: key.secretKey },
            binding, signed.request.envelope)).resolves.toBe(providerSigningSecret);
        await expect(verifyAccountMlDsa65(createPrivateWebhookSigningInputV1(signed.request),
            decodeBase64(signed.signature, 'base64url'), signingKey)).resolves.toBe(true);
        const actionId = ActionIdSchema.parse('plugin.webhook.endpoint.credential.private.write');
        const path = '/v1/plugins/webhooks/private-credential';
        homes.answer(serverId, `POST ${path}`, { select: payload => {
            expect(payload).toEqual(signed);
            expect(JSON.stringify(payload)).not.toContain(providerSigningSecret);
            return { body: { ok: true } };
        } });
        const approval = createDeferred<boolean>();
        const confirmation = vi.fn(() => approval.promise).mockResolvedValueOnce(false);
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: confirmation });
        const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId } as const;
        expect(await executor.execute(actionId, signed, context)).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(homes.requestsFor(path)).toHaveLength(0);
        const pending = executor.execute(actionId, signed, context);
        try {
            await vi.waitFor(() => expect(confirmation).toHaveBeenCalledTimes(2));
            expect(homes.requestsFor(path)).toHaveLength(0);
        } finally {
            approval.resolve(true);
        }
        expect(await pending).toEqual({ ok: true, result: { ok: true } });
        expect(homes.requestsFor(path)).toHaveLength(1);
        expect(await executor.execute(actionId, signed, { ...context, surface: 'agent', authority: 'account_automation' })).toMatchObject({ ok: false });
        expect(homes.requestsFor(path)).toHaveLength(1);

        // Retarget changes the endpoint's delivery destination, while the enrolled verifier remains pinned.
        const moved = { lifetime: account.accountLifetime, enrollment, webhookEndpointId: target.endpointId,
            endpointRevision: target.endpointRevision + 1 };
        await expect(prepareInstalledPrivateWebhookCredential({ ...moved, operation: 'webhook.enroll',
            providerSigningSecret })).rejects.toMatchObject({ code: 'broker_scope_mismatch' });
        await expect(prepareInstalledPrivateWebhookCredential({ ...moved, operation: 'webhook.rotate',
            webhookEndpointId: 'different-endpoint', providerSigningSecret })).rejects.toMatchObject({ code: 'broker_scope_mismatch' });
        await expect(prepareInstalledPrivateWebhookCredential({ ...moved, operation: 'webhook.withdraw',
            enrollment: { ...enrollment, binding: { ...binding, accountId: 'different-account' } },
        })).rejects.toMatchObject({ code: 'broker_scope_mismatch' });
        const { signed: rotation } = await prepareInstalledPrivateWebhookCredential({ ...moved, operation: 'webhook.rotate',
            resourceRevision: binding.resourceRevision + 1, providerSigningSecret });
        expect(rotation.request).toMatchObject({ ...binding, ...target, resourceRevision: binding.resourceRevision + 1,
            operation: 'webhook.rotate' });
        const { signed: withdrawal } = await prepareInstalledPrivateWebhookCredential({ ...moved, operation: 'webhook.withdraw',
            resourceRevision: rotation.request.resourceRevision });
        expect(withdrawal.request).toMatchObject({ ...binding, ...target, resourceRevision: rotation.request.resourceRevision,
            operation: 'webhook.withdraw' });
        expect(withdrawal.request).not.toHaveProperty('envelope');
        await expect(verifyAccountMlDsa65(createPrivateWebhookSigningInputV1(withdrawal.request),
            decodeBase64(withdrawal.signature, 'base64url'), signingKey)).resolves.toBe(true);
        homes.answer(serverId, `POST ${path}`, { select: payload => {
            expect(payload).toEqual(withdrawal);
            return { body: { ok: true } };
        } });
        expect(await executor.execute(actionId, withdrawal, context)).toEqual({ ok: true, result: { ok: true } });
        expect(homes.requestsFor(path)).toHaveLength(2);
    } finally {
        seed.fill(0);
        key.secretKey.fill(0);
        account.dispose();
    }
});

it('signs webhook consent with the enrolled Plain Account key', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const homeId = 'srv_private_webhook_broker_plain';
    const accountId = 'owner';
    const serverId = await homes.addHome({
        name: 'Webhook private credential', serverUrl: 'https://plain-private-webhook-broker.test',
        serverIdentityId: homeId, accountId, currentAccount: true, active: false, accountEncryptionMode: 'plain',
    });
    const account = await captureLazyActionAccountContext(serverId);
    const key = await createXWingDraft11Recipient(new Uint8Array(32).fill(19));
    try {
        const accountSigningPublicKey = await withInstalledBrokerJobSigningSeed({
            homeId, accountId, credentials: account.credentials, encryptionMode: 'plain',
            isCurrent: () => account.accountLifetime.isCurrent(),
        }, true, async (_home, seed) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'));
        expect(accountSigningPublicKey).toBeTruthy();
        if (!accountSigningPublicKey) throw new Error('Expected the installed Plain Account key');
        const binding = { brokerId: 'broker-test', homeId, accountId, tenantId: 'tenant', projectId: 'project',
            resourceId: 'broker:webhook', resourceRevision: 1 };
        const target = { provider: 'github-hmac', routeId: 'route', endpointId: 'webhook-endpoint', endpointRevision: 1 };
        const wrappingKey = { keyId: 'test-wrap', publicKey: encodeBase64(key.publicKey, 'base64url') };
        const { signed } = await prepareInstalledPrivateWebhookCredential({
            lifetime: account.accountLifetime,
            enrollment: { v: 1, binding, target, wrappingKey, accountSigningPublicKey, proofLifetimeMs: 60_000 },
            operation: 'webhook.enroll', webhookEndpointId: target.endpointId, endpointRevision: target.endpointRevision,
            providerSigningSecret: 'synthetic-provider-webhook-secret',
        });
        expect(signed.request).toMatchObject({ ...binding, ...target, operation: 'webhook.enroll' });
        await expect(verifyAccountMlDsa65(createPrivateWebhookSigningInputV1(signed.request),
            decodeBase64(signed.signature, 'base64url'), decodeBase64(accountSigningPublicKey, 'base64url'))).resolves.toBe(true);
    } finally {
        key.secretKey.fill(0);
        account.dispose();
    }
});
