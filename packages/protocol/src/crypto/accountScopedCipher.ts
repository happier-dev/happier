import { ecb } from '@noble/ciphers/aes.js';
import tweetnacl from 'tweetnacl';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';

import {
  ACCOUNT_SCOPED_BLOB_V1_MAGIC,
  ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES,
  ACCOUNT_SCOPED_BLOB_V2_PREFIX,
  ACCOUNT_SCOPED_BLOB_V2_MAGIC,
  ACCOUNT_SCOPED_RAW_KV_KIND_BYTE,
  ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES,
  ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES,
  getAccountScopedBlobKindByte,
  matchesAccountScopedBlobV1KindByte,
  readAccountScopedCiphertextKindByte,
  type AccountScopedBlobKind,
} from './accountScopedCipherEnvelope.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { computeCanonicalDomainSeparatedDigest, encodeCanonicalLengthDelimited } from './canonicalDigest.js';
import { createCanonicalJsonSigningInput } from './canonicalJson.js';
import { deriveAccountScopedCipherKeyV2, deriveKey, type AccountScopedCipherKindV2 } from './keyDerivation.js';
import { parseSerializedJsonValue } from './serializedJsonValue.js';
import { createRecoverySelectedResealHistoryReader,
  type RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';

export {
  getAccountScopedBlobCiphertextBase64LengthV1,
  getAccountScopedBlobCiphertextLengthV2,
  isAccountScopedBlobCiphertextForKind,
  readAccountScopedCiphertextKindByte,
} from './accountScopedCipherEnvelope.js';
export type { AccountScopedBlobKind } from './accountScopedCipherEnvelope.js';

export type AccountScopedCryptoMaterial = Readonly<{ contentRoot?: Uint8Array }> & (
  | Readonly<{ type: 'legacy'; secret: Uint8Array; legacyContentKey?: Uint8Array }>
  | Readonly<{ type: 'dataKey'; machineKey: Uint8Array; predecessorReadOnly?: true }>
);

export type AccountScopedContentCryptoMaterial = AccountScopedCryptoMaterial
  | Readonly<{ type: 'contentRoot'; contentRoot: Uint8Array }>;

type AccountScopedPredecessorSnapshotV1 = Readonly<{
  accountEncryptionMode: 'e2ee';
  material: AccountScopedCryptoMaterial;
  contentPublicKeyFingerprint: string;
}>;

type AccountScopedRootOnlySnapshotV1 = Readonly<{
  accountEncryptionMode: 'e2ee';
  material: Extract<AccountScopedContentCryptoMaterial, { type: 'contentRoot' }>;
  contentPublicKeyFingerprint: null;
}>;

export type AccountScopedCryptoMaterialSnapshotV1 = AccountScopedPredecessorSnapshotV1 | AccountScopedRootOnlySnapshotV1;

export type AccountScopedCiphertextFormat = 'account_scoped_v1' | 'account_scoped_v2' | 'legacy_secretbox';

export type AccountScopedWritePolicy = Readonly<{ accountScopedWriteV2At?: number | null }>;

export function usesAccountScopedV2Writes(policy: AccountScopedWritePolicy): boolean {
  const at = policy.accountScopedWriteV2At;
  if (at === undefined || at === null) return false;
  if (!Number.isSafeInteger(at) || at < 0) throw new Error('Invalid Account-scoped write policy');
  return true;
}

/** How one Account-scoped write is sealed: the predecessor (v1) frame or the current (v2) frame. */
export type AccountScopedWriteRule = 'predecessor' | 'current';

export function resolveAccountScopedWriteRule(policy: AccountScopedWritePolicy): AccountScopedWriteRule {
  return usesAccountScopedV2Writes(policy) ? 'current' : 'predecessor';
}

/**
 * The write rule of one Account as its policy owner admitted it. Only admitAccountWritePolicy produces it, so a
 * writer cannot state a frame its Account no longer allows. The brand is a string key so every package's emitted
 * declarations can name it; a `unique symbol` brand is unnameable across the declaration projects.
 */
export type AdmittedAccountWritePolicy = Readonly<{
  writeRule: AccountScopedWriteRule;
  readonly __admittedAccountWritePolicy: true;
}>;

/**
 * Admits the write rule from the Account's currentness: the parsed Home read on clients, the fenced Account row on
 * the Home. A plain Account seals nothing, so it admits only the predecessor rule.
 */
export function admitAccountWritePolicy(currentness:
  | (Readonly<{ mode: 'plain' }> & AccountScopedWritePolicy)
  | Readonly<{ mode: 'plain' | 'e2ee'; accountScopedWriteV2At: number | null }>,
): AdmittedAccountWritePolicy {
  if (currentness.mode === 'e2ee'
    && (!Object.hasOwn(currentness, 'accountScopedWriteV2At') || currentness.accountScopedWriteV2At === undefined)) {
    throw new TypeError('Account-scoped write policy is required');
  }
  const writeRule = currentness.mode === 'e2ee' ? resolveAccountScopedWriteRule(currentness) : 'predecessor';
  // The brand exists only in the type; this is its one producer.
  return Object.freeze({ writeRule }) as AdmittedAccountWritePolicy;
}

export class AccountScopedContentRootRequiredError extends Error {
  readonly code = 're_link_required';

  constructor() {
    super('Account content root is required');
    this.name = 'AccountScopedContentRootRequiredError';
  }
}

/** Rotated material can open predecessor ciphertext, but only the current root can seal new content. */
export function assertAccountScopedLegacyWriteMaterial(
  material: AccountScopedContentCryptoMaterial,
): asserts material is AccountScopedCryptoMaterial {
  if (
    material.type === 'contentRoot'
    || (material.type === 'legacy' && material.legacyContentKey !== undefined)
    || (material.type === 'dataKey' && material.predecessorReadOnly === true)
  ) {
    throw new AccountScopedContentRootRequiredError();
  }
}

export function resolveAccountScopedCipherKeyV2(
  material: AccountScopedContentCryptoMaterial,
  kind: AccountScopedCipherKindV2,
): Uint8Array {
  if (!material.contentRoot) throw new AccountScopedContentRootRequiredError();
  return deriveAccountScopedCipherKeyV2(material.contentRoot, kind);
}

export type AccountScopedKindTag = 'canonical' | 'untagged_legacy';

export type AccountScopedOpenResult =
  | Readonly<{
      format: 'account_scoped_v1' | 'account_scoped_v2';
      kindTag: 'canonical';
      value: unknown;
    }>
  | Readonly<{
      format: 'legacy_secretbox';
      kindTag: 'untagged_legacy';
      value: unknown;
    }>
  | null;

const LEGACY_READ_ONLY_ACCOUNT_SCOPED_BLOB_KINDS = new Set<AccountScopedBlobKind>([
  'connected_service_quota_snapshot',
]);

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function hmacSha512(key: Uint8Array, data: Uint8Array): Uint8Array {
  return hmac(sha512, key, data);
}

export function deriveAccountMachineKeyFromRecoverySecret(recoverySecret: Uint8Array): Uint8Array {
  const contentSeed = deriveKey(recoverySecret, 'Happy EnCoder', ['content']);
  // libsodium crypto_box_seed_keypair uses SHA-512(seed) and takes the first 32 bytes as the scalar.
  return sha512(contentSeed).slice(0, 32);
}

function clone32ByteKey(label: string, value: Uint8Array): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== 32) {
    throw new Error(`Invalid ${label}: expected 32 bytes`);
  }
  return new Uint8Array(value);
}

