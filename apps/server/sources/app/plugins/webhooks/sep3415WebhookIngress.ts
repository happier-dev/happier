import { createHash } from "node:crypto";
import {
    evaluateAutomationEventFilterV1,
    type AutomationEventFilterV1,
} from "@happier-dev/protocol/automations/event";
import {
    buildAutomationPluginEventOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1,
    type AutomationOccurrenceKeyV1,
} from "@happier-dev/protocol/automations/automationOccurrenceV1";
import { AutomationStoredContentEnvelopeV1Schema } from "@happier-dev/protocol/automations/automationStoredContentEnvelopeV1";
import type { AutomationRunPluginEventTriggerEvidenceV1 } from "@happier-dev/protocol/automations/automationRunExecutionRecipeV1";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import { createCanonicalJsonSigningInput } from "@happier-dev/protocol/crypto/canonicalJson";
import {
    buildSep3415EventSourceIdentityV1 as buildCanonicalSep3415EventSourceIdentityV1,
    McpEventEnvelopeV1Schema,
    type McpEventEnvelopeV1,
    type McpUntrustedExternalEventEnvelopeV1,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { encodePlainAutomationOccurrenceEvidence } from "@/app/automations/automationOccurrencePersistence";
import {
    admitAutomationRunsTx,
    type AutomationRunAdmissionIneligibleReason,
} from "@/app/automations/automationRunAdmissionService";
import { inTx } from "@/storage/inTx";
import {
    readPluginWebhookSignedVerifierV1,
    STANDARD_WEBHOOKS_TIMESTAMP_WINDOW_SECONDS_V1,
} from "./verifiers/catalog";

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

function encodeExecutionTriggerEvidence(evidence: AutomationRunPluginEventTriggerEvidenceV1): string {
    return createCanonicalJsonSigningInput(
        AutomationStoredContentEnvelopeV1Schema.parse({ t: "plain", v: evidence }),
    );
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
        reason: "filtered";
        untrustedEvent: McpUntrustedExternalEventEnvelopeV1;
    }>
    | Readonly<{
        kind: "ineligible";
        reason: AutomationRunAdmissionIneligibleReason;
        untrustedEvent: McpUntrustedExternalEventEnvelopeV1;
    }>
    | Readonly<{
        kind: "rejected";
        statusCode: 400 | 401;
        code:
            | "webhook_timestamp_out_of_window"
            | "webhook_signature_invalid"
            | "invalid_mcp_event_payload";
    }>;

/**
 * Devices-off Always-On SEP-3415 Standard Webhooks ingress into Home's canonical
 * `durablePush` / Automation occurrence admission owner (`admitAutomationRunsTx`):
 * 1. Enforces Standard Webhooks 5-minute replay window + `whsec_` HMAC-SHA256 signature
 *    via `standard_webhooks_v1` (0 DB writes on refusal).
 * 2. Validates the SEP-3415 event envelope and labels it explicitly untrusted
 *    (`McpUntrustedExternalEventEnvelopeV1Schema`).
 * 3. Evaluates any declarative trigger filter before DB admission / Machine wake.
 * 4. Admits 1 canonical Automation occurrence per unique `(sourceIdentity, eventId)`
 *    even when every user Machine is offline; duplicate `webhook-id` / `eventId`
 *    replays converge idempotently with 0 new runs.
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

    let decodedJson: unknown;
    try {
        decodedJson = JSON.parse(UTF8_DECODER.decode(params.rawBody));
    } catch {
        return { kind: "rejected", statusCode: 400, code: "invalid_mcp_event_payload" };
    }
    const parsedEvent = McpEventEnvelopeV1Schema.safeParse(decodedJson);
    if (!parsedEvent.success) {
        return { kind: "rejected", statusCode: 400, code: "invalid_mcp_event_payload" };
    }

    const untrustedEvent = wrapSep3415UntrustedExternalEventV1({
        sourceIdentity: params.sourceIdentity,
        event: parsedEvent.data,
        receivedAtMs: now.getTime(),
    });

    if (params.filter && !evaluateAutomationEventFilterV1(params.filter, untrustedEvent as Record<string, unknown>)) {
        return { kind: "skipped", reason: "filtered", untrustedEvent };
    }

    const triggerId = AutomationTriggerIdSchema.parse(params.triggerId);
    const occurrenceId = createHash("sha256")
        .update(createCanonicalJsonSigningInput([params.sourceIdentity, untrustedEvent.eventId]))
        .digest("hex");
    const occurredAt = parseEventOccurredAtMs(untrustedEvent.timestamp, now);
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
        eventRef: params.eventRef,
        sourceSelectorId: params.sourceSelectorId,
        occurrenceId,
        occurredAt,
        payload: untrustedEvent as Record<string, unknown>,
    });
    const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });

    const [admission] = await inTx(async (tx) => (
        await admitAutomationRunsTx({
            tx,
            accountId: params.accountId,
            admissions: [{
                automationId: params.automationId,
                now,
                triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
                executionTriggerEvidenceEnvelope: encodeExecutionTriggerEvidence({
                    ...evidence,
                    sourceInstanceId: params.sourceIdentity,
                    sourceContractVersion: 1,
                    observationReceivedAt: now.getTime(),
                    filter: { version: params.filter ? 1 : null, result: "matched" },
                }),
                cause: {
                    kind: "trigger",
                    triggerId,
                    triggerRevision: params.triggerRevision,
                    triggerKind: "pluginEvent",
                    occurrenceKey,
                    occurredAt: evidence.occurredAt,
                    evidence: {
                        eventRef: params.eventRef,
                        sourceSelectorId: evidence.sourceSelectorId,
                    },
                },
            }],
        })
    ));

    if (!admission) {
        return { kind: "ineligible", reason: "automationNotFound", untrustedEvent };
    }
    if (admission.kind === "admitted") {
        return { kind: "admitted", runId: admission.run.id, occurrenceKey, untrustedEvent };
    }
    if (admission.kind === "rejoined") {
        return { kind: "duplicate", runId: admission.run.id, occurrenceKey, untrustedEvent };
    }
    return { kind: "ineligible", reason: admission.reason, untrustedEvent };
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
