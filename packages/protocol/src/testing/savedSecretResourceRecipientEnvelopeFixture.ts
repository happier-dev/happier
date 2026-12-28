import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import type {
  SavedSecretResourceEnvelopeCensusRecipientV1,
  SavedSecretResourceRecipientEnvelopeV1,
} from '../account/settings/savedSecretCatalogV1.js';

/** Produces historical classical recipient envelopes only for legacy-format test fixtures. */
export function sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1(params: Readonly<{
  resourceDataKey: Uint8Array;
  recipientContentPublicKey: Uint8Array;
  recipientContentPublicKeyFingerprint?: string;
  randomBytes: (length: number) => Uint8Array;
}>): SavedSecretResourceRecipientEnvelopeV1 {
  if (!(params.recipientContentPublicKey instanceof Uint8Array)
    || params.recipientContentPublicKey.length !== tweetnacl.box.publicKeyLength) {
    throw new Error('saved_secret_recipient_content_public_key_unavailable');
  }
  return {
    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'saved-secret',
      suite: 'legacy',
      dataKey: params.resourceDataKey,
      recipientPublicKey: params.recipientContentPublicKey,
      randomBytes: params.randomBytes,
    }), 'base64'),
    recipientContentPublicKeyFingerprint: params.recipientContentPublicKeyFingerprint
      ?? computeContentPublicKeyFingerprint(params.recipientContentPublicKey),
  };
}

/** Produces historical ready-recipient rows only for legacy-format test fixtures. */
export function prepareLegacySavedSecretResourceRecipientEnvelopesFixtureV1(params: Readonly<{
  recipients: readonly SavedSecretResourceEnvelopeCensusRecipientV1[];
  resourceDataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): readonly Readonly<{ recipientAccountId: string; encryptedDataKey: string; recipientContentPublicKeyFingerprint: string }>[] {
  return params.recipients.flatMap(recipient => recipient.readiness.status !== 'available'
    || recipient.envelopeStatus === 'prepared' ? [] : [{
      recipientAccountId: recipient.account.accountId,
      ...sealLegacySavedSecretResourceRecipientEnvelopeFixtureV1({
        resourceDataKey: params.resourceDataKey,
        recipientContentPublicKey: decodeBase64(recipient.readiness.contentPublicKey, 'base64'),
        recipientContentPublicKeyFingerprint: recipient.readiness.contentPublicKeyFingerprint,
        randomBytes: params.randomBytes,
      }),
    }]);
}
