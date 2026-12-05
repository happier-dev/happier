import { describe, expect, it } from 'vitest';
import { x25519 } from '@noble/curves/ed25519';
import { encodeBase64 } from '../crypto/base64.js';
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

  it('seals only the pinned Artifact key for the authenticated worker recipient', () => {
    const handoff = prepareScheduledMediaKeyHandoff(input);
    expect(handoff.binding).toMatchObject({ requesterAccountId: 'requester', teamId: 'team-one',
      artifactId: 'artifact-one', revision: 4, blobId: input.artifact.body.blobId, recipientKeyId: input.recipient.recipientKeyId });
    const envelope = parseEncryptedDataKeyEnvelopeV1(Buffer.from(handoff.keyEnvelope, 'base64'));
    expect(envelope).not.toBeNull();
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: envelope!.encryptedDataKey,
      recipientSecretKeyOrSeed: secretKey })).toEqual(dataKey);
    expect(verifyScheduledArtifactBindingTag(dataKey, handoff.binding, handoff.bindingTag)).toBe(true);
    expect(verifyScheduledArtifactBindingTag(dataKey, { ...handoff.binding, scheduledPostId: 'other-post' }, handoff.bindingTag)).toBe(false);
    expect(verifyScheduledArtifactBindingTag(dataKey, { ...handoff.binding, revision: 5 }, handoff.bindingTag)).toBe(false);
    expect(JSON.stringify(handoff)).not.toContain(Buffer.from(dataKey).toString('base64'));
  });

  it('refuses another requester, revision, or worker key', () => {
    expect(() => prepareScheduledMediaKeyHandoff({ ...input, accountId: 'custodian' })).toThrow();
    expect(() => prepareScheduledMediaKeyHandoff({ ...input, artifact: { ...input.artifact,
      revision: { headerVersion: 3, bodyVersion: 5 } } })).toThrow();
    expect(() => prepareScheduledMediaKeyHandoff({ ...input, recipient: { ...input.recipient,
      recipientKeyId: 'forged' } })).toThrow();
  });
});
