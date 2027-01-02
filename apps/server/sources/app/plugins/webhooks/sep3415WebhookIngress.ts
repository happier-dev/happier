import { deriveBrokerRentalEventId } from '@/app/deployments/privateBroker/brokerRentalEventId';
import { readPrivateDeploymentBrokerOrigin } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import type { BrokerEventWorkflowTriggerV1, BrokerRentalEventProofV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import type { BrokerWebhookFilterRejectedTriggerV1, BrokerWebhookTriggerOccurrenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { parseSep3415WebhookPayload } from './sep3415WebhookPayload';
import { randomUUID } from "node:crypto";
import {
    buildSep3415EventDedupeKeyV1,
    buildSep3415EventSourceIdentityV1 as buildCanonicalSep3415EventSourceIdentityV1,
    buildSep3415EventSourceInstanceIdV1,
    createMcp2026HttpRequestHeadersV1,
    createMcp2026RequestMetadataV1,
    HAPPIER_REMOTE_MCP_CLIENT_INFO_V1,
    MCP_RESULT_TYPE_COMPLETE,
    McpEventsSubscribeRequestSchema,
    McpEventsSubscribeResultSchema,
    readMcpHttpEventStream,
    readSep3415HomeRenewalUrlV1,
    SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1,
    type McpEventEnvelopeV1,
    type McpUntrustedExternalEventEnvelopeV1,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import type { ManagedSep3415SubscriptionV1, Sep3415HomeRenewalV1 } from "@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1";
import { AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1 } from "@happier-dev/protocol/automations/automationTriggerProjectionV1";

import { emitAutomationScheduleWake } from "@/app/automations/automationScheduleWake";
import { MCP_EVENT_CALLBACK_ENDPOINT_ERROR } from "@/app/events/mcpEventNotice";
import { publishAutomationSourceStatusChangeTx } from "@/app/automations/automationChangePublisher";
import {
    admitAutomationEventV1,
    admitBrokerRentalWebhookEvents,
    prepareSep3415WebhookPoolSelections,
    type VerifiedSep3415WebhookEventAdmissionResultV1,
} from "@/app/automations/automationEventAdmissionService";
import { ensureAutomationEventCatalogStateTx } from "@/app/automations/automationEnabledTransition";
import { rejoinAutomationOccurrenceInsertRace } from "@/app/automations/automationOccurrencePersistence";
import { readAutomationTriggerDefinitionBinding, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from "@/app/automations/automationStoredContentRead";
import type { ForwardManagedPluginWebhookOperation } from "@/app/api/socket/managedPluginWebhookDispatcher";
import { createOutboundFetch } from "@/app/net/outboundIdentityFetch";
import { OutboundIdentityEndpointError, vendorIdentityEndpointNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";
import type { MachineDaemonPresenceSocketServer } from "@/app/machines/machineDaemonPresence";
import { db } from "@/storage/db";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { log } from "@/utils/logging/log";
import {
    readPluginWebhookVerificationCredentialsV1,
    readPluginWebhookVerificationCredentialsBatchV1,
} from "./credentialStore";
import { fingerprintManagedSep3415WebhookWatcher, formatPluginWebhookEndpointPublicUrlV1, stageManagedSep3415WebhookEndpointTx } from "./endpointStore";
import type { ActivePluginWebhookEndpointV1 } from "./routeStore";
import {
    hasManagedSep3415PrivateVerifier,
    normalizeSep3415SubscriptionGrant,
    readDueSep3415WebhookSubscriptions,
    readSep3415LapsedGrantAccounts,
    readStoredSep3415DeliveryAttention,
    readSep3415SubscriptionExpiryMs,
    readStoredSep3415ReplayCursor,
    readStoredSep3415SubscriptionMetadata,
    sep3415RenewalDeadline,
    sep3415RoutingPolicySql,
    type Sep3415StoredSubscriptionMetadataV1,
    type Sep3415SubscriptionGrant,
    type Sep3415WebhookControl,
    writeSep3415ReplayCursorTx,
} from "./sep3415SubscriptionMetadata";
export type { Sep3415StoredSubscriptionMetadataV1 } from "./sep3415SubscriptionMetadata";

export { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from "@happier-dev/protocol/mcp/protocol2026V1";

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

/**
 * Admits an already-verified `standard_webhooks_v1` HTTP delivery for a SEP-3415
 * MCP event endpoint directly through Home's canonical `automationEventAdmissionService`
 * (`admitAutomationEventV1`), enforcing source opening, freshness, declarative filter,
 * D.1 preflight, overlap policy, and E2EE fail-closed semantics in one place.
 */
export async function admitVerifiedSep3415WebhookEndpointV1(params: Readonly<{
    endpoint: ActivePluginWebhookEndpointV1;
    rawBody: Uint8Array;
    brokerTriggers?: readonly BrokerEventWorkflowTriggerV1[];
    brokerRentalEvents?: readonly BrokerRentalEventProofV1[];
    brokerFilterRejectedTriggers?: readonly BrokerWebhookFilterRejectedTriggerV1[];
    brokerTriggerOccurrences?: readonly BrokerWebhookTriggerOccurrenceV1[];
    now?: Date;
    io?: MachineDaemonPresenceSocketServer;
}>): Promise<Sep3415WebhookEndpointResult> {
    const now = params.now ?? new Date();
    const payload = parseSep3415WebhookPayload(params.rawBody);
    if (payload?.kind === "challenge") return payload;
    if (params.endpoint.sep3415SetupPending) {
        return { kind: "rejected", statusCode: 503, code: "unavailable" };
    }
    if (!payload) {
        return { kind: "rejected", statusCode: 400, code: "invalid_payload" };
    }
    if (payload.kind !== "event") return { kind: "control", control: payload };
    const parsedEvent = payload.event;
    if (params.endpoint.sep3415EventName !== undefined && parsedEvent.name !== params.endpoint.sep3415EventName) {
        return { kind: "rejected", statusCode: 400, code: "invalid_payload" };
    }

    const cursor = parsedEvent.cursor;
    const receiptOnly = params.brokerTriggers?.length === 0;
    const sourceIdentity = params.endpoint.sep3415SourceIdentity ?? params.endpoint.sourceInstanceId;
    const rentalEvents = params.brokerRentalEvents;
    const rejectedTriggers = params.brokerFilterRejectedTriggers;
    if (rentalEvents?.length || rejectedTriggers?.length) {
        const result = await admitBrokerRentalWebhookEvents({
            accountId: params.endpoint.accountId, endpointId: params.endpoint.endpointId, events: rentalEvents ?? [], now,
            ordinaryOccurrenceId: buildSep3415EventDedupeKeyV1(sourceIdentity, parsedEvent.eventId),
            triggerOccurrences: params.brokerTriggerOccurrences ?? [],
            ...(rejectedTriggers?.length ? { rejection: {
                triggers: rejectedTriggers, ordinaryTriggers: params.brokerTriggers ?? [],
                occurrenceId: deriveBrokerRentalEventId(params.endpoint.endpointId, parsedEvent.eventId),
                occurredAt: parseEventOccurredAtMs(parsedEvent.timestamp, now),
            } } : {}),
            ...(receiptOnly && typeof cursor === "string" ? {
                onAcceptedTx: (tx: Tx) => writeSep3415ReplayCursorTx(tx, params.endpoint.endpointId, cursor),
            } : {}),
        });
        if (result === 'unavailable') return { kind: 'rejected', statusCode: 503, code: 'unavailable' };
        if (result === 'quotaExceeded') return { kind: 'rejected', statusCode: 429, code: 'quotaExceeded' };
    }
    if (receiptOnly) return { kind: "receiptAccepted" };
    if (params.endpoint.sep3415EncryptedAccount) {
        return {
            kind: "sealForMachine",
            eventId: parsedEvent.eventId,
            ...(params.brokerTriggers === undefined ? {} : { brokerWorkflowTriggers: params.brokerTriggers }),
            ...(typeof cursor === "string" ? { cursor } : {}),
        };
    }

    const untrustedEvent = wrapSep3415UntrustedExternalEventV1({
        sourceIdentity,
        event: parsedEvent,
        receivedAtMs: now.getTime(),
    });
    const presetPoolSelections = params.io ? await prepareSep3415WebhookPoolSelections({ accountId: params.endpoint.accountId,
        endpointId: params.endpoint.endpointId, eventId: untrustedEvent.eventId, io: params.io }) : undefined;
    const admit = async (tx?: Tx): Promise<Sep3415WebhookEndpointResult> => {
        const admitted = await admitAutomationEventV1({
            kind: "verifiedSep3415Webhook",
            ...(tx ? { tx } : {}),
            presetPoolSelections,
            accountId: params.endpoint.accountId,
            event: {
                endpointId: params.endpoint.endpointId,
                brokerTriggers: params.brokerTriggers,
                sourceMachineId: params.endpoint.targetMaterialization.machineId || undefined,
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
    | Readonly<{ kind: "receiptAccepted" }>
    | Readonly<{ kind: "challenge"; challenge: string }>
    | Readonly<{ kind: "control"; control: Sep3415WebhookControl }>
    | Readonly<{ kind: "sealForMachine"; eventId: string; cursor?: string;
        brokerWorkflowTriggers?: readonly BrokerEventWorkflowTriggerV1[] }>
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
    if ("runIds" in admitted) {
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
    // Without a computer the event isn't made up for: the Trigger's History says so, and sending it again changes nothing.
    if (admitted.reason === "observationOnly" || admitted.reason === "noEnabledAssignment") {
        return {
            kind: "accepted",
            deliveryId: eventId,
            duplicate: false,
        };
    }
    return { kind: "rejected", statusCode: 503, code: "unavailable" };
}

type Sep3415DueRenewalDecision =
    | Readonly<{ kind: "renewOnHomeSweep"; subscriptionId: string; expiresAt: string }>
    | Readonly<{
        kind: "warnAndRenewOnNextMachineOnline";
        subscriptionId: string;
        expiresAt: string;
        warningCode: typeof AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1;
    }>;

export type Sep3415WebhookSubscriptionRenewalDecisionV1 = Readonly<{ kind: "fresh" }> | Sep3415DueRenewalDecision;

function decideDueSep3415Renewal(
    metadata: Pick<Sep3415StoredSubscriptionMetadataV1, "subscriptionId" | "requiresMachineOnlySecret" | "mcpEndpointUrl" | "homeRenewal"> & { expiresAt: string },
    targetMachineId: string | null,
    privateVerifier = false,
): Sep3415DueRenewalDecision {
    const { subscriptionId, expiresAt, requiresMachineOnlySecret, mcpEndpointUrl, homeRenewal } = metadata;
    return privateVerifier || requiresMachineOnlySecret || (targetMachineId !== null && !mcpEndpointUrl && !homeRenewal)
        ? { kind: "warnAndRenewOnNextMachineOnline", subscriptionId, expiresAt,
            warningCode: AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1 }
        : { kind: "renewOnHomeSweep", subscriptionId, expiresAt };
}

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
    targetMachineId: string | null;
    mcpEndpointUrl?: string;
    homeRenewal?: Sep3415HomeRenewalV1;
    now: Date;
}>): Sep3415WebhookSubscriptionRenewalDecisionV1 {
    const { expiresAt } = params;
    if (!expiresAt) return { kind: "fresh" };
    const expiresAtMs = readSep3415SubscriptionExpiryMs(expiresAt);
    if (expiresAtMs === undefined || expiresAtMs > sep3415RenewalDeadline(params.now).getTime()) {
        return { kind: "fresh" };
    }
    return decideDueSep3415Renewal({ ...params, expiresAt }, params.targetMachineId);
}

type Sep3415MachineGrant = Omit<ManagedSep3415SubscriptionV1, "kind">;

function readSep3415HomeRenewalRouting(
    machine: Sep3415MachineGrant,
): Pick<Sep3415StoredSubscriptionMetadataV1, "homeRenewal" | "mcpEndpointUrl"> {
    if (machine.requiresMachineOnlySecret) return {};
    if (machine.subscription.homeRenewal) return { homeRenewal: machine.subscription.homeRenewal };
    const mcpEndpointUrl = readSep3415HomeRenewalUrlV1(machine.homeRenewalUrl);
    return mcpEndpointUrl ? { mcpEndpointUrl } : {};
}

function deferRefusedSep3415RenewalToMachine(
    endpoint: Readonly<{ id: string; accountId: string }>,
    metadata: Sep3415StoredSubscriptionMetadataV1,
    expected: Sep3415DueRenewalDecision,
): Sep3415SubscriptionPolicyUpdate {
    const { homeRenewal, mcpEndpointUrl, ...previous } = metadata;
    return {
        id: endpoint.id, accountId: endpoint.accountId, expected, healthChanged: true,
        metadata: { ...previous, warningCode: AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1 },
    };
}

function settleSep3415Renewal(params: Readonly<{
    endpoint: Readonly<{ id: string; accountId: string; routingPolicy: unknown }>;
    metadata: Sep3415StoredSubscriptionMetadataV1;
    expected: Sep3415SubscriptionPolicyUpdate["expected"];
    grant: Sep3415SubscriptionGrant;
    machine?: Sep3415MachineGrant;
    now: Date;
}>): Sep3415SubscriptionPolicyUpdate {
    const { endpoint, metadata, expected, grant, machine, now } = params;
    const { warningCode, expiresAt: previousExpiry, homeRenewal, mcpEndpointUrl, ...previous } = metadata;
    const renewalRouting = machine ? readSep3415HomeRenewalRouting(machine)
        : homeRenewal ? { homeRenewal } : mcpEndpointUrl ? { mcpEndpointUrl } : {};
    const expiresAt = grant.expiresAt === undefined ? previousExpiry : grant.expiresAt;
    const newAttention = grant.truncated && readStoredSep3415DeliveryAttention(endpoint.routingPolicy) !== "historyGap";
    return {
        id: endpoint.id,
        expected,
        metadata: {
            ...previous,
            ...renewalRouting,
            requiresMachineOnlySecret: !previous.eventName || (machine?.requiresMachineOnlySecret ?? previous.requiresMachineOnlySecret),
            subscriptionId: grant.subscriptionId ?? previous.subscriptionId,
            ...(expiresAt ? { expiresAt } : {}),
            renewedAt: now.toISOString(),
        },
        observedReplayCursor: readStoredSep3415ReplayCursor(endpoint.routingPolicy),
        replayCursor: grant.cursor,
        historyGap: Boolean(grant.truncated),
        accountId: endpoint.accountId,
        healthChanged: Boolean(warningCode || newAttention),
    };
}

type Sep3415SubscriptionPolicyUpdate = Readonly<{
    id: string;
    expected: Readonly<{ subscriptionId: string; expiresAt: string }>;
    accountId: string;
    healthChanged: boolean;
    metadata: Sep3415StoredSubscriptionMetadataV1;
    /** The position this renewal started from; a delivery accepted meanwhile has moved it on. */
    observedReplayCursor?: string;
    replayCursor?: string;
    historyGap?: boolean;
}>;

/** Both renewal paths settle against the grant whose expiry they observed. */
async function updateSep3415SubscriptionPolicies(updates: readonly Sep3415SubscriptionPolicyUpdate[]): Promise<number> {
    if (updates.length === 0) return 0;
    const { sql, join, identifier, withPolicyField, readPolicyText, activeGrant } = sep3415RoutingPolicySql();
    const updatedAt = new Date();
    return await inTx(async tx => {
        let updatedCount = 0;
        const healthChanges = new Set<string>();
        for (const chunk of portableQueryChunks({ values: updates, bindingsPerValue: 18, fixedBindings: 2 })) {
            const cases = join(chunk.map(item => {
                const policy = withPolicyField("sep3415Subscription", item.metadata);
                const storedCursor = readPolicyText("sep3415ReplayCursor");
                const withCursor = item.replayCursor === undefined ? policy : sql`CASE WHEN ${item.observedReplayCursor === undefined
                    ? sql`${storedCursor} IS NULL` : sql`${storedCursor} = ${item.observedReplayCursor}`}
                    THEN ${withPolicyField("sep3415ReplayCursor", item.replayCursor, policy)} ELSE ${policy} END`;
                const updated = item.historyGap ? withPolicyField("sep3415DeliveryAttention", "historyGap", withCursor) : withCursor;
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
                    AND ${activeGrant}
                    AND (${expected})
            `);
            updatedCount += updated;
            if (updated > 0) {
                for (const entry of chunk) {
                    // A grant that ran out before this save already shows as ended.
                    const lapsed = (readSep3415SubscriptionExpiryMs(entry.expected.expiresAt) ?? Infinity) <= updatedAt.getTime();
                    if (entry.healthChanged || lapsed) healthChanges.add(entry.accountId);
                }
            }
        }
        for (const accountId of [...healthChanges].sort()) await publishAutomationSourceStatusChangeTx(tx, accountId);
        // The schedule worker arms the renewal of a short grant.
        afterTx(tx, emitAutomationScheduleWake);
        return updatedCount;
    });
}

function readSep3415RenewalDelivery(
    endpoint: Readonly<{ id: string; routingPolicy: unknown }>,
    metadata: Sep3415StoredSubscriptionMetadataV1,
    expiresAt: string,
) {
    return {
        operationId: `${endpoint.id}:renew:${expiresAt}`,
        callbackUrl: metadata.callbackUrl,
        cursor: readStoredSep3415ReplayCursor(endpoint.routingPolicy),
        ttlMs: metadata.ttlMs,
    };
}

/** Reoffers due subscriptions to the declaring Machine, as it connects and on each maintenance pass while it is connected. */
export async function renewManagedSep3415WebhooksOnMachineOnline(params: Readonly<{
    target: Parameters<ForwardManagedPluginWebhookOperation>[0]["target"];
    forward: ForwardManagedPluginWebhookOperation;
    now?: Date;
    /** Only grants about to lapse; a computer that connects is offered every due one. */
    shortGrants?: boolean;
    /** Endpoints whose Home renewal failed in this sweep, including grants still routed to Home. */
    endpointIds?: ReadonlySet<string>;
}>): Promise<void> {
    const { accountId, machineId } = params.target;
    const { endpointIds } = params;
    const now = params.now ?? new Date();
    const endpoints = await readDueSep3415WebhookSubscriptions({ now, target: params.target, shortGrants: params.shortGrants });
    const due = endpoints.flatMap(endpoint => {
        if (endpointIds && !endpointIds.has(endpoint.id)) return [];
        const metadata = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
        if (!metadata?.expiresAt || !endpoint.targetMaterializationId) return [];
        const decision = decideDueSep3415Renewal({ ...metadata, expiresAt: metadata.expiresAt }, machineId, endpoint.privateVerifier);
        if (!endpointIds && decision.kind !== "warnAndRenewOnNextMachineOnline") return [];
        return [{ endpoint, metadata, decision, materializationId: endpoint.targetMaterializationId }];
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
    const credentials = await readPluginWebhookVerificationCredentialsBatchV1({
        routeIds: renewable.flatMap(({ endpoint }) => endpoint.privateVerifier ? [] : [endpoint.routeId]), now,
    });
    const refreshes = await Promise.all(renewable.map(async ({ endpoint, metadata, decision, materializationId, trigger }) => {
        const { privateVerifier } = endpoint;
        const signingSecret = privateVerifier ? undefined : credentials.get(endpoint.routeId)?.[0]?.secret;
        if (privateVerifier ? trigger.mode !== "e2ee" : !signingSecret) return null;
        if (trigger.mode === "e2ee" && !endpoint.sourceInstanceId) return null;
        const { callbackUrl, ...delivery } = readSep3415RenewalDelivery(endpoint, metadata, decision.expiresAt);
        const result = await params.forward({
            target: params.target,
            operation: {
                kind: "subscribeSep3415", endpointId: endpoint.id, ...delivery,
                materializationId, binding: trigger.binding, storedDefinitionEnvelope: trigger.storedDefinitionEnvelope,
                ...(trigger.mode === "e2ee" && endpoint.sourceInstanceId ? { sourceInstanceId: endpoint.sourceInstanceId } : {}),
                publicUrl: callbackUrl, ...(signingSecret ? { signingSecret } : {}),
            },
        }).catch(() => null);
        if (result?.kind !== "subscribedSep3415") return null;
        const grant = normalizeSep3415SubscriptionGrant(result.subscription);
        return grant ? settleSep3415Renewal({ endpoint, metadata, expected: decision, grant, now, machine: result }) : null;
    }));
    await updateSep3415SubscriptionPolicies(refreshes.filter((update) => update !== null));
}

export type Sep3415WebhookRenewalRequestV1 = Readonly<{
    endpointId: string;
    accountId: string;
    subscriptionId: string;
    eventName: string;
    callbackUrl: string;
    signingSecret?: string;
    mcpEndpointUrl?: string;
    argumentHeaders?: Sep3415HomeRenewalV1["argumentHeaders"];
    inputArgs?: Readonly<Record<string, unknown>>;
    cursor?: string;
    ttlMs?: number;
}>;

export type Sep3415WebhookRenewalResultV1 =
    | (Sep3415SubscriptionGrant & Readonly<{ skipped?: false }>)
    | Readonly<{ skipped: true; refused?: true }>;

async function requestHomeSep3415Renewal(
    renew: (input: Sep3415WebhookRenewalRequestV1) => Promise<Sep3415WebhookRenewalResultV1>,
    endpoint: Readonly<{ id: string; accountId: string; routingPolicy: unknown }>,
    metadata: Sep3415StoredSubscriptionMetadataV1,
    signingSecret: string | undefined,
): Promise<Sep3415WebhookRenewalResultV1> {
    if (!metadata.eventName) return { skipped: true };
    const mcpEndpointUrl = metadata.homeRenewal?.url ?? metadata.mcpEndpointUrl;
    return await renew({
        endpointId: endpoint.id,
        accountId: endpoint.accountId,
        subscriptionId: metadata.subscriptionId,
        eventName: metadata.eventName,
        callbackUrl: metadata.callbackUrl,
        ...(signingSecret ? { signingSecret } : {}),
        ...(mcpEndpointUrl ? { mcpEndpointUrl } : {}),
        ...(metadata.homeRenewal ? { argumentHeaders: metadata.homeRenewal.argumentHeaders } : {}),
        ...(metadata.inputArgs ? { inputArgs: metadata.inputArgs } : {}),
        cursor: readStoredSep3415ReplayCursor(endpoint.routingPolicy),
        ...(metadata.ttlMs !== undefined ? { ttlMs: metadata.ttlMs } : {}),
    });
}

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
            || !("id" in message) || message.id !== id) return { skipped: true };
        if ("error" in message) {
            const error = message.error;
            if ("result" in message || !error || typeof error !== "object"
                || !("code" in error) || typeof error.code !== "number"
                || !("message" in error) || typeof error.message !== "string") return { skipped: true };
            if (error.code === MCP_EVENT_CALLBACK_ENDPOINT_ERROR && "data" in error
                && error.data && typeof error.data === "object" && "reason" in error.data
                && (error.data.reason === "timeout" || error.data.reason === "http_5xx")) return { skipped: true };
            return { skipped: true, refused: true };
        }
        if (!("result" in message) || !message.result || typeof message.result !== "object" || !("resultType" in message.result)
            || message.result.resultType !== MCP_RESULT_TYPE_COMPLETE) return { skipped: true };
        const parsed = McpEventsSubscribeResultSchema.safeParse(message.result);
        if (!parsed.success) return { skipped: true };
        const grant = normalizeSep3415SubscriptionGrant(parsed.data);
        if (!grant?.subscriptionId || grant.subscriptionId.includes(signingSecret)
            || grant.cursor?.includes(signingSecret)) return { skipped: true };
        return grant;
    };
    try {
        const response = await transport.fetch(url, {
            method: "POST",
            headers: createMcp2026HttpRequestHeadersV1(method, input.argumentHeaders, input.eventName),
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
        if (!response.ok) {
            const { status } = response;
            return status >= 400 && status < 500 && status !== 408 && status !== 429
                ? { skipped: true, refused: true } : { skipped: true };
        }
        const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (mediaType === 'application/json') return readResult(await response.json());
        if (mediaType === 'text/event-stream' && response.body) {
            for await (const message of readMcpHttpEventStream(response.body)) {
                if (message && typeof message === "object" && "method" in message && !("id" in message)) continue;
                return readResult(message);
            }
        }
        return { skipped: true };
    } catch (error) {
        if (error instanceof OutboundIdentityEndpointError) {
            switch (error.code) {
                case "outbound_timeout":
                case "outbound_canceled": // Includes the caller's AbortSignal.timeout().
                case "outbound_dns_unresolved":
                case "outbound_transport_failed":
                    throw error;
                default:
                    return { skipped: true, refused: true };
            }
        }
        throw error;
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

function assertUsableSep3415SetupExpiry(expiresAt: string | null | undefined): void {
    if (expiresAt && (readSep3415SubscriptionExpiryMs(expiresAt) ?? 0) <= Date.now()) {
        throw new Sep3415WebhookSetupError("mcp_webhook_subscription_invalid");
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

type Sep3415SubscribeRequest = Readonly<{
    endpointId: string;
    operationId: string;
    sourceInstanceId: string;
    cursor?: string;
    name?: string;
    arguments?: Readonly<Record<string, unknown>>;
    callbackUrl: string;
    signingSecret?: string;
    target?: Sep3415WebhookTarget;
    ttlMs?: number;
}>;

export async function setupSep3415WebhookSubscriptionV1(params: Readonly<{
    accountId: string;
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    publicBaseUrl: string;
    ttlMs?: number;
    target?: Sep3415WebhookTarget;
}> & (Readonly<{ mode?: 'plain'; serverId: string; eventName: string;
    inputArgs?: Readonly<Record<string, unknown>>; existingEndpointId?: string;
    subscribe: (request: Sep3415SubscribeRequest & { signingSecret: string }) => Promise<Sep3415MachineGrant> }>
    | Readonly<{ mode: 'e2ee'; existingEndpointId: string;
        subscribe: (request: Sep3415SubscribeRequest) => Promise<Sep3415MachineGrant> }>)): Promise<Readonly<{
    endpointId: string;
    opaqueRouteId: string;
    callbackUrl: string;
    subscriptionId: string;
    expiresAt?: string;
    sourceIdentity: string;
    observation: ReturnType<typeof beginSep3415WebhookObservation>;
}>> {
    if (!params.existingEndpointId && params.mode !== 'e2ee' && readPrivateDeploymentBrokerOrigin()) {
        throw new Sep3415WebhookSetupError('broker_operation_unavailable');
    }
    const subscribe = (request: Sep3415SubscribeRequest) => {
        if (params.mode === 'e2ee') return params.subscribe(request);
        if (!request.signingSecret) throw new Sep3415WebhookSetupError("endpoint_unavailable");
        return params.subscribe({ ...request, signingSecret: request.signingSecret });
    };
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
        deletedAt: null, enabled: true, kind: "pluginEvent" as const, eventPluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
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
                    route: { select: { opaqueRouteId: true, privateBrokerCredential: true, currentCredential: { select: { credentialVersionId: true } } } },
                },
            });
            if (!endpoint?.sourceInstanceId) throw new Sep3415WebhookSetupError("endpoint_unavailable");
            const { id: endpointId, routeId, sourceInstanceId, route: { opaqueRouteId, currentCredential, privateBrokerCredential } } = endpoint;
            const privateVerifier = hasManagedSep3415PrivateVerifier(endpointId, routeId, privateBrokerCredential);
            const { targetMachineId: machineId, targetMachineInstallationId: installationId, targetMaterializationId: materializationId } = endpoint;
            const target = machineId && installationId && materializationId ? { machineId, installationId, materializationId } : undefined;
            if (endpoint.providerRepositoryHookId !== null && readStoredSep3415DeliveryAttention(endpoint.routingPolicy) !== "terminated") {
                const metadata = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
                if (!metadata) {
                    throw new Sep3415WebhookSetupError("mcp_webhook_subscription_invalid");
                }
                const result = { endpointId, opaqueRouteId, callbackUrl: metadata.callbackUrl,
                    subscriptionId: metadata.subscriptionId,
                    sourceIdentity: plainSourceIdentity ?? sourceInstanceId,
                    observation: beginSep3415WebhookObservation(endpointId, trigger.observationStartsAt ?? trigger.updatedAt, trigger.updatedAt),
                };
                const now = new Date();
                const expiryMs = metadata.expiresAt ? readSep3415SubscriptionExpiryMs(metadata.expiresAt) : undefined;
                if (metadata.expiresAt && expiryMs !== undefined && expiryMs <= now.getTime()) {
                    if (!privateVerifier && !currentCredential) {
                        throw new Sep3415WebhookSetupError("endpoint_unavailable");
                    }
                    const decision = decideDueSep3415Renewal({ ...metadata, expiresAt: metadata.expiresAt }, machineId, privateVerifier);
                    return { kind: "renewal", endpoint: { id: endpointId, accountId: params.accountId, routingPolicy: endpoint.routingPolicy },
                        target, metadata, decision, now, result, routeId, endpointId, opaqueRouteId, sourceInstanceId,
                        privateVerifier, credentialVersionId: currentCredential?.credentialVersionId } as const;
                }
                return { kind: "settled", result: { ...result, ...(metadata.expiresAt ? { expiresAt: metadata.expiresAt } : {}) } } as const;
            }
            if (!target || (!privateVerifier && !currentCredential)) {
                throw new Sep3415WebhookSetupError("target_unavailable");
            }
            return { kind: "existing", endpointId, routeId, opaqueRouteId, sourceInstanceId, target,
                privateVerifier, credentialVersionId: currentCredential?.credentialVersionId } as const;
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
        const signingSecret = staged.kind === "created" ? staged.signingSecret : staged.privateVerifier ? undefined
            : (await readPluginWebhookVerificationCredentialsV1({ routeId }))
                .find(credential => credential.credentialVersionId === staged.credentialVersionId)?.secret;
        if (!(staged.kind !== "created" && staged.privateVerifier) && !signingSecret) {
            throw new Sep3415WebhookSetupError("endpoint_unavailable");
        }
        if (staged.kind === "renewal") {
            const { endpoint, decision, now, result } = staged;
            let metadata = staged.metadata;
            let grant: Sep3415SubscriptionGrant | null = null;
            let machine: Sep3415MachineGrant | undefined;
            if (signingSecret && decision.kind === "renewOnHomeSweep") {
                const home = await requestHomeSep3415Renewal(renewSep3415WebhookSubscriptionOverHttpV1, endpoint, metadata, signingSecret)
                    .catch((error: unknown): Sep3415WebhookRenewalResultV1 => {
                        if (!target || (error instanceof Error && error.name === "AbortError")) throw error;
                        return { skipped: true };
                    });
                if (!home.skipped) {
                    grant = home;
                } else if (!target) {
                    throw new Sep3415WebhookSetupError("mcp_webhook_subscription_invalid");
                } else if (home.refused) {
                    const fallback = deferRefusedSep3415RenewalToMachine(endpoint, metadata, decision);
                    if (!await updateSep3415SubscriptionPolicies([fallback])) throw new Sep3415WebhookSetupError("endpoint_unavailable");
                    metadata = fallback.metadata;
                }
            }
            if (!grant) {
                machine = await subscribe({
                    endpointId, sourceInstanceId, target, signingSecret,
                    ...readSep3415RenewalDelivery(endpoint, metadata, decision.expiresAt),
                });
                grant = normalizeSep3415SubscriptionGrant(machine.subscription);
            }
            if (!grant) throw new Sep3415WebhookSetupError("mcp_webhook_subscription_invalid");
            const update = settleSep3415Renewal({ endpoint, metadata, expected: decision, grant, now, machine });
            const expiresAt = update.metadata.expiresAt;
            assertUsableSep3415SetupExpiry(expiresAt);
            if (!await updateSep3415SubscriptionPolicies([update])) throw new Sep3415WebhookSetupError("endpoint_unavailable");
            return { ...result, subscriptionId: update.metadata.subscriptionId, ...(expiresAt ? { expiresAt } : {}) };
        }
        const callbackUrl = formatPluginWebhookEndpointPublicUrlV1(params.publicBaseUrl, opaqueRouteId);
        const machine = await subscribe({
            endpointId, operationId: `${endpointId}:subscribe`, sourceInstanceId, ...(plainSource ? { name: plainSource.eventName } : {}),
            ...(plainSource?.inputArgs ? { arguments: plainSource.inputArgs } : {}),
            callbackUrl, signingSecret, ...(target ? { target } : {}),
            ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
        });
        const grant = normalizeSep3415SubscriptionGrant(machine.subscription);
        if (!grant?.subscriptionId) throw new Sep3415WebhookSetupError("mcp_webhook_subscription_invalid");
        const { subscriptionId, expiresAt, cursor, truncated } = grant;
        assertUsableSep3415SetupExpiry(expiresAt);
        const requiresMachine = params.mode === 'e2ee' || machine.requiresMachineOnlySecret;
        const storedMetadata: Sep3415StoredSubscriptionMetadataV1 = {
            v: 1, subscriptionId, callbackUrl,
            ...(plainSource ? { serverId: plainSource.serverId, eventName: plainSource.eventName } : {}),
            ...(requiresMachine ? {} : readSep3415HomeRenewalRouting(machine)),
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
                    // The server accepted this address and secret; nothing is left for the person to set up.
                    providerConfirmedAt: new Date(),
                    routingPolicy: {
                        sep3415Subscription: storedMetadata,
                        ...(cursor !== undefined ? { sep3415ReplayCursor: cursor } : {}),
                        ...(truncated ? { sep3415DeliveryAttention: "historyGap" } : {}),
                    } as never,
                },
                select: { id: true },
            });
            await ensureAutomationEventCatalogStateTx({ tx, accountId: params.accountId, projectionChanged: true });
            if (expiresAt) afterTx(tx, emitAutomationScheduleWake);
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

/** A grant that runs out changes what its trigger shows without any write, so tell the open pages. */
export async function publishLapsedSep3415WebhookGrantsV1(from: Date, now: Date): Promise<void> {
    const failures: unknown[] = [];
    for (const accountId of await readSep3415LapsedGrantAccounts(from, now)) {
        // One Account that can't be told keeps the news from nobody else.
        await inTx(async tx => await publishAutomationSourceStatusChangeTx(tx, accountId)).catch(error => { failures.push(error); });
    }
    if (failures.length > 0) throw failures[0];
}

/**
 * Home maintenance sweep pass for finite-TTL SEP-3415 webhook subscriptions (`OQ-MCP-3`).
 * Zero idle work when no `happier.mcp.events` endpoints exist.
 */
export async function sweepSep3415WebhookSubscriptionRenewalsV1(params: Readonly<{
    batchSize: number;
    afterEndpointId?: string;
    now: Date;
    /** Only grants about to lapse; the hourly pass covers every other one. */
    shortGrants?: boolean;
    renewSubscription: (input: Sep3415WebhookRenewalRequestV1) => Promise<Sep3415WebhookRenewalResultV1>;
    /** Reaches a connected computer for subscriptions Home could not renew. */
    forward?: ForwardManagedPluginWebhookOperation;
}>): Promise<Readonly<{ examined: number; renewed: number; warned: number; nextEndpointId?: string }>> {
    const { batchSize, afterEndpointId, now, shortGrants, renewSubscription, forward } = params;
    let endpoints = await readDueSep3415WebhookSubscriptions({ now, afterEndpointId, batchSize, shortGrants });
    const examined = endpoints.length;
    const nextEndpointId = examined === batchSize ? endpoints.at(-1)!.id : undefined;
    if (forward) {
        const targets = new Map<string, Parameters<ForwardManagedPluginWebhookOperation>[0]["target"]>();
        for (const { accountId, targetMachineId: machineId, targetMachineInstallationId: installationId, routingPolicy, privateVerifier } of endpoints) {
            const meta = readStoredSep3415SubscriptionMetadata(routingPolicy);
            if (!meta?.expiresAt || !machineId || !installationId
                || decideDueSep3415Renewal({ ...meta, expiresAt: meta.expiresAt }, machineId, privateVerifier).kind === "renewOnHomeSweep") continue;
            targets.set(`${accountId}:${machineId}:${installationId}`, { accountId, machineId, installationId });
        }
        if (targets.size > 0) {
            const expiryBefore = new Map(endpoints.map(({ id, routingPolicy }) => [id, readStoredSep3415SubscriptionMetadata(routingPolicy)?.expiresAt]));
            await Promise.allSettled([...targets.values()].map(target => renewManagedSep3415WebhooksOnMachineOnline({ target, forward, now, shortGrants })));
            endpoints = (await readDueSep3415WebhookSubscriptions({ now, afterEndpointId, batchSize, shortGrants }))
                // A grant of an hour is due again at once. One just renewed waits for the next pass and gets no warning.
                .filter(({ id, routingPolicy }) => (nextEndpointId === undefined || id <= nextEndpointId)
                    && readStoredSep3415SubscriptionMetadata(routingPolicy)?.expiresAt === expiryBefore.get(id));
        }
    }
    const evaluated = endpoints.flatMap((endpoint) => {
        const meta = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
        if (!meta?.expiresAt) return [];
        const decision = decideDueSep3415Renewal({ ...meta, expiresAt: meta.expiresAt }, endpoint.targetMachineId, endpoint.privateVerifier);
        return [{ endpoint, accountId: endpoint.accountId, meta, decision }] as const;
    });
    const renewRouteIds = evaluated
        .filter(({ decision }) => decision.kind === "renewOnHomeSweep")
        .map(({ endpoint }) => endpoint.routeId);
    const credentialsByRouteId = renewRouteIds.length > 0
        ? await readPluginWebhookVerificationCredentialsBatchV1({ routeIds: renewRouteIds, now }).catch(() => new Map())
        : new Map<string, ReadonlyArray<Readonly<{ credentialVersionId: string; secret: string }>>>();

    const pendingUpdates: Sep3415SubscriptionPolicyUpdate[] = [];
    const failedRenewalsByTarget = new Map<string, {
        target: Parameters<ForwardManagedPluginWebhookOperation>[0]["target"];
        endpointIds: Set<string>;
    }>();
    const renewableItems: Array<(typeof evaluated)[number]> = [];
    let renewed = 0;
    let warned = 0;

    for (const item of evaluated) {
        if (item.decision.kind === "warnAndRenewOnNextMachineOnline") {
            if (item.meta.warningCode !== item.decision.warningCode) {
                pendingUpdates.push({
                    id: item.endpoint.id,
                    expected: item.decision,
                    accountId: item.accountId,
                    healthChanged: true,
                    metadata: {
                        ...item.meta,
                        warningCode: item.decision.warningCode,
                    },
                });
                warned += 1;
            }
            continue;
        }
        renewableItems.push(item);
    }

    if (renewableItems.length > 0) {
        const workerCount = Math.min(6, renewableItems.length);
        let nextIndex = 0;
        const renewalUpdates: Array<Sep3415SubscriptionPolicyUpdate | null> = new Array(renewableItems.length).fill(null);

        await Promise.all(
            Array.from({ length: workerCount }, async () => {
                while (true) {
                    const index = nextIndex;
                    nextIndex += 1;
                    if (index >= renewableItems.length) return;
                    const { endpoint, meta, decision } = renewableItems[index]!;
                    const signingSecret = credentialsByRouteId.get(endpoint.routeId)?.[0]?.secret;
                    const renewedResult = await requestHomeSep3415Renewal(renewSubscription, endpoint, meta, signingSecret)
                        .catch((): Sep3415WebhookRenewalResultV1 => ({ skipped: true }));
                    if (renewedResult.skipped) {
                        const { accountId, targetMachineId: machineId, targetMachineInstallationId: installationId } = endpoint;
                        if (renewedResult.refused && machineId !== null) {
                            renewalUpdates[index] = deferRefusedSep3415RenewalToMachine(endpoint, meta, decision);
                        }
                        if (forward && machineId && installationId) {
                            const key = `${accountId}:${machineId}:${installationId}`;
                            const failed = failedRenewalsByTarget.get(key);
                            if (failed) {
                                failed.endpointIds.add(endpoint.id);
                            } else {
                                failedRenewalsByTarget.set(key, {
                                    target: { accountId, machineId, installationId }, endpointIds: new Set([endpoint.id]),
                                });
                            }
                        }
                        continue;
                    }
                    renewalUpdates[index] = settleSep3415Renewal({
                        endpoint, expected: decision, metadata: meta, grant: renewedResult, now,
                    });
                }
            }),
        );

        for (const update of renewalUpdates) {
            if (!update) continue;
            pendingUpdates.push(update);
            if (update.metadata.warningCode) warned += 1;
            else renewed += 1;
        }
    }

    await updateSep3415SubscriptionPolicies(pendingUpdates);
    if (forward && failedRenewalsByTarget.size > 0) {
        await Promise.allSettled([...failedRenewalsByTarget.values()].map(({ target, endpointIds }) =>
            renewManagedSep3415WebhooksOnMachineOnline({ target, endpointIds, forward, now, shortGrants })));
    }
    return {
        examined,
        renewed,
        warned,
        ...(nextEndpointId === undefined ? {} : { nextEndpointId }),
    };
}
