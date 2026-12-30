import { z } from 'zod/mini';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { openPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    PLUGIN_WEBHOOK_MAX_CONTENT_JSON_BYTES_V1, PLUGIN_WEBHOOK_MAX_RAW_BODY_BYTES_V1,
} from '@happier-dev/protocol/plugins/webhooks/deliveryV1';

import { PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, PRIVATE_WEBHOOK_VERIFICATION_PATH_V1,
    BrokerWebhookEventSubmissionV1Schema,
    OperatorSlackWebhookVerificationV1Schema, PrivateWebhookVerificationV1Schema, createPrivateWebhookSigningInputV1, SignedPrivateWebhookCredentialV1Schema,
    BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1, BrokerWebhookVerificationV1Schema, BrokerWebhookVerifierSettingsV1Schema,
    type BrokerWebhookVerifierReferenceV1, type PrivateWebhookBrokerPin,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { readPluginWebhookSignedVerifierV1, verifyPluginWebhookEvidenceV1, type VerifiedPluginWebhookEventV1 } from '@/app/plugins/webhooks/verifiers/catalog';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { parseSep3415WebhookPayload } from '@/app/plugins/webhooks/sep3415WebhookPayload';
import type { BrokerEventWorkflowTriggerV1, BrokerPermissionRefV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { openBrokerStoredEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, verifyBrokerRequest } from './runPrivateBrokerOperation';

function matchesPin(pin: unknown, { provider, routeId, endpointId, endpointRevision }: PrivateWebhookBrokerPin) {
    return createCanonicalJsonSigningInput(pin) === createCanonicalJsonSigningInput({ provider, routeId, endpointId, endpointRevision });
}

const webhookSecret = z.strictObject({ signingSecret: z.string().check(z.minLength(1)) });
type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;

export async function readPrivateWebhookVerifierEntry(store: Pick<Store, 'readEntries'>, reference: BrokerWebhookVerifierReferenceV1) {
    const [row] = await store.readEntries([reference.verifierEntryDigest]);
    if (!row || row.withdrawn
        || row.scope.homeId !== reference.homeId || row.scope.accountId !== reference.accountId
        || row.scope.brokerId !== reference.brokerId
        || row.scope.authenticationModeId !== BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1) return null;
    const pin = BrokerWebhookVerifierSettingsV1Schema.safeParse(row.scope.settings.webhookVerifier);
    if (!pin.success || pin.data.routeId !== reference.endpoint.routeId || pin.data.endpointId !== reference.endpoint.endpointId) return null;
    const verifier = readPluginWebhookSignedVerifierV1(pin.data.kind);
    return verifier?.evidence.kind === 'signed' ? { row, verifier } : null;
}

type SignedEvidence = NonNullable<ReturnType<typeof verifyPluginWebhookEvidenceV1>>;
type EventDispatch = (reference: BrokerWebhookVerifierReferenceV1, permission: BrokerPermissionRefV1,
    event: VerifiedPluginWebhookEventV1, evidence: SignedEvidence, now: number) => Promise<BrokerEventWorkflowTriggerV1 | ActionExecuteFailure | void>;

export function registerPrivateWebhookBroker(app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    settings: BrokerEntryKeyring & Readonly<{ brokerId: string;
        dispatchEvent?: EventDispatch;
        slackWebhook?: Readonly<{ opaqueRouteId: string; signingSecret: string }>;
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

    async function verifyOrdinary(reference: BrokerWebhookVerifierReferenceV1, rawBody: Uint8Array,
        headers: Readonly<Record<string, unknown>>, now: Date) {
        const credential = await readPrivateWebhookVerifierEntry(store, reference);
        if (!credential) return null;
        const { row, verifier } = credential;
        const secret = await openBrokerStoredEntrySecret(settings, row.scope, row.envelope, webhookSecret);
        const evidence = secret && verifyPluginWebhookEvidenceV1(verifier, secret.signingSecret, rawBody, { headers, now });
        return evidence && 'service' in row.scope.ref ? { evidence, verifier, service: row.scope.ref.service } : null;
    }

    app.post(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, { bodyLimit: PLUGIN_WEBHOOK_MAX_CONTENT_JSON_BYTES_V1 }, async (request, reply) => {
        const eventSubmission = BrokerWebhookEventSubmissionV1Schema.safeParse(request.body).data;
        const signed = eventSubmission ?? BrokerWebhookVerificationV1Schema.safeParse(request.body).data;
        const operator = signed ? undefined : OperatorSlackWebhookVerificationV1Schema.safeParse(request.body).data;
        const pilot = signed || operator ? undefined : PrivateWebhookVerificationV1Schema.safeParse(request.body).data;
        const input = signed ?? operator ?? pilot;
        if (!input) return reply.code(400).send(brokerUnavailable());
        const homeId = settings.authenticatedHome(request);
        if (!homeId || ('homeId' in input && (input.brokerId !== settings.brokerId || input.homeId !== homeId))) {
            return reply.code(403).send(brokerUnavailable());
        }
        const { rawBodyBase64 } = input;
        const rawBody = Buffer.from(rawBodyBase64, 'base64');
        if (rawBody.byteLength > PLUGIN_WEBHOOK_MAX_RAW_BODY_BYTES_V1 || rawBody.toString('base64') !== rawBodyBase64) {
            return reply.code(400).send(brokerUnavailable());
        }
        const refused = () => reply.code(403).send(brokerFailure('webhook_signature_refused'));
        const now = new Date();
        if ('operator' in input) {
            const config = settings.slackWebhook;
            if (!config || config.opaqueRouteId !== input.opaqueRouteId) return reply.code(503).send(brokerUnavailable());
            const verifier = readPluginWebhookSignedVerifierV1('slack_events_hmac_v1');
            const evidence = verifier && verifyPluginWebhookEvidenceV1(verifier, config.signingSecret, rawBody, { headers: input.headers, now });
            return evidence ? { ok: true, ...evidence } : refused();
        }
        if ('verifierEntryDigest' in input) {
            const credential = await verifyOrdinary(input, rawBody, input.headers, now).catch(() => undefined);
            if (credential === undefined) return reply.code(503).send(brokerUncertain());
            if (!credential) return refused();
            const { evidence, verifier, service } = credential;
            // An ordinary verification request ends here, before any permission lookup or write.
            if (!eventSubmission) return { ok: true, ...evidence };
            const dispatch = settings.dispatchEvent;
            if (!dispatch) return reply.code(503).send(brokerUnavailable());
            const { rawBodyBase64: _body, headers: _headers, eventPermissions, ...reference } = eventSubmission;
            const isSep3415 = service.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
                && service.localId === SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1;
            const parsedEvent = isSep3415 ? parseSep3415WebhookPayload(rawBody) : null;
            const event = isSep3415
                ? parsedEvent?.kind === 'event' ? { kind: parsedEvent.event.name, facts: { data: parsedEvent.event.data } } : null
                : verifier.projectEvent?.(rawBody, evidence.occurrenceId, now.getTime());
            const workflowTriggers: BrokerEventWorkflowTriggerV1[] = [];
            if (event) {
                for (const permission of eventPermissions) {
                    const outcome = await dispatch(reference, permission, event, evidence, now.getTime());
                    if (outcome && 'ok' in outcome) return reply.code(503).send(outcome);
                    if (outcome) workflowTriggers.push(outcome);
                }
            }
            return { ok: true, ...evidence, workflowTriggers };
        }
        // Older enrollments keep their existing pin and envelope until the App re-enrolls them.
        const { rawBodyBase64: _body, signature, provider, routeId, endpointId, endpointRevision, resourceRevision, ...scope } = input;
        const envelope = await store.readActiveCredentialEnvelope({ ...scope, resourceRevision }, { provider, routeId, endpointId, endpointRevision })
            .catch(() => null);
        if (envelope === null) return reply.code(503).send(brokerUncertain());
        const secret = envelope && await openPrivateBrokerCredentialV1(settings.key, { ...scope, resourceRevision }, envelope);
        const verifier = readPluginWebhookSignedVerifierV1('github_hmac_sha256_v1');
        const evidence = secret && verifier && verifyPluginWebhookEvidenceV1(verifier, secret, rawBody, {
            headers: { [verifier.signatureHeader]: signature }, now,
        });
        return evidence ? { ok: true, ...evidence } : refused();
    });
}
