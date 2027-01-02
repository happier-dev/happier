import { z } from 'zod/mini';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { GITHUB_APP_BROKER_SERVICE_V1 } from '@happier-dev/protocol/identity/githubApps';
import type { readHostedBrokerContributions } from '@/app/plugins/readHostedBrokerContributions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { GITHUB_MANAGED_APP_BROKER_MODES } from '@/app/integrations/github/githubScopedAppActionIds';
import { extractVerifiedGitHubInstallationIdV1 } from '@/app/plugins/webhooks/githubInstallationRouting';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { openPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    PLUGIN_WEBHOOK_MAX_CONTENT_JSON_BYTES_V1, PLUGIN_WEBHOOK_MAX_RAW_BODY_BYTES_V1,
} from '@happier-dev/protocol/plugins/webhooks/deliveryV1';

import { PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, PRIVATE_WEBHOOK_VERIFICATION_PATH_V1,
    BrokerWebhookEventSubmissionV1Schema, BrokerHomeVerifiedPushV1Schema,
    OperatorSlackWebhookVerificationV1Schema, PrivateWebhookVerificationV1Schema, createPrivateWebhookSigningInputV1, SignedPrivateWebhookCredentialV1Schema,
    BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1, BrokerWebhookVerificationV1Schema, BrokerWebhookVerifierSettingsV1Schema,
    SharedGitHubWebhookVerificationV1Schema, type SharedGitHubWebhookVerifierReferenceV1,
    type BrokerHostedPushEventAdmissionV1, type BrokerHostedPushApprovalV1, type BrokerHostedPushRefusalV1, type BrokerWebhookFilterRejectedTriggerV1,
    type BrokerWebhookTriggerOccurrenceV1,
    type BrokerWebhookVerifierReferenceV1, type PrivateWebhookBrokerPin,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { readPluginWebhookSignedVerifierV1, verifyPluginWebhookEvidenceV1, type VerifiedPluginWebhookEventV1 } from '@/app/plugins/webhooks/verifiers/catalog';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1, type McpEventEnvelopeV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { parseSep3415WebhookPayload } from '@/app/plugins/webhooks/sep3415WebhookPayload';
import type { BrokerEventWorkflowTriggerV1, BrokerPermissionRefV1, BrokerRentalEventProofV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { brokerEntrySecret, openBrokerStoredEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, verifyBrokerRequest } from './runPrivateBrokerOperation';

function matchesPin(pin: unknown, { provider, routeId, endpointId, endpointRevision }: PrivateWebhookBrokerPin) {
    return createCanonicalJsonSigningInput(pin) === createCanonicalJsonSigningInput({ provider, routeId, endpointId, endpointRevision });
}

const webhookSecret = z.strictObject({ signingSecret: z.string().check(z.minLength(1)) });
type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
export type ReadRepositoryWebhookProjector = ReturnType<typeof readHostedBrokerContributions>['readRepositoryWebhookProjector'];

export async function readPrivateWebhookVerifierEntry(store: Pick<Store, 'readEntries'>, reference: BrokerWebhookVerifierReferenceV1) {
    const [row] = await store.readEntries([reference.verifierEntryDigest]);
    if (!row || row.withdrawn
        || row.scope.homeId !== reference.homeId || row.scope.accountId !== reference.accountId
        || row.scope.brokerId !== reference.brokerId
        || row.scope.authenticationModeId !== BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1) return null;
    const pin = BrokerWebhookVerifierSettingsV1Schema.safeParse(row.scope.settings.webhookVerifier);
    if (!pin.success || pin.data.routeId !== reference.endpoint.routeId || pin.data.endpointId !== reference.endpoint.endpointId) return null;
    const verifier = readPluginWebhookSignedVerifierV1(pin.data.kind);
    return verifier && (pin.data.homeToken ? verifier.evidence.kind === 'shared-token' : verifier.evidence.kind === 'signed')
        ? { row, verifier, repositoryOrigin: pin.data.repositoryOrigin, homeToken: pin.data.homeToken } : null;
}

export async function readSharedGitHubWebhookVerifierEntry(store: Pick<Store, 'readEntries'>,
    reference: Pick<SharedGitHubWebhookVerifierReferenceV1, 'homeId' | 'brokerId' | 'entryDigest'>) {
    const [row] = await store.readEntries([reference.entryDigest]);
    if (!row || row.withdrawn || !('owner' in row.scope) || row.scope.owner?.kind !== 'home' || !('service' in row.scope.ref)
        || row.scope.homeId !== reference.homeId || row.scope.brokerId !== reference.brokerId
        || buildQualifiedPluginContributionKey(row.scope.ref.service) !== buildQualifiedPluginContributionKey(GITHUB_APP_BROKER_SERVICE_V1)
        || !GITHUB_MANAGED_APP_BROKER_MODES[GITHUB_APP_BROKER_SERVICE_V1.localId].some(mode => mode === row.scope.authenticationModeId)) {
        return null;
    }
    const verifier = readPluginWebhookSignedVerifierV1('github_hmac_sha256_v1');
    return verifier && { row, verifier };
}

type SignedEvidence = NonNullable<ReturnType<typeof verifyPluginWebhookEvidenceV1>>;
type WebhookEvent = VerifiedPluginWebhookEventV1 & Readonly<{ sep3415?: McpEventEnvelopeV1 }>;
type EventDispatch = (reference: BrokerWebhookVerifierReferenceV1, permission: BrokerPermissionRefV1,
    event: WebhookEvent, evidence: SignedEvidence & { homeApprovalOnly?: true }, now: number) =>
        Promise<BrokerEventWorkflowTriggerV1 | BrokerHostedPushEventAdmissionV1 | BrokerHostedPushApprovalV1
            | { triggerOccurrence: BrokerWebhookTriggerOccurrenceV1; rentalEvent: BrokerRentalEventProofV1 }
            | { triggerOccurrence: BrokerWebhookTriggerOccurrenceV1; filterRejectedTrigger: BrokerWebhookFilterRejectedTriggerV1 }
            | { hostedPushRefusal: BrokerHostedPushRefusalV1 } | ActionExecuteFailure | void>;

async function dispatchBrokerWebhookEvent(
    reply: FastifyReply, dispatch: EventDispatch | undefined, reference: BrokerWebhookVerifierReferenceV1,
    permissions: readonly BrokerPermissionRefV1[], event: WebhookEvent | null | undefined,
    evidence: SignedEvidence, now: number, homeApprovalOnly?: true,
) {
    if (!dispatch) return reply.code(503).send(brokerUnavailable());
    const workflowTriggers: BrokerEventWorkflowTriggerV1[] = [];
    const rentalEvents: BrokerRentalEventProofV1[] = [];
    const filterRejectedTriggers: BrokerWebhookFilterRejectedTriggerV1[] = [];
    const triggerOccurrences: BrokerWebhookTriggerOccurrenceV1[] = [];
    const hostedPush: BrokerHostedPushEventAdmissionV1[] = [];
    const hostedPushApprovals: BrokerHostedPushApprovalV1[] = [];
    const hostedPushRefusals: BrokerHostedPushRefusalV1[] = [];
    let retry: ActionExecuteFailure | undefined;
    if (event) {
        for (const permission of permissions) {
            const outcome = await dispatch(reference, permission, event, homeApprovalOnly ? { ...evidence, homeApprovalOnly } : evidence, now).catch(brokerUncertain);
            if (!outcome) continue;
            if ('triggerOccurrence' in outcome) triggerOccurrences.push(outcome.triggerOccurrence);
            if ('ok' in outcome) retry ??= outcome;
            else if ('rentalEvent' in outcome) rentalEvents.push(outcome.rentalEvent);
            else if ('filterRejectedTrigger' in outcome) filterRejectedTriggers.push(outcome.filterRejectedTrigger);
            else if ('credentialDigest' in outcome) hostedPushApprovals.push(outcome);
            else if ('hostedPushRefusal' in outcome) hostedPushRefusals.push(outcome.hostedPushRefusal);
            else if ('operationId' in outcome) hostedPush.push(outcome);
            else workflowTriggers.push(outcome);
        }
    }
    // A Home workflow delivery seals the complete trigger list. On retry it must still be able to publish that list.
    // Shared GitHub admissions are independently recorded by operation ID and can be returned on a partial failure.
    if (retry && hostedPush.length === 0) return reply.code(503).send(retry);
    const result = { ok: true, ...evidence, workflowTriggers, ...(rentalEvents.length ? { rentalEvents } : {}), ...(hostedPush.length > 0 ? { hostedPush } : {}),
        ...(filterRejectedTriggers.length ? { filterRejectedTriggers } : {}),
        ...(triggerOccurrences.length ? { triggerOccurrences } : {}),
        ...(hostedPushApprovals.length > 0 ? { hostedPushApprovals } : {}),
        ...(hostedPushRefusals.length > 0 ? { hostedPushRefusals } : {}) };
    return retry ? reply.code(503).send(result) : result;
}

export function registerPrivateWebhookBroker(app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    settings: BrokerEntryKeyring & Readonly<{ brokerId: string;
        dispatchEvent?: EventDispatch;
        readRepositoryWebhookProjector: ReadRepositoryWebhookProjector;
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
        if (!credential || credential.homeToken) return null;
        const { row, verifier } = credential;
        const secret = await openBrokerStoredEntrySecret(settings, row.scope, row.envelope, webhookSecret);
        const evidence = secret && verifyPluginWebhookEvidenceV1(verifier, secret.signingSecret, rawBody, { headers, now });
        return evidence && 'service' in row.scope.ref
            ? { evidence, verifier, service: row.scope.ref.service, repositoryOrigin: credential.repositoryOrigin } : null;
    }

    app.post(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, { bodyLimit: PLUGIN_WEBHOOK_MAX_CONTENT_JSON_BYTES_V1 }, async (request, reply) => {
        const homeVerified = BrokerHomeVerifiedPushV1Schema.safeParse(request.body).data;
        if (homeVerified) {
            const { homeVerifiedOccurrence, push, eventPermissions, ...reference } = homeVerified;
            if (reference.homeId !== settings.authenticatedHome(request) || reference.brokerId !== settings.brokerId) {
                return reply.code(403).send(brokerUnavailable());
            }
            const credential = await readPrivateWebhookVerifierEntry(store, reference).catch(() => undefined);
            if (credential === undefined) return reply.code(503).send(brokerUncertain());
            if (!credential?.homeToken || !('service' in credential.row.scope.ref)
                || !await settings.readRepositoryWebhookProjector(credential.row.scope.ref.service, credential.verifier.kind)) {
                return reply.code(403).send(brokerUnavailable());
            }
            return dispatchBrokerWebhookEvent(reply, settings.dispatchEvent, reference, eventPermissions,
                { kind: 'push', facts: push }, { occurrenceId: homeVerifiedOccurrence }, Date.now(), true);
        }
        const eventSubmission = BrokerWebhookEventSubmissionV1Schema.safeParse(request.body).data;
        const signed = eventSubmission ?? BrokerWebhookVerificationV1Schema.safeParse(request.body).data;
        const operator = signed ? undefined : OperatorSlackWebhookVerificationV1Schema.safeParse(request.body).data;
        const sharedGithub = signed || operator ? undefined : SharedGitHubWebhookVerificationV1Schema.safeParse(request.body).data;
        const pilot = signed || operator || sharedGithub ? undefined : PrivateWebhookVerificationV1Schema.safeParse(request.body).data;
        const input = signed ?? operator ?? sharedGithub ?? pilot;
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
        if ('operator' in input && input.operator === 'github') {
            const credential = await readSharedGitHubWebhookVerifierEntry(store, input).catch(() => undefined);
            if (credential === undefined) return reply.code(503).send(brokerUncertain());
            if (!credential) return refused();
            const { row, verifier } = credential;
            const secret = await openBrokerStoredEntrySecret(settings, row.scope, row.envelope, brokerEntrySecret);
            const key = secret?.credentialValues.webhookSecret;
            const evidence = key && verifyPluginWebhookEvidenceV1(verifier, key, rawBody, { headers: input.headers, now });
            if (!evidence) return refused();
            if (!input.event) return { ok: true, ...evidence };
            const { accountId, endpoint, eventPermissions } = input.event;
            const reference: BrokerWebhookVerifierReferenceV1 = {
                v: input.v, accountId, homeId, brokerId: input.brokerId, endpoint, verifierEntryDigest: input.entryDigest,
            };
            const installation = extractVerifiedGitHubInstallationIdV1(rawBody);
            const event = verifier.projectEvent?.(rawBody, evidence.occurrenceId, now.getTime());
            const projected = installation.ok && !installation.uninstall && event
                ? { ...event, facts: { ...event.facts, githubInstallationId: installation.installationId } } : null;
            return dispatchBrokerWebhookEvent(reply, settings.dispatchEvent, reference, eventPermissions, projected, evidence, now.getTime());
        }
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
            const { evidence, verifier, service, repositoryOrigin } = credential;
            // An ordinary verification request ends here, before any permission lookup or write.
            if (!eventSubmission) return { ok: true, ...evidence };
            const { rawBodyBase64: _body, headers: _headers, eventPermissions, ...reference } = eventSubmission;
            const isSep3415 = service.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
                && service.localId === SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1;
            const parsedEvent = isSep3415 ? parseSep3415WebhookPayload(rawBody) : null;
            const event = isSep3415
                ? parsedEvent?.kind === 'event' ? { kind: parsedEvent.event.name, facts: { data: parsedEvent.event.data }, sep3415: parsedEvent.event } : null
                : verifier.projectEvent
                    ? verifier.projectEvent(rawBody, evidence.occurrenceId, now.getTime())
                    : (await settings.readRepositoryWebhookProjector(service, verifier.kind))?.({ rawBody,
                        occurrenceId: evidence.occurrenceId, verifiedAt: now.getTime(), signedAt: evidence.signedAt, repositoryOrigin });
            return dispatchBrokerWebhookEvent(reply, settings.dispatchEvent, reference, eventPermissions, event, evidence, now.getTime());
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
