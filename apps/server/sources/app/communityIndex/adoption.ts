import { inTx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/db';
import { writeCommunityIndexCatalogRevisionInTx } from './catalogRevision';

const notFound = { status: 404, body: { error: 'community_index_not_found' } } as const;
function recorded(count: number) {
    return { status: 200, body: { recorded: count > 0 } } as const;
}

export async function recordCommunityIndexAdoption(accountId: string, slug: string, effect: 'use' | 'like' | 'unlike') {
    return inTx(async tx => {
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug, status: 'live' }, select: { id: true },
        });
        if (!listing) return notFound;
        const keys = { listingId: listing.id, accountId };
        let count = 1;
        if (effect === 'unlike') count = (await tx.communityIndexLike.deleteMany({ where: keys })).count;
        else if (effect === 'use') await tx.communityIndexUse.create({ data: keys, select: { listingId: true } });
        else await tx.communityIndexLike.create({ data: keys, select: { listingId: true } });
        if (count) await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
        return recorded(count);
    }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return recorded(0);
        throw error;
    });
}

export async function setCommunityIndexCreatorFollow(followerAccountId: string, creatorAccountId: string, follow: boolean) {
    return inTx(async tx => {
        const keys = { followerAccountId, creatorAccountId };
        let count = 1;
        if (follow) {
            const creator = await tx.communityIndexListing.findFirst({
                where: { publisherAccountId: creatorAccountId, status: 'live' }, select: { id: true },
            });
            if (!creator) return notFound;
            await tx.communityIndexFollow.create({ data: keys, select: { creatorAccountId: true } });
        } else {
            count = (await tx.communityIndexFollow.deleteMany({ where: keys })).count;
        }
        if (count) await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
        return recorded(count);
    }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return recorded(0);
        throw error;
    });
}
