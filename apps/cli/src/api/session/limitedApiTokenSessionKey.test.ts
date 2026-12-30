import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { encodeBase64, encrypt, getRandomBytes } from '@/api/encryption';
import { openSessionDataEncryptionKeyForReseal } from '@/api/client/openSessionDataEncryptionKey';
import { createEncryptedSessionContentFixture } from '@/testkit/backends/sessionFixtures';
import { readAccountMadeSessionDataKey } from './limitedApiTokenSessionKey';

const home = vi.hoisted(() => ({ session: null as unknown }));
// The Home's answer is the replaced boundary.
vi.mock('@/session/transport/http/sessionsHttp', () => ({ fetchSessionById: async () => home.session }));

it('hands on a Session key only when the owner metadata names that key', async () => {
  const { publicKey, secretKey: machineKey } = tweetnacl.box.keyPair();
  const contentRoot = new Uint8Array(32).fill(3);
  const credentials = { token: 'token', encryption: { type: 'dataKey' as const, publicKey, machineKey, contentRoot } };
  const own = { id: 'own-session', ...createEncryptedSessionContentFixture({ sessionId: 'own-session', machineKey, contentRoot,
    metadata: { path: '/work', host: 'fixture' }, keyMadeByAccount: true }) };
  const read = async (session: Omit<typeof own, 'ownerMetadata' | 'metadataLayoutVersion'> & {
    ownerMetadata?: unknown;
    metadataLayoutVersion?: number;
  }) => {
    home.session = session;
    const [forToken, forReseal] = await Promise.all([readAccountMadeSessionDataKey(credentials, 'own-session'),
      openSessionDataEncryptionKeyForReseal({ credential: credentials, session })]);
    return [forToken, forReseal?.dataKey ?? null];
  };
  const ownKey = new Uint8Array(32).fill(44);
  expect(await read(own)).toEqual([ownKey, ownKey]);

  for (const ownerMetadata of [null, { t: 'encrypted', c: 'unreadable' }]) {
    expect(await read({ ...own, ownerMetadata })).toEqual([null, null]);
  }

  if (!('metadataLayoutVersion' in own)) throw new Error('Expected the versioned metadata layout fixture');
  const { metadataLayoutVersion: _layout, ...withoutLayout } = own;
  expect(await read(withoutLayout)).toEqual([null, null]);

  const otherKey = new Uint8Array(32).fill(45);
  expect(await read({ ...own, metadata: encodeBase64(encrypt(otherKey, 'dataKey', { v: 1 })),
    dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', contentRoot, dataKey: otherKey, randomBytes: getRandomBytes })) }))
    .toEqual([null, null]);
});
