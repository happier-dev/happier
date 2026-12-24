import { randomBytes } from 'node:crypto';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createAccountPqCurrentBindingSigningInput } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import tweetnacl from 'tweetnacl';

import { db } from '@/storage/db';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from './accountEncryption';

/** Gives a shared server's plain Account current keys for one case; `restore` makes it plain again. */
export async function startPlainAccountE2eeInterval(accountId: string, contentSecretKey: Uint8Array) {
    const recoverySecret = tweetnacl.randomBytes(32);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const binding = createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(contentSecretKey).publicKey,
        tweetnacl.sign.keyPair.fromSeed(recoverySecret));
    await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'e2ee', ...binding } });
    const enrollment = await enrollE2eeFixtureAccount(accountId, recoverySecret);
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } });
    return {
        contentRoot,
        /** What the Home now accepts from this Account's devices. */
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
        contentPublicKey: binding.contentPublicKey,
        /** The person's own device seals its copy of a Run key with the Account's root. */
        sealRunKey: (dataKey: Uint8Array) => ({
            recipientAccountId: accountId,
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(enrollment.binding)),
            encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'self', dataKey, contentRoot,
                randomBytes: length => new Uint8Array(randomBytes(length)) })),
        }),
        restore: () => db.account.update({ where: { id: accountId }, data: {
            encryptionMode: 'plain', publicKey: null, contentPublicKey: null, contentPublicKeySig: null, accountScopedWriteV2At: null,
            pqSigningPublicKey: null, xWingContentPublicKey: null, pqEnrollmentIncumbentSignature: null,
            pqEnrollmentPossessionSignature: null, pqEnrollmentPredecessorInstallations: getActivePrismaRuntime().DbNull,
        }, select: { id: true } }),
    };
}
