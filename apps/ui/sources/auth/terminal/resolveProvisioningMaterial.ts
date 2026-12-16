import {
    matchesRotatedTerminalProvisioningCurrentness,
    resolveTerminalProvisioningVariantV2,
    type TerminalProvisioningV2Response,
} from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import tweetnacl from 'tweetnacl';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PairingContentRelinkRequiredError, type PairingProvisioningResponse } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import {
    type AuthCredentials,
    isDataKeyAuthCredentials,
    isLegacyAuthCredentials,
    isRotatedContentAuthCredentials,
} from '@/auth/storage/tokenStorage';
import { decodeBase64 } from '@/encryption/base64';

function equalBytesConstantTime(left: Uint8Array, right: Uint8Array): boolean {
    if (left.length !== right.length) return false;
    let difference = 0;
    for (let index = 0; index < left.length; index += 1) {
        difference |= left[index]! ^ right[index]!;
    }
    return difference === 0;
}

/** Authenticated persisted Account mode controls issuance; retained keys are historical custody. */
export async function resolveProvisioningMaterial(
    credentials: AuthCredentials,
    currentness: (Pick<AccountEncryptionCurrentnessResponse, 'mode' | 'contentKeyFingerprint'>
        & Partial<Pick<AccountEncryptionCurrentnessResponse, 'rotatedContentKeyFingerprint'>>) | null,
): Promise<PairingProvisioningResponse> {
    if (!currentness || (currentness.mode !== 'plain' && currentness.mode !== 'e2ee')) {
        throw new Error('Authenticated Account encryption mode is unavailable');
    }
    const variant = resolveTerminalProvisioningVariantV2({ encryptionMode: currentness.mode });
    if (variant === 'tokenOnly') return { type: 'tokenOnly' };
    if (currentness.rotatedContentKeyFingerprint || isLegacyAuthCredentials(credentials) && credentials.recoveryLocator) {
        throw new PairingContentRelinkRequiredError();
    }
    if (!isDataKeyAuthCredentials(credentials) && !isLegacyAuthCredentials(credentials)) {
        throw new Error('Account encryption material is unavailable on this device');
    }

    if (isDataKeyAuthCredentials(credentials)) {
        const key = decodeBase64(credentials.encryption.machineKey, 'base64');
        if (key.length !== 32) throw new Error('Invalid data-key credential key length');
        const publicKey = decodeBase64(credentials.encryption.publicKey, 'base64');
        if (publicKey.length !== 32) throw new Error('Invalid data-key credential public key length');
        const derivedPublicKey = tweetnacl.box.keyPair.fromSecretKey(key).publicKey;
        if (!equalBytesConstantTime(publicKey, derivedPublicKey)) {
            throw new Error('Data-key credential public key does not match its machine scalar');
        }
    }

    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const key = encryption.getContentPrivateKey();
    const fingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(key).publicKey);
    if (!currentness.contentKeyFingerprint || fingerprint !== currentness.contentKeyFingerprint) {
        throw new Error('Account encryption material does not match the current Account content key');
    }
    const contentRoot = isLegacyAuthCredentials(credentials)
        ? deriveAccountContentRootV2(decodeBase64(credentials.secret, 'base64url'))
        : credentials.encryption.contentRoot && decodeBase64(credentials.encryption.contentRoot, 'base64');
    if (!contentRoot || contentRoot.length !== 32) throw new PairingContentRelinkRequiredError();
    return { type: 'dataKey', key, contentRoot };
}

export async function resolveTerminalProvisioningMaterial(
    credentials: AuthCredentials,
    currentness: AccountEncryptionCurrentnessResponse,
): Promise<Exclude<TerminalProvisioningV2Response, { type: 'restricted' }>> {
    // As in the CLI resolver, local credentials never resolve to Restricted material.
    const variant = resolveTerminalProvisioningVariantV2({
        encryptionMode: currentness.mode,
        rotatedBinding: currentness.rotatedContentKeyFingerprint !== undefined,
    });
    if (variant !== 'rotatedContent') return await resolveProvisioningMaterial(credentials, currentness);
    let contentRoot: Uint8Array;
    let recoveryLocator: Uint8Array;
    if (isRotatedContentAuthCredentials(credentials)) {
        contentRoot = decodeBase64(credentials.rotatedContent.contentRoot, 'base64');
        recoveryLocator = decodeBase64(credentials.rotatedContent.recoveryLocator, 'base64');
    } else {
        if (!isLegacyAuthCredentials(credentials) || !credentials.recoveryLocator) throw new PairingContentRelinkRequiredError();
        const secret = decodeBase64(credentials.secret, 'base64url');
        try {
            contentRoot = deriveAccountContentRootV2(secret);
        } finally {
            secret.fill(0);
        }
        recoveryLocator = decodeBase64(credentials.recoveryLocator, 'base64url');
    }
    const material = { type: 'rotatedContent' as const, contentRoot, recoveryLocator };
    if (await matchesRotatedTerminalProvisioningCurrentness(material, currentness)) return material;
    contentRoot.fill(0);
    throw new PairingContentRelinkRequiredError();
}
