import { decodeBase64, encodeBase64 } from '../crypto/base64.js';

const RECOVERY_KEY_BYTE_LENGTH = 32;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ROTATED_RECOVERY_KEY_TAG = 'HAP-RK1';

type RecoveryKeyParseInvalidReason =
  | 'empty'
  | 'unsupported_characters'
  | 'invalid_encoding'
  | 'invalid_length'
  | 'requires_enrolled_account';

type UnrotatedRecoveryKey = Readonly<{ ok: true; bytes: Uint8Array; locator?: never }>;
type RotatedRecoveryKey = Readonly<{ ok: true; bytes: Uint8Array; locator: Uint8Array }>;
type InvalidRecoveryKey = Readonly<{ ok: false; reason: RecoveryKeyParseInvalidReason; byteLength?: number }>;
type RecoveryKeyParseResult = UnrotatedRecoveryKey | RotatedRecoveryKey | InvalidRecoveryKey;

function bytesToBase32(bytes: Uint8Array): string {
  let result = '';
  let buffer = 0;
  let bufferLength = 0;

  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bufferLength += 8;
    while (bufferLength >= 5) {
      bufferLength -= 5;
      result += BASE32_ALPHABET[(buffer >> bufferLength) & 0x1f];
    }
  }

  if (bufferLength > 0) {
    result += BASE32_ALPHABET[(buffer << (5 - bufferLength)) & 0x1f];
  }
  return result;
}

