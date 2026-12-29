import type { Prisma } from '@prisma/client';
import {
    HAPPIER_COMMUNITY_SOURCE_ID,
    type RegistryAssetPackListingV1,
    type RegistryItemPayloadV1,
    type RegistryItemSummaryV1,
    type RegistryThemeListingV1,
} from '@happier-dev/protocol/registries';

import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { listingGallerySelectionFields, readListingGallerySelection } from './listingGallerySelection';

/**
 * The Community Index's one live-listing projection: the summary every Store card reads (catalogue, followed
 * creators, a listing's page, a creator's Published in Store). It imports no reader of its own, so the profile read
 * can use it without a cycle through the listing read.
 */
export const versionSummaryFields = {
    id: true, version: true, assetPackMetadata: true,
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

export function themeMetadataForPayload(payload: RegistryItemPayloadV1): RegistryThemeListingV1 | undefined {
    return payload.kind === 'theme' ? payload.listing : undefined;
}

/** Theme listing metadata lives in the immutable version body.
 * Read just the selected live Theme versions in batches, never older versions or other kinds.
 */
export async function readSelectedThemeMetadata(tx: Tx, listings: readonly {
    kind: string; versions: readonly { id: string }[];
}[]): Promise<Map<string, RegistryThemeListingV1>> {
    const ids = listings.flatMap(({ kind, versions }) => kind === 'theme' ? versions.map(({ id }) => id) : []);
    const metadata = new Map<string, RegistryThemeListingV1>();
    for (const batch of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 0 })) {
        const versions = await tx.communityIndexVersion.findMany({
            where: { id: { in: [...batch] } },
            select: { id: true, payloadBytes: true },
        });
        for (const { id, payloadBytes } of versions) {
            const payload = JSON.parse(Buffer.from(payloadBytes).toString('utf8')) as RegistryItemPayloadV1;
            const themeMetadata = themeMetadataForPayload(payload);
            if (themeMetadata) metadata.set(id, themeMetadata);
        }
    }
    return metadata;
}

export function summaryForVersion(
    listing: Prisma.CommunityIndexListingGetPayload<{ select: typeof listingFields }>,
    version: Prisma.CommunityIndexVersionGetPayload<{ select: typeof versionSummaryFields }>,
    themeMetadata?: RegistryThemeListingV1,
): RegistryItemSummaryV1 {
    return {
        sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
        kind: listing.kind as RegistryItemSummaryV1['kind'],
        itemId: listing.slug,
        // Retained packs can still be reviewed after erasure clears their title and byline.
        title: listing.title || listing.slug,
        description: listing.summary,
        ...(listing.category ? { category: listing.category } : {}),
        version: version.version,
        ...(listing.publisherByline ? {
            publisher: {
                name: listing.publisherByline,
                ...(listing.publisherAccountId ? { accountId: listing.publisherAccountId } : {}),
                ...(listing.verified ? { verification: 'happier-reviewed' as const } : {}),
            },
        } : {}),
        license: listing.license,
        updatedAt: listing.updatedAt.getTime(),
        ...(version.assetPackMetadata === null ? {} : {
            assetPackMetadata: version.assetPackMetadata as RegistryAssetPackListingV1,
        }),
        ...(themeMetadata ? { themeMetadata } : {}),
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
    const themeMetadata = await readSelectedThemeMetadata(tx, listings);
    return listings.flatMap(listing => listing.versions.map(version => summaryForVersion(listing, version, themeMetadata.get(version.id))));
}

/** Live listings as cards draw them: the summary and the listing's selected cover. */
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
    const themeMetadata = await readSelectedThemeMetadata(tx, listings);
    return listings.flatMap(listing => listing.versions.map(version => ({
        summary: summaryForVersion(listing, version, themeMetadata.get(version.id)),
        cover: readListingGallerySelection(listing).cover,
    })));
}
