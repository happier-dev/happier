import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { encodeBase64 } from '../crypto/base64.js';
import {
  resealEmbedSessionRecipientBindingV1,
  sealEmbedSessionRecipientBindingV1,
  verifyEmbedSessionRecipientBindingV1,
  type EmbedSessionRecipientBindingTargetV1,
} from './embedSessionRecipientBindingV1.js';

const contentRoot = new Uint8Array(32).fill(41);
const randomBytes = tweetnacl.randomBytes;
const target: EmbedSessionRecipientBindingTargetV1 = {
  homeId: 'srv_home', accountId: 'owner', embedTokenId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c001',
  recipientPublicKey: encodeBase64(new Uint8Array(1216).fill(5), 'base64url'),
  targets: { sessions: ['one', 'two'], machines: ['laptop'] },
};
const binding = sealEmbedSessionRecipientBindingV1({ target, contentRoot, randomBytes });
const verify = (expected: EmbedSessionRecipientBindingTargetV1, root = contentRoot) =>
  verifyEmbedSessionRecipientBindingV1({ binding, expected, contentRoot: root });

describe('Embed Session recipient binding', () => {
  it('accepts exactly the key and scope the owner chose, in any order', () => {
    expect(verify(target)).toBe(true);
    expect(verify({ ...target, targets: { sessions: ['two', 'one'], machines: ['laptop'], environments: [] } })).toBe(true);
  });

  it.each<[string, Partial<EmbedSessionRecipientBindingTargetV1>]>([
    ['another key', { recipientPublicKey: encodeBase64(new Uint8Array(1216).fill(6), 'base64url') }],
    ['another Embed', { embedTokenId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c002' }],
    ['another Account', { accountId: 'other' }],
    ['another Home', { homeId: 'srv_other' }],
    ['one more Session', { targets: { sessions: ['one', 'two', 'three'], machines: ['laptop'] } }],
    ['a Session listed as a Machine', { targets: { sessions: ['one'], machines: ['two', 'laptop'] } }],
    ['every Session', { targets: null }],
  ])('refuses %s', (_case, change) => {
    expect(verify({ ...target, ...change })).toBe(false);
  });

  it('refuses a proof from before the content root was replaced', () => {
    expect(verify(target, new Uint8Array(32).fill(42))).toBe(false);
  });

  it('moves a proven key to a new scope, and refuses a key without a proof', () => {
    const { recipientPublicKey, ...current } = target;
    const targets = { sessions: ['three'], machines: [] };
    const reseal = (publicKey: string, withBinding: string | undefined) => resealEmbedSessionRecipientBindingV1({
      recipient: { publicKey, ...(withBinding ? { binding: withBinding } : {}) }, current, targets, contentRoot, randomBytes });
    const moved = reseal(recipientPublicKey, binding);
    expect(verifyEmbedSessionRecipientBindingV1({ binding: moved, expected: { ...target, targets }, contentRoot })).toBe(true);
    expect(reseal(encodeBase64(new Uint8Array(1216).fill(6), 'base64url'), binding)).toBeNull();
    expect(reseal(recipientPublicKey, undefined)).toBeNull();
  });
});