type DeriveAccountContentPublicKey = (secretKey: Uint8Array) => Uint8Array;

function deriveAccountContentPublicKey(secretKey: Uint8Array): Uint8Array {
  return tweetnacl.box.keyPair.fromSecretKey(secretKey).publicKey;
}

/**
 * Captures the Account key material for one validated operation. A root-only
 * credential carries the current content root without a classical fingerprint.
 *
 * Data-key credentials are admitted only when their public/private X25519
 * pair is exact. A retained read-only predecessor may carry only its key.
 * Legacy credentials derive the same X25519 public key from the
 * recovery-secret-derived Account machine key. Input bytes are copied so a
 * later credential refresh cannot mutate the attempt already being sealed.
 */
export function createAccountScopedCryptoMaterialSnapshotV1(params: Readonly<{
  accountEncryptionMode: 'e2ee';
  material: AccountScopedRootOnlySnapshotV1['material'];
}>, derivePublicKey?: DeriveAccountContentPublicKey): AccountScopedRootOnlySnapshotV1;
export function createAccountScopedCryptoMaterialSnapshotV1(params: Readonly<{
  accountEncryptionMode: 'e2ee';
  material: AccountScopedCryptoMaterial;
  dataKeyPublicKey?: Uint8Array | 'derive-retained-predecessor';
}>, derivePublicKey?: DeriveAccountContentPublicKey): AccountScopedPredecessorSnapshotV1;
export function createAccountScopedCryptoMaterialSnapshotV1(params: Readonly<{
  accountEncryptionMode: 'e2ee';
  material: AccountScopedContentCryptoMaterial;
}>, derivePublicKey?: DeriveAccountContentPublicKey): AccountScopedCryptoMaterialSnapshotV1;
export function createAccountScopedCryptoMaterialSnapshotV1(params: Readonly<{
  accountEncryptionMode: 'e2ee';
  material: AccountScopedContentCryptoMaterial;
  dataKeyPublicKey?: Uint8Array | 'derive-retained-predecessor';
}>, derivePublicKey = deriveAccountContentPublicKey): AccountScopedCryptoMaterialSnapshotV1 {
  if (params.accountEncryptionMode !== 'e2ee') {
    throw new Error('Account-scoped crypto material requires E2EE Account mode');
  }

  if (params.material.type === 'contentRoot') {
    if (params.dataKeyPublicKey !== undefined) throw new Error('Root-only Account material cannot carry a data-key public key');
    return { accountEncryptionMode: 'e2ee', contentPublicKeyFingerprint: null,
      material: { type: 'contentRoot', contentRoot: clone32ByteKey('Account content root', params.material.contentRoot) } };
  }
  const derivedPredecessorPublicKey = params.material.type === 'dataKey'
    && params.material.predecessorReadOnly && params.dataKeyPublicKey === 'derive-retained-predecessor'
    ? derivePublicKey(params.material.machineKey)
    : undefined;
  const root = params.material.contentRoot;
  const contentRoot = root === undefined ? {} : { contentRoot: clone32ByteKey('Account content root', root) };
  let material: AccountScopedCryptoMaterial;
  let contentPublicKey: Uint8Array;
  if (params.material.type === 'legacy') {
    if (params.dataKeyPublicKey !== undefined) {
      throw new Error('Legacy Account material cannot carry a data-key public key');
    }
    const secret = clone32ByteKey('Account recovery secret', params.material.secret);
    const legacyContentKey = params.material.legacyContentKey === undefined
      ? undefined : clone32ByteKey('Original Account content key', params.material.legacyContentKey);
    material = { type: 'legacy', secret, ...contentRoot, ...(legacyContentKey ? { legacyContentKey } : {}) };
    const machineKey = resolveAccountContentSecretKey(material);
    try {
      contentPublicKey = derivePublicKey(machineKey);
    } finally { machineKey.fill(0); }
  } else {
    const machineKey = clone32ByteKey(
      'Account data-key private machine key',
      params.material.machineKey,
    );
    const suppliedPublicKey = derivedPredecessorPublicKey ? null : clone32ByteKey(
      'Account data-key public key',
      typeof params.dataKeyPublicKey === 'string' ? new Uint8Array(0) : params.dataKeyPublicKey ?? new Uint8Array(0),
    );
    const derivedPublicKey = derivedPredecessorPublicKey ?? derivePublicKey(machineKey);
    if (suppliedPublicKey && !tweetnacl.verify(derivedPublicKey, suppliedPublicKey)) {
      throw new Error(
        'Account data-key public key does not match its private machine key',
      );
    }
    material = { type: 'dataKey', machineKey, ...contentRoot,
      ...(params.material.predecessorReadOnly ? { predecessorReadOnly: true } : {}) };
    contentPublicKey = derivedPublicKey;
  }

  return {
    accountEncryptionMode: params.accountEncryptionMode,
    material,
    contentPublicKeyFingerprint:
      computeContentPublicKeyFingerprint(contentPublicKey),
  };
}

