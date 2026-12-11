import { randomBytes, randomUUID } from "node:crypto";
import type { AutomationEventFilterV1 } from "@happier-dev/protocol/automations/event";
import type { AutomationOccurrenceKeyV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import {
    buildSep3415EventSourceIdentityV1 as buildCanonicalSep3415EventSourceIdentityV1,
    McpEventEnvelopeV1Schema,
    McpEventsSubscribeResultSchema,
    type McpEventEnvelopeV1,
    type McpEventsSubscribeResult,
    type McpUntrustedExternalEventEnvelopeV1,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { admitAutomationEventV1 } from "@/app/automations/automationEventAdmissionService";
import type { AutomationRunAdmissionIneligibleReason } from "@/app/automations/automationRunAdmissionService";
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime } from "@/storage/prisma";
import {
    createInitialPluginWebhookCredentialV1,
    readPluginWebhookVerificationCredentialsBatchV1,
} from "./credentialStore";
import type { ActivePluginWebhookEndpointV1 } from "./routeStore";
import {
    readPluginWebhookSignedVerifierV1,
    STANDARD_WEBHOOKS_TIMESTAMP_WINDOW_SECONDS_V1,
} from "./verifiers/catalog";

export const SEP3415_MCP_EVENTS_PLUGIN_ID_V1 = "happier.mcp.events" as const;
const DEFAULT_SEP3415_RENEWAL_LEAD_MS_V1 = 15 * 60_000;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

function normalizeLowercaseHeaders(headers: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(headers)) {
        normalized[key.toLowerCase()] = value;
    }
    return normalized;
}

function readSingleHeader(headers: Readonly<Record<string, unknown>>, name: string): string | null {
    const value = headers[name];
    return typeof value === "string" ? value : null;
}

function parseEventOccurredAtMs(timestamp: string, fallback: Date): number {
    const parsed = Date.parse(timestamp);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback.getTime();
}

/**
 * Canonical SEP-3415 event source identity delegated to the Protocol owner:
 * `(serverId, eventName, canonicalInputArgs)`.
 * Used as the first half of the `(sourceIdentity, eventId)` deduplication key.
 */
export function buildSep3415EventSourceIdentityV1(params: Readonly<{
    serverId: string;
    eventName: string;
    inputArgs?: Readonly<Record<string, unknown>>;
}>): string {
    return buildCanonicalSep3415EventSourceIdentityV1({
        serverId: params.serverId,
        eventName: params.eventName,
        input: params.inputArgs,
    });
}

/**
 * Explicitly tags an inbound SEP-3415 MCP event payload as untrusted external data
 * so downstream Automations and Actions never mistake it for authorized requester intent.
 */
export function wrapSep3415UntrustedExternalEventV1(params: Readonly<{
    sourceIdentity: string;
    event: McpEventEnvelopeV1;
    receivedAtMs: number;
}>): McpUntrustedExternalEventEnvelopeV1 {
    const sourceIdentity = params.sourceIdentity.trim();
    if (!sourceIdentity) {
        throw new Error("MCP untrusted external event requires a non-empty sourceIdentity");
    }
    return {
        trust: "untrustedExternalEvent",
        sourceIdentity,
        eventId: params.event.eventId,
        name: params.event.name,
        timestamp: params.event.timestamp,
        data: params.event.data,
        ...(params.event.cursor !== undefined ? { cursor: params.event.cursor } : {}),
        receivedAtMs: params.receivedAtMs,
    };
}

