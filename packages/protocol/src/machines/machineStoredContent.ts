import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import tweetnacl from 'tweetnacl';

import { createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret, resolveAccountContentSecretKey, type AccountScopedContentCryptoMaterial, type AccountScopedCryptoMaterial } from '../crypto/accountScopedCipher.js';
import { sealOwnResourceDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import {
  computeRunnerMachineContentKeyFingerprintV1,
  openRunnerMachineContentKeyVerifierFactV1,
  readRunnerMachineContentKeyBindingSignedPayloadV1,
  RunnerMachineContentKeyBindingV1Schema,
} from '../ephemeralRunner/machineContentKeyBinding.js';
import { RunnerClaimV1Schema } from '../ephemeralRunner/endpoint.js';
import { MachineKindFromLegacyProjectionSchema } from './machineKind.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { MachineFinitePolicyV1StoredSchema } from './machineFinitePolicyV1.js';
import { AccessibleMachineAccessStoredReadV1Schema } from './machineAccessV1.js';

/** Known policy fields inside opened Machine metadata, not another content carrier. */
export const MachineStoredMetadataPolicyFieldsV1Schema = lazyZodSchema(() => z.object({
  finitePolicyV1: z.optional(MachineFinitePolicyV1StoredSchema),
}));

const MachinePlainStoredContentEnvelopeSchema = lazyZodSchema(() => z.strictObject({
  t: z.literal('plain'),
  v: z.json(),
}));
const MachinePlainStoredContentReadSchema = createStoredReadSchema(MachinePlainStoredContentEnvelopeSchema);

function encodeMachinePlainEnvelope(value: unknown): string {
  let envelope: ReturnType<typeof MachinePlainStoredContentEnvelopeSchema.safeParse>;
  try {
    envelope = MachinePlainStoredContentEnvelopeSchema.safeParse(
      JSON.parse(JSON.stringify({ t: 'plain', v: value })),
    );
  } catch {
    throw new Error('Invalid plaintext machine content');
  }
  if (!envelope.success) {
    throw new Error('Invalid plaintext machine content');
  }
  return encodeBase64(
    new TextEncoder().encode(JSON.stringify(envelope.data)),
    'base64',
  );
}

/**
 * RFC 8259 JSON object leading bytes (`{` + JSON whitespace) plus the UTF-8 BOM
 * lead byte (`0xEF`) stripped by WHATWG `TextDecoder` (`ignoreBOM: false`).
 * Any stored payload whose first decoded byte is outside this 6-byte set cannot
 * parse as a plain `{ t: 'plain', v: ... }` JSON object.
 */
function canStartPlainMachineEnvelopeByte(byte: number): boolean {
  return byte === 0x7b // '{'
    || byte === 0x20 // ' '
    || byte === 0x09 // '\t'
    || byte === 0x0a // '\n'
    || byte === 0x0d // '\r'
    || byte === 0xef; // UTF-8 BOM lead byte
}

function base64AlphabetValue(charCode: number): number {
  if (charCode >= 65 && charCode <= 90) return charCode - 65; // 'A'-'Z'
  if (charCode >= 97 && charCode <= 122) return charCode - 71; // 'a'-'z'
  if (charCode >= 48 && charCode <= 57) return charCode + 4; // '0'-'9'
  if (charCode === 43) return 62; // '+'
  if (charCode === 47) return 63; // '/'
  return -1;
}

/**
 * Computes the exact first decoded byte of `decodeBase64(value, 'base64')`
 * without scanning, normalizing, or allocating the full string.
 */
function readFirstDecodedBase64Byte(value: string): number | null {
  let first = -1;
  for (let i = 0; i < value.length; i += 1) {
    const val = base64AlphabetValue(value.charCodeAt(i));
    if (val < 0) continue;
    if (first < 0) {
      first = val;
    } else {
      return ((first << 2) | (val >> 4)) & 0xff;
    }
  }
  return null;
}

const utf8Decoder = new TextDecoder();

function isFiniteJsonValue(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (!isFiniteJsonValue(value[i])) return false;
    }
    return true;
  }
  if (typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (!isFiniteJsonValue((value as Record<string, unknown>)[key])) return false;
    }
    return true;
  }
  return false;
}

function parseMachinePlainEnvelopeBytes(value: Uint8Array, strict = false, validateOnly = false): z.infer<
  typeof MachinePlainStoredContentEnvelopeSchema
