import { deriveResourceOwnerKeyV1, makeOwnedResourceIdV1, recognizesOwnedResourceIdV1 } from '../crypto/keyDerivation.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from '../zodRuntimePolicy.js';
import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';

/** Public non-content identity, never an approval body or a credential. */
export const ArtifactIdScopeV1Schema = z.strictObject({
    v: z.literal(1),
    sourceId: z.string().check(z.uuid()),
});
export type ArtifactIdScopeV1 = z.infer<typeof ArtifactIdScopeV1Schema>;

/** Version 8, variant a is reserved for authenticated Account-scoped creates. */
export function deriveAccountScopedArtifactIdV1(accountId: string, sourceId: string): string {
    const digest = computeCanonicalDomainSeparatedHexDigest('happier.artifact.account-scoped-id.v1', [accountId, sourceId]);
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

/** A stable source identity. Plain Accounts supply null and have no client content key. */
export function derivePrivateArtifactSourceIdV1(occurrence: string, accountContentKey: Uint8Array | null): string {
    const input = utf8ToBytes(occurrence);
    const bytes = (accountContentKey === null ? sha1(input) : hmac(sha256, accountContentKey, input)).subarray(0, 16);
    bytes[6] = (bytes[6]! & 0x0f) | 0x50;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function deriveAccountPrivateArtifactCreateIdentityV1(accountId: string, occurrence: string, accountContentKey: Uint8Array | null) {
    const sourceId = derivePrivateArtifactSourceIdV1(JSON.stringify([accountId, occurrence]), accountContentKey);
    return { artifactId: deriveAccountScopedArtifactIdV1(accountId, sourceId), idScope: { v: 1, sourceId } satisfies ArtifactIdScopeV1 };
}

const artifactIdPurpose = 'library-item';

export function makeOwnedLibraryArtifactIdV1(contentRoot: Uint8Array, input: ((length: number) => Uint8Array)
    | readonly [accountId: string, source: string]): string {
    const key = deriveResourceOwnerKeyV1(contentRoot, artifactIdPurpose);
    try {
        if (typeof input === 'function') return makeOwnedResourceIdV1(artifactIdPurpose, key, input);
        const [accountId, source] = input;
        const digest = hmac(sha256, key, utf8ToBytes(`happier:library-item:source:v1\0${JSON.stringify([accountId, source])}`));
        try { return makeOwnedResourceIdV1(artifactIdPurpose, key, length => digest.subarray(0, length)); }
        finally { digest.fill(0); }
    } finally { key.fill(0); }
}

/** Source-addressed items keep their original ID across recovery-key replacements. */
export function selectOriginalArtifactContentRootV1(
    currentRoot: Uint8Array, history: Readonly<{ predecessorContentRoots: readonly Uint8Array[] }> | undefined,
): Uint8Array {
    return history?.predecessorContentRoots[0] ?? currentRoot;
}

export function recognizesOwnedLibraryArtifactIdV1(contentRoot: Uint8Array, artifactId: string): boolean {
    const key = deriveResourceOwnerKeyV1(contentRoot, artifactIdPurpose);
    try { return recognizesOwnedResourceIdV1(artifactIdPurpose, key, artifactId); }
    finally { key.fill(0); }
}

/** Check every new Artifact, regardless of its claimed or encrypted kind. */
export function artifactIdScopeMatchesAccountV1(input: Readonly<{
    artifactId: string; accountId: string; idScope?: unknown;
}>): boolean {
    const reserved = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.artifactId);
    if (input.idScope === undefined) return !reserved;
    const scope = ArtifactIdScopeV1Schema.safeParse(input.idScope);
    return scope.success && input.artifactId === deriveAccountScopedArtifactIdV1(input.accountId, scope.data.sourceId);
}

/** One exact-lookup owner for new identities and retained owner consent. */
export async function resolveAccountScopedArtifactIdV1<Artifact extends { access?: string }>(input: Readonly<{
    accountId: string; sourceId: string; read: (artifactId: string) => Promise<Artifact | null>;
    /** Exact results in input order. Missing rows are fulfilled with null. */
    readMany?: (artifactIds: readonly string[]) => Promise<readonly PromiseSettledResult<Artifact | null>[]>;
}>): Promise<Readonly<{ artifactId: string; idScope: ArtifactIdScopeV1 | undefined; artifact: Artifact | null }>> {
    const artifactId = deriveAccountScopedArtifactIdV1(input.accountId, input.sourceId);
    const idScope: ArtifactIdScopeV1 = { v: 1, sourceId: input.sourceId };
    if (artifactId === input.sourceId) {
        const artifact = await input.read(artifactId);
        return { artifactId, idScope, artifact };
    }
    // Issue the canonical scoped lookup and legacy fallback lookup concurrently
    // while retaining canonical-first precedence for both results and errors.
    const [scopedOutcome, legacyOutcome] = await (input.readMany
        ? input.readMany([artifactId, input.sourceId])
        : Promise.allSettled([input.read(artifactId), input.read(input.sourceId)]));
    if (scopedOutcome.status === 'rejected') throw scopedOutcome.reason;
    if (scopedOutcome.value) return { artifactId, idScope, artifact: scopedOutcome.value };
    if (legacyOutcome.status === 'rejected') throw legacyOutcome.reason;
    const legacy = legacyOutcome.value;
    return legacy?.access === 'owner'
        ? { artifactId: input.sourceId, idScope: undefined, artifact: legacy }
        : { artifactId, idScope, artifact: null };
}