export type Sep3415WebhookAdmissionResultV1 =
    | Readonly<{
        kind: "admitted";
        runId: string;
        occurrenceKey: AutomationOccurrenceKeyV1;
        untrustedEvent: McpUntrustedExternalEventEnvelopeV1;
    }>
    | Readonly<{
        kind: "duplicate";
        runId: string;
        occurrenceKey: AutomationOccurrenceKeyV1;
        untrustedEvent: McpUntrustedExternalEventEnvelopeV1;
    }>
    | Readonly<{
        kind: "skipped";
        reason:
            | "filtered"
            | "outsideFreshness"
            | "beforeObservationStart"
            | "overlap_coalesced"
            | "observationTargetChanged"
            | "temporarilyUnavailable";
        untrustedEvent: McpUntrustedExternalEventEnvelopeV1;
    }>
    | Readonly<{
        kind: "ineligible";
        reason: AutomationRunAdmissionIneligibleReason;
        untrustedEvent: McpUntrustedExternalEventEnvelopeV1;
    }>
    | Readonly<{
        kind: "rejected";
        statusCode: 400 | 401 | 503;
        code:
            | "webhook_timestamp_out_of_window"
            | "webhook_signature_invalid"
            | "invalid_mcp_event_payload"
            | "unavailable";
    }>;

function parseSep3415VerificationChallengeV1(rawBody: Uint8Array): string | null {
    let decodedJson: unknown;
    try {
        decodedJson = JSON.parse(UTF8_DECODER.decode(rawBody));
    } catch {
        return null;
    }
    if (!decodedJson || typeof decodedJson !== "object" || Array.isArray(decodedJson)) {
        return null;
    }
    const record = decodedJson as { type?: unknown; challenge?: unknown };
    if (
        (record.type === "verification" || record.type === "webhook.verification")
        && typeof record.challenge === "string"
        && record.challenge.length > 0
    ) {
        return record.challenge;
    }
    return null;
}

function parseSep3415EventPayloadV1(rawBody: Uint8Array): McpEventEnvelopeV1 | null {
    let decodedJson: unknown;
    try {
        decodedJson = JSON.parse(UTF8_DECODER.decode(rawBody));
    } catch {
        return null;
    }
    const parsedEvent = McpEventEnvelopeV1Schema.safeParse(decodedJson);
    return parsedEvent.success ? parsedEvent.data : null;
}

/**
 * Admits an already-verified `standard_webhooks_v1` HTTP delivery for a SEP-3415
 * MCP event endpoint directly through Home's canonical `automationEventAdmissionService`
 * (`admitAutomationEventV1`), enforcing source opening, freshness, declarative filter,
 * D.1 preflight, overlap policy, and E2EE fail-closed semantics in one place.
 */
export async function admitVerifiedSep3415WebhookEndpointV1(params: Readonly<{
    endpoint: ActivePluginWebhookEndpointV1;
    rawBody: Uint8Array;
    now?: Date;
}>): Promise<
    | Readonly<{ kind: "challenge"; challenge: string }>
    | Readonly<{ kind: "accepted"; deliveryId: string; duplicate: boolean }>
    | Readonly<{ kind: "rejected"; statusCode: 400 | 404 | 503; code: "invalid_payload" | "not_found" | "unavailable" }>
    | Readonly<{ kind: "rejected"; statusCode: 429; code: "quotaExceeded" }>
