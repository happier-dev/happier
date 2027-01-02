import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from './accountMlDsa65.js';
import { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';
import { encodeCanonicalLengthDelimited } from './canonicalDigest.js';

export const PAIRING_PROVISIONING_DATA_KEY_TAG = 0;
export const PAIRING_PROVISIONING_TOKEN_ONLY_TAG = 1;
const PAIRING_PROVISIONING_ROTATED_CONTENT_TAG = 2;
const PAIRING_PROVISIONING_RESTRICTED_TAG = 3;

export type PairingProvisioningResponse =
  | Readonly<{ type: 'dataKey'; key: Uint8Array; contentRoot: Uint8Array }>
  | Readonly<{ type: 'tokenOnly' }>;

export type RotatedTerminalProvisioningMaterial = Readonly<{
  type: 'rotatedContent';
  contentRoot: Uint8Array;
  recoveryLocator: Uint8Array;
}>;

/** What a trusted device can hand another of the person's own devices by Home QR. */
export type HomeQrProvisioningMaterial = PairingProvisioningResponse | RotatedTerminalProvisioningMaterial;

type StandardTerminalProvisioningMaterial = HomeQrProvisioningMaterial
  & Readonly<{ accountMlDsa65PublicKey?: Uint8Array }>;

export type RestrictedTerminalProvisioningMaterial = Readonly<{
  type: 'restricted';
  accountPqBindingDigest: Uint8Array;
  accountMlDsa65PublicKey?: never;
}>;

export type TerminalProvisioningResponse = StandardTerminalProvisioningMaterial | RestrictedTerminalProvisioningMaterial;

export type PairingProvisioningFailure = 'unknown_pairing_envelope' | 'wrong_pairing_transcript' | 'expired';

export type PairingProvisioningClaim<Material = PairingProvisioningResponse> =
  | Readonly<{ ok: true; material: Material }>
  | Readonly<{ ok: false; reason: PairingProvisioningFailure }>;

export const PAIRING_CONTENT_RELINK_REQUIRED = 're_link_required';
export const PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE = 'Pair this device again from a trusted device that has the current Account key.';

export class PairingContentRelinkRequiredError extends Error {
  readonly code = PAIRING_CONTENT_RELINK_REQUIRED;

  constructor() {
    super(PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE);
    this.name = 'PairingContentRelinkRequiredError';
  }
}

type PairingProvisioningContext = Readonly<{
  suite: 'terminal-v3' | 'home-qr-v2';
  outOfBandSecret: Uint8Array;
  recipientPublicKey: Uint8Array;
  transcript: readonly string[];
  issuedAtMs: number;
  expiresAtMs: number;
}>;

const MAGIC = new Uint8Array([0x48, 0x50, 0x56, 0x34]); // HPV4
const ROTATED_TERMINAL_MAGIC = new Uint8Array([0x48, 0x50, 0x52, 0x34]); // HPR4
const RESTRICTED_TERMINAL_MAGIC = new Uint8Array([0x48, 0x50, 0x4d, 0x34]); // HPM4
const KEY_BYTES = 32;
const TOKEN_ONLY_PLAINTEXT_BYTES = 1;
const CONTENT_ROOT_OFFSET = TOKEN_ONLY_PLAINTEXT_BYTES + KEY_BYTES;
const DATA_KEY_PLAINTEXT_BYTES = CONTENT_ROOT_OFFSET + KEY_BYTES;
const CIPHERTEXT_OFFSET = MAGIC.length + tweetnacl.secretbox.nonceLength;
const ENVELOPE_OVERHEAD = CIPHERTEXT_OFFSET + tweetnacl.secretbox.overheadLength;
export const TERMINAL_PROVISIONING_MAX_RESPONSE_BYTES =
  ENVELOPE_OVERHEAD + DATA_KEY_PLAINTEXT_BYTES + ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES;

const hasAccountSigningKeyPin = (payload: Uint8Array): boolean =>
  payload.length > ENVELOPE_OVERHEAD + DATA_KEY_PLAINTEXT_BYTES;

function derivePairingProvisioningKey(context: PairingProvisioningContext): Uint8Array {
  if (context.outOfBandSecret.length !== KEY_BYTES || !isValidBoxBundlePublicKey(context.recipientPublicKey)) {
    throw new Error('Invalid pairing secret or receiver public key');
  }
  if (
    !Number.isSafeInteger(context.issuedAtMs)
    || !Number.isSafeInteger(context.expiresAtMs)
    || context.issuedAtMs < 0
    || context.expiresAtMs <= context.issuedAtMs
  ) {
    throw new Error('Invalid pairing provisioning validity window');
  }

  return hmac(sha256, context.outOfBandSecret, encodeCanonicalLengthDelimited([
    'happier/pairing/provisioning/xsalsa20-poly1305/v2',
    context.suite,
    ...context.transcript,
    context.recipientPublicKey,
    String(context.issuedAtMs),
    String(context.expiresAtMs),
  ]));
}

export type PairingProvisioningInspection = Readonly<{
  allowAccountSigningKeyPin?: boolean;
  supportsRestrictedMachine?: boolean;
}>;

/** Relay-side structural inspection. Authentication requires the private pairing secret. */
export function inspectPairingProvisioningPayload(
  payload: Uint8Array,
  options?: PairingProvisioningInspection,
): Readonly<{ type: TerminalProvisioningResponse['type'] }> | null {
  const envelopeBytes = options?.allowAccountSigningKeyPin === true && hasAccountSigningKeyPin(payload)
    ? payload.length - ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES : payload.length;
  if (ROTATED_TERMINAL_MAGIC.every((byte, index) => payload[index] === byte)) {
    return envelopeBytes === ENVELOPE_OVERHEAD + DATA_KEY_PLAINTEXT_BYTES ? { type: 'rotatedContent' } : null;
  }
  if (RESTRICTED_TERMINAL_MAGIC.every((byte, index) => payload[index] === byte)) {
    return options?.supportsRestrictedMachine === true && payload.length === ENVELOPE_OVERHEAD + CONTENT_ROOT_OFFSET
      ? { type: 'restricted' } : null;
  }
  if (!MAGIC.every((byte, index) => payload[index] === byte)) return null;
  if (envelopeBytes === ENVELOPE_OVERHEAD + TOKEN_ONLY_PLAINTEXT_BYTES) return { type: 'tokenOnly' };
  if (envelopeBytes === ENVELOPE_OVERHEAD + DATA_KEY_PLAINTEXT_BYTES) return { type: 'dataKey' };
  return null;
}

export function sealPairingProvisioningResponse(
  context: PairingProvisioningContext,
  material: TerminalProvisioningResponse,
  randomBytes: (length: number) => Uint8Array,
): Uint8Array {
  const pin = material.accountMlDsa65PublicKey;
  if (pin && (context.suite !== 'terminal-v3' || pin.length !== ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES)) {
    throw new Error('Invalid terminal provisioning Account signing key');
  }
  let plaintext: Uint8Array;
  let magic = MAGIC;
  if (material.type === 'dataKey') {
    if (material.key.length !== KEY_BYTES) {
      throw new Error(`Invalid content private key length: ${material.key.length}`);
    }
    if (material.contentRoot.length !== KEY_BYTES) {
      throw new Error(`Invalid Account content root length: ${material.contentRoot.length}`);
    }
    plaintext = new Uint8Array(DATA_KEY_PLAINTEXT_BYTES + (pin?.length ?? 0));
    plaintext[0] = PAIRING_PROVISIONING_DATA_KEY_TAG;
    plaintext.set(material.key, TOKEN_ONLY_PLAINTEXT_BYTES);
    plaintext.set(material.contentRoot, CONTENT_ROOT_OFFSET);
  } else if (material.type === 'rotatedContent') {
    if (material.contentRoot.length !== KEY_BYTES || material.recoveryLocator.length !== KEY_BYTES) {
      throw new Error('Invalid rotated provisioning material');
    }
    magic = ROTATED_TERMINAL_MAGIC;
    plaintext = new Uint8Array(DATA_KEY_PLAINTEXT_BYTES + (pin?.length ?? 0));
    plaintext[0] = PAIRING_PROVISIONING_ROTATED_CONTENT_TAG;
    plaintext.set(material.recoveryLocator, TOKEN_ONLY_PLAINTEXT_BYTES);
    plaintext.set(material.contentRoot, CONTENT_ROOT_OFFSET);
  } else if (material.type === 'restricted') {
    if (context.suite !== 'terminal-v3' || pin !== undefined || material.accountPqBindingDigest.length !== KEY_BYTES) {
      throw new Error('Invalid Restricted terminal provisioning material');
    }
    magic = RESTRICTED_TERMINAL_MAGIC;
    plaintext = new Uint8Array(CONTENT_ROOT_OFFSET);
    plaintext[0] = PAIRING_PROVISIONING_RESTRICTED_TAG;
    plaintext.set(material.accountPqBindingDigest, TOKEN_ONLY_PLAINTEXT_BYTES);
  } else if (material.type === 'tokenOnly') {
    plaintext = new Uint8Array(TOKEN_ONLY_PLAINTEXT_BYTES + (pin?.length ?? 0));
    plaintext[0] = PAIRING_PROVISIONING_TOKEN_ONLY_TAG;
  } else {
    throw new Error('Unknown pairing provisioning material');
  }
  if (pin) plaintext.set(pin, plaintext.length - pin.length);

  try {
    const nonce = randomBytes(tweetnacl.secretbox.nonceLength);
    const key = derivePairingProvisioningKey(context);
    try {
      const ciphertext = tweetnacl.secretbox(plaintext, nonce, key);
      const payload = new Uint8Array(CIPHERTEXT_OFFSET + ciphertext.length);
      payload.set(magic);
      payload.set(nonce, magic.length);
      payload.set(ciphertext, CIPHERTEXT_OFFSET);
      return payload;
    } finally {
      key.fill(0);
    }
  } finally {
    plaintext.fill(0);
  }
}

export function claimPairingProvisioningResponse(
  context: PairingProvisioningContext & Readonly<{ suite: 'terminal-v3' }>,
  payload: Uint8Array,
  nowMs: number,
  supportsRestrictedMachine?: boolean,
): PairingProvisioningClaim<TerminalProvisioningResponse>;
export function claimPairingProvisioningResponse(
  context: PairingProvisioningContext & Readonly<{ suite: 'home-qr-v2' }>,
  payload: Uint8Array,
  nowMs: number,
): PairingProvisioningClaim<HomeQrProvisioningMaterial>;
export function claimPairingProvisioningResponse(
  context: PairingProvisioningContext,
  payload: Uint8Array,
  nowMs: number,
  supportsRestrictedMachine = false,
): PairingProvisioningClaim<TerminalProvisioningResponse> {
  if (!Number.isSafeInteger(nowMs)) return { ok: false, reason: 'wrong_pairing_transcript' };
  if (nowMs > context.expiresAtMs) return { ok: false, reason: 'expired' };
  const terminal = context.suite === 'terminal-v3';
  const variant = inspectPairingProvisioningPayload(payload, {
    allowAccountSigningKeyPin: terminal,
    supportsRestrictedMachine: terminal && supportsRestrictedMachine,
  });
  if (!variant) {
    return { ok: false, reason: 'unknown_pairing_envelope' };
  }

  let key: Uint8Array;
  try {
    key = derivePairingProvisioningKey(context);
  } catch {
    return { ok: false, reason: 'wrong_pairing_transcript' };
  }
  try {
    const plaintext = tweetnacl.secretbox.open(
      payload.subarray(CIPHERTEXT_OFFSET),
      payload.subarray(MAGIC.length, CIPHERTEXT_OFFSET),
      key,
    );
    if (!plaintext) return { ok: false, reason: 'wrong_pairing_transcript' };
    try {
      const pin = hasAccountSigningKeyPin(payload)
        ? { accountMlDsa65PublicKey: plaintext.slice(-ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) } : {};
      if (variant.type === 'dataKey' && plaintext[0] === PAIRING_PROVISIONING_DATA_KEY_TAG) {
        return { ok: true, material: {
          type: 'dataKey',
          key: plaintext.slice(TOKEN_ONLY_PLAINTEXT_BYTES, CONTENT_ROOT_OFFSET),
          contentRoot: plaintext.slice(CONTENT_ROOT_OFFSET, DATA_KEY_PLAINTEXT_BYTES),
          ...pin,
        } };
      }
      if (variant.type === 'rotatedContent' && plaintext[0] === PAIRING_PROVISIONING_ROTATED_CONTENT_TAG) {
        return { ok: true, material: {
          type: 'rotatedContent',
          recoveryLocator: plaintext.slice(TOKEN_ONLY_PLAINTEXT_BYTES, CONTENT_ROOT_OFFSET),
          contentRoot: plaintext.slice(CONTENT_ROOT_OFFSET, DATA_KEY_PLAINTEXT_BYTES),
          ...pin,
        } };
      }
      if (variant.type === 'restricted' && plaintext[0] === PAIRING_PROVISIONING_RESTRICTED_TAG) {
        return { ok: true, material: {
          type: 'restricted',
          accountPqBindingDigest: plaintext.slice(TOKEN_ONLY_PLAINTEXT_BYTES),
        } };
      }
      if (variant.type === 'tokenOnly' && plaintext[0] === PAIRING_PROVISIONING_TOKEN_ONLY_TAG) {
        return { ok: true, material: { type: 'tokenOnly', ...pin } };
      }
      return { ok: false, reason: 'wrong_pairing_transcript' };
    } finally {
      plaintext.fill(0);
    }
  } finally {
    key.fill(0);
  }
}
