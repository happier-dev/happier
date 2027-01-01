import { sha256 } from '@noble/hashes/sha2.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { toByteArray } from 'base64-js';

/**
 * Pure cross-runtime Minisign 2 verification.
 *
 * This module is imported by Node release tooling, the web/native/desktop
 * clients and the Happier Runner package assembler, so it must not reach for
 * Node crypto, the Node `Buffer` global, the filesystem or the network.
 *
 * A `.minisig2` file holds three lines: an untrusted comment, the signature
 * line and the trusted comment. The signature covers SHA-256(file) followed by
 * the trusted comment.
 */

const MINISIGN2_ALGORITHM = new Uint8Array([0x53, 0x4c]); // 'SL'
const MINISIGN2_CONTEXT = 'minisign';
const KEY_ID_END = 10;
const PUBLIC_KEY_LINE_BYTES = KEY_ID_END + 32;
const SIGNATURE_LINE_BYTES = KEY_ID_END + 7856;
const TRUSTED_COMMENT_PREFIX = 'trusted comment: ';

// The release public key. The desktop updater has the same one in apps/ui/src-tauri/tauri*.conf.json.
export const DEFAULT_MINISIGN_PUBLIC_KEY = `untrusted comment: minisign2 public key AEB46387DB035D2F
U0wvXQPbh2O0rrkUVSBaLdQ50wXvr3Gf9noLcQY4dg3YpV2lyN+gCj6h
`;

function decodeBase64Line(line: string, expectedBytes: number): Uint8Array {
  const bytes = toByteArray(String(line ?? '').trim());
  if (bytes.length !== expectedBytes) {
    throw new Error(`[minisign] expected ${expectedBytes} bytes, got ${bytes.length}`);
  }
  if (!bytesEqual(bytes.subarray(0, 2), MINISIGN2_ALGORITHM)) {
    throw new Error('[minisign] not a minisign 2 key or signature');
  }
  return bytes;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function utf8Bytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function parseMinisignPublicKeyFile(pubkeyFile: string): Readonly<{
  keyId: Uint8Array;
  rawPublicKey: Uint8Array;
}> {
  const lines = String(pubkeyFile ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) throw new Error('[minisign] invalid public key file');
  const bytes = decodeBase64Line(lines[lines.length - 1] ?? '', PUBLIC_KEY_LINE_BYTES);
  return { keyId: bytes.subarray(2, KEY_ID_END), rawPublicKey: bytes.subarray(KEY_ID_END) };
}

function parseMinisignSignatureFile(sigFile: string): Readonly<{
  keyId: Uint8Array;
  signature: Uint8Array;
  trustedComment: Uint8Array;
}> {
  const lines = String(sigFile ?? '').split('\n');
  const bytes = decodeBase64Line(String(lines[1] ?? ''), SIGNATURE_LINE_BYTES);
  const trustedComment = String(lines[2] ?? '');
  if (!trustedComment.startsWith(TRUSTED_COMMENT_PREFIX)) {
    throw new Error('[minisign] unexpected trusted comment format');
  }
  return {
    keyId: bytes.subarray(2, KEY_ID_END),
    signature: bytes.subarray(KEY_ID_END),
    trustedComment: utf8Bytes(trustedComment.slice(TRUSTED_COMMENT_PREFIX.length)),
  };
}

function concatBytes(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

export function verifyMinisign(params: Readonly<{
  message: string | Uint8Array;
  pubkeyFile: string;
  sigFile: string;
}>): boolean {
  try {
    const message = typeof params.message === 'string'
      ? utf8Bytes(params.message)
      : (params.message ?? new Uint8Array());
    const pubkey = parseMinisignPublicKeyFile(params.pubkeyFile);
    const sig = parseMinisignSignatureFile(params.sigFile);
    if (!bytesEqual(pubkey.keyId, sig.keyId)) return false;
    return slh_dsa_sha2_128s.verify(
      sig.signature,
      concatBytes(sha256(message), sig.trustedComment),
      pubkey.rawPublicKey,
      { context: utf8Bytes(MINISIGN2_CONTEXT) },
    );
  } catch {
    return false;
  }
}