// One material object opens many blobs (each Session row in a list); its key is a pure function of
// the secret bytes, which a holder may replace in place, so a retained key answers only for equal bytes.
const derivedMachineKeyByMaterial = new WeakMap<AccountScopedCryptoMaterial, Readonly<{ secret: Uint8Array; machineKey: Uint8Array }>>();

/**
 * The Account content box secret key for either credential form: the data-key
 * machine key, or the content key derived from the recovery secret. Every
 * envelope sealed to the Account content public key opens with this key.
 * Each call returns the caller's own copy, so a caller may wipe it without
 * zeroing the credential or the retained derivation other readers share.
 */
export function resolveAccountContentSecretKey(material: AccountScopedCryptoMaterial): Uint8Array {
  // Buffer.slice() returns a view into the credential. Always allocate a plain byte copy.
  return new Uint8Array(resolveSharedAccountContentSecretKey(material));
}

function resolveSharedAccountContentSecretKey(material: AccountScopedCryptoMaterial): Uint8Array {
  if (material.type === 'dataKey') return material.machineKey;
  if (material.legacyContentKey) return material.legacyContentKey;
  const secret = material.secret;
  const retained = derivedMachineKeyByMaterial.get(material);
  if (retained && retained.secret.length === secret.length
    && retained.secret.every((byte, index) => byte === secret[index])) return retained.machineKey;
  const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  derivedMachineKeyByMaterial.set(material, { secret: secret.slice(), machineKey });
  return machineKey;
}

function deriveAccountScopedSecretboxKey(params: { machineKey: Uint8Array; kind: AccountScopedBlobKind }): Uint8Array {
  const info = encodeUtf8(`happier:account_scoped:${params.kind}:v1`);
  return hmacSha512(params.machineKey, info).slice(0, 32);
}

/** Stored identities keep the original Account content key across recovery-key replacements. */
function resolveStableAccountContentIdentityKey(
  material: AccountScopedContentCryptoMaterial,
  predecessorHistory?: RecoverySelectedResealHistory | null,
): Uint8Array | undefined {
  return material.type === 'contentRoot'
    ? predecessorHistory?.legacyContentKey
    : resolveSharedAccountContentSecretKey(material);
}

function resolveReviewCommentIdentityKey(
  material: AccountScopedContentCryptoMaterial,
  predecessorHistory?: RecoverySelectedResealHistory | null,
): Uint8Array {
  const identityKey = resolveStableAccountContentIdentityKey(material, predecessorHistory);
  if (!identityKey) throw new Error('review_comment_encryption_material_unavailable');
  return identityKey;
}

/** Closed host-owned Reviews identity operation, separate from ciphertext keys. */
export function deriveReviewCommentPublicationIdentityV1(params: Readonly<{
  accountId: string;
  mode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial | null;
  predecessorHistory?: RecoverySelectedResealHistory | null;
  purpose: 'target' | 'plan' | 'entry' | 'verdict' | 'externalRef';
  components: readonly string[];
}>): string {
  const domain = 'happier:review-comment-publication-identity:v1';
  const parts = [params.accountId, params.purpose, ...params.components];
  if (params.mode === 'plain') {
    if (params.material !== null) throw new Error('review_comment_encryption_mode_mismatch');
    return computeCanonicalDomainSeparatedDigest(domain, parts);
  }
  if (!params.material) throw new Error('review_comment_encryption_material_unavailable');
  return encodeBase64(hmacSha512(
    resolveReviewCommentIdentityKey(params.material, params.predecessorHistory),
    encodeCanonicalLengthDelimited([domain, ...parts]),
  ).slice(0, 32), 'base64url');
}

export function reviewCommentPublicationContentKeyFingerprintV1(
  material: AccountScopedContentCryptoMaterial,
  predecessorHistory?: RecoverySelectedResealHistory | null,
): string {
  const identityKey = resolveReviewCommentIdentityKey(material, predecessorHistory);
  return computeContentPublicKeyFingerprint(tweetnacl.box.keyPair.fromSecretKey(identityKey).publicKey);
}

