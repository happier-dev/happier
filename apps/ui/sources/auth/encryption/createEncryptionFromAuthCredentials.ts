import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { AccountEncryptionMaterialUnavailableError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import type { ScopedRecoveryHistoryReader } from '@/sync/encryption/readScopedRecoveryHistory';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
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

/** The Account's original public key, when these keys come from after a recovery-key replacement. */
function readReplacedKeyLocator(credentials: AuthCredentials): Uint8Array | null {
    if (isRotatedContentAuthCredentials(credentials)) return decodeBase64(credentials.rotatedContent.recoveryLocator, 'base64');
    if (!isLegacyAuthCredentials(credentials) || !credentials.recoveryLocator) return null;
    const secret = decodeBase64(credentials.secret, 'base64url');
    try {
        return secret.byteLength === 32 && encodeBase64(deriveAccountSigningPublicKey(secret), 'base64url') !== credentials.recoveryLocator
            ? decodeBase64(credentials.recoveryLocator, 'base64url') : null;
    } finally { secret.fill(0); }
}

/** Keys from after a recovery-key replacement: this device knows its Account is enrolled, whatever a Home answers. */
export function holdsReplacedAccountKeys(credentials: AuthCredentials): boolean {
    return readReplacedKeyLocator(credentials) !== null;
}

/**
 * The replaced-key binding that kept keys prove by themselves, for an Account whose Home names none.
 * Null when they come from before a replacement: those keys open the older content directly.
 */
export async function readKeptRotatedAccountBinding(
    credentials: AuthCredentials,
): Promise<Omit<RotatedAccountAdmission, 'readHistory'> | null> {
    const locator = readReplacedKeyLocator(credentials);
    if (!locator) return null;
    const root = await readRotatedAccountContentRoot(credentials);
    try {
        return {
            signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator),
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(root)),
        };
    } finally { root.fill(0); }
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
    if (readReplacedKeyLocator(credentials)) {
        secretKey.fill(0);
        return Encryption.createForRotatedAccount({ readContentRoot: () => readRotatedAccountContentRoot(credentials) });
    }
    return await Encryption.create(secretKey);
}
