import { describe, expect, it } from 'vitest';
import { createArtifactOwnerRecipientFixture } from './accountArtifactStore.testkit';
import { createCliArtifactSignedInLinkJoinAction } from './artifactSignedInLinkJoin';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { sealPublicShareDataKeyV1 } from '@happier-dev/protocol/crypto/publicShareEncryptedDataKeyEnvelopeV0';

describe('CLI signed-in Artifact opening', () => {
  it.each(['plain', 'e2ee'] as const)('opens actual %s stored envelopes and withholds plaintext from Action results', async encryptionMode => {
    const secret = 'a'.repeat(43), dataKey = new Uint8Array(32).fill(7);
    const encode = (value: unknown) => encryptionMode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, dataKey));
    // Only an encrypted Account can keep the key of an encrypted Artifact.
    const homeId = 'srv_signed_in_link';
    const recipient = encryptionMode === 'plain' ? null
      : await createArtifactOwnerRecipientFixture({ homeId, accountId: 'recipient', accountSecret: new Uint8Array(32).fill(3) });
    const opened: unknown[] = [], requests: unknown[] = [];
    const execute = createCliArtifactSignedInLinkJoinAction({ consumeSecret: async () => secret, onOpened: value => { opened.push(value); },
      resolveRecipient: async () => ({ accountId: 'recipient', mode: encryptionMode, contentPublicKey: null, homeId,
        xWingPublicKey: recipient ? Buffer.from(recipient.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url') : null }),
      request: async request => {
        requests.push(request);
        if (request.method === 'POST') return { artifactId: 'artifact', ownerAccountId: 'author', access: 'view' };
        return { artifactId: 'artifact', authorAccountId: 'author', recipientAccountId: 'recipient',
          recipientContentKey: { status: 'unavailable', reason: recipient ? 'encryption_setup_required' : 'plain_account' }, ...recipient, subject: { kind: 'artifact', id: 'artifact' }, encryptionMode,
          encryptedDataKey: encryptionMode === 'plain' ? null : sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: length => new Uint8Array(length).fill(2) }),
          keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
          content: { kind: 'artifact', header: encode({ title: 'Private bytes' }), body: encode({ body: 'Private body' }), headerVersion: 1, bodyVersion: 2 } };
      },
    });
    const result = await execute({ input: { lookupId: 'lookup' } });
    expect(result).toMatchObject({ artifactId: 'artifact', authorAccountId: 'author', follow: true });
    expect(opened).toEqual([expect.objectContaining({ artifact: { artifactId: 'artifact', ownerAccountId: 'author',
      header: { title: 'Private bytes' }, body: 'Private body', storageMode: encryptionMode,
      revision: { headerVersion: 1, bodyVersion: 2 } } })]);
    expect(JSON.stringify(result)).not.toContain('Private');
    expect(JSON.stringify(requests)).not.toContain(secret);
  });
});
