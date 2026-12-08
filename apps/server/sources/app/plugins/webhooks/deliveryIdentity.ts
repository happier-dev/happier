import { createHash } from "node:crypto";

import type { PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

function updateLengthPrefixedUtf8(hash: ReturnType<typeof createHash>, value: string): void {
    const bytes = Buffer.from(value, "utf8");
    const length = Buffer.allocUnsafe(4);
    length.writeUInt32BE(bytes.byteLength, 0);
    hash.update(length);
    hash.update(bytes);
}

export function createPluginWebhookDeliveryIdentityDigestV1(params: {
    verifierKind: PluginWebhookVerifierV1['kind'];
    routeId: string;
    providerDeliveryId: string;
    providerInstallationId?: string;
}): string {
    const hash = createHash("sha256");
    updateLengthPrefixedUtf8(hash, params.verifierKind);
    updateLengthPrefixedUtf8(hash, params.routeId);
    if (params.providerInstallationId !== undefined) {
        updateLengthPrefixedUtf8(hash, params.providerInstallationId);
    }
    updateLengthPrefixedUtf8(hash, params.providerDeliveryId);
    return hash.digest("hex");
}

/**
 * Canonical Automation event dedupe key for verified webhook/channel ingress.
 * Includes every input that distinguishes a delivery so identical provider
 * delivery IDs from different tenants, providers, installations, or channel
 * bindings never collide.
 */
export function createVerifiedWebhookIngressEventDedupeKeyV1(params: Readonly<{
    accountId: string;
    pluginId: string;
    verifierKind: string;
    routeId: string;
    endpointId: string;
    providerInstallationId: string | null;
    sourceInstanceId: string;
    providerDeliveryId: string;
}>): string {
    const hash = createHash("sha256");
    updateLengthPrefixedUtf8(hash, "happier.webhook-ingress-event-dedupe.v1");
    updateLengthPrefixedUtf8(hash, params.accountId);
    updateLengthPrefixedUtf8(hash, params.pluginId);
    updateLengthPrefixedUtf8(hash, params.verifierKind);
    updateLengthPrefixedUtf8(hash, params.routeId);
    updateLengthPrefixedUtf8(hash, params.endpointId);
    updateLengthPrefixedUtf8(hash, params.providerInstallationId ?? "");
    updateLengthPrefixedUtf8(hash, params.sourceInstanceId);
    updateLengthPrefixedUtf8(hash, params.providerDeliveryId);
    return `wh_evt_v1:${hash.digest("hex")}`;
}
