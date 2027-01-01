import type { NotificationsService } from '@happier-dev/plugin-sdk/notifications';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, readOwnedAccountNoticeHeaderV1, ReviewAttentionV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import {
    MAX_TRIAGE_LIST_WINDOW_ROWS_V1, readReviewTriageRouteV1, reviewTriageLocalRefV1,
    type TriageGetInputV1, type TriageGetResultV1, type TriageReadAttentionInputV1,
    type TriageReadAttentionResultV1, type TriageScanInputV1, type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import type { TriageDataActionContext } from '../actions/dataContext.js';

type Context = Pick<TriageDataActionContext, 'signal'> & { services: Pick<TriageDataActionContext['services'], 'actions'> };
type Review = PluginActionResultById['reviews.list']['items'][number];
type Facts = Review['needsYou'];
type ReviewHeader = Readonly<{ title: string; requestedBy: unknown }>;
type ReviewHeaders = ReadonlyMap<string, ReviewHeader>;
export type ReviewNoticeV1 = Pick<Parameters<NotificationsService['send']>[0], 'itemId' | 'title' | 'type' | 'page'>;
const unavailable = { class: 'transient', code: 'review_unavailable' } as const;

export const REVIEW_DRAFT_V1 = { v: 1, keyStability: 'stable', binding: { purpose: 'reviews', source: 'accountData' },
    localInstanceKey: 'reviews', configuration: { v: 1, token: 'happier-reviews-v1' }, locator: { v: 1, displayLabel: 'Reviews' } } as const;
export const REVIEW_ACCOUNT_DATA_INSTANCE_V1 = { sourceInstanceId: 'f2494c84-85b6-4c0c-a99a-9a36765ed07e',
    configurationRowId: 'happier-reviews', draft: REVIEW_DRAFT_V1 } as const;

async function readHeaders(reviewIds: readonly string[], context: Context): Promise<ReviewHeaders> {
    if (reviewIds.length === 0) return new Map();
    // Only the recipient opens sealed titles; a page needs one selected header
    // batch, while the Review document remains unopened until explicit demand.
    const result = await context.services.actions.execute('artifact.list', { artifactIds: [...reviewIds] }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) throw new Error('Review title unavailable');
    return new Map(result.items.map(artifact => [artifact.artifactId, projectHeader(artifact.header)] as const));
}
function projectHeader(raw: Readonly<{ title?: unknown; requestedBy?: unknown }>): ReviewHeader {
    return { title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'Review', requestedBy: raw.requestedBy };
}
async function detailHeader(result: PluginActionResultById['review.get'], context: Context): Promise<ReviewHeader> {
    // Older Homes ignore the header hint, and still receive the same closed request body.
    if (result.reviewHeader === undefined) return header(result.review.reviewId, await readHeaders([result.review.reviewId], context));
    if (result.reviewHeader === null) throw new Error('Review title unavailable');
    return projectHeader(result.reviewHeader);
}
function header(reviewId: string, headers: ReviewHeaders) {
    const value = headers.get(reviewId);
    if (value === undefined) throw new Error('Review title unavailable');
    return value;
}
function attention(facts: Facts, review: Pick<Review, 'subjectKind' | 'state' | 'counts'>, { title, requestedBy }: ReviewHeader): Extract<TriageReadAttentionResultV1, { kind: 'page' }>['items'][number] {
    const notice = { localRef: reviewTriageLocalRefV1(facts.reviewId), reason: facts.reason, type: 'decision' as const,
        title, resolved: !facts.needsYou };
    const { findingsBySeverity, blockingCount } = review.counts;
    const result: 'settled' | 'reported' | undefined = facts.canSubmitVerdict && !facts.requestedVerdict && !facts.continuationRequested ? 'settled'
        : review.state === 'completed' || review.state === 'partial' ? 'reported' : undefined;
    const noticeActivity = { kind: 'review' as const, verdictOwed: facts.requestedVerdict,
        ...(result !== undefined && { result }),
        ...(findingsBySeverity !== undefined && { findingsBySeverity }),
        ...(blockingCount !== undefined && { blockingCount }),
    };
    if (!facts.needsYou) return { ...notice, noticeActivity };

    // For active attention, a request takes precedence. Without one, a finding needs a decision.
    const reviewAttention = { requestedVerdict: facts.requestedVerdict, subjectKind: review.subjectKind };
    if (requestedBy === undefined) return { ...notice, reviewAttention, noticeActivity };
    const projected = ReviewAttentionV1ProtocolSchema.safeParse({ ...reviewAttention, requestedBy });
    return { ...notice, reviewAttention: projected.success ? projected.data : reviewAttention, noticeActivity };
}

/** The Review owner already intersected request eligibility with Artifact access. */
export async function readOneReviewAttentionV1(reviewId: string, context: Context) {
    const { actions } = context.services;
    const options = { signal: context.signal };
    const result = await actions.execute('reviews.list', { reviewIds: [reviewId] }, options);
    if (isPluginActionApprovalRequestCreated(result)) throw new Error('Review unavailable');
    const review = result.items.find(item => item.reviewId === reviewId);
    if (review) {
        return attention(review.needsYou, review, header(reviewId, await readHeaders([reviewId], context)));
    }

    // The list also omits Reviews blocked on Team sign-in. Only detail names that Team.
    try {
        await actions.execute('review.get', { reviewId }, options);
    } catch (error) {
        if (isPluginError(error) && error.code === 'review_not_found'
            && error.details && typeof error.details === 'object' && 'error' in error.details
            && error.details.error === 'review_not_found' && !('signInTeamId' in error.details)) return null;
        throw error;
    }
    // Access may have changed between the two reads, or detail may need approval.
    return undefined;
}

/** Finite pages reconnect through the existing lifecycle; no Review polling. */
export async function readReviewAttentionV1(input: TriageReadAttentionInputV1, context: Context): Promise<TriageReadAttentionResultV1> {
    const result = await context.services.actions.execute('reviews.list', { scope: 'needsYou', limit: MAX_TRIAGE_LIST_WINDOW_ROWS_V1,
        ...(input.cursor ? { cursor: input.cursor.token } : {}) }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) return { kind: 'failed', failure: unavailable };
    const headers = await readHeaders(result.items.map(review => review.reviewId), context);
    return { kind: 'page', items: result.items.map(review => attention(review.needsYou, review, header(review.reviewId, headers))),
        nextPage: result.cursor !== null, ...(result.cursor === null ? {} : { cursor: { v: 1, token: result.cursor } }) };
}

/** Reconnect can settle an existing Inbox notice even when its Review left the attention selection. */
export async function readUnresolvedReviewNoticesV1(context: Context) {
    const notices = new Map<string, ReviewNoticeV1>();
    let cursor: string | undefined;
    do {
        const page = await context.services.actions.execute('artifact.list', { kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
            ...(cursor === undefined ? {} : { cursor }) }, { signal: context.signal });
        if (isPluginActionApprovalRequestCreated(page)) throw new Error('Review notices unavailable');
        for (const artifact of page.items) {
            const notice = readOwnedAccountNoticeHeaderV1(artifact, artifact.ownerAccountId);
            const target = notice?.page;
            if (notice?.source.kind !== 'plugin' || !target || !('pageId' in target) || notice.resolved) continue;
            const reviewId = readReviewTriageRouteV1(notice.source.pluginId, target.pageId, target.subPath);
            if (reviewId !== null) notices.set(reviewId, { itemId: notice.source.itemId, title: notice.title, type: notice.type, page: target });
        }
        cursor = page.nextCursor;
        context.signal.throwIfAborted();
    } while (cursor !== undefined);
    return notices;
}

/**
 * The same Review fact as the Inbox byline: a request is the reader's requested review (said by Triage's one
 * involvement reason, as for every source); without one, a pending finding needs their decision.
 */
function viewer(facts: Facts): Extract<TriageGetResultV1, { kind: 'present' }>['viewer'] {
    if (facts.needsYou && facts.requestedVerdict) return { involvement: ['reviewRequested'] };
    return { involvement: [], sourceAttention: facts.needsYou
        ? { level: 'required', reasonId: facts.reason, reasonLabel: 'Needs your decision' } : { level: 'none' } };
}
function observation(review: Omit<Review, 'needsYou'>, facts: Facts, { title }: ReviewHeader): Extract<TriageGetResultV1, { kind: 'present' }> {
    return { kind: 'present', localRef: reviewTriageLocalRefV1(review.reviewId),
        // The place is the Reviews list itself; the id only routes (a raw id is never a place).
        locator: { v: 1, displayPath: 'Reviews', routingToken: review.reviewId },
        snapshot: { v: 1, title, scopeLabel: 'Reviews', facts: [],
            ...(review.currentRoundOrdinal > 1 ? { designation: `Round ${review.currentRoundOrdinal}` } : {}),
            state: { presentation: facts.needsYou ? 'active' : 'resolved', nativeLabel: facts.needsYou ? 'Needs you' : 'Reviewed' },
            createdAtMs: review.createdAt },
        viewer: viewer(facts), sourceUpdatedAtMs: review.updatedAt };
}
export async function getReviewV1(input: TriageGetInputV1, context: Context): Promise<TriageGetResultV1> {
    const result = await context.services.actions.execute('review.get', { reviewId: input.localRef.entryId, includeHeaderArtifact: true }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) return { kind: 'unresolved', localRef: input.localRef, failure: unavailable };
    return observation(result.review, result.human.needsYou, await detailHeader(result, context));
}
export async function scanReviewsV1(input: TriageScanInputV1, context: Context): Promise<TriageScanResultV1> {
    let limit: number;
    let cursor: string | undefined;
    if (input.page.kind === 'initial') {
        limit = input.page.limit;
    } else {
        let continuation: unknown;
        try { continuation = JSON.parse(input.page.continuation.token); }
        catch { /* An invalid token cannot resume the Review scan. */ }
        if (typeof continuation !== 'object' || continuation === null
            || !('cursor' in continuation) || typeof continuation.cursor !== 'string' || continuation.cursor.length === 0
            || !('limit' in continuation) || typeof continuation.limit !== 'number'
            || !Number.isSafeInteger(continuation.limit) || continuation.limit < 1) {
            return { kind: 'failed', failure: { class: 'unsupportedContract', code: 'review_invalid_continuation' } };
        }
        cursor = continuation.cursor;
        limit = continuation.limit;
    }
    const result = await context.services.actions.execute('reviews.list', { limit,
        ...(cursor === undefined ? {} : { cursor }) }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) return { kind: 'failed', failure: unavailable };
    const headers = await readHeaders(result.items.map(review => review.reviewId), context);
    const observations = result.items.map(review => observation(review, review.needsYou, header(review.reviewId, headers)));
    // The native cursor names a position. Only the source's token carries the admitted page size.
    return result.cursor === null ? { kind: 'complete', observations, evidence: { kind: 'walkFinished' } }
        : { kind: 'page', observations, continuation: { v: 1, token: JSON.stringify({ cursor: result.cursor, limit }) },
            evidence: { kind: 'partial', reason: 'pageLimit' } };
}
