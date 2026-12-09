import { describe, expect, it, vi } from 'vitest';
import { openPublicShareDataKeyV1, sealPublicShareDataKeyV1 } from '../../crypto/publicShareEncryptedDataKeyEnvelopeV0.js';
import {
    createReviewLinkMaterialRegistry,
    parsePublicShareUrlMaterialV1,
    resolveReviewLinkMaterialWithFallback,
} from './reviewLinkMaterialStore.js';

const validSecret = 'A'.repeat(43);
const otherSecret = 'B'.repeat(43);

describe('reviewLinkMaterialStore', () => {
    it('remembers issued anonymous link material per artifactId + shareId and resolves it for review activation', async () => {
        const registry = createReviewLinkMaterialRegistry();
        registry.remember('artifact-1', {
            lookupId: 'lookup-1',
            secret: validSecret,
            shareId: 'share-1',
            url: `https://share.example.test/s/lookup-1#k=${validSecret}`,
            audience: 'anonymous',
        });

        await expect(registry.resolve({ artifactId: 'artifact-1', shareId: 'share-1' })).resolves.toEqual({
            lookupId: 'lookup-1',
            secret: validSecret,
        });
        // Never leaks material across artifacts.
        await expect(registry.resolve({ artifactId: 'artifact-2', shareId: 'share-1' })).resolves.toBeNull();
        // Ignores signed-in links (anonymous public review only).
        registry.remember('artifact-1', {
            lookupId: 'lookup-signed',
            secret: otherSecret,
            shareId: 'share-signed',
            url: `https://share.example.test/s/lookup-signed#k=${otherSecret}`,
            audience: 'signed_in',
        });
        await expect(registry.resolve({ artifactId: 'artifact-1', shareId: 'share-signed' })).resolves.toBeNull();
    });

    it('forgets material on revoke and bounds retained entries', async () => {
        const registry = createReviewLinkMaterialRegistry({ maxEntries: 2 });
        registry.remember('a1', { lookupId: 'l1', secret: validSecret, shareId: 's1', url: 'https://x/s/l1', audience: 'anonymous' });
        registry.remember('a2', { lookupId: 'l2', secret: validSecret, shareId: 's2', url: 'https://x/s/l2', audience: 'anonymous' });
        registry.remember('a3', { lookupId: 'l3', secret: validSecret, shareId: 's3', url: 'https://x/s/l3', audience: 'anonymous' });

        // Oldest entry evicted when maxEntries exceeded.
        await expect(registry.resolve({ artifactId: 'a1', shareId: 's1' })).resolves.toBeNull();
        await expect(registry.resolve({ artifactId: 'a2', shareId: 's2' })).resolves.toEqual({ lookupId: 'l2', secret: validSecret });

        registry.forget('s2');
        await expect(registry.resolve({ artifactId: 'a2', shareId: 's2' })).resolves.toBeNull();
    });

    it('prefers an explicit host resolver and falls back to the in-memory registry', async () => {
        const registry = createReviewLinkMaterialRegistry();
        registry.remember('artifact-1', {
            lookupId: 'lookup-registry',
            secret: validSecret,
            shareId: 'share-1',
            url: `https://share.example.test/s/lookup-registry#k=${validSecret}`,
            audience: 'anonymous',
        });

        const hostResolver = vi.fn(async ({ shareId }: Readonly<{ artifactId: string; shareId: string }>) =>
            shareId === 'share-host' ? { lookupId: 'lookup-host', secret: otherSecret } : null,
        );
        const resolve = resolveReviewLinkMaterialWithFallback(hostResolver, registry);

        await expect(resolve({ artifactId: 'artifact-1', shareId: 'share-host' })).resolves.toEqual({
            lookupId: 'lookup-host',
            secret: otherSecret,
        });
        await expect(resolve({ artifactId: 'artifact-1', shareId: 'share-1' })).resolves.toEqual({
            lookupId: 'lookup-registry',
            secret: validSecret,
        });
        expect(hostResolver).toHaveBeenCalledTimes(2);
    });

    it('parses public share URLs into lookupId + fragment secret and seals a recoverable review DEK', async () => {
        const parsed = parsePublicShareUrlMaterialV1(`https://share.example.test/s/my%20lookup#k=${validSecret}`);
        expect(parsed).toEqual({ lookupId: 'my lookup', secret: validSecret });
        expect(parsePublicShareUrlMaterialV1('https://share.example.test/s/no-fragment')).toBeNull();
        expect(parsePublicShareUrlMaterialV1('not-a-url')).toBeNull();

        // Seal a review Discussion DEK with the resolved secret and verify a guest with the fragment can open it.
        const reviewDek = new Uint8Array(32).fill(7);
        const sealed = sealPublicShareDataKeyV1({
            dataKey: reviewDek,
            secret: parsed!.secret,
            randomBytes: length => new Uint8Array(length).fill(3),
        });
        const opened = openPublicShareDataKeyV1({ encryptedDataKey: sealed, secret: validSecret });
        expect(opened).toEqual(reviewDek);
    });
});
