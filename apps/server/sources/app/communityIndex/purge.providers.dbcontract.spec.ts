import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres } from '@/storage/db';
import { publishCommunityIndexListing } from './publish';
import { moderateCommunityIndex } from './moderation';
import { readPublishedCommunityAssetMemberInTx } from './read';
import { inReadSnapshot } from '@/storage/inTx';

const provider = getDbProviderFromEnv(process.env, 'postgres');

describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('Community Index purge exact identities on native providers', () => {
    let connected = false;
    beforeAll(async () => {
        const target = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!target || process.env.DATABASE_URL !== target) throw new Error('Use the disposable native DB-contract harness');
        if (provider === 'mysql') await initDbMysql(); else initDbPostgres();
        await db.$connect();
        connected = true;
    });
    afterAll(async () => { if (connected) await db.$disconnect(); });

    it('refuses case-folded slug and version addresses without deleting bytes, then purges the exact address', async () => {
        const operator = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner', encryptionMode: 'plain' } });
        const publisher = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const slug = `guard-${randomUUID()}`;
        const publication = await publishCommunityIndexListing(publisher.id, {
            slug, version: 'v1', kind: 'asset', title: 'Wave', summary: '', markdownDescription: '',
            galleryKeys: ['wave'], tags: [], cover: 'wave', category: null, license: 'CC0-1.0', publisherByline: 'Publisher',
            payload: { kind: 'asset', version: 'v1', itemType: 'sticker', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
                contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] },
        }, process.env);
        expect(publication.status).toBe(201);
        const stored = await db.communityIndexVersion.findFirstOrThrow({ where: { listing: { slug } } });
        // MySQL's listing slug inherits utf8mb4_unicode_ci; its version column uses utf8mb4_bin.
        const foldedSlug = await db.communityIndexListing.findUnique({ where: { slug: slug.toUpperCase() } });
        const foldedVersion = await db.communityIndexVersion.findUnique({ where: { listingId_version: { listingId: stored.listingId, version: 'V1' } } });
        if (provider === 'mysql') {
            expect(foldedSlug?.id).toBe(stored.listingId);
        } else {
            expect(foldedSlug).toBeNull();
        }
        expect(foldedVersion).toBeNull();
        for (const address of [{ slug: slug.toUpperCase(), version: 'v1' }, { slug, version: 'V1' }]) {
            expect(await moderateCommunityIndex(operator.id, { operation: 'purge', ...address, reason: 'legal removal' }))
                .toEqual({ status: 404, body: { error: 'community_index_not_found' } });
            const unchanged = await db.communityIndexVersion.findUniqueOrThrow({ where: { id: stored.id } });
            expect(Buffer.from(unchanged.payloadBytes)).toEqual(Buffer.from(stored.payloadBytes));
            expect(unchanged.byteSize).toBe(stored.byteSize);
        }
        expect(await db.homeAdministrationEvent.count({ where: { targetId: stored.listingId, action: 'community_index.listing.purged' } })).toBe(0);
        expect(await moderateCommunityIndex(operator.id, { operation: 'purge', slug, version: 'v1', reason: 'legal removal' }))
            .toEqual({ status: 200, body: { ok: true } });
        const cleared = await db.communityIndexVersion.findUniqueOrThrow({ where: { id: stored.id } });
        expect(cleared.payloadBytes.byteLength).toBe(0);
        expect(cleared).toMatchObject({ byteSize: 0n, assetPackMetadata: null });
        expect(await inReadSnapshot(tx => readPublishedCommunityAssetMemberInTx(tx, {
            packId: slug, version: 'v1', assetId: 'wave', allowRetained: true,
        }))).toEqual({ status: 'unavailable' });
    });
});
