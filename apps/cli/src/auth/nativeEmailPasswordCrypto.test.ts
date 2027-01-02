import { describe, expect, it, vi } from 'vitest';
import sodiumModule from './passwordSodium.cjs';

import { decodeBase64 } from '@/api/encryption';
import {
  decodePasswordCredentialFieldV1,
  encodePasswordCredentialFieldV1,
  verifyAccountContentKeyBindingV1,
} from '@happier-dev/protocol';

import {
  deriveNativeEmailPasswordKeys,
  openNativeEmailPasswordEnvelope,
  prepareNativeEmailPasswordCredential,
} from './nativeEmailPasswordCrypto';

describe('native email password crypto', () => {
  it('matches the cross-client Argon2id/HKDF golden vector', async () => {
    const keys = await deriveNativeEmailPasswordKeys({
      password: 'a password with spaces 🗝',
      kdf: {
        algorithm: 'argon2id13',
        salt: 'AAAAAAAAAAAAAAAAAAAAAA',
        opsLimit: 3,
        memLimitBytes: 64 * 1024 * 1024,
        outputBytes: 32,
      },
    });
    try {
      expect(encodePasswordCredentialFieldV1(keys.authKey)).toBe(
        '7VQv5bMjwJVCy2xKgDSf4iZBHCsrd3O2eJY12_UWhZE',
      );
    } finally {
      keys.authKey.fill(0);
      keys.wrapKey.fill(0);
    }
  });

  it('wipes the password and Argon2 output when derivation is cancelled', async () => {
    const sodium = sodiumModule as {
      ready: Promise<unknown>;
      crypto_pwhash(
        outputBytes: number,
        password: Uint8Array,
        salt: Uint8Array,
        opsLimit: number,
        memLimitBytes: number,
        algorithm: number,
      ): Uint8Array;
    };
    await sodium.ready;
    const pwhash = sodium.crypto_pwhash;
    const abort = new AbortController();
    let passwordBytes: Uint8Array | undefined;
    let root: Uint8Array | undefined;
    const spy = vi.spyOn(sodium, 'crypto_pwhash').mockImplementationOnce((...args) => {
      passwordBytes = args[1];
      root = pwhash.call(sodium, ...args);
      abort.abort();
      return root;
    });
    try {
      await expect(deriveNativeEmailPasswordKeys({
        password: 'a password with spaces 🗝',
        kdf: {
          algorithm: 'argon2id13',
          salt: 'AAAAAAAAAAAAAAAAAAAAAA',
          opsLimit: 3,
          memLimitBytes: 64 * 1024 * 1024,
          outputBytes: 32,
        },
        signal: abort.signal,
      })).rejects.toMatchObject({ name: 'AbortError' });
      expect(passwordBytes?.every(byte => byte === 0)).toBe(true);
      expect(root?.every(byte => byte === 0)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('writes an envelope and content-key proof accepted by the canonical readers', async () => {
    const secret = new Uint8Array(32).fill(17);
    const prepared = await prepareNativeEmailPasswordCredential({ password: 'a sufficiently long password', secret });
    const keys = await deriveNativeEmailPasswordKeys({
      password: 'a sufficiently long password',
      kdf: prepared.envelope.kdf,
    });
    let opened: Uint8Array | undefined;
    try {
      opened = openNativeEmailPasswordEnvelope(prepared.envelope, keys.wrapKey);
      expect(opened).toEqual(secret);
      expect(verifyAccountContentKeyBindingV1({
        accountSigningPublicKey: decodePasswordCredentialFieldV1(prepared.envelope.accountSigningPublicKey),
        contentPublicKey: decodeBase64(prepared.contentPublicKey),
        signature: decodeBase64(prepared.contentPublicKeySig),
      })).not.toBeNull();
    } finally {
      keys.authKey.fill(0);
      keys.wrapKey.fill(0);
      opened?.fill(0);
      secret.fill(0);
    }
  });
});
