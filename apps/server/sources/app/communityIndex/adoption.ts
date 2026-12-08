import { inTx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/db';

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
        if (effect === 'unlike') return recorded((await tx.communityIndexLike.deleteMany({ where: keys })).count);
        if (effect === 'use') await tx.communityIndexUse.create({ data: keys, select: { listingId: true } });
        else await tx.communityIndexLike.create({ data: keys, select: { listingId: true } });
        return recorded(1);
    }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return recorded(0);
        throw error;
    });
}

export async function setCommunityIndexCreatorFollow(followerAccountId: string, creatorAccountId: string, follow: boolean) {
    return inTx(async tx => {
        const keys = { followerAccountId, creatorAccountId };
        if (!follow) return recorded((await tx.communityIndexFollow.deleteMany({ where: keys })).count);
        const creator = await tx.communityIndexListing.findFirst({
            where: { publisherAccountId: creatorAccountId, status: 'live' }, select: { id: true },
        });
        if (!creator) return notFound;
        await tx.communityIndexFollow.create({ data: keys, select: { creatorAccountId: true } });
        return recorded(1);
    }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return recorded(0);
        throw error;
    });
}
