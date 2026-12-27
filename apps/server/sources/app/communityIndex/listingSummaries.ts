import type { Prisma } from '@prisma/client';
import {
    HAPPIER_COMMUNITY_SOURCE_ID,
    type RegistryAssetPackListingV1,
    type RegistryItemSummaryV1,
} from '@happier-dev/protocol/registries';

import type { Tx } from '@/storage/inTx';
import { listingGallerySelectionFields, readListingGallerySelection } from './listingGallerySelection';

/**
 * The Community Index's one live-listing projection: the summary every Store card reads (catalogue, followed
 * creators, a listing's page, a creator's Published in Store). It imports no reader of its own, so the profile read
 * can use it without a cycle through the listing read.
 */
export const versionSummaryFields = {
    version: true, assetPackMetadata: true,
} satisfies Prisma.CommunityIndexVersionSelect;
// Purged versions retain their immutable address, with no payload bytes or metadata.
export const publishedVersionWhere = { byteSize: { gt: 0 } } satisfies Prisma.CommunityIndexVersionWhereInput;
export const versionOrder = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.CommunityIndexVersionOrderByWithRelationInput[];
export const listingFields = {
    slug: true, kind: true, title: true, summary: true, category: true, publisherByline: true, publisherAccountId: true, license: true, updatedAt: true, verified: true,
    publisher: { select: { _count: { select: { communityIndexFollowers: true } } } },
    _count: { select: { uses: true, likes: true } },
} satisfies Prisma.CommunityIndexListingSelect;

const liveListing = { status: 'live' } as const;

export function summaryForVersion(
    listing: Prisma.CommunityIndexListingGetPayload<{ select: typeof listingFields }>,
    version: Prisma.CommunityIndexVersionGetPayload<{ select: typeof versionSummaryFields }>,
): RegistryItemSummaryV1 {
    return {
        sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
        kind: listing.kind as RegistryItemSummaryV1['kind'],
        itemId: listing.slug,
        title: listing.title,
        description: listing.summary,
        ...(listing.category ? { category: listing.category } : {}),
        version: version.version,
        publisher: {
            name: listing.publisherByline,
            ...(listing.publisherAccountId ? { accountId: listing.publisherAccountId } : {}),
            ...(listing.verified ? { verification: 'happier-reviewed' as const } : {}),
        },
        license: listing.license,
        updatedAt: listing.updatedAt.getTime(),
        ...(version.assetPackMetadata === null ? {} : {
            assetPackMetadata: version.assetPackMetadata as RegistryAssetPackListingV1,
        }),
        adoption: {
            uses: listing._count.uses,
            likes: listing._count.likes,
            followers: listing.publisher?._count.communityIndexFollowers ?? 0,
        },
    };
}

export async function readLiveListingSummaries(tx: Tx, filter?: Prisma.CommunityIndexListingWhereInput): Promise<RegistryItemSummaryV1[]> {
    const listings = await tx.communityIndexListing.findMany({
        where: { ...filter, ...liveListing },
        orderBy: { slug: 'asc' },
        select: { ...listingFields, versions: { where: publishedVersionWhere, select: versionSummaryFields, take: 1, orderBy: versionOrder } },
    });
    return listings.flatMap(listing => listing.versions.map(version => summaryForVersion(listing, version)));
}

/** Live listings as cards draw them: the summary and the listing's selected cover, in one read. */
export async function readLiveListingCards(tx: Tx, filter: Prisma.CommunityIndexListingWhereInput): Promise<Array<Readonly<{
    summary: RegistryItemSummaryV1;
    cover: string | null;
}>>> {
    const listings = await tx.communityIndexListing.findMany({
        where: { ...filter, ...liveListing },
        orderBy: { slug: 'asc' },
        select: {
            ...listingFields, ...listingGallerySelectionFields,
            versions: { where: publishedVersionWhere, select: versionSummaryFields, take: 1, orderBy: versionOrder },
        },
    });
    return listings.flatMap(listing => listing.versions.map(version => ({
        summary: summaryForVersion(listing, version),
        cover: readListingGallerySelection(listing).cover,
    })));
}
