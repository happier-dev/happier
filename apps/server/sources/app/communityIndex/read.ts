import type { Prisma } from '@prisma/client';
import {
    HAPPIER_COMMUNITY_SOURCE_ID,
    readRegistryAssetMemberBytesV1,
    STORE_WORKFLOW_PUBLICATION_FORMAT_V1,
    projectStoredRegistryWorkflowPublicationV1,
    type CommunityIndexListingUpdatesV1,
    type HappierCatalogV1,
    type RegistryAssetMemberBytesV1,
    type RegistryAssetPackListingV1,
    type RegistryAssetPackPayloadV1,
    type RegistryItemPayloadV1,
    type RegistryItemSummaryV1,
    type RegistryItemV1,
} from '@happier-dev/protocol/registries';

import { makeHttpEntityTag, matchesHttpIfNoneMatch } from '@/app/api/utils/httpEntityTag';
import { publicProfileServerDependencies } from '@/app/account/profile/publicProfileDependencies';
import { readPublicProfileForAccount } from '@/app/account/profile/publicProfileRead';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { readCommunityIndexCatalogTagInTx, writeCommunityIndexCatalogRevisionInTx } from './catalogRevision';
import { listingGallerySelectionFields, readListingGallerySelection } from './listingGallerySelection';

const versionSummaryFields = {
    version: true, assetPackMetadata: true,
} satisfies Prisma.CommunityIndexVersionSelect;
const versionFields = {
    ...versionSummaryFields, id: true, changelog: true, createdAt: true,
} satisfies Prisma.CommunityIndexVersionSelect;
// Purged versions retain their immutable address, with no payload bytes or metadata.
export const publishedVersionWhere = { byteSize: { gt: 0 } } satisfies Prisma.CommunityIndexVersionWhereInput;
export const versionOrder = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.CommunityIndexVersionOrderByWithRelationInput[];
const listingFields = {
    slug: true, kind: true, title: true, summary: true, publisherByline: true, publisherAccountId: true, license: true, updatedAt: true,
    publisher: { select: { _count: { select: { communityIndexFollowers: true } } } },
    _count: { select: { uses: true, likes: true } },
} satisfies Prisma.CommunityIndexListingSelect;

const notFound = { status: 'not_found' } as const;
const liveListing = { status: 'live' } as const;
type Unavailable = typeof notFound | { status: 'restricted'; reason: string };
type Conditional<T> = Unavailable | { status: 'not_modified'; etag: string } | { status: 'ready'; etag: string; value: T };
type IfNoneMatch = string | string[] | undefined;

function availability(listing: { status: string; restrictionReason: string | null } | null, allowRetained = false): Unavailable | null {
    if (listing?.status === 'restricted') return { status: 'restricted', reason: listing.restrictionReason ?? '' };
    if (listing?.status === liveListing.status || allowRetained && listing?.status === 'erased') return null;
    return notFound;
}

