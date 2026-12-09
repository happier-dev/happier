import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { sealSavedSecretResourceRecipientEnvelopesV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { ProfileAccountContext } from '@/sync/api/account/apiProfileCatalog';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import { encodeBase64 } from '@/encryption/base64';
import { encryptDataKeyForRecipientV0 } from '@/sync/encryption/directShareEncryption';
import type { Encryption } from '@/sync/encryption/encryption';

/**
 * The owner's own envelope for a Saved Secret resource data key this device just
 * sealed. Creation, promotion, conversion into E2EE and the Account-mode
 * migration reseal each submit exactly this one envelope with their write; every
 * other recipient is prepared afterwards by the census repair.
 */
export async function sealOwnerSavedSecretResourceEnvelope(
    context: Pick<ProfileAccountContext, 'accountId' | 'assertCurrent'> & Partial<Pick<ProfileAccountContext, 'request' | 'serverIdentityId'>>,
    resourceDataKey: Uint8Array,
    encryption: Pick<Encryption, 'contentDataKey' | 'readOwnAccountXWingPublicKey'>,
): Promise<Readonly<{ recipientAccountId: string; encryptedDataKey: string; recipientContentPublicKeyFingerprint: string }>> {
    if (pqcWriterActivationEnabled) {
        if (!context.request || !context.serverIdentityId) throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
        const xWingPublicKey = await encryption.readOwnAccountXWingPublicKey();
        if (!xWingPublicKey) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        context.assertCurrent();
        const response = await context.request(PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ owner: { kind: 'account', accountId: context.accountId } }),
        }, { retry: 'none' });
        const census = PrivateLabelRecipientCensusResponseV1Schema.safeParse(await response.json().catch(() => null));
        context.assertCurrent();
        if (!response.ok || !census.success || census.data.contentEncryptionMode !== 'e2ee'
            || census.data.recipients.length !== 1 || census.data.recipients[0]?.account.accountId !== context.accountId) {
            throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        }
        const [prepared] = await sealSavedSecretResourceRecipientEnvelopesV1({
            recipients: census.data.recipients, resourceDataKey, purpose: 'saved-secret',
            randomBytes: getRandomBytes, homeId: context.serverIdentityId, freshKey: true,
            ownAccount: { accountId: context.accountId, xWingPublicKey },
        });
        context.assertCurrent();
        if (!prepared) throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
        return prepared;
    }
    return sealLegacyOwnerSavedSecretResourceEnvelope(context.accountId, resourceDataKey, encryption.contentDataKey);
}

export function sealLegacyOwnerSavedSecretResourceEnvelope(accountId: string, resourceDataKey: Uint8Array, contentPublicKey: Uint8Array) {
    return {
        recipientAccountId: accountId,
        encryptedDataKey: encryptDataKeyForRecipientV0(resourceDataKey, encodeBase64(contentPublicKey, 'base64')),
        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey),
    };
}
