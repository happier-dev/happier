import tweetnacl from 'tweetnacl';

import {
    createRequesterAccountKeyProofV1,
    createScopedWorkProofsV1,
    RequesterAccountKeyProofV1Schema,
    type AccountProofKeysV1,
    type RequesterAccountKeyProofV1,
} from './accountKeyProofCreationV1.js';

export * from './accountKeyProofCreationV1.js';

const utf8 = new TextEncoder();

export function matchesAccountKeyProofV1(proof: string | undefined, expected: string): boolean {
    return proof !== undefined && tweetnacl.verify(utf8.encode(proof), utf8.encode(expected));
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

export type ScopedWorkProofV1 = Readonly<{ request: unknown; proofs: readonly string[] }>;

export function verifyScopedWorkProofsV1(input: ScopedWorkProofV1 & Readonly<{ key: Uint8Array }>): boolean {
    if (!input.proofs.length) return false;
    const [expected] = createScopedWorkProofsV1(input.request, [input.key]);
    return expected !== undefined && input.proofs.some(proof => matchesAccountKeyProofV1(proof, expected));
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
