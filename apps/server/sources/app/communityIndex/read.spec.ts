import { describe, expect, it, vi } from 'vitest';

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock('@/storage/inTx', () => ({
    inReadSnapshot: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({ communityIndexListing: { findMany } }),
}));

import { readCommunityIndexCatalog, readFollowedCommunityIndexListings } from './read';

describe('Community Index summary publisher.accountId producer (B7)', () => {
    it('exposes creator accountId on live catalog and following summaries and omits it when null', async () => {
        const updatedAt = new Date('2026-12-06T12:00:00Z');
        findMany.mockResolvedValue([
            {
                slug: 'weekly-review',
                kind: 'workflow',
                title: 'Weekly Review',
                summary: 'Automated review',
                publisherByline: 'Weekly Author',
                publisherAccountId: 'acct_creator_1',
                license: 'CC0-1.0',
                updatedAt,
                publisher: { _count: { communityIndexFollowers: 4 } },
                _count: { uses: 12, likes: 3 },
                versions: [{ id: 'v1', version: '1.0.0', changelog: null, createdAt: updatedAt, assetPackMetadata: null }],
            },
            {
                slug: 'archived-author',
                kind: 'asset',
                title: 'Orphan Pack',
                summary: 'Legacy pack',
                publisherByline: 'Former Author',
                publisherAccountId: null,
                license: 'MIT',
                updatedAt,
                publisher: null,
                _count: { uses: 2, likes: 0 },
                versions: [{ id: 'v2', version: '1.0.0', changelog: null, createdAt: updatedAt, assetPackMetadata: { itemType: 'emoji', itemCount: 5 } }],
            },
        ]);

        const catalog = await readCommunityIndexCatalog(undefined);
        expect(catalog.status).toBe('ready');
        if (catalog.status !== 'ready') return;
        expect(catalog.value.items[0]?.summary.publisher).toEqual({
            name: 'Weekly Author',
            accountId: 'acct_creator_1',
        });
        expect(catalog.value.items[1]?.summary.publisher).toEqual({
            name: 'Former Author',
        });

        const followed = await readFollowedCommunityIndexListings('acct_reader_1');
        expect(followed.listings[0]?.publisher).toEqual({
            name: 'Weekly Author',
            accountId: 'acct_creator_1',
        });
    });
});
