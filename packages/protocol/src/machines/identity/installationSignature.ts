import { decodeBase64 } from '../../crypto/base64.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../crypto/accountMlDsa65WireSizes.js';
import { deriveMachineInstallationMlDsa65Seed } from '../../crypto/keyDerivation.js';
import { deriveMlDsa65PublicKey, signMlDsa65, verifyMlDsa65 } from '../../crypto/mlDsa65.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';
import {
    buildBasicMachineInstallationProofPayloadBytes, MachineInstallationPrivateKeySchema, MachineInstallationProofV1Schema,
    type MachineInstallationBasicProofPayloadV1, type MachineInstallationProofV1, type SignMachineInstallationMessage,
} from './installationKeySchemas.js';

/** The computer's ML-DSA-65 public key. `installationSecretKey` is the whole secret in installation-identity.json. */
export function deriveMachineInstallationMlDsa65PublicKey(installationSecretKey: Uint8Array): Uint8Array {
    const seed = deriveMachineInstallationMlDsa65Seed(installationSecretKey);
    try {
        return deriveMlDsa65PublicKey(seed);
    } finally {
        seed.fill(0);
    }
}

/** Signs with the library. The command line passes its runtime's own signer instead. */
export const signMachineInstallationMessage: SignMachineInstallationMessage = (message, installationSecretKey) => {
    const seed = deriveMachineInstallationMlDsa65Seed(installationSecretKey);
    try {
        return signMlDsa65(message, seed);
    } finally {
        seed.fill(0);
    }
};

/** One statement of a computer as every proof carries it: signed with the key derived from its stored secret, base64url. */
export function signMachineInstallationStatement(message: Uint8Array, privateKey: string | Uint8Array,
    signMessage: SignMachineInstallationMessage): string {
    const secretKey = typeof privateKey === 'string'
        ? decodeBase64(MachineInstallationPrivateKeySchema.parse(privateKey), 'base64url') : privateKey;
    return encodeCanonicalBase64Url(signMessage(message, secretKey));
}

/** The one check of a computer's signature. Any other form of key or signature is refused. */
export function verifyMachineInstallationStatement(message: Uint8Array, signature: string, publicKey: string | Uint8Array): boolean {
    const key = typeof publicKey === 'string'
        ? decodeCanonicalBase64UrlFixedLength(publicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) : publicKey;
    const signatureBytes = decodeCanonicalBase64UrlFixedLength(signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    return key !== null && signatureBytes !== null && verifyMlDsa65(message, signatureBytes, key);
}

export function verifyMachineInstallationProofBytes(params: Readonly<{
    buildPayloadBytes: () => Uint8Array;
    proof: MachineInstallationProofV1;
    publicKey: string | Uint8Array;
}>): boolean {
    const proof = MachineInstallationProofV1Schema.safeParse(params.proof);
    if (!proof.success) return false;
    try {
        return verifyMachineInstallationStatement(params.buildPayloadBytes(), proof.data.signature, params.publicKey);
    } catch {
        return false;
    }
}

export function verifyBasicMachineInstallationProof(params: Readonly<{
    payload: MachineInstallationBasicProofPayloadV1;
    proof: MachineInstallationProofV1;
    publicKey: string | Uint8Array;
}>): boolean {
    return verifyMachineInstallationProofBytes({
        buildPayloadBytes: () => buildBasicMachineInstallationProofPayloadBytes(params.payload),
        proof: params.proof, publicKey: params.publicKey,
    });
}
