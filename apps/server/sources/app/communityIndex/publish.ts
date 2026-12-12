import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodePublishedDesignContentV1 } from '@happier-dev/plugins-design/published-content';
import { freezeWave2StoreArtifactContentV1, isStorePublishAllowedRegistryKindV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    CommunityIndexVersionV1Schema,
    projectRegistryAssetPackListingV1,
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
import { isPrismaErrorCode } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { removeCommunityIndexListingsInTx } from './erase';
import { versionOrder } from './read';

const notFound = { status: 404, body: { error: 'not_found' } } as const;
const invalidPayload = { status: 400, body: { error: 'invalid_payload' } } as const;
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

async function admitPublisher(tx: Tx, accountId: string): Promise<void> {
    await acquireAccountChangePublicationLocksInTx(tx, [accountId], {
        includeSingleAccount: true,
        intent: await resolveArtifactPublicationAdmissionIntent(tx),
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
                kind: true, title: true, summary: true, license: true, publisherByline: true,
                versions: { select: { version: true }, orderBy: versionOrder, take: 1 },
            },
        });
        if (!listing) return null;
        const { kind, versions, ...metadata } = listing;
        const current = versions[0]?.version;
        return kind === 'workflow' && current && nextWorkflowVersion(current)
            ? { ...metadata, expectedWorkflowVersion: current }
            : metadata;
    });
}

async function bylineMatches(tx: Tx, accountId: string, byline: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    const publicByline = await readCommunityIndexPublisherPublicByline(accountId, env, tx);
    return publicByline === null || publicByline === byline;
}

function nextWorkflowVersion(version: string): string | null {
    if (!/^[1-9][0-9]*$/u.test(version)) return null;
    const next = CommunityIndexVersionV1Schema.safeParse(String(BigInt(version) + 1n));
    return next.success ? next.data : null;
}

function versionPayloadBytes(payload: CommunityIndexVersionInputV1['payload'], version: string): Buffer {
    return Buffer.from(JSON.stringify({ ...payload, version }), 'utf8');
}

function prepareVersion(input: CommunityIndexVersionInputV1, version = input.version) {
    const { payload, changelog } = input;
    if (!isStorePublishAllowedRegistryKindV1(payload.kind)) return null;
    if (!('version' in payload) || payload.version !== input.version) return null;
    // Generic catalogs also support executable documents with local operands.
    if (payload.kind === 'workflow' && !('format' in payload)) return null;
    if (payload.kind === 'designTemplate' || payload.kind === 'designSystem') {
        try {
            decodePublishedDesignContentV1(payload.kind, Buffer.from(payload.contentBase64, 'base64'));
        } catch (error) {
            if (error instanceof PluginError && (error.code === 'design_invalid_snapshot' || error.code === 'design_package_invalid')) return null;
            throw error;
        }
    }
    if ('artifactKind' in payload) {
        if (payload.artifactKind !== payload.header.kind) return null;
        const portable = freezeWave2StoreArtifactContentV1(payload.kind, payload);
        // The body text is stored verbatim, including content hidden from a JSON parser.
        if (!portable || portable.body !== payload.body || !sameStrictJsonValue(portable.header, payload.header)) return null;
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

async function publishedVersionAlreadyMatches(tx: Tx, listingId: string, version: string, payloadBytes: Buffer): Promise<boolean> {
    const existing = await tx.communityIndexVersion.findUnique({
        where: { listingId_version: { listingId, version } },
        select: { version: true, payloadBytes: true },
    });
    return existing?.version === version && payloadBytes.equals(existing.payloadBytes);
}

export async function publishCommunityIndexListing(accountId: string, input: CommunityIndexPublishInputV1, env: NodeJS.ProcessEnv) {
    const { version, changelog: _changelog, payload, ...metadata } = input;
    const prepared = prepareVersion(input);
    if (!prepared || payload.kind !== metadata.kind) return invalidPayload;
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        const existing = await tx.communityIndexListing.findUnique({
            where: { slug: metadata.slug }, select: { id: true, publisherAccountId: true, status: true },
        });
        if (existing) {
            return existing.publisherAccountId === accountId && existing.status === 'live'
                && await publishedVersionAlreadyMatches(tx, existing.id, version, prepared.payloadBytes)
                ? created(metadata.slug, version) : occupiedSlug;
        }
        if (!await bylineMatches(tx, accountId, metadata.publisherByline, env)) return bylineChanged;
        const quota = await checkPublicationBudget(tx, accountId, prepared.payloadBytes.length);
        if (quota) return quotaExceeded(quota);
        await tx.communityIndexListing.create({
            data: { ...metadata, publisherAccountId: accountId, versions: { create: prepared } },
            select: { id: true },
        });
        return created(metadata.slug, version);
    }, { isolationLevel: 'ReadCommitted' }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return occupiedSlug;
        throw error;
    });
}