> | null {
  if (value.length === 0 || !canStartPlainMachineEnvelopeByte(value[0]!)) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(utf8Decoder.decode(value));
    if (validateOnly && !strict) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
      const record = raw as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, 't') || record.t !== 'plain'
        || !Object.prototype.hasOwnProperty.call(record, 'v')
        || !isFiniteJsonValue(record.v)) return null;
      return { t: 'plain', v: record.v as z.infer<typeof MachinePlainStoredContentEnvelopeSchema>['v'] };
    }
    const parsed = (strict ? MachinePlainStoredContentEnvelopeSchema : MachinePlainStoredContentReadSchema).safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseEncodedMachinePlainEnvelope(value: string, strict = false, validateOnly = false): z.infer<
  typeof MachinePlainStoredContentEnvelopeSchema
> | null {
  const firstByte = readFirstDecodedBase64Byte(value);
  if (firstByte === null || !canStartPlainMachineEnvelopeByte(firstByte)) {
    return null;
  }
  try {
    return parseMachinePlainEnvelopeBytes(decodeBase64(value, 'base64'), strict, validateOnly);
  } catch {
    return null;
  }
}

export const MACHINE_PLAIN_DATA_KEY_MARKER = encodeMachinePlainEnvelope(null);
const plainDataKeyMarkerBytes = decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64');

export function isPlainMachineDataKeyMarker(
  value: string | Uint8Array | null | undefined,
): boolean {
  // Byte equality proves the canonical marker without trusting a mutable array's
  // identity. Noncanonical stored envelopes retain their original admission.
  if (value === MACHINE_PLAIN_DATA_KEY_MARKER || (value instanceof Uint8Array
    && value.length === plainDataKeyMarkerBytes.length
    && plainDataKeyMarkerBytes.every((byte, index) => byte === value[index]))) return true;
  const envelope = typeof value === 'string'
    ? parseEncodedMachinePlainEnvelope(value, false, true)
    : value instanceof Uint8Array
      ? parseMachinePlainEnvelopeBytes(value, false, true)
      : null;
  return envelope?.v === null;
}

/** C40 provenance decision only; permission and raw publication safety remain separate owners. */
export function isMachineDataEncryptionKeyTransferableV1(params: Readonly<{
  publishedDataEncryptionKey: string | null | undefined;
  openedDataEncryptionKey: Uint8Array | null;
  accountScopedMaterial: AccountScopedContentCryptoMaterial;
}>): boolean {
  const key = params.openedDataEncryptionKey;
  if (!params.publishedDataEncryptionKey || isPlainMachineDataKeyMarker(params.publishedDataEncryptionKey)
    || !key || key.byteLength !== ENCRYPTED_DATA_KEY_V1_BYTES) return false;
  return !isLocalAccountKeyUsedAsMachineKeyV1(params.accountScopedMaterial, key);
}

/** A released Machine could use the Account's locally held key directly. */
export function isLocalAccountKeyUsedAsMachineKeyV1(material: AccountScopedContentCryptoMaterial, key: Uint8Array): boolean {
  if (key.byteLength !== ENCRYPTED_DATA_KEY_V1_BYTES) return false;
  // Content-root-only custody holds no historical Account key a Machine key could equal.
  const historicalKeys = material.type === 'contentRoot' ? []
    : material.type === 'dataKey' ? [material.machineKey]
      : [material.secret, deriveAccountMachineKeyFromRecoverySecret(material.secret)];
  return historicalKeys.some(historical => historical.length === key.length
    && historical.every((byte, index) => byte === key[index]));
}

/** The C40 resource-key producer, shared by its CLI and UI lifecycle adapters. */
export function createMachineDataEncryptionKeyV1(params: Readonly<{
  randomBytes: (length: number) => Uint8Array;
}> & (
  | Readonly<{ material: AccountScopedCryptoMaterial; dataKeyPublicKey?: Uint8Array }>
  | Readonly<{ contentRoot: Uint8Array }>
)): Readonly<{ encryptionKey: Uint8Array; encryptionVariant: 'dataKey'; dataEncryptionKey: Uint8Array }> {
  const encryptionKey = params.randomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
  if ('contentRoot' in params) {
    const dataEncryptionKey = sealOwnResourceDataKeyEnvelopeV1({
      purpose: 'machine', contentRoot: params.contentRoot, dataKey: encryptionKey, randomBytes: params.randomBytes,
    });
    return { encryptionKey, encryptionVariant: 'dataKey', dataEncryptionKey };
  }
  const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: params.material, ...(params.dataKeyPublicKey ? { dataKeyPublicKey: params.dataKeyPublicKey } : {}) });
  const accountSecret = resolveAccountContentSecretKey(snapshot.material);
  try {
    const dataEncryptionKey = sealOwnResourceDataKeyEnvelopeV1({ purpose: 'machine', dataKey: encryptionKey,
      predecessorPublicKey: tweetnacl.box.keyPair.fromSecretKey(accountSecret).publicKey, randomBytes: params.randomBytes });
    return { encryptionKey, encryptionVariant: 'dataKey', dataEncryptionKey };
  } finally {
    accountSecret.fill(0);
  }
}

