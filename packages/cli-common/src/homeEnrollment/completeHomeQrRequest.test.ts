import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';

import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { openHomeQrProvisioningResponseV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { completeHomeQrRequest } from './completeHomeQrRequest.js';

describe('completeHomeQrRequest', () => {
  it('authenticates the captured Home QR transcript when opening content material', async () => {
    const receiver = await createHomeEnrollmentTokenRecipient(tweetnacl.randomBytes);
    const context = {
      direction: 'trusted_home_displays' as const,
      pairId: 'original-pair',
      homeServerIdentityId: 'original-home',
      qrSecret: tweetnacl.randomBytes(32),
      issuedAtMs: 1_000,
      expiresAtMs: 61_000,
    };
    const material = { type: 'dataKey' as const, key: new Uint8Array(32).fill(7), contentRoot: new Uint8Array(32).fill(91) };
    let payload = new Uint8Array();
    await expect(completeHomeQrRequest({
      target: {
        homeServerIdentityId: context.homeServerIdentityId,
        request: async (_path, init) => {
          payload = new Uint8Array(decodeBase64(JSON.parse(String(init.body)).response, 'base64'));
          return new Response(null, { status: 200 });
        },
      },
      context,
      requesterPublicKey: receiver.publicKey,
      material,
      randomBytes: tweetnacl.randomBytes,
    })).resolves.toBe('completed');

    const responseContext = { ...context, requesterPublicKey: receiver.publicKey };
    expect(openHomeQrProvisioningResponseV2(responseContext, payload, 2_000)).toEqual(material);
    for (const change of [
      { homeServerIdentityId: 'other-home' },
      { pairId: 'other-pair' },
      { direction: 'requester_displays' as const },
      { requesterPublicKey: (await createHomeEnrollmentTokenRecipient(tweetnacl.randomBytes)).publicKey },
      { qrSecret: tweetnacl.randomBytes(32) },
    ]) {
      expect(openHomeQrProvisioningResponseV2({ ...responseContext, ...change }, payload, 2_000)).toBeNull();
    }
  });
});