> {
    const now = params.now ?? new Date();
    const challenge = parseSep3415VerificationChallengeV1(params.rawBody);
    if (challenge !== null) {
        return { kind: "challenge", challenge };
    }
    const parsedEvent = parseSep3415EventPayloadV1(params.rawBody);
    if (!parsedEvent) {
        return { kind: "rejected", statusCode: 400, code: "invalid_payload" };
    }

    const untrustedEvent = wrapSep3415UntrustedExternalEventV1({
        sourceIdentity: params.endpoint.sourceInstanceId,
        event: parsedEvent,
        receivedAtMs: now.getTime(),
    });
    const admitted = await admitAutomationEventV1({
        kind: "verifiedSep3415Webhook",
        accountId: params.endpoint.accountId,
        event: {
            endpointId: params.endpoint.endpointId,
            sourceIdentity: params.endpoint.sourceInstanceId,
            eventId: untrustedEvent.eventId,
            occurredAt: parseEventOccurredAtMs(untrustedEvent.timestamp, now),
            observationReceivedAt: now.getTime(),
            payload: untrustedEvent as Record<string, unknown>,
        },
    });

    if (admitted.kind === "noMatchingTrigger") {
        return { kind: "rejected", statusCode: 404, code: "not_found" };
    }
    if (admitted.kind === "refused") {
        return { kind: "rejected", statusCode: 503, code: "unavailable" };
    }
    if (admitted.kind === "admitted" || admitted.kind === "rejoined") {
        return {
            kind: "accepted",
            deliveryId: admitted.runIds[0] ?? parsedEvent.eventId,
            duplicate: admitted.kind === "rejoined",
        };
    }
    if (admitted.kind === "skipped") {
        if (admitted.reason === "temporarilyUnavailable") {
            return { kind: "rejected", statusCode: 503, code: "unavailable" };
        }
        return {
            kind: "accepted",
            deliveryId: parsedEvent.eventId,
            duplicate: false,
        };
    }
    if (admitted.reason === "concurrentRunLimitReached" || admitted.reason === "hostedEventLimitReached") {
        return { kind: "rejected", statusCode: 429, code: "quotaExceeded" };
    }
    if (admitted.reason === "automationNotFound" || admitted.reason === "triggerNotFound") {
        return { kind: "rejected", statusCode: 404, code: "not_found" };
    }
    if (admitted.reason === "observationOnly") {
        return {
            kind: "accepted",
            deliveryId: parsedEvent.eventId,
            duplicate: false,
        };
    }
    return { kind: "rejected", statusCode: 503, code: "unavailable" };
}

/**
 * Devices-off Always-On SEP-3415 Standard Webhooks ingress into Home's canonical
 * `automationEventAdmissionService` (`admitAutomationEventV1`):
 * 1. Enforces Standard Webhooks 5-minute replay window + `whsec_` HMAC-SHA256 signature
 *    via `standard_webhooks_v1` (0 DB writes on refusal).
 * 2. Validates the SEP-3415 event envelope and labels it explicitly untrusted
 *    (`McpUntrustedExternalEventEnvelopeV1Schema`).
 * 3. Delegates trigger opening, E2EE fail-closed checks, freshness, declarative filter,
 *    D.1 preflight, overlap policy, deduplication, and run admission to
 *    `automationEventAdmissionService`.
 */
export async function admitSep3415StandardWebhookV1(params: Readonly<{
    headers: Readonly<Record<string, unknown>>;
    rawBody: Uint8Array;
    signingSecrets: readonly string[];
    sourceIdentity: string;
    accountId: string;
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    eventRef: Readonly<{ pluginId: string; localId: string }>;
    sourceSelectorId: string;
    filter?: AutomationEventFilterV1 | null;
    now?: Date;
}>): Promise<Sep3415WebhookAdmissionResultV1> {
    const now = params.now ?? new Date();
    const headers = normalizeLowercaseHeaders(params.headers);
    const timestampHeader = readSingleHeader(headers, "webhook-timestamp");
    if (
        !timestampHeader
        || !/^[0-9]+$/u.test(timestampHeader)
        || Math.abs(Math.floor(now.getTime() / 1_000) - Number(timestampHeader)) > STANDARD_WEBHOOKS_TIMESTAMP_WINDOW_SECONDS_V1
    ) {
        return { kind: "rejected", statusCode: 401, code: "webhook_timestamp_out_of_window" };
    }

    const signedVerifier = readPluginWebhookSignedVerifierV1("standard_webhooks_v1");
    if (!signedVerifier) {
        return { kind: "rejected", statusCode: 401, code: "webhook_signature_invalid" };
    }
    const signatureHeader = readSingleHeader(headers, signedVerifier.signatureHeader);
    const verified = params.signingSecrets.some((secret) => {
        const verifier = signedVerifier.createVerifier(secret, { headers, now });
        verifier.update(params.rawBody);
        return verifier.verify(signatureHeader);
    });
    if (!verified) {
        return { kind: "rejected", statusCode: 401, code: "webhook_signature_invalid" };
    }

    const parsedEvent = parseSep3415EventPayloadV1(params.rawBody);
    if (!parsedEvent) {
        return { kind: "rejected", statusCode: 400, code: "invalid_mcp_event_payload" };
    }

    const untrustedEvent = wrapSep3415UntrustedExternalEventV1({
        sourceIdentity: params.sourceIdentity,
        event: parsedEvent,
        receivedAtMs: now.getTime(),
    });
    const admitted = await admitAutomationEventV1({
        kind: "verifiedSep3415Webhook",
        accountId: params.accountId,
        event: {
            triggerId: params.triggerId,
            sourceIdentity: params.sourceIdentity,
            eventId: untrustedEvent.eventId,
            occurredAt: parseEventOccurredAtMs(untrustedEvent.timestamp, now),
            observationReceivedAt: now.getTime(),
            payload: untrustedEvent as Record<string, unknown>,
            ...(params.filter !== undefined ? { fallbackFilter: params.filter } : {}),
        },
    });

    if (admitted.kind === "admitted") {
        return { kind: "admitted", runId: admitted.runIds[0]!, occurrenceKey: admitted.occurrenceKey, untrustedEvent };
    }
    if (admitted.kind === "rejoined") {
        return { kind: "duplicate", runId: admitted.runIds[0]!, occurrenceKey: admitted.occurrenceKey, untrustedEvent };
    }
    if (admitted.kind === "skipped") {
        return { kind: "skipped", reason: admitted.reason, untrustedEvent };
    }
    if (admitted.kind === "ineligible") {
        return { kind: "ineligible", reason: admitted.reason, untrustedEvent };
    }
    if (admitted.kind === "noMatchingTrigger") {
        return { kind: "ineligible", reason: "automationNotFound", untrustedEvent };
    }
    return { kind: "rejected", statusCode: 503, code: "unavailable" };
}