export function encodePlainMachineStoredContent(value: unknown): string {
  return encodeMachinePlainEnvelope(value);
}

function isPlainMachineStoredContent(value: unknown, strict = false): boolean {
  if (typeof value === 'string') return parseEncodedMachinePlainEnvelope(value, strict, !strict) !== null;
  if (value instanceof Uint8Array) return parseMachinePlainEnvelopeBytes(value, strict, !strict) !== null;
  return false;
}

export function decodePlainMachineStoredContent(value: string): unknown {
  const envelope = parseEncodedMachinePlainEnvelope(value);
  if (!envelope) {
    throw new Error('Invalid plaintext machine content');
  }
  return envelope.v;
}

export function machineStoredContentMatchesAccountMode(params: Readonly<{
  mode: 'plain' | 'e2ee';
  metadata: string | Uint8Array;
  daemonState?: string | Uint8Array;
  dataEncryptionKey?: string | Uint8Array | null;
  /** Persistence inspection tolerates additive fields; mutation admission remains strict. */
  storedRead?: boolean;
}>): boolean {
  const hasPlainMarker = isPlainMachineDataKeyMarker(params.dataEncryptionKey);
  if (params.mode === 'plain') {
    return (
      hasPlainMarker
      && isPlainMachineStoredContent(params.metadata, params.storedRead !== true)
      && (
        params.daemonState === undefined
        || isPlainMachineStoredContent(params.daemonState, params.storedRead !== true)
      )
    );
  }
  return (
    !hasPlainMarker
    && !isPlainMachineStoredContent(params.metadata)
    && (
      params.daemonState === undefined
      || !isPlainMachineStoredContent(params.daemonState)
    )
  );
}

export function machineUpdateMatchesStoredMode(params: Readonly<{
  dataEncryptionKey?: string | Uint8Array | null;
  metadata?: string;
  daemonState?: string;
}>): boolean {
  const plain = isPlainMachineDataKeyMarker(params.dataEncryptionKey);
  if (plain) {
    return (
      (params.metadata === undefined || isPlainMachineStoredContent(params.metadata, true))
      && (params.daemonState === undefined || isPlainMachineStoredContent(params.daemonState, true))
    );
  }
  return (
    (params.metadata === undefined || !isPlainMachineStoredContent(params.metadata))
    && (params.daemonState === undefined || !isPlainMachineStoredContent(params.daemonState))
  );
}

export type PublishedMachineDataEncryptionKeyV1 = Readonly<{
  id: string;
  kind?: 'persistent' | 'ephemeral_session_runner';
  installationId?: string | null;
  dataEncryptionKey?: unknown;
  /** Authenticated resource facts, never the viewer Account's storage mode. */
  access?: unknown;
  runnerContentKeyBinding?: unknown;
  /**
   * Runner only; the activation-signed `RunnerClaimV1` persisted when the
   * endpoint claimed this Machine. Consulted only when the caller selected the
   * Runner by Session (`ExpectedRunnerMachineContentKeyBindingV1.sessionId`).
   */
  runnerClaim?: unknown;
}>;

export type PublishedMachineDataEncryptionKeyResolutionV1 =
  | Readonly<{ status: 'plain' }>
  | Readonly<{ status: 'legacy' }>
  | Readonly<{ status: 'e2ee'; dataKey: Uint8Array }>
  | Readonly<{ status: 'unavailable' }>;

export type ExpectedRunnerMachineContentKeyBindingV1 = Readonly<{
  /** Independently trusted Home identity; never accepted from the Home-published binding. */
  homeServerIdentityId: string;
  /** Independently trusted Account identity; never accepted from the Home-published binding. */
  creatorAccountId: string;
  /** Exact Machine selected by the caller; never accepted from the Home-published binding. */
  machineId: string;
  /**
   * Creator-device custody verifier. Present only on the creating device; a
   * Home-published Machine field is never accepted here.
   */
  accountSigningPublicKeyBase64Url?: string;
  /**
   * Account E2EE material of the reading device. Any authorized device of the
   * creator Account uses it to open the creator-sealed verifier fact carried by
   * the binding, which is how a non-creating device or daemon reaches the same
   * verifier identity. The Home holds no such material and cannot forge one.
   */
  accountScopedMaterial?: AccountScopedContentCryptoMaterial;
  /**
   * Exact Session the caller targets when it selected this Machine by Session.
   * The Machine-key binding does not sign a Session, so an authentic Runner key
   * is not by itself proof that this Runner holds that Session; when present,
   * the key is accepted only if the Runner's activation-signed claim — verified
   * under the same trusted activation identity that authenticates the binding —
   * names this exact Session, Machine and activation.
   */
  sessionId?: string;
}>;

