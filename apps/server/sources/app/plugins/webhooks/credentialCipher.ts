import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { decryptString, encryptString } from "@/modules/encrypt";

import type { PluginWebhookSignedVerifierKindV1 } from "./verifiers/catalog";

export type PluginWebhookCredentialIdentityV1 = Readonly<{
    routeId: string;
    verifierKind: PluginWebhookSignedVerifierKindV1;
    credentialVersionId: string;
}>;

export function pluginWebhookCredentialEncryptionPathV1(identity: PluginWebhookCredentialIdentityV1): string[] {
    return [
        "storage",
        "plugin_webhook_ingress",
        "server_cluster_credential",
        identity.routeId,
        identity.verifierKind,
        identity.credentialVersionId,
        "v1",
    ];
}

function requireHomeWebhookCredentialCustody(): void {
    if (isHappierCloudCredentialDeployment()) throw createActionExecuteFailureError(brokerUnavailable());
}

export function encryptPluginWebhookCredentialSecretV1(params: PluginWebhookCredentialIdentityV1 & Readonly<{
    secret: string;
}>): Uint8Array<ArrayBuffer> {
    requireHomeWebhookCredentialCustody();
    return encryptString(pluginWebhookCredentialEncryptionPathV1(params), params.secret);
}

export function decryptPluginWebhookCredentialSecretV1(params: PluginWebhookCredentialIdentityV1 & Readonly<{
    encryptedSecret: Uint8Array<ArrayBuffer>;
}>): string {
    requireHomeWebhookCredentialCustody();
    return decryptString(pluginWebhookCredentialEncryptionPathV1(params), params.encryptedSecret);
}