/** Closed host-owned CRUD commitment; plaintext equality never leaves an E2EE Account unkeyed. */
export function deriveReviewCommentMutationCommitmentV1(params: Readonly<{
  accountId: string;
  mode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial | null;
  predecessorHistory?: RecoverySelectedResealHistory | null;
  purpose: 'effect' | 'create-equivalence' | 'list-filters';
  components: readonly string[];
}>): string {
  const domain = 'happier:review-comment-mutation-commitment:v1';
  const parts = [params.accountId, params.purpose, ...params.components];
  if (params.mode === 'plain') {
    if (params.material !== null) throw new Error('review_comment_encryption_mode_mismatch');
    return computeCanonicalDomainSeparatedDigest(domain, parts);
  }
  if (!params.material) throw new Error('review_comment_encryption_material_unavailable');
  return encodeBase64(hmacSha512(resolveReviewCommentIdentityKey(params.material, params.predecessorHistory),
    encodeCanonicalLengthDelimited([domain, ...parts])).slice(0, 32), 'base64url');
}

/** Host-owned create equality, not a content hash exposed by an E2EE copy. */
export function deriveDeploymentEnvironmentCreateCommitmentV1(params: Readonly<{
  accountId: string;
  mode: 'plain' | 'e2ee';
  material: AccountScopedCryptoMaterial | null;
  intent: unknown;
}>): string {
  const domain = 'happier:deployment-environment-create-commitment:v1';
  const parts = [params.accountId, createCanonicalJsonSigningInput(params.intent)];
  if (params.mode === 'plain') {
    if (params.material !== null) throw new Error('account_mode_mismatch');
    return computeCanonicalDomainSeparatedDigest(domain, parts);
  }
  if (!params.material) throw new Error('client_required');
  return encodeBase64(hmacSha512(resolveSharedAccountContentSecretKey(params.material),
    encodeCanonicalLengthDelimited([domain, ...parts])).slice(0, 32), 'base64url');
}

/**
 * Narrow host-only derivation for Automation Event occurrence equality. It is
 * deliberately separate from every Account-scoped ciphertext key and does not
 * expose a caller-selected key-derivation API.
 */
export function deriveAutomationTriggerEvidenceEqualityKeyV1(params: Readonly<
  { material: AccountScopedCryptoMaterial; writeRule?: 'predecessor' }
  | { material: AccountScopedContentCryptoMaterial; writeRule: 'current' }
>): Uint8Array {
  const secret = params.writeRule === 'current'
    ? params.material.contentRoot
    : resolveSharedAccountContentSecretKey(params.material);
  if (!secret) throw new AccountScopedContentRootRequiredError();
  return hmacSha512(
    secret,
    encodeUtf8('happier:automation-occurrence-equality:v1:trigger-evidence'),
  ).slice(0, 32);
}

/**
 * Domain constants of the plugin Collection identity operation below. They are
 * module state, never parameters: a caller-selected usage, path, domain or
 * version would turn this into an Account-root pseudonym oracle.
 *
 * `PLUGIN_COLLECTION_IDENTITY_VERSION_V1` separates a future derivation change
 * from this one. It is deliberately not a collection `schemaVersion` or
 * `contractDigest`: binding either would re-key every stored identity on an
 * ordinary schema bump and detach a corpus from its own rows.
 */
const PLUGIN_COLLECTION_IDENTITY_VERSION_V1 = 'v1';
const PLUGIN_COLLECTION_IDENTITY_KEYED_USAGE_V1 = 'Happier Plugin Collection Identity Permutation';
const PLUGIN_COLLECTION_IDENTITY_PLAIN_DOMAIN_V1 = 'happier:plugin-collection-identity:v1:plain';

const PLUGIN_COLLECTION_IDENTITY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const PLUGIN_COLLECTION_IDENTITY_MARK = { plain: 0b01, e2ee: 0b10 } as const;

type PluginCollectionIdentityMode = keyof typeof PLUGIN_COLLECTION_IDENTITY_MARK;

function readPluginCollectionIdentityTagMode(tag: string): PluginCollectionIdentityMode | null {
  if (tag.length !== 43 || !/^[A-Za-z0-9_-]{43}$/.test(tag)) return null;
  // A 32-byte digest leaves two unused bits in the last base64url character.
  // Reserve 01 for Plain and 10 for E2EE; regular encodings keep 00 and 11 is unassigned.
  const mark = PLUGIN_COLLECTION_IDENTITY_ALPHABET.indexOf(tag[42]!) & 0b11;
  if (mark === PLUGIN_COLLECTION_IDENTITY_MARK.plain) return 'plain';
  if (mark === PLUGIN_COLLECTION_IDENTITY_MARK.e2ee) return 'e2ee';
  return null;
}

function writePluginCollectionIdentityTagMark(encoded: string, mark: number): string {
  const last = PLUGIN_COLLECTION_IDENTITY_ALPHABET.indexOf(encoded[42]!);
  return encoded.slice(0, 42) + PLUGIN_COLLECTION_IDENTITY_ALPHABET[(last & ~0b11) | mark];
}

export function isPluginCollectionIdentityTagV1(tag: string, mode?: PluginCollectionIdentityMode): boolean {
  const actual = readPluginCollectionIdentityTagMode(tag);
  return actual !== null && (mode === undefined || actual === mode);
}