export type Sep3415WebhookSubscriptionRenewalDecisionV1 =
    | Readonly<{ kind: "fresh" }>
    | Readonly<{ kind: "renewOnHomeSweep"; subscriptionId: string; expiresAt: string }>
    | Readonly<{
        kind: "warnAndRenewOnNextMachineOnline";
        subscriptionId: string;
        expiresAt: string;
        warningCode: "mcp_webhook_subscription_expiring_machine_required";
    }>;

/**
 * Canonical `OQ-MCP-3` TTL renewal policy for SEP-3415 `events/subscribe` webhooks:
 * - Renew on Home's existing Automation maintenance sweep ONLY when the server's
 *   `events/subscribe` requires no Machine-only secret.
 * - Otherwise surface a visible expiring warning and renew on next Machine online
 *   (never move Machine-only secrets to Home).
 */
export function evaluateSep3415WebhookSubscriptionRenewalV1(params: Readonly<{
    subscriptionId: string;
    expiresAt?: string;
    requiresMachineOnlySecret: boolean;
    renewBeforeMs?: number;
    now?: Date;
}>): Sep3415WebhookSubscriptionRenewalDecisionV1 {
    if (!params.expiresAt) return { kind: "fresh" };
    const expiresAtMs = Date.parse(params.expiresAt);
    if (!Number.isFinite(expiresAtMs)) return { kind: "fresh" };
    const nowMs = (params.now ?? new Date()).getTime();
    const renewBeforeMs = params.renewBeforeMs ?? DEFAULT_SEP3415_RENEWAL_LEAD_MS_V1;
    if (expiresAtMs - nowMs > renewBeforeMs) {
        return { kind: "fresh" };
    }
    if (params.requiresMachineOnlySecret) {
        return {
            kind: "warnAndRenewOnNextMachineOnline",
            subscriptionId: params.subscriptionId,
            expiresAt: params.expiresAt,
            warningCode: "mcp_webhook_subscription_expiring_machine_required",
        };
    }
    return {
        kind: "renewOnHomeSweep",
        subscriptionId: params.subscriptionId,
        expiresAt: params.expiresAt,
    };
}

export type Sep3415StoredSubscriptionMetadataV1 = Readonly<{
    v: 1;
    subscriptionId: string;
    eventName: string;
    callbackUrl: string;
    mcpEndpointUrl?: string;
    inputArgs?: Readonly<Record<string, unknown>>;
    ttlMs?: number;
    expiresAt?: string;
    requiresMachineOnlySecret: boolean;
    warningCode?: "mcp_webhook_subscription_expiring_machine_required";
    renewedAt?: string;
}>;

