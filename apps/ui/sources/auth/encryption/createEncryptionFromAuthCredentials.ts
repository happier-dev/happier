import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { AccountEncryptionMaterialUnavailableError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import type { ScopedRecoveryHistoryReader } from '@/sync/encryption/readScopedRecoveryHistory';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    type AuthCredentials,
    isDataKeyAuthCredentials,
    isLegacyAuthCredentials,
    isRotatedContentAuthCredentials,
} from '@/auth/storage/tokenStorage';

export { AccountEncryptionMaterialUnavailableError };

type RotatedAccountAdmission = Readonly<{
    contentKeyFingerprint: string;
    signingKeyFingerprint: string;
    readHistory: ScopedRecoveryHistoryReader;
}>;

async function readRotatedAccountContentRoot(
    credentials: AuthCredentials,
    admission?: RotatedAccountAdmission,
): Promise<Uint8Array> {
    let root: Uint8Array;
    const locator = isRotatedContentAuthCredentials(credentials) ? decodeBase64(credentials.rotatedContent.recoveryLocator, 'base64')
        : isLegacyAuthCredentials(credentials) && credentials.recoveryLocator ? decodeBase64(credentials.recoveryLocator, 'base64url') : null;
    if (locator && (locator.byteLength !== 32 || (admission
        && computeAccountEncryptionMigrateKeyFingerprintV1(locator) !== admission.signingKeyFingerprint))) {
        throw new AccountEncryptionMaterialUnavailableError('The recovery key does not identify this Account');
    }
    if (isRotatedContentAuthCredentials(credentials)) {
        root = decodeBase64(credentials.rotatedContent.contentRoot, 'base64');
    } else if (isLegacyAuthCredentials(credentials) && credentials.recoveryLocator) {
        const secret = decodeBase64(credentials.secret, 'base64url');
        try {
            if (secret.byteLength !== 32) throw new AccountEncryptionMaterialUnavailableError('Invalid recovery key length');
            root = deriveAccountContentRootV2(secret);
        } finally { secret.fill(0); }
    } else if (admission && isDataKeyAuthCredentials(credentials) && credentials.encryption.contentRoot
        && readCanonicalPaddedBase64DecodedLength(credentials.encryption.contentRoot) === 32) {
        root = decodeBase64(credentials.encryption.contentRoot, 'base64');
    } else {
        throw new AccountEncryptionMaterialUnavailableError('Current Account recovery material is unavailable');
    }
    try {
        if (admission) {
            const seed = deriveAccountXWingSeedV1(root);
            try {
                const recipient = await createXWingDraft11Recipient(seed);
                if (computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey) !== admission.contentKeyFingerprint) {
                    throw new AccountEncryptionMaterialUnavailableError('Account material does not match the current recipient');
                }
            } finally { seed.fill(0); }
        }
        return root;
    } catch (error) {
        root.fill(0);
        throw error;
    }
}

export async function createEncryptionFromAuthCredentials(
    credentials: AuthCredentials, admission?: RotatedAccountAdmission,
): Promise<Encryption> {
    if (admission) {
        return Encryption.createForRotatedAccount({
            readContentRoot: () => readRotatedAccountContentRoot(credentials, admission),
            readHistory: admission.readHistory,
            contentKeyFingerprint: admission.contentKeyFingerprint,
        });
    }
    if (isDataKeyAuthCredentials(credentials)) {
        const publicKey = decodeBase64(credentials.encryption.publicKey, 'base64');
        const machineKey = decodeBase64(credentials.encryption.machineKey, 'base64');
        if (publicKey.length !== 32 || machineKey.length !== 32) {
            throw new AccountEncryptionMaterialUnavailableError('Invalid dataKey credential key lengths');
        }
        const encodedRoot = credentials.encryption.contentRoot;
        if (encodedRoot !== undefined && readCanonicalPaddedBase64DecodedLength(encodedRoot) !== 32) {
            throw new AccountEncryptionMaterialUnavailableError('Invalid dataKey credential content root');
        }
        const contentRoot = encodedRoot === undefined ? undefined : decodeBase64(encodedRoot, 'base64');
        try {
            return await Encryption.createFromContentKeyPair({ publicKey, machineKey, contentRoot });
        } finally {
            contentRoot?.fill(0);
        }
    }

    if (isRotatedContentAuthCredentials(credentials)) {
        return Encryption.createForRotatedAccount({ readContentRoot: () => readRotatedAccountContentRoot(credentials) });
    }

    if (!isLegacyAuthCredentials(credentials)) {
        throw new AccountEncryptionMaterialUnavailableError();
    }

    const secretKey = decodeBase64(credentials.secret, 'base64url');
    if (secretKey.length !== 32) {
        throw new AccountEncryptionMaterialUnavailableError(`Invalid secret key length: ${secretKey.length}, expected 32`);
    }
    if (credentials.recoveryLocator
        && encodeBase64(deriveAccountSigningPublicKey(secretKey), 'base64url') !== credentials.recoveryLocator) {
        secretKey.fill(0);
        return Encryption.createForRotatedAccount({ readContentRoot: () => readRotatedAccountContentRoot(credentials) });
    }
    return await Encryption.create(secretKey);
}
