import tweetnacl from 'tweetnacl';

import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';

import { decodeBase64, encodeBase64 } from './base64.js';
import {
  assertAccountScopedLegacyWriteMaterial,
  resolveAccountContentSecretKey,
  resolveAccountScopedCipherKeyV2,
  type AdmittedAccountWritePolicy,
  type AccountScopedCryptoMaterial,
  type AccountScopedContentCryptoMaterial,
} from './accountScopedCipher.js';
import { deriveAccountScopedCipherKeyV2, deriveKey } from './keyDerivation.js';
import {
  EncryptedStringV1Schema,
  EncryptedStringV2Schema,
  SecretStringV1Schema,
  type EncryptedStringV1,
  type SealedSettingsSecretString,
  type SecretStringV1,
} from './settingsSecretStringSchemasV1.js';

export {
  EncryptedStringV1Schema,
  EncryptedStringV2Schema,
  SecretStringV1Schema,
  type EncryptedStringV1,
  type EncryptedStringV2,
  type SealedSettingsSecretString,
  type SecretStringV1,
} from './settingsSecretStringSchemasV1.js';
export type SettingsSecretsKeySetV1 = Readonly<{
  writeKey: Uint8Array;
  readKeys: readonly Uint8Array[];
}>;
export type ResealSecretsDeepV1Result<T> = Readonly<{
  value: T;
  changed: boolean;
}>;

const SETTINGS_SECRETS_USAGE = 'Happy Settings Secrets';
const SETTINGS_SECRETS_PATH = ['settings', 'secrets', 'v1'] as const;

export function deriveSettingsSecretsKeyV1(masterSecret: Uint8Array): Uint8Array {
  return deriveKey(masterSecret, SETTINGS_SECRETS_USAGE, SETTINGS_SECRETS_PATH);
}

function byteArraysEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function deriveSettingsSecretsKeySetV1(material: AccountScopedCryptoMaterial): SettingsSecretsKeySetV1 {
  const canonicalSeed = resolveAccountContentSecretKey(material);
  const writeKey = deriveSettingsSecretsKeyV1(canonicalSeed);
  const readKeys: Uint8Array[] = [writeKey];

  if (material.type === 'legacy') {
    const legacyFallbackKey = deriveSettingsSecretsKeyV1(material.secret);
    if (!byteArraysEqual(legacyFallbackKey, writeKey)) {
      readKeys.push(legacyFallbackKey);
    }
  }

  return { writeKey, readKeys };
}

export function encryptSecretStringV1(
  value: string,
  key: Uint8Array,
  randomBytes: (length: number) => Uint8Array,
): EncryptedStringV1 {
  return { t: 'enc-v1', c: sealSecretString(value, key, randomBytes) };
}

function sealSecretString(value: string, key: Uint8Array, randomBytes: (length: number) => Uint8Array): string {
  if (key.length !== tweetnacl.secretbox.keyLength) {
    throw new Error(`Invalid secretbox key length: ${key.length}`);
  }
  const nonce = randomBytes(tweetnacl.secretbox.nonceLength);
  if (nonce.length !== tweetnacl.secretbox.nonceLength) {
    throw new Error(`Invalid nonce length: ${nonce.length}`);
  }
  const message = new TextEncoder().encode(value);
  const boxed = tweetnacl.secretbox(message, nonce, key);

  const combined = new Uint8Array(nonce.length + boxed.length);
  combined.set(nonce, 0);
  combined.set(boxed, nonce.length);
  return encodeBase64(combined, 'base64');
}

export function decryptSecretStringV1(enc: SealedSettingsSecretString, key: Uint8Array): string | null {
  return enc.t === 'enc-v1' ? openSecretString(enc.c, key) : null;
}

function openSecretString(ciphertext: string, key: Uint8Array): string | null {
  try {
    const combined = decodeBase64(ciphertext, 'base64');
    if (combined.length < tweetnacl.secretbox.nonceLength + 16) return null;
    const nonce = combined.slice(0, tweetnacl.secretbox.nonceLength);
    const boxed = combined.slice(tweetnacl.secretbox.nonceLength);
    const opened = tweetnacl.secretbox.open(boxed, nonce, key);
    if (!opened) return null;
    return new TextDecoder().decode(opened);
  } catch {
    return null;
  }
}

