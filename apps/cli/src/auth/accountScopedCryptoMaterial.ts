import { createAccountScopedCryptoMaterialSnapshotV1, type AccountScopedContentCryptoMaterial, type AccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { deriveCliX25519PublicKey } from '@/api/encryption/native25519';
import { isMachineCliSignIn, type Credentials, type StoredCredentials } from '@/persistence';

export function describeCliAccountEncryptionRelink(credentials: StoredCredentials): string | undefined {
    return !credentials.encryption && isMachineCliSignIn(credentials) ? PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE : undefined;
}

/** Project stored custody into Account-scoped crypto without deriving a predecessor key from a rotated secret. */
export function resolveCliAccountScopedCryptoMaterial(
    credentials: Credentials, predecessor?: 'read' | 'exclude',
): AccountScopedContentCryptoMaterial;
export function resolveCliAccountScopedCryptoMaterial(
    credentials: Pick<StoredCredentials, 'encryption'>, predecessor?: 'read' | 'exclude',
): AccountScopedContentCryptoMaterial | null;
export function resolveCliAccountScopedCryptoMaterial(
    credentials: Pick<StoredCredentials, 'encryption'>,
    predecessor: 'read' | 'exclude' = 'read',
): AccountScopedContentCryptoMaterial | null {
    const { encryption } = credentials;
    if (!encryption) return null;
    if (encryption.type === 'dataKey') {
        return { type: 'dataKey', machineKey: encryption.machineKey, contentRoot: encryption.contentRoot };
    }
    const contentRoot = encryption.type === 'rotatedContent' ? encryption.contentRoot : deriveAccountContentRootV2(encryption.secret);
    if (encryption.type === 'legacy' && !encryption.recoveryLocator) return { type: 'legacy', secret: encryption.secret, contentRoot };
    if (predecessor === 'read' && encryption.legacyContentKey) {
        return { type: 'dataKey', machineKey: encryption.legacyContentKey, predecessorReadOnly: true, contentRoot };
    }
    return { type: 'contentRoot', contentRoot };
}

/** Current Account key bytes for local keyed derivations, such as dedupe HMAC keys, that need only a stable Account-bound secret. */
export function resolveCliCurrentAccountKeyMaterial(credentials: StoredCredentials): Uint8Array | null {
    const material = resolveCliAccountScopedCryptoMaterial(credentials, 'exclude');
    if (!material) return null;
    if (material.type === 'legacy') return material.secret;
    return material.type === 'dataKey' ? material.machineKey : material.contentRoot;
}

/** The classical protocols require predecessor custody; a content root cannot substitute for it. */
export function resolveCliAccountScopedPredecessorMaterial(credentials: Pick<StoredCredentials, 'encryption'>) {
    const material = resolveCliAccountScopedCryptoMaterial(credentials);
    return material?.type === 'contentRoot' ? null : material;
}

export function createCliAccountScopedCryptoMaterialSnapshot(
    credentials: StoredCredentials, includeRootOnly: true,
): AccountScopedCryptoMaterialSnapshotV1 | null;
export function createCliAccountScopedCryptoMaterialSnapshot(
    credentials: StoredCredentials,
): Extract<AccountScopedCryptoMaterialSnapshotV1, { contentPublicKeyFingerprint: string }> | null;
export function createCliAccountScopedCryptoMaterialSnapshot(
    credentials: StoredCredentials, includeRootOnly = false,
): AccountScopedCryptoMaterialSnapshotV1 | null {
    const material = resolveCliAccountScopedCryptoMaterial(credentials);
    if (!material) return null;
    if (material.type === 'contentRoot') {
        return includeRootOnly ? createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }) : null;
    }
    const encryption = credentials.encryption;
    const dataKeyPublicKey = encryption?.type === 'dataKey'
        ? encryption.publicKey
        : material.type === 'dataKey'
            ? 'derive-retained-predecessor' as const
            : undefined;
    return createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: 'e2ee', material, dataKeyPublicKey,
    }, deriveCliX25519PublicKey);
}