export async function addCommunityIndexVersion(accountId: string, slug: string, input: CommunityIndexRepublishInputV1) {
    const { expectedWorkflowVersion } = input;
    const version = expectedWorkflowVersion === undefined ? input.version : nextWorkflowVersion(expectedWorkflowVersion);
    if (!version || (expectedWorkflowVersion !== undefined && input.payload.kind !== 'workflow')) return invalidPayload;
    const prepared = prepareVersion(input, version);
    if (!prepared) return invalidPayload;
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug, publisherAccountId: accountId }, select: { id: true, status: true, kind: true },
        });
        if (!listing) return notFound;
        if (listing.kind !== input.payload.kind) return invalidPayload;
        if (listing.status === 'withdrawn') return listingUnavailable;
        const current = expectedWorkflowVersion === undefined ? null : await tx.communityIndexVersion.findFirst({
            where: { listingId: listing.id }, orderBy: versionOrder, select: { version: true, payloadBytes: true },
        });
        if (current && current.version === expectedWorkflowVersion
            && versionPayloadBytes(input.payload, current.version).equals(current.payloadBytes)) {
            return created(slug, current.version);
        }
        const existing = await tx.communityIndexVersion.findUnique({
            where: { listingId_version: { listingId: listing.id, version } },
            select: { version: true, payloadBytes: true },
        });
        if (existing) {
            return existing.version === version && prepared.payloadBytes.equals(existing.payloadBytes)
                ? created(slug, version) : occupiedVersion;
        }
        if (expectedWorkflowVersion !== undefined && current?.version !== expectedWorkflowVersion) return occupiedVersion;
        const quota = await checkPublicationBudget(tx, accountId, prepared.payloadBytes.length);
        if (quota) return quotaExceeded(quota);
        await tx.communityIndexListing.update({
            where: { id: listing.id },
            data: { updatedAt: new Date(), versions: { create: prepared } },
            select: { id: true },
        });
        return created(slug, version);
    }, { isolationLevel: 'ReadCommitted' }).catch(error => {
        if (isPrismaErrorCode(error, 'P2002')) return occupiedVersion;
        throw error;
    });
}

export async function updateCommunityIndexListing(accountId: string, slug: string, patch: CommunityIndexMetadataPatchV1, env: NodeJS.ProcessEnv) {
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        if (patch.publisherByline && !await bylineMatches(tx, accountId, patch.publisherByline, env)) return bylineChanged;
        const result = await tx.communityIndexListing.updateMany({
            where: { slug, publisherAccountId: accountId }, data: patch,
        });
        return result.count === 0 ? notFound : updated(slug);
    });
}

export async function withdrawCommunityIndexListing(accountId: string, slug: string) {
    return inTx(async tx => {
        await admitPublisher(tx, accountId);
        const changed = await tx.communityIndexListing.updateMany({
            where: { slug, publisherAccountId: accountId, status: { in: ['live', 'restricted'] } },
            data: { status: 'withdrawn' },
        });
        if (changed.count) return updated(slug);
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
            return updated(slug);
        }
        if (listing.status !== 'withdrawn') {
            await tx.communityIndexListing.update({
                where: { id: listing.id },
                data: { status: 'withdrawn' },
            });
        }
        return updated(slug);
    });
}

export async function readOwnedCommunityIndexListings(accountId: string) {
    return inReadSnapshot(async tx => {
        const listings = await tx.communityIndexListing.findMany({
            where: { publisherAccountId: accountId },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            select: {
                id: true, slug: true, kind: true, status: true, restrictionReason: true, title: true, summary: true,
                markdownDescription: true, galleryKeys: true, tags: true, cover: true, category: true, license: true, publisherByline: true,
                versions: { select: { version: true, changelog: true, createdAt: true }, orderBy: versionOrder },
                _count: { select: { reports: true } },
            },
        });
        return { listings: listings.map(({ _count, versions, ...listing }) => ({
            ...listing, reportCount: _count.reports,
            versions: versions.map(version => ({ ...version, createdAt: version.createdAt.getTime() })),
        })) };
    });
}
