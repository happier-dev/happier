import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { inTx } from '@/storage/inTx';

export async function sealEnrolledRecipientKey(accountId: string, dataKey: Uint8Array, purpose: 'artifact' | 'saved-secret' | 'machine') {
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
