import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { RunnerEndpointFactsRecipientV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import type { ResourceCurrentAccountRecipientV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { isLegacyAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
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
    admitted: NonNullable<Awaited<ReturnType<typeof resolveVerifiedResourceRecipientV1>>>;
    local: Awaited<ReturnType<typeof createXWingDraft11Recipient>>;
}>) => Promise<T> | T): Promise<T | null> {
    const current = input.accountRecipient ?? input.envelopeRecipient.accountRecipient;
    const locator = input.envelopeRecipient.accountSigningPublicKey;
    if (!current || current.recipientEd25519Pk !== locator) return null;
    const admitted = await resolveVerifiedResourceRecipientV1({
        signedXWingRecipient: current.signedXWingRecipient, recipientEd25519Pk: locator,
        accountId: input.accountId, homeId: input.homeId,
    });
    if (!admitted) return null;

    let seed: Uint8Array | undefined;
    if (current.signedXWingRecipient.binding.v === 2) {
        if (isLegacyAuthCredentials(input.credentials) && input.credentials.recoveryLocator !== locator) return null;
        const root = await input.encryption.borrowAdmittedRotatedContentRoot(
            computeAccountEncryptionMigrateKeyFingerprintV1(admitted.publicKey),
        );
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
            if (encodeBase64(local.publicKey, 'base64url') !== current.signedXWingRecipient.binding.xWingDraft11Pk) return null;
            return await use({ admitted, local });
        } finally {
            local.secretKey.fill(0);
        }
    } finally {
        seed.fill(0);
    }
}
