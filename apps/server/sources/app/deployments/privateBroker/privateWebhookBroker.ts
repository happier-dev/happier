import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { openPrivateBrokerCredentialV1, type PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    PLUGIN_WEBHOOK_MAX_CONTENT_JSON_BYTES_V1, PLUGIN_WEBHOOK_MAX_RAW_BODY_BYTES_V1,
} from '@happier-dev/protocol/plugins/webhooks/deliveryV1';

import { PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, PRIVATE_WEBHOOK_VERIFICATION_PATH_V1,
    PrivateWebhookVerificationV1Schema, createPrivateWebhookSigningInputV1, SignedPrivateWebhookCredentialV1Schema,
    type PrivateWebhookBrokerPin,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { readPluginWebhookSignedVerifierV1 } from '@/app/plugins/webhooks/verifiers/catalog';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, verifyBrokerRequest } from './runPrivateBrokerOperation';

function matchesPin(pin: unknown, { provider, routeId, endpointId, endpointRevision }: PrivateWebhookBrokerPin) {
    return createCanonicalJsonSigningInput(pin) === createCanonicalJsonSigningInput({ provider, routeId, endpointId, endpointRevision });
}

export function registerPrivateWebhookBroker(app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    settings: Readonly<{ brokerId: string; key: PrivateBrokerPublicKeyV1 & { privateKey: Uint8Array };
        authenticatedHome: (request: FastifyRequest) => string | undefined }>) {
    app.post(PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, async (request, reply) => {
        const parsed = SignedPrivateWebhookCredentialV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());
        const { request: input, signature } = parsed.data;
        if (input.brokerId !== settings.brokerId || input.homeId !== settings.authenticatedHome(request)) {
            return reply.code(403).send(brokerUnavailable());
        }
        const binding = await store.read(input.resourceId).catch(() => null);
        if (binding === null) return reply.code(503).send(brokerUncertain());
        if (!binding || !matchesPin(binding.target, input)) return reply.code(403).send(brokerUnavailable());
        const message = createPrivateWebhookSigningInputV1(input);
        const refusal = await verifyBrokerRequest(binding, input, signature, message);
        if (refusal) return reply.code(refusal.status).send(refusal.result);
        const { resourceId, resourceRevision } = input;
        if (input.operation !== 'webhook.withdraw' && !await openPrivateBrokerCredentialV1(settings.key, input, input.envelope)) {
            return reply.code(400).send(brokerUnavailable());
        }
        const committed = await store.mutate(input.operation === 'webhook.withdraw'
            ? { resourceId, resourceRevision: resourceRevision + 1, operation: 'withdraw' }
            : { resourceId, resourceRevision, operation: input.operation === 'webhook.enroll' ? 'enroll' : 'rotate', envelope: input.envelope })
            .catch(() => null);
        if (committed === null) return reply.code(503).send(brokerUncertain());
        return committed ? { ok: true } : reply.code(409).send(brokerUnavailable());
    });

    app.post(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, { bodyLimit: PLUGIN_WEBHOOK_MAX_CONTENT_JSON_BYTES_V1 }, async (request, reply) => {
        const parsed = PrivateWebhookVerificationV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());
        const { rawBodyBase64, signature, provider, routeId, endpointId, endpointRevision, resourceRevision, ...scope } = parsed.data;
        if (scope.brokerId !== settings.brokerId || scope.homeId !== settings.authenticatedHome(request)) {
            return reply.code(403).send(brokerUnavailable());
        }
        const rawBody = Buffer.from(rawBodyBase64, 'base64');
        if (rawBody.byteLength > PLUGIN_WEBHOOK_MAX_RAW_BODY_BYTES_V1 || rawBody.toString('base64') !== rawBodyBase64) {
            return reply.code(400).send(brokerUnavailable());
        }
        const envelope = await store.readActiveCredentialEnvelope({ ...scope, resourceRevision }, { provider, routeId, endpointId, endpointRevision })
            .catch(() => null);
        if (envelope === null) return reply.code(503).send(brokerUncertain());
        const secret = envelope && await openPrivateBrokerCredentialV1(settings.key, { ...scope, resourceRevision }, envelope);
        if (!secret) return reply.code(403).send(brokerFailure("webhook_signature_refused"));
        const nativeVerifier = readPluginWebhookSignedVerifierV1('github_hmac_sha256_v1')!.createVerifier(secret);
        nativeVerifier.update(rawBody);
        if (!nativeVerifier.verify(signature)) return reply.code(403).send(brokerFailure("webhook_signature_refused"));
        // GitHub signs the body only. Its delivery ID header cannot create a new occurrence.
        return { ok: true, occurrenceId: createHash('sha256').update(rawBody).digest('hex') };
    });
}
