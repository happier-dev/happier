import type { Prisma } from '@prisma/client';
import { ENGLISH_WORK_MAP_LABELS_V1, projectWorkMapV1 } from '@happier-dev/protocol/workflows/workMapProjectionV1';
import {
    CommunityIndexListingDetailsV1Schema,
    readRegistryAssetMemberBytesV1,
    STORE_WORKFLOW_PUBLICATION_FORMAT_V1,
    projectStoredRegistryWorkflowPublicationV1,
    type CommunityIndexListingUpdatesV1,
    type HappierCatalogV1,
    type RegistryAssetMemberBytesV1,
    type RegistryItemPayloadV1,
    type RegistryKindV1,
    type RegistryItemV1,
} from '@happier-dev/protocol/registries';

import { makeHttpEntityTag, matchesHttpIfNoneMatch } from '@/app/api/utils/httpEntityTag';
import { publicProfileServerDependencies } from '@/app/account/profile/publicProfileDependencies';
import { readPublicProfileForAccount } from '@/app/account/profile/publicProfileRead';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { readCommunityIndexCatalogTagInTx, writeCommunityIndexCatalogRevisionInTx } from './catalogRevision';
import { listingGallerySelectionFields, readListingGalleryMediaInTx, readListingGallerySelection } from './listingGallerySelection';
import {
    listingFields, publishedVersionWhere, readLiveListingSummaries, readSelectedThemeMetadata, summaryForVersion, themeMetadataForPayload, versionOrder, versionSummaryFields,
} from './listingSummaries';

const versionFields = {
    ...versionSummaryFields, changelog: true, createdAt: true,
} satisfies Prisma.CommunityIndexVersionSelect;

const notFound = { status: 'not_found' } as const;
const liveListing = { status: 'live' } as const;
type Unavailable = typeof notFound | { status: 'restricted'; reason: string };
type Conditional<T> = Unavailable | { status: 'not_modified'; etag: string } | { status: 'ready'; etag: string; value: T };
type IfNoneMatch = string | string[] | undefined;
type ListingProjection = Readonly<{
    creatorProfileEnv?: NodeJS.ProcessEnv;
    includeListingDetails?: boolean;
    includeWorkflowPreview?: boolean;
}>;

function availability(listing: { status: string; restrictionReason: string | null } | null, allowRetained = false): Unavailable | null {
    if (listing?.status === 'restricted') return { status: 'restricted', reason: listing.restrictionReason ?? '' };
    if (listing?.status === liveListing.status) return null;
    if (allowRetained && (listing?.status === 'erased' || listing?.status === 'withdrawn' && listing.restrictionReason === null)) return null;
    return notFound;
}

