import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { RunnerEndpointFactsRecipientV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import type { ResourceCurrentAccountRecipientV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { AccountRecipientKeyUnavailableError, requireOwnAccountSealRecipientV1, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { isLegacyAuthCredentials, isRotatedContentAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { Encryption } from '@/sync/encryption/encryption';

type E2eeRunnerRecipient = Extract<RunnerEndpointFactsRecipientV1, { mode: 'e2ee' }>;

/** The activation supplies scope and the locator. Local current custody must also match the signed X-Wing key. */
export async function withRunnerCurrentAccountRecipient<T>(input: Readonly<{
    envelopeRecipient: E2eeRunnerRecipient;
    accountRecipient?: ResourceCurrentAccountRecipientV1;
    homeId: string;
    accountId: string;
    credentials: AuthCredentials;
    encryption: Encryption;
}>, use: (keys: Readonly<{
    admitted: VerifiedOtherResourceRecipientV1;
    local: Awaited<ReturnType<typeof createXWingDraft11Recipient>>;
}>) => Promise<T> | T): Promise<T | null> {
    const current = input.accountRecipient ?? input.envelopeRecipient.accountRecipient;
    const locator = input.envelopeRecipient.accountSigningPublicKey;
    if (!current || current.recipientEd25519Pk !== locator || current.signedXWingRecipient.binding.ed25519Pk !== locator) return null;

    let seed: Uint8Array | undefined;
    if (current.signedXWingRecipient.binding.v === 2) {
        if (isLegacyAuthCredentials(input.credentials) && input.credentials.recoveryLocator !== locator) return null;
        if (isRotatedContentAuthCredentials(input.credentials)
            && encodeBase64(decodeBase64(input.credentials.rotatedContent.recoveryLocator, 'base64'), 'base64url') !== locator) return null;
        const root = await input.encryption.borrowAdmittedRotatedContentRoot(computeAccountEncryptionMigrateKeyFingerprintV1(
            decodeBase64(current.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url'),
        ));
        if (root) seed = deriveAccountXWingSeedV1(root);
    } else {
        const material = resolveAccountScopedCryptoMaterialFromCredentials(input.credentials, true);
        try {
            if (material.contentRoot) seed = deriveAccountXWingSeedV1(material.contentRoot);
        } finally {
            material.contentRoot?.fill(0);
            if (material.type === 'legacy') material.secret.fill(0);
            else material.machineKey.fill(0);
        }
    }
    if (!seed) return null;
    try {
        const local = await createXWingDraft11Recipient(seed);
        try {
            const admitted = await requireOwnAccountSealRecipientV1({
                signedXWingRecipient: current.signedXWingRecipient, homeId: input.homeId,
                own: { accountId: input.accountId, xWingPublicKey: local.publicKey },
            }).catch(error => {
                if (error instanceof AccountRecipientKeyUnavailableError) return null;
                throw error;
            });
            if (!admitted) return null;
            return await use({ admitted: admitted.recipient, local });
        } finally {
            local.secretKey.fill(0);
        }
    } finally {
        seed.fill(0);
    }
}