export function decryptSecretStringWithKeysV1(
  enc: SealedSettingsSecretString,
  keys: ReadonlyArray<Uint8Array | null | undefined>,
): string | null {
  for (const key of keys) {
    if (!key) continue;
    const opened = decryptSecretStringV1(enc, key);
    if (opened !== null) {
      return opened;
    }
  }
  return null;
}

export function decryptSecretValueV1(input: SecretStringV1 | null | undefined, key: Uint8Array | null): string | null {
  return decryptSecretValueWithKeysV1(input, key ? [key] : []);
}

export function decryptSecretValueWithKeysV1(
  input: SecretStringV1 | null | undefined,
  keys: ReadonlyArray<Uint8Array | null | undefined>,
): string | null {
  if (!input || input.encryptedValue?.t === 'enc-v2') return null;
  const plaintext = typeof input.value === 'string' ? input.value : null;
  if (plaintext !== null && plaintext.length > 0) return plaintext;
  if (!input.encryptedValue) return null;
  return decryptSecretStringWithKeysV1(input.encryptedValue, keys);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sealSecretsDeepV1<T>(
  input: T,
  key: Uint8Array | null,
  randomBytes: (length: number) => Uint8Array,
): T {
  if (!key) return input;

  if (Array.isArray(input)) {
    let out: any[] | null = null;
    for (let i = 0; i < input.length; i++) {
      const item = (input as any)[i];
      const sealed = sealSecretsDeepV1(item, key, randomBytes);
      if (out) {
        out[i] = sealed;
        continue;
      }
      if (sealed !== item) {
        out = new Array(input.length);
        for (let j = 0; j < i; j++) out[j] = (input as any)[j];
        out[i] = sealed;
      }
    }
    return (out ? out : input) as any;
  }

  if (!isPlainObject(input)) return input;

  if ((input as any)._isSecretValue === true) {
    const encryptedValue = input.encryptedValue;
    if (isPlainObject(encryptedValue) && encryptedValue.t === 'enc-v2') return input;
    const rawValue = typeof (input as any).value === 'string' ? String((input as any).value) : null;
    if (rawValue !== null && rawValue.length > 0) {
      const encryptedValue = encryptSecretStringV1(rawValue, key, randomBytes);
      const { value: _dropped, ...rest } = input as any;
      return { ...rest, encryptedValue } as any;
    }
    if (rawValue !== null) {
      const { value: _dropped, ...rest } = input as any;
      return rest as any;
    }
    return input as any;
  }

  let out: any = input;
  for (const [k, v] of Object.entries(input)) {
    const sealedChild = sealSecretsDeepV1(v, key, randomBytes);
    if (sealedChild !== v) {
      if (out === input) out = { ...(input as any) };
      out[k] = sealedChild;
    }
  }
  return out;
}

export function unsealSecretsDeepV1<T>(input: T, key: Uint8Array | null): T {
  return unsealSecretsDeepWithKeysV1(input, key ? [key] : []);
}

export function unsealSecretsDeepWithKeysV1<T>(
  input: T,
  keys: ReadonlyArray<Uint8Array | null | undefined>,
): T {
  if (keys.length === 0) return input;

  if (Array.isArray(input)) {
    let out: any[] | null = null;
    for (let i = 0; i < input.length; i++) {
      const item = (input as any)[i];
      const unsealed = unsealSecretsDeepWithKeysV1(item, keys);
      if (out) {
        out[i] = unsealed;
        continue;
      }
      if (unsealed !== item) {
        out = new Array(input.length);
        for (let j = 0; j < i; j++) out[j] = (input as any)[j];
        out[i] = unsealed;
      }
    }
    return (out ? out : input) as any;
  }

  if (!isPlainObject(input)) return input;

  if ((input as any)._isSecretValue === true) {
    if (isPlainObject(input.encryptedValue) && input.encryptedValue.t === 'enc-v2') return input;
    const hasPlain = typeof (input as any).value === 'string' && String((input as any).value).length > 0;
    if (hasPlain) {
      if ((input as any).encryptedValue === undefined) return input as any;
      const { encryptedValue: _dropped, ...rest } = input as any;
      return rest as any;
    }
    const encryptedValue = (input as any).encryptedValue;
    const parsed = EncryptedStringV1Schema.safeParse(encryptedValue);
    if (!parsed.success) return input as any;

    const opened = decryptSecretStringWithKeysV1(parsed.data, keys);
    if (opened === null) return input as any;
    const { encryptedValue: _dropped, ...rest } = input as any;
    return { ...rest, value: opened } as any;
  }

  let out: any = input;
  for (const [k, v] of Object.entries(input)) {
    const unsealedChild = unsealSecretsDeepWithKeysV1(v, keys);
    if (unsealedChild !== v) {
      if (out === input) out = { ...(input as any) };
      out[k] = unsealedChild;
    }
  }
  return out;
}

function replaceSettingsSecretStrings<T>(
  input: T,
  replace: (entry: Record<string, unknown>) => Record<string, unknown>,
): T {
  if (Array.isArray(input)) {
    let output: unknown[] | undefined;
    for (let index = 0; index < input.length; index += 1) {
      const current: unknown = input[index];
      const next = replaceSettingsSecretStrings(current, replace);
      if (next !== current) {
        output ??= input.slice();
        output[index] = next;
      }
    }
    return output ? output as T : input;
  }
  if (!isPlainObject(input)) return input;
  if (input._isSecretValue === true) return replace(input) as T;

  let output: Record<string, unknown> | undefined;
  for (const [key, current] of Object.entries(input)) {
    const next = replaceSettingsSecretStrings(current, replace);
    if (next !== current) {
      output ??= { ...input };
      Object.defineProperty(output, key, { value: next, enumerable: true, configurable: true, writable: true });
    }
  }
  return output ? output as T : input;
}

export function resealSecretsDeepV1<T>(
  input: T,
  params: Readonly<{
    readKeys: ReadonlyArray<Uint8Array | null | undefined>;
    writeKey: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
  }>,
): ResealSecretsDeepV1Result<T> {
  const value = replaceSettingsSecretStrings(input, entry => {
    const { value: plaintext, encryptedValue, ...rest } = entry;
    if (isPlainObject(encryptedValue) && encryptedValue.t === 'enc-v2') {
      return plaintext === undefined ? entry : { ...rest, encryptedValue };
    }
    if (typeof plaintext === 'string' && plaintext.length > 0) {
      return { ...rest, encryptedValue: encryptSecretStringV1(plaintext, params.writeKey, params.randomBytes) };
    }
    const parsed = EncryptedStringV1Schema.safeParse(encryptedValue);
    if (!parsed.success || decryptSecretStringV1(parsed.data, params.writeKey) !== null) return entry;
    const opened = decryptSecretStringWithKeysV1(parsed.data, params.readKeys);
    return opened === null ? entry : {
      ...entry, encryptedValue: encryptSecretStringV1(opened, params.writeKey, params.randomBytes),
    };
  });
  return { value, changed: value !== input };
}

type AccountSettingsSecretStringWrite = Readonly<{
  material: AccountScopedContentCryptoMaterial;
  randomBytes: (length: number) => Uint8Array;
  writePolicy: AdmittedAccountWritePolicy;
}>;

/** Writes one new secret through the same Account policy as the outer Settings record. */
export function encryptSecretStringForAccount(
  value: string,
  params: AccountSettingsSecretStringWrite,
): SealedSettingsSecretString {
  if (!params.writePolicy) throw new TypeError('An admitted Account-scoped write policy is required');
  if (params.writePolicy.writeRule === 'predecessor') {
    assertAccountScopedLegacyWriteMaterial(params.material);
    return encryptSecretStringV1(value, deriveSettingsSecretsKeySetV1(params.material).writeKey, params.randomBytes);
  }
  const key = resolveAccountScopedCipherKeyV2(params.material, 'settings_secret_string');
  return { t: 'enc-v2', c: sealSecretString(value, key, params.randomBytes) };
}

function openCurrentAccountSettingsSecret(input: SecretStringV1, readKey: () => Uint8Array): string | null {
  const parsed = EncryptedStringV2Schema.safeParse(input.encryptedValue);
  return parsed.success ? openSecretString(parsed.data.c, readKey()) : null;
}

/** Retain only the current nested Settings read authority. */
export function createCurrentAccountSettingsSecretReader(
  material: AccountScopedContentCryptoMaterial,
): (input: SecretStringV1) => string | null {
  const key = resolveAccountScopedCipherKeyV2(material, 'settings_secret_string');
  const readKey = () => key;
  return input => openCurrentAccountSettingsSecret(input, readKey);
}

/** A sealed slot stays sealed on any framing or authentication failure. */
export function decryptSecretValueForAccount(
  input: SecretStringV1,
  material: AccountScopedContentCryptoMaterial,
): string | null {
  if (input.encryptedValue === undefined) return input.value ?? null;
  if (input.encryptedValue.t === 'enc-v2') {
    return openCurrentAccountSettingsSecret(input, () => resolveAccountScopedCipherKeyV2(material, 'settings_secret_string'));
  }
  const parsed = EncryptedStringV1Schema.safeParse(input.encryptedValue);
  if (!parsed.success || material.type === 'contentRoot') return null;
  return decryptSecretStringWithKeysV1(parsed.data, deriveSettingsSecretsKeySetV1(material).readKeys);
}

/** Opens nested Settings secrets for an explicitly admitted conversion to Plain. */
export function unsealAccountSettingsSecrets<T>(input: T, params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  history?: RecoverySelectedResealHistory | null;
}>): T {
  let previousKeys: readonly Uint8Array[] | undefined;
  let previousV2Keys: readonly Uint8Array[] | undefined;
  return replaceSettingsSecretStrings(input, entry => {
    const parsed = SecretStringV1Schema.safeParse(entry);
    if (!parsed.success || parsed.data.encryptedValue === undefined) return entry;
    const encrypted = parsed.data.encryptedValue;
    let opened = decryptSecretValueForAccount(parsed.data, params.material);
    if (opened === null && params.history) {
      if (encrypted.t === 'enc-v2') {
        previousV2Keys ??= params.history.predecessorContentRoots
          .map(root => deriveAccountScopedCipherKeyV2(root, 'settings_secret_string'));
        for (const key of previousV2Keys) {
          opened = openSecretString(encrypted.c, key);
          if (opened !== null) break;
        }
      } else {
        previousKeys ??= [deriveSettingsSecretsKeyV1(params.history.legacyContentKey),
          ...(params.history.legacySecretboxKey ? [deriveSettingsSecretsKeyV1(params.history.legacySecretboxKey)] : [])];
        opened = decryptSecretStringWithKeysV1(encrypted, previousKeys);
      }
    }
    if (opened === null) return entry;
    const { encryptedValue: _removed, ...rest } = entry;
    return { ...rest, value: opened };
  });
}