function summaryForVersion(
    listing: Prisma.CommunityIndexListingGetPayload<{ select: typeof listingFields }>,
    version: Prisma.CommunityIndexVersionGetPayload<{ select: typeof versionSummaryFields }>,
): RegistryItemSummaryV1 {
    return {
        sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
        kind: listing.kind as RegistryItemSummaryV1['kind'],
        itemId: listing.slug,
        title: listing.title,
        description: listing.summary,
        version: version.version,
        publisher: {
            name: listing.publisherByline,
            ...(listing.publisherAccountId ? { accountId: listing.publisherAccountId } : {}),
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

function conditional<T>(value: T, ifNoneMatch: IfNoneMatch): Conditional<T> {
    const etag = makeHttpEntityTag(JSON.stringify(value));
    if (matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified', etag };
    return { status: 'ready', etag, value };
}

export async function readCommunityIndexCatalog(ifNoneMatch: IfNoneMatch): Promise<Conditional<HappierCatalogV1>> {
    const tag = await inReadSnapshot(readCommunityIndexCatalogTagInTx, { singleStatementRead: true });
    if (tag && matchesHttpIfNoneMatch(ifNoneMatch, tag)) return { status: 'not_modified', etag: tag };
    if (tag === null) await inTx(tx => writeCommunityIndexCatalogRevisionInTx(tx, 'initialize'));
    // A miss assembles the tag and representation from the same snapshot.
    return inReadSnapshot(async tx => {
        const etag = await readCommunityIndexCatalogTagInTx(tx);
        if (etag && matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified', etag };
        const items = (await readLiveListingSummaries(tx)).map(summary => ({ summary }));
        const value = { v: 1, kind: 'happier-catalog', items } satisfies HappierCatalogV1;
        return etag ? { status: 'ready', etag, value } : conditional(value, ifNoneMatch);
    });
}

async function readLiveListingSummaries(tx: Tx, filter?: Prisma.CommunityIndexListingWhereInput): Promise<RegistryItemSummaryV1[]> {
    const listings = await tx.communityIndexListing.findMany({
        where: { ...filter, ...liveListing },
        orderBy: { slug: 'asc' },
        select: { ...listingFields, versions: { where: publishedVersionWhere, select: versionSummaryFields, take: 1, orderBy: versionOrder } },
    });
    return listings.flatMap(listing => listing.versions.map(version => summaryForVersion(listing, version)));
}

export async function readFollowedCommunityIndexListings(followerAccountId: string) {
    return inReadSnapshot(async tx => ({
        listings: await readLiveListingSummaries(tx, {
            publisher: { communityIndexFollowers: { some: { followerAccountId } } },
        }),
    }));
}

async function readCommunityIndexCreatorProfile(tx: Tx, publisherAccountId: string) {
    const profile = await readPublicProfileForAccount(publisherAccountId, process.env, publicProfileServerDependencies, tx);
    if (profile.kind !== 'published') return undefined;
    return {
        profileUrl: profile.view.urls.page,
        ...(profile.view.identity.avatarUrl ? { avatarUrl: profile.view.identity.avatarUrl } : {}),
    };
}

/** The existing Like/Follow owner reads only the signed-in viewer's state, never the public Registry representation. */
export async function readCommunityIndexEngagement(accountId: string, slug: string) {
    return inReadSnapshot(async tx => {
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug },
            select: {
                status: true, restrictionReason: true,
                likes: { where: { accountId }, select: { listingId: true }, take: 1 },
                publisher: { select: { communityIndexFollowers: {
                    where: { followerAccountId: accountId }, select: { creatorAccountId: true }, take: 1,
                } } },
            },
        });
        const unavailable = availability(listing);
        if (unavailable || !listing) return unavailable ?? notFound;
        return {
            liked: listing.likes.length > 0,
            following: (listing.publisher?.communityIndexFollowers.length ?? 0) > 0,
        };
    });
}

export async function readCommunityIndexListing(slug: string, ifNoneMatch: IfNoneMatch, includeCreatorProfile = false) {
    return inReadSnapshot(async tx => {
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug },
            select: {
                ...listingFields, markdownDescription: true, ...listingGallerySelectionFields,
                status: true, restrictionReason: true,
                versions: { where: publishedVersionWhere, select: versionFields, orderBy: versionOrder },
            },
        });
        const unavailable = availability(listing);
        const latest = listing?.versions[0];
        if (unavailable || !listing || !latest) return unavailable ?? notFound;
        const creatorProfile = includeCreatorProfile && listing.publisherAccountId
            ? await readCommunityIndexCreatorProfile(tx, listing.publisherAccountId)
            : undefined;
        return conditional({
            status: 'live' as const,
            summary: summaryForVersion(listing, latest),
            markdownDescription: listing.markdownDescription,
            ...readListingGallerySelection(listing),
            creatorAccountId: listing.publisherAccountId,
            ...(creatorProfile ? { creatorProfile } : {}),
            versions: listing.versions.map(({ version, changelog, createdAt }) => ({ version, changelog, createdAt: createdAt.getTime() })),
        }, ifNoneMatch);
    });
}

/** Installed items need only the current public version or the existing public refusal. */
export async function readCommunityIndexListingUpdates(slugs: readonly string[]): Promise<CommunityIndexListingUpdatesV1> {
    const selected = [...new Set(slugs)];
    if (!selected.length) return { listings: [] };
    return inReadSnapshot(async tx => {
        const listings = await tx.communityIndexListing.findMany({
            where: { slug: { in: selected } },
            select: {
                slug: true, status: true, restrictionReason: true,
                versions: { where: publishedVersionWhere, select: { version: true }, take: 1, orderBy: versionOrder },
            },
        });
        const bySlug = new Map(listings.map(listing => [listing.slug, listing]));
        return { listings: selected.map(slug => {
            const listing = bySlug.get(slug);
            const unavailable = availability(listing ?? null);
            const latest = listing?.versions[0];
            return unavailable || !latest ? { slug, ...(unavailable ?? notFound) }
                : { slug, status: liveListing.status, version: latest.version };
        }) };
    });
}

