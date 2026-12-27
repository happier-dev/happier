import { describe, expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import sessionMessageContent from '../../../protocol/src/crypto/fixtures/sessionMessageContentV1.json' with { type: 'json' };
import { createSessionContentEncryption, openSessionDataKey } from './openSessionDataKey.js';

describe('openSessionDataKey', () => {
  it('opens a remote OTHER share only with the admitted recipient content root and Session purpose', async () => {
    const contentRoot = new Uint8Array(32).fill(33);
    const dataKey = new Uint8Array(32).fill(34);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    const kem = await loadXWingDraft11();
    const makeEnvelope = (purpose: 'session' | 'machine') => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      suite: 'other', purpose, dataKey, recipientPublicKey: recipient.publicKey, kem,
      randomBytes: length => new Uint8Array(length).fill(35),
    }));
    const envelope = makeEnvelope('session');
    const machineKey = new Uint8Array(32).fill(36);
    await expect(openSessionDataKey(envelope, { machineKey, contentRoot }))
      .resolves.toEqual(dataKey);
    await expect(openSessionDataKey(envelope, { machineKey })).rejects.toMatchObject({
      code: 'api_token_content_reissue_required',
      message: expect.stringMatching(/API token can’t read encrypted content.*signed-in Happier app/u),
    });
    await expect(openSessionDataKey(makeEnvelope('machine'), { machineKey, contentRoot }))
      .rejects.toMatchObject({ code: 'session_content_locked' });
  });
});

// The CLI and the App hold these same vectors against their own writers.
it.each(sessionMessageContent.vectors.filter(vector => vector.variant === 'dataKey'))('opens a stored Session message ($name)', async vector => {
  const encryption = createSessionContentEncryption(decodeBase64(sessionMessageContent.keyBase64));
  await expect(encryption.decryptRaw(vector.ciphertextBase64)).resolves.toEqual(vector.value);
});
