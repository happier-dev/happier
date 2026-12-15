import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { verifyAccountContentKeyBindingV1 } from '../../crypto/accountContentKeyBindingV1.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '../../teams/resourceRecipientKeyPreparationV1.js';
import type { SessionRecipientEnvelopeInputV1 } from '../encryption/sessionDataKeyEnvelopes.js';
import { PrepareSessionGrantRecipientResponseV1Schema } from './sessionAccessOperationsV1.js';

export class SessionRecipientEnvelopeBindingError extends Error {
  readonly code = 'session_access_invalid_recipient_envelope';

  constructor() {
    super('session_access_invalid_recipient_envelope');
    this.name = 'SessionRecipientEnvelopeBindingError';
  }
}

/** Both direct and newborn grant hosts seal only the arm selected by the Home. */
export async function sealPreparedSessionGrantRecipientV1(params: Readonly<{
  prepared: unknown;
  accountId: string;
  homeId: string | null | undefined;
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<SessionRecipientEnvelopeInputV1 | undefined> {
  const parsed = PrepareSessionGrantRecipientResponseV1Schema.safeParse(params.prepared);
  if (!parsed.success || parsed.data.recipientAccountId !== params.accountId) {
    throw new SessionRecipientEnvelopeBindingError();
  }
  const binding = parsed.data;
  if (binding.kind === 'unavailable') return undefined;
  if (binding.kind === 'other') {
    const recipient = params.homeId && await resolveVerifiedResourceRecipientV1({
      homeId: params.homeId, accountId: params.accountId, recipientEd25519Pk: binding.recipientEd25519Pk,
      signedXWingRecipient: binding.pqEnrollment,
    });
    if (!recipient) throw new SessionRecipientEnvelopeBindingError();
    const sealed = await sealAccountRecipientDataKey({
      recipient: { kind: 'other', recipient }, purpose: 'session', dataKey: params.dataKey, randomBytes: params.randomBytes,
    });
    return { v: 1, encryptedDataKey: sealed.encryptedDataKey,
      recipientContentPublicKeyFingerprint: recipient.bindingFingerprint };
  }
  let contentPublicKey: Uint8Array;
  try {
    contentPublicKey = decodeBase64(binding.contentPublicKey, 'base64');
    const verified = verifyAccountContentKeyBindingV1({
      accountSigningPublicKey: decodeBase64(binding.recipientEd25519Pk, 'base64url'),
      contentPublicKey,
      signature: decodeBase64(binding.contentPublicKeySig, 'base64'),
    });
    if (!verified) throw new SessionRecipientEnvelopeBindingError();
  } catch {
    throw new SessionRecipientEnvelopeBindingError();
  }
  return { v: 1, encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    suite: 'legacy', purpose: 'session', recipientPublicKey: contentPublicKey, dataKey: params.dataKey,
    randomBytes: params.randomBytes,
  }), 'base64') };
}
