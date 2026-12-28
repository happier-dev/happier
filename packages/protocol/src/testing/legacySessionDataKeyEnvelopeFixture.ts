import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';

/** Produces historical classical session envelopes only for legacy-format test fixtures. */
export function sealLegacySessionDataKeyEnvelopeFixtureV1(
  sessionDataKey: Uint8Array,
  recipientContentPublicKeyB64: string,
): string {
  return encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'session',
    suite: 'legacy',
    dataKey: sessionDataKey,
    recipientPublicKey: decodeBase64(recipientContentPublicKeyB64, 'base64'),
    randomBytes: tweetnacl.randomBytes,
  }), 'base64');
}
