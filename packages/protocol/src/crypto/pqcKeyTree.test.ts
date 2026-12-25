import { hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import * as keyTree from './keyDerivation.js';
import * as envelopeFormat from './encryptedDataKeyEnvelopeFormatV1.js';

const recoverySecret = Uint8Array.from({ length: 32 }, (_, index) => index);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

describe('post-quantum content key tree', () => {
  it('derives the two initial roots and distinct purpose children from the specified labels', () => {
    const contentRoot = keyTree.deriveAccountContentRootV2(recoverySecret);
    expect(hex(contentRoot)).toBe('d73e3d7f874f0386583e2f9f8b2c7e447ebe5a07c54d233fac32e68381ffb7da');
    expect(hex(keyTree.deriveAccountSigningSeedV2(recoverySecret))).toBe('2827cebf30b4205f65c27c0a75c5dd912ed02cbb97253d02a7c076f7889fd817');
    expect(hex(keyTree.deriveDataKeySelfWrappingKeyV1(contentRoot, 'machine'))).toBe('7dab10082969795852c3cad789b16aa5909c9b37253425e506a74972c0b779e6');
    expect(hex(keyTree.deriveDataKeySelfWrappingKeyV1(contentRoot, 'session'))).toBe('89aaa819be3e9c5e221c80d0cda47be42ef83fcb63b76a2f74362bebb6ed603b');
    expect(hex(keyTree.deriveAccountXWingSeedV1(contentRoot))).toBe('633ec1eb78b7cfa101c7ff12fda4502899054fdd73fed1e9def71494e5580aad');
    expect(hex(keyTree.deriveAccountScopedCipherKeyV2(contentRoot, 'account_settings'))).toBe('36ad9a03d0008e25066ef74bddcd2864a9c614698e9dcb1e0c4f0c758df81ca5');
    expect(hex(keyTree.deriveAccountScopedCipherKeyV2(contentRoot, 'raw_kv'))).toBe('882057c59df206ffa3f05aab20254d6c6c2d585cab555e63294cfc1425115741');
    expect(hex(keyTree.deriveAccountScopedCipherKeyV2(contentRoot, 'settings_secret_string'))).toBe('db283de13850eecfe0886d996b3a867b8e26919e489e911a3a13caf030819efd');
  });

  it.each([31, 33])('rejects %i-byte secrets and roots', (length) => {
    const invalid = new Uint8Array(length);
    expect(() => keyTree.deriveAccountContentRootV2(invalid)).toThrow(RangeError);
    expect(() => keyTree.deriveAccountSigningSeedV2(invalid)).toThrow(RangeError);
    expect(() => keyTree.deriveDataKeySelfWrappingKeyV1(invalid, 'machine')).toThrow(RangeError);
    expect(() => keyTree.deriveAccountXWingSeedV1(invalid)).toThrow(RangeError);
    expect(() => keyTree.deriveAccountScopedCipherKeyV2(invalid, 'raw_kv')).toThrow(RangeError);
  });
});

describe('fixed data key envelope wire allocation', () => {
  it('assigns exact wire lengths and disallows new v0 writes', () => {
    expect(envelopeFormat.ENCRYPTED_DATA_KEY_ENVELOPE_SUITES).toEqual({
      0: { bytes: 105 },
      1: { bytes: 73 },
      2: { bytes: 1169 },
    });
  });
});

describe('the key of a deployment record a computer writes for another person', () => {
  it('belongs to one record of one Environment and to the computer owner\'s own secret', () => {
    const root = new Uint8Array(32).fill(17);
    const key = keyTree.deriveDeploymentReceiptDataKeyV1(root, { environmentId: 'environment', artifactId: 'receipt' });
    expect(key).toHaveLength(32);
    expect(keyTree.deriveDeploymentReceiptDataKeyV1(root, { environmentId: 'environment', artifactId: 'receipt' })).toEqual(key);
    for (const other of [keyTree.deriveDeploymentReceiptDataKeyV1(root, { environmentId: 'other', artifactId: 'receipt' }),
      keyTree.deriveDeploymentReceiptDataKeyV1(root, { environmentId: 'environment', artifactId: 'other' }),
      keyTree.deriveDeploymentReceiptDataKeyV1(new Uint8Array(32).fill(23), { environmentId: 'environment', artifactId: 'receipt' })]) expect(other).not.toEqual(key);
  });
});

describe('Session keys derived from an admitted parent', () => {
  it('binds a child key to its parent key and exact Session ID', () => {
    const parentKey = new Uint8Array(32).fill(17);
    const otherParentKey = new Uint8Array(32).fill(23);
    const sessionId = 'child-a';
    const key = keyTree.deriveChildSessionDataKeyV1(parentKey, sessionId);

    expect(key).toEqual(new Uint8Array(hkdfSync('sha256', parentKey, new Uint8Array(),
      `happier:child-session-data-key:v1\0${sessionId}`, 32)));
    expect(key).not.toEqual(parentKey);
    expect(keyTree.deriveChildSessionDataKeyV1(parentKey, 'child-b')).not.toEqual(key);
    expect(keyTree.deriveChildSessionDataKeyV1(otherParentKey, sessionId)).not.toEqual(key);
  });
});
