
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import {
    PrivateWebhookEnrollmentPackageV1Schema,
    SignedPrivateWebhookCredentialV1Schema,
    createPrivateWebhookSigningInputV1,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState } from '@/sync/domains/state/persistentUiState';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { signBrokerConsentWithInstalledAccount } from '@/sync/domains/workflows/hostedDataViewBroker';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { HappyError } from '@/utils/errors/errors';

function refuse(code: string): never {
    throw new HappyError(code, false, { code });
}

const localEnrollments = createPersistentUiState('private-webhook-enrollment-v1', value => {
    const parsed = PrivateWebhookEnrollmentPackageV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}, { syncWebKeys: false });

export function readPrivateWebhookEnrollment(lifetime: ServerAccountScopeLifetime, webhookEndpointId: string) {
    return localEnrollments.read(serverAccountScopedResourceKey(lifetime.scope, webhookEndpointId));
}

export async function discardPrivateWebhookEnrollment(
    lifetime: ServerAccountScopeLifetime,
    webhookEndpointId: string,
    usedEnrollment: NonNullable<ReturnType<typeof readPrivateWebhookEnrollment>>,
) {
    const key = serverAccountScopedResourceKey(lifetime.scope, webhookEndpointId);
    if (localEnrollments.read(key) === usedEnrollment) localEnrollments.removeStrict(key);
}

export async function retainPrivateWebhookEnrollment(lifetime: ServerAccountScopeLifetime,
    attempt: Awaited<ReturnType<typeof prepareInstalledPrivateWebhookCredential>>) {
    const { endpointId, operation } = attempt.signed.request;
    const key = serverAccountScopedResourceKey(lifetime.scope, endpointId);
    if (operation === 'webhook.withdraw') localEnrollments.removeStrict(key);
    else localEnrollments.setStrict(key, attempt.enrollment);
}

/** The trusted installed client seals the reviewed provider secret and signs the exact endpoint. */
export async function prepareInstalledPrivateWebhookCredential(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    enrollment: unknown;
    webhookEndpointId: string;
    endpointRevision: number;
    resourceRevision?: number;
    operation: 'webhook.enroll' | 'webhook.rotate' | 'webhook.withdraw';
    providerSigningSecret?: string;
    signal?: AbortSignal;
}>) {
    const { lifetime, operation, providerSigningSecret, signal } = input;
    if (readInstalledBrokerClient() === null || !lifetime.isCurrent()) refuse('broker_signer_unavailable');
    const enrollment = PrivateWebhookEnrollmentPackageV1Schema.safeParse(input.enrollment);
    if (!enrollment.success) refuse('broker_scope_mismatch');
    const { binding, target, wrappingKey, accountSigningPublicKey, proofLifetimeMs } = enrollment.data;
    // Enrollment pins the current revision. Rotation and withdrawal use the enrolled revision.
    if (target.endpointId !== input.webhookEndpointId || binding.accountId !== lifetime.scope.accountId
        || (operation === 'webhook.enroll' && target.endpointRevision !== input.endpointRevision)) {
        refuse('broker_scope_mismatch');
    }
    if (operation === 'webhook.withdraw' ? providerSigningSecret !== undefined : !providerSigningSecret) refuse('invalid_input');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        account.assertCurrent();
        if (account.serverIdentityId !== binding.homeId) refuse('broker_scope_mismatch');
        const resourceRevision = input.resourceRevision ?? binding.resourceRevision;
        const scope = { ...binding, resourceRevision };
        const publicKey = decodeCanonicalBase64UrlFixedLength(wrappingKey.publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
        if (!publicKey) refuse('broker_scope_mismatch');
        const envelope = providerSigningSecret
            ? await sealPrivateBrokerCredentialV1({ keyId: wrappingKey.keyId, publicKey }, scope, providerSigningSecret, getRandomBytes)
            : undefined;
        const issuedAt = Date.now();
        const request = SignedPrivateWebhookCredentialV1Schema.shape.request.parse({ ...scope, ...target,
            operation, issuedAt, expiresAt: issuedAt + proofLifetimeMs, ...(envelope ? { envelope } : {}) });
        const signature = await signBrokerConsentWithInstalledAccount(account, binding, accountSigningPublicKey,
            createPrivateWebhookSigningInputV1(request), signal);
        if (!signature) refuse('broker_signer_unavailable');
        account.assertCurrent();
        return { enrollment: enrollment.data, signed: { request, signature } };
    } finally {
        account.dispose();
    }
}