function decodeVersionPayload(payloadBytes: Uint8Array): RegistryItemPayloadV1 {
    // Publication validates the full payload before inserting the immutable version.
    const payload = JSON.parse(Buffer.from(payloadBytes).toString('utf8')) as RegistryItemPayloadV1;
    if (payload.kind === 'workflow' && 'format' in payload && payload.format === STORE_WORKFLOW_PUBLICATION_FORMAT_V1) {
        return projectStoredRegistryWorkflowPublicationV1(payload);
    }
    return payload;
}

export async function readCommunityIndexVersion(
    slug: string, version: string | undefined, ifNoneMatch: IfNoneMatch, includeCreatorProfile = false,
): Promise<Conditional<RegistryItemV1>> {
    return inReadSnapshot(async tx => {
        const eagerPayload = ifNoneMatch === undefined;
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug },
            select: { ...listingFields, status: true, restrictionReason: true,
                versions: {
                    where: { ...publishedVersionWhere, version },
                    select: eagerPayload ? { ...versionFields, payloadBytes: true } : versionFields,
                    orderBy: versionOrder,
                    take: 1,
                } },
        });
        const unavailable = availability(listing);
        if (unavailable || !listing) return unavailable ?? notFound;
        const exact = listing.versions[0];
        // MySQL installations may use a case-insensitive index collation.
        if (!exact || (version !== undefined && exact.version !== version)) return notFound;
        const summary = summaryForVersion(listing, exact);
        // Refresh cached Workflow responses produced before the current portable projection.
        const projection = listing.kind === 'workflow' ? ['portable-schedules', 'portable-action-inputs'] : [];
        const creatorProfile = includeCreatorProfile && listing.publisherAccountId
            ? await readCommunityIndexCreatorProfile(tx, listing.publisherAccountId)
            : undefined;
        if (creatorProfile) projection.push(JSON.stringify(creatorProfile));
        const etag = makeHttpEntityTag(JSON.stringify([summary, exact.id, exact.createdAt, ...projection]));
        if (matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified', etag };
        const payloadBytes = 'payloadBytes' in exact
            ? exact.payloadBytes
            : (await tx.communityIndexVersion.findUniqueOrThrow({ where: { id: exact.id }, select: { payloadBytes: true } })).payloadBytes;
        return { status: 'ready', etag, value: {
            summary, payload: decodeVersionPayload(payloadBytes), fetchedAt: exact.createdAt.getTime(),
            ...(creatorProfile ? { creatorProfile } : {}),
        } };
    });
}

export async function readPublishedCommunityAssetPackInTx(
    tx: Tx, input: Readonly<{ packId: string; version: string; allowRetained: boolean }>,
): Promise<RegistryAssetPackPayloadV1 | null> {
    const listing = await tx.communityIndexListing.findUnique({
        where: { slug: input.packId },
        select: {
            id: true, slug: true, kind: true, status: true, restrictionReason: true,
            versions: {
                where: { ...publishedVersionWhere, version: input.version },
                select: { version: true, payloadBytes: true },
                take: 1,
            },
        },
    });
    if (!listing || listing.slug !== input.packId || listing.kind !== 'asset' || availability(listing, input.allowRetained)) return null;
    const version = listing.versions[0];
    if (!version || version.version !== input.version) return null;
    const payload = decodeVersionPayload(version.payloadBytes);
    return payload.kind === 'asset' ? payload : null;
}

type PublishedAssetMemberMeta = Readonly<{
    mediaType: RegistryAssetMemberBytesV1['mediaType'];
    etag: string;
}>;
const MAX_PUBLISHED_ASSET_PACK_META_ENTRIES = 512;
const publishedAssetPackMemberMeta = new Map<string, ReadonlyMap<string, PublishedAssetMemberMeta>>();