export function convertPluginCollectionIdentityTagV1(params: Readonly<{
  tag: string;
  targetAccountEncryptionMode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory | null;
}>): string {
  const { tag, targetAccountEncryptionMode, material } = params;
  const sourceMode = readPluginCollectionIdentityTagMode(tag);
  if (!sourceMode) {
    throw new Error('Invalid plugin Collection identity tag');
  }
  if (sourceMode === targetAccountEncryptionMode) return tag;
  const identityKey = resolveStableAccountContentIdentityKey(material, params.predecessorHistory);
  if (!identityKey) throw new AccountScopedContentRootRequiredError();
  const key = deriveKey(
    identityKey,
    PLUGIN_COLLECTION_IDENTITY_KEYED_USAGE_V1,
    [PLUGIN_COLLECTION_IDENTITY_VERSION_V1],
  );
  // A fixed-length permutation keeps the tag a valid 43-character row id and lets
  // the switch reverse it. It only hides the digest; tag equality remains visible.
  const permutation = ecb(key, { disablePadding: true });
  const digest = decodeBase64(writePluginCollectionIdentityTagMark(tag, 0), 'base64url');
  const permuted = targetAccountEncryptionMode === 'e2ee' ? permutation.encrypt(digest) : permutation.decrypt(digest);
  return writePluginCollectionIdentityTagMark(
    encodeBase64(permuted, 'base64url'), PLUGIN_COLLECTION_IDENTITY_MARK[targetAccountEncryptionMode],
  );
}

/**
 * The closed identity-tag operation behind `PluginAccountCollection.identityTag`.
 *
 * It does not expose a caller-selected key-derivation API: the plugin supplies
 * only identity components, while the mode, version, plugin, collection and
 * field are stamped by the host from state the plugin cannot influence. Two
 * plugins, two collections, or two fields therefore live in disjoint derivation
 * domains by construction rather than by convention.
 *
 * The domain-separated digest length-delimits each component. The encrypted
 * mode then permutes the same digest with the Account's identity key.
 */
export function derivePluginCollectionIdentityTagV1(params: Readonly<{
  accountEncryptionMode: 'plain' | 'e2ee';
  /** `null` on `plain`, required on `e2ee`. Either mismatch fails closed. */
  material: AccountScopedContentCryptoMaterial | null;
  predecessorHistory?: RecoverySelectedResealHistory | null;
  /** Host-stamped from the bound plugin lifecycle. Never caller-supplied. */
  pluginId: string;
  /** Host-stamped from the admitted collection contract. Never caller-supplied. */
  collectionId: string;
  /** Host-validated against that contract: its row-id field, or a declared index field. */
  field: string;
  /** The only caller-supplied input. */
  components: readonly string[];
}>): string {
  const { accountEncryptionMode, material, pluginId, collectionId, field, components } = params;
  if (accountEncryptionMode === 'e2ee' && !material) {
    throw new Error('An E2EE Account requires Account-scoped identity material for a plugin Collection identity tag');
  }
  if (accountEncryptionMode === 'plain' && material) {
    throw new Error('A plaintext Account has no Account-scoped identity material for a plugin Collection identity tag');
  }
  const normalizedComponents = components.map(component => {
    if (!isPluginCollectionIdentityTagV1(component, 'e2ee')) return component;
    if (!material) throw new AccountScopedContentRootRequiredError();
    return convertPluginCollectionIdentityTagV1({
      tag: component, targetAccountEncryptionMode: 'plain', material, predecessorHistory: params.predecessorHistory,
    });
  });
  const digest = writePluginCollectionIdentityTagMark(
    computeCanonicalDomainSeparatedDigest(PLUGIN_COLLECTION_IDENTITY_PLAIN_DOMAIN_V1, [
      pluginId, collectionId, field, ...normalizedComponents,
    ]),
    PLUGIN_COLLECTION_IDENTITY_MARK.plain,
  );
  return material
    ? convertPluginCollectionIdentityTagV1({
        tag: digest, targetAccountEncryptionMode: 'e2ee', material, predecessorHistory: params.predecessorHistory,
      })
    : digest;
}

function tryParseJson(value: Uint8Array): Readonly<{ value: unknown }> | null {
  try {
    const decoded = new TextDecoder().decode(value);
    return { value: parseSerializedJsonValue(decoded) };
  } catch {
    return null;
  }
}

function sealAccountScopedFrame(params: {
  magic: number;
  kindByte: number;
  key: Uint8Array;
  serialized: string;
  randomBytes: (length: number) => Uint8Array;
}): string {
  const nonce = params.randomBytes(ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES);
  if (nonce.length !== ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES) {
    throw new Error(`Invalid nonce length: ${nonce.length}`);
  }
  const boxed = tweetnacl.secretbox(encodeUtf8(params.serialized), nonce, params.key);
  const out = new Uint8Array(ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES + nonce.length + boxed.length);
  out[0] = params.magic;
  out[1] = params.kindByte;
  out.set(nonce, ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES);
  out.set(boxed, ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES + nonce.length);
  return encodeBase64(out, 'base64');
}

type AccountScopedFramedKind = AccountScopedBlobKind | 'raw_kv';

function framedKindByte(kind: AccountScopedFramedKind): number {
  return kind === 'raw_kv' ? ACCOUNT_SCOPED_RAW_KV_KIND_BYTE : getAccountScopedBlobKindByte(kind);
}

/** Shared by the typed Account format and its reserved raw KV domain. */
export function sealAccountScopedJsonFrameV2(params: {
  kind: AccountScopedFramedKind;
  key: Uint8Array;
  serialized: string;
  randomBytes: (length: number) => Uint8Array;
}): string {
  const kindByte = framedKindByte(params.kind);
  if (!Number.isFinite(kindByte)) throw new Error(`Unsupported account-scoped blob kind: ${String(params.kind)}`);
  return ACCOUNT_SCOPED_BLOB_V2_PREFIX + sealAccountScopedFrame({ ...params, kindByte, magic: ACCOUNT_SCOPED_BLOB_V2_MAGIC });
}

