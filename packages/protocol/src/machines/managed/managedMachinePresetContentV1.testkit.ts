import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag, sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '../../crypto/accountPqEnrollment.js';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '../../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { computeContentPublicKeyFingerprint } from '../identity/contentPublicKeyFingerprint.js';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '../../account/settings/savedSecretCatalogV1.js';
import { sealManagedMachinePresetContentV1, type ManagedMachinePresetContentSealParamsV1 } from './managedMachinePresetContentV1.js';
const homeId = 'srv_12345678901234567890123456789012';
export function randomBytesFactory(initialValue = 1): (length: number) => Uint8Array {
  let value = initialValue;
  return (length) => new Uint8Array(length).fill(value++);
}

export function recipientCensus(accountId: string, secret: Uint8Array, envelopeStatus: 'prepared' | 'missing' | 'stale' | 'invalid' = 'missing') {
  const publicKey = tweetnacl.box.keyPair.fromSecretKey(secret).publicKey;
  return SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
    account: { kind: 'account', accountId, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
    readiness: {
      status: 'available',
      contentPublicKey: encodeBase64(publicKey, 'base64'),
      contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey),
    },
    envelopeStatus,
  });
}

export async function enrollPresetRecipient(
  homeId: string, accountId: string, seed: number, randomBytes = randomBytesFactory(110),
) {
  const recoverySecret = new Uint8Array(32).fill(seed);
  const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
  const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
  const proof: { value?: AccountPqEnrollmentV1 } = {};
  await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes,
    credentialIsCurrent: async () => true,
    mutate: async request => {
      if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
      const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
      proof.value = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
      return { status: 'enrolled', enrollment: proof.value };
    },
  });
  return { census: SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
    ...recipientCensus(accountId, recoverySecret), signedXWingRecipient: proof.value, recipientEd25519Pk: ed25519Pk,
  }), classicalKey: recoverySecret,
  recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))) };
}

export type PresetTestRecipient = Awaited<ReturnType<typeof enrollPresetRecipient>>;

export function openPresetDataKey(recipient: PresetTestRecipient) {
  return async (encryptedDataKey: string) => {
    const envelope = decodeBase64(encryptedDataKey);
    return readEncryptedDataKeyEnvelopeV1Tag(envelope) === ENCRYPTED_DATA_KEY_OTHER_TAG
      ? openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'machine-preset',
          recipient: recipient.recipient, kem: await loadXWingDraft11() })
      : openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: recipient.classicalKey });
  };
}

export function wrapHistoricalPresetDataKey(
  dataKey: Uint8Array,
  recipients: Extract<ManagedMachinePresetContentSealParamsV1, { mode: 'e2ee' }>['recipientCensus'],
  randomBytes: (length: number) => Uint8Array,
) {
  return recipients.map(({ account, readiness }) => {
    if (readiness.status !== 'available') throw new Error('Historical fixture needs its classical recipient');
    const encryptedDataKey = sealEncryptedDataKeyEnvelopeV1({
      suite: 'legacy', purpose: 'machine-preset', dataKey,
      recipientPublicKey: decodeBase64(readiness.contentPublicKey), randomBytes,
    });
    return {
      accountId: account.accountId,
      envelope: {
        encryptedDataKey: encodeBase64(encryptedDataKey),
        recipientContentPublicKeyFingerprint: readiness.contentPublicKeyFingerprint,
      },
    };
  });
}

// Preserve the stored classical envelopes exercised by the existing snapshot readers.
// The active writer owns the opaque body format, so the fixture only builds the old wraps.
export async function sealHistoricalPresetFixture(params: Extract<ManagedMachinePresetContentSealParamsV1, { mode: 'e2ee' }>) {
  const { randomBytes, recipientCensus } = params;
  const copyDataKey = new Uint8Array(params.copyDataKey ?? randomBytes(32));
  try {
    const { census } = await enrollPresetRecipient(homeId, 'fixture-author', 111);
    const sealed = await sealManagedMachinePresetContentV1({
      ...params, homeId, actor: null, copyDataKey, recipientCensus: [census],
    });
    const recipients = wrapHistoricalPresetDataKey(copyDataKey, recipientCensus, randomBytes);
    return { content: sealed.content, recipients };
  } finally {
    copyDataKey.fill(0);
  }
}
