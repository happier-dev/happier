import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/db';
import { publishedVersionWhere, versionOrder } from './listingSummaries';

const retainedAssetMetadata = {
    publisherAccountId: null,
    publisherByline: '',
    title: '',
    summary: '',
    markdownDescription: '',
    galleryKeys: [],
    tags: [],
    cover: null,
    category: null,
    license: '',
} as const;

/** Preserve historical chat references to published assets without retaining an author identity. */
export async function removeCommunityIndexListingsInTx(tx: Tx, input: Readonly<{ accountId: string; slug?: string }>): Promise<number> {
    const filter = { publisherAccountId: input.accountId, ...(input.slug ? { slug: input.slug } : {}) };
    const removed = await removeNonAssetListingsInTx(tx, filter);
    // Published message pack members survive erasure. Listing screenshots do not.
    await tx.communityIndexListingMedia.deleteMany({ where: { listing: { ...filter, kind: 'asset' } } });
    const retained = await tx.communityIndexListing.updateMany({
        where: { ...filter, kind: 'asset', status: 'live' },
        data: { ...retainedAssetMetadata, galleryKeys: [], tags: [], status: 'erased' },
    });
    // Restriction and withdrawal still govern each stored version after an owner's account disappears.
    const blocked = await tx.communityIndexListing.updateMany({
        where: { ...filter, kind: 'asset' }, data: retainedAssetMetadata,
    });
    return removed + retained.count + blocked.count;
}

/** Remove owned listing data while preserving addresses already reserved by operator Purge. */
async function removeNonAssetListingsInTx(tx: Tx, filter: Readonly<{ publisherAccountId: string; slug?: string }>): Promise<number> {
    const ownedNonAssets = { ...filter, kind: { not: 'asset' } };
    const tombstone = { byteSize: 0n };
    const removed = await tx.communityIndexListing.deleteMany({ where: { ...ownedNonAssets, versions: { none: tombstone } } });

    const retained = await tx.communityIndexListing.findMany({ where: ownedNonAssets, select: { id: true } });
    if (retained.length === 0) return removed.count;
    const listingIds = retained.map(({ id }) => id);
    await tx.communityIndexVersion.deleteMany({ where: { listingId: { in: listingIds }, NOT: tombstone } });
    await finalizePurgedListingsInTx(tx, listingIds);
    return removed.count + retained.length;
}

export async function eraseCommunityIndexAccountInTx(tx: Tx, accountId: string): Promise<boolean> {
    const removed = await removeCommunityIndexListingsInTx(tx, { accountId });
    // Account erasure already holds the exclusive Account row, so FK writers cannot add new adoption to this Account.
    const countedByCatalog = removed > 0 || await tx.account.findFirst({
        where: { id: accountId, OR: [
            { communityIndexUses: { some: { listing: { status: 'live' } } } },
            { communityIndexLikes: { some: { listing: { status: 'live' } } } },
            { communityIndexFollowing: { some: { creator: { communityIndexListings: { some: { status: 'live' } } } } } },
        ] },
        select: { id: true },
    }) !== null;
    await tx.communityIndexUse.deleteMany({ where: { accountId } });
    await tx.communityIndexLike.deleteMany({ where: { accountId } });
    await tx.communityIndexFollow.deleteMany({ where: { OR: [
        { creatorAccountId: accountId }, { followerAccountId: accountId },
    ] } });
    await tx.communityIndexListing.updateMany({ where: { restrictedBy: accountId }, data: { restrictedBy: null } });
    await tx.communityIndexReport.updateMany({
        where: { reporterAccountId: accountId },
        data: { reporterAccountId: null, details: '' },
    });
    return countedByCatalog;
}

/** Legal/abuse purge is the only moderation operation that deletes published pack bytes. */
export async function purgeCommunityIndexListingInTx(tx: Tx, input: Readonly<{ listingId: string; version?: string }>): Promise<boolean> {
    if (input.version !== undefined) {
        const exact = await tx.communityIndexVersion.findUnique({
            where: { listingId_version: { listingId: input.listingId, version: input.version } }, select: { version: true },
        });
        if (exact?.version !== input.version) return false;
        const current = await tx.communityIndexVersion.findFirst({
            where: { listingId: input.listingId, ...publishedVersionWhere }, orderBy: versionOrder, select: { version: true },
        });
        // The operator reviewed this version; the older one that takes its place needs its own review.
        if (current?.version === input.version) {
            await tx.communityIndexListing.update({ where: { id: input.listingId }, data: { verified: false }, select: { id: true } });
        }
    }
    // Retain the immutable version identity so a publisher cannot upload replacement bytes at a purged address.
    // Every published payload is nonempty; zero bytes is the existing row's content-free tombstone.
    await tx.communityIndexVersion.updateMany({
        where: { listingId: input.listingId, ...(input.version === undefined ? {} : { version: input.version }) },
        data: { payloadBytes: Buffer.alloc(0), byteSize: 0n, changelog: '', assetPackMetadata: getActivePrismaRuntime().DbNull },
    });
    const remaining = input.version === undefined ? 0 : await tx.communityIndexVersion.count({ where: { listingId: input.listingId, byteSize: { gt: 0 } } });
    if (remaining === 0) await finalizePurgedListingsInTx(tx, [input.listingId]);
    return true;
}

/** Keep the listing address and operator evidence while removing listing content and engagement. */
async function finalizePurgedListingsInTx(tx: Tx, listingIds: string[]): Promise<void> {
    await tx.communityIndexListing.updateMany({ where: { id: { in: listingIds } }, data: {
        ...retainedAssetMetadata, galleryKeys: [], tags: [], status: 'purged',
        restrictionReason: null, restrictedBy: null, restrictedAt: null,
    } });
    const listing = { listingId: { in: listingIds } };
    await tx.communityIndexListingMedia.deleteMany({ where: listing });
    await tx.communityIndexUse.deleteMany({ where: listing });
    await tx.communityIndexLike.deleteMany({ where: listing });
    await tx.communityIndexReport.updateMany({
        where: { ...listing, status: { in: ['open', 'triaged'] } }, data: { status: 'resolved' },
    });
}
