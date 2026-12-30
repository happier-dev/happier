import {
    matchesRotatedTerminalProvisioningCurrentness,
    resolveTerminalProvisioningVariantV2,
    type TerminalProvisioningV2Response,
} from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import tweetnacl from 'tweetnacl';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import type { AccountPqCurrentBinding } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    AccountRecipientKeyUnavailableError,
    requireAccountSealCurrentnessProofV1,
    requireOwnAccountSealRecipientV1,
} from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { PairingContentRelinkRequiredError, type PairingProvisioningResponse } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

import { AccountEncryptionMaterialUnavailableError, createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import type { LegacyAuthCredentials } from '@/auth/storage/authCredentials';
import {
    type AuthCredentials,
    isDataKeyAuthCredentials,
    isLegacyAuthCredentials,
    isRotatedContentAuthCredentials,
    readAccountE2eeCustody,
} from '@/auth/storage/tokenStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { parseToken } from '@/utils/auth/parseToken';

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
        throw new AccountEncryptionMaterialUnavailableError('Account encryption material does not match the current Account content key');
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

/** Only a recovery-key device can sign the machine's installation binding. */
export function hasActiveTerminalRecoveryKey(credentials: AuthCredentials): credentials is LegacyAuthCredentials {
    return isLegacyAuthCredentials(credentials) && readAccountE2eeCustody(credentials) === 'active';
}

/** The active recovery key must match both keys named by a Restricted installation. */
export async function requireRestrictedTerminalPairingAccount(params: Readonly<{
    credentials: AuthCredentials;
    homeId: string;
    currentness: AccountEncryptionCurrentnessResponse;
    contentRoot: Uint8Array;
}>): Promise<AccountPqCurrentBinding> {
    const { credentials, homeId, currentness, contentRoot } = params;
    if (!hasActiveTerminalRecoveryKey(credentials)) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    const signedXWingRecipient = requireAccountSealCurrentnessProofV1(currentness);
    await requireOwnAccountSealRecipientV1({ homeId, signedXWingRecipient,
        own: { accountId: parseToken(credentials.token), xWingPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot) } });
    const recoverySecret = decodeBase64(credentials.secret, 'base64url');
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    try {
        const signingKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        if (signingKey !== signedXWingRecipient.binding.mlDsa65Pk) {
            throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        }
        return signedXWingRecipient.binding;
    } finally {
        signingSeed.fill(0);
        recoverySecret.fill(0);
    }
}

/** Before requesting a rental, prove this device can approve its future Restricted sign-in. */
export async function requireTerminalRecoveryDeviceForRental(params: Readonly<{
    credentials: AuthCredentials;
    homeId: string;
    readCurrentness: () => Promise<AccountEncryptionCurrentnessResponse>;
}>): Promise<AccountPqCurrentBinding> {
    const { credentials, homeId } = params;
    if (!hasActiveTerminalRecoveryKey(credentials)) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    const currentness = await params.readCurrentness();
    const material = await resolveTerminalProvisioningMaterial(credentials, currentness);
    if (material.type === 'tokenOnly') throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    try {
        return await requireRestrictedTerminalPairingAccount({ credentials, homeId, currentness, contentRoot: material.contentRoot });
    } finally {
        material.contentRoot.fill(0);
        if (material.type === 'dataKey') material.key.fill(0);
    }
}
