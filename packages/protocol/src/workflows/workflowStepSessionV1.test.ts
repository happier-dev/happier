import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { computeSessionKeyDigestV1 } from '../sessions/metadata/sessionMetadataEnvelopesV1.js';
import { openWorkflowStepSessionOwnerFactsV1, sealWorkflowStepSessionBirthV1 } from './workflowStepSessionV1.js';

const bytes = (length: number) => new Uint8Array(randomBytes(length));
const ownerMetadata = { v: 1 as const, workspace: { path: '/work/site', host: 'friend-computer' } };

async function step(runDataKey: Uint8Array, sessionId: string) {
  const guest = await createXWingDraft11Recipient(bytes(32));
  const birth = sealWorkflowStepSessionBirthV1({ runDataKey, sessionId, ownerMetadata, randomBytes: bytes, kem: await loadXWingDraft11(),
    recipient: { recipientAccountId: 'guest', publicKey: guest.publicKey, bindingFingerprint: 'guest-key' } });
  return { guest, birth };
}

it('gives the guest a step Session they can open and take over', async () => {
  const runDataKey = bytes(32);
  const { guest, birth } = await step(runDataKey, 'step-a');
  expect(readEncryptedDataKeyEnvelopeV1Base64Tag(birth.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
  const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(birth.dataEncryptionKey)!;
  const opened = openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'session', recipient: guest, kem: await loadXWingDraft11() });
  expect(opened && encodeBase64(opened)).toBe(birth.sessionDataKey);
  expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey, sessionId: 'step-a', sessionDataKey: decodeBase64(birth.sessionDataKey),
    ownerMetadata: birth.ownerMetadata })).toEqual({ ...ownerMetadata, sessionId: 'step-a',
      sessionKeyDigest: computeSessionKeyDigestV1('step-a', opened!) });
});

it('keeps a Session locked when its key is another step’s, the Home’s own, or another Run’s', async () => {
  const runDataKey = bytes(32);
  const a = (await step(runDataKey, 'step-a')).birth;
  const open = (input: Partial<Parameters<typeof openWorkflowStepSessionOwnerFactsV1>[0]>) => openWorkflowStepSessionOwnerFactsV1({
    runDataKey, sessionId: 'step-a', sessionDataKey: decodeBase64(a.sessionDataKey), ownerMetadata: a.ownerMetadata, ...input });
  expect(open({})).not.toBeNull();
  expect(open({ sessionId: 'step-b' })).toBeNull();
  expect(open({ sessionDataKey: bytes(32) })).toBeNull();
  expect(open({ runDataKey: bytes(32) })).toBeNull();
  // The right key with owner facts another step sealed.
  const b = (await step(runDataKey, 'step-b')).birth;
  expect(open({ ownerMetadata: b.ownerMetadata })).toBeNull();
});
