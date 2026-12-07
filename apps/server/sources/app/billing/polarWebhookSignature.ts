import { createStandardWebhooksHmacVerifierV1 } from "@/app/plugins/webhooks/verifiers/catalog";

/**
 * Verifies a Standard Webhooks signature (Polar secrets created on or after 2026-09-08 use the
 * standard as-is): HMAC-SHA256 over `{webhook-id}.{webhook-timestamp}.{raw body}`, keyed by the
 * base64-decoded secret (an optional `whsec_` prefix is not part of the key). The header lists
 * one or more space-separated `v1,<base64>` signatures; any match passes.
 *
 * No timestamp window: every delivery is re-read from Polar, so a replay converges to the same
 * state and writes nothing.
 */
export function verifyPolarWebhookSignature(params: Readonly<{
    secret: string;
    rawBody: string;
    webhookId: string | undefined;
    webhookTimestamp: string | undefined;
    webhookSignature: string | undefined;
}>): boolean {
    const verifier = createStandardWebhooksHmacVerifierV1({
        secret: params.secret,
        request: {
            headers: {
                "webhook-id": params.webhookId,
                "webhook-timestamp": params.webhookTimestamp,
            },
            now: new Date(0),
        },
        idHeader: "webhook-id",
        timestampHeader: "webhook-timestamp",
        requirePrefix: false,
        enforceTimestampWindow: false,
    });
    verifier.update(Buffer.from(params.rawBody, "utf8"));
    return verifier.verify(params.webhookSignature);
}
