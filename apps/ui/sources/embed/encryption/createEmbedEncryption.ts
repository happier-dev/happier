import { encodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { Encryption } from '@/sync/encryption/encryption';

export type EmbedEncryption = Readonly<{
    embedPublicKey: string;
    encryption: Encryption;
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
        dispose() {
            keyPair.privateKey.fill(0);
            keyPair.publicKey.fill(0);
        },
    };
}
