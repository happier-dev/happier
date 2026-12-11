import { randomBytes as nodeRandomBytes } from "node:crypto";

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

export function createGeneratedPluginWebhookCredentialMaterialV1(params?: Readonly<{
    randomBytes?: (length: number) => Uint8Array;
    verifierKind?: string;
}>): Readonly<{ credentialVersionId: string; secret: string }> {
    const randomBytes = params?.randomBytes
        ?? ((length: number) => Uint8Array.from(nodeRandomBytes(length)));
    const versionBytes = randomBytes(16);
    if (versionBytes.byteLength !== 16) {
        throw new TypeError("Plugin webhook credential version identity requires exactly 16 bytes");
    }
    const secretBytes = randomBytes(32);
    if (secretBytes.byteLength !== 32) {
        throw new TypeError("Plugin webhook signing secret requires exactly 32 bytes");
    }
    return {
        credentialVersionId: `wh_cred_${encodeBase64(versionBytes, "base64url")}`,
        secret: params?.verifierKind === "standard_webhooks_v1"
            ? `whsec_${encodeBase64(secretBytes, "base64")}`
            : encodeBase64(secretBytes, "base64url"),
    };
}
