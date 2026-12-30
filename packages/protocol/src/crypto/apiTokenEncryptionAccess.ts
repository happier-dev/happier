import tweetnacl from 'tweetnacl';

import type { AccountEncryptionCurrentnessResponse } from '../account/encryptionMode.js';
import {
  AccountApiTokenCredentialV1Schema,
  AccountApiTokenEncryptionAccessV1Schema,
  AccountApiTokenEncryptionAccessV2Schema,
  AccountApiTokensCreateActionInputV1Schema,
  type AccountApiTokenEncryptionAccessV1,
  type AccountApiTokenEncryptionAccessV2,
} from '../auth/accountApiTokens.js';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from './accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { deriveEd25519KeyPair } from './ed25519.js';
import { deriveAccountXWingSeedV1, deriveKey } from './keyDerivation.js';
import { createXWingDraft11Recipient } from './xWingDraft11.js';

/** A full-access token can carry the content root once the Account has a recipient for current Session keys. */
export function issuesApiTokenContentRoot(params: Readonly<{
  currentness: AccountEncryptionCurrentnessResponse;
}>): boolean {
  return params.currentness.signedXWingRecipient !== undefined || admitAccountWritePolicy({
    mode: 'e2ee',
    accountScopedWriteV2At: params.currentness.accountScopedWriteV2At ?? null,
  }).writeRule === 'current';
}

export type ApiTokenEncryptionAccessContextV1 = Readonly<{
  serverIdentityId: string;
  accountId: string;
  tokenId: string;
  contentPublicKey: string;
}>;

export type ApiTokenEncryptionAccessContextV2 = ApiTokenEncryptionAccessContextV1 & Readonly<{
  accountXWingPublicKey: string;
}>;

function deriveWrappingKey(context: ApiTokenEncryptionAccessContextV1, wrappingSecret: Uint8Array, xWingPublicKey?: string): Uint8Array {
  const fields = AccountApiTokenCredentialV1Schema.shape;
  if (
    !fields.serverIdentityId.safeParse(context.serverIdentityId).success
    || !fields.accountId.safeParse(context.accountId).success
    || !fields.contentPublicKey.safeParse(context.contentPublicKey).success
    || !AccountApiTokensCreateActionInputV1Schema.shape.tokenId.safeParse(context.tokenId).success
    || (xWingPublicKey !== undefined
      && !AccountApiTokenEncryptionAccessV2Schema.shape.accountXWingPublicKey.safeParse(xWingPublicKey).success)
    || !(wrappingSecret instanceof Uint8Array)
    || wrappingSecret.length !== 32
  ) {
    throw new Error('Invalid API token encryption context or wrapping secret');
  }
  const bindings = [context.serverIdentityId, context.accountId, context.tokenId, context.contentPublicKey];
  return deriveKey(wrappingSecret, 'Happier API token content wrap', xWingPublicKey === undefined
    ? ['v1', ...bindings]
    : ['v2', ...bindings, xWingPublicKey]);
}

/** Restricted Embed uses a token-specific recipient for individually shared Session keys. */
export async function createApiTokenEmbedSessionRecipientV1(wrappingSecret: Uint8Array) {
  const seed = deriveKey(wrappingSecret, 'Happier Embed Session Recipient', ['v1']);
  try {
    const recipient = await createXWingDraft11Recipient(seed);
    try { return { publicKey: recipient.publicKey, secretKey: new Uint8Array(recipient.secretKey) }; }
    finally { recipient.secretKey.fill(0); }
  } finally { seed.fill(0); }
}

/** A limited token signs its calls with this pair. Home never receives the secret it derives from. */
export function deriveApiTokenProofKeyPairV1(wrappingSecret: Uint8Array): ReturnType<typeof deriveEd25519KeyPair> {
  const seed = deriveKey(wrappingSecret, 'Happier Limited API Token Proof', ['v1']);
  try { return deriveEd25519KeyPair(seed); } finally { seed.fill(0); }
}

function validateContentPrivateKey(contentPrivateKey: Uint8Array, contentPublicKey: string): Uint8Array {
  // Account material admission remains the sole private/public pair validator.
  const validated = createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material: { type: 'dataKey', machineKey: contentPrivateKey },
    dataKeyPublicKey: decodeBase64(contentPublicKey, 'base64'),
  });
  try { return new Uint8Array(contentPrivateKey); }
  finally {
    if (validated.material.type === 'dataKey') validated.material.machineKey.fill(0);
    else validated.material.secret.fill(0);
  }
}

function sealMaterial(
  material: Uint8Array,
  key: Uint8Array,
  randomBytes: (length: number) => Uint8Array,
): string {
  const nonce = randomBytes(tweetnacl.secretbox.nonceLength);
  if (!(nonce instanceof Uint8Array) || nonce.length !== tweetnacl.secretbox.nonceLength) {
    throw new Error('Invalid API token wrapping nonce');
  }
  const boxed = tweetnacl.secretbox(material, nonce, key);
  const bytes = new Uint8Array(nonce.length + boxed.length);
  bytes.set(nonce);
  bytes.set(boxed, nonce.length);
  return encodeBase64(bytes, 'base64url');
}

function openMaterial(encoded: string, key: Uint8Array): Uint8Array | null {
  const bytes = decodeBase64(encoded, 'base64url');
  const nonce = bytes.subarray(0, tweetnacl.secretbox.nonceLength);
  return tweetnacl.secretbox.open(bytes.subarray(nonce.length), nonce, key);
}

