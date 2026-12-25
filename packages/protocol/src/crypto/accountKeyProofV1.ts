import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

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

export function matchesAccountKeyProofV1(proof: string | undefined, expected: string): boolean {
    return proof !== undefined && tweetnacl.verify(utf8.encode(proof), utf8.encode(expected));
}

const proofSchema = () => z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null));

/** One proof under the sender's current Account key. */
export const RequesterAccountKeyProofV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ contentRoot: proofSchema() }),
    z.strictObject({ contentKey: proofSchema() }),
]));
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

/** True when any key the receiver accepts made this request's proof. */
export function verifyRequesterAccountKeyProofV1(input: Readonly<{
    request: unknown; proof: RequesterAccountKeyProofV1 | undefined; accepts: AccountProofKeysV1;
}>): boolean {
    const { proof } = input;
    if (!proof) return false;
    const expected = createRequesterAccountKeyProofV1(input.request, input.accepts);
    if (!expected) return false;
    return 'contentRoot' in expected
        ? 'contentRoot' in proof && matchesAccountKeyProofV1(proof.contentRoot, expected.contentRoot)
        : 'contentKey' in proof && matchesAccountKeyProofV1(proof.contentKey, expected.contentKey);
}

/** Bind the proof to the raw Machine RPC and its actual destination. */
export function proveMachineRpcAccountRequestV1<T extends object>(
    target: Readonly<{ machineId: string; method: string }>, request: T, keys: AccountProofKeysV1,
): T & Readonly<{ accountKeyProof?: RequesterAccountKeyProofV1 }> {
    const accountKeyProof = createRequesterAccountKeyProofV1({ kind: 'machine_rpc', ...target, request }, keys);
    return accountKeyProof ? { ...request, accountKeyProof } : request;
}

export function readProvenMachineRpcAccountRequestV1(target: Readonly<{ machineId: string; method: string }>, input: unknown): Readonly<{
    request: Readonly<{ kind: 'machine_rpc'; machineId: string; method: string; request: Readonly<Record<string, unknown>> }> | null;
    proof?: RequesterAccountKeyProofV1;
}> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { request: null };
    const { accountKeyProof, ...request } = input as Readonly<Record<string, unknown>>;
    const parsed = RequesterAccountKeyProofV1Schema.safeParse(accountKeyProof);
    return { request: { kind: 'machine_rpc', ...target, request }, ...(parsed.success ? { proof: parsed.data } : {}) };
}
