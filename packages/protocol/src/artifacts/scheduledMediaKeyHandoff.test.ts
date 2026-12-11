import { describe, expect, it } from 'vitest';
import { x25519 } from '@noble/curves/ed25519';
import { encodeBase64 } from '../crypto/base64.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { openEncryptedDataKeyEnvelopeV1, parseEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { prepareScheduledMediaKeyHandoff, verifyScheduledArtifactBindingTag } from './scheduledMediaKeyHandoff.js';

describe('scheduled media key handoff', () => {
  const secretKey = new Uint8Array(32).fill(7);
  const publicKey = x25519.getPublicKey(secretKey);
  const dataKey = new Uint8Array(32).fill(9);
  const input = {
    handoff: { request: { requesterAccountId: 'requester', teamId: 'team-one', scheduledPostId: 'post-one',
      scheduledAt: 12345, provider: 'instagram' as const, artifactId: 'artifact-one',
      revision: { headerVersion: 3, bodyVersion: 4 } }, prepared: () => {} },
    accountId: 'requester',
    artifact: { artifactId: 'artifact-one', body: { blobId: '00000000-0000-4000-8000-000000000001', mime: 'image/png', sizeBytes: 4,
      sha256: 'a'.repeat(64) }, revision: { headerVersion: 3, bodyVersion: 4 }, encryptionMode: 'e2ee' as const, dataKey },
    recipient: { workerIdentity: 'growth_worker', recipientKeyId: computeSha256HexDigest(publicKey),
      publicKey: encodeBase64(publicKey) }, randomBytes: (length: number) => new Uint8Array(length).fill(5),
  };

  it('seals only the pinned Artifact key for the authenticated worker recipient', async () => {
    const worker = await createXWingDraft11Recipient(new Uint8Array(32).fill(23));
    const handoff = await prepareScheduledMediaKeyHandoff(worker ? { ...input, recipient: {
      workerIdentity: 'growth_worker', recipientKeyId: computeSha256HexDigest(worker.publicKey),
      publicKey: encodeBase64(worker.publicKey),
    } } : input);
    if ('custody' in handoff) throw new Error('Expected encrypted handoff');
    expect(handoff.binding).toMatchObject({ requesterAccountId: 'requester', teamId: 'team-one',
      artifactId: 'artifact-one', revision: 4, blobId: input.artifact.body.blobId, recipientKeyId: worker ? computeSha256HexDigest(worker.publicKey) : input.recipient.recipientKeyId });
    const envelope = parseEncryptedDataKeyEnvelopeV1(Buffer.from(handoff.keyEnvelope, 'base64'));
    expect(envelope).not.toBeNull();
    expect(openEncryptedDataKeyEnvelopeV1(worker
      ? { envelope: envelope!.encryptedDataKey, recipient: worker, kem: await loadXWingDraft11(), purpose: 'artifact' }
      : { envelope: envelope!.encryptedDataKey, recipientSecretKeyOrSeed: secretKey })).toEqual(dataKey);
    expect(verifyScheduledArtifactBindingTag(dataKey, handoff.binding, handoff.bindingTag)).toBe(true);
    expect(verifyScheduledArtifactBindingTag(dataKey, { ...handoff.binding, scheduledPostId: 'other-post' }, handoff.bindingTag)).toBe(false);
    expect(verifyScheduledArtifactBindingTag(dataKey, { ...handoff.binding, revision: 5 }, handoff.bindingTag)).toBe(false);
    expect(JSON.stringify(handoff)).not.toContain(Buffer.from(dataKey).toString('base64'));
  });

  it('prepares an exact Plain Artifact without inventing a worker key', async () => {
    const plain = await prepareScheduledMediaKeyHandoff({ ...input, recipient: undefined,
      artifact: { ...input.artifact, encryptionMode: 'plain', dataKey: null } });
    expect(plain).toEqual({ custody: 'plain', binding: {
      requesterAccountId: 'requester', teamId: 'team-one', scheduledPostId: 'post-one', scheduledAt: 12345,
      provider: 'instagram', artifactId: 'artifact-one', revision: 4, blobId: input.artifact.body.blobId,
      recipientKeyId: null,
    } });
    await expect(prepareScheduledMediaKeyHandoff({ ...input, recipient: undefined,
      artifact: { ...input.artifact, encryptionMode: 'plain', dataKey } }))
      .rejects.toMatchObject({ code: 'artifact_content_unavailable' });
  });

  it('refuses a classical-only worker recipient after activation', async () => {
    await expect(prepareScheduledMediaKeyHandoff(input))
      .rejects.toMatchObject({ code: 'growth_worker_recipient_unavailable' });
  });

  it('refuses another requester, revision, or worker key', async () => {
    const publicKey = (await createXWingDraft11Recipient(new Uint8Array(32).fill(23))).publicKey;
    const recipient = { ...input.recipient, recipientKeyId: computeSha256HexDigest(publicKey), publicKey: encodeBase64(publicKey) };
    await expect(prepareScheduledMediaKeyHandoff({ ...input, recipient, accountId: 'custodian' }))
      .rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    await expect(prepareScheduledMediaKeyHandoff({ ...input, recipient, artifact: { ...input.artifact,
      revision: { headerVersion: 3, bodyVersion: 5 } } })).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    await expect(prepareScheduledMediaKeyHandoff({ ...input, recipient: { ...recipient, recipientKeyId: 'forged' } }))
      .rejects.toMatchObject({ code: 'artifact_content_unavailable' });
  });
});
