import type { Tx } from '@/storage/inTx';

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
    const removed = await tx.communityIndexListing.deleteMany({ where: { ...filter, kind: { not: 'asset' } } });
    // Published message pack members survive erasure. Listing screenshots do not.
    await tx.communityIndexListingMedia.deleteMany({ where: { listing: { ...filter, kind: 'asset' } } });
    const retained = await tx.communityIndexListing.updateMany({
        where: { ...filter, kind: 'asset', status: 'live' },
        data: { ...retainedAssetMetadata, galleryKeys: [], tags: [], status: 'erased' },
    });
    // Restriction and withdrawal still govern each stored version after an owner's account disappears.
    const blocked = await tx.communityIndexListing.updateMany({
        where: { ...filter, kind: 'asset' }, data: { ...retainedAssetMetadata, galleryKeys: [], tags: [] },
    });
    return removed.count + retained.count + blocked.count;
}

export async function eraseCommunityIndexAccountInTx(tx: Tx, accountId: string): Promise<void> {
    await removeCommunityIndexListingsInTx(tx, { accountId });
    await tx.communityIndexListing.updateMany({ where: { restrictedBy: accountId }, data: { restrictedBy: null } });
    await tx.communityIndexReport.updateMany({
        where: { reporterAccountId: accountId },
        data: { reporterAccountId: null, details: '' },
    });
}