/**
 * Proves a Home-selected Runner is the one activated for `expected.sessionId`.
 *
 * The claim is signed by the activation identity the caller already trusts
 * independently of the Home (creator custody or the Account-sealed verifier
 * fact), carries no credential, and binds activation, Session, Machine and the
 * winning installation together. Everything it names must equal the verified
 * Machine-key binding and the caller's own scope; the Home only relays it. The
 * same activation key signed the binding, so the named computer's own proof adds
 * nothing here: the Home and the creator check it when they accept the claim.
 */
function runnerClaimCorrespondsV1(params: Readonly<{
  verifyClaim: typeof import('../ephemeralRunner/runnerStatements.js').verifyRunnerClaimActivationSignatureV1;
  claim: unknown;
  sessionId: string;
  activationId: string;
  installationId: string;
  activationSigningPublicKey: string;
  expected: ExpectedRunnerMachineContentKeyBindingV1;
}>): boolean {
  const parsed = RunnerClaimV1Schema.safeParse(params.claim);
  if (!parsed.success) return false;
  const claimed = parsed.data.payload.binding;
  if (
    claimed.sessionId !== params.sessionId
    || claimed.activationId !== params.activationId
    || claimed.machineId !== params.expected.machineId
    || claimed.homeServerIdentityId !== params.expected.homeServerIdentityId
    || claimed.creatorAccountId !== params.expected.creatorAccountId
    || claimed.activationSigningPublicKey !== params.activationSigningPublicKey
    || parsed.data.payload.installation.installationId !== params.installationId
  ) return false;
  return params.verifyClaim({ claim: parsed.data, expectedBinding: claimed }) !== null;
}

/**
 * The single post-envelope-open decision for published Machine content keys.
 *
 * Persistent Machines retain the released absent-envelope Account-key fallback.
 * A Runner never does: its opened key is usable only when a creator signing
 * identity the reader trusts independently of the Home authenticates the strict
 * binding. That identity is the creating device's own custody record, or — for
 * any other authorized device of the same Account — the creator-sealed verifier
 * fact opened with Account material the Home never holds. Home, creator, and
 * exact Machine come from caller scope; activation and installation are
 * accepted only as signed values, with installation also matching the row.
 *
 * Which branch a row takes is therefore never decided by the Home's own `kind`
 * alone: a caller that already knows this exact Machine is a Runner says so,
 * and the creator binding the Home only ever receives at Runner materialization
 * classifies the row by itself. Either fact makes the persistent fallback
 * unreachable, so relabelling a Runner `persistent` — or omitting the kind —
 * fails closed instead of disclosing a Home-chosen key.
 *
 * The App loads this file at start. The ML-DSA library loads only here, for the first Runner key that reaches its check;
 * if it can't load, that Machine stays locked until the next read.
 */
