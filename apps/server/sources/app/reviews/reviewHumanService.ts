import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import {
    projectReviewNeedsYouV1,
    projectReviewRequestStateV1,
    ReviewVerdictContentV1Schema,
    type ReviewHumanStateV1,
    type ReviewNeedsYouV1,
    type ReviewRequestedReviewerV1,
    type ReviewVerdictV1,
} from '@happier-dev/protocol/reviews/reviewHumanV1';
import { StoredJsonContentEnvelopeSchema, type StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { PrincipalRefV1Schema, type PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ReviewAccessCapability } from './reviewAccess';
import { readAdmittedReviewCountsInTx } from './reviewListService';
import type { Tx } from '@/storage/inTx';
import type { ReviewReviewersSetInputV1, ReviewVerdictSubmitInputV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveArtifactAudienceInTx, resolveArtifactAudiencesInTx } from '@/app/artifacts/artifactAccessService';
import { admitReviewRequestedReviewersInTx, reviewRequestedReviewerAdmissionOrder, reviewReviewerPrincipalKey } from './reviewReviewerAdmission';
import { publishReviewChangeInTx } from './comments/store';
import { prismaRuntime } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';

type HumanRows = Readonly<{
    requests: readonly ReviewRequestedReviewerV1[];
    verdicts: readonly ReviewVerdictV1[];
    needsYou: ReviewNeedsYouV1;
}>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** Fail-closed fast path for canonical stored PrincipalRefV1 JSON; non-canonical inputs delegate to Zod. */
function parseStoredPrincipalRef(value: unknown): PrincipalRefV1 {
    if (isPlainObject(value)) {
        const kind = value.kind;
        if (kind === 'account') {
            const accountId = value.accountId;
            if (typeof accountId === 'string' && accountId.length > 0 && Object.keys(value).length === 2) {
                return { kind: 'account', accountId };
            }
        } else if (kind === 'team') {
            const teamId = value.teamId;
            if (typeof teamId === 'string' && teamId.length > 0 && Object.keys(value).length === 2) {
                return { kind: 'team', teamId };
            }
        } else if (kind === 'group') {
            const teamId = value.teamId;
            const groupId = value.groupId;
            if (typeof teamId === 'string' && teamId.length > 0 && typeof groupId === 'string' && groupId.length > 0 && Object.keys(value).length === 3) {
                return { kind: 'group', teamId, groupId };
            }
        }
    }
    return PrincipalRefV1Schema.parse(value);
}

/** Fail-closed fast path for canonical stored content envelopes; non-canonical inputs delegate to Zod. */
function parseStoredContentEnvelope(value: unknown): StoredJsonContentEnvelope {
    if (isPlainObject(value)) {
        const t = value.t;
        if (t === 'plain' && 'v' in value && Object.keys(value).length === 2) {
            return { t: 'plain', v: value.v };
        }
        if (t === 'encrypted' && typeof value.c === 'string' && value.c.length > 0 && Object.keys(value).length === 2) {
            return { t: 'encrypted', c: value.c };
        }
    }
    return StoredJsonContentEnvelopeSchema.parse(value);
}

function projectRequest(row: Readonly<{
    id: string;
    roundOrdinal: number;
    principal: unknown;
    required: boolean;
    eligibleAccounts: readonly Readonly<{ accountId: string }>[];
}>, audience: ReadonlySet<string>): ReviewRequestedReviewerV1 {
    const principal = parseStoredPrincipalRef(row.principal);
    return { id: row.id, roundOrdinal: row.roundOrdinal, principal, required: row.required,
        needsAccess: row.eligibleAccounts.some(account => !audience.has(account.accountId)) };
}
function groupByReview<T extends { reviewId: string }>(rows: readonly T[]): ReadonlyMap<string, readonly T[]> {
    const result = new Map<string, T[]>();
    for (const row of rows) {
        const group = result.get(row.reviewId);
        if (group) group.push(row); else result.set(row.reviewId, [row]);
    }
    return result;
}

type AdmittedReviewAttentionFact = Readonly<{ currentRoundOrdinal: number; pendingDecisionCount: number }>;
type HumanReadInput = Readonly<{
    actorAccountId: string;
    reviews: readonly ReviewAccessCapability[];
    /** Metadata and counts already read in this admitted list snapshot. */
    facts?: ReadonlyMap<string, AdmittedReviewAttentionFact>;
    currentRequests?: ReadonlyMap<string, boolean>;
}>;

/** Review human-state selection for ordered lists. Each request settles independently. */
export async function readCurrentReviewRequestStateInTx(tx: Tx, actorAccountId: string,
    reviewIds: readonly string[]): Promise<ReadonlyMap<string, boolean>> {
    if (reviewIds.length === 0) return new Map();
    const { sql: runtime, identifier: name } = storageSql();
    const sql = runtime.sql;
    const review = name('reviewId');
    const round = name('roundOrdinal');
    const request = name('requestId');
    const account = name('accountId');
    const result = new Map<string, boolean>();
    for (const chunk of portableQueryChunks({ values: reviewIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.$queryRaw<{
            reviewId: string; roundOrdinal: number; requestId: string; accountId: string; submittedBy: string | null;
        }[]>(sql`
            SELECT r.${review} AS ${review}, r.${round} AS ${round}, r.id AS ${request},
                eligible.${account} AS ${account}, v.${account} AS ${name('submittedBy')}
            FROM ${name('ReviewRequestedReviewerAccount')} caller
            JOIN ${name('ReviewRequestedReviewer')} r ON r.id = caller.${request}
            JOIN ${name('ReviewMetadata')} m ON m.${name('artifactId')} = r.${review} AND m.${name('currentRoundOrdinal')} = r.${round}
            JOIN ${name('ReviewRequestedReviewerAccount')} eligible ON eligible.${request} = r.id
            LEFT JOIN ${name('ReviewVerdict')} v ON v.${review} = r.${review}
                AND v.${round} = r.${round} AND v.${account} = eligible.${account}
            WHERE r.${review} IN (${runtime.join(chunk)}) AND caller.${account} = ${actorAccountId}
        `);
        for (const [reviewId, members] of groupByReview(rows)) {
            const roundOrdinal = members[0]!.roundOrdinal;
            const byRequest = new Map<string, string[]>();
            const submitted = new Set<string>();
            for (const member of members) {
                const prior = byRequest.get(member.requestId);
                if (prior) prior.push(member.accountId);
                else byRequest.set(member.requestId, [member.accountId]);
                if (member.submittedBy !== null) submitted.add(member.submittedBy);
            }
            const state = projectReviewRequestStateV1({
                actorAccountId,
                roundOrdinal,
                requests: [...byRequest.values()].map(eligibleAccountIds => ({ roundOrdinal, eligibleAccountIds })),
                verdicts: [...submitted].map(accountId => ({ roundOrdinal, accountId })),
            });
            if (state.eligible) result.set(reviewId, state.open);
        }
    }
    return result;
}

async function readHumanRowsInTx(tx: Tx, input: HumanReadInput): Promise<ReadonlyMap<string, HumanRows>> {
    const result = new Map<string, HumanRows>();
    if (input.reviews.length === 0) return result;
    const counts = input.facts === undefined ? await readAdmittedReviewCountsInTx(tx, input.reviews.map(row => row.reviewId)) : undefined;
    const allKnownRounds = input.reviews.every(access =>
        input.facts?.has(access.reviewId) || access.currentRoundOrdinal !== undefined,
    );
    for (const accesses of portableQueryChunks({ values: input.reviews, bindingsPerValue: allKnownRounds ? 2 : 1 })) {
        const reviewIds = accesses.map(access => access.reviewId);
        const knownRoundOf = (access: ReviewAccessCapability): number | undefined =>
            input.facts?.get(access.reviewId)?.currentRoundOrdinal ?? access.currentRoundOrdinal;
        const missingMetadataIds = accesses
            .filter(access => knownRoundOf(access) === undefined)
            .map(access => access.reviewId);
        const currentRounds = missingMetadataIds.length === 0
            ? accesses.map(access => ({ reviewId: access.reviewId, roundOrdinal: knownRoundOf(access)! }))
            : undefined;
        const knownMetadataRows = accesses.flatMap(access => {
            const round = knownRoundOf(access);
            return round === undefined ? [] : [{ artifactId: access.reviewId, currentRoundOrdinal: round }];
        });
        const fetchedMetadataRows = missingMetadataIds.length > 0
            ? await tx.reviewMetadata.findMany({ where: { artifactId: { in: missingMetadataIds } }, select: { artifactId: true, currentRoundOrdinal: true } })
            : [];
        const requestRows = await tx.reviewRequestedReviewer.findMany({
            where: currentRounds === undefined
                ? { reviewId: { in: reviewIds } }
                : currentRounds.length === 1 ? currentRounds[0] : { OR: currentRounds },
            orderBy: [{ roundOrdinal: 'asc' }, ...reviewRequestedReviewerAdmissionOrder],
            select: { reviewId: true, id: true, roundOrdinal: true, principal: true, required: true,
                eligibleAccounts: { select: { accountId: true } } },
        });
        const verdictRows = await tx.reviewVerdict.findMany({
            where: { reviewId: { in: reviewIds } },
            orderBy: [{ roundOrdinal: 'asc' }, { accountId: 'asc' }],
            select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true },
        });
        const metadataById = new Map([...knownMetadataRows, ...fetchedMetadataRows].map(row => [row.artifactId, row]));
        const requestsById = groupByReview(requestRows);
        const verdictsById = groupByReview(verdictRows);
        const audiences = requestsById.size === 0
            ? new Map<string, readonly string[]>()
            : await resolveArtifactAudiencesInTx(tx, [...requestsById.keys()]);
        for (const access of accesses) {
            const metadata = metadataById.get(access.reviewId);
            if (!metadata) throw Object.assign(new Error('review_not_found'), { code: 'review_not_found' });
            const pendingDecisionCount = input.facts?.get(access.reviewId)?.pendingDecisionCount ?? counts?.get(access.reviewId)?.needsDecision ?? 0;
            result.set(access.reviewId, projectHumanRows({ actorAccountId: input.actorAccountId, access,
                currentRoundOrdinal: metadata.currentRoundOrdinal,
                pendingDecisionCount,
                audience: new Set(audiences.get(access.reviewId) ?? []),
                requestRows: requestsById.get(access.reviewId) ?? [], verdictRows: verdictsById.get(access.reviewId) ?? [] }));
        }
    }
    return result;
}

function projectHumanRows(input: Readonly<{
    actorAccountId: string; access: ReviewAccessCapability; currentRoundOrdinal: number; pendingDecisionCount: number;
    audience: ReadonlySet<string>;
    requestRows: readonly Readonly<{ id: string; roundOrdinal: number; principal: unknown; required: boolean;
        eligibleAccounts: readonly Readonly<{ accountId: string }>[] }>[];
    verdictRows: readonly Readonly<{ accountId: string; roundOrdinal: number; verdict: string; content: unknown; revision: number; submittedAt: Date }>[];
}>): HumanRows {
    const { requestRows, verdictRows } = input;
    const currentRequests = requestRows.filter(row => row.roundOrdinal === input.currentRoundOrdinal);
    const requests = currentRequests.map(row => projectRequest(row, input.audience));
    const verdicts = verdictRows.map(row => ({ accountId: row.accountId, roundOrdinal: row.roundOrdinal,
        verdict: row.verdict as ReviewVerdictV1['verdict'], content: row.content === null ? undefined : parseStoredContentEnvelope(row.content),
        submittedAt: row.submittedAt.getTime(), revision: row.revision }));
    const canRead = true;
    const canDecide = input.access.level !== 'view';
    const needsYou = projectReviewNeedsYouV1({ reviewId: input.access.reviewId,
        roundOrdinal: input.currentRoundOrdinal, actorAccountId: input.actorAccountId, canRead, canDecide,
        pendingDecisionCount: input.pendingDecisionCount, requests: currentRequests.map(request => ({ roundOrdinal: request.roundOrdinal,
            eligibleAccountIds: request.eligibleAccounts.map(account => account.accountId) })),
        verdicts });
    return { requests, verdicts, needsYou };
}

/** Canonical admitted human-state reader. Access must already be resolved at request admission. */
export async function readAdmittedReviewHumanStateInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    access: ReviewAccessCapability;
    /** Already read by the composed detail owner in this admitted snapshot. */
    facts?: AdmittedReviewAttentionFact;
}>): Promise<ReviewHumanStateV1> {
    const rows = (await readHumanRowsInTx(tx, { actorAccountId: input.actorAccountId, reviews: [input.access],
        facts: input.facts === undefined ? undefined : new Map([[input.access.reviewId, input.facts]]) })).get(input.access.reviewId)!;
    return { reviewId: input.access.reviewId,
        roundOrdinal: rows.needsYou.roundOrdinal, requests: [...rows.requests], verdicts: [...rows.verdicts],
        needsYou: rows.needsYou };
}

