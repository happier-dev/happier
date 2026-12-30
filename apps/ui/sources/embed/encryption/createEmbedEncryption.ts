import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { XWING_DRAFT11_SEED_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { XWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { Encryption } from '@/sync/encryption/encryption';

export type EmbedEncryption = Readonly<{
    embedPublicKey: string;
    encryption: Encryption;
    /** Opens a secret the host's backend sealed to this frame. */
    openSecret: (envelope: string) => Uint8Array | null;
    dispose: () => void;
}>;

/** Frame-owned, memory-only recipient material. Session AES hydration remains owned by Encryption. */
export async function createEmbedEncryption(): Promise<EmbedEncryption> {
    const kem = await loadXWingDraft11();
    const seed = getRandomBytes(XWING_DRAFT11_SEED_BYTES);
    const keyPair = (() => {
        try { return kem.keygen(seed); }
        finally { seed.fill(0); }
    })();
    let recipient: XWingDraft11Recipient | null = keyPair;
    const openSecret = (encoded: string): Uint8Array | null => {
        if (!recipient) return null;
        const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(encoded);
        return envelope ? openEncryptedDataKeyEnvelopeV1({
            envelope, purpose: 'session', recipient, kem,
        }) : null;
    };
    const encryption = Encryption.createForEmbed(openSecret);
    return {
        embedPublicKey: encodeBase64(keyPair.publicKey, 'base64url'),
        encryption,
        openSecret,
        dispose() {
            recipient?.secretKey.fill(0);
            recipient = null;
            encryption.retireAccountMaterial();
        },
    };
}
