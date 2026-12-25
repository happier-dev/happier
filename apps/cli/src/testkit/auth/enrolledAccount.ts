import { isDeepStrictEqual } from 'node:util';
import tweetnacl from 'tweetnacl';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1, type ResourceDataKeyPurpose } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

/** An encrypted Account whose own keys are set up: what its signed-in computer holds, and what its Home answers about it. */
export async function createEnrolledAccountFixture(input: Readonly<{ homeId: string; accountId: string; recoverySecret?: Uint8Array }>) {
  const { homeId, accountId } = input;
  const recoverySecret = input.recoverySecret ?? tweetnacl.randomBytes(32);
  const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
  const { publicKey } = tweetnacl.box.keyPair.fromSecretKey(machineKey);
  const contentRoot = deriveAccountContentRootV2(recoverySecret);
  const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
  const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
  const enrolled: { proof?: AccountPqEnrollmentV1 } = {};
  await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes: tweetnacl.randomBytes,
    credentialIsCurrent: async () => true,
    mutate: async request => {
      if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
      const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
      enrolled.proof = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
      return { status: 'enrolled', enrollment: enrolled.proof };
    },
  });
  const recipient = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
    account: { kind: 'account', accountId, firstName: 'Owner', lastName: null, username: null, avatarUrl: null },
    readiness: { status: 'available', contentPublicKey: encodeBase64(publicKey),
      contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) },
    envelopeStatus: 'missing', recipientEd25519Pk: ed25519Pk, signedXWingRecipient: enrolled.proof,
  });
  const keys = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
  return {
    homeId,
    encryption: { type: 'dataKey' as const, publicKey, machineKey, contentRoot },
    recipient,
    xWingPublicKey: keys.publicKey,
    /** The Home's reply to "which key does this Account take a new item under". */
    census(body: unknown) {
      if (!isDeepStrictEqual(body, { owner: { kind: 'account', accountId } })) throw new Error('Unexpected recipient census request');
      return { status: 200, data: { contentEncryptionMode: 'e2ee', recipients: [recipient] } };
    },
    /** Open an envelope as this Account's own device does. */
    openDataKey: async (encryptedDataKey: string, purpose: ResourceDataKeyPurpose) => openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(encryptedDataKey), purpose, recipient: keys, kem: await loadXWingDraft11() }),
  };
}
