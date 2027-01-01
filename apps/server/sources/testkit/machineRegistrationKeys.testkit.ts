import { encodeBase64 } from "@happier-dev/protocol/crypto/base64";

/** The two public keys a computer names in its registration and in the proof it signs for it. */
export function machineRegistrationKeys(keys: Readonly<{ ed25519PublicKey: Uint8Array; publicKey: Uint8Array }>) {
    return {
        installationPublicKey: encodeBase64(keys.ed25519PublicKey, "base64url"),
        installationMlDsa65PublicKey: encodeBase64(keys.publicKey, "base64url"),
    };
}
