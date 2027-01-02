import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodePublishedDesignContentV1 } from '@happier-dev/plugins-design/published-content';
import { freezeWave2StoreArtifactContentV1, isStorePublishAllowedRegistryKindV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    resolveCommunityIndexGalleryCoverV1,
    CommunityIndexMineV1Schema,
    CommunityIndexVersionV1Schema,
    projectRegistryAssetPackListingV1,
    readRegistryWorkflowSetupV1,
    type CommunityIndexGalleryMediaV1,
    type CommunityIndexMetadataPatchV1,
    type CommunityIndexPublishInputV1,
    type CommunityIndexRepublishInputV1,
    type CommunityIndexVersionInputV1,
} from '@happier-dev/protocol/registries';

import { publicProfileServerDependencies } from '@/app/account/profile/publicProfileDependencies';
import { readPublicProfileForAccount } from '@/app/account/profile/publicProfileRead';
import { resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { checkArtifactStorageBudgetInTx, type ArtifactQuotaExceeded } from '@/app/artifacts/artifactStorageService';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import type { AccountAdmissionIntent } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { isPrismaErrorCode } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { removeCommunityIndexListingsInTx } from './erase';
import { writeCommunityIndexCatalogRevisionInTx } from './catalogRevision';
import { publishReportedListingChangedInTx } from './moderation';
import { listingGallerySelectionFields, readListingGalleryMediaInTx, readListingGallerySelection } from './listingGallerySelection';
import { publishedVersionWhere, versionOrder } from './listingSummaries';

const notFound = { status: 404, body: { error: 'not_found' } } as const;
const invalidPayload = { status: 400, body: { error: 'invalid_payload' } } as const;
const galleryChanged = { status: 409, body: { error: 'gallery_changed' } } as const;
const unknownGalleryKey = { status: 400, body: { error: 'unknown_gallery_key' } } as const;
const occupiedSlug = { status: 409, body: { error: 'slug_taken' } } as const;
const occupiedVersion = { status: 409, body: { error: 'version_exists' } } as const;
const bylineChanged = { status: 409, body: { error: 'byline_changed' } } as const;
const listingUnavailable = { status: 409, body: { error: 'listing_unavailable' } } as const;

function created(slug: string, version: string) {
    return { status: 201, body: { slug, version } } as const;
}

function updated(slug: string) {
    return { status: 200, body: { slug } } as const;
}

function quotaExceeded(body: ArtifactQuotaExceeded) {
    return { status: 413, body } as const;
}

async function admitPublisher(tx: Tx, accountId: string, intent: AccountAdmissionIntent = 'content'): Promise<void> {
    await acquireAccountChangePublicationLocksInTx(tx, [accountId], {
        includeSingleAccount: true,
        intent: await resolveArtifactPublicationAdmissionIntent(tx, intent),
    });
}

export async function readCommunityIndexPublisherPublicByline(accountId: string, env: NodeJS.ProcessEnv, tx?: Tx) {
    const profile = await readPublicProfileForAccount(accountId, env, publicProfileServerDependencies, tx);
    return profile.kind === 'published' ? profile.view.identity.name ?? null : null;
}

export async function readOwnedCommunityIndexVersionPreview(accountId: string, slug: string) {
    return inReadSnapshot(async tx => {
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug, publisherAccountId: accountId },
            select: {
                kind: true, title: true, summary: true, license: true, publisherByline: true, status: true,
                // Allocate after the latest reserved identity, including a purged version.
                versions: { select: { version: true }, orderBy: versionOrder, take: 1 },
            },
        });
        if (!listing) return null;
        const { kind, versions, ...metadata } = listing;
        const current = versions[0]?.version;
        return current && nextCompositeStoreVersion(kind, current)
            ? { ...metadata, expectedWorkflowVersion: current }
            : metadata;
    });
}

async function bylineMatches(tx: Tx, accountId: string, byline: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    const publicByline = await readCommunityIndexPublisherPublicByline(accountId, env, tx);
    return publicByline === null || publicByline === byline;
}