type AccountSettingsSecretsReseal = AccountSettingsSecretStringWrite & Readonly<{
  localReadKeys?: readonly (Uint8Array | null | undefined)[];
  history?: RecoverySelectedResealHistory;
}>;

function resealSettingsSecretRows<T>(input: T, params: AccountSettingsSecretsReseal): Readonly<{ value: T; unreadable: readonly Readonly<Record<string, unknown>>[] }> {
  let currentKey: Uint8Array | undefined;
  let previousKeys: readonly (Uint8Array | null | undefined)[] | undefined;
  let previousV2Keys: readonly Uint8Array[] | undefined;
  const unreadable: Record<string, unknown>[] = [];
  const readCurrentKey = () => currentKey ??= resolveAccountScopedCipherKeyV2(params.material, 'settings_secret_string');
  const value = replaceSettingsSecretStrings(input, entry => {
    const { value: plaintext, encryptedValue, ...rest } = entry;
    if (encryptedValue === undefined) {
      if (typeof plaintext !== 'string' || plaintext.length === 0) return entry;
      return { ...rest, encryptedValue: { t: 'enc-v2', c: sealSecretString(plaintext, readCurrentKey(), params.randomBytes) } };
    }
    if (isPlainObject(encryptedValue) && encryptedValue.t === 'enc-v2') {
      const parsed = EncryptedStringV2Schema.safeParse(encryptedValue);
      if (!parsed.success) {
        unreadable.push(entry);
        return entry;
      }
      if (openSecretString(parsed.data.c, readCurrentKey()) !== null) return entry;
      previousV2Keys ??= params.history?.predecessorContentRoots
        .map(root => deriveAccountScopedCipherKeyV2(root, 'settings_secret_string')) ?? [];
      for (const key of previousV2Keys) {
        const opened = openSecretString(parsed.data.c, key);
        if (opened !== null) {
          return { ...rest, encryptedValue: { t: 'enc-v2', c: sealSecretString(opened, readCurrentKey(), params.randomBytes) } };
        }
      }
      unreadable.push(entry);
      return entry;
    }
    const parsed = EncryptedStringV1Schema.safeParse(encryptedValue);
    if (parsed.success) {
      previousKeys ??= [
        ...(params.localReadKeys ?? []),
        params.history && deriveSettingsSecretsKeyV1(params.history.legacyContentKey),
        params.history?.legacySecretboxKey && deriveSettingsSecretsKeyV1(params.history.legacySecretboxKey),
        ...(params.material.type === 'contentRoot' ? [] : deriveSettingsSecretsKeySetV1(params.material).readKeys),
      ];
    }
    const opened = parsed.success && previousKeys ? decryptSecretStringWithKeysV1(parsed.data, previousKeys) : null;
    if (opened === null) {
      unreadable.push(entry);
      return entry;
    }
    return { ...rest, encryptedValue: { t: 'enc-v2', c: sealSecretString(opened, readCurrentKey(), params.randomBytes) } };
  });
  return { value, unreadable };
}

