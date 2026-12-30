import { describe, expect, it } from 'vitest';

import { readPushTapRouteV1 } from './pushTapRouteDataV1.js';
import vector from './fixtures/encryptedPushContentV1.json';

import { ACCOUNT_NOTICE_DATA_KEY_PURPOSE, deriveDataKeySelfWrappingKeyV1 } from '../crypto/keyDerivation.js';
import {
  ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1,
  buildEncryptedPushContentAadV1,
  openEncryptedPushContentV1,
  sealEncryptedPushContentV1,
  splitPushDataForEncryptionV1,
} from './encryptedPushContentV1.js';

function counterBytes(seed: number) {
  let next = seed;
  return (length: number) => Uint8Array.from({ length }, () => (next++) & 0xff);
}

const contentRoot = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const { routing } = vector;
const content = { ...vector.content, previewBehavior: 'include_preview' as const };

describe('encrypted push content v1', () => {
  it('keeps the Notify me Data View target available on tap', () => {
    const dataView = { artifactId: 'saved-chart', revision: 3 };
    const scope = { topic: 'notify_me', accountId: 'account-a' };
    const { clear, sealed } = splitPushDataForEncryptionV1({ ...scope, dataView, html: '<p>Private</p>' });
    expect(clear).toEqual({ ...scope, dataView });
    expect(sealed).toEqual({ html: '<p>Private</p>' });
    expect(readPushTapRouteV1(clear)).toEqual({ topic: 'notify_me', data: clear });
  });

  it('keeps only routing ids in clear and moves every other field into the sealed part', () => {
    expect(splitPushDataForEncryptionV1({ ...routing, tool: 'Bash', machineVitals: { rss: 1 }, url: '/s/s1' })).toEqual({
      clear: { ...routing, url: '/s/s1' },
      sealed: { tool: 'Bash', machineVitals: { rss: 1 } },
    });
  });

  it('binds the ciphertext to the routing ids in a fixed, native-reproducible order', () => {
    expect(buildEncryptedPushContentAadV1({ sessionId: 's1', accountId: 'acc_1', extra: 'ignored', turnId: 7 }))
      .toBe('happier:push-content:v1\nserverId=\naccountId=acc_1\nsessionId=s1\nrequestId=\nturnId=\nrunId=\nkind=\ntype=\ntopic=\nhomeServerIdentityId=\nregistrationId=\nserverUrl=');
  });

  it('opens an account-notice seal with the derived purpose key and nothing else', async () => {
    const sealed = await sealEncryptedPushContentV1({ content, routing, key: { kind: 'account_notice', contentRoot }, randomBytes: counterBytes(7) });
    expect(sealed.v).toBe(1);
    expect(sealed.key).toBe('account_notice');
    const selfWrappingKey = deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE);
    expect(await openEncryptedPushContentV1({ sealed, routing, key: { kind: 'account_notice', selfWrappingKey } })).toEqual(content);
    // A different purpose key (the Session one) cannot open it.
    const sessionKey = deriveDataKeySelfWrappingKeyV1(contentRoot, 'session');
    expect(await openEncryptedPushContentV1({ sealed, routing, key: { kind: 'account_notice', selfWrappingKey: sessionKey } })).toBeNull();
  });

  it('refuses a ciphertext moved onto another alert', async () => {
    const sealed = await sealEncryptedPushContentV1({ content, routing, key: { kind: 'account_notice', contentRoot }, randomBytes: counterBytes(9) });
    const selfWrappingKey = deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE);
    expect(await openEncryptedPushContentV1({ sealed, routing: { ...routing, requestId: 'r2' }, key: { kind: 'account_notice', selfWrappingKey } })).toBeNull();
    expect(await openEncryptedPushContentV1({ sealed, routing: { ...routing, sessionId: 's2' }, key: { kind: 'account_notice', selfWrappingKey } })).toBeNull();
  });

  it('carries no envelope for Session-key content and opens with the Session data key', async () => {
    const dataKey = Uint8Array.from({ length: 32 }, () => 0x42);
    const sealed = await sealEncryptedPushContentV1({ content, routing, key: { kind: 'session', dataKey }, randomBytes: counterBytes(3) });
    expect(sealed).toEqual(vector.session);
    expect(await openEncryptedPushContentV1({ sealed, routing, key: { kind: 'session', dataKey } })).toEqual(content);
    expect(await openEncryptedPushContentV1({ sealed, routing, key: { kind: 'session', dataKey: new Uint8Array(32) } })).toBeNull();
  });

  it('rejects a non-SELF envelope, so nobody can wrap their own key to the Account', async () => {
    const sealed = await sealEncryptedPushContentV1({ content, routing, key: { kind: 'account_notice', contentRoot }, randomBytes: counterBytes(11) });
    const selfWrappingKey = deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE);
    const legacyTagged = { ...sealed, envelope: `AA${sealed.envelope!.slice(2)}` };
    expect(await openEncryptedPushContentV1({ sealed: legacyTagged, routing, key: { kind: 'account_notice', selfWrappingKey } })).toBeNull();
    expect(await openEncryptedPushContentV1({ sealed: { ...sealed, extra: 1 }, routing, key: { kind: 'account_notice', selfWrappingKey } })).toBeNull();
  });

  it('matches the golden vector native readers are checked against', async () => {
    const sealed = await sealEncryptedPushContentV1({ content, routing, key: { kind: 'account_notice', contentRoot }, randomBytes: counterBytes(1) });
    expect(ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1).toBe('encryptedContentV1');
    expect(sealed).toEqual(vector.accountNotice);
    expect(Buffer.from(deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE)).toString('base64')).toBe(vector.accountNoticeWrappingKey);
  });
});