/** Batch projection used by list and Inbox consumers; it performs no per-review access lookup. */
export async function readAdmittedReviewNeedsYouInTx(tx: Tx, input: HumanReadInput): Promise<ReadonlyMap<string, ReviewNeedsYouV1>> {
    const result = new Map<string, ReviewNeedsYouV1>();
    if (input.reviews.length === 0) return result;
    const counts = input.facts === undefined ? await readAdmittedReviewCountsInTx(tx, input.reviews.map(row => row.reviewId)) : undefined;
    // The caller Account plus Prisma's implicit LIMIT and OFFSET also consume bindings.
    for (const accesses of portableQueryChunks({ values: input.reviews, bindingsPerValue: 2, fixedBindings: 3 })) {
        const metadataRows = input.facts === undefined
            ? await tx.reviewMetadata.findMany({ where: { artifactId: { in: accesses.map(access => access.reviewId) } },
                select: { artifactId: true, currentRoundOrdinal: true } })
            : accesses.map(access => ({ artifactId: access.reviewId, currentRoundOrdinal: input.facts!.get(access.reviewId)!.currentRoundOrdinal }));
        const currentRequests = input.currentRequests;
        if (currentRequests !== undefined) {
            const metadataById = new Map(metadataRows.map(row => [row.artifactId, row]));
            for (const access of accesses) {
                const metadata = metadataById.get(access.reviewId);
                if (!metadata) throw Object.assign(new Error('review_not_found'), { code: 'review_not_found' });
                const pendingDecisionCount = input.facts?.get(access.reviewId)?.pendingDecisionCount ?? counts?.get(access.reviewId)?.needsDecision ?? 0;
                result.set(access.reviewId, projectReviewNeedsYouV1({ reviewId: access.reviewId,
                    roundOrdinal: metadata.currentRoundOrdinal, canRead: true, canDecide: access.level !== 'view', pendingDecisionCount,
                    requestState: { eligible: currentRequests.has(access.reviewId), open: currentRequests.get(access.reviewId) === true },
                }));
            }
            continue;
        }
        const currentRounds = metadataRows.map(row => ({ reviewId: row.artifactId, roundOrdinal: row.currentRoundOrdinal }));
        const requestRows = currentRounds.length === 0 ? [] : await tx.reviewRequestedReviewer.findMany({
            where: { OR: currentRounds, eligibleAccounts: { some: { accountId: input.actorAccountId } } },
            select: { reviewId: true, roundOrdinal: true, eligibleAccounts: { select: { accountId: true } } },
        });
        const metadataById = new Map(metadataRows.map(row => [row.artifactId, row]));
        const requestsById = groupByReview(requestRows);
        // Verdicts only affect requestedVerdict when the caller is eligible on at least one current-round request.
        const requestedRounds = [...requestsById.keys()].map(reviewId => ({
            reviewId, roundOrdinal: metadataById.get(reviewId)!.currentRoundOrdinal,
        }));
        const verdictRows = requestedRounds.length === 0 ? [] : await tx.reviewVerdict.findMany({
            where: requestedRounds.length === 1 ? requestedRounds[0] : { OR: requestedRounds },
            select: { reviewId: true, accountId: true, roundOrdinal: true },
        });
        const verdictsById = groupByReview(verdictRows);
        for (const access of accesses) {
            const metadata = metadataById.get(access.reviewId);
            if (!metadata) throw Object.assign(new Error('review_not_found'), { code: 'review_not_found' });
            const pendingDecisionCount = input.facts?.get(access.reviewId)?.pendingDecisionCount ?? counts?.get(access.reviewId)?.needsDecision ?? 0;
            result.set(access.reviewId, projectReviewNeedsYouV1({ reviewId: access.reviewId,
                roundOrdinal: metadata.currentRoundOrdinal, actorAccountId: input.actorAccountId,
                canRead: true, canDecide: access.level !== 'view',
                pendingDecisionCount,
                requests: (requestsById.get(access.reviewId) ?? []).map(row => ({ roundOrdinal: row.roundOrdinal,
                    eligibleAccountIds: row.eligibleAccounts.map(account => account.accountId) })),
                verdicts: verdictsById.get(access.reviewId) ?? [],
            }));
        }
    }
    return result;
}

