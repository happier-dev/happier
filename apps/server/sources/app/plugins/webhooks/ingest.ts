import { PluginWebhookBrokerSealedContentV2Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import type { BrokerEventWorkflowTriggerV1, BrokerRentalEventProofV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHash, randomUUID } from 'node:crypto';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { readHostedBrokerContributions } from '@/app/plugins/readHostedBrokerContributions';
import { PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, BrokerRepositoryPushFactsV1Schema, BrokerWebhookEventResultV1Schema, PrivateWebhookVerificationV1Schema,
    BrokerWebhookVerificationResultV1Schema, PrivateWebhookVerificationResultV1Schema,
    type BrokerHostedPushEventAdmissionV1, type BrokerHostedPushApprovalV1, type BrokerHostedPushRefusalV1, type BrokerWebhookFilterRejectedTriggerV1, type BrokerWebhookTriggerOccurrenceV1, type SharedGitHubWebhookVerifierReferenceV1, type StoredPrivateWebhookReferenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { submitPrivateBrokerRequest, submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { PluginWebhookDeliveryContentV1Schema, PluginWebhookSelectedHeaderV1Schema } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';

import { readGitHubAppRegistrationRuntime } from "@/app/integrations/github/githubManagedAppLifecycle";
import { readAccountSealRecipientInTx, type AccountSealRecipient } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { inReadSnapshot } from "@/storage/inTx";

import { recordPluginWebhookHeartbeatReceiptV1 } from "./heartbeat";
import { readPluginWebhookVerificationCredentialsV1 } from "./credentialStore";
import { admitPluginWebhookDeliveryV1 } from "./deliveryStore";
import { createPluginWebhookDeliveryIdentityDigestV1 } from "./deliveryIdentity";
import { releaseVerifiedPluginWebhookInstallationV1 } from "./endpointStore";
import { extractVerifiedGitHubInstallationIdV1 } from "./githubInstallationRouting";
import { readHomeGithubAppConfiguration } from "./homeGithubApp";
import { requiresPrivateSlackWebhookVerification, resolveHomeSlackInstallationRoute } from "./homeSlackWebhookInstallation";
import { publishHostedTelegramStatusNotice } from "./hostedTelegramStatusNotice";
import { PLUGIN_WEBHOOK_INGRESS_DEADLINE_MS_V1 } from "./policy";
import {
    findActivePluginWebhookRouteV1,
    readEnabledSharedGitHubEndpointPermissionsV1,
    resolveActivePluginWebhookEndpointV1,
    type ActivePluginWebhookEndpointV1,
    type ActivePluginWebhookRouteV1,
} from "./routeStore";
import {
    createPluginWebhookStoredEnvelopeV1,
    type PluginWebhookStoredEnvelopeReadyV1,
} from "./storedEnvelope";
import { PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1, readPluginWebhookSignatureHeadersV1, readPluginWebhookSignedVerifierV1, type VerifiedBodyInstallationV1, type VerifiedPluginWebhookSenderV1 } from "./verifiers/catalog";
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, type PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { decidePluginWebhookSenderV1, requiresProviderInstallationIdV1 } from "./routingKind";
import type { MachineDaemonPresenceSocketServer } from "@/app/machines/machineDaemonPresence";
import { admitVerifiedSep3415WebhookEndpointV1 } from "./sep3415WebhookIngress";
import { isSep3415WebhookContributionV1 } from "./sep3415SubscriptionMetadata";
import { buildSep3415EventDedupeKeyV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { PluginWebhookCommittedDeliveryWakeV1 } from "./wake";
import { checkAdmittedResendDeliveryForWake } from "./resendEmailWake";

const PROVIDER_DELIVERY_ID_PATTERN_V1 = /^[A-Za-z0-9._:-]{1,128}$/u;
const hostedOperations = readHostedBrokerContributions([]);
const CONTENT_TYPE_PATTERN_V1 = /^[!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+$/u;


type AdmissionResultV1 = Awaited<ReturnType<typeof admitPluginWebhookDeliveryV1>>;

export type PluginWebhookIngestDependenciesV1 = Readonly<{
    findRoute: (opaqueRouteId: string) => Promise<ActivePluginWebhookRouteV1 | null>;
    readCredentials: (params: Readonly<{ routeId: string; now?: Date; hostedHomeToken?: true }>) => Promise<ReadonlyArray<Readonly<{
        credentialVersionId: string;
        secret: string;
    }>>>;
    parseInstallationId: (rawBody: Uint8Array) => Readonly<{ installationId: string; uninstall?: true }> | null;
    resolveEndpoint: (params: Readonly<{
        routeId: string;
        routingKind: "accountEndpoint" | "providerInstallation";
        providerInstallationId?: string;
        providerParentInstallationId?: string;
    }>) => Promise<ActivePluginWebhookEndpointV1 | null>;
    readSealRecipient: (accountId: string) => Promise<AccountSealRecipient>;
    admitDelivery: (params: Readonly<{
        endpointId: string;
        expectedEndpointRevision: number;
        routeId: string;
        verifierKind: PluginWebhookVerifierV1['kind'];
        credentialVersionId?: string;
        privateCredential?: StoredPrivateWebhookReferenceV1;
        sharedGithubVerifier?: SharedGitHubWebhookVerifierReferenceV1;
        providerDeliveryId?: string;
        sep3415ReplayCursor?: string;
        deliveryIdentityDigest: string;
        stored: PluginWebhookStoredEnvelopeReadyV1;
        now?: Date;
        deadlineAtMs?: number;
        signal?: AbortSignal;
        onCommittedWake?: (wake: PluginWebhookCommittedDeliveryWakeV1) => void;
    }>) => Promise<AdmissionResultV1>;
    admitSep3415Endpoint?: typeof admitVerifiedSep3415WebhookEndpointV1;
}>;

const DEFAULT_DEPENDENCIES: PluginWebhookIngestDependenciesV1 = {
    findRoute: findActivePluginWebhookRouteV1,
    readCredentials: readPluginWebhookVerificationCredentialsV1,
    parseInstallationId(rawBody) {
        const parsed = extractVerifiedGitHubInstallationIdV1(rawBody);
        return parsed.ok ? parsed : null;
    },
    resolveEndpoint: resolveActivePluginWebhookEndpointV1,
    async readSealRecipient(accountId) {
        return await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, accountId, { untilComputersReady: true }));
    },
    admitDelivery: admitPluginWebhookDeliveryV1,
    admitSep3415Endpoint: admitVerifiedSep3415WebhookEndpointV1,
};

function readSingleHeader(headers: Readonly<Record<string, unknown>>, name: string): string | null {
    const value = headers[name] ?? headers[name.toLowerCase()];
    return typeof value === "string" ? value : null;
}

function normalizeContentType(value: string | null): string | null {
    if (!value) return null;
    const mediaType = value.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    return mediaType.length <= 128 && CONTENT_TYPE_PATTERN_V1.test(mediaType) ? mediaType : null;
}

export type PluginWebhookIngestResultV1 =
    | Readonly<{ kind: "accepted"; deliveryId: string; duplicate: boolean; hostedStatusNotice?: Promise<void> }>
    | Readonly<{ kind: "challenge"; challenge: string }>
    | Readonly<{ kind: "receiptAccepted" }>
    | Readonly<{ kind: "rejected"; statusCode: 400 | 401 | 404 | 405 | 503; code: "invalid_payload" | "unauthorized" | "not_found" | "method_not_allowed" | "unavailable" }>
    | Readonly<{ kind: "rejected"; statusCode: 429; code: "quotaExceeded" }>
    | Readonly<{ kind: "rejected"; statusCode: 403; code: "always_on_required" }>;

function projectDeliveryAdmissionRefusal(
    admitted: Exclude<AdmissionResultV1, { kind: "admitted" | "duplicate" }>,
): Extract<PluginWebhookIngestResultV1, { kind: "rejected" }> {
    if (admitted.kind === "alwaysOnRequired") return { kind: "rejected", statusCode: 403, code: "always_on_required" };
    if (admitted.kind === "quotaExceeded") return { kind: "rejected", statusCode: 429, code: "quotaExceeded" };
    return admitted.kind === "endpointUnavailable"
        ? { kind: "rejected", statusCode: 404, code: "not_found" }
        : { kind: "rejected", statusCode: 503, code: "unavailable" };
}

export type VerifiedPluginWebhookSignatureV1 = Readonly<{
    route: ActivePluginWebhookRouteV1;
    providerDeliveryId: string;
    credentialVersionId?: string;
    privateCredential?: StoredPrivateWebhookReferenceV1;
    sharedGithubVerifier?: SharedGitHubWebhookVerifierReferenceV1;
    resolvedEndpoint?: ActivePluginWebhookEndpointV1 | null;
    brokerWorkflowTriggers?: readonly BrokerEventWorkflowTriggerV1[];
    brokerRentalEvents?: readonly BrokerRentalEventProofV1[];
    brokerFilterRejectedTriggers?: readonly BrokerWebhookFilterRejectedTriggerV1[];
    brokerTriggerOccurrences?: readonly BrokerWebhookTriggerOccurrenceV1[];
    brokerHostedPush?: readonly BrokerHostedPushEventAdmissionV1[];
    brokerHostedPushRefusals?: readonly BrokerHostedPushRefusalV1[];
    brokerHostedPushApprovals?: readonly BrokerHostedPushApprovalV1[];
    brokerRetryRequired?: true;
    installation?: VerifiedBodyInstallationV1;
    providerParentInstallationId?: string;
    sender?: VerifiedPluginWebhookSenderV1;
    telegramStatusNoticeChatId?: string;
}>;

type SignatureVerification = VerifiedPluginWebhookSignatureV1
    | Extract<PluginWebhookIngestResultV1, { kind: "challenge" | "rejected" }> | null;

export type PreparedPluginWebhookSignatureVerifierV1 = Readonly<{
    verifier: Readonly<{
        route: ActivePluginWebhookRouteV1;
        update(chunk: Uint8Array): void;
        verify(rawBody: Uint8Array): SignatureVerification | Promise<SignatureVerification>;
    }>;
}>;

export type PluginWebhookSignaturePreparationResultV1 =
    | Readonly<{ kind: "recordReceiptOnly"; route: ActivePluginWebhookRouteV1 }>
    | (Readonly<{ kind: "ready" }> & PreparedPluginWebhookSignatureVerifierV1)
    | Extract<PluginWebhookIngestResultV1, { kind: "rejected" }>;

export async function preparePluginWebhookSignatureVerifierV1(params: Readonly<{
    opaqueRouteId: string;
    method?: string;
    env?: NodeJS.ProcessEnv;
    headers: Readonly<Record<string, unknown>>;
    signal?: AbortSignal;
    now?: Date;
    dependencies?: PluginWebhookIngestDependenciesV1;
}>): Promise<PluginWebhookSignaturePreparationResultV1> {
    const dependencies = params.dependencies ?? DEFAULT_DEPENDENCIES;
    const now = params.now ?? new Date();
    const unavailableIfAborted = (): Extract<PluginWebhookIngestResultV1, { kind: "rejected" }> | null => (
        params.signal?.aborted
            ? { kind: "rejected", statusCode: 503, code: "unavailable" }
            : null
    );
    const beforeRoute = unavailableIfAborted();
    if (beforeRoute) return beforeRoute;
    const route = await dependencies.findRoute(params.opaqueRouteId);
    const afterRoute = unavailableIfAborted();
    if (afterRoute) return afterRoute;
    if (!route) return { kind: "rejected", statusCode: 404, code: "not_found" };

    if (route.verifierKind === "capabilityUrl_v1") {
        if (route.capabilityDelivery !== "handler") return { kind: "recordReceiptOnly", route };
        if (params.method === "GET") return { kind: "rejected", statusCode: 405, code: "method_not_allowed" };
        // The opaque URL authenticates this delivery. Named monitors provide no
        // universal delivery id; status/replay dedupe belongs to their observer.
        const providerDeliveryId = randomUUID();
        let finalized = false;
        return { kind: "ready", verifier: { route, update() {}, verify() {
            if (finalized) return null;
            finalized = true;
            return { route, providerDeliveryId };
        } } };
    }
    if (params.method === "GET") return { kind: "rejected", statusCode: 405, code: "method_not_allowed" };
    const signed = readPluginWebhookSignedVerifierV1(route.verifierKind);
    if (!signed) return { kind: "rejected", statusCode: 401, code: "unauthorized" };
    const headerDeliveryId = signed.deliveryIdHeader
        ? readSingleHeader(params.headers, signed.deliveryIdHeader)
        : undefined;
    const signatureHeader = readSingleHeader(params.headers, signed.signatureHeader);
    const env = params.env ?? process.env;
    if (route.verifierKind === 'telegram_secret_token_v1' && isHappierCloudCredentialDeployment(env)) {
        return { kind: 'rejected', statusCode: 503, code: 'unavailable' };
    }
    const privateSlack = route.verifierKind === 'slack_events_hmac_v1' && requiresPrivateSlackWebhookVerification(env);
    const sharedGithub = route.sharedGithub;
    if (!sharedGithub && route.verifierKind === "github_hmac_sha256_v1" && route.routingKind === "providerInstallation") {
        const configuredApp = readHomeGithubAppConfiguration(env);
        if (configuredApp?.opaqueRouteId === params.opaqueRouteId) {
            const app = await readGitHubAppRegistrationRuntime(configuredApp.registrationId);
            if (app.status !== "resolved" || app.runtime.registration.owner.kind !== "home" || app.runtime.secrets.broker) {
                return { kind: "rejected", statusCode: 503, code: "unavailable" };
            }
        }
    }
    if (sharedGithub) {
        const signal = params.signal ?? AbortSignal.timeout(PLUGIN_WEBHOOK_INGRESS_DEADLINE_MS_V1);
        let finalized = false;
        return { kind: "ready", verifier: { route, update() {}, async verify(rawBody) {
            if (finalized) return null;
            finalized = true;
            // The unsigned installation is a lookup hint. No result or effect
            // escapes before the Broker verifies the body and its installation.
            const installation = dependencies.parseInstallationId(rawBody);
            const endpoint = installation && !installation.uninstall ? await dependencies.resolveEndpoint({
                routeId: route.routeId, routingKind: route.routingKind, providerInstallationId: installation.installationId,
            }) : null;
            const eventPermissions = endpoint ? await readEnabledSharedGitHubEndpointPermissionsV1(endpoint) : undefined;
            const request = {
                ...sharedGithub.reference, rawBodyBase64: encodeBase64(rawBody, "base64"),
                headers: readPluginWebhookSignatureHeadersV1(signed, params.headers),
            };
            const eventResponse = endpoint && eventPermissions && eventPermissions.length > 0
                ? await submitPrivateBrokerRequestWithStatus(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, {
                    ...request, event: { accountId: endpoint.accountId, eventPermissions, endpoint: {
                        routeId: route.routeId, endpointId: endpoint.endpointId, endpointRevision: endpoint.revision,
                    } },
                }, BrokerWebhookEventResultV1Schema, signal, env) : undefined;
            const event = eventResponse?.body;
            const response = event ?? (await submitPrivateBrokerRequestWithStatus(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1,
                request, BrokerWebhookVerificationResultV1Schema, signal, env)).body;
            if (!response.ok) return response.errorCode === 'webhook_signature_refused'
                ? null : { kind: "rejected", statusCode: 503, code: "unavailable" };
            return { route, providerDeliveryId: response.occurrenceId, sharedGithubVerifier: sharedGithub.reference,
                resolvedEndpoint: endpoint, ...(installation ? { installation } : {}),
                ...(event?.ok && event.workflowTriggers.length > 0 ? { brokerWorkflowTriggers: event.workflowTriggers } : {}),
                ...(event?.ok && event.hostedPush ? { brokerHostedPush: event.hostedPush } : {}),
                ...(event?.ok && event.hostedPushRefusals ? { brokerHostedPushRefusals: event.hostedPushRefusals } : {}),
                ...(event?.ok && event.hostedPushApprovals ? { brokerHostedPushApprovals: event.hostedPushApprovals } : {}),
                ...(eventResponse?.status === 503 ? { brokerRetryRequired: true } : {}) };
        } } };
    }
    if (privateSlack && (route.routingKind !== 'providerInstallation'
        || env.HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID?.trim() !== params.opaqueRouteId)) {
        return { kind: "rejected", statusCode: 503, code: "unavailable" };
    }
    if ((route.privateCredential !== undefined && !route.homeToken) || privateSlack) {
        const binding = route.privateCredential;
        const pin = binding && ('endpoint' in binding ? binding.endpoint : binding);
        if (!privateSlack && (!pin || signed.evidence.kind !== 'signed'
            || route.routingKind !== "accountEndpoint" || pin.routeId !== route.routeId)) {
            return { kind: "rejected", statusCode: 401, code: "unauthorized" };
        }
        const signal = params.signal ?? AbortSignal.timeout(PLUGIN_WEBHOOK_INGRESS_DEADLINE_MS_V1);
        let finalized = false;
        return { kind: "ready", verifier: { route, update() {}, async verify(rawBody) {
            if (finalized) return null;
            finalized = true;
            const rawBodyBase64 = encodeBase64(rawBody, "base64");
            const ordinary = binding && 'endpoint' in binding;
            const signatureHeaders = () => readPluginWebhookSignatureHeadersV1(signed, params.headers);
            const pilot = !binding || ordinary ? undefined : PrivateWebhookVerificationV1Schema.safeParse({
                ...binding, rawBodyBase64, signature: signatureHeader,
            }).data;
            const eventResponse = !privateSlack && ordinary && route.eventPermissions?.length
                ? await submitPrivateBrokerRequestWithStatus(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, {
                    ...binding, rawBodyBase64, headers: signatureHeaders(), eventPermissions: route.eventPermissions,
                }, BrokerWebhookEventResultV1Schema, signal, env) : undefined;
            const event = eventResponse?.body;
            const verified = privateSlack
                ? (await submitPrivateBrokerRequestWithStatus(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, {
                    operator: 'slack', opaqueRouteId: params.opaqueRouteId, rawBodyBase64, headers: signatureHeaders(),
                }, BrokerWebhookVerificationResultV1Schema, signal, env)).body
                : event ?? (ordinary ? await submitPrivateBrokerRequest(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, {
                    ...binding, rawBodyBase64, headers: signatureHeaders(),
                }, BrokerWebhookVerificationResultV1Schema, signal)
                    : pilot && await submitPrivateBrokerRequest(
                        PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, pilot, PrivateWebhookVerificationResultV1Schema, signal,
                    ));
            if (!verified) return null;
            if (verified.ok) {
                const body = ordinary || privateSlack ? signed.readVerifiedBody?.(rawBody, now) : null;
                if (privateSlack && !body) return null;
                if (privateSlack && route.hasHomeVerifier && !await resolveHomeSlackInstallationRoute(env, 'brokerInstallation')) {
                    return { kind: "rejected", statusCode: 503, code: "unavailable" };
                }
                if (body && 'challenge' in body) return { kind: "challenge", challenge: body.challenge };
                return { route, providerDeliveryId: verified.occurrenceId, ...(binding && !privateSlack ? { privateCredential: binding } : {}),
                    ...(ordinary ? { brokerWorkflowTriggers: event?.ok ? event.workflowTriggers : [] } : {}),
                    ...(event?.ok && event.rentalEvents ? { brokerRentalEvents: event.rentalEvents } : {}),
                    ...(event?.ok && event.filterRejectedTriggers ? { brokerFilterRejectedTriggers: event.filterRejectedTriggers } : {}),
                    ...(event?.ok && event.triggerOccurrences ? { brokerTriggerOccurrences: event.triggerOccurrences } : {}),
                    ...(event?.ok && event.hostedPush ? { brokerHostedPush: event.hostedPush } : {}),
                    ...(event?.ok && event.hostedPushRefusals ? { brokerHostedPushRefusals: event.hostedPushRefusals } : {}),
                    ...(event?.ok && event.hostedPushApprovals ? { brokerHostedPushApprovals: event.hostedPushApprovals } : {}),
                    ...(eventResponse?.status === 503 ? { brokerRetryRequired: true } : {}),
                    ...(body?.installation ? { installation: body.installation } : {}),
                    ...(body?.sender ? { sender: body.sender } : {}),
                };
            }
            if (verified.errorCode === 'webhook_signature_refused') return null;
            return { kind: "rejected", statusCode: 503, code: "unavailable" };
        } } };
    }
    if (signed.deliveryIdHeader && (!headerDeliveryId || !PROVIDER_DELIVERY_ID_PATTERN_V1.test(headerDeliveryId))) {
        return { kind: "rejected", statusCode: 401, code: "unauthorized" };
    }
    const credentials = await dependencies.readCredentials({ routeId: route.routeId, now,
        ...(route.homeToken ? { hostedHomeToken: true } : {}) });
    const afterCredentials = unavailableIfAborted();
    if (afterCredentials) return afterCredentials;
    const verifiers = credentials.map((credential) => ({
        credentialVersionId: credential.credentialVersionId,
        verifier: signed.createVerifier(credential.secret, { headers: params.headers, now }),
    }));
    let finalized = false;
    return {
        kind: "ready",
        verifier: {
            route,
            update(chunk) {
                if (finalized) throw new Error("Webhook signature verifier has already been finalized");
                for (const candidate of verifiers) candidate.verifier.update(chunk);
            },
            async verify(rawBody) {
                if (finalized) return null;
                finalized = true;
                for (const candidate of verifiers) {
                    if (candidate.verifier.verify(signatureHeader)) {
                        const body = signed.readVerifiedBody?.(rawBody, now) ?? null;
                        if (signed.readVerifiedBody && body === null) return null;
                        if (body !== null) {
                            if ('challenge' in body) return { kind: "challenge", challenge: body.challenge };
                            if (!PROVIDER_DELIVERY_ID_PATTERN_V1.test(body.providerDeliveryId)) return null;
                        }
                        const providerDeliveryId = body?.providerDeliveryId ?? headerDeliveryId;
                        if (!providerDeliveryId) return null;
                        return {
                            route,
                            providerDeliveryId,
                            credentialVersionId: candidate.credentialVersionId,
                            ...(route.homeToken && route.privateCredential && 'endpoint' in route.privateCredential
                                ? { privateCredential: route.privateCredential, ...await submitHomeTokenPush(
                                    route, route.privateCredential, providerDeliveryId, rawBody, now.getTime(), params.signal, env,
                                ) } : {}),
                            ...(body?.installation ? { installation: body.installation } : {}),
                            ...(body?.sender ? { sender: body.sender } : {}),
                            ...(body?.telegramStatusNoticeChatId ? { telegramStatusNoticeChatId: body.telegramStatusNoticeChatId } : {}),
                        };
                    }
                }
                return null;
            },
        },
    };
}

async function submitHomeTokenPush(
    route: ActivePluginWebhookRouteV1, binding: Extract<StoredPrivateWebhookReferenceV1, { endpoint: unknown }>,
    occurrenceId: string, rawBody: Uint8Array, verifiedAt: number, signal: AbortSignal | undefined, env: NodeJS.ProcessEnv,
): Promise<Pick<VerifiedPluginWebhookSignatureV1, 'brokerHostedPushApprovals' | 'brokerRetryRequired'>> {
    if (!route.homeToken || !route.eventPermissions?.length) return {};
    const { contribution, repositoryOrigin } = route.homeToken;
    const projector = await hostedOperations.readRepositoryWebhookProjector(contribution, route.verifierKind);
    const projected = projector?.({ rawBody, occurrenceId, verifiedAt, repositoryOrigin });
    const push = BrokerRepositoryPushFactsV1Schema.safeParse(projected?.facts).data;
    if (projected?.kind !== 'push' || !push) return {};
    const answer = await submitPrivateBrokerRequestWithStatus(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, {
        ...binding, homeVerifiedOccurrence: occurrenceId, push, eventPermissions: route.eventPermissions,
    }, BrokerWebhookEventResultV1Schema, signal ?? AbortSignal.timeout(PLUGIN_WEBHOOK_INGRESS_DEADLINE_MS_V1), env);
    return {
        ...(answer.body.ok && answer.body.hostedPushApprovals ? { brokerHostedPushApprovals: answer.body.hostedPushApprovals } : {}),
        ...(answer.status === 503 ? { brokerRetryRequired: true } : {}),
    };
}

export async function admitVerifiedPluginWebhookV1(params: Readonly<{
    verification: VerifiedPluginWebhookSignatureV1;
    rawBody: Uint8Array;
    headers: Readonly<Record<string, unknown>>;
    signal?: AbortSignal;
    now?: Date;
    io?: MachineDaemonPresenceSocketServer;
    deadlineAtMs?: number;
    onCommittedWake?: (wake: PluginWebhookCommittedDeliveryWakeV1) => void;
    reserveResolvedEndpoint?: (endpoint: ActivePluginWebhookEndpointV1) => Promise<Readonly<{
        release(): void | Promise<void>;
    }> | null>;
    dependencies?: PluginWebhookIngestDependenciesV1;
}>): Promise<PluginWebhookIngestResultV1> {
    const dependencies = params.dependencies ?? DEFAULT_DEPENDENCIES;
    const now = params.now ?? new Date();
    const unavailableIfAborted = (): PluginWebhookIngestResultV1 | null => (
        params.signal?.aborted
            ? { kind: "rejected", statusCode: 503, code: "unavailable" }
            : null
    );
    const beforeRoute = unavailableIfAborted();
    if (beforeRoute) return beforeRoute;
    const route = params.verification.route;
    const signed = readPluginWebhookSignedVerifierV1(route.verifierKind);
    // Gateway proofs enter this post-verification path in-process. Public
    // ingress never resolves a Gateway route in findActivePluginWebhookRouteV1.
    if (!signed && route.verifierKind !== "capabilityUrl_v1" && route.verifierKind !== DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1) {
        return { kind: "rejected", statusCode: 404, code: "not_found" };
    }
    let providerDeliveryId = params.verification.providerDeliveryId;
    let sep3415ReplayCursor: string | undefined;
    let brokerWorkflowTriggers = params.verification.sharedGithubVerifier ? params.verification.brokerWorkflowTriggers : undefined;
    const credentialVersionId = params.verification.credentialVersionId;

    const installation = requiresProviderInstallationIdV1(route.routingKind)
        ? (route.verifierKind === "github_hmac_sha256_v1"
            ? params.verification.sharedGithubVerifier
                ? params.verification.installation ?? null : dependencies.parseInstallationId(params.rawBody)
            : params.verification.installation ?? null)
        : undefined;
    if (installation === null) {
        return { kind: "rejected", statusCode: 404, code: "not_found" };
    }
    const providerInstallationId = installation?.installationId;
    const githubUninstalled = installation && "uninstall" in installation && installation.uninstall
        && readSingleHeader(params.headers, "x-github-event") === "installation";
    const slackUninstalledAt = installation && "uninstallOccurredAt" in installation ? installation.uninstallOccurredAt : undefined;
    if (installation && (githubUninstalled || slackUninstalledAt)) {
        await releaseVerifiedPluginWebhookInstallationV1({
            routeId: route.routeId,
            providerInstallationId: installation.installationId,
            now,
            ...(slackUninstalledAt ? { occurredAt: slackUninstalledAt } : {}),
        });
        return { kind: "receiptAccepted" };
    }
    const { providerParentInstallationId } = params.verification;
    const endpoint = params.verification.resolvedEndpoint === undefined ? await dependencies.resolveEndpoint({
        routeId: route.routeId,
        routingKind: route.routingKind,
        ...(providerInstallationId ? { providerInstallationId } : {}),
        ...(providerParentInstallationId === undefined ? {} : { providerParentInstallationId }),
    }) : params.verification.resolvedEndpoint;
    const afterEndpoint = unavailableIfAborted();
    if (afterEndpoint) return afterEndpoint;
    if (!endpoint) return { kind: "rejected", statusCode: 404, code: "not_found" };

    const senderDecision = decidePluginWebhookSenderV1(route.verifierKind, endpoint.routingPolicy, params.verification.sender, now);
    if (senderDecision.kind === "refused") {
        // Telegram repeats every call that is not answered with success, so a message from someone else is dropped
        // here instead of returning again and again: https://core.telegram.org/bots/api#setwebhook
        if (route.verifierKind === "telegram_secret_token_v1") return { kind: "receiptAccepted" };
        return { kind: "rejected", statusCode: 401, code: "unauthorized" };
    }

    const resolvedReservation = params.reserveResolvedEndpoint
        ? await params.reserveResolvedEndpoint(endpoint)
        : undefined;
    if (resolvedReservation === null) {
        return { kind: "rejected", statusCode: 503, code: "unavailable" };
    }

    try {
        const afterReservation = unavailableIfAborted();
        if (afterReservation) return afterReservation;
        if (route.verifierKind === "standard_webhooks_v1" && isSep3415WebhookContributionV1(endpoint.pluginId, endpoint.webhookContributionId)) {
            const admitSep3415 = dependencies.admitSep3415Endpoint ?? admitVerifiedSep3415WebhookEndpointV1;
            const sep3415Result = await admitSep3415({
                endpoint,
                rawBody: params.rawBody,
                now,
                brokerTriggers: params.verification.brokerWorkflowTriggers,
                brokerRentalEvents: params.verification.brokerRentalEvents,
                brokerFilterRejectedTriggers: params.verification.brokerFilterRejectedTriggers,
                brokerTriggerOccurrences: params.verification.brokerTriggerOccurrences,
                ...(params.io ? { io: params.io } : {}),
            });
            const afterSep3415 = unavailableIfAborted();
            if (afterSep3415) return afterSep3415;
            if (sep3415Result.kind === "receiptAccepted") return sep3415Result;
            if (sep3415Result.kind === "control") {
                const subscriptionId = readSingleHeader(params.headers, "x-mcp-subscription-id");
                if (!subscriptionId) return { kind: "rejected", statusCode: 400, code: "invalid_payload" };
                const receipt = await admitPluginWebhookDeliveryV1({
                    endpointId: endpoint.endpointId,
                    expectedEndpointRevision: endpoint.revision,
                    routeId: route.routeId,
                    verifierKind: route.verifierKind,
                    ...(credentialVersionId ? { credentialVersionId } : {}),
                    deliveryIdentityDigest: createPluginWebhookDeliveryIdentityDigestV1({
                        verifierKind: route.verifierKind, routeId: route.routeId, providerDeliveryId,
                    }),
                    sep3415Control: { subscriptionId, control: sep3415Result.control },
                    now,
                    ...(params.deadlineAtMs === undefined ? {} : { deadlineAtMs: params.deadlineAtMs }),
                    ...(params.signal ? { signal: params.signal } : {}),
                });
                const afterReceipt = unavailableIfAborted();
                if (afterReceipt) return afterReceipt;
                return receipt.kind === "admitted" || receipt.kind === "duplicate"
                    ? { kind: "receiptAccepted" }
                    : projectDeliveryAdmissionRefusal(receipt);
            }
            if (sep3415Result.kind !== "sealForMachine") return sep3415Result;
            // A provider can sign the same MCP event with a different HTTP delivery ID.
            providerDeliveryId = buildSep3415EventDedupeKeyV1(endpoint.sourceInstanceId, sep3415Result.eventId);
            sep3415ReplayCursor = sep3415Result.cursor;
            brokerWorkflowTriggers = sep3415Result.brokerWorkflowTriggers;
        }
        const recipient = await dependencies.readSealRecipient(endpoint.accountId);
        const afterAccount = unavailableIfAborted();
        if (afterAccount) return afterAccount;
        if (recipient.kind === "unavailable" || (endpoint.sep3415EncryptedAccount && recipient.kind === "plain")) {
            return { kind: "rejected", statusCode: 503, code: "unavailable" };
        }
        const eventHeader = signed?.eventHeader ? PluginWebhookSelectedHeaderV1Schema.safeParse({
            name: signed.eventHeader, value: readSingleHeader(params.headers, signed.eventHeader),
        }) : null;
        const selectedEventHeader = eventHeader?.success ? eventHeader.data : undefined;
        const eventType = selectedEventHeader?.value;
        // Stored delivery metadata carries an opaque credential version. Protected admission uses the exact Broker binding below.
        const brokerVerifier = params.verification.privateCredential ?? params.verification.sharedGithubVerifier;
        const storedCredentialVersionId = brokerVerifier
            ? createHash("sha256").update(createCanonicalJsonSigningInput(brokerVerifier)).digest("base64url")
            : credentialVersionId;
        const content = PluginWebhookDeliveryContentV1Schema.parse({
            v: 1,
            receivedAtMs: now.getTime(),
            contentType: normalizeContentType(readSingleHeader(params.headers, "content-type")),
            headers: selectedEventHeader ? [selectedEventHeader] : [],
            rawBodyBytes: params.rawBody.byteLength,
            rawBodyBase64: encodeBase64(params.rawBody, "base64"),
            verified: {
                verifier: route.verifierKind,
                providerDeliveryId,
                ...(eventType ? { eventType } : {}),
                ...(storedCredentialVersionId ? { credentialVersionId: storedCredentialVersionId } : {}),
            },
        });
        const stored = await createPluginWebhookStoredEnvelopeV1({
            recipient,
            content: brokerWorkflowTriggers === undefined ? content : PluginWebhookBrokerSealedContentV2Schema.parse({
                v: 2, delivery: content, brokerWorkflowTriggers,
            }),
        });
        if (!stored.ok) return { kind: "rejected", statusCode: 503, code: "unavailable" };

        // The verifier authenticates the body; this header correlates that verified
        // delivery with the hook this endpoint previously created.
        const githubHookId = route.verifierKind === "github_hmac_sha256_v1"
            ? readSingleHeader(params.headers, "x-github-hook-id") : undefined;
        const admitted = await dependencies.admitDelivery({
            ...(githubHookId && /^[1-9][0-9]*$/u.test(githubHookId) ? { githubHookId } : {}),
            endpointId: endpoint.endpointId,
            expectedEndpointRevision: endpoint.revision,
            routeId: route.routeId,
            verifierKind: route.verifierKind,
            ...(credentialVersionId ? { credentialVersionId } : {}),
            ...(params.verification.privateCredential ? { privateCredential: params.verification.privateCredential } : {}),
            ...(params.verification.sharedGithubVerifier ? { sharedGithubVerifier: params.verification.sharedGithubVerifier } : {}),
            providerDeliveryId,
            ...(sep3415ReplayCursor === undefined ? {} : { sep3415ReplayCursor }),
            deliveryIdentityDigest: createPluginWebhookDeliveryIdentityDigestV1({
                verifierKind: route.verifierKind,
                routeId: route.routeId,
                providerDeliveryId,
                ...(providerInstallationId ? { providerInstallationId } : {}),
            }),
            stored,
            ...(senderDecision.kind === "pairs" ? { pairedPolicy: senderDecision.policy } : {}),
            now,
            ...(params.deadlineAtMs === undefined ? {} : { deadlineAtMs: params.deadlineAtMs }),
            ...(params.signal ? { signal: params.signal } : {}),
            ...(params.onCommittedWake ? { onCommittedWake: params.onCommittedWake } : {}),
        });
        if (route.verifierKind === PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1
            && (admitted.kind === "admitted" || (admitted.kind === "duplicate" && admitted.retryEmailWake))) {
            const wake = await checkAdmittedResendDeliveryForWake({
                endpoint, deliveryId: admitted.deliveryId, rawBody: params.rawBody,
                accountEncryptionMode: recipient.kind === "plain" ? "plain" : "e2ee",
                now, deadlineAtMs: params.deadlineAtMs, signal: params.signal,
            });
            if (wake === "retry") return { kind: "rejected", statusCode: 503, code: "unavailable" };
        }
        const afterAdmission = unavailableIfAborted();
        if (afterAdmission) return afterAdmission;
        if (admitted.kind === "admitted" || admitted.kind === "duplicate") {
            const hostedPush = params.verification.brokerHostedPush;
            const broker = params.verification.sharedGithubVerifier ?? params.verification.privateCredential;
            let retry = params.verification.brokerRetryRequired === true;
            if (broker) {
                const refusals = params.verification.brokerHostedPushRefusals ?? [];
                if (hostedPush?.some(push => push.accountId !== endpoint.accountId)
                    || refusals.some(refusal => refusal.accountId !== endpoint.accountId || refusal.endpointId !== endpoint.endpointId)) {
                    return { kind: "rejected", statusCode: 401, code: "unauthorized" };
                }
                const triggerRefusal = (trigger: BrokerEventWorkflowTriggerV1, reasonCode: string) => ({
                    accountId: endpoint.accountId, endpointId: endpoint.endpointId,
                    automationId: trigger.automationId, triggerId: trigger.triggerId,
                    refusal: { triggerRevision: trigger.triggerRevision, occurrenceKey: admitted.deliveryId, reasonCode },
                });
                const bindings = refusals.map(refusal => triggerRefusal(refusal.trigger, refusal.failure.errorCode));
                if (hostedPush?.length) {
                    const { recordAdmittedBrokerHostedPush } = await import('@/app/deployments/deploymentService');
                    for (const { trigger, ...push } of hostedPush) {
                        const recorded = await recordAdmittedBrokerHostedPush(push, broker.homeId);
                        if (!recorded.ok && recorded.retryable) retry = true;
                        if (!recorded.ok && recorded.triggerRefusal) {
                            bindings.push(triggerRefusal(trigger, recorded.triggerRefusal));
                        }
                    }
                }
                if (bindings.length) {
                    const { inTx } = await import('@/storage/inTx');
                    const { disableWebhookPermissionTriggersInTx } = await import('@/app/automations/automationEnabledTransition');
                    await inTx(tx => disableWebhookPermissionTriggersInTx(tx, bindings), { isolationLevel: 'Serializable' })
                        .catch(() => { retry = true; });
                }
            }
            if (params.verification.brokerHostedPushApprovals && broker) {
                const { writeHostedPushApproval } = await import('@/app/deployments/writeHostedPushApproval');
                for (const approval of params.verification.brokerHostedPushApprovals) {
                    if (approval.accountId !== endpoint.accountId || approval.endpointId !== endpoint.endpointId) {
                        return { kind: "rejected", statusCode: 401, code: "unauthorized" };
                    }
                    if (!await writeHostedPushApproval(approval, broker.homeId, now.getTime())) retry = true;
                }
            }
            if (retry) return { kind: "rejected", statusCode: 503, code: "unavailable" };
            const chatId = params.verification.telegramStatusNoticeChatId;
            const notice = admitted.kind === "admitted" && admitted.hostedStatusNotice && chatId
                ? publishHostedTelegramStatusNotice(admitted.hostedStatusNotice, chatId, {
                    expiresAt: new Date(params.deadlineAtMs ?? now.getTime() + PLUGIN_WEBHOOK_INGRESS_DEADLINE_MS_V1),
                    signal: params.signal,
                }) : undefined;
            return {
                kind: "accepted",
                deliveryId: admitted.deliveryId,
                duplicate: admitted.kind === "duplicate",
                ...(notice ? { hostedStatusNotice: notice } : {}),
            };
        }
        return projectDeliveryAdmissionRefusal(admitted);
    } finally {
        await resolvedReservation?.release();
    }
}

export async function ingestPluginWebhookV1(params: Readonly<{
    opaqueRouteId: string;
    rawBody: Uint8Array;
    headers: Readonly<Record<string, unknown>>;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    now?: Date;
    io?: MachineDaemonPresenceSocketServer;
    deadlineAtMs?: number;
    onCommittedWake?: (wake: PluginWebhookCommittedDeliveryWakeV1) => void;
    reserveResolvedEndpoint?: (endpoint: ActivePluginWebhookEndpointV1) => Promise<Readonly<{
        release(): void | Promise<void>;
    }> | null>;
    dependencies?: PluginWebhookIngestDependenciesV1;
}>): Promise<PluginWebhookIngestResultV1> {
    const dependencies = params.dependencies ?? DEFAULT_DEPENDENCIES;
    const prepared = await preparePluginWebhookSignatureVerifierV1({
        opaqueRouteId: params.opaqueRouteId,
        headers: params.headers,
        ...(params.env ? { env: params.env } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.now ? { now: params.now } : {}),
        dependencies,
    });
    if (prepared.kind === "recordReceiptOnly") {
        const accepted = await recordPluginWebhookHeartbeatReceiptV1({ routeId: prepared.route.routeId,
            ...(params.now ? { now: params.now } : {}), ...(params.deadlineAtMs === undefined ? {} : { deadlineAtMs: params.deadlineAtMs }),
            ...(params.signal ? { signal: params.signal } : {}) });
        return accepted ? { kind: "receiptAccepted" } : { kind: "rejected", statusCode: 404, code: "not_found" };
    }
    if (prepared.kind !== "ready") return prepared;
    prepared.verifier.update(params.rawBody);
    const verification = await prepared.verifier.verify(params.rawBody);
    if (!verification) return { kind: "rejected", statusCode: 401, code: "unauthorized" };
    if ('kind' in verification) return verification;
    return await admitVerifiedPluginWebhookV1({
        verification,
        rawBody: params.rawBody,
        headers: params.headers,
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.now ? { now: params.now } : {}),
        ...(params.io ? { io: params.io } : {}),
        ...(params.deadlineAtMs === undefined ? {} : { deadlineAtMs: params.deadlineAtMs }),
        ...(params.onCommittedWake ? { onCommittedWake: params.onCommittedWake } : {}),
        ...(params.reserveResolvedEndpoint ? { reserveResolvedEndpoint: params.reserveResolvedEndpoint } : {}),
        dependencies,
    });
}
