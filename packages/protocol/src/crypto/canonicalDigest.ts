import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { hmac } from '@noble/hashes/hmac.js';

import { encodeBase64 } from './base64.js';

const textEncoder = new TextEncoder();

/** Raw bytes for incumbent SHA-256 seams; no domain or length framing. */
export function computeSha256HexDigest(value: string | Uint8Array): string {
    return bytesToHex(sha256(typeof value === 'string' ? textEncoder.encode(value) : value));
}

export function encodeCanonicalLengthDelimited(
    parts: readonly (string | Uint8Array)[],
): Uint8Array {
    const encodedParts = parts.map((part) => typeof part === 'string' ? textEncoder.encode(part) : part);
    const totalLength = encodedParts.reduce((sum, part) => sum + 4 + part.length, 0);
    const output = new Uint8Array(totalLength);
    const view = new DataView(output.buffer);
    let offset = 0;
    for (const part of encodedParts) {
        view.setUint32(offset, part.length, false);
        offset += 4;
        output.set(part, offset);
        offset += part.length;
    }
    return output;
}

export type NativeSha256 = (bytes: Uint8Array) => Promise<Uint8Array>;

export function computeCanonicalDomainSeparatedDigest(domain: string, parts: readonly (string | Uint8Array)[]): string;
export function computeCanonicalDomainSeparatedDigest(domain: string, parts: readonly (string | Uint8Array)[], hash: NativeSha256): Promise<string>;
export function computeCanonicalDomainSeparatedDigest(domain: string, parts: readonly (string | Uint8Array)[], hash?: NativeSha256): string | Promise<string> {
    const bytes = encodeCanonicalLengthDelimited([domain, ...parts]);
    return hash ? hash(bytes).then(value => encodeBase64(value, 'base64url')) : encodeBase64(sha256(bytes), 'base64url');
}

/** Private equality commitment at a keyholding resource owner, without exposing the key. */
export function computeCanonicalDomainSeparatedKeyedDigest(
    key: Uint8Array, domain: string, parts: readonly (string | Uint8Array)[],
    encoding: 'base64url' | 'hex' = 'base64url',
): string {
    const digest = hmac(sha256, key, encodeCanonicalLengthDelimited([domain, ...parts]));
    return encoding === 'hex' ? bytesToHex(digest) : encodeBase64(digest, 'base64url');
}

/**
 * Same canonical domain separation as the portable base64url digest, encoded
 * as lowercase hex for incumbent persisted fingerprint seams.
 */
export function computeCanonicalDomainSeparatedHexDigest(
    domain: string,
    parts: readonly (string | Uint8Array)[],
): string {
    return computeSha256HexDigest(encodeCanonicalLengthDelimited([domain, ...parts]));
}