function nextCompositeStoreVersion(kind: string, version: string): string | null {
    if (kind !== 'workflow' && kind !== 'crew' && kind !== 'designTemplate' && kind !== 'designSystem') return null;
    if (!/^[1-9][0-9]*$/u.test(version)) return null;
    const next = CommunityIndexVersionV1Schema.safeParse(String(BigInt(version) + 1n));
    return next.success ? next.data : null;
}

function versionPayloadBytes(payload: CommunityIndexVersionInputV1['payload'], version: string): Buffer<ArrayBuffer> {
    return Buffer.from(JSON.stringify({ ...payload, version }), 'utf8');
}

function prepareVersion(input: CommunityIndexVersionInputV1, version = input.version) {
    const { payload, changelog } = input;
    if (!isStorePublishAllowedRegistryKindV1(payload.kind)) return invalidPayload;
    if (!('version' in payload) || payload.version !== input.version) return invalidPayload;
    // Generic catalogs also support executable documents with local operands.
    if (payload.kind === 'workflow') {
        if (!('format' in payload)) return invalidPayload;
        const setup = readRegistryWorkflowSetupV1(payload);
        if (typeof setup === 'object') return { status: 400, body: { error: setup.issue.code } } as const;
        if (setup === 'unavailable') return invalidPayload;
    }
    if (payload.kind === 'designTemplate' || payload.kind === 'designSystem') {
        try {
            decodePublishedDesignContentV1(payload.kind, Buffer.from(payload.contentBase64, 'base64'));
        } catch (error) {
            if (error instanceof PluginError && (error.code === 'design_invalid_snapshot' || error.code === 'design_package_invalid')) return invalidPayload;
            throw error;
        }
    }
    if ('artifactKind' in payload) {
        if (payload.artifactKind !== payload.header.kind) return invalidPayload;
        const portable = freezeWave2StoreArtifactContentV1(payload.kind, payload);
        // The body text is stored verbatim, including content hidden from a JSON parser.
        if (!portable || portable.body !== payload.body || !sameStrictJsonValue(portable.header, payload.header)) return invalidPayload;
    }
    const payloadBytes = versionPayloadBytes(payload, version);
    return {
        version, changelog, payloadBytes, byteSize: BigInt(payloadBytes.length),
        ...(payload.kind === 'asset' ? { assetPackMetadata: projectRegistryAssetPackListingV1(payload) } : {}),
    };
}

async function checkPublicationBudget(tx: Tx, accountId: string, size: number) {
    return checkArtifactStorageBudgetInTx(tx, {
        accountId, freshCreate: true, nextKind: null, nextHeaderBytes: 0, nextBodyBytes: size,
    });
}

function prepareGalleryUploads(uploads: readonly CommunityIndexGalleryMediaV1[] = []) {
    const prepared = new Map<string, { key: string; mediaType: string; contentBytes: Buffer<ArrayBuffer>; byteSize: bigint }>();
    for (const { key, mediaType, contentBase64 } of uploads) {
        const contentBytes = Buffer.from(contentBase64, 'base64');
        if (contentBytes.length === 0 || computeSha256HexDigest(contentBytes) !== key) return null;
        if (prepared.has(key)) return null;
        prepared.set(key, { key, mediaType, contentBytes, byteSize: BigInt(contentBytes.length) });
    }
    return prepared;
}

type GalleryUploads = NonNullable<ReturnType<typeof prepareGalleryUploads>>;

function projectListingGallery(
    keys: readonly string[], cover: string | null, uploads: GalleryUploads,
    existing: readonly Readonly<{ key: string; byteSize: bigint }>[],
) {
    const galleryKeys = [...new Set(keys)];
    const selected = new Set(galleryKeys);
    const stored = new Set(existing.map(record => record.key));
    if (cover !== null && !selected.has(cover)) return null;
    if (galleryKeys.some(key => !stored.has(key) && !uploads.has(key))) return null;
    if ([...uploads.keys()].some(key => !selected.has(key))) return null;
    const additions = [...uploads.values()].filter(record => !stored.has(record.key));
    const removals = existing.filter(record => !selected.has(record.key));
    const addedBytes = additions.reduce((total, record) => total + record.byteSize, 0n);
    const removedBytes = removals.reduce((total, record) => total + record.byteSize, 0n);
    return { galleryKeys, cover: resolveCommunityIndexGalleryCoverV1(cover, galleryKeys[0]), additions, removals,
        byteDelta: Number(addedBytes - removedBytes) };
}