function readStoredSubscriptionMetadata(routingPolicy: unknown): Sep3415StoredSubscriptionMetadataV1 | null {
    if (!routingPolicy || typeof routingPolicy !== "object" || Array.isArray(routingPolicy)) {
        return null;
    }
    const candidate = (routingPolicy as { sep3415Subscription?: unknown }).sep3415Subscription;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        return null;
    }
    const record = candidate as Record<string, unknown>;
    if (
        record.v !== 1
        || typeof record.subscriptionId !== "string"
        || typeof record.eventName !== "string"
        || typeof record.callbackUrl !== "string"
        || typeof record.requiresMachineOnlySecret !== "boolean"
    ) {
        return null;
    }
    const inputArgs =
        record.inputArgs && typeof record.inputArgs === "object" && !Array.isArray(record.inputArgs)
            ? (record.inputArgs as Readonly<Record<string, unknown>>)
            : undefined;
    return {
        v: 1,
        subscriptionId: record.subscriptionId,
        eventName: record.eventName,
        callbackUrl: record.callbackUrl,
        ...(typeof record.mcpEndpointUrl === "string" ? { mcpEndpointUrl: record.mcpEndpointUrl } : {}),
        ...(inputArgs ? { inputArgs } : {}),
        ...(typeof record.ttlMs === "number" && Number.isFinite(record.ttlMs) && record.ttlMs > 0
            ? { ttlMs: record.ttlMs }
            : {}),
        ...(typeof record.expiresAt === "string" ? { expiresAt: record.expiresAt } : {}),
        requiresMachineOnlySecret: record.requiresMachineOnlySecret,
        ...(record.warningCode === "mcp_webhook_subscription_expiring_machine_required"
            ? { warningCode: record.warningCode }
            : {}),
        ...(typeof record.renewedAt === "string" ? { renewedAt: record.renewedAt } : {}),
    };
}

export type Sep3415WebhookRenewalRequestV1 = Readonly<{
    endpointId: string;
    accountId: string;
    subscriptionId: string;
    eventName: string;
    callbackUrl: string;
    signingSecret?: string;
    mcpEndpointUrl?: string;
    inputArgs?: Readonly<Record<string, unknown>>;
    ttlMs?: number;
}>;

export type Sep3415WebhookRenewalResultV1 = Readonly<{
    expiresAt?: string;
    skipped?: boolean;
}>;

/**
 * Default production HTTP JSON-RPC `events/subscribe` renewal callback for
 * Home-eligible (`requiresMachineOnlySecret === false`) SEP-3415 webhook endpoints.
 * Used by Home's existing `intrinsicExpiryRetentionRules` maintenance sweep (`OQ-MCP-3`).
 */
export async function renewSep3415WebhookSubscriptionOverHttpV1(
    input: Sep3415WebhookRenewalRequestV1,
    options?: Readonly<{
        fetchImpl?: typeof fetch;
        allowInsecureHttp?: boolean;
    }>,
): Promise<Sep3415WebhookRenewalResultV1> {
    if (!input.mcpEndpointUrl) {
        return { skipped: true };
    }
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(input.mcpEndpointUrl);
    } catch {
        return { skipped: true };
    }
    const isHttps = parsedUrl.protocol === "https:";
    const isAllowedHttp = options?.allowInsecureHttp === true && parsedUrl.protocol === "http:";
    if (!isHttps && !isAllowedHttp) {
        return { skipped: true };
    }
    const fetchFn = options?.fetchImpl ?? fetch;
    const response = await fetchFn(parsedUrl.toString(), {
        method: "POST",
        headers: {
            "content-type": "application/json",
            accept: "application/json",
        },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: `renew_${input.subscriptionId}_${Date.now()}`,
            method: "events/subscribe",
            params: {
                name: input.eventName,
                ...(input.inputArgs ? { arguments: input.inputArgs } : {}),
                delivery: {
                    mode: "webhook",
                    url: input.callbackUrl,
                    ...(input.signingSecret ? { secret: input.signingSecret } : {}),
                },
                ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
            },
        }),
        signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
        throw new Error(`SEP-3415 webhook renewal HTTP ${response.status}`);
    }
    const body = (await response.json()) as { result?: unknown; error?: unknown };
    if (body.error) {
        throw new Error("SEP-3415 webhook renewal JSON-RPC error");
    }
    const parsedResult = McpEventsSubscribeResultSchema.safeParse(body.result ?? {});
    if (!parsedResult.success) {
        return {};
    }
    const expiresAt = parsedResult.data.refreshBefore ?? parsedResult.data.expiresAt;
    return {
        ...(expiresAt ? { expiresAt } : {}),
    };
}