export async function resolvePublishedMachineDataEncryptionKeyV1(params: Readonly<{
  machine: PublishedMachineDataEncryptionKeyV1;
  openedDataEncryptionKey: Uint8Array | null;
  expectedRunnerBinding?: ExpectedRunnerMachineContentKeyBindingV1;
  /** Trusted Account mode. A Home-published plain marker cannot decide it. */
  expectedAccountMode?: 'plain' | 'e2ee';
  /** Authenticated reading Account; only the custodian may read absent-envelope history. */
  viewerAccountId?: string;
  /**
   * Classification the caller established independently of this response —
   * creator-device custody, or the pins its own credential carries. Only the
   * Runner direction is assertable: nothing trusts "this is persistent".
   */
  trustedMachineKind?: 'ephemeral_session_runner';
}>): Promise<PublishedMachineDataEncryptionKeyResolutionV1> {
  const machineKind = MachineKindFromLegacyProjectionSchema.safeParse(params.machine.kind);
  if (!machineKind.success) return { status: 'unavailable' };

  const carriesRunnerContentKeyBinding = params.machine.runnerContentKeyBinding !== null
    && params.machine.runnerContentKeyBinding !== undefined;
  const isRunner = params.trustedMachineKind === 'ephemeral_session_runner'
    || carriesRunnerContentKeyBinding
    || machineKind.data === 'ephemeral_session_runner';

  const published = params.machine.dataEncryptionKey;
  const openedDataEncryptionKey = params.openedDataEncryptionKey;
  let expectedMode = params.expectedAccountMode;
  let mayReadLegacy = true;
  if (params.machine.access !== undefined) {
    const access = AccessibleMachineAccessStoredReadV1Schema.safeParse(params.machine.access);
    if (!access.success || access.data.accessState !== 'ready') return { status: 'unavailable' };
    expectedMode = access.data.resourceMode;
    mayReadLegacy = access.data.custodian.accountId === params.viewerAccountId;
  }
  if (!isRunner && expectedMode === 'plain') {
    return published === null || published === undefined || isPlainMachineDataKeyMarker(typeof published === 'string' ? published : null)
      ? { status: 'plain' }
      : { status: 'unavailable' };
  }
  if (typeof published === 'string' && isPlainMachineDataKeyMarker(published)) {
    if (
      expectedMode === 'e2ee'
      || (
        isRunner
        && (
          expectedMode !== 'plain'
          || carriesRunnerContentKeyBinding
        )
      )
    ) return { status: 'unavailable' };
    return { status: 'plain' };
  }

  if (!isRunner) {
    if (published === null || published === undefined) return { status: mayReadLegacy ? 'legacy' : 'unavailable' };
    return typeof published === 'string' && openedDataEncryptionKey !== null && openedDataEncryptionKey.length > 0
      ? { status: 'e2ee', dataKey: openedDataEncryptionKey }
      : { status: 'unavailable' };
  }

  if (
    typeof published !== 'string'
    || openedDataEncryptionKey === null
    || openedDataEncryptionKey.length !== 32
    || typeof params.machine.installationId !== 'string'
    || params.machine.installationId.length === 0
    || !params.expectedRunnerBinding
    || (
      expectedMode !== undefined
      && expectedMode !== 'e2ee'
    )
  ) return { status: 'unavailable' };

  const binding = RunnerMachineContentKeyBindingV1Schema.safeParse(
    params.machine.runnerContentKeyBinding,
  );
  const expected = params.expectedRunnerBinding;
  if (
    !binding.success
    || expected.machineId !== params.machine.id
    || binding.data.homeServerIdentityId !== expected.homeServerIdentityId
    || binding.data.creatorAccountId !== expected.creatorAccountId
    || binding.data.machineId !== expected.machineId
    || binding.data.installationId !== params.machine.installationId
    || binding.data.machineContentKeyFingerprint
      !== computeRunnerMachineContentKeyFingerprintV1(openedDataEncryptionKey)
  ) return { status: 'unavailable' };
  const authenticatedPayload = readRunnerMachineContentKeyBindingSignedPayloadV1(binding.data);
  const verifierMaterial = expected.accountSigningPublicKeyBase64Url ? undefined : expected.accountScopedMaterial;
  const expectedAccountSigningPublicKey = expected.accountSigningPublicKeyBase64Url
    ?? (verifierMaterial
      ? openRunnerMachineContentKeyVerifierFactV1({
        ciphertext: binding.data.creatorVerifierFactCiphertext,
        material: verifierMaterial,
        expectedActivationId: binding.data.activationId,
        expectedMachineId: expected.machineId,
      })
      : null);
  if (!authenticatedPayload || !expectedAccountSigningPublicKey) return { status: 'unavailable' };
  const statements = await import('../ephemeralRunner/runnerStatements.js').catch(() => null);
  if (!statements) return { status: 'unavailable' };
  const verified = statements.verifyRunnerMachineContentKeyBindingV1({
    binding: binding.data,
    expectedPayload: authenticatedPayload,
    expectedAccountSigningPublicKey,
  });
  if (!verified) return { status: 'unavailable' };
  if (expected.sessionId !== undefined && !runnerClaimCorrespondsV1({
    verifyClaim: statements.verifyRunnerClaimActivationSignatureV1,
    claim: params.machine.runnerClaim,
    sessionId: expected.sessionId,
    activationId: binding.data.activationId,
    installationId: binding.data.installationId,
    activationSigningPublicKey: expectedAccountSigningPublicKey,
    expected,
  })) return { status: 'unavailable' };
  return { status: 'e2ee', dataKey: openedDataEncryptionKey };
}
