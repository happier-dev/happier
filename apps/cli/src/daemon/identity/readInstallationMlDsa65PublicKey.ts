import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { deriveCliMachineInstallationMlDsa65PublicKey } from '@/api/encryption/native25519';

/** The key every proof of this computer is checked with. It is derived from the stored secret, so nothing new is on disk. */
export function readInstallationMlDsa65PublicKey(installation: Readonly<{ privateKey: string | Uint8Array }>): string {
    const { privateKey } = installation;
    if (typeof privateKey !== 'string') return encodeBase64(deriveCliMachineInstallationMlDsa65PublicKey(privateKey), 'base64url');
    const secretKey = decodeBase64(privateKey, 'base64url');
    try {
        return encodeBase64(deriveCliMachineInstallationMlDsa65PublicKey(secretKey), 'base64url');
    } finally {
        secretKey.fill(0);
    }
}
