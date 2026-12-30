import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { sealSavedSecretResourceRecipientEnvelopesV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { waitForAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';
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
type OwnerEnvelopeContext = Pick<ProfileAccountContext, 'accountId' | 'assertCurrent'>
    & Partial<Pick<ProfileAccountContext, 'request' | 'serverId' | 'serverIdentityId' | 'accountLifetime' | 'invocationSignal'>>;
type OwnerEnvelopeEncryption = Pick<Encryption, 'contentDataKey' | 'readOwnAccountXWingPublicKey'>;

export async function sealOwnerSavedSecretResourceEnvelope(
    context: OwnerEnvelopeContext,
    resourceDataKey: Uint8Array,
    encryption: OwnerEnvelopeEncryption,
) {
    return (await captureOwnerSavedSecretResourceSealer(context, encryption))(resourceDataKey);
}

/** All resources of one write use the same admitted owner recipient. */
export async function captureOwnerSavedSecretResourceSealer(
    context: OwnerEnvelopeContext,
    encryption: OwnerEnvelopeEncryption,
) {
    const homeId = context.serverIdentityId;
    if (!context.request || !homeId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    context.assertCurrent();
    await waitForAccountPqSelfEnrollment({ serverId: context.serverId ?? homeId, accountId: context.accountId },
        { signal: context.invocationSignal, accountLifetime: context.accountLifetime });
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
    return async (resourceDataKey: Uint8Array) => {
        context.assertCurrent();
        const [prepared] = await sealSavedSecretResourceRecipientEnvelopesV1({
            recipients: census.data.recipients, resourceDataKey, purpose: 'saved-secret',
            randomBytes: getRandomBytes, homeId, freshKey: true,
            actor: { accountId: context.accountId, readXWingPublicKey: () => encryption.readOwnAccountXWingPublicKey() },
            admits: () => false,
        });
        context.assertCurrent();
        if (!prepared) throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
        return prepared;
    };
}
