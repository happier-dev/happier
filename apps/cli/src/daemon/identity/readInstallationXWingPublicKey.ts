import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';

import { readOrCreateInstallationXWingSeed } from './store';

export async function readInstallationXWingPublicKey(
    installation: Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'>,
    identityPath?: string,
): Promise<string> {
    const seed = await readOrCreateInstallationXWingSeed(installation, identityPath);
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        recipient.secretKey.fill(0);
        return encodeBase64(recipient.publicKey, 'base64url');
    } finally {
        seed.fill(0);
    }
}