export async function setAdmittedReviewersInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    access: ReviewAccessCapability;
    request: ReviewReviewersSetInputV1;
}>): Promise<ReviewHumanStateV1> {
    if (!hasResourceAccessLevelV1(input.access.level, 'edit')) throw Object.assign(new Error('review_access_forbidden'), { code: 'review_access_forbidden' });
    const current = input.access.currentRoundOrdinal !== undefined
        ? { currentRoundOrdinal: input.access.currentRoundOrdinal }
        : await tx.reviewMetadata.findUnique({ where: { artifactId: input.access.reviewId }, select: { currentRoundOrdinal: true } });
    const previous = await tx.reviewRequestedReviewer.findMany({
        where: { reviewId: input.access.reviewId, roundOrdinal: input.request.roundOrdinal },
        orderBy: reviewRequestedReviewerAdmissionOrder,
        select: { id: true, reviewId: true, roundOrdinal: true, principalKey: true, principal: true, required: true,
            eligibleAccounts: { select: { accountId: true } } },
    });
    const verdictRows = await tx.reviewVerdict.findMany({
        where: { reviewId: input.access.reviewId },
        orderBy: [{ roundOrdinal: 'asc' }, { accountId: 'asc' }],
        select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true },
    });
    const counts = await readAdmittedReviewCountsInTx(tx, [input.access.reviewId]);
    if (!current || current.currentRoundOrdinal !== input.request.roundOrdinal) throw Object.assign(new Error('review_round_not_admitted'), { code: 'review_round_not_admitted' });
    const requested = new Map(input.request.reviewers.map(reviewer => [reviewReviewerPrincipalKey(reviewer.principal), reviewer]));
    if (requested.size !== input.request.reviewers.length) throw Object.assign(new Error('review_request_duplicate'), { code: 'review_request_duplicate' });
    const previousByKey = new Map(previous.map(row => [row.principalKey, row]));
    const removed = previous.filter(row => !requested.has(row.principalKey));
    const added = input.request.reviewers.filter(reviewer => !previousByKey.has(reviewReviewerPrincipalKey(reviewer.principal)));
    const changed = previous.filter(row => requested.has(row.principalKey) && requested.get(row.principalKey)!.required !== row.required);
    for (const chunk of portableQueryChunks({ values: removed, bindingsPerValue: 1 })) {
        await tx.reviewRequestedReviewer.deleteMany({ where: { id: { in: chunk.map(row => row.id) } } });
    }
    for (const required of [true, false]) {
        const ids = changed.filter(row => requested.get(row.principalKey)!.required === required).map(row => row.id);
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.reviewRequestedReviewer.updateMany({ where: { id: { in: [...chunk] } }, data: { required } });
        }
    }
    const inserted = added.length ? await admitReviewRequestedReviewersInTx(tx, { reviewId: input.access.reviewId,
        roundOrdinal: input.request.roundOrdinal, reviewers: added }) : [];
    const publishedAudience = removed.length || added.length || changed.length
        ? await publishReviewChangeInTx(tx, { reviewId: input.access.reviewId })
        : undefined;
    const removedIds = new Set(removed.map(row => row.id));
    const nextRequestRows = [
        ...previous.filter(row => !removedIds.has(row.id)).map(row => ({
            id: row.id,
            roundOrdinal: row.roundOrdinal,
            principal: row.principal,
            required: requested.get(row.principalKey)!.required,
            eligibleAccounts: row.eligibleAccounts,
        })),
        ...inserted,
    ];
    const audience = nextRequestRows.length === 0
        ? []
        : publishedAudience ?? await resolveArtifactAudienceInTx(tx, input.access.reviewId);
    const rows = projectHumanRows({
        actorAccountId: input.actorAccountId,
        access: input.access,
        currentRoundOrdinal: current.currentRoundOrdinal,
        pendingDecisionCount: counts.get(input.access.reviewId)?.needsDecision ?? 0,
        audience: new Set(audience),
        requestRows: nextRequestRows,
        verdictRows,
    });
    return {
        reviewId: input.access.reviewId,
        roundOrdinal: rows.needsYou.roundOrdinal,
        requests: [...rows.requests],
        verdicts: [...rows.verdicts],
        needsYou: rows.needsYou,
    };
}

export async function submitAdmittedReviewVerdictInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    access: ReviewAccessCapability;
    request: ReviewVerdictSubmitInputV1;
}>): Promise<ReviewHumanStateV1> {
    if (input.access.reviewId !== input.request.reviewId) throw Object.assign(new Error('review_not_found'), { code: 'review_not_found' });
    const metadata = input.access.currentRoundOrdinal !== undefined
        ? { currentRoundOrdinal: input.access.currentRoundOrdinal }
        : await tx.reviewMetadata.findUnique({ where: { artifactId: input.request.reviewId }, select: { currentRoundOrdinal: true } });
    if (!metadata || metadata.currentRoundOrdinal !== input.request.roundOrdinal) throw Object.assign(new Error('review_round_not_admitted'), { code: 'review_round_not_admitted' });
    const requestRows = await tx.reviewRequestedReviewer.findMany({
        where: { reviewId: input.request.reviewId, roundOrdinal: input.request.roundOrdinal },
        orderBy: reviewRequestedReviewerAdmissionOrder,
        select: { reviewId: true, id: true, roundOrdinal: true, principal: true, required: true,
            eligibleAccounts: { select: { accountId: true } } },
    });
    const isRequested = requestRows.some(row => row.eligibleAccounts.some(account => account.accountId === input.actorAccountId));
    if (!isRequested) throw Object.assign(new Error('review_reviewer_not_requested'), { code: 'review_reviewer_not_requested' });
    const verdictRows = await tx.reviewVerdict.findMany({
        where: { reviewId: input.request.reviewId },
        orderBy: [{ roundOrdinal: 'asc' }, { accountId: 'asc' }],
        select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true },
    });
    const counts = await readAdmittedReviewCountsInTx(tx, [input.request.reviewId]);
    const previous = verdictRows.find(row => row.roundOrdinal === input.request.roundOrdinal && row.accountId === input.actorAccountId);
    const revision = previous?.revision ?? 0;
    if (input.request.expectedRevision !== undefined && input.request.expectedRevision !== revision) throw Object.assign(new Error('review_verdict_revision_mismatch'), { code: 'review_verdict_revision_mismatch' });
    const content = input.request.content;
    if (content && (content.t === 'encrypted' ? 'e2ee' : 'plain') !== input.access.encryptionMode) throw Object.assign(new Error('review_verdict_encryption_mode_mismatch'), { code: 'review_verdict_encryption_mode_mismatch' });
    if (content?.t === 'plain') {
        const opened = ReviewVerdictContentV1Schema.safeParse(content.v);
        if (!opened.success || opened.data.reviewId !== input.request.reviewId || opened.data.roundOrdinal !== input.request.roundOrdinal
            || opened.data.accountId !== input.actorAccountId || opened.data.revision !== revision + 1) {
            throw Object.assign(new Error('review_verdict_content_mismatch'), { code: 'review_verdict_content_mismatch' });
        }
    }
    let nextVerdictRows = verdictRows;
    let publishedAudience: readonly string[] | undefined;
    // An identical prose-free retry preserves the existing prose and its revision binding.
    // A different verdict without prose replaces it; old ciphertext cannot bind to the new revision.
    if (!(previous?.verdict === input.request.verdict && content === undefined)) {
        const saved = await tx.reviewVerdict.upsert({
            where: { reviewId_roundOrdinal_accountId: { reviewId: input.request.reviewId, roundOrdinal: input.request.roundOrdinal, accountId: input.actorAccountId } },
            create: { reviewId: input.request.reviewId, roundOrdinal: input.request.roundOrdinal, accountId: input.actorAccountId, verdict: input.request.verdict, content: content ?? undefined, revision: revision + 1 },
            update: { verdict: input.request.verdict, content: content ?? prismaRuntime.DbNull, revision: revision + 1 },
            select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true },
        });
        publishedAudience = await publishReviewChangeInTx(tx, { reviewId: input.request.reviewId });
        const replaced = verdictRows.filter(row => !(row.roundOrdinal === saved.roundOrdinal && row.accountId === saved.accountId));
        replaced.push(saved);
        replaced.sort((left, right) => left.roundOrdinal - right.roundOrdinal || left.accountId.localeCompare(right.accountId));
        nextVerdictRows = replaced;
    }
    const audience = publishedAudience ?? await resolveArtifactAudienceInTx(tx, input.request.reviewId);
    const rows = projectHumanRows({
        actorAccountId: input.actorAccountId,
        access: input.access,
        currentRoundOrdinal: metadata.currentRoundOrdinal,
        pendingDecisionCount: counts.get(input.access.reviewId)?.needsDecision ?? 0,
        audience: new Set(audience),
        requestRows,
        verdictRows: nextVerdictRows,
    });
    return {
        reviewId: input.access.reviewId,
        roundOrdinal: rows.needsYou.roundOrdinal,
        requests: [...rows.requests],
        verdicts: [...rows.verdicts],
        needsYou: rows.needsYou,
    };
}
