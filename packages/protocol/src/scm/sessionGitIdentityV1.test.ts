import { randomBytes } from 'node:crypto';

import { expect, it } from 'vitest';

import { projectSessionSharedMetadataV1, readSessionKeyBoundSharedMetadataV1, SESSION_METADATA_LAYOUT_VERSION_V1 } from '../sessions/metadata/sessionMetadataSchemasV1.js';
import { deriveSessionGitIdentityKeyV1, openSessionGitIdentityV1, sealSessionGitIdentityV1 } from './sessionGitIdentityV1.js';

const random = (length: number) => new Uint8Array(randomBytes(length));
const host = { installationPrivateKey: random(64), homeId: 'home', sessionId: 'session' };
const identity = { name: 'Guest Person', email: 'guest@example.test' };
const message = { sessionId: 'session', accountId: 'guest', messageId: 'message' };

it('opens a name only for the message, person and Session it was sealed for, on the computer whose key it used', () => {
  const sealed = sealSessionGitIdentityV1({ ...message, key: deriveSessionGitIdentityKeyV1(host), identity, randomBytes: random })!;
  expect(sealed).not.toContain('guest');
  const open = (changed: object) => openSessionGitIdentityV1({ ...host, ...message, sealed, ...changed });
  expect(open({})).toEqual(identity);
  for (const changed of [{ messageId: 'other' }, { accountId: 'other' }, { sessionId: 'other' }, { homeId: 'other' },
    { installationPrivateKey: random(64) }, { sealed: `${sealed.slice(0, -4)}AAAA` }, { sealed: 'not sealed' }]) {
    expect(open(changed), JSON.stringify(Object.keys(changed))).toBeNull();
  }
});

it('never seals two names with the same one-time key', () => {
  const seal = () => sealSessionGitIdentityV1({ ...message, key: deriveSessionGitIdentityKeyV1(host), identity, randomBytes: random })!;
  // The first 32 bytes are the one-time public key, the next 24 the nonce.
  const [one, two] = [seal(), seal()].map(sealed => Buffer.from(sealed, 'base64url'));
  expect(one!.subarray(0, 32)).not.toEqual(two!.subarray(0, 32));
  expect(one!.subarray(32, 56)).not.toEqual(two!.subarray(32, 56));
});

it('gives each Session its own key, and one Session the same key at every start', () => {
  const key = deriveSessionGitIdentityKeyV1(host);
  expect(deriveSessionGitIdentityKeyV1({ ...host })).toEqual(key);
  expect(deriveSessionGitIdentityKeyV1({ ...host, sessionId: 'other' }).publicKey).not.toBe(key.publicKey);
  expect(deriveSessionGitIdentityKeyV1({ ...host, homeId: 'other' }).publicKey).not.toBe(key.publicKey);
});

it('refuses a key nothing can be sealed to instead of sending the name in the open', () => {
  expect(sealSessionGitIdentityV1({ ...message, key: { v: 1, publicKey: 'A'.repeat(42) }, identity, randomBytes: random })).toBeNull();
});

it('leaves a Session that carries its key shareable, for everybody in it', () => {
  const gitIdentityKeyV1 = deriveSessionGitIdentityKeyV1(host);
  const metadata = projectSessionSharedMetadataV1({ metadata: { path: '/work', gitIdentityKeyV1 } });
  expect(metadata).toMatchObject({ gitIdentityKeyV1 });
  expect(readSessionKeyBoundSharedMetadataV1({ decryptedMetadata: metadata, metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1 })).toEqual(metadata);
});