/**
 * Provisions a Home `standard_webhooks_v1` endpoint + `whsec_` signing secret for a
 * SEP-3415 MCP event source, calls the server's `events/subscribe` callback with the
 * public callback URL and signing secret, attaches the endpoint to the trigger, and
 * persists finite TTL renewal metadata for Home's existing maintenance sweep.
 */
export async function setupSep3415WebhookSubscriptionV1(params: Readonly<{
    accountId: string;
    triggerId: string;
    serverId: string;
    eventName: string;
    inputArgs?: Readonly<Record<string, unknown>>;
    publicBaseUrl: string;
    mcpEndpointUrl?: string;
    requiresMachineOnlySecret: boolean;
    ttlMs?: number;
    targetMachineId?: string;
    subscribe: (request: Readonly<{
        name: string;
        arguments?: Readonly<Record<string, unknown>>;
        callbackUrl: string;
        signingSecret: string;
        ttlMs?: number;
    }>) => Promise<McpEventsSubscribeResult>;
}>): Promise<Readonly<{
    endpointId: string;
    opaqueRouteId: string;
    callbackUrl: string;
    subscriptionId: string;
    expiresAt?: string;
    sourceIdentity: string;
}>> {
    const sourceIdentity = buildSep3415EventSourceIdentityV1({
        serverId: params.serverId,
        eventName: params.eventName,
        inputArgs: params.inputArgs,
    });
    const opaqueRouteId = `opaque_sep3415_${randomUUID()}`;
    const endpointId = `wh_ep_${randomUUID()}`;
    const signingSecret = `whsec_${randomBytes(32).toString("base64")}`;
    const normalizedBase = params.publicBaseUrl.replace(/\/+$/u, "");
    const callbackUrl = `${normalizedBase}/v1/plugins/webhooks/${opaqueRouteId}`;

    const route = await db.pluginWebhookRoute.create({
        data: {
            opaqueRouteId,
            routingKind: "accountEndpoint",
            verifierKind: "standard_webhooks_v1",
            enabled: true,
            policyVersion: 1,
        },
        select: { id: true },
    });
    await db.pluginWebhookEndpoint.create({
        data: {
            id: endpointId,
            accountId: params.accountId,
            pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
            webhookContributionId: "sep3415-standard-webhook",
            handlerActionId: "happier.mcp.events/ingest",
            sourceInstanceId: sourceIdentity,
            setupKind: "accountEndpointV1",
            routeId: route.id,
            routingKind: "accountEndpoint",
            enabled: true,
            revision: 1,
            ...(params.targetMachineId ? { targetMachineId: params.targetMachineId } : {}),
        },
        select: { id: true },
    });
    await db.pluginWebhookRoute.update({
        where: { id: route.id },
        data: { accountEndpointId: endpointId },
        select: { id: true },
    });
    await createInitialPluginWebhookCredentialV1({
        routeId: route.id,
        credentialVersionId: `cred_${randomUUID()}`,
        secret: signingSecret,
    });

    const subscribed = await params.subscribe({
        name: params.eventName,
        ...(params.inputArgs ? { arguments: params.inputArgs } : {}),
        callbackUrl,
        signingSecret,
        ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
    });
    const subscriptionId = subscribed.id ?? subscribed.subscriptionId ?? `sub_${randomUUID()}`;
    const expiresAt = subscribed.refreshBefore ?? subscribed.expiresAt;

    const storedMetadata: Sep3415StoredSubscriptionMetadataV1 = {
        v: 1,
        subscriptionId,
        eventName: params.eventName,
        callbackUrl,
        ...(params.mcpEndpointUrl ? { mcpEndpointUrl: params.mcpEndpointUrl } : {}),
        ...(params.inputArgs ? { inputArgs: params.inputArgs } : {}),
        ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        requiresMachineOnlySecret: params.requiresMachineOnlySecret,
    };
    await db.pluginWebhookEndpoint.update({
        where: { id: endpointId },
        data: {
            providerRepositoryHookId: subscriptionId,
            routingPolicy: { sep3415Subscription: storedMetadata } as never,
        },
        select: { id: true },
    });
    await db.automationTrigger.update({
        where: { id: params.triggerId },
        data: {
            observationTransport: "durablePush",
            webhookEndpointId: endpointId,
        },
        select: { id: true },
    });

    return {
        endpointId,
        opaqueRouteId,
        callbackUrl,
        subscriptionId,
        ...(expiresAt ? { expiresAt } : {}),
        sourceIdentity,
    };
}

