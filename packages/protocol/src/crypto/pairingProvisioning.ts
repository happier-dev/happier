import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import tweetnacl from 'tweetnacl';

import { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';
import { encodeCanonicalLengthDelimited } from './canonicalDigest.js';

export const PAIRING_PROVISIONING_DATA_KEY_TAG = 0;
export const PAIRING_PROVISIONING_TOKEN_ONLY_TAG = 1;

export type PairingProvisioningResponse =
  | Readonly<{ type: 'dataKey'; key: Uint8Array }>
  | Readonly<{ type: 'tokenOnly' }>;

type PairingProvisioningContext = Readonly<{
  suite: 'terminal-v3' | 'home-qr-v2';
  outOfBandSecret: Uint8Array;
  recipientPublicKey: Uint8Array;
  transcript: readonly string[];
  issuedAtMs: number;
  expiresAtMs: number;
}>;

const MAGIC = new Uint8Array([0x48, 0x50, 0x56, 0x33]); // HPV3
const KEY_BYTES = 32;
const TOKEN_ONLY_PLAINTEXT_BYTES = 1;
const DATA_KEY_PLAINTEXT_BYTES = TOKEN_ONLY_PLAINTEXT_BYTES + KEY_BYTES;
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
    'happier/pairing/provisioning/xsalsa20-poly1305',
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
    plaintext = new Uint8Array(DATA_KEY_PLAINTEXT_BYTES);
    plaintext[0] = PAIRING_PROVISIONING_DATA_KEY_TAG;
    plaintext.set(material.key, 1);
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

export function openPairingProvisioningResponse(
  context: PairingProvisioningContext,
  payload: Uint8Array,
  nowMs: number,
): PairingProvisioningResponse | null {
  if (!Number.isSafeInteger(nowMs) || nowMs < context.issuedAtMs || nowMs > context.expiresAtMs) return null;
  const variant = inspectPairingProvisioningPayload(payload);
  if (!variant) return null;

  let key: Uint8Array;
  try {
    key = derivePairingProvisioningKey(context);
  } catch {
    return null;
  }
  const plaintext = tweetnacl.secretbox.open(
    payload.subarray(CIPHERTEXT_OFFSET),
    payload.subarray(MAGIC.length, CIPHERTEXT_OFFSET),
    key,
  );
  if (variant.type === 'dataKey' && plaintext?.[0] === PAIRING_PROVISIONING_DATA_KEY_TAG) {
    return { type: 'dataKey', key: plaintext.slice(1) };
  }
  if (variant.type === 'tokenOnly' && plaintext?.[0] === PAIRING_PROVISIONING_TOKEN_ONLY_TAG) {
    return { type: 'tokenOnly' };
  }
  return null;
}
