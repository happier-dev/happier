import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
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
    const seed = getRandomBytes(sodium.crypto_box_SEEDBYTES);
    const keyPair = (() => {
        try { return sodium.crypto_box_seed_keypair(seed); }
        finally { seed.fill(0); }
    })();
    const encryption = await Encryption.createFromContentKeyPair({
        publicKey: keyPair.publicKey, machineKey: keyPair.privateKey,
    }).catch((error: unknown) => {
        keyPair.privateKey.fill(0);
        keyPair.publicKey.fill(0);
        throw error;
    });
    return {
        embedPublicKey: encodeBase64(keyPair.publicKey, 'base64url'),
        encryption,
        openSecret: envelope => openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope, 'base64'), recipientSecretKeyOrSeed: keyPair.privateKey }),
        dispose() {
            keyPair.privateKey.fill(0);
            keyPair.publicKey.fill(0);
        },
    };
}
