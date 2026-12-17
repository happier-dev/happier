import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import tweetnacl from 'tweetnacl';

/**
 * An Account whose recovery key was replaced, as its Home serves it: the history response is
 * sealed and signed by the same Protocol owners the rotation writer uses.
 */
export async function createRotatedRecoveryAccountFixture(input: Readonly<{
    homeId: string;
    accountId: string;
    previousSecret: Uint8Array;
    currentSecret: Uint8Array;
    additionalPredecessorRoots?: readonly Uint8Array[];
}>) {
    const { homeId, accountId, previousSecret, currentSecret } = input;
    const encode = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
    const randomBytes = (size: number) => tweetnacl.randomBytes(size);
    const locator = tweetnacl.sign.keyPair.fromSeed(previousSecret).publicKey;
    const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(previousSecret);
    const previousRoot = deriveAccountContentRootV2(previousSecret);
    const signingSeed = deriveAccountSigningSeedV2(currentSecret);
    const recipientPublicKey = await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(currentSecret));
    const capsule = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator }, recoverySecret: currentSecret,
        legacyContentKey, legacySecretboxKey: previousSecret,
        predecessorContentRoots: [previousRoot, ...(input.additionalPredecessorRoots ?? [])], randomBytes });
    const binding = { v: 2 as const, homeId, accountId, ed25519Pk: encode(locator),
        mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)), xWingDraft11Pk: encode(recipientPublicKey),
        previousBindingDigest: computeAccountRecoveryHistoryDigestV1(previousRoot),
        historyDigest: computeAccountRecoveryHistoryDigestV1(capsule), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const possessionSignature = encode(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes));
    return {
        locator,
        recoveryLocator: binding.ed25519Pk,
        legacyContentKey: encode(legacyContentKey),
        historyResponse: { binding, possessionSignature, historyCapsule: encode(capsule) },
        currentness: { mode: 'e2ee' as const, version: 1, updatedAt: 0,
            signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator),
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
                tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey),
            rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipientPublicKey) },
    };
}