const publishedVersionFields = { version: true, changelog: true, payloadBytes: true } as const;

/** A published version never changes, so a repeat is the same version only with the same content and release notes. */
function isPublishedVersion(
    published: Readonly<{ version: string; changelog: string | null; payloadBytes: Uint8Array }> | null,
    version: string, changelog: string | null | undefined, payloadBytes: Buffer,
): boolean {
    return published?.version === version && published.changelog === (changelog ?? null) && payloadBytes.equals(published.payloadBytes);
}

export async function publishCommunityIndexListing(accountId: string, input: CommunityIndexPublishInputV1, env: NodeJS.ProcessEnv) {
    const { version, changelog, payload, galleryMedia, galleryKeys, cover, ...metadata } = input;
    const prepared = prepareVersion(input);
    if (prepared.status !== undefined) return prepared;
    const uploads = prepareGalleryUploads(galleryMedia);
    if (!uploads || payload.kind !== metadata.kind) return invalidPayload;
    const gallery = projectListingGallery(galleryKeys, cover, uploads, []);
    if (!gallery) return unknownGalleryKey;
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        const existing = await tx.communityIndexListing.findUnique({
            where: { slug: metadata.slug }, select: { id: true, publisherAccountId: true, status: true, slug: true, kind: true,
                title: true, summary: true, markdownDescription: true, tags: true, category: true, license: true,
                publisherByline: true, ...listingGallerySelectionFields },
        });
        if (existing) {
            if (existing.publisherAccountId !== accountId || existing.status !== 'live') return occupiedSlug;
            const publishedGallery = readListingGallerySelection(existing);
            const { id: _id, publisherAccountId: _publisher, status: _status, galleryKeys: _keys, cover: _cover, media: _media,
                ...publishedMetadata } = existing;
            // A repeat after a lost answer succeeds only when everything it says is what the listing shows.
            return sameStrictJsonValue(publishedMetadata, metadata) && publishedGallery.cover === gallery.cover && sameStrictJsonValue(publishedGallery.galleryKeys, gallery.galleryKeys)
                && isPublishedVersion(await tx.communityIndexVersion.findUnique({
                    where: { listingId_version: { listingId: existing.id, version } }, select: publishedVersionFields,
                }), version, changelog, prepared.payloadBytes)
                ? created(metadata.slug, version) : occupiedSlug;
        }
        if (!await bylineMatches(tx, accountId, metadata.publisherByline, env)) return bylineChanged;
        const quota = await checkPublicationBudget(tx, accountId, prepared.payloadBytes.length + gallery.byteDelta);
        if (quota) return quotaExceeded(quota);
        await tx.communityIndexListing.create({
            data: { ...metadata, galleryKeys: gallery.galleryKeys, cover: gallery.cover, publisherAccountId: accountId,
                versions: { create: prepared }, ...(gallery.additions.length ? { media: { createMany: { data: gallery.additions } } } : {}) },
            select: { id: true },
        });
        await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
        return created(metadata.slug, version);
    }, { isolationLevel: 'ReadCommitted' }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return occupiedSlug;
        throw error;
    });
}

