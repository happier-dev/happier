import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';

/** A Plain Account, or an encrypted one enrolled for the keys current Home writes require. */
export async function createEncryptionFixtureAccount(mode: 'plain' | 'e2ee') {
    if (mode === 'plain') return await db.account.create({ data: { encryptionMode: mode } });
    const { id } = await createEnrolledE2eeFixtureAccount();
    return await db.account.findUniqueOrThrow({ where: { id } });
}

/** The key rows a Saved Secret write carries for these enrolled Accounts. */
export async function savedSecretKeyEnvelopes(accountIds: readonly string[], dataKey: Uint8Array) {
    return await Promise.all(accountIds.map(async accountId => {
        const envelope = await sealEnrolledRecipientKey(accountId, dataKey, 'saved-secret');
        return { recipientAccountId: accountId, encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint };
    }));
}

export async function sealEnrolledRecipientKey(accountId: string, dataKey: Uint8Array, purpose: Parameters<typeof sealAccountRecipientDataKey>[0]['purpose']) {
    const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId);
    if (!recipient) throw new Error('Expected an enrolled Account recipient');
    return await sealAccountRecipientDataKey({
        recipient: { kind: 'other', recipient: recipient.recipient }, purpose, dataKey, randomBytes: nacl.randomBytes,
    });
}

export async function artifactKeyFields(mode: 'plain' | 'e2ee', accountId: string, dataKey: Uint8Array) {
    if (mode === 'plain') return { dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) };
    const envelope = await sealEnrolledRecipientKey(accountId, dataKey, 'artifact');
    return {
        dataEncryptionKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
        expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
    };
}
