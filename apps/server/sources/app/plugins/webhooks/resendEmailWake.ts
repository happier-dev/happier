import { createFetchPluginHttpRuntime } from "@happier-dev/cli-common/plugins/http";
import {
    EMAIL_CHANNEL_PLUGIN_ID,
    EMAIL_RESEND_WEBHOOK_ID,
    readSignedResendReceipt,
    verifyResendReceivedEmail,
} from "@happier-dev/plugins-channel-email/hosted";

import { readOwnedHomeCloudEmailCredentialInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { readPrivateDeploymentBrokerOrigin } from "@/app/deployments/privateBroker/submitPrivateBrokerOperation";
import { inTx } from "@/storage/inTx";

import { publishVerifiedEmailDeliveryWake } from "./deliveryStore";
import { decidePluginWebhookSenderV1 } from "./routingKind";
import type { ActivePluginWebhookEndpointV1 } from "./routeStore";
import { PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1 } from "./verifiers/catalog";

/** A temporary failure is retried by Resend after the delivery has been queued. */
export async function checkAdmittedResendDeliveryForWake(input: Readonly<{
    endpoint: ActivePluginWebhookEndpointV1;
    deliveryId: string;
    rawBody: Uint8Array;
    accountEncryptionMode: "plain" | "e2ee";
    now: Date;
    deadlineAtMs?: number;
    signal?: AbortSignal;
}>): Promise<"settled" | "retry"> {
    const { endpoint, signal } = input;
    if (endpoint.pluginId !== EMAIL_CHANNEL_PLUGIN_ID || endpoint.webhookContributionId !== EMAIL_RESEND_WEBHOOK_ID
        || readPrivateDeploymentBrokerOrigin()) return "settled";
    if (signal?.aborted) return "retry";
    const receipt = readSignedResendReceipt(input.rawBody);
    if (!receipt) return "settled";
    try {
        const credential = await inTx(tx => readOwnedHomeCloudEmailCredentialInTx(tx, {
            ownerAccountId: endpoint.accountId, endpointId: endpoint.endpointId,
            requestId: input.deliveryId, accountEncryptionMode: input.accountEncryptionMode, signal,
        }), { isolationLevel: "Serializable", signal });
        if (!credential.ok) return "settled";
        const http = createFetchPluginHttpRuntime(globalThis.fetch);
        const verified = await verifyResendReceivedEmail({
            apiKey: credential.value.resendApiKey, emailId: receipt.data.email_id, messageId: receipt.data.message_id,
            recipient: credential.value.emailEndpoint.receivingAddress, signal,
            request: request => http.request(request, { signal }),
        });
        if (verified.kind === "notReady") {
            return verified.reason === "rateLimited" || verified.reason === "network" ? "retry" : "settled";
        }
        if (verified.kind !== "verified") return "settled";
        if (decidePluginWebhookSenderV1(PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1, endpoint.routingPolicy, {
            kind: "emailSenderAllowListV1", senderId: verified.from,
        }, input.now).kind !== "allowed") return "settled";
        await publishVerifiedEmailDeliveryWake({
            accountId: endpoint.accountId, deliveryId: input.deliveryId, endpointId: endpoint.endpointId,
            endpointRevision: endpoint.revision, machineId: endpoint.targetMaterialization.machineId,
            deadlineAtMs: input.deadlineAtMs, signal,
        });
        return "settled";
    } catch {
        // The delivery stays queued if the request times out or the wake transaction fails.
        return "retry";
    }
}
