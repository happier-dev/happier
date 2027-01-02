import { sha256 } from '@noble/hashes/sha2.js';

import { createNativeSha256 } from '@/encryption/createNativeSha256';

function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type TransferManifestHasher = Readonly<{
    update: (chunk: Uint8Array) => void;
    digestManifestHash: () => string;
}>;

export function createTransferManifestHasher(): TransferManifestHasher {
    const native = createNativeSha256();
    const hasher = native ?? sha256.create();
    let finalized = false;

    return {
        update(chunk) {
            if (finalized) {
                throw new Error('Transfer manifest hasher already finalized');
            }
            hasher.update(chunk);
        },
        digestManifestHash() {
            if (finalized) {
                throw new Error('Transfer manifest hasher already finalized');
            }
            finalized = true;
            return `sha256:${'digestHex' in hasher ? hasher.digestHex() : bytesToHex(hasher.digest())}`;
        },
    };
}