export function openAccountScopedJsonFrameV2(
  kind: AccountScopedFramedKind,
  ciphertext: string,
  readKey: () => Uint8Array,
): Readonly<{ value: unknown }> | null {
  if (!ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)
    || readAccountScopedCiphertextKindByte(ciphertext, 'canonical') !== framedKindByte(kind)) return null;
  const bytes = decodeBase64(ciphertext.slice(ACCOUNT_SCOPED_BLOB_V2_PREFIX.length));
  return openAccountScopedSecretboxJson(bytes.subarray(ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES), readKey());
}

function openAccountScopedSecretboxJson(bytes: Uint8Array, key: Uint8Array): Readonly<{ value: unknown }> | null {
  if (key.length !== tweetnacl.secretbox.keyLength
    || bytes.length < ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES) return null;
  const nonce = bytes.subarray(0, ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES);
  const boxed = bytes.subarray(ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES);
  const opened = tweetnacl.secretbox.open(boxed, nonce, key);
  return opened ? tryParseJson(opened) : null;
}

function sealAccountScopedV1(params: {
  kind: AccountScopedBlobKind;
  material: AccountScopedContentCryptoMaterial;
  payload: unknown;
  randomBytes: (length: number) => Uint8Array;
}): string {
  assertAccountScopedLegacyWriteMaterial(params.material);
  const kindByte = getAccountScopedBlobKindByte(params.kind);
  if (!Number.isFinite(kindByte)) throw new Error(`Unsupported account-scoped blob kind: ${String(params.kind)}`);
  const machineKey = resolveSharedAccountContentSecretKey(params.material);
  return sealAccountScopedFrame({
    magic: ACCOUNT_SCOPED_BLOB_V1_MAGIC,
    kindByte,
    key: deriveAccountScopedSecretboxKey({ machineKey, kind: params.kind }),
    serialized: JSON.stringify(params.payload),
    randomBytes: params.randomBytes,
  });
}

type AccountScopedBlobSealInput = Readonly<{
  kind: AccountScopedBlobKind;
  material: AccountScopedContentCryptoMaterial;
  payload: unknown;
  randomBytes: (length: number) => Uint8Array;
}>;

export function sealAccountScopedBlobCiphertext(
  params: AccountScopedBlobSealInput & Readonly<{ writePolicy: AdmittedAccountWritePolicy }>,
): string {
  if (!params.writePolicy) throw new TypeError('An admitted Account-scoped write policy is required');
  return sealAccountScopedBlobFrame(params, params.writePolicy.writeRule);
}

/** A person's statement about their Plain Account uses the keys this sign-in holds. */
export function sealAccountEncryptionOffBlobCiphertext(params: Omit<AccountScopedBlobSealInput, 'kind'>): string {
  return sealAccountScopedBlobFrame({ ...params, kind: 'account_encryption_off' }, params.material.contentRoot ? 'current' : 'predecessor');
}

/** The invocation key has its own frame. A response uses the frame of the authenticated request. */
export function sealExternalActionTransportCiphertext(
  params: Omit<AccountScopedBlobSealInput, 'kind'> & Readonly<{
    framing: AdmittedAccountWritePolicy | 'invocation' | Readonly<{ requestCiphertext: string }>;
  }>,
): string {
  const { framing } = params;
  const writeRule = framing === 'invocation'
    ? 'predecessor'
    : 'requestCiphertext' in framing
      ? framing.requestCiphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX) ? 'current' : 'predecessor'
      : framing.writeRule;
  return sealAccountScopedBlobFrame({ ...params, kind: 'external_action_transport' }, writeRule);
}

/** A Collection row's independent data key has a fixed format across Account rotations. */
export function sealCollectionResourceKeyCiphertext(params: Readonly<{
  dataKey: Uint8Array;
  payload: unknown;
  randomBytes: AccountScopedBlobSealInput['randomBytes'];
}>): string {
  return sealAccountScopedBlobFrame({
    kind: 'plugin_collection_private_payload',
    material: { type: 'dataKey', machineKey: params.dataKey },
    payload: params.payload,
    randomBytes: params.randomBytes,
  }, 'predecessor');
}

function sealAccountScopedBlobFrame(params: AccountScopedBlobSealInput, writeRule: AccountScopedWriteRule): string {
  if (LEGACY_READ_ONLY_ACCOUNT_SCOPED_BLOB_KINDS.has(params.kind)) {
    throw new Error(`Account-scoped blob kind ${params.kind} is legacy read-only and cannot be sealed`);
  }
  if (writeRule === 'current') {
    return sealAccountScopedJsonFrameV2({
      kind: params.kind,
      key: resolveAccountScopedCipherKeyV2(params.material, params.kind),
      serialized: JSON.stringify(params.payload),
      randomBytes: params.randomBytes,
    });
  }
  if (writeRule !== 'predecessor') throw new TypeError('An Account-scoped write rule is required');
  return sealAccountScopedV1(params);
}

/**
 * Host-only compatibility primitive. The public general sealer deliberately
 * refuses kind 4; only the connected-service quota compatibility owner imports
 * this function, and it always authenticates the historical quota domain.
 */
export function sealLegacyQuotaSnapshotAccountScopedCiphertext(params: {
  material: AccountScopedCryptoMaterial;
  payload: unknown;
  randomBytes: (length: number) => Uint8Array;
}): string {
  return sealAccountScopedV1({
    kind: 'connected_service_quota_snapshot',
    material: params.material,
    payload: params.payload,
    randomBytes: params.randomBytes,
  });
}

export function openAccountScopedBlobCiphertext(params: {
  kind: AccountScopedBlobKind;
  material: AccountScopedContentCryptoMaterial;
  ciphertext: string;
  source?: 'trusted_stored_field';
  predecessorHistory?: RecoverySelectedResealHistory | null;
}): AccountScopedOpenResult {
  return createAccountScopedBlobOpener(params)(params.ciphertext);
}

