import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from './canonicalJson.js';

const utf8 = new TextEncoder();

/** A MAC under an Account key, which only the person's own devices hold. Each use names its own domain. */
export function createAccountKeyProofV1(domain: string, message: Uint8Array, accountKey: Uint8Array): string {
    const macKey = hmac(sha256, accountKey, utf8.encode(domain));
    try {
        return encodeCanonicalBase64Url(hmac(sha256, macKey, message));
    } finally {
        macKey.fill(0);
    }
}

const proofSchema = () => z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null));

/** One proof under the sender's current Account key. */
export const RequesterAccountKeyProofV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ contentRoot: proofSchema() }),
    z.strictObject({ contentKey: proofSchema() }),
]));
export const ScopedWorkProofsV1Schema = lazyZodSchema(() => z.array(proofSchema()));
export type RequesterAccountKeyProofV1 = z.infer<typeof RequesterAccountKeyProofV1Schema>;
export type AccountProofKeysV1 = Readonly<
    | { contentRoot: Uint8Array; contentKey?: never }
    | { contentKey: Uint8Array; contentRoot?: never }
    | { contentKey?: never; contentRoot?: never }
>;

const domains = {
    contentRoot: 'happier:requester-account-key-proof:content-root:v1',
    contentKey: 'happier:requester-account-key-proof:content-key:v1',
} as const;

/** The exact request as it travels, so absent and undefined fields read the same on both sides. */
function encodeRequest(request: unknown): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput(JSON.parse(JSON.stringify({ request }))));
}

/**
 * Shows that a request made in the person's own name comes from a device of theirs. It covers the whole request, so a
 * proof for one request is worth nothing for another.
 */
export function createRequesterAccountKeyProofV1(request: unknown, keys: AccountProofKeysV1): RequesterAccountKeyProofV1 | undefined {
    if (keys.contentRoot) return { contentRoot: createAccountKeyProofV1(domains.contentRoot, encodeRequest(request), keys.contentRoot) };
    if (keys.contentKey) return { contentKey: createAccountKeyProofV1(domains.contentKey, encodeRequest(request), keys.contentKey) };
    return undefined;
}

export function createScopedWorkProofsV1(request: unknown, keys: readonly Uint8Array[]): string[] {
    const message = encodeRequest(request);
    return keys.map(key => createAccountKeyProofV1(domains.contentRoot, message, key));
}

/** Bind the proof to the raw Machine RPC and its actual destination. */
export function proveMachineRpcAccountRequestV1<T extends object>(
    target: Readonly<{ machineId: string; method: string }>, request: T, keys: AccountProofKeysV1,
): T & Readonly<{ accountKeyProof?: RequesterAccountKeyProofV1 }> {
    const accountKeyProof = createRequesterAccountKeyProofV1({ kind: 'machine_rpc', ...target, request }, keys);
    return accountKeyProof ? { ...request, accountKeyProof } : request;
}
