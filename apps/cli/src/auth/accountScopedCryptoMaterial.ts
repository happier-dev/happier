import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import type { StoredCredentials } from '@/persistence';

/** Project stored custody into Account-scoped crypto without deriving a predecessor key from a rotated secret. */
export function resolveCliAccountScopedCryptoMaterial(
    credentials: StoredCredentials,
    predecessor: 'read' | 'exclude' = 'read',
): AccountScopedContentCryptoMaterial | null {
    const { encryption } = credentials;
    if (!encryption) return null;
    if (encryption.type === 'rotatedContent') return { type: 'contentRoot', contentRoot: encryption.contentRoot };
    if (encryption.type === 'dataKey') {
        return { type: 'dataKey', machineKey: encryption.machineKey, contentRoot: encryption.contentRoot };
    }
    const contentRoot = deriveAccountContentRootV2(encryption.secret);
    if (!encryption.recoveryLocator) return { type: 'legacy', secret: encryption.secret, contentRoot };
    if (predecessor === 'read' && encryption.legacyContentKey) {
        return { type: 'dataKey', machineKey: encryption.legacyContentKey, predecessorReadOnly: true, contentRoot };
    }
    return { type: 'contentRoot', contentRoot };
}