/** Retry an exact selected row with recovery custody after its current key failed. */
export function openAccountScopedPredecessorCiphertext(
  params: AccountScopedStoredCiphertext,
  history: RecoverySelectedResealHistory,
): AccountScopedOpenResult {
  if (!params.ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)) {
    const material = { type: 'dataKey', machineKey: history.legacyContentKey } as const;
    return createAccountScopedBlobOpener({ ...params, material, legacySecretboxKey: history.legacySecretboxKey })(params.ciphertext);
  }
  for (const contentRoot of history.predecessorContentRoots) {
    const opened = openAccountScopedBlobCiphertext({ ...params, material: { type: 'contentRoot', contentRoot } });
    if (opened) return opened;
  }
  return null;
}

type AccountScopedStoredCiphertext = Omit<Parameters<typeof openAccountScopedBlobCiphertext>[0], 'material' | 'predecessorHistory'>;

function hasAccountScopedPredecessorPurpose(params: AccountScopedStoredCiphertext): boolean {
  const isV2 = params.ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX);
  const kindByte = readAccountScopedCiphertextKindByte(params.ciphertext, isV2 ? 'canonical' : 'permissive');
  if (kindByte === null) return !isV2 && acceptsUnmarkedReleasedCiphertext(params.kind, params.source === 'trusted_stored_field');
  return isV2 ? kindByte === getAccountScopedBlobKindByte(params.kind)
    : matchesAccountScopedBlobV1KindByte(params.kind, kindByte, params.source === 'trusted_stored_field');
}

/** The trusted field supplies purpose for released untagged Settings and Automation. */
function acceptsUnmarkedReleasedCiphertext(kind: AccountScopedBlobKind, trustedStoredField: boolean): boolean {
  return trustedStoredField && (kind === 'account_settings' || kind === 'automation_template_payload');
}

/** Use one selected, authenticated predecessor lease after the current key failed. */
export async function openAccountScopedStoragePredecessor(
  params: AccountScopedStoredCiphertext,
  readPredecessorHistory?: ReadAccountScopedPredecessorHistory,
): Promise<AccountScopedOpenResult> {
  const reader = createAccountScopedBlobHistoryReader(readPredecessorHistory);
  try {
    return await reader.openPredecessor(params);
  } finally {
    reader.dispose();
  }
}

/** Ordinary typed reads try the current key before borrowing authenticated recovery custody. */
export async function openAccountScopedBlobCiphertextWithHistory(params: Parameters<typeof openAccountScopedBlobCiphertext>[0] & {
  readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
}): Promise<AccountScopedOpenResult> {
  const reader = createAccountScopedBlobHistoryReader(params.readPredecessorHistory);
  try {
    return await reader.open(params);
  } finally {
    reader.dispose();
  }
}

/** Open a finite selection at current custody, sharing one history lease for exact older ciphertexts. */
export function createAccountScopedBlobHistoryReader(readPredecessorHistory?: AccountScopedPredecessorHistorySource) {
  const history = useAccountScopedPredecessorHistory(readPredecessorHistory);
  const openPredecessor = async (params: AccountScopedStoredCiphertext): Promise<AccountScopedOpenResult> => {
    if (!hasAccountScopedPredecessorPurpose(params)) return null;
    const selected = await history.read();
    return selected && openAccountScopedPredecessorCiphertext(params, selected);
  };
  return {
    async open(params: Parameters<typeof openAccountScopedBlobCiphertext>[0]): Promise<AccountScopedOpenResult> {
      try {
        const opened = openAccountScopedBlobCiphertext(params);
        if (opened) return opened;
      } catch (error) {
        if (!(error instanceof AccountScopedContentRootRequiredError) || !readPredecessorHistory) throw error;
        const opened = await openPredecessor(params);
        if (!opened) throw error;
        return opened;
      }
      return readPredecessorHistory ? await openPredecessor(params) : null;
    },
    openPredecessor,
    dispose: history.dispose,
  };
}

export type ReadAccountScopedPredecessorHistory = () => Promise<RecoverySelectedResealHistory | null>;
/** A callback gives this reader its own lease. A finite owner may lend a reader it disposes itself. */
export type AccountScopedPredecessorHistorySource = ReadAccountScopedPredecessorHistory
  | Pick<ReturnType<typeof createRecoverySelectedResealHistoryReader>, 'read'>;

export function useAccountScopedPredecessorHistory(source?: AccountScopedPredecessorHistorySource) {
  return typeof source === 'object'
    ? { read: source.read, dispose: () => {} }
    : createRecoverySelectedResealHistoryReader(source);
}

type AccountScopedStoredContent = Readonly<{
  kind: AccountScopedBlobKind;
  mode: 'plain' | 'e2ee';
  content: unknown;
  source?: 'trusted_stored_field';
}>;

type OpenStoredContent<T> = (predecessorHistory?: RecoverySelectedResealHistory) => T;