function base32ToBytes(base32: string): Uint8Array {
  const bytes: number[] = [];
  let buffer = 0;
  let bufferLength = 0;

  for (const char of base32) {
    const value = BASE32_ALPHABET.indexOf(char);
    buffer = (buffer << 5) | value;
    bufferLength += 5;
    if (bufferLength >= 8) {
      bufferLength -= 8;
      bytes.push((buffer >> bufferLength) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function parseRawBase64(input: string): UnrotatedRecoveryKey | InvalidRecoveryKey | null {
  const compact = input;
  if (compact.length < 43 || compact.length > 45) return null;
  if (!/^[A-Za-z0-9+/_=-]+$/u.test(compact)) {
    return { ok: false, reason: 'invalid_encoding' };
  }

  const bytes = decodeBase64(compact, 'base64url');
  if (bytes.byteLength !== RECOVERY_KEY_BYTE_LENGTH) {
    return { ok: false, reason: 'invalid_length', byteLength: bytes.byteLength };
  }

  const base64 = encodeBase64(bytes, 'base64');
  const base64Url = encodeBase64(bytes, 'base64url');
  const accepted = new Set([
    base64,
    base64.replace(/=+$/u, ''),
    base64Url,
    `${base64Url}=`,
  ]);
  return accepted.has(compact)
    ? { ok: true, bytes }
    : { ok: false, reason: 'invalid_encoding' };
}

function parseBase32RecoveryField(input: string): UnrotatedRecoveryKey | InvalidRecoveryKey {
  const displayForm = input
    .toUpperCase()
    .replace(/0/gu, 'O')
    .replace(/1/gu, 'I')
    .replace(/8/gu, 'B')
    .replace(/9/gu, 'G');
  if (!/^[A-Z2-7\s-]+$/u.test(displayForm)) {
    return { ok: false, reason: 'unsupported_characters' };
  }
  const cleaned = displayForm.replace(/[\s-]/gu, '');

  const bytes = base32ToBytes(cleaned);
  if (bytes.byteLength !== RECOVERY_KEY_BYTE_LENGTH) {
    return { ok: false, reason: 'invalid_length', byteLength: bytes.byteLength };
  }
  if (bytesToBase32(bytes) !== cleaned) {
    return { ok: false, reason: 'invalid_encoding' };
  }
  return { ok: true, bytes };
}

export function parseRecoveryKey(input: string): RecoveryKeyParseResult {
  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: false, reason: 'empty' };

  // A tagged backup always names its profile and both fields. It never falls back to
  // the legacy reader, which would let callers derive another Account's locator.
  if (trimmed.includes(':')) {
    const [tag, recoveryField, locatorField, ...extra] = trimmed.split(':');
    if (tag?.toUpperCase() !== ROTATED_RECOVERY_KEY_TAG || !recoveryField || !locatorField || extra.length > 0) {
      return { ok: false, reason: 'invalid_encoding' };
    }
    const locator = parseBase32RecoveryField(locatorField);
    if (!locator.ok) return locator;
    const recovery = parseBase32RecoveryField(recoveryField);
    return recovery.ok ? { ok: true, bytes: recovery.bytes, locator: locator.bytes } : recovery;
  }
  return parseRawBase64(trimmed) ?? parseBase32RecoveryField(trimmed);
}

/** An authentication flow which can only derive its locator from the original recovery key. */
export function parseUnrotatedRecoveryKey(input: string): UnrotatedRecoveryKey | InvalidRecoveryKey {
  const result = parseRecoveryKey(input);
  if (!result.ok) return result;
  if (result.locator === undefined) return { ok: true, bytes: result.bytes };
  result.bytes.fill(0);
  return { ok: false, reason: 'requires_enrolled_account' };
}

function groupBase32Characters(base32: string): string[] {
  const characters = Array.from(base32);
  const groups: string[] = [];
  for (let index = 0; index < characters.length; index += 5) {
    groups.push(characters.slice(index, index + 5).join(''));
  }
  return groups;
}

function formatBase32RecoveryField(bytes: Uint8Array): string {
  if (bytes.byteLength !== RECOVERY_KEY_BYTE_LENGTH) {
    throw new Error(
      `Invalid recovery key: expected ${RECOVERY_KEY_BYTE_LENGTH} bytes, got ${bytes.byteLength}`,
    );
  }
  return groupBase32Characters(bytesToBase32(bytes)).join('-');
}

export function formatRecoveryKey(bytes: Uint8Array, locator?: Uint8Array): string {
  const recoveryField = formatBase32RecoveryField(bytes);
  return locator === undefined
    ? recoveryField
    : `${ROTATED_RECOVERY_KEY_TAG}:${recoveryField}:${formatBase32RecoveryField(locator)}`;
}

/**
 * The groups {@link formatRecoveryKey} prints, one list per `:` field, for a key still being typed or pasted without
 * its dashes. A raw Base64url key keeps its literal hyphens.
 */
export function groupRecoveryKeyInput(input: string): string[][] {
  const fields = input.split(':').map((field) => field.replace(/\s/gu, ''));
  if (fields.length === 1 && fields[0]?.includes('-')) {
    const raw = parseRawBase64(input.trim());
    if (raw?.ok) {
      raw.bytes.fill(0);
      return [groupBase32Characters(fields[0])];
    }
  }
  return fields.map((field, index) => index === 0 && fields.length > 1
    ? field.split('-')
    : groupBase32Characters(field.replace(/-/gu, '')));
}

/** Normalize inputs for legacy consumers whose base64url representation cannot carry a locator. */
export function normalizeRecoveryKey(input: string): string {
  const result = parseUnrotatedRecoveryKey(input);
  if (!result.ok) {
    if (result.reason === 'invalid_length') {
      throw new Error(
        `Invalid key length: expected ${RECOVERY_KEY_BYTE_LENGTH} bytes, got ${result.byteLength}`,
      );
    }
    if (result.reason === 'unsupported_characters' || result.reason === 'empty') {
      throw new Error('No valid characters found');
    }
    if (result.reason === 'requires_enrolled_account') {
      throw new Error('Recovery key requires an enrolled Account');
    }
    throw new Error('Invalid recovery key encoding');
  }
  return encodeBase64(result.bytes, 'base64url');
}

export function isValidRecoveryKey(input: string): boolean {
  return parseRecoveryKey(input).ok;
}
