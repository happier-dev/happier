import { expect, it } from 'vitest';

import { admitAccountWritePolicy } from './accountScopedCipher.js';

import {
  decryptSecretValueForAccount,
  deriveSettingsSecretsKeySetV1,
  encryptSecretStringV1,
  resealAccountSettingsSecrets,
  resealAccountSettingsSecretsForWrite,
  SecretStringV1Schema,
} from './settingsSecretStringsV1.js';

const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7), contentRoot: new Uint8Array(32).fill(0x42) };
const randomBytes = (length: number) => Uint8Array.from({ length }, (_, index) => index);
const plaintext = 'clé';
// Fixed nonce and root, computed with Python HMAC-SHA-512 and libsodium.
const encryptedValue = { t: 'enc-v2', c: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXlLnOc5/+dvBvuXHPYV9O+rgwiJk=' } as const;

it('accepts and opens strict enc-v2 secret strings independently of the write policy', () => {
  const secret = SecretStringV1Schema.parse({ _isSecretValue: true, encryptedValue });
  expect(secret.encryptedValue).toEqual(encryptedValue);
  expect(SecretStringV1Schema.safeParse({ ...secret, encryptedValue: { ...encryptedValue, extra: true } }).success).toBe(false);
  expect(SecretStringV1Schema.safeParse({ ...secret, encryptedValue: { ...encryptedValue, c: encryptedValue.c.slice(0, -1) } }).success)
    .toBe(false);
  expect(decryptSecretValueForAccount(secret, material)).toBe(plaintext);
  expect(decryptSecretValueForAccount({ ...secret, value: 'fallback', encryptedValue: { ...encryptedValue, c: 'AAAA' } }, material))
    .toBeNull();
});

it('refuses to write a nested Settings secret without Account write admission', () => {
  const missing = { material, randomBytes } as Parameters<typeof resealAccountSettingsSecretsForWrite>[2];
  expect(() => resealAccountSettingsSecretsForWrite({ _isSecretValue: true, value: plaintext }, undefined, missing)).toThrow(TypeError);
});

it('writes and selectively re-seals only when the Account write policy uses v2', () => {
  const priorKeys = deriveSettingsSecretsKeySetV1(material);
  const prior = encryptSecretStringV1(plaintext, priorKeys.writeKey, randomBytes);
  const newSecret = { _isSecretValue: true, value: plaintext };
  expect(resealAccountSettingsSecretsForWrite(newSecret, undefined, { material, randomBytes,
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
  })).toBeNull();
  expect(resealAccountSettingsSecretsForWrite(newSecret, undefined, { material, randomBytes,
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
  })).toEqual({ _isSecretValue: true, encryptedValue });
  const unrelated = { c: prior.c, provider: 'preserve' };
  const input = { secrets: [{ _isSecretValue: true, encryptedValue: prior, reference: 'keep' }], unrelated };
  const activated = { material, randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) };
  const resealed = resealAccountSettingsSecrets(input, activated);
  expect(resealed).toEqual({ value: { ...input, secrets: [{ _isSecretValue: true, encryptedValue, reference: 'keep' }] }, changed: true, complete: true });
  expect(resealed.value.unrelated).toBe(unrelated);
  const unreadable = { ...input, damaged: { _isSecretValue: true, encryptedValue: { t: 'enc-v2', c: 'AAAA' } } };
  expect(resealAccountSettingsSecrets(unreadable, activated)).toEqual({ value: unreadable, changed: false, complete: false });
  expect(resealAccountSettingsSecrets(resealed.value, activated)).toEqual({ value: resealed.value, changed: false, complete: true });
});
