import type { z } from 'zod/mini';
import type { CommunityIndexReportKindV1Schema, CommunityIndexReviewedPublicationV1 } from '@happier-dev/protocol/registries';
import { AccountNoticeArtifactBodyV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

import { writeAccountNotice } from '@/app/activity/writeAccountNotice';
import { listHomeAdministrationEventsInTx, recordHomeAdministrationEventInTx } from '@/app/home/audit/homeAdministrationEvents';
import { acquireHomeGovernanceAdmissionInTx, publishHomeGovernanceChangedInTx, readHomeGovernanceChangeAccountIdsInTx } from '@/app/home/governance/governanceChanges';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';
import { writeCommunityIndexCatalogRevisionInTx } from './catalogRevision';
import { purgeCommunityIndexListingInTx } from './erase';
import { publishedVersionWhere, versionOrder } from './listingSummaries';
import { readReportedListingInTx } from './read';

type ReportKind = z.infer<typeof CommunityIndexReportKindV1Schema>;
const notFound = { status: 404, body: { error: 'community_index_not_found' } } as const;
const publicationChanged = { status: 409, body: { error: 'community_index_publication_changed' } } as const;
const forbidden = { status: 403, body: { error: 'home_governance_forbidden' } } as const;
const accepted = { status: 200, body: { ok: true } } as const;
const openReportStatuses = ['open', 'triaged'] as const;
const listingOperationStatuses = {
    restrict: ['live', 'erased'],
    restore: ['restricted'],
} as const;
type ListingOperation = keyof typeof listingOperationStatuses;

const listingOperationByStatus = new Map<string, ListingOperation>(
    (Object.entries(listingOperationStatuses) as [ListingOperation, readonly string[]][])
        .flatMap(([operation, statuses]) => statuses.map(status => [status, operation] as const)),
);
function readListingOperation(status: string): ListingOperation | null {
    return listingOperationByStatus.get(status) ?? null;
}

export async function submitCommunityIndexReport(input: Readonly<{
    slug: string; reporterAccountId: string | null; kind: ReportKind; details: string;
}>) {
    const saved = await inTx(async tx => {
        const listing = await tx.communityIndexListing.findUnique({
            where: { slug: input.slug },
            select: { id: true, publisherAccountId: true, status: true },
        });
        if (!listing) return notFound;
        const admissible = input.kind === 'appeal_counter_notice'
            ? listing.status === 'restricted' && !!input.reporterAccountId && listing.publisherAccountId === input.reporterAccountId
            : listing.status === 'live' || listing.status === 'restricted' || listing.status === 'erased';
        if (!admissible) return notFound;
        const report = await tx.communityIndexReport.create({
            data: {
                listingId: listing.id, reporterAccountId: input.reporterAccountId, details: input.details, kind: input.kind,
            },
            select: { id: true },
        });
        // An open report queue follows this change, also when the notice below cannot be written.
        await publishHomeGovernanceChangedInTx(tx, { facet: 'communityIndex' });
        const operatorIds = await readHomeGovernanceChangeAccountIdsInTx(tx);
        return { status: 201, body: report, operatorIds } as const;
    }, { isolationLevel: 'ReadCommitted' });
    if (saved.status !== 201) return saved;
    const logModule = 'community-index-report-notice';
    const body = AccountNoticeArtifactBodyV1Schema.parse({
        v: 1, source: { kind: 'host', topic: 'community_index_report' }, type: 'update',
        resolved: false, communityIndexReportId: saved.body.id,
    });
    // AccountNotice owns delivery and encryption. The stored report stays in
    // the operator's queue even if the notification cannot be written.
    const delivered = await Promise.allSettled(saved.operatorIds.map(accountId =>
        writeAccountNotice({ accountId, title: 'Community Index report', body, logModule })));
    if (delivered.some(notice => notice.status === 'rejected')) {
        log({ module: logModule, level: 'warn', reason: 'notice_write_failed' }, 'Inbox notice skipped');
    }
    return { status: 201, body: saved.body } as const;
}

/** An operator decides beside the listing as it is now, so an open report follows what its publisher changes. */
export async function publishReportedListingChangedInTx(tx: Tx, listing: Readonly<{ slug: string; publisherAccountId: string }>): Promise<void> {
    const reported = await tx.communityIndexReport.findFirst({
        where: { listing, status: { in: [...openReportStatuses] } }, select: { id: true },
    });
    if (reported) await publishHomeGovernanceChangedInTx(tx, { facet: 'communityIndex' });
}

async function readReviewedPublicationInTx(tx: Tx, listingId: string): Promise<CommunityIndexReviewedPublicationV1 | null> {
    const listing = await tx.communityIndexListing.findUnique({
        where: { id: listingId },
        select: {
            publisherByline: true,
            versions: { where: publishedVersionWhere, select: { version: true }, orderBy: versionOrder, take: 1 },
        },
    });
    const version = listing?.versions[0]?.version;
    return version && listing?.publisherByline ? { version, publisherByline: listing.publisherByline } : null;
}

export async function readCommunityIndexOperatorReports(actorAccountId: string, query: Readonly<{
    reportId?: string;
    slug?: string;
    compareVersion?: string;
}> = {}) {
    return inReadSnapshot(async tx => {
        if (query.reportId !== undefined || query.slug !== undefined) {
            const select = { id: true, publisherAccountId: true } as const;
            const target = query.reportId !== undefined
                ? (await tx.communityIndexReport.findUnique({
                    where: { id: query.reportId }, select: { listing: { select } },
                }))?.listing
                : await tx.communityIndexListing.findUnique({ where: { slug: query.slug }, select });
            const admission = await authorizeHomeGovernanceMutationInTx(tx, {
                actorAccountId,
                request: { operation: 'manage_community_index', targetAccountId: target?.publisherAccountId ?? null },
            });
            if (admission.status === 'rejected') return admission.code === 'home_account_not_found' ? notFound : forbidden;
            if (!target) return notFound;
            if (query.slug !== undefined) {
                const reviewedPublication = await readReviewedPublicationInTx(tx, target.id);
                return reviewedPublication ? { status: 200, body: { reports: [], reviewedPublication } } as const : notFound;
            }
            const listing = await readReportedListingInTx(tx, target.id, query.compareVersion);
            const history = await listHomeAdministrationEventsInTx(tx, { targetId: listing.id });
            if (history.status !== 'ok') throw new Error('Listing history read without a cursor failed');
            return { status: 200, body: { reports: [], listing: { ...listing, history: history.result } } } as const;
        }
        const admission = await authorizeHomeGovernanceMutationInTx(tx, { actorAccountId, request: { operation: 'view' } });
        if (admission.status === 'rejected') return forbidden;
        const rows = await tx.communityIndexReport.findMany({
            where: { status: { in: [...openReportStatuses] } },
            orderBy: [{ status: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, kind: true, details: true, status: true, createdAt: true, listing: { select: { slug: true, title: true, status: true } } },
        });
        const reports = rows.map(({ listing, createdAt, ...report }) => ({
            ...report, slug: listing.slug, title: listing.title, createdAt: createdAt.getTime(), listingOperation: readListingOperation(listing.status),
        }));
        return { status: 200, body: { reports } } as const;
    });
}

/** Home governance owns listing moderation and verification, with one audit and change publication per mutation. */
export async function moderateCommunityIndex(actorAccountId: string, input: Readonly<{
    operation: ListingOperation | 'verificationRevoke'; slug: string; reason: string;
} | {
    operation: 'verificationGrant'; slug: string; reason: string; reviewedPublication: CommunityIndexReviewedPublicationV1;
} | {
    operation: 'purge'; slug: string; reason: string; version?: string;
} | {
    operation: 'dismiss'; reportId: string; reason: string;
}>) {
    return inTx(async tx => {
        const listing = input.operation === 'dismiss'
            ? (await tx.communityIndexReport.findUnique({
                where: { id: input.reportId },
                select: { listing: { select: { id: true, slug: true, publisherAccountId: true } } },
            }))?.listing ?? null
            : await tx.communityIndexListing.findUnique({
                where: { slug: input.slug },
                select: { id: true, slug: true, publisherAccountId: true },
            });
        await acquireHomeGovernanceAdmissionInTx(tx, {
            accountIds: [actorAccountId, ...(listing?.publisherAccountId ? [listing.publisherAccountId] : [])], intent: 'exclusive',
        });
        const admission = await authorizeHomeGovernanceMutationInTx(tx, { actorAccountId,
            request: { operation: 'manage_community_index', targetAccountId: listing?.publisherAccountId ?? null },
        });
        if (admission.status === 'rejected') return admission.code === 'home_account_not_found' ? notFound : forbidden;
        if (!listing) return notFound;
        if (input.operation === 'purge' && listing.slug !== input.slug) return notFound;
        const audit = {
            actor: { kind: 'account', accountId: actorAccountId } as const,
            target: { kind: 'community_index_listing', id: listing.id } as const,
        };
        const summary = { slug: listing.slug, reason: input.reason };
        if (input.operation === 'dismiss') {
            const result = await tx.communityIndexReport.updateMany({
                where: { id: input.reportId, listingId: listing.id, status: { in: [...openReportStatuses] } },
                data: { status: 'dismissed' },
            });
            if (!result.count) return notFound;
            await recordHomeAdministrationEventInTx(tx, {
                ...audit, detail: { action: 'community_index.report.dismissed', summary: { ...summary, reportId: input.reportId } },
            });
        } else if (input.operation === 'verificationGrant' || input.operation === 'verificationRevoke') {
            const verified = input.operation === 'verificationGrant';
            if (input.operation === 'verificationGrant') {
                // Both publishers and moderation take the publisher's existing Account admission lock.
                const current = await readReviewedPublicationInTx(tx, listing.id);
                if (current?.version !== input.reviewedPublication.version
                    || current.publisherByline !== input.reviewedPublication.publisherByline) return publicationChanged;
            }
            const result = await tx.communityIndexListing.updateMany({
                where: { id: listing.id, verified: !verified }, data: { verified },
            });
            if (!result.count) return accepted;
            await recordHomeAdministrationEventInTx(tx, {
                ...audit, detail: { action: verified ? 'community_index.listing.verification.granted' : 'community_index.listing.verification.revoked', summary },
            });
        } else if (input.operation === 'purge') {
            if (!await purgeCommunityIndexListingInTx(tx, { listingId: listing.id, version: input.version })) return notFound;
            await recordHomeAdministrationEventInTx(tx, {
                ...audit, detail: { action: 'community_index.listing.purged', summary: {
                    ...summary, ...(input.version === undefined ? {} : { version: input.version }),
                } },
            });
        } else {
            const restrict = input.operation === 'restrict';
            const restoredStatus = listing.publisherAccountId === null ? 'erased' : 'live';
            const result = await tx.communityIndexListing.updateMany({
                where: {
                    id: listing.id,
                    status: { in: [...listingOperationStatuses[input.operation]] },
                    ...(restrict ? {} : { publisherAccountId: listing.publisherAccountId === null ? null : { not: null } }),
                },
                data: restrict
                    ? { status: 'restricted', restrictionReason: input.reason, restrictedBy: actorAccountId, restrictedAt: new Date() }
                    : { status: restoredStatus, restrictionReason: null, restrictedBy: null, restrictedAt: null },
            });
            if (!result.count) return notFound;
            await recordHomeAdministrationEventInTx(tx, {
                ...audit, detail: { action: restrict ? 'community_index.listing.restricted' : 'community_index.listing.restored', summary },
            });
        }
        if (input.operation !== 'dismiss' && listing.publisherAccountId !== null) {
            await writeCommunityIndexCatalogRevisionInTx(tx, 'advance');
        }
        await publishHomeGovernanceChangedInTx(tx, { facet: 'communityIndex' });
        return accepted;
    }, { isolationLevel: 'ReadCommitted' });
}