/** A finite typed catalog read shares authenticated recovery custody across retained rows. */
export function createAccountScopedStoredContentHistoryReader(readPredecessorHistory?: AccountScopedPredecessorHistorySource) {
  const history = useAccountScopedPredecessorHistory(readPredecessorHistory);
  return {
    async open<T extends Readonly<{ status: string }>>(
      input: AccountScopedStoredContent,
      decode: OpenStoredContent<T>,
    ): Promise<T> {
      const { kind, mode, content, source } = input;
      if (mode === 'plain' || !readPredecessorHistory || !content || typeof content !== 'object'
        || !('t' in content) || content.t !== 'encrypted' || !('c' in content) || typeof content.c !== 'string') return decode();
      const stored = { kind, ciphertext: content.c, source };
      const decodePredecessor = async () => {
        if (!hasAccountScopedPredecessorPurpose(stored)) return null;
        const selected = await history.read();
        return selected && decode(selected);
      };
      let opened: T;
      try {
        opened = decode();
      } catch (error) {
        if (!(error instanceof AccountScopedContentRootRequiredError)) throw error;
        const recovered = await decodePredecessor();
        if (!recovered) throw error;
        return recovered;
      }
      if (opened.status !== 'unavailable') return opened;
      return await decodePredecessor() ?? opened;
    },
    // Nested private values use the same selected lease as their containing stored object.
    readPredecessorHistory: history.read,
    dispose: history.dispose,
  };
}

/** Retry one typed catalog decoder for a retained, purpose-bound encrypted row. */
export async function openAccountScopedStoredContentWithHistory<T extends Readonly<{ status: string }>>(
  input: AccountScopedStoredContent & Readonly<{ readPredecessorHistory?: AccountScopedPredecessorHistorySource }>,
  decode: OpenStoredContent<T>,
): Promise<T> {
  const reader = createAccountScopedStoredContentHistoryReader(input.readPredecessorHistory);
  try {
    return await reader.open(input, decode);
  } finally {
    reader.dispose();
  }
}

/**
 * One reader's opener for many blobs of one kind under one material. The
 * Account machine key and per-kind secretbox key are pure functions of the
 * material bytes and kind; deriving them per blob made a page of N blobs pay
 * N HMAC-SHA512 (plus N SHA-512 seed derivations for legacy material). The
 * opener derives them on its first decodable blob and holds them only for the
 * reader's own lifetime; it reads the material once, so a caller replacing
 * its material must create a new opener.
 */
export function createAccountScopedBlobOpener(params: {
  kind: AccountScopedBlobKind;
  material: AccountScopedContentCryptoMaterial;
  source?: 'trusted_stored_field';
  legacySecretboxKey?: Uint8Array;
  predecessorHistory?: RecoverySelectedResealHistory | null;
}): (ciphertext: string) => AccountScopedOpenResult {
  const kind = params.kind;
  const material = params.material;
  let v1Key: Uint8Array | undefined;
  let v2Key: Uint8Array | undefined;
  const openCurrent = (ciphertext: string): AccountScopedOpenResult => {
    if (typeof ciphertext !== 'string') return null;
    if (ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)) {
      const parsed = openAccountScopedJsonFrameV2(kind, ciphertext,
        () => v2Key ??= resolveAccountScopedCipherKeyV2(material, kind));
      return parsed ? { format: 'account_scoped_v2', kindTag: 'canonical', value: parsed.value } : null;
    }
    if (material.type === 'contentRoot') return null;
    return openWithKindKey(kind, ciphertext, () => v1Key ??= deriveAccountScopedSecretboxKey({
      machineKey: resolveSharedAccountContentSecretKey(material),
      kind,
    }), params.source === 'trusted_stored_field' ? material : undefined, params.legacySecretboxKey);
  };
  const { predecessorHistory } = params;
  if (!predecessorHistory) return openCurrent;
  return (ciphertext) => {
    const stored = { kind, ciphertext, source: params.source };
    try {
      const opened = openCurrent(ciphertext);
      if (opened || !hasAccountScopedPredecessorPurpose(stored)) return opened;
    } catch (error) {
      if (!(error instanceof AccountScopedContentRootRequiredError) || !hasAccountScopedPredecessorPurpose(stored)) throw error;
      const opened = openAccountScopedPredecessorCiphertext(stored, predecessorHistory);
      if (!opened) throw error;
      return opened;
    }
    return openAccountScopedPredecessorCiphertext(stored, predecessorHistory);
  };
}

function openWithKindKey(
  kind: AccountScopedBlobKind,
  ciphertext: string,
  readKey: () => Uint8Array,
  trustedMaterial: AccountScopedCryptoMaterial | undefined,
  legacySecretboxKey?: Uint8Array,
): AccountScopedOpenResult {
  const kindByte = getAccountScopedBlobKindByte(kind);
  if (!Number.isFinite(kindByte)) {
    return null;
  }

  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(ciphertext, 'base64');
  } catch {
    return null;
  }
  if (
    bytes.length >= (
      ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES
      + ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES
      + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES
    )
    && bytes[0] === ACCOUNT_SCOPED_BLOB_V1_MAGIC
  ) {
    if (!matchesAccountScopedBlobV1KindByte(kind, bytes[1], trustedMaterial !== undefined)) {
      return null;
    }
    const parsed = openAccountScopedSecretboxJson(bytes.subarray(ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES), readKey());
    if (parsed !== null) {
      return { format: 'account_scoped_v1', kindTag: 'canonical', value: parsed.value };
    }
  }

  if (!trustedMaterial || !acceptsUnmarkedReleasedCiphertext(kind, true)
    || bytes.length < ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES) {
    return null;
  }
  const machineKey = resolveSharedAccountContentSecretKey(trustedMaterial);
  const rawLegacyKey = trustedMaterial.type === 'legacy' ? trustedMaterial.secret : legacySecretboxKey;
  const keys = rawLegacyKey ? [machineKey, rawLegacyKey] : [machineKey];
  for (const key of keys) {
    const parsed = openAccountScopedSecretboxJson(bytes, key);
    if (parsed) return { format: 'legacy_secretbox', kindTag: 'untagged_legacy', value: parsed.value };
  }
  return null;
}
