import { encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { sealXWingBoxV1 } from '../crypto/xWingBoxV1.js';
import { loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import type { BrokerSealedSecretV1 } from './brokerJobV1.js';

export async function sealBrokerOperandV1(input: Readonly<{
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    context: (keyId: string) => Uint8Array;
    value: unknown;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<BrokerSealedSecretV1 | null> {
    const { keyId, publicKey } = input.wrappingKey;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!recipientPublicKey) return null;
    const kem = await loadXWingDraft11();
    const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput(input.value));
    try {
        return { keyId, ciphertext: encodeBase64(sealXWingBoxV1({ plaintext, recipientPublicKey, kem,
            purpose: 'private-deployment-broker', context: input.context(keyId),
            randomBytes: input.randomBytes }), 'base64url') };
    } finally {
        plaintext.fill(0);
    }
}
