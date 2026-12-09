import { readStoredContentPublicShareSecretV1 } from '../../sharing/storedContentPublicShareV1.js';
import type { ArtifactPublicLinkIssuedV1 } from './artifactPublicLinkActions.js';

export type ReviewLinkMaterialV1 = Pick<ArtifactPublicLinkIssuedV1, 'lookupId' | 'secret'>;
export type ReviewLinkMaterialTargetV1 = Readonly<{ artifactId: string; shareId: string }>;
export type ReviewLinkMaterialResolverV1 = (
    link: ReviewLinkMaterialTargetV1,
    signal?: AbortSignal,
) => Promise<ReviewLinkMaterialV1 | null>;

export type ReviewLinkMaterialRegistryV1 = Readonly<{
    remember(artifactId: string, link: ArtifactPublicLinkIssuedV1): void;
    forget(shareId: string): void;
    resolve: ReviewLinkMaterialResolverV1;
}>;

const DEFAULT_MAX_RETAINED_REVIEW_LINKS = 64;

/**
 * Parses a public share URL (`/s/:lookupId#k=<secret>`) into the `{ lookupId, secret }` pair
 * needed to seal a review Discussion DEK when enabling comments on an existing E2EE link.
 */
export function parsePublicShareUrlMaterialV1(rawUrl: string): ReviewLinkMaterialV1 | null {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return null;
    }
    const secret = readStoredContentPublicShareSecretV1(parsed.hash);
    const match = /^\/s\/([^/]+)\/?$/u.exec(parsed.pathname);
    if (!secret || !match) return null;
    try {
        const lookupId = decodeURIComponent(match[1]!);
        return lookupId ? { lookupId, secret } : null;
    } catch {
        return null;
    }
}

/**
 * In-memory per-host registry of anonymous public links issued in the current session.
 * Never persisted and never crosses artifact boundaries; cleared on revoke or bounded LRU eviction.
 */
export function createReviewLinkMaterialRegistry(options?: Readonly<{
    maxEntries?: number;
}>): ReviewLinkMaterialRegistryV1 {
    const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_RETAINED_REVIEW_LINKS);
    const entries = new Map<string, Readonly<{ artifactId: string; lookupId: string; secret: string }>>();

    return {
        remember(artifactId, link) {
            if (link.audience !== 'anonymous') return;
            entries.delete(link.shareId);
            entries.set(link.shareId, { artifactId, lookupId: link.lookupId, secret: link.secret });
            while (entries.size > maxEntries) {
                const oldest = entries.keys().next().value;
                if (oldest === undefined) break;
                entries.delete(oldest);
            }
        },
        forget(shareId) {
            entries.delete(shareId);
        },
        async resolve(link, signal) {
            signal?.throwIfAborted();
            const found = entries.get(link.shareId);
            if (!found || found.artifactId !== link.artifactId) return null;
            return { lookupId: found.lookupId, secret: found.secret };
        },
    };
}

/**
 * Composes an explicit caller/view-scoped resolver (e.g. share sheet `issued.current` or CLI URL flag)
 * with the host's in-memory issued-link registry.
 */
export function resolveReviewLinkMaterialWithFallback(
    primary: ReviewLinkMaterialResolverV1 | undefined,
    registry: ReviewLinkMaterialRegistryV1,
): ReviewLinkMaterialResolverV1 {
    return async (link, signal) => {
        signal?.throwIfAborted();
        if (primary) {
            const resolved = await primary(link, signal);
            signal?.throwIfAborted();
            if (resolved) return resolved;
        }
        return registry.resolve(link, signal);
    };
}
