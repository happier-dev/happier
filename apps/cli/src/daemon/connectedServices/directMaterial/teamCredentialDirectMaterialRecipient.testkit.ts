import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

export async function createTeamCredentialDirectMaterialRecipientFixture({
  homeServerIdentityId,
  recipientAccountId,
  fixtureByte = 7,
  recipientSeed = new Uint8Array(32).fill(fixtureByte),
}: Readonly<{ homeServerIdentityId: string; recipientAccountId: string; fixtureByte?: number; recipientSeed?: Uint8Array }>) {
  const encode = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
  const recipient = await createXWingDraft11Recipient(recipientSeed);
  const signingSeed = new Uint8Array(32).fill(fixtureByte + 1);
  const recipientEd25519Pk = encode(new Uint8Array(32).fill(fixtureByte + 2));
  const binding = {
    v: 2 as const,
    homeId: homeServerIdentityId,
    accountId: recipientAccountId,
    ed25519Pk: recipientEd25519Pk,
    mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)),
    xWingDraft11Pk: encode(recipient.publicKey),
    previousBindingDigest: encode(new Uint8Array(32).fill(fixtureByte + 3)),
    historyDigest: encode(new Uint8Array(32).fill(fixtureByte + 4)),
    expectedPasswordRevision: null,
    passwordEnvelopeDigest: null,
  };
  const signingInput = createAccountRecoveryRotationPossessionSigningInputV1(binding);
  const signature = await signAccountMlDsa65(signingInput, signingSeed, length => new Uint8Array(length).fill(fixtureByte + 5));
  return {
    census: {
      recipientAccountId,
      recipientMode: 'e2ee' as const,
      recipientContentPublicKey: null,
      recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(signingInput),
      recipientEd25519Pk,
      signedXWingRecipient: { binding, possessionSignature: encode(signature) },
    },
    other: { recipient, kem: await loadXWingDraft11() },
  };
}