export async function addCommunityIndexVersion(accountId: string, slug: string, input: CommunityIndexRepublishInputV1) {
    const { expectedWorkflowVersion: expectedVersion } = input;
    const version = expectedVersion === undefined ? input.version : nextCompositeStoreVersion(input.payload.kind, expectedVersion);
    if (!version) return invalidPayload;
    const prepared = prepareVersion(input, version);
    if (prepared.status !== undefined) return prepared;
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug, publisherAccountId: accountId }, select: { id: true, status: true, kind: true },
        });
        if (!listing) return notFound;
        if (listing.kind !== input.payload.kind) return invalidPayload;
        const status = listing.status;
        if (status !== 'live' && status !== 'restricted') return listingUnavailable;
        const saved = (savedVersion: string) => ({ status: 201, body: { slug, version: savedVersion, status } }) as const;
        const current = expectedVersion === undefined ? null : await tx.communityIndexVersion.findFirst({
            where: { listingId: listing.id }, orderBy: versionOrder, select: publishedVersionFields,
        });
        // The same content without notes of its own is still the current version, whatever that one says.
        if (current && current.version === expectedVersion
            && isPublishedVersion(current, current.version, input.changelog ?? current.changelog, versionPayloadBytes(input.payload, current.version))) {
            return saved(current.version);
        }
        const existing = await tx.communityIndexVersion.findUnique({
            where: { listingId_version: { listingId: listing.id, version } },
            select: publishedVersionFields,
        });
        if (existing) {
            return isPublishedVersion(existing, version, input.changelog, prepared.payloadBytes)
                ? saved(version) : occupiedVersion;
        }
        if (expectedVersion !== undefined && current?.version !== expectedVersion) return occupiedVersion;
        const quota = await checkPublicationBudget(tx, accountId, prepared.payloadBytes.length);
        if (quota) return quotaExceeded(quota);
        await tx.communityIndexListing.update({
            where: { id: listing.id },
            // The operator reviewed the previous version; new content needs a new review.
            data: { updatedAt: new Date(), verified: false, versions: { create: prepared } },
            select: { id: true },
        });
        if (status === 'live') await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
        await publishReportedListingChangedInTx(tx, { slug, publisherAccountId: accountId });
        return saved(version);
    }, { isolationLevel: 'ReadCommitted' }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return occupiedVersion;
        throw error;
    });
}

export async function updateCommunityIndexListing(accountId: string, slug: string, patch: CommunityIndexMetadataPatchV1, env: NodeJS.ProcessEnv) {
    const { galleryMedia, galleryKeys, expectedGalleryKeys, cover, ...metadata } = patch;
    const editsGallery = galleryMedia !== undefined || galleryKeys !== undefined || cover !== undefined;
    const uploads = prepareGalleryUploads(galleryMedia);
    if (!uploads) return invalidPayload;
    return inTx(async tx => {
        await admitPublisher(tx, accountId, editsGallery ? 'serializing' : 'content');
        if (metadata.publisherByline && !await bylineMatches(tx, accountId, metadata.publisherByline, env)) return bylineChanged;
        const where = { slug, publisherAccountId: accountId };
        // The mark is shown beside the publisher name the operator reviewed; another name needs a new review. A refused
        // edit commits too, so this belongs to the accepted write.
        const clearMarkForAnotherName = async () => {
            if (metadata.publisherByline) await tx.communityIndexListing.updateMany({
                where: { ...where, publisherByline: { not: metadata.publisherByline } }, data: { verified: false },
            });
        };
        if (!editsGallery) {
            await clearMarkForAnotherName();
            const result = await tx.communityIndexListing.updateMany({ where, data: metadata });
            if (result.count === 0) return notFound;
            await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
            await publishReportedListingChangedInTx(tx, { slug, publisherAccountId: accountId });
            return updated(slug);
        }
        const listing = await tx.communityIndexListing.findUnique({
            where, select: { id: true, galleryKeys: true, cover: true, media: { select: { key: true, byteSize: true } } },
        });
        if (!listing) return notFound;
        const storedGallery = readListingGallerySelection(listing);
        // Compare under serializing publisher admission, before any metadata or media write.
        if (galleryKeys !== undefined && !sameStrictJsonValue(expectedGalleryKeys, storedGallery.galleryKeys)) return galleryChanged;
        const nextKeys = galleryKeys ?? storedGallery.galleryKeys;
        const nextCover = cover === undefined ? storedGallery.cover : cover;
        const gallery = projectListingGallery(nextKeys, cover === undefined && nextCover !== null && !nextKeys.includes(nextCover)
            ? null : nextCover, uploads, listing.media);
        if (!gallery) return unknownGalleryKey;
        if (gallery.byteDelta > 0) {
            const quota = await checkPublicationBudget(tx, accountId, gallery.byteDelta);
            if (quota) return quotaExceeded(quota);
        }
        for (const chunk of portableQueryChunks({ values: gallery.removals.map(record => record.key), bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.communityIndexListingMedia.deleteMany({ where: { listingId: listing.id, key: { in: [...chunk] } } });
        }
        await clearMarkForAnotherName();
        await tx.communityIndexListing.update({ where: { id: listing.id }, data: {
            ...metadata, galleryKeys: gallery.galleryKeys, cover: gallery.cover,
            ...(gallery.additions.length ? { media: { createMany: { data: gallery.additions } } } : {}),
        }, select: { id: true } });
        await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
        await publishReportedListingChangedInTx(tx, { slug, publisherAccountId: accountId });
        return updated(slug);
    });
}

export async function withdrawCommunityIndexListing(accountId: string, slug: string) {
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        const changed = await tx.communityIndexListing.updateMany({
            where: { slug, publisherAccountId: accountId, status: { in: ['live', 'restricted'] } },
            data: { status: 'withdrawn' },
        });
        if (changed.count) {
            await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
            await publishReportedListingChangedInTx(tx, { slug, publisherAccountId: accountId });
            return updated(slug);
        }
        const existing = await tx.communityIndexListing.findFirst({
            where: { slug, publisherAccountId: accountId, status: 'withdrawn' }, select: { id: true },
        });
        return existing ? updated(slug) : notFound;
    });
}

