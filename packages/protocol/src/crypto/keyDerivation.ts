import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';

import type { AccountScopedBlobKind } from './accountScopedCipherEnvelope.js';

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function hmacSha512(key: Uint8Array, data: Uint8Array): Uint8Array {
  return hmac(sha512, key, data);
}

type KeyTreeState = Readonly<{ key: Uint8Array; chainCode: Uint8Array }>;

function deriveSecretKeyTreeRoot(seed: Uint8Array, usage: string): KeyTreeState {
  const I = hmacSha512(encodeUtf8(`${usage} Master Seed`), seed);
  return { key: I.slice(0, 32), chainCode: I.slice(32) };
}

function deriveSecretKeyTreeChild(chainCode: Uint8Array, index: string): KeyTreeState {
  const indexBytes = encodeUtf8(index);
  const data = new Uint8Array(1 + indexBytes.length);
  data[0] = 0;
  data.set(indexBytes, 1);
  const I = hmacSha512(chainCode, data);
  return { key: I.slice(0, 32), chainCode: I.slice(32) };
}

export function deriveKey(master: Uint8Array, usage: string, path: readonly string[]): Uint8Array {
  let state = deriveSecretKeyTreeRoot(master, usage);
  for (const index of path) {
    state = deriveSecretKeyTreeChild(state.chainCode, index);
  }
  return state.key;
}

export const ACCOUNT_SIGNING_KEY_USAGE_V2 = 'Happier Account Signing';

const encryptedDataKeyPurposes = [
  'session',
  'machine',
  'machine-installation-key-binding',
  'artifact',
  'artifact-provenance',
  'discussion',
  'task',
  'saved-secret',
  'private-label',
  'machine-preset',
  'workflow-run',
  'collection',
  'account-notice',
  'transfer-key',
] as const;

export type EncryptedDataKeyPurpose = typeof encryptedDataKeyPurposes[number];

/** Purpose for Account notices and encrypted push content; readers derive the same purpose key. */
export const ACCOUNT_NOTICE_DATA_KEY_PURPOSE = 'account-notice' satisfies EncryptedDataKeyPurpose;

export function isEncryptedDataKeyPurpose(value: unknown): value is EncryptedDataKeyPurpose {
  return encryptedDataKeyPurposes.some(purpose => purpose === value);
}

export type AccountScopedCipherKindV2 =
  | AccountScopedBlobKind
  | 'raw_kv'
  | 'settings_secret_string';

function requireKeyBytes(key: Uint8Array): void {
  if (key.byteLength !== 32) throw new RangeError('Expected a 32-byte key');
}

export function deriveAccountContentRootV2(recoverySecret: Uint8Array): Uint8Array {
  requireKeyBytes(recoverySecret);
  return deriveKey(recoverySecret, 'Happier Content Root', ['v2']);
}

export function deriveAccountSigningSeedV2(recoverySecret: Uint8Array): Uint8Array {
  requireKeyBytes(recoverySecret);
  return deriveKey(recoverySecret, ACCOUNT_SIGNING_KEY_USAGE_V2, ['v2']);
}

function deriveContentRootChild(contentRoot: Uint8Array, label: string): Uint8Array {
  requireKeyBytes(contentRoot);
  return hmacSha512(contentRoot, encodeUtf8(label)).slice(0, 32);
}

export function deriveDataKeySelfWrappingKeyV1(
  contentRoot: Uint8Array,
  purpose: EncryptedDataKeyPurpose,
): Uint8Array {
  return deriveContentRootChild(contentRoot, `happier:dek-self:v1:${purpose}`);
}

export function deriveAccountXWingSeedV1(contentRoot: Uint8Array): Uint8Array {
  return deriveContentRootChild(contentRoot, 'happier:xwing:account:v1');
}

/** The key the person's app proves a remote assistant consent with; see `remoteAssistantConsentProof`. */
export function deriveRemoteAssistantConsentKeyV1(contentRoot: Uint8Array): Uint8Array {
  return deriveContentRootChild(contentRoot, 'happier:remote_assistant_consent:v1');
}

export function deriveAccountScopedCipherKeyV2(
  contentRoot: Uint8Array,
  kind: AccountScopedCipherKindV2,
): Uint8Array {
  return deriveContentRootChild(contentRoot, `happier:account_scoped_v2:${kind}`);
}