/** Prepares a selected Settings document for its owner's CAS, retaining unreadable rows intact. */
export function resealAccountSettingsSecrets<T>(
  input: T,
  params: AccountSettingsSecretsReseal,
): ResealSecretsDeepV1Result<T> & Readonly<{ complete: boolean }> {
  if (params.writePolicy.writeRule !== 'current') return { value: input, changed: false, complete: false };
  const { value, unreadable } = resealSettingsSecretRows(input, params);
  return unreadable.length === 0 ? { value, changed: value !== input, complete: true } : { value: input, changed: false, complete: false };
}

/**
 * An ordinary Settings write under the current rule. A sealed secret that can't be opened must not hold up every other
 * change, so one that was already in the stored document stays there, in the same place with the same bytes. A new or
 * changed one that can't be opened still refuses the write: null.
 */
export function resealAccountSettingsSecretsForWrite<T>(input: T, stored: unknown, params: AccountSettingsSecretsReseal): T | null {
  if (params.writePolicy.writeRule !== 'current') return null;
  const { value, unreadable } = resealSettingsSecretRows(input, params);
  if (unreadable.length === 0) return value;
  const places = readSettingsSecretPlaces(input);
  const storedPlaces = readSettingsSecretPlaces(stored);
  const retained = new Set([...places].flatMap(([place, row]) =>
    row && sameStrictJsonValue(storedPlaces.get(place), row) ? [row] : []));
  return unreadable.every(row => retained.delete(row)) ? value : null;
}

/** Where each secret sits. A list entry is known by its id, so removing its neighbour doesn't move it. */
function readSettingsSecretPlaces(document: unknown): ReadonlyMap<string, Readonly<Record<string, unknown>> | null> {
  const places = new Map<string, Readonly<Record<string, unknown>> | null>();
  const visit = (value: unknown, path: readonly (string | number)[]): void => {
    if (Array.isArray(value)) {
      value.forEach((item: unknown, index) => visit(item, [...path, isPlainObject(item) && typeof item.id === 'string' ? `id:${item.id}` : index]));
    } else if (isPlainObject(value)) {
      if (value._isSecretValue === true) {
        const key = JSON.stringify(path);
        places.set(key, places.has(key) ? null : value);
      } else {
        for (const [key, item] of Object.entries(value)) visit(item, [...path, key]);
      }
    }
  };
  visit(document, []);
  return places;
}