/**
 * Home maintenance sweep pass for finite-TTL SEP-3415 webhook subscriptions (`OQ-MCP-3`).
 * Zero idle work when no `happier.mcp.events` endpoints exist.
 */
export async function sweepSep3415WebhookSubscriptionRenewalsV1(params: Readonly<{
    batchSize?: number;
    now?: Date;
    renewSubscription?: (input: Sep3415WebhookRenewalRequestV1) => Promise<Sep3415WebhookRenewalResultV1>;
}> = {}): Promise<Readonly<{ examined: number; renewed: number; warned: number }>> {
    const now = params.now ?? new Date();
    const take = Math.max(1, Math.min(params.batchSize ?? 100, 500));
    const endpoints = await db.pluginWebhookEndpoint.findMany({
        where: {
            pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
            enabled: true,
            revokedAt: null,
            releasedAt: null,
        },
        take,
        select: {
            id: true,
            routeId: true,
            accountId: true,
            routingPolicy: true,
        },
    });
    if (endpoints.length === 0) {
        return { examined: 0, renewed: 0, warned: 0 };
    }

    const evaluated = endpoints.flatMap((endpoint) => {
        const meta = readStoredSubscriptionMetadata(endpoint.routingPolicy);
        if (!meta || !endpoint.accountId) return [];
        const decision = evaluateSep3415WebhookSubscriptionRenewalV1({
            subscriptionId: meta.subscriptionId,
            expiresAt: meta.expiresAt,
            requiresMachineOnlySecret: meta.requiresMachineOnlySecret,
            now,
        });
        if (decision.kind === "fresh") return [];
        return [{ endpoint, accountId: endpoint.accountId, meta, decision }] as const;
    });
    const renewRouteIds = params.renewSubscription
        ? evaluated
            .filter(({ decision }) => decision.kind === "renewOnHomeSweep")
            .map(({ endpoint }) => endpoint.routeId)
        : [];
    const credentialsByRouteId = renewRouteIds.length > 0
        ? await readPluginWebhookVerificationCredentialsBatchV1({ routeIds: renewRouteIds, now }).catch(() => new Map())
        : new Map<string, ReadonlyArray<Readonly<{ credentialVersionId: string; secret: string }>>>();

    const pendingUpdates: Array<{ id: string; routingPolicy: unknown }> = [];
    const renewableItems: Array<(typeof evaluated)[number]> = [];
    let renewed = 0;
    let warned = 0;

    for (const item of evaluated) {
        if (item.decision.kind === "warnAndRenewOnNextMachineOnline") {
            if (item.meta.warningCode !== item.decision.warningCode) {
                pendingUpdates.push({
                    id: item.endpoint.id,
                    routingPolicy: {
                        sep3415Subscription: {
                            ...item.meta,
                            warningCode: item.decision.warningCode,
                        },
                    },
                });
                warned += 1;
            }
            continue;
        }
        if (params.renewSubscription) {
            renewableItems.push(item);
        }
    }

    if (params.renewSubscription && renewableItems.length > 0) {
        const renewFn = params.renewSubscription;
        const workerCount = Math.min(6, renewableItems.length);
        let nextIndex = 0;
        const renewedUpdates: Array<{ id: string; routingPolicy: unknown } | null> = new Array(renewableItems.length).fill(null);

        await Promise.all(
            Array.from({ length: workerCount }, async () => {
                while (true) {
                    const index = nextIndex;
                    nextIndex += 1;
                    if (index >= renewableItems.length) return;
                    const { endpoint, accountId, meta, decision } = renewableItems[index]!;
                    const verificationCredentials = credentialsByRouteId.get(endpoint.routeId) ?? [];
                    const activeSigningSecret = verificationCredentials[0]?.secret;
                    let renewedResult: Sep3415WebhookRenewalResultV1;
                    try {
                        renewedResult = await renewFn({
                            endpointId: endpoint.id,
                            accountId,
                            subscriptionId: decision.subscriptionId,
                            eventName: meta.eventName,
                            callbackUrl: meta.callbackUrl,
                            ...(activeSigningSecret ? { signingSecret: activeSigningSecret } : {}),
                            ...(meta.mcpEndpointUrl ? { mcpEndpointUrl: meta.mcpEndpointUrl } : {}),
                            ...(meta.inputArgs ? { inputArgs: meta.inputArgs } : {}),
                            ...(meta.ttlMs !== undefined ? { ttlMs: meta.ttlMs } : {}),
                        });
                    } catch {
                        // Transient upstream renewal failure does not abort other endpoints in this sweep.
                        continue;
                    }
                    if (renewedResult.skipped) {
                        continue;
                    }
                    const { warningCode: _clearedWarningCode, ...restMeta } = meta;
                    renewedUpdates[index] = {
                        id: endpoint.id,
                        routingPolicy: {
                            sep3415Subscription: {
                                ...restMeta,
                                ...(renewedResult.expiresAt ? { expiresAt: renewedResult.expiresAt } : {}),
                                renewedAt: now.toISOString(),
                            },
                        },
                    };
                }
            }),
        );

        for (const update of renewedUpdates) {
            if (!update) continue;
            pendingUpdates.push(update);
            renewed += 1;
        }
    }

    if (pendingUpdates.length === 1) {
        const only = pendingUpdates[0]!;
        await db.pluginWebhookEndpoint.update({
            where: { id: only.id },
            data: { routingPolicy: only.routingPolicy as never },
            select: { id: true },
        });
    } else if (pendingUpdates.length > 1) {
        const { sql, raw, join } = getActivePrismaRuntime();
        const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
        const quote = dialect === "mysql" ? "`" : '"';
        const identifier = (name: string) => raw(`${quote}${name}${quote}`);
        const jsonValue = (payload: unknown) => {
            const serialized = JSON.stringify(payload);
            if (dialect === "postgres") return sql`CAST(${serialized} AS jsonb)`;
            if (dialect === "mysql") return sql`CAST(${serialized} AS JSON)`;
            return sql`${serialized}`;
        };
        const updatedAt = new Date();
        await inTx(async (tx) => {
            for (const chunk of portableQueryChunks({ values: pendingUpdates, bindingsPerValue: 3, fixedBindings: 2 })) {
                const cases = join(chunk.map((item) => sql`WHEN ${item.id} THEN ${jsonValue(item.routingPolicy)}`), " ");
                const ids = join(chunk.map((item) => sql`${item.id}`));
                await tx.$executeRaw(sql`
                    UPDATE ${identifier("PluginWebhookEndpoint")}
                    SET ${identifier("routingPolicy")} = CASE ${identifier("id")} ${cases} END,
                        ${identifier("updatedAt")} = ${updatedAt}
                    WHERE ${identifier("id")} IN (${ids})
                `);
            }
        });
    }

    return { examined: endpoints.length, renewed, warned };
}