function conditional<T>(value: T, ifNoneMatch: IfNoneMatch): Conditional<T> {
    const etag = makeHttpEntityTag(JSON.stringify(value));
    if (matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified', etag };
    return { status: 'ready', etag, value };
}

export async function readCommunityIndexCatalog(ifNoneMatch: IfNoneMatch): Promise<Conditional<HappierCatalogV1>> {
    const conditionalTag = ifNoneMatch === undefined ? undefined
        : await inReadSnapshot(readCommunityIndexCatalogTagInTx, { singleStatementRead: true });
    if (conditionalTag && matchesHttpIfNoneMatch(ifNoneMatch, conditionalTag)) {
        return { status: 'not_modified', etag: conditionalTag };
    }
    // A miss assembles the tag and representation from the same snapshot.
    const readSnapshot = async (tx: Tx, etag: string | null): Promise<Conditional<HappierCatalogV1>> => {
        if (etag && matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified', etag };
        const items = (await readLiveListingSummaries(tx)).map(summary => ({ summary }));
        const value = { v: 1, kind: 'happier-catalog', items } satisfies HappierCatalogV1;
        return etag ? { status: 'ready', etag, value } : conditional(value, ifNoneMatch);
    };
    if (conditionalTag !== null) {
        const result = await inReadSnapshot(async tx => {
            const etag = await readCommunityIndexCatalogTagInTx(tx);
            return etag ? readSnapshot(tx, etag) : null;
        });
        if (result) return result;
    }
    await inTx(tx => writeCommunityIndexCatalogRevisionInTx(tx, 'initialize'));
    return inReadSnapshot(async tx => readSnapshot(tx, await readCommunityIndexCatalogTagInTx(tx)));
}

export async function readFollowedCommunityIndexListings(followerAccountId: string) {
    return inReadSnapshot(async tx => ({
        listings: await readLiveListingSummaries(tx, {
            publisher: { communityIndexFollowers: { some: { followerAccountId } } },
        }),
    }));
}

async function readCommunityIndexCreatorProfile(tx: Tx, publisherAccountId: string, env: NodeJS.ProcessEnv) {
    const profile = await readPublicProfileForAccount(publisherAccountId, env, publicProfileServerDependencies, tx);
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

export async function readCommunityIndexListing(
    slug: string, ifNoneMatch: IfNoneMatch, { creatorProfileEnv, includeListingDetails, includeWorkflowPreview }: ListingProjection = {},
) {
    return inReadSnapshot(async tx => {
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug },
            select: {
                ...listingFields, markdownDescription: true, ...listingGallerySelectionFields,
                ...(includeListingDetails ? { tags: true } : {}),
                status: true, restrictionReason: true,
                versions: { where: publishedVersionWhere, select: versionFields, orderBy: versionOrder },
            },
        });
        const unavailable = availability(listing);
        const latest = listing?.versions[0];
        if (unavailable || !listing || !latest) return unavailable ?? notFound;
        const creatorProfile = creatorProfileEnv && listing.publisherAccountId
            ? await readCommunityIndexCreatorProfile(tx, listing.publisherAccountId, creatorProfileEnv)
            : undefined;
        const themeMetadata = await readSelectedThemeMetadata(tx, [{ kind: listing.kind, versions: [latest] }]);
        const baseValue = {
            status: 'live' as const,
            summary: summaryForVersion(listing, latest, themeMetadata.get(latest.id)),
            markdownDescription: listing.markdownDescription,
            ...(includeListingDetails ? { tags: CommunityIndexListingDetailsV1Schema.shape.tags.parse(listing.tags) } : {}),
            ...readListingGallerySelection(listing),
            creatorAccountId: listing.publisherAccountId,
            ...(creatorProfile ? { creatorProfile } : {}),
            versions: listing.versions.map(({ version, changelog, createdAt }) => ({ version, changelog, createdAt: createdAt.getTime() })),
        };
        let workflowPreview: Awaited<ReturnType<typeof readWorkflowPreview>>;
        let etag: string;
        if (includeWorkflowPreview && listing.kind === 'workflow') {
            // The published version row is immutable, so its workflowPreview projection is
            // determined by latest.id; validate If-None-Match before reading payloadBytes.
            etag = makeHttpEntityTag(JSON.stringify([baseValue, latest.id, 'workflow-preview-v1']));
            if (matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified' as const, etag };
            workflowPreview = await readWorkflowPreview(tx, latest.id);
        } else {
            etag = makeHttpEntityTag(JSON.stringify(baseValue));
            if (matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified' as const, etag };
        }
        return {
            status: 'ready' as const,
            etag,
            value: {
                ...baseValue,
                ...(workflowPreview ? { workflowPreview } : {}),
            },
        };
    });
}

/** Selected listings expose current public metadata and the existing public refusals. */
export async function readCommunityIndexListingUpdates(slugs: readonly string[]): Promise<CommunityIndexListingUpdatesV1> {
    const selected = [...new Set(slugs)];
    if (!selected.length) return { listings: [] };
    return inReadSnapshot(async tx => {
        const listings = await tx.communityIndexListing.findMany({
            where: { slug: { in: selected } },
            select: {
                slug: true, kind: true, status: true, restrictionReason: true,
                versions: { where: publishedVersionWhere, select: { version: true }, take: 1, orderBy: versionOrder },
            },
        });
        const bySlug = new Map(listings.map(listing => [listing.slug, listing]));
        return { listings: selected.map(slug => {
            const listing = bySlug.get(slug);
            const unavailable = availability(listing ?? null);
            const latest = listing?.versions[0];
            return unavailable || !listing || !latest ? { slug, ...(unavailable ?? notFound) }
                : { slug, status: liveListing.status, kind: listing.kind as RegistryKindV1, version: latest.version };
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

function projectStoredVersion(
    summary: RegistryItemV1['summary'],
    version: { createdAt: Date; payloadBytes: Uint8Array },
): RegistryItemV1 {
    const payload = decodeVersionPayload(version.payloadBytes);
    const themeMetadata = themeMetadataForPayload(payload);
    return {
        summary: themeMetadata ? { ...summary, themeMetadata } : summary,
        payload,
        fetchedAt: version.createdAt.getTime(),
    };
}

/** The moderation owner admits the report before reading any listing content. */
export async function readReportedListingInTx(tx: Tx, listingId: string, compareVersion?: string) {
    const listing = await tx.communityIndexListing.findUniqueOrThrow({
        where: { id: listingId },
        select: {
            ...listingFields, status: true, markdownDescription: true, tags: true, ...listingGallerySelectionFields,
            versions: { where: publishedVersionWhere, select: versionFields, orderBy: versionOrder },
        },
    });
    const latest = listing.versions[0];
    const earlier = compareVersion === undefined ? undefined : listing.versions.find(version => version.version === compareVersion);
    const selected = [latest, earlier].flatMap(version => version ? [version.id] : []);
    const bytes = selected.length ? await tx.communityIndexVersion.findMany({
        where: { id: { in: selected } },
        select: { id: true, payloadBytes: true },
    }) : [];
    const stored = new Map(bytes.map(({ id, payloadBytes }) => [id, payloadBytes]));
    const project = (version: typeof latest | undefined) => {
        if (!version) return null;
        const payloadBytes = stored.get(version.id);
        return payloadBytes ? projectStoredVersion(summaryForVersion(listing, version), { ...version, payloadBytes }) : null;
    };
    const { galleryKeys } = readListingGallerySelection(listing);
    const preview = project(latest);
    return {
        id: listingId, status: listing.status, comparison: project(earlier),
        preview: preview && { ...preview, listingDetails: CommunityIndexListingDetailsV1Schema.parse({
            markdownDescription: listing.markdownDescription, tags: listing.tags, galleryKeys }) },
        // Comparing two versions leaves the listing's pictures as the first read showed them.
        ...(compareVersion === undefined ? { gallery: await readListingGalleryMediaInTx(tx, listingId, galleryKeys) } : {}),
        versions: listing.versions.map(({ version, changelog, createdAt }) => ({ version, changelog, createdAt: createdAt.getTime() })),
    };
}

async function readWorkflowPreview(tx: Tx, versionId: string) {
    const { payloadBytes } = await tx.communityIndexVersion.findUniqueOrThrow({
        where: { id: versionId },
        select: { payloadBytes: true },
    });
    const payload = decodeVersionPayload(payloadBytes);
    if (payload.kind !== 'workflow') return undefined;
    return projectWorkMapV1(payload.definition, ENGLISH_WORK_MAP_LABELS_V1)
        .map(({ nodeId, parentNodeId, label }) => ({ nodeId, parentNodeId, label }));
}

export async function readCommunityIndexVersion(
    slug: string, version: string | undefined, ifNoneMatch: IfNoneMatch,
    { creatorProfileEnv, includeListingDetails }: ListingProjection = {},
): Promise<Conditional<RegistryItemV1>> {
    return inReadSnapshot(async tx => {
        const eagerPayload = ifNoneMatch === undefined;
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug },
            select: { ...listingFields, status: true, restrictionReason: true,
                ...(includeListingDetails ? { markdownDescription: true, tags: true, ...listingGallerySelectionFields } : {}),
                versions: {
                    where: { ...publishedVersionWhere, version },
                    select: { ...versionFields, payloadBytes: eagerPayload },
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
        const projection = listing.kind === 'workflow' ? ['portable-schedules', 'portable-action-inputs', 'portable-environment'] : [];
        const creatorProfile = creatorProfileEnv && listing.publisherAccountId
            ? await readCommunityIndexCreatorProfile(tx, listing.publisherAccountId, creatorProfileEnv)
            : undefined;
        if (creatorProfile) projection.push(JSON.stringify(creatorProfile));
        const listingDetails = includeListingDetails ? CommunityIndexListingDetailsV1Schema.parse({
            markdownDescription: listing.markdownDescription, tags: listing.tags,
            galleryKeys: readListingGallerySelection(listing).galleryKeys,
        }) : undefined;
        if (listingDetails) projection.push(JSON.stringify(listingDetails));
        const etag = makeHttpEntityTag(JSON.stringify([summary, exact.id, exact.createdAt, ...projection]));
        if (matchesHttpIfNoneMatch(ifNoneMatch, etag)) return { status: 'not_modified', etag };
        const payloadBytes = eagerPayload
            ? exact.payloadBytes
            : (await tx.communityIndexVersion.findUniqueOrThrow({ where: { id: exact.id }, select: { payloadBytes: true } })).payloadBytes;
        return { status: 'ready', etag, value: {
            ...projectStoredVersion(summary, { createdAt: exact.createdAt, payloadBytes }),
            ...(creatorProfile ? { creatorProfile } : {}),
            ...(listingDetails ? { listingDetails } : {}),
        } };
    });
}

type PublishedAssetMemberMeta = Readonly<{
    mediaType: RegistryAssetMemberBytesV1['mediaType'];
    etag: string;
}>;
const MAX_PUBLISHED_ASSET_PACK_META_ENTRIES = 512;
const publishedAssetPackMemberMeta = new Map<string, Map<string, PublishedAssetMemberMeta>>();

function rememberPublishedAssetPackMemberMeta(versionId: string, assetId: string, meta: PublishedAssetMemberMeta): void {
    const existing = publishedAssetPackMemberMeta.get(versionId);
    if (existing) {
        existing.set(assetId, meta);
        return;
    }
    if (publishedAssetPackMemberMeta.size >= MAX_PUBLISHED_ASSET_PACK_META_ENTRIES) {
        const oldest = publishedAssetPackMemberMeta.keys().next().value;
        if (oldest !== undefined) publishedAssetPackMemberMeta.delete(oldest);
    }
    publishedAssetPackMemberMeta.set(versionId, new Map([[assetId, meta]]));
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
                select: { id: true, version: true, payloadBytes: eagerPayload },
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
        const meta = publishedAssetPackMemberMeta.get(version.id)?.get(input.assetId);
        if (meta && matchesHttpIfNoneMatch(input.ifNoneMatch, meta.etag)) {
            return { status: 'not_modified', ...meta };
        }
    }
    const payloadBytes = eagerPayload
        ? version.payloadBytes
        : (await tx.communityIndexVersion.findUniqueOrThrow({ where: { id: version.id }, select: { payloadBytes: true } })).payloadBytes;
    const payload = decodeVersionPayload(payloadBytes);
    if (payload.kind !== 'asset') return { status: 'unavailable' };
    const member = readRegistryAssetMemberBytesV1(payload, { version: input.version, assetId: input.assetId });
    if (!member) return { status: 'unavailable' };
    const meta = { etag: makeHttpEntityTag(member.bytes), mediaType: member.mediaType };
    rememberPublishedAssetPackMemberMeta(version.id, input.assetId, meta);
    if (matchesHttpIfNoneMatch(input.ifNoneMatch, meta.etag)) return { status: 'not_modified', ...meta };
    return { status: 'ready', ...meta, bytes: member.bytes };
}
