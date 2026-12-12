import { randomUUID } from "node:crypto";
import type { AutomationEventFilterV1 } from "@happier-dev/protocol/automations/event";
import type { AutomationOccurrenceKeyV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import {
    buildSep3415EventSourceIdentityV1 as buildCanonicalSep3415EventSourceIdentityV1,
    buildSep3415EventSourceInstanceIdV1,
    createMcp2026HttpRequestHeadersV1,
    createMcp2026RequestMetadataV1,
    HAPPIER_REMOTE_MCP_CLIENT_INFO_V1,
    MCP_RESULT_TYPE_COMPLETE,
    McpEventEnvelopeV1Schema,
    McpEventsSubscribeRequestSchema,
    McpEventsSubscribeResultSchema,
    readMcpHttpEventStream,
    readSep3415HomeRenewalUrlV1,
    SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1,
    type McpEventEnvelopeV1,
    type McpEventsSubscribeResult,
    type McpUntrustedExternalEventEnvelopeV1,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1 } from "@happier-dev/protocol/automations/automationTriggerProjectionV1";

import { publishAutomationSourceStatusChangeTx } from "@/app/automations/automationChangePublisher";
import {
    admitAutomationEventV1,
    type VerifiedSep3415WebhookEventAdmissionResultV1,
} from "@/app/automations/automationEventAdmissionService";
import { ensureAutomationEventCatalogStateTx } from "@/app/automations/automationEnabledTransition";
import { rejoinAutomationOccurrenceInsertRace } from "@/app/automations/automationOccurrencePersistence";
import type { AutomationRunAdmissionIneligibleReason } from "@/app/automations/automationRunAdmissionService";
import { readAutomationTriggerDefinitionBinding, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from "@/app/automations/automationStoredContentRead";
import type { ForwardManagedPluginWebhookOperation } from "@/app/api/socket/managedPluginWebhookDispatcher";
import { createOutboundFetch } from "@/app/net/outboundIdentityFetch";
import { vendorIdentityEndpointNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { log } from "@/utils/logging/log";
import {
    readPluginWebhookVerificationCredentialsV1,
    readPluginWebhookVerificationCredentialsBatchV1,
} from "./credentialStore";
import { fingerprintManagedSep3415WebhookWatcher, formatPluginWebhookEndpointPublicUrlV1, stageManagedSep3415WebhookEndpointTx } from "./endpointStore";
import type { ActivePluginWebhookEndpointV1 } from "./routeStore";
import {
    readStoredSep3415ReplayCursor,
    readStoredSep3415SubscriptionMetadata,
    sep3415RoutingPolicySql,
    type Sep3415StoredSubscriptionMetadataV1,
    writeSep3415ReplayCursorTx,
} from "./sep3415SubscriptionMetadata";
export type { Sep3415StoredSubscriptionMetadataV1 } from "./sep3415SubscriptionMetadata";
import {
    readPluginWebhookSignedVerifierV1,
    STANDARD_WEBHOOKS_TIMESTAMP_WINDOW_SECONDS_V1,
} from "./verifiers/catalog";

export { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from "@happier-dev/protocol/mcp/protocol2026V1";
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
}>): Promise<Sep3415WebhookEndpointResult> {
    const now = params.now ?? new Date();
    const challenge = parseSep3415VerificationChallengeV1(params.rawBody);
    if (challenge !== null) {
        return { kind: "challenge", challenge };
    }
    if (params.endpoint.sep3415SetupPending) {
        return { kind: "rejected", statusCode: 503, code: "unavailable" };
    }
    const parsedEvent = parseSep3415EventPayloadV1(params.rawBody);
    if (!parsedEvent) {
        return { kind: "rejected", statusCode: 400, code: "invalid_payload" };
    }
    if (params.endpoint.sep3415EncryptedAccount) {
        return { kind: "sealForMachine", eventId: parsedEvent.eventId };
    }

    const untrustedEvent = wrapSep3415UntrustedExternalEventV1({
        sourceIdentity: params.endpoint.sep3415SourceIdentity ?? params.endpoint.sourceInstanceId,
        event: parsedEvent,
        receivedAtMs: now.getTime(),
    });
    const cursor = parsedEvent.cursor;
    const admit = async (tx?: Tx): Promise<Sep3415WebhookEndpointResult> => {
        const admitted = await admitAutomationEventV1({
            kind: "verifiedSep3415Webhook",
            ...(tx ? { tx } : {}),
            accountId: params.endpoint.accountId,
            event: {
                endpointId: params.endpoint.endpointId,
                sourceIdentity: untrustedEvent.sourceIdentity,
                routingSourceInstanceId: params.endpoint.sourceInstanceId,
                eventId: untrustedEvent.eventId,
                occurredAt: parseEventOccurredAtMs(untrustedEvent.timestamp, now),
                observationReceivedAt: now.getTime(),
                payload: untrustedEvent as Record<string, unknown>,
            },
        });
        const result = projectSep3415WebhookAdmission(admitted, parsedEvent.eventId);
        if (result.kind === "accepted" && tx && typeof cursor === "string") {
            await writeSep3415ReplayCursorTx(tx, params.endpoint.endpointId, cursor);
        }
        return result;
    };
    if (typeof cursor !== "string") return await admit();
    return await rejoinAutomationOccurrenceInsertRace(() => inTx(admit, { transactionClass: "automation-event-admit-webhook-ingress" }));
}

type Sep3415WebhookEndpointResult =
    | Readonly<{ kind: "challenge"; challenge: string }>
    | Readonly<{ kind: "sealForMachine"; eventId: string }>
    | Readonly<{ kind: "accepted"; deliveryId: string; duplicate: boolean }>
    | Readonly<{ kind: "rejected"; statusCode: 400 | 404 | 503; code: "invalid_payload" | "not_found" | "unavailable" }>
    | Readonly<{ kind: "rejected"; statusCode: 429; code: "quotaExceeded" }>;

function projectSep3415WebhookAdmission(
    admitted: VerifiedSep3415WebhookEventAdmissionResultV1,
    eventId: string,
): Sep3415WebhookEndpointResult {
    if (admitted.kind === "noMatchingTrigger") {
        return { kind: "rejected", statusCode: 404, code: "not_found" };
    }
    if (admitted.kind === "refused") {
        return { kind: "rejected", statusCode: 503, code: "unavailable" };
    }
    if (admitted.kind === "admitted" || admitted.kind === "rejoined") {
        return {
            kind: "accepted",
            deliveryId: admitted.runIds[0] ?? eventId,
            duplicate: admitted.kind === "rejoined",
        };
    }
    if (admitted.kind === "skipped") {
        if (admitted.reason === "temporarilyUnavailable") {
            return { kind: "rejected", statusCode: 503, code: "unavailable" };
        }
        return {
            kind: "accepted",
            deliveryId: eventId,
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
            deliveryId: eventId,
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
            sourceIdentity: untrustedEvent.sourceIdentity,
            routingSourceInstanceId: params.sourceIdentity,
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
        warningCode: typeof AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1;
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
    transportRequiresMachine?: boolean;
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
    if (params.requiresMachineOnlySecret || params.transportRequiresMachine) {
        return {
            kind: "warnAndRenewOnNextMachineOnline",
            subscriptionId: params.subscriptionId,
            expiresAt: params.expiresAt,
            warningCode: AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1,
        };
    }
    return {
        kind: "renewOnHomeSweep",
        subscriptionId: params.subscriptionId,
        expiresAt: params.expiresAt,
    };
}

function refreshedSep3415SubscriptionPolicy(
    metadata: Sep3415StoredSubscriptionMetadataV1,
    result: Readonly<{ expiresAt?: string; subscriptionId?: string }>,
    now: Date,
) {
    const { warningCode: _clearedWarning, ...previous } = metadata;
    return {
        sep3415Subscription: {
            ...previous,
            ...(result.subscriptionId ? { subscriptionId: result.subscriptionId } : {}),
            ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}),
            renewedAt: now.toISOString(),
        },
    };
}

type Sep3415SubscriptionPolicyUpdate = Readonly<{
    id: string;
    expected: Readonly<{ subscriptionId: string; expiresAt: string }>;
    warningChangedForAccount?: string;
    routingPolicy: Readonly<{ sep3415Subscription: Sep3415StoredSubscriptionMetadataV1 }>;
    replayCursor?: string;
}>;

/** Both renewal paths settle against the grant whose expiry they observed. */
async function updateSep3415SubscriptionPolicies(updates: readonly Sep3415SubscriptionPolicyUpdate[]): Promise<void> {
    if (updates.length === 0) return;
    const { sql, join, identifier, withPolicyField, readPolicyText } = sep3415RoutingPolicySql();
    const updatedAt = new Date();
    await inTx(async tx => {
        const warningChanges = new Set<string>();
        for (const chunk of portableQueryChunks({ values: updates, bindingsPerValue: 12, fixedBindings: 1 })) {
            const cases = join(chunk.map(item => {
                const policy = withPolicyField("sep3415Subscription", item.routingPolicy.sep3415Subscription);
                const updated = item.replayCursor === undefined ? policy : withPolicyField("sep3415ReplayCursor", item.replayCursor, policy);
                return sql`WHEN ${item.id} THEN ${updated}`;
            }), " ");
            const expected = join(chunk.map(item => sql`(
                ${identifier("id")} = ${item.id}
                AND ${readPolicyText("sep3415Subscription", "subscriptionId")} = ${item.expected.subscriptionId}
                AND ${readPolicyText("sep3415Subscription", "expiresAt")} = ${item.expected.expiresAt}
            )`), " OR ");
            const updated = await tx.$executeRaw(sql`
                UPDATE ${identifier("PluginWebhookEndpoint")}
                SET ${identifier("routingPolicy")} = CASE ${identifier("id")} ${cases} END,
                    ${identifier("updatedAt")} = ${updatedAt}
                WHERE ${identifier("enabled")} = TRUE
                    AND ${identifier("revokedAt")} IS NULL
                    AND ${identifier("releasedAt")} IS NULL
                    AND (${expected})
            `);
            if (updated > 0) {
                for (const entry of chunk) {
                    if (entry.warningChangedForAccount) warningChanges.add(entry.warningChangedForAccount);
                }
            }
        }
        for (const accountId of [...warningChanges].sort()) await publishAutomationSourceStatusChangeTx(tx, accountId);
    });
}

/** Reoffers a due subscription through the declaring Machine's newly registered private RPC. */
export async function renewManagedSep3415WebhooksOnMachineOnline(params: Readonly<{
    target: Parameters<ForwardManagedPluginWebhookOperation>[0]["target"];
    forward: ForwardManagedPluginWebhookOperation;
}>): Promise<void> {
    const { accountId, machineId, installationId } = params.target;
    const now = new Date();
    const endpoints = await db.pluginWebhookEndpoint.findMany({
        where: {
            accountId, pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
            targetMachineId: machineId, targetMachineInstallationId: installationId,
            enabled: true, revokedAt: null, releasedAt: null, providerRepositoryHookId: { not: null },
        },
        select: { id: true, routeId: true, targetMaterializationId: true, routingPolicy: true, sourceInstanceId: true },
    });
    const due = endpoints.flatMap(endpoint => {
        const metadata = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
        if (!metadata || !endpoint.targetMaterializationId) return [];
        const decision = evaluateSep3415WebhookSubscriptionRenewalV1({ ...metadata, now, transportRequiresMachine: !metadata.mcpEndpointUrl });
        return decision.kind === "warnAndRenewOnNextMachineOnline"
            ? [{ endpoint, metadata, decision, materializationId: endpoint.targetMaterializationId }] : [];
    });
    if (due.length === 0) return;
    const triggerByEndpoint = new Map<string, {
        binding: NonNullable<ReturnType<typeof readAutomationTriggerDefinitionBinding>>;
        storedDefinitionEnvelope: Extract<ReturnType<typeof validateAutomationTriggerDefinitionEnvelopeOuterForMode>, { kind: "available" }>["envelope"];
        mode: "plain" | "e2ee";
    }>();
    for (const ids of portableQueryChunks({ values: due.map(({ endpoint }) => endpoint.id), bindingsPerValue: 1, fixedBindings: 8 })) {
        const triggers = await db.automationTrigger.findMany({
            where: {
                webhookEndpointId: { in: [...ids] }, kind: "pluginEvent", eventPluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
                enabled: true, deletedAt: null, observationTransport: "durablePush",
                automation: { accountId, enabled: true, deletedAt: null },
            },
            select: {
                id: true, automationId: true, revision: true, kind: true, eventPluginId: true, eventLocalId: true,
                sourceSelectorId: true, webhookEndpointId: true, definitionEnvelope: true,
                automation: { select: { account: { select: { encryptionMode: true } } } },
            },
        });
        for (const trigger of triggers) {
            if (!trigger.webhookEndpointId || !trigger.definitionEnvelope || triggerByEndpoint.has(trigger.webhookEndpointId)) continue;
            const binding = readAutomationTriggerDefinitionBinding({
                automationId: trigger.automationId, triggerId: trigger.id, triggerRevision: trigger.revision,
                triggerKind: trigger.kind, triggerEventPluginId: trigger.eventPluginId,
                triggerEventLocalId: trigger.eventLocalId, triggerSourceSelectorId: trigger.sourceSelectorId,
            });
            if (!binding) continue;
            const mode = trigger.automation.account.encryptionMode;
            if (mode !== "plain" && mode !== "e2ee") continue;
            const definition = validateAutomationTriggerDefinitionEnvelopeOuterForMode({ raw: trigger.definitionEnvelope, mode, binding });
            if (definition.kind === "available") triggerByEndpoint.set(trigger.webhookEndpointId, { mode, binding, storedDefinitionEnvelope: definition.envelope });
        }
    }
    const renewable = due.flatMap(item => {
        const trigger = triggerByEndpoint.get(item.endpoint.id);
        return trigger ? [{ ...item, trigger }] : [];
    });
    const credentials = await readPluginWebhookVerificationCredentialsBatchV1({ routeIds: renewable.map(({ endpoint }) => endpoint.routeId), now });
    const refreshes: Sep3415SubscriptionPolicyUpdate[] = [];
    for (const { endpoint, metadata, decision, materializationId, trigger } of renewable) {
        const signingSecret = credentials.get(endpoint.routeId)?.[0]?.secret;
        if (!signingSecret || (trigger.mode === "e2ee" && !endpoint.sourceInstanceId)) continue;
        const result = await params.forward({
            target: params.target,
            operation: {
                kind: "subscribeSep3415", endpointId: endpoint.id, operationId: `${endpoint.id}:renew:${decision.expiresAt}`,
                materializationId, binding: trigger.binding, storedDefinitionEnvelope: trigger.storedDefinitionEnvelope,
                ...(trigger.mode === "e2ee" && endpoint.sourceInstanceId ? { sourceInstanceId: endpoint.sourceInstanceId } : {}),
                publicUrl: metadata.callbackUrl, signingSecret,
                cursor: readStoredSep3415ReplayCursor(endpoint.routingPolicy),
                ttlMs: metadata.ttlMs,
            },
        });
        if (result.kind !== "subscribedSep3415") continue;
        const expiresAt = result.subscription.refreshBefore ?? result.subscription.expiresAt;
        if (!expiresAt) continue;
        const subscriptionId = result.subscription.id ?? result.subscription.subscriptionId;
        refreshes.push({
            id: endpoint.id, expected: decision,
            ...(metadata.warningCode ? { warningChangedForAccount: accountId } : {}),
            routingPolicy: refreshedSep3415SubscriptionPolicy(metadata, { expiresAt, subscriptionId }, now),
            ...(typeof result.subscription.cursor === "string" && !result.subscription.truncated ? { replayCursor: result.subscription.cursor } : {}),
        });
    }
    await updateSep3415SubscriptionPolicies(refreshes);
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
    cursor?: string;
    ttlMs?: number;
}>;

export type Sep3415WebhookRenewalResultV1 = Readonly<{
    subscriptionId?: string;
    expiresAt?: string;
    cursor?: string;
    skipped?: boolean;
}>;

/**
 * Default production HTTP JSON-RPC `events/subscribe` renewal callback for
 * Home-eligible (`requiresMachineOnlySecret === false`) SEP-3415 webhook endpoints.
 * Used by Home's existing `intrinsicExpiryRetentionRules` maintenance sweep (`OQ-MCP-3`).
 */
export async function renewSep3415WebhookSubscriptionOverHttpV1(
    input: Sep3415WebhookRenewalRequestV1,
): Promise<Sep3415WebhookRenewalResultV1> {
    const url = readSep3415HomeRenewalUrlV1(input.mcpEndpointUrl);
    const signingSecret = input.signingSecret;
    if (!url || !signingSecret) {
        return { skipped: true };
    }
    const id = randomUUID();
    const method = McpEventsSubscribeRequestSchema.shape.method.value;
    const transport = createOutboundFetch({ policy: { ...vendorIdentityEndpointNetworkPolicy(false), allowedPorts: 'any' } });
    const readResult = (message: unknown): Sep3415WebhookRenewalResultV1 => {
        if (!message || typeof message !== "object" || !("jsonrpc" in message) || message.jsonrpc !== "2.0"
            || !("id" in message) || message.id !== id || "error" in message || !("result" in message)
            || !message.result || typeof message.result !== "object" || !("resultType" in message.result)
            || message.result.resultType !== MCP_RESULT_TYPE_COMPLETE) return { skipped: true };
        const parsed = McpEventsSubscribeResultSchema.safeParse(message.result);
        if (!parsed.success) return { skipped: true };
        const subscriptionId = parsed.data.id ?? parsed.data.subscriptionId;
        const expiresAt = parsed.data.refreshBefore ?? parsed.data.expiresAt;
        if (!subscriptionId || !expiresAt || !Number.isFinite(Date.parse(expiresAt))
            || subscriptionId.includes(signingSecret)) return { skipped: true };
        const cursor = parsed.data.cursor;
        if (typeof cursor === "string" && cursor.includes(signingSecret)) return { skipped: true };
        return { subscriptionId, expiresAt, ...(typeof cursor === "string" && !parsed.data.truncated ? { cursor } : {}) };
    };
    try {
        const response = await transport.fetch(url, {
            method: "POST",
            headers: createMcp2026HttpRequestHeadersV1(method),
            body: JSON.stringify({
                jsonrpc: "2.0", id, method,
                params: {
                    _meta: createMcp2026RequestMetadataV1(HAPPIER_REMOTE_MCP_CLIENT_INFO_V1, {}),
                    name: input.eventName,
                    ...(input.inputArgs ? { arguments: input.inputArgs } : {}),
                    delivery: { mode: "webhook", url: input.callbackUrl, secret: signingSecret },
                    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
                    ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
                },
            }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) return { skipped: true };
        const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (mediaType === 'application/json') return readResult(await response.json());
        if (mediaType === 'text/event-stream' && response.body) {
            for await (const message of readMcpHttpEventStream(response.body)) {
                if (message && typeof message === "object" && "method" in message && !("id" in message)) continue;
                return readResult(message);
            }
        }
        return { skipped: true };
    } finally {
        await transport.close().catch(() => undefined);
    }
}

/**
 * Stages a verification-only Home route, then settles the external subscription
 * and its saved Automation trigger. SEP-3415 sends the signed challenge during
 * subscribe, so Home must be able to verify it before the provider responds.
 */
export class Sep3415WebhookSetupError extends Error {
    constructor(readonly code: string) {
        super(code);
    }
}

function beginSep3415WebhookObservation(endpointId: string, startsAt = new Date(), updatedAt = startsAt) {
    return {
        observationTransport: "durablePush" as const, webhookEndpointId: endpointId, observationStartsAt: startsAt,
        watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
        updatedAt,
    };
}

type Sep3415WebhookTarget = Readonly<{ machineId: string; installationId: string; materializationId: string }>;

export async function setupSep3415WebhookSubscriptionV1(params: Readonly<{
    accountId: string;
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    publicBaseUrl: string;
    ttlMs?: number;
    target?: Sep3415WebhookTarget;
    subscribe: (request: Readonly<{
        endpointId: string;
        sourceInstanceId: string;
        name?: string;
        arguments?: Readonly<Record<string, unknown>>;
        callbackUrl: string;
        signingSecret: string;
        target?: Sep3415WebhookTarget;
        ttlMs?: number;
    }>) => Promise<Readonly<{ subscription: McpEventsSubscribeResult; requiresMachineOnlySecret: boolean; homeRenewalUrl?: string }>>;
}> & (Readonly<{ mode?: 'plain'; serverId: string; eventName: string;
    inputArgs?: Readonly<Record<string, unknown>>; existingEndpointId?: string }>
    | Readonly<{ mode: 'e2ee'; existingEndpointId: string }>)): Promise<Readonly<{
    endpointId: string;
    opaqueRouteId: string;
    callbackUrl: string;
    subscriptionId: string;
    expiresAt?: string;
    sourceIdentity: string;
    observation: ReturnType<typeof beginSep3415WebhookObservation>;
}>> {
    const plainSource = params.mode !== 'e2ee' ? {
        serverId: params.serverId,
        eventName: params.eventName,
        inputArgs: params.inputArgs,
    } : undefined;
    const plainSourceIdentity = plainSource ? buildSep3415EventSourceIdentityV1(plainSource) : undefined;
    const plainSourceInstanceId = plainSource ? buildSep3415EventSourceInstanceIdV1({
        serverId: plainSource.serverId, eventName: plainSource.eventName, input: plainSource.inputArgs,
    }) : undefined;

    const triggerWhere = {
        id: params.triggerId, automationId: params.automationId, revision: params.triggerRevision,
        deletedAt: null, enabled: true, kind: "pluginEvent", eventPluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
        automation: { accountId: params.accountId, deletedAt: null, account: { encryptionMode: params.mode ?? "plain" } },
    };
    const staged = await inTx(async tx => {
        const trigger = await tx.automationTrigger.findFirst({ where: triggerWhere, select: {
            observationTransport: true, watcherMachineId: true, watcherPluginId: true, watcherMaterializationId: true,
            webhookEndpointId: true, observationStartsAt: true, updatedAt: true,
        } });
        if (!trigger) throw new Sep3415WebhookSetupError("endpoint_unavailable");
        if (params.existingEndpointId) {
            if (trigger.observationTransport !== "durablePush" || trigger.webhookEndpointId !== params.existingEndpointId) {
                throw new Sep3415WebhookSetupError("endpoint_unavailable");
            }
            const endpoint = await tx.pluginWebhookEndpoint.findFirst({
                where: {
                    id: params.existingEndpointId, accountId: params.accountId,
                    ...(plainSourceInstanceId ? { sourceInstanceId: plainSourceInstanceId } : {}),
                    pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, webhookContributionId: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1,
                    enabled: true, revokedAt: null, releasedAt: null,
                    route: { enabled: true, revokedAt: null, routingKind: "accountEndpoint", verifierKind: "standard_webhooks_v1" },
                },
                select: { id: true, routeId: true, sourceInstanceId: true, providerRepositoryHookId: true, routingPolicy: true,
                    targetMachineId: true, targetMachineInstallationId: true, targetMaterializationId: true,
                    route: { select: { opaqueRouteId: true, currentCredential: { select: { credentialVersionId: true } } } },
                },
            });
            if (!endpoint?.sourceInstanceId) throw new Sep3415WebhookSetupError("endpoint_unavailable");
            const { id: endpointId, routeId, sourceInstanceId, route: { opaqueRouteId, currentCredential } } = endpoint;
            if (endpoint.providerRepositoryHookId !== null) {
                const metadata = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
                if (!metadata || metadata.subscriptionId !== endpoint.providerRepositoryHookId) {
                    throw new Sep3415WebhookSetupError("mcp_webhook_subscription_invalid");
                }
                return { kind: "settled", result: { endpointId, opaqueRouteId, callbackUrl: metadata.callbackUrl,
                    subscriptionId: metadata.subscriptionId, ...(metadata.expiresAt ? { expiresAt: metadata.expiresAt } : {}),
                    sourceIdentity: plainSourceIdentity ?? sourceInstanceId,
                    observation: beginSep3415WebhookObservation(endpointId, trigger.observationStartsAt ?? trigger.updatedAt, trigger.updatedAt),
                } } as const;
            }
            const { targetMachineId: machineId, targetMachineInstallationId: installationId, targetMaterializationId: materializationId } = endpoint;
            if (!machineId || !installationId || !materializationId || !currentCredential) {
                throw new Sep3415WebhookSetupError("target_unavailable");
            }
            return { kind: "existing", endpointId, routeId, opaqueRouteId, sourceInstanceId, target: { machineId, installationId, materializationId },
                credentialVersionId: currentCredential.credentialVersionId } as const;
        }
        if (!plainSourceInstanceId) throw new Sep3415WebhookSetupError("endpoint_unavailable");
        const { observationTransport, watcherMachineId, watcherPluginId, watcherMaterializationId } = trigger;
        const saveFingerprint = (observationTransport === "checkpointedPull" || observationTransport === "socket")
            && watcherMachineId && watcherPluginId && watcherMaterializationId
            ? fingerprintManagedSep3415WebhookWatcher({ kind: observationTransport, watcherMaterializationRef: {
                machineId: watcherMachineId, pluginId: watcherPluginId, materializationId: watcherMaterializationId,
            } }) : undefined;
        const endpoint = await stageManagedSep3415WebhookEndpointTx(tx, {
            accountId: params.accountId, triggerId: params.triggerId, triggerRevision: params.triggerRevision,
            sourceInstanceId: plainSourceInstanceId, saveFingerprint, target: params.target,
        });
        return { kind: "created", ...endpoint, sourceInstanceId: plainSourceInstanceId, target: params.target } as const;
    });

    if (staged.kind === "settled") return staged.result;
    const { endpointId, routeId, opaqueRouteId, sourceInstanceId, target } = staged;
    try {
        const signingSecret = staged.kind === "created" ? staged.signingSecret
            : (await readPluginWebhookVerificationCredentialsV1({ routeId }))
                .find(credential => credential.credentialVersionId === staged.credentialVersionId)?.secret;
        if (!signingSecret) throw new Sep3415WebhookSetupError("endpoint_unavailable");
        const callbackUrl = formatPluginWebhookEndpointPublicUrlV1(params.publicBaseUrl, opaqueRouteId);
        const { subscription, requiresMachineOnlySecret, homeRenewalUrl } = await params.subscribe({
            endpointId, sourceInstanceId, ...(plainSource ? { name: plainSource.eventName } : {}),
            ...(plainSource?.inputArgs ? { arguments: plainSource.inputArgs } : {}),
            callbackUrl, signingSecret, ...(target ? { target } : {}),
            ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
        });
        const subscriptionId = subscription.id ?? subscription.subscriptionId;
        if (!subscriptionId) throw new Sep3415WebhookSetupError("mcp_webhook_subscription_invalid");
        const expiresAt = subscription.refreshBefore ?? subscription.expiresAt;
        const requiresMachine = params.mode === 'e2ee' || requiresMachineOnlySecret;
        const mcpEndpointUrl = !requiresMachine ? readSep3415HomeRenewalUrlV1(homeRenewalUrl) : undefined;
        const storedMetadata: Sep3415StoredSubscriptionMetadataV1 = {
            v: 1, subscriptionId, callbackUrl,
            ...(plainSource ? { serverId: plainSource.serverId, eventName: plainSource.eventName } : {}),
            ...(mcpEndpointUrl ? { mcpEndpointUrl } : {}),
            ...(plainSource?.inputArgs ? { inputArgs: plainSource.inputArgs } : {}),
            ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
            ...(expiresAt ? { expiresAt } : {}),
            requiresMachineOnlySecret: requiresMachine,
        };
        const observation = beginSep3415WebhookObservation(endpointId);
        await inTx(async tx => {
            const linked = await tx.automationTrigger.updateMany({
                where: triggerWhere,
                data: observation,
            });
            if (linked.count !== 1) throw new Sep3415WebhookSetupError("endpoint_unavailable");
            await tx.pluginWebhookEndpoint.update({
                where: { id: endpointId },
                data: {
                    providerRepositoryHookId: subscriptionId,
                    routingPolicy: {
                        sep3415Subscription: storedMetadata,
                        ...(typeof subscription.cursor === "string" ? { sep3415ReplayCursor: subscription.cursor } : {}),
                    } as never,
                },
                select: { id: true },
            });
            await ensureAutomationEventCatalogStateTx({ tx, accountId: params.accountId, projectionChanged: true });
        });
        return { endpointId, opaqueRouteId, callbackUrl, subscriptionId, ...(expiresAt ? { expiresAt } : {}),
            sourceIdentity: plainSourceIdentity ?? sourceInstanceId, observation };
    } catch (error) {
        if (staged.kind !== "created") throw error;
        try {
            await inTx(async tx => {
                await tx.pluginWebhookRoute.update({ where: { id: routeId }, data: { currentCredentialId: null }, select: { id: true } });
                await tx.pluginWebhookEndpoint.delete({ where: { id: endpointId }, select: { id: true } });
                await tx.pluginWebhookRoute.delete({ where: { id: routeId }, select: { id: true } });
            });
        } catch {
            log({ module: "plugin-webhooks", code: "mcp_webhook_setup_cleanup_failed" }, "Could not discard staged MCP webhook route");
        }
        throw error;
    }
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
            targetMachineId: true,
            routingPolicy: true,
        },
    });
    if (endpoints.length === 0) {
        return { examined: 0, renewed: 0, warned: 0 };
    }

    const evaluated = endpoints.flatMap((endpoint) => {
        const meta = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
        if (!meta || !endpoint.accountId) return [];
        const decision = evaluateSep3415WebhookSubscriptionRenewalV1({
            subscriptionId: meta.subscriptionId,
            expiresAt: meta.expiresAt,
            requiresMachineOnlySecret: meta.requiresMachineOnlySecret,
            transportRequiresMachine: endpoint.targetMachineId !== null && !meta.mcpEndpointUrl,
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

    const pendingUpdates: Sep3415SubscriptionPolicyUpdate[] = [];
    const renewableItems: Array<(typeof evaluated)[number]> = [];
    let renewed = 0;
    let warned = 0;

    for (const item of evaluated) {
        if (item.decision.kind === "warnAndRenewOnNextMachineOnline") {
            if (item.meta.warningCode !== item.decision.warningCode) {
                pendingUpdates.push({
                    id: item.endpoint.id,
                    expected: item.decision,
                    warningChangedForAccount: item.accountId,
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
        const renewedUpdates: Array<Sep3415SubscriptionPolicyUpdate | null> = new Array(renewableItems.length).fill(null);

        await Promise.all(
            Array.from({ length: workerCount }, async () => {
                while (true) {
                    const index = nextIndex;
                    nextIndex += 1;
                    if (index >= renewableItems.length) return;
                    const { endpoint, accountId, meta, decision } = renewableItems[index]!;
                    if (!meta.eventName) continue;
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
                            cursor: readStoredSep3415ReplayCursor(endpoint.routingPolicy),
                            ...(meta.ttlMs !== undefined ? { ttlMs: meta.ttlMs } : {}),
                        });
                    } catch {
                        // Transient upstream renewal failure does not abort other endpoints in this sweep.
                        continue;
                    }
                    if (renewedResult.skipped) {
                        continue;
                    }
                    renewedUpdates[index] = {
                        id: endpoint.id,
                        expected: decision,
                        routingPolicy: refreshedSep3415SubscriptionPolicy(meta, renewedResult, now),
                        ...(renewedResult.cursor !== undefined ? { replayCursor: renewedResult.cursor } : {}),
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

    await updateSep3415SubscriptionPolicies(pendingUpdates);
    return { examined: endpoints.length, renewed, warned };
}
