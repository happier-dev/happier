import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import tweetnacl from 'tweetnacl';

import { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';
import { encodeCanonicalLengthDelimited } from './canonicalDigest.js';

export const PAIRING_PROVISIONING_DATA_KEY_TAG = 0;
export const PAIRING_PROVISIONING_TOKEN_ONLY_TAG = 1;

export type PairingProvisioningResponse =
  | Readonly<{ type: 'dataKey'; key: Uint8Array; contentRoot: Uint8Array }>
  | Readonly<{ type: 'tokenOnly' }>;

export type PairingProvisioningFailure = 'unknown_pairing_envelope' | 'wrong_pairing_transcript' | 'expired';

export type PairingProvisioningClaim =
  | Readonly<{ ok: true; material: PairingProvisioningResponse }>
  | Readonly<{ ok: false; reason: PairingProvisioningFailure }>;

export const PAIRING_CONTENT_RELINK_REQUIRED = 're_link_required';

export class PairingContentRelinkRequiredError extends Error {
  readonly code = PAIRING_CONTENT_RELINK_REQUIRED;

  constructor() {
    super('Re-link this device from a trusted device with the current Account content key.');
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
const KEY_BYTES = 32;
const TOKEN_ONLY_PLAINTEXT_BYTES = 1;
const CONTENT_ROOT_OFFSET = TOKEN_ONLY_PLAINTEXT_BYTES + KEY_BYTES;
const DATA_KEY_PLAINTEXT_BYTES = CONTENT_ROOT_OFFSET + KEY_BYTES;
const CIPHERTEXT_OFFSET = MAGIC.length + tweetnacl.secretbox.nonceLength;
const ENVELOPE_OVERHEAD = CIPHERTEXT_OFFSET + tweetnacl.secretbox.overheadLength;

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

/** Relay-side structural inspection. Authentication requires the private pairing secret. */
export function inspectPairingProvisioningPayload(
  payload: Uint8Array,
): Readonly<{ type: PairingProvisioningResponse['type'] }> | null {
  if (!MAGIC.every((byte, index) => payload[index] === byte)) return null;
  if (payload.length === ENVELOPE_OVERHEAD + TOKEN_ONLY_PLAINTEXT_BYTES) return { type: 'tokenOnly' };
  if (payload.length === ENVELOPE_OVERHEAD + DATA_KEY_PLAINTEXT_BYTES) return { type: 'dataKey' };
  return null;
}

export function sealPairingProvisioningResponse(
  context: PairingProvisioningContext,
  material: PairingProvisioningResponse,
  randomBytes: (length: number) => Uint8Array,
): Uint8Array {
  let plaintext: Uint8Array;
  if (material.type === 'dataKey') {
    if (material.key.length !== KEY_BYTES) {
      throw new Error(`Invalid content private key length: ${material.key.length}`);
    }
    if (material.contentRoot.length !== KEY_BYTES) {
      throw new Error(`Invalid Account content root length: ${material.contentRoot.length}`);
    }
    plaintext = new Uint8Array(DATA_KEY_PLAINTEXT_BYTES);
    plaintext[0] = PAIRING_PROVISIONING_DATA_KEY_TAG;
    plaintext.set(material.key, TOKEN_ONLY_PLAINTEXT_BYTES);
    plaintext.set(material.contentRoot, CONTENT_ROOT_OFFSET);
  } else {
    plaintext = new Uint8Array([PAIRING_PROVISIONING_TOKEN_ONLY_TAG]);
  }

  const nonce = randomBytes(tweetnacl.secretbox.nonceLength);
  const key = derivePairingProvisioningKey(context);
  const ciphertext = tweetnacl.secretbox(plaintext, nonce, key);
  const payload = new Uint8Array(CIPHERTEXT_OFFSET + ciphertext.length);
  payload.set(MAGIC);
  payload.set(nonce, MAGIC.length);
  payload.set(ciphertext, CIPHERTEXT_OFFSET);
  return payload;
}

export function claimPairingProvisioningResponse(
  context: PairingProvisioningContext,
  payload: Uint8Array,
  nowMs: number,
): PairingProvisioningClaim {
  if (!Number.isSafeInteger(nowMs) || nowMs < context.issuedAtMs) return { ok: false, reason: 'wrong_pairing_transcript' };
  if (nowMs > context.expiresAtMs) return { ok: false, reason: 'expired' };
  const variant = inspectPairingProvisioningPayload(payload);
  if (!variant) return { ok: false, reason: 'unknown_pairing_envelope' };

  let key: Uint8Array;
  try {
    key = derivePairingProvisioningKey(context);
  } catch {
    return { ok: false, reason: 'wrong_pairing_transcript' };
  }
  const plaintext = tweetnacl.secretbox.open(
    payload.subarray(CIPHERTEXT_OFFSET),
    payload.subarray(MAGIC.length, CIPHERTEXT_OFFSET),
    key,
  );
  if (variant.type === 'dataKey' && plaintext?.[0] === PAIRING_PROVISIONING_DATA_KEY_TAG) {
    return { ok: true, material: {
      type: 'dataKey',
      key: plaintext.slice(TOKEN_ONLY_PLAINTEXT_BYTES, CONTENT_ROOT_OFFSET),
      contentRoot: plaintext.slice(CONTENT_ROOT_OFFSET),
    } };
  }
  if (variant.type === 'tokenOnly' && plaintext?.[0] === PAIRING_PROVISIONING_TOKEN_ONLY_TAG) {
    return { ok: true, material: { type: 'tokenOnly' } };
  }
  return { ok: false, reason: 'wrong_pairing_transcript' };
}