/** Wraps only Account content material. The caller owns E2EE mode/currentness admission. */
export function wrapApiTokenEncryptionAccessV1(params: Readonly<{
  context: ApiTokenEncryptionAccessContextV1;
  wrappingSecret: Uint8Array;
  contentPrivateKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): AccountApiTokenEncryptionAccessV1 {
  const context = { ...params.context };
  const key = deriveWrappingKey(context, params.wrappingSecret);
  let privateKey: Uint8Array | undefined;
  try {
    privateKey = validateContentPrivateKey(params.contentPrivateKey, context.contentPublicKey);
    return {
      v: 1,
      serverIdentityId: context.serverIdentityId,
      contentPublicKey: context.contentPublicKey,
      wrappedContentPrivateKey: sealMaterial(privateKey, key, params.randomBytes),
    };
  } finally {
    key.fill(0);
    privateKey?.fill(0);
  }
}

/** Context must come from local pins, never from the retrieved wrapping record. */
export function openApiTokenEncryptionAccessV1(params: Readonly<{
  context: ApiTokenEncryptionAccessContextV1;
  wrappingSecret: Uint8Array;
  encryptionAccess: unknown;
}>): Uint8Array | null {
  let key: Uint8Array | undefined;
  let opened: Uint8Array | null = null;
  try {
    const record = AccountApiTokenEncryptionAccessV1Schema.safeParse(params.encryptionAccess);
    if (!record.success) return null;
    const context = params.context;
    if (
      record.data.serverIdentityId !== context.serverIdentityId
      || record.data.contentPublicKey !== context.contentPublicKey
    ) return null;
    key = deriveWrappingKey(context, params.wrappingSecret);
    opened = openMaterial(record.data.wrappedContentPrivateKey, key);
    if (!opened || opened.length !== 32) return null;
    return validateContentPrivateKey(opened, context.contentPublicKey);
  } catch {
    return null;
  } finally { key?.fill(0); opened?.fill(0); }
}

async function validateContentRoot(contentRoot: Uint8Array, accountXWingPublicKey: string): Promise<void> {
  const seed = deriveAccountXWingSeedV1(contentRoot);
  try {
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      if (encodeBase64(recipient.publicKey, 'base64url') !== accountXWingPublicKey) {
        throw new Error('API token content root does not match the Account X-Wing key');
      }
    } finally { recipient.secretKey.fill(0); }
  } finally { seed.fill(0); }
}

export async function wrapApiTokenEncryptionAccessV2(params: Readonly<{
  context: ApiTokenEncryptionAccessContextV2;
  wrappingSecret: Uint8Array;
  contentPrivateKey: Uint8Array;
  contentRoot: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<AccountApiTokenEncryptionAccessV2> {
  const { serverIdentityId, contentPublicKey, accountXWingPublicKey, ...identity } = params.context;
  const key = deriveWrappingKey({ serverIdentityId, contentPublicKey, ...identity }, params.wrappingSecret, accountXWingPublicKey);
  let privateKey: Uint8Array | undefined;
  const material = new Uint8Array(64);
  try {
    privateKey = validateContentPrivateKey(params.contentPrivateKey, contentPublicKey);
    if (params.contentRoot.length !== 32) throw new Error('Invalid API token content root length');
    material.set(privateKey);
    material.set(params.contentRoot, 32);
    await validateContentRoot(material.subarray(32), accountXWingPublicKey);
    return {
      v: 2,
      serverIdentityId,
      contentPublicKey,
      accountXWingPublicKey,
      wrappedContentMaterial: sealMaterial(material, key, params.randomBytes),
    };
  } finally {
    key.fill(0);
    material.fill(0);
    privateKey?.fill(0);
  }
}

/** Both public pins come from Account admission before reading the wrapper. */
export async function openApiTokenEncryptionAccessV2(params: Readonly<{
  context: ApiTokenEncryptionAccessContextV2;
  wrappingSecret: Uint8Array;
  encryptionAccess: unknown;
}>): Promise<{ contentPrivateKey: Uint8Array; contentRoot: Uint8Array } | null> {
  let key: Uint8Array | undefined;
  let opened: Uint8Array | null = null;
  let privateKey: Uint8Array | undefined;
  try {
    const record = AccountApiTokenEncryptionAccessV2Schema.safeParse(params.encryptionAccess);
    if (!record.success) return null;
    const context = params.context;
    if (
      record.data.serverIdentityId !== context.serverIdentityId
      || record.data.contentPublicKey !== context.contentPublicKey
      || record.data.accountXWingPublicKey !== context.accountXWingPublicKey
    ) return null;
    key = deriveWrappingKey(context, params.wrappingSecret, context.accountXWingPublicKey);
    opened = openMaterial(record.data.wrappedContentMaterial, key);
    if (!opened || opened.length !== 64) return null;
    const root = opened.subarray(32);
    await validateContentRoot(root, context.accountXWingPublicKey);
    privateKey = validateContentPrivateKey(opened.subarray(0, 32), context.contentPublicKey);
    return { contentPrivateKey: privateKey, contentRoot: new Uint8Array(root) };
  } catch {
    privateKey?.fill(0);
    return null;
  } finally { key?.fill(0); opened?.fill(0); }
}
