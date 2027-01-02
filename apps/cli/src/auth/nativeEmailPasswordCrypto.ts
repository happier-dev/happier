import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import sodiumModule from './passwordSodium.cjs';

import { PasswordEnvelopeKdfV1Schema, PasswordWrappedRecoverySecretV1Schema, PasswordWrappedRecoverySecretV2Schema, PASSWORD_ENVELOPE_KDF_SALT_BYTES_V1, PASSWORD_ENVELOPE_NONCE_BYTES_V1, PASSWORD_ENVELOPE_WRITER_PROFILE_V1, acceptPasswordTextV1, createPasswordEnvelopeAadV1, createPasswordEnvelopeAadV2, decodePasswordCredentialFieldV1, encodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { deriveAccountSigningSeedV2, derivePasswordEnvelopeAuthKeyV1, derivePasswordEnvelopeWrapKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import type { PasswordSignInKeyMaterialV1, PasswordWrappedRecoverySecretV2 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import type { PasswordEnvelopeKdfV1, PasswordWrappedRecoverySecretV1 } from '@happier-dev/protocol';

import { openAes256GcmBytes, sealAes256GcmBytes } from '@happier-dev/transfers/node';
import { encodeBase64 } from '@/api/encryption';
import { deriveKey } from '@/utils/deriveKey';

type PasswordSodium = Readonly<{
  ready: Promise<unknown>;
  libsodium: { useBackupModule: () => never };
  crypto_pwhash_ALG_ARGON2ID13: number;
  crypto_pwhash: (
    length: number,
    password: Uint8Array,
    salt: Uint8Array,
    opsLimit: number,
    memLimitBytes: number,
    algorithm: number,
  ) => Uint8Array;
}>;

async function loadPasswordSodium(): Promise<PasswordSodium> {
  if (
    !sodiumModule
    || typeof sodiumModule !== 'object'
    || !('ready' in sodiumModule)
    || !(sodiumModule.ready instanceof Promise)
    || !('libsodium' in sodiumModule)
    || !sodiumModule.libsodium
    || typeof sodiumModule.libsodium !== 'object'
    || !('useBackupModule' in sodiumModule.libsodium)
    || typeof sodiumModule.libsodium.useBackupModule !== 'function'
  ) {
    throw new Error('password_kdf_unavailable');
  }
  sodiumModule.libsodium.useBackupModule = () => {
    throw new Error('password_kdf_unavailable');
  };
  await sodiumModule.ready;
  if (
    !('crypto_pwhash' in sodiumModule)
    || typeof sodiumModule.crypto_pwhash !== 'function'
    || !('crypto_pwhash_ALG_ARGON2ID13' in sodiumModule)
    || sodiumModule.crypto_pwhash_ALG_ARGON2ID13 !== 2
  ) {
    throw new Error('password_kdf_unavailable');
  }
  return sodiumModule as PasswordSodium;
}

function abortError(): Error {
  const error = new Error('Password authentication cancelled');
  error.name = 'AbortError';
  return error;
}

function assertCurrent(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export async function deriveNativeEmailPasswordKeys(input: Readonly<{
  password: string;
  kdf: PasswordEnvelopeKdfV1;
  signal?: AbortSignal;
}>): Promise<Readonly<{ wrapKey: Uint8Array; authKey: Uint8Array }>> {
  const kdf = PasswordEnvelopeKdfV1Schema.parse(input.kdf);
  const accepted = acceptPasswordTextV1(input.password);
  if (!accepted.accepted) throw new Error('password_text_rejected');
  let root: Uint8Array | undefined;
  let wrapKey: Uint8Array | undefined;
  let authKey: Uint8Array | undefined;
  try {
    assertCurrent(input.signal);
    const sodium = await loadPasswordSodium();
    assertCurrent(input.signal);
    root = sodium.crypto_pwhash(
      kdf.outputBytes,
      accepted.utf8,
      decodePasswordCredentialFieldV1(kdf.salt),
      kdf.opsLimit,
      kdf.memLimitBytes,
      sodium.crypto_pwhash_ALG_ARGON2ID13,
    );
    assertCurrent(input.signal);
    wrapKey = await derivePasswordEnvelopeWrapKeyV1(root, deriveKey);
    authKey = await derivePasswordEnvelopeAuthKeyV1(root, deriveKey);
    return { wrapKey, authKey };
  } catch (error) {
    wrapKey?.fill(0);
    authKey?.fill(0);
    throw error;
  } finally {
    accepted.utf8.fill(0);
    root?.fill(0);
  }
}

function createPasswordKdf(): PasswordEnvelopeKdfV1 {
  return {
    ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
    salt: encodePasswordCredentialFieldV1(randomBytes(PASSWORD_ENVELOPE_KDF_SALT_BYTES_V1)),
  };
}

export async function deriveNativeEmailPasswordAuthenticationKey(
  input: Parameters<typeof deriveNativeEmailPasswordKeys>[0],
): Promise<string> {
  const keys = await deriveNativeEmailPasswordKeys(input);
  try {
    assertCurrent(input.signal);
    return encodePasswordCredentialFieldV1(keys.authKey);
  } finally {
    keys.authKey.fill(0);
    keys.wrapKey.fill(0);
  }
}

export async function prepareNativeEmailPasswordSignInKey(
  password: string, signal?: AbortSignal,
): Promise<PasswordSignInKeyMaterialV1> {
  const kdf = createPasswordKdf();
  return { kdf, authKey: await deriveNativeEmailPasswordAuthenticationKey({ password, kdf, ...(signal ? { signal } : {}) }) };
}

export function openNativeEmailPasswordEnvelope(
  envelopeInput: unknown,
  wrapKey: Uint8Array,
): Uint8Array {
  let secret: Uint8Array | undefined;
  try {
    const envelope = PasswordWrappedRecoverySecretV1Schema.parse(envelopeInput);
    secret = openAes256GcmBytes({
      key: wrapKey,
      nonce: decodePasswordCredentialFieldV1(envelope.cipher.nonce),
      aad: createPasswordEnvelopeAadV1(envelope),
      ciphertext: decodePasswordCredentialFieldV1(envelope.cipher.ciphertext),
    });
    if (
      secret.byteLength !== 32
      || encodePasswordCredentialFieldV1(tweetnacl.sign.keyPair.fromSeed(secret).publicKey)
        !== envelope.accountSigningPublicKey
    ) {
      throw new Error('password_authentication_failed');
    }
    return secret;
  } catch {
    secret?.fill(0);
    throw new Error('password_authentication_failed');
  }
}

/** The rotated envelope binds the unchanged locator to the current PQ verifier. */
export async function openRotatedNativeEmailPasswordEnvelope(
  envelope: PasswordWrappedRecoverySecretV2,
  wrapKey: Uint8Array,
): Promise<Uint8Array> {
  const secret = openAes256GcmBytes({
    key: wrapKey,
    nonce: decodePasswordCredentialFieldV1(envelope.cipher.nonce),
    aad: createPasswordEnvelopeAadV2(envelope),
    ciphertext: decodePasswordCredentialFieldV1(envelope.cipher.ciphertext),
  });
  const seed = deriveAccountSigningSeedV2(secret);
  try {
    if (encodePasswordCredentialFieldV1(await deriveAccountMlDsa65PublicKey(seed)) !== envelope.mlDsa65Pk) {
      throw new Error('password_authentication_failed');
    }
    return secret;
  } catch (error) {
    secret.fill(0);
    throw error;
  } finally {
    seed.fill(0);
  }
}

export function passwordEnvelopeKdfsEqual(
  left: PasswordEnvelopeKdfV1,
  right: PasswordEnvelopeKdfV1,
): boolean {
  return left.algorithm === right.algorithm
    && left.salt === right.salt
    && left.opsLimit === right.opsLimit
    && left.memLimitBytes === right.memLimitBytes
    && left.outputBytes === right.outputBytes;
}

type NativePasswordInput = Readonly<{ password: string; secret: Uint8Array; signal?: AbortSignal }>;
type RotatedPasswordScope = Readonly<{ accountId: string; homeId: string; locator: Uint8Array }>;
type InitialNativePasswordCredential = Readonly<{
  authKey: string;
  envelope: PasswordWrappedRecoverySecretV1;
  contentPublicKey: string;
  contentPublicKeySig: string;
}>;
type RotatedNativePasswordCredential = Readonly<{ authKey: string; envelope: PasswordWrappedRecoverySecretV2 }>;

export function prepareNativeEmailPasswordCredential(input: NativePasswordInput): Promise<InitialNativePasswordCredential>;
export function prepareNativeEmailPasswordCredential(
  input: NativePasswordInput,
  rotation: RotatedPasswordScope | undefined,
): Promise<InitialNativePasswordCredential | RotatedNativePasswordCredential>;
export async function prepareNativeEmailPasswordCredential(
  input: NativePasswordInput,
  rotation?: RotatedPasswordScope,
): Promise<InitialNativePasswordCredential | RotatedNativePasswordCredential> {
  if (input.secret.byteLength !== 32) throw new Error('password_envelope_secret_invalid');
  const kdf = createPasswordKdf();
  const keys = await deriveNativeEmailPasswordKeys({
    password: input.password,
    kdf,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const nonce = new Uint8Array(randomBytes(PASSWORD_ENVELOPE_NONCE_BYTES_V1));
  const cipher = { algorithm: 'aes256gcm' as const, nonce: encodePasswordCredentialFieldV1(nonce) };
  try {
    assertCurrent(input.signal);
    const authKey = encodePasswordCredentialFieldV1(keys.authKey);
    if (rotation) {
      const seed = deriveAccountSigningSeedV2(input.secret);
      try {
        const header = {
          v: 2 as const, homeId: rotation.homeId, accountId: rotation.accountId,
          accountSigningPublicKey: encodePasswordCredentialFieldV1(rotation.locator),
          mlDsa65Pk: encodePasswordCredentialFieldV1(await deriveAccountMlDsa65PublicKey(seed)), kdf, cipher,
        };
        assertCurrent(input.signal);
        const ciphertext = sealAes256GcmBytes({
          key: keys.wrapKey, nonce, aad: createPasswordEnvelopeAadV2(header), plaintext: input.secret,
        });
        const envelope = PasswordWrappedRecoverySecretV2Schema.parse({
          ...header, cipher: { ...cipher, ciphertext: encodePasswordCredentialFieldV1(ciphertext) },
        });
        return { authKey, envelope };
      } finally {
        seed.fill(0);
      }
    }
    return prepareInitialNativePasswordCredential({ ...input, authKey, wrapKey: keys.wrapKey, kdf, nonce, cipher });
  } finally {
    keys.authKey.fill(0);
    keys.wrapKey.fill(0);
    nonce.fill(0);
  }
}

function prepareInitialNativePasswordCredential(input: NativePasswordInput & Readonly<{
  authKey: string;
  wrapKey: Uint8Array;
  kdf: PasswordEnvelopeKdfV1;
  nonce: Uint8Array;
  cipher: { algorithm: 'aes256gcm'; nonce: string };
}>): InitialNativePasswordCredential {
  const signingKeyPair = tweetnacl.sign.keyPair.fromSeed(input.secret);
  const contentPrivateKey = deriveAccountMachineKeyFromRecoverySecret(input.secret);
  try {
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey;
    const header = {
      v: 1 as const,
      accountSigningPublicKey: encodePasswordCredentialFieldV1(signingKeyPair.publicKey),
      kdf: input.kdf,
      cipher: input.cipher,
    };
    const ciphertext = sealAes256GcmBytes({
      key: input.wrapKey,
      nonce: input.nonce,
      aad: createPasswordEnvelopeAadV1(header),
      plaintext: input.secret,
    });
    const envelope = PasswordWrappedRecoverySecretV1Schema.parse({
      ...header,
      cipher: {
        ...header.cipher,
        ciphertext: encodePasswordCredentialFieldV1(ciphertext),
      },
    });
    const contentPublicKeySig = signAccountContentKeyBindingV1({
      accountSigningSecretKey: signingKeyPair.secretKey,
      contentPublicKey,
    });
    assertCurrent(input.signal);
    return {
      authKey: input.authKey,
      envelope,
      // The Home reads both keys of the binding as standard base64, not as password credential fields.
      contentPublicKey: encodeBase64(contentPublicKey),
      contentPublicKeySig: encodeBase64(contentPublicKeySig),
    };
  } finally {
    signingKeyPair.secretKey.fill(0);
    contentPrivateKey.fill(0);
  }
}