function rememberPublishedAssetPackMemberMeta(versionId: string, pack: RegistryAssetPackPayloadV1): ReadonlyMap<string, PublishedAssetMemberMeta> {
    const existing = publishedAssetPackMemberMeta.get(versionId);
    if (existing) return existing;
    const members = new Map<string, PublishedAssetMemberMeta>();
    for (const item of pack.items) {
        const member = readRegistryAssetMemberBytesV1({ ...pack, items: [item] }, { version: pack.version, assetId: item.id });
        if (member) {
            members.set(item.id, { mediaType: member.mediaType, etag: makeHttpEntityTag(member.bytes) });
        }
    }
    if (publishedAssetPackMemberMeta.size >= MAX_PUBLISHED_ASSET_PACK_META_ENTRIES) {
        const oldest = publishedAssetPackMemberMeta.keys().next().value;
        if (oldest !== undefined) publishedAssetPackMemberMeta.delete(oldest);
    }
    publishedAssetPackMemberMeta.set(versionId, members);
    return members;
}

export type PublishedCommunityAssetMemberReadResult =
    | Readonly<{ status: 'unavailable' }>
    | Readonly<{ status: 'not_modified'; etag: string; mediaType: string }>
    | Readonly<{ status: 'ready'; etag: string; mediaType: string; bytes: Uint8Array }>;

/** A warm match still proves the exact media belongs to a currently live listing. */
export async function readCommunityIndexListingMediaInTx(
    tx: Tx, input: Readonly<{ slug: string; key: string; ifNoneMatch: IfNoneMatch }>,
): Promise<PublishedCommunityAssetMemberReadResult> {
    const etag = makeHttpEntityTag(input.key);
    const notModified = matchesHttpIfNoneMatch(input.ifNoneMatch, etag);
    const listing = await tx.communityIndexListing.findUnique({
        where: { slug: input.slug, ...liveListing },
        select: { media: { where: { key: input.key }, select: { mediaType: true, contentBytes: !notModified } } },
    });
    const member = listing?.media[0];
    if (!member) return { status: 'unavailable' };
    if (notModified) return { status: 'not_modified', etag, mediaType: member.mediaType };
    return { status: 'ready', etag, mediaType: member.mediaType, bytes: member.contentBytes };
}

export async function readPublishedCommunityAssetMemberInTx(
    tx: Tx,
    input: Readonly<{ packId: string; version: string; assetId: string; allowRetained: boolean; ifNoneMatch?: IfNoneMatch }>,
): Promise<PublishedCommunityAssetMemberReadResult> {
    const eagerPayload = input.ifNoneMatch === undefined;
    const listing = await tx.communityIndexListing.findUnique({
        where: { slug: input.packId },
        select: {
            id: true, slug: true, kind: true, status: true, restrictionReason: true,
            versions: {
                where: { ...publishedVersionWhere, version: input.version },
                select: eagerPayload
                    ? { id: true, version: true, payloadBytes: true }
                    : { id: true, version: true },
                take: 1,
            },
        },
    });
    if (!listing || listing.slug !== input.packId || listing.kind !== 'asset' || availability(listing, input.allowRetained)) {
        return { status: 'unavailable' };
    }
    const version = listing.versions[0];
    if (!version || version.version !== input.version) return { status: 'unavailable' };
    if (!eagerPayload) {
        const cachedMembers = publishedAssetPackMemberMeta.get(version.id);
        if (cachedMembers) {
            const meta = cachedMembers.get(input.assetId);
            if (!meta) return { status: 'unavailable' };
            if (matchesHttpIfNoneMatch(input.ifNoneMatch, meta.etag)) {
                return { status: 'not_modified', etag: meta.etag, mediaType: meta.mediaType };
            }
        }
    }
    const payloadBytes = 'payloadBytes' in version
        ? version.payloadBytes
        : (await tx.communityIndexVersion.findUniqueOrThrow({ where: { id: version.id }, select: { payloadBytes: true } })).payloadBytes;
    const payload = decodeVersionPayload(payloadBytes);
    if (payload.kind !== 'asset') return { status: 'unavailable' };
    const members = rememberPublishedAssetPackMemberMeta(version.id, payload);
    const meta = members.get(input.assetId);
    if (!meta) return { status: 'unavailable' };
    if (!eagerPayload && matchesHttpIfNoneMatch(input.ifNoneMatch, meta.etag)) {
        return { status: 'not_modified', etag: meta.etag, mediaType: meta.mediaType };
    }
    const member = readRegistryAssetMemberBytesV1(payload, { version: input.version, assetId: input.assetId });
    if (!member) return { status: 'unavailable' };
    return { status: 'ready', etag: meta.etag, mediaType: member.mediaType, bytes: member.bytes };
}
