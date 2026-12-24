import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

/** An Account with a signed current key, as a Home lists it for a Machine Preset. */
export async function enrollRecipient(homeId: string, accountId: string, seed: number) {
  const recoverySecret = new Uint8Array(32).fill(seed);
  const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId, accountId, recoverySecret, randomBytes: length => new Uint8Array(length).fill(seed),
  });
  const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
  const kem = await loadXWingDraft11();
  const census = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
    account: { kind: 'account', accountId, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
    readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    envelopeStatus: 'missing', signedXWingRecipient, recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk,
  });
  return { accountId, census, readXWingPublicKey: async () => recipient.publicKey,
    openDataKey: async (envelope: string) => openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(envelope), recipient, kem, purpose: 'machine-preset',
    }) };
}
