import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { sealSavedSecretResourceRecipientEnvelopesV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { ProfileAccountContext } from '@/sync/api/account/apiProfileCatalog';
import { HappyError } from '@/utils/errors/errors';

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
    if (!context.request || !context.serverIdentityId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    context.assertCurrent();
    const response = await context.request(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: { kind: 'account', accountId: context.accountId } }),
    }, { retry: 'none' });
    const census = PrivateLabelRecipientCensusResponseV1Schema.safeParse(await response.json().catch(() => null));
    context.assertCurrent();
    if (!response.ok || !census.success) throw new HappyError('Recipient census is unavailable', response.status >= 500, {
        code: 'private_label_unavailable', status: response.status,
    });
    if (census.data.contentEncryptionMode !== 'e2ee'
        || census.data.recipients.length !== 1 || census.data.recipients[0]?.account.accountId !== context.accountId) {
        throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    const [prepared] = await sealSavedSecretResourceRecipientEnvelopesV1({
        recipients: census.data.recipients, resourceDataKey, purpose: 'saved-secret',
        randomBytes: getRandomBytes, homeId: context.serverIdentityId, freshKey: true,
        actor: { accountId: context.accountId, readXWingPublicKey: () => encryption.readOwnAccountXWingPublicKey() },
        admits: () => false,
    });
    context.assertCurrent();
    if (!prepared) throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
    return prepared;
}