/** Owner deletion hides discovery and byline while preserving published message assets; non-asset listings withdraw so moderation reports remain reviewable. */
export async function deleteCommunityIndexListing(accountId: string, slug: string) {
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        const listing = await tx.communityIndexListing.findFirst({
            where: { slug, publisherAccountId: accountId },
            select: { id: true, kind: true, status: true },
        });
        if (!listing) return notFound;
        if (listing.kind === 'asset') {
            await removeCommunityIndexListingsInTx(tx, { accountId, slug });
            if (listing.status === 'live') await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
            return updated(slug);
        }
        if (listing.status !== 'withdrawn') {
            await tx.communityIndexListing.update({
                where: { id: listing.id },
                data: { status: 'withdrawn' },
            });
            if (listing.status === 'live') await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
            await publishReportedListingChangedInTx(tx, { slug, publisherAccountId: accountId });
        }
        return updated(slug);
    });
}

export async function readOwnedCommunityIndexListings(accountId: string, slug?: string, includeGallery = false) {
    return inReadSnapshot(async tx => {
        const listings = await tx.communityIndexListing.findMany({
            where: { publisherAccountId: accountId, ...(slug === undefined ? {} : { slug }) },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            select: {
                id: true, slug: true, kind: true, status: true, restrictionReason: true, title: true, summary: true,
                markdownDescription: true, tags: true, category: true, license: true, publisherByline: true, ...listingGallerySelectionFields,
                versions: { where: publishedVersionWhere, select: { version: true, changelog: true, createdAt: true }, orderBy: versionOrder,
                    // The overview shows each listing's current version; its history loads with the one listing.
                    ...(slug === undefined ? { take: 1 } : {}) },
                _count: { select: { reports: true } },
            },
        });
        const rows = listings.map(({ _count, versions, galleryKeys, cover, media, ...listing }) => ({
            ...listing, ...readListingGallerySelection({ galleryKeys, cover, media }), reportCount: _count.reports,
            versions: versions.map(version => ({ ...version, createdAt: version.createdAt.getTime() })),
        }));
        // A selected owner can edit the restricted listing. Load its selected bytes inside the same ownership snapshot.
        const selected = slug !== undefined && includeGallery ? rows[0] : undefined;
        if (!selected || selected.status !== 'restricted') return CommunityIndexMineV1Schema.parse({ listings: rows });
        const restrictedGallery = await readListingGalleryMediaInTx(tx, selected.id, selected.galleryKeys);
        return CommunityIndexMineV1Schema.parse({ listings: [{ ...selected, restrictedGallery }] });
    });
}
