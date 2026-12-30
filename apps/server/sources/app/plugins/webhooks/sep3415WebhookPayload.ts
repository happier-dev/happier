import { McpEventEnvelopeV1Schema, type McpEventEnvelopeV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { AutomationWebhookTerminationReasonV1 } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';

import type { Sep3415WebhookControl } from './sep3415SubscriptionMetadata';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

// The SEP-3415 terminal errors with a recovery message shared by poll, stream and webhook.
const terminationReasons: Readonly<Partial<Record<number, AutomationWebhookTerminationReasonV1>>> = {
    [-32024]: "access_denied",
    [-32023]: "definitionStale",
    [-32026]: "sourceContractIncompatible",
};

export function parseSep3415WebhookPayload(rawBody: Uint8Array):
    | Readonly<{ kind: "challenge"; challenge: string }>
    | Readonly<{ kind: "event"; event: McpEventEnvelopeV1 }>
    | Sep3415WebhookControl
    | null {
    let decodedJson: unknown;
    try {
        decodedJson = JSON.parse(UTF8_DECODER.decode(rawBody));
    } catch {
        return null;
    }
    if (!decodedJson || typeof decodedJson !== "object" || Array.isArray(decodedJson)) {
        return null;
    }
    const record = decodedJson as Record<string, unknown>;
    if (
        (record.type === "verification" || record.type === "webhook.verification")
        && typeof record.challenge === "string"
        && record.challenge.length > 0
    ) {
        return { kind: "challenge", challenge: record.challenge };
    }
    if (record.type === "gap") {
        return typeof record.cursor === "string" ? { kind: "gap", cursor: record.cursor } : null;
    }
    if (record.type === "terminated") {
        const error = record.error;
        if (!error || typeof error !== "object" || !("code" in error) || typeof error.code !== "number"
            || !Number.isInteger(error.code) || !("message" in error) || typeof error.message !== "string") return null;
        return { kind: "terminated", reason: terminationReasons[error.code] };
    }
    const parsedEvent = McpEventEnvelopeV1Schema.safeParse(decodedJson);
    return parsedEvent.success ? { kind: "event", event: parsedEvent.data } : null;
}
