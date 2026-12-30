import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { ED25519_SIGNATURE_BYTES, signEd25519Message, verifyEd25519Signature } from '../../crypto/ed25519.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';

type InstallationXWingKeyV1 = Readonly<{ installationId: string; installationXWingPublicKey: string }>;

/** Public and good for nothing else: unlike a registration proof it names no Account, Machine or request. */
function signingInput({ installationId, installationXWingPublicKey }: InstallationXWingKeyV1): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:machine-installation-xwing-key:v1', installationId, installationXWingPublicKey,
    }));
}

/** An installation names its own X-Wing key, so whoever knows its Ed25519 key needs no Home's word for the other. */
export function signMachineInstallationXWingKeyV1(
    key: InstallationXWingKeyV1,
    installationPrivateKey: Uint8Array,
    signMessage = signEd25519Message,
): string {
    return encodeCanonicalBase64Url(signMessage(signingInput(key), installationPrivateKey));
}

export function verifyMachineInstallationXWingKeyV1(key: InstallationXWingKeyV1 & Readonly<{
    signature: string | undefined; installationPublicKey: Uint8Array;
}>): boolean {
    const signature = key.signature === undefined ? null : decodeCanonicalBase64UrlFixedLength(key.signature, ED25519_SIGNATURE_BYTES);
    return signature !== null && verifyEd25519Signature(signingInput(key), signature, key.installationPublicKey);
}
