import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1, type ReviewCommentListResponseV1, type ReviewCommentGetResponseV1, type ReviewCommentReplyResponseV1, type ReviewCommentTransitionResponseV1, type ReviewCommentBulkTransitionResponseV1 } from '@happier-dev/protocol/reviews/comments/actions';
import type { ReviewCommentScopeV1, ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { matchesReviewCommentListFilters } from '@happier-dev/protocol/reviews/comments/queries';
import { readReviewFindingDecisionV1, type ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createActionExecuteFailureError, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';

import { randomUUID } from '@/platform/randomUUID';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { findLast } from '@/utils/findLast';

import type { ReviewCommentUiActionExecutor } from './api';
import type { OpenedArtifactViewContent } from '@/sync/engine/artifacts/syncArtifacts';

/**
 * The durable `ReviewComment`s one review run materialized, shared by every surface that shows that
 * review (its transcript card, its run pane). A finding's decision lives only in its comment: this
 * module reads it with `reviews.comments.list` and writes single or selected decisions with
 * `reviews.comments.transition` / `reviews.comments.bulkTransition` (CAS), so every surface agrees.
 *
 * Every entry belongs to the exact Home and Account the review was opened under: reads and writes
 * go through the one Action front door bound to that Home with that Account expected, so a review
 * of another Home never reaches the focused one, and work captured under an Account that is no
 * longer the Home's is refused instead of sent as someone else.
 *
 * SCM panels, native Reviews and retained run adapters consume these same windows and confirmed
 * writes. Different selectors can hold the same comment; its revision and pending decision agree.
 */
export type ReviewRunCommentsTarget = Readonly<{
    scope: ServerAccountScope;
    reviewId?: string;
    sessionId?: string;
    runId?: string;
    projectId?: string;
    workspace?: ReviewCommentScopeV1['workspace'];
    workspaceId?: string;
} & ({ reviewId: string } | { sessionId: string } | { projectId: string }
    | { workspace: NonNullable<ReviewCommentScopeV1['workspace']> } | { workspaceId: string })>;

/** The answered Review, or the materializer's typed comment reference, supplies native Review identity; old runs remain unbound. */
export function reviewRunCommentsTargetFromFindings(payload: Readonly<{
    runRef: Readonly<{ runId: string }>;
    sessionReview?: Readonly<{ reviewId: string }> | null;
    findings: readonly Readonly<{ comment?: Readonly<{ reviewId?: string }> }>[];
}>): Readonly<{ runId: string; reviewId?: string }> {
    const reviewId = payload.sessionReview?.reviewId ?? payload.findings.find(finding => finding.comment?.reviewId)?.comment?.reviewId;
    return { runId: payload.runRef.runId, ...(reviewId ? { reviewId } : {}) };
}

export type ReviewRunCommentsSnapshot = Readonly<{
    status: 'idle' | 'loading' | 'loaded' | 'failed';
    comments: readonly ReviewCommentV1[];
    cursor: string | null;
    /** The admitted read's settled refusal, beside any still-visible rows. */
    failure?: ActionExecuteFailure | undefined;
    loadingMore: boolean;
    loadMoreFailed: boolean;
    /** Decisions sent but not yet confirmed, by comment id; shown the moment they are made. */
    pending: Readonly<Record<string, ReviewTriageStatus>>;
}>;

type Entry = {
    target: ReviewRunCommentsTarget;
    snapshot: ReviewRunCommentsSnapshot;
    visibilityWithdrawn: boolean;
    /** The latest link stays open when the first page leaves its comment out. */
    addressedCommentId: string | null;
    inFlight: Promise<void> | null;
    controller: AbortController | null;
    listeners: Set<() => void>;
};
type CommentWriteChain = { write: Promise<void>; pending: ReviewTriageStatus | undefined };

export const EMPTY_REVIEW_RUN_COMMENTS_SNAPSHOT: ReviewRunCommentsSnapshot = Object.freeze({ status: 'idle', comments: [], pending: {}, cursor: null, loadingMore: false, loadMoreFailed: false });
const entries = new Map<string, Entry>();
/** One write chain per canonical comment, even when different selectors hold it. */
const writeChains = new Map<string, CommentWriteChain>();
let frontDoor: ReturnType<typeof createFrontDoorActionExecute> | null = null;

/** The review-comment Actions for one exact Home, refused unless that Home still signs in as the Account. */
export function createReviewCommentExecutor(scope: ServerAccountScope, openedContent?: OpenedArtifactViewContent): ReviewCommentUiActionExecutor {
    frontDoor ??= createFrontDoorActionExecute();
    const execute = frontDoor;
    return async (actionId, input, options) => {
        // Only the first list borrows the Artifact codec. The comments Action
        // still goes through its own admission and authenticated HTTP request.
        const opened = actionId === 'reviews.comments.list' ? openedContent : undefined;
        if (opened) openedContent = undefined;
        const read = opened ? createFrontDoorActionExecute(undefined, { openedReviewCommentListContent: opened }) : execute;
        const result = await read(actionId, input, {
            surface: 'ui',
            serverId: scope.serverId,
            expectedAccountId: scope.accountId,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
        if (!result.ok) throw createActionExecuteFailureError(result);
        return result.result;
    };
}

export function resolveReviewCommentExecutor(scope: ServerAccountScope, execute?: ReviewCommentUiActionExecutor): ReviewCommentUiActionExecutor {
    return execute ?? createReviewCommentExecutor(scope);
}

function queryOf(target: ReviewRunCommentsTarget) {
    return {
        ...(target.reviewId ? { reviewId: target.reviewId } : target.sessionId ? { sessionId: target.sessionId }
            : target.workspace ? { workspace: target.workspace } : { projectId: target.projectId, workspaceId: target.workspaceId }),
        ...(target.runId ? { runId: target.runId } : {}),
    };
}

function keyOf(target: ReviewRunCommentsTarget): string {
    return `${serverAccountScopeKeySuffix(target.scope)}\u0000${JSON.stringify(queryOf(target))}`;
}

function entryFor(target: ReviewRunCommentsTarget): Entry {
    const key = keyOf(target);
    let entry = entries.get(key);
    if (!entry) {
        entry = { target, snapshot: EMPTY_REVIEW_RUN_COMMENTS_SNAPSHOT, visibilityWithdrawn: false, addressedCommentId: null, inFlight: null, controller: null, listeners: new Set() };
        entries.set(key, entry);
    }
    return entry;
}

function commentWriteKey(scope: ServerAccountScope, commentId: string): string {
    return `${serverAccountScopeKeySuffix(scope)}\u0000${commentId}`;
}

function publish(entry: Entry, next: ReviewRunCommentsSnapshot): void {
    if (next === entry.snapshot) return;
    const previous = entry.snapshot;
    if (next.comments !== previous.comments) {
        const held = new Map(previous.comments.map(comment => [comment.id, comment]));
        const comments = next.comments.map(comment => {
            const current = held.get(comment.id);
            return current && sameStrictJsonValue(current, comment) ? current : comment;
        });
        next = { ...next, comments: comments.length === previous.comments.length
            && comments.every((comment, index) => comment === previous.comments[index]) ? previous.comments : comments };
        const pending: Record<string, ReviewTriageStatus> = {};
        for (const comment of next.comments) {
            const decision = writeChains.get(commentWriteKey(entry.target.scope, comment.id))?.pending;
            if (decision) pending[comment.id] = decision;
        }
        next = { ...next, pending };
    }
    if (next.pending !== previous.pending && sameStrictJsonValue(next.pending, previous.pending)) next = { ...next, pending: previous.pending };
    if (next.status === previous.status && next.comments === previous.comments && next.pending === previous.pending
        && next.failure === previous.failure
        && next.cursor === previous.cursor && next.loadingMore === previous.loadingMore && next.loadMoreFailed === previous.loadMoreFailed) return;
    entry.snapshot = next;
    for (const listener of entry.listeners) listener();
}

function reconcileComment(held: ReviewCommentV1, returned: ReviewCommentV1): ReviewCommentV1 {
    const current = held.serverRevision > returned.serverRevision ? held : returned;
    const other = current === held ? returned : held;
    // A decision's answer doesn't say whether this Account posted the version; only an edited body needs posting again.
    const known = other.published && !current.published && other.bodyVersion === current.bodyVersion
        ? { ...current, published: true as const } : current;
    // These are complete, append-only snapshots, independent of the body and decision revision.
    if ((other.appearances?.length ?? 0) <= (known.appearances?.length ?? 0)) return known;
    return { ...known, appearances: other.appearances };
}

/** Reconciles confirmed comment content and appearances across loaded runs. */
export function recordReviewCommentReads(comments: readonly ReviewCommentV1[], scope: ServerAccountScope): void {
    if (comments.length === 0) return;

    // Comment IDs are Home-local. Stage the whole batch against current rows before publishing any window.
    const windows = [...entries.values()]
        .filter(entry => !entry.visibilityWithdrawn && areServerAccountScopesEqual(entry.target.scope, scope) && entry.snapshot.status !== 'idle')
        .map(entry => ({
            entry,
            byId: new Map(entry.snapshot.comments.map(item => [item.id, item])),
            filters: { ...queryOf(entry.target), states: [], includeHistory: true, limit: REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1 },
            changed: false,
        }));
    if (windows.length === 0) return;

    for (const comment of comments) {
        let latest = comment;
        for (const window of windows) {
            const held = window.byId.get(comment.id);
            if (held) latest = reconcileComment(held, latest);
        }
        for (const window of windows) {
            const held = window.byId.get(latest.id);
            if (held === latest || (!held && !matchesReviewCommentListFilters(latest, window.filters))) continue;
            window.byId.set(latest.id, latest);
            window.changed = true;
        }
    }
    for (const { entry, byId, changed } of windows) {
        if (changed) publish(entry, { ...entry.snapshot, comments: [...byId.values()] });
    }
}

/** Reconciles a confirmed write through the same windows that own reads and pending decisions. */
export function recordReviewCommentWrites(comments: readonly ReviewCommentV1[], scope: ServerAccountScope): void {
    recordReviewCommentReads(comments, scope);
}


function setPending(entry: Entry, commentIds: readonly string[], decision: ReviewTriageStatus | null): void {
    for (const id of commentIds) writeChains.get(commentWriteKey(entry.target.scope, id))!.pending = decision ?? undefined;
    const selected = new Set(commentIds);
    for (const held of entries.values()) {
        if (held.visibilityWithdrawn || !areServerAccountScopesEqual(held.target.scope, entry.target.scope)) continue;
        const ids = held === entry ? commentIds : held.snapshot.comments.filter(comment => selected.has(comment.id)).map(comment => comment.id);
        if (ids.length === 0) continue;
        const pending = { ...held.snapshot.pending };
        for (const id of ids) {
            if (decision) pending[id] = decision;
            else delete pending[id];
        }
        publish(held, { ...held.snapshot, pending });
    }
}

export function readReviewRunComments(target: ReviewRunCommentsTarget): ReviewRunCommentsSnapshot {
    return entries.get(keyOf(target))?.snapshot ?? EMPTY_REVIEW_RUN_COMMENTS_SNAPSHOT;
}

function settleReadFailure(entry: Entry, failure: ActionExecuteFailure | null, read: 'window' | 'continuation' | 'comment'): void {
    // A missing single comment says nothing about the rest of the window.
    const singleCommentMissing = read === 'comment' && failure?.errorCode === 'review_comment_not_found';
    if (failure && !singleCommentMissing) {
        const { kind } = homeDomainFailureFromActionFailure(failure, read === 'comment' ? 'reviews.comments.get' : 'reviews.comments.list');
        entry.visibilityWithdrawn ||= isAuthoritativeScopedSnapshotRefusalKind(kind);
    }
    const retainedFailure = failure ?? entry.snapshot.failure;
    if (entry.visibilityWithdrawn) {
        publish(entry, { ...entry.snapshot, status: 'failed', comments: [], pending: {}, cursor: null,
            loadingMore: false, loadMoreFailed: false, failure: retainedFailure });
        return;
    }
    publish(entry, { ...entry.snapshot, status: read === 'continuation' ? entry.snapshot.status : 'failed',
        loadingMore: false, loadMoreFailed: read === 'continuation', failure: retainedFailure });
}

/** A pushed comment read failed; the window owns its retained rows and refusal. */
export function markReviewRunCommentsFailed(target: ReviewRunCommentsTarget, cause?: unknown): void {
    const entry = entries.get(keyOf(target));
    if (entry) settleReadFailure(entry, parseActionExecuteFailure(cause), 'comment');
}

export function subscribeReviewRunComments(target: ReviewRunCommentsTarget, listener: () => void): () => void {
    const entry = entryFor(target);
    entry.listeners.add(listener);
    return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0) {
            entry.controller?.abort();
            entry.controller = null;
            entry.inFlight = null;
            // Finite admitted writes retain their own entry until settlement; closed windows
            // retain neither decrypted rows nor a cache slot. Reopening starts a current read.
            if (entries.get(keyOf(target)) === entry) entries.delete(keyOf(target));
        }
    };
}

/**
 * Loads (or reloads) the run's comments. Concurrent callers share one request; the last known
 * comments stay visible while it runs.
 */
type LoadParams = ReviewRunCommentsTarget & Readonly<{
    execute?: ReviewCommentUiActionExecutor;
    /** Materialization may reference a canonical comment first created by another review round. */
    commentIds?: readonly string[];
}>;

/**
 * Read the latest linked comment if the window lacks it. Let go of a missing or refused link;
 * the window read decides whether the Review's other comments may be shown.
 */
async function readAddressedComment(entry: Entry, execute: ReviewCommentUiActionExecutor, held: readonly ReviewCommentV1[],
    signal?: AbortSignal): Promise<Readonly<{ comments: readonly ReviewCommentV1[]; failure?: unknown }>> {
    const { addressedCommentId: commentId, target: { reviewId } } = entry;
    if (!commentId || held.some(comment => comment.id === commentId)) return { comments: [] };
    try {
        const { comment } = await execute('reviews.comments.get', { reviewId, commentId, includeHistory: true }, { signal }) as ReviewCommentGetResponseV1;
        return { comments: [comment] };
    } catch (cause) {
        if (entry.addressedCommentId !== commentId) return { comments: [] };
        const refusal = parseActionExecuteFailure(cause);
        if (refusal && (refusal.errorCode === 'review_comment_not_found'
            || isAuthoritativeScopedSnapshotRefusalKind(homeDomainFailureFromActionFailure(refusal, 'reviews.comments.get').kind))) {
            entry.addressedCommentId = null;
            return { comments: [] };
        }
        return { comments: [], failure: cause };
    }
}

export function loadReviewRunComments(params: LoadParams): Promise<void> {
    return loadReviewRunCommentsPage(params);
}

/** Continue the window, or replace it when its first-page data needs recovery. */
export function loadMoreReviewRunComments(params: LoadParams): Promise<void> {
    const entry = entryFor(params);
    if (entry.inFlight) return entry.inFlight;
    if (entry.snapshot.status === 'failed') return loadReviewRunCommentsPage(params);
    return entry.snapshot.cursor ? loadReviewRunCommentsPage(params, entry.snapshot.cursor) : Promise.resolve();
}

/** Keep using the shared cursor while the full Findings page is presented. */
export async function loadRemainingReviewRunComments(params: LoadParams, signal?: AbortSignal): Promise<void> {
    const entry = entryFor(params);
    while (!signal?.aborted) {
        if (entry.inFlight) await entry.inFlight;
        if (signal?.aborted || entry.snapshot.status !== 'loaded' || !entry.snapshot.cursor || entry.snapshot.loadMoreFailed) return;
        await loadReviewRunCommentsPage(params, entry.snapshot.cursor, signal);
    }
}

function loadReviewRunCommentsPage(params: LoadParams, cursor?: string, signal?: AbortSignal): Promise<void> {
    const entry = entryFor(params);
    if (entry.inFlight) return params.commentIds?.length
        ? entry.inFlight.then(() => ensureReviewRunComments(params))
        : entry.inFlight;
    const execute = resolveReviewCommentExecutor(params.scope, params.execute);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    entry.controller = controller;
    const revisionsBeforeRead = new Map(entry.snapshot.comments.map((comment) => [comment.id, comment.serverRevision]));
    if (entry.snapshot.status === 'idle' || entry.snapshot.status === 'failed') publish(entry, { ...entry.snapshot, status: 'loading' });
    if (cursor) publish(entry, { ...entry.snapshot, loadingMore: true, loadMoreFailed: false });
    const run = (async () => {
        let read: 'window' | 'continuation' | 'comment' = cursor ? 'continuation' : 'window';
        try {
            const page = await execute('reviews.comments.list', {
                ...queryOf(params),
                includeHistory: true,
                limit: REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1,
                ...(cursor ? { cursor } : {}),
            }, { signal: controller.signal }) as ReviewCommentListResponseV1;
            if (controller.signal.aborted) return;
            const comments = cursor ? [...entry.snapshot.comments, ...page.items] : [...page.items];
            // Native run lists are selected by canonical appearances, including reused earlier-round comments.
            // Only legacy unbound runs need their historical per-reference adapter.
            const heldIds = new Set(comments.map(comment => comment.id));
            const missingReferences = [...new Set(params.reviewId ? [] : params.commentIds)].filter(commentId => !heldIds.has(commentId));
            if (missingReferences.length > 0) read = 'comment';
            const references = await Promise.all(missingReferences.map(async commentId => {
                const result = await execute('reviews.comments.get', { commentId, includeHistory: true }, { signal: controller.signal }) as ReviewCommentGetResponseV1;
                if (result.comment.sessionId !== params.sessionId) throw new Error('review_comment_reference_scope_mismatch');
                return result.comment;
            }));
            if (controller.signal.aborted) return;
            comments.push(...references);
            const addressed: Awaited<ReturnType<typeof readAddressedComment>> = cursor ? { comments: [] }
                : await readAddressedComment(entry, execute, comments, controller.signal);
            if (controller.signal.aborted) return;
            comments.push(...addressed.comments);
            const latest = new Map(comments.map((comment) => [comment.id, comment]));
            for (const confirmed of entry.snapshot.comments) {
                const returned = latest.get(confirmed.id);
                if (returned) {
                    latest.set(confirmed.id, reconcileComment(confirmed, returned));
                } else if (confirmed.serverRevision > (revisionsBeforeRead.get(confirmed.id) ?? 0)) {
                    latest.set(confirmed.id, confirmed);
                }
            }
            entry.visibilityWithdrawn = false;
            publish(entry, { ...entry.snapshot, status: 'loaded', comments: [...latest.values()], failure: undefined,
                cursor: page.cursor ?? null, loadingMore: false, loadMoreFailed: false });
            // A canonical reference can be held by several reviewer runs. A confirmed read is
            // just as authoritative as a write response; no loaded copy may keep an older revision.
            recordReviewCommentReads(entry.snapshot.comments, params.scope);
            if (addressed.failure) {
                read = 'comment';
                throw addressed.failure;
            }
        } catch (cause) {
            if (controller.signal.aborted) return;
            const failure = parseActionExecuteFailure(cause);
            settleReadFailure(entry, failure, read);
            if (failure) throw createActionExecuteFailureError(failure);
            throw new Error('review_run_comments_unavailable', { cause });
        } finally {
            signal?.removeEventListener('abort', abort);
            if (entry.controller === controller) {
                entry.controller = null;
                entry.inFlight = null;
                if (controller.signal.aborted && entry.snapshot.loadingMore) {
                    publish(entry, { ...entry.snapshot, loadingMore: false });
                }
            }
        }
    })();
    entry.inFlight = run;
    return run;
}

/** Loads the run's comments unless they are already loaded or loading. An addressed comment that is missing is read alone. */
export function ensureReviewRunComments(params: ReviewRunCommentsTarget & Readonly<{
    execute?: ReviewCommentUiActionExecutor;
    commentIds?: readonly string[];
    addressedCommentId?: string;
}>): Promise<void> {
    const entry = entryFor(params);
    if (params.addressedCommentId) {
        entry.addressedCommentId = params.addressedCommentId;
        if (entry.inFlight || entry.snapshot.status === 'loaded') return (entry.inFlight ?? Promise.resolve()).then(async () => {
            const { comments, failure } = await readAddressedComment(entry,
                resolveReviewCommentExecutor(params.scope, params.execute), entry.snapshot.comments);
            recordReviewCommentReads(comments, params.scope);
            if (failure) settleReadFailure(entry, parseActionExecuteFailure(failure), 'comment');
        });
    }
    if (entry.inFlight) return loadReviewRunComments(params);
    if (entry.snapshot.status === 'loaded' && (params.reviewId || !params.commentIds?.some((id) => !entry.snapshot.comments.some((comment) => comment.id === id)))) return Promise.resolve();
    return loadReviewRunComments(params);
}

const UNDO_DECISION_MUTATION_PREFIX = 'review-finding-decision-undo:';

type ReviewFindingDecisionWriteTarget = ReviewRunCommentsTarget & Readonly<{
    commentId: string;
    execute?: ReviewCommentUiActionExecutor;
}>;

type ReviewFindingDecisionWrite = ReviewFindingDecisionWriteTarget & Readonly<{ decision: ReviewTriageStatus }>;

/** The latest explicit decision can be undone by its author while that revision is still current. */
export function readOwnReviewFindingDecisionUndo(comment: ReviewCommentV1, accountId: string):
    Readonly<{ serverRevision: number; decision: ReviewTriageStatus }> | null {
    if (!comment.findingIdentity || comment.parentCommentId || comment.flags.redacted || comment.tombstone
        || comment.state === 'resolved') return null;
    const latestIndex = comment.transitions.length - 1;
    const latest = comment.transitions[latestIndex];
    if (!latest || latest.transitionedBy.kind !== 'user' || latest.transitionedBy.userId !== accountId
        || !latest.reviewTriageStatus || latest.reviewTriageStatus === 'needs_refinement'
        || latest.clientMutationId?.startsWith(UNDO_DECISION_MUTATION_PREFIX)) return null;
    const previous = findLast(comment.transitions, (transition, index) => index < latestIndex && transition.reviewTriageStatus !== undefined);
    const decision = readReviewFindingDecisionV1(previous?.reviewTriageStatus, latest.fromState);
    return { serverRevision: comment.serverRevision, decision: decision === 'undecided' ? 'needs_refinement' : decision };
}

export function undoReviewRunFindingDecision(params: ReviewFindingDecisionWriteTarget & Readonly<{
    expectedServerRevision: number;
}>): Promise<boolean> {
    const comment = readReviewRunComments(params).comments.find(item => item.id === params.commentId);
    if (!comment || comment.serverRevision !== params.expectedServerRevision) return Promise.resolve(false);
    const undo = readOwnReviewFindingDecisionUndo(comment, params.scope.accountId);
    return undo ? writeReviewRunFindingDecision({ ...params, decision: undo.decision }, undo.serverRevision) : Promise.resolve(false);
}

/**
 * Records a finding's decision on its comment. Resolves `true` once the server confirms it; on a
 * conflict or failure the comments are reloaded (so the latest decision shows), then the original
 * failure reaches the caller. The write queue remains available for its next decision.
 */
export function decideReviewRunFinding(params: ReviewFindingDecisionWrite): Promise<boolean> {
    return writeReviewRunFindingDecision(params);
}

function writeReviewRunFindingDecision(params: ReviewFindingDecisionWrite, undoRevision?: number): Promise<boolean> {
    const entry = entryFor(params);
    const execute = resolveReviewCommentExecutor(params.scope, params.execute);
    const writeKey = commentWriteKey(params.scope, params.commentId);
    const previous = writeChains.get(writeKey)?.write ?? Promise.resolve();
    const chain: CommentWriteChain = { write: previous, pending: params.decision };
    writeChains.set(writeKey, chain);
    setPending(entry, [params.commentId], params.decision);
    const write = previous.then(async () => {
        const comment = entry.snapshot.comments.find((item) => item.id === params.commentId);
        try {
            // A queued undo still addresses the choice the person saw, even when a newer write has settled.
            if (undoRevision !== undefined && comment?.serverRevision !== undoRevision) return false;
            if (!comment) throw new Error('review_comment_reference_unavailable');
            const request = buildReviewTriageTransitionRequestV1({
                comment,
                decision: params.decision,
                clientMutationId: `${undoRevision === undefined ? 'review-finding-decision:' : UNDO_DECISION_MUTATION_PREFIX}${randomUUID()}`,
            });
            const sameDecision = readReviewFindingDecisionV1(comment.reviewTriageStatus, comment.state) === params.decision
                || (params.decision === 'needs_refinement' && comment.reviewTriageStatus === params.decision);
            if (sameDecision && request.toState === comment.state) return true;
            const response = await execute('reviews.comments.transition', request) as ReviewCommentTransitionResponseV1;
            recordReviewCommentWrites([response.comment], params.scope);
            return true;
        } catch (error) {
            if (entries.has(keyOf(entry.target))) await loadReviewRunComments({ ...entry.target, execute }).catch(() => undefined);
            throw error;
        } finally {
            // A later decision for the same comment owns the pending value once it has been made.
            if (writeChains.get(writeKey) === chain) {
                setPending(entry, [params.commentId], null);
                writeChains.delete(writeKey);
            }
        }
    });
    // Failed writes settle this caller, while later decisions still enter the same queue.
    chain.write = write.then(() => undefined, () => undefined);
    return write;
}

export type ReviewCommentReplyIdentity = Readonly<{ parentCommentId: string; clientMutationId: string }>;

export function createReviewCommentReplyMutationId(): string {
    return `review-reply:${randomUUID()}`;
}

export function isReviewCommentReplyForMutation(comment: ReviewCommentV1, reply: ReviewCommentReplyIdentity): boolean {
    return comment.parentCommentId === reply.parentCommentId
        && comment.transitions.some(transition => transition.clientMutationId === reply.clientMutationId);
}

/** Reconcile the exact reply against the same comment history shown in the window. */
export async function refreshReviewCommentReply(params: LoadParams & ReviewCommentReplyIdentity): Promise<'saved' | 'absent' | 'unknown'> {
    const entry = entryFor(params);
    const hasReply = () => entry.snapshot.comments.some(comment => isReviewCommentReplyForMutation(comment, params));
    // A read already in flight may have started before the attempted write.
    await entry.inFlight?.catch(() => undefined);
    await loadReviewRunComments(params);
    if (hasReply()) return 'saved';
    if (entry.snapshot.cursor) await loadRemainingReviewRunComments(params);
    if (hasReply()) return 'saved';
    return entry.snapshot.status === 'loaded' && entry.snapshot.cursor === null
        && entry.snapshot.comments.some(comment => comment.id === params.parentCommentId) ? 'absent' : 'unknown';
}

/** Saves the person's own reply to a comment they have open, after the decisions already on their way to it. */
export async function replyToReviewComment(params: ReviewRunCommentsTarget & Readonly<{
    commentId: string;
    body: string;
    clientMutationId?: string;
    execute?: ReviewCommentUiActionExecutor;
}>): Promise<void> {
    await writeChains.get(commentWriteKey(params.scope, params.commentId))?.write;
    const comment = readReviewRunComments(params).comments.find(item => item.id === params.commentId);
    if (!comment) throw new Error('review_comment_reference_unavailable');
    const response = await resolveReviewCommentExecutor(params.scope, params.execute)('reviews.comments.reply', {
        parentCommentId: comment.id,
        ...(comment.reviewId ? { reviewId: comment.reviewId } : {}),
        ...(comment.projectId ? { projectId: comment.projectId } : {}),
        ...(comment.workspace ? { workspace: comment.workspace } : {}),
        expectedParentServerRevision: comment.serverRevision,
        body: params.body,
        clientMutationId: params.clientMutationId ?? createReviewCommentReplyMutationId(),
    }) as ReviewCommentReplyResponseV1;
    recordReviewCommentWrites([response.parent, response.comment], params.scope);
}

/** Opens a comment marked fixed again, with the decision it had, after the writes already on their way to it. */
export async function reopenReviewComment(params: ReviewRunCommentsTarget & Readonly<{
    commentId: string;
    execute?: ReviewCommentUiActionExecutor;
}>): Promise<void> {
    await writeChains.get(commentWriteKey(params.scope, params.commentId))?.write;
    const comment = readReviewRunComments(params).comments.find(item => item.id === params.commentId);
    if (!comment) throw new Error('review_comment_reference_unavailable');
    const response = await resolveReviewCommentExecutor(params.scope, params.execute)('reviews.comments.transition', {
        commentId: comment.id,
        ...(comment.reviewId ? { reviewId: comment.reviewId } : {}),
        ...(comment.projectId ? { projectId: comment.projectId } : {}),
        ...(comment.workspace ? { workspace: comment.workspace } : {}),
        toState: 'open', expectedState: 'resolved', expectedServerRevision: comment.serverRevision,
        clientMutationId: `review-reopen:${randomUUID()}`,
    }) as ReviewCommentTransitionResponseV1;
    recordReviewCommentWrites([response.comment], params.scope);
}

export type ReviewFindingBulkDecisionResult = Readonly<{ updated: readonly string[]; failed: readonly string[]; failure?: ActionExecuteFailure }>;

/** Selected roots share the same per-comment write chains and confirmed windows as a single decision. */
export function decideReviewRunFindings(params: ReviewRunCommentsTarget & Readonly<{
    commentIds: readonly string[];
    decision: ReviewTriageStatus;
    execute?: ReviewCommentUiActionExecutor;
}>): Promise<ReviewFindingBulkDecisionResult> {
    const entry = entryFor(params);
    const execute = resolveReviewCommentExecutor(params.scope, params.execute);
    const ids = [...new Set(params.commentIds)];
    const previous = ids.map(id => writeChains.get(commentWriteKey(params.scope, id))?.write ?? Promise.resolve());
    const chains = ids.map(id => {
        const chain: CommentWriteChain = { write: Promise.resolve(), pending: params.decision };
        writeChains.set(commentWriteKey(params.scope, id), chain);
        return chain;
    });
    setPending(entry, ids, params.decision);
    const write = Promise.all(previous).then(async () => {
        const updated = new Set<string>();
        const groups = new Map<string, { request: ReturnType<typeof buildReviewTriageTransitionRequestV1>; ids: string[]; revisions: Record<string, number> }>();
        const commentsById = new Map(entry.snapshot.comments.map(comment => [comment.id, comment]));
        for (const id of ids) {
            const comment = commentsById.get(id);
            if (!comment) continue;
            const request = buildReviewTriageTransitionRequestV1({ comment, decision: params.decision,
                clientMutationId: `review-finding-decision:${randomUUID()}` });
            const sameDecision = readReviewFindingDecisionV1(comment.reviewTriageStatus, comment.state) === params.decision
                || (params.decision === 'needs_refinement' && comment.reviewTriageStatus === params.decision);
            if (sameDecision && request.toState === comment.state) { updated.add(id); continue; }
            const { commentId: _id, expectedServerRevision: _revision, clientMutationId: _mutation, ...shared } = request;
            const key = JSON.stringify(shared);
            let group = groups.get(key);
            if (!group) { group = { request, ids: [], revisions: {} }; groups.set(key, group); }
            group.ids.push(id);
            group.revisions[id] = comment.serverRevision;
        }
        let reload = false;
        let failure: ActionExecuteFailure | null = null;
        try {
            const failures = await Promise.all([...groups.values()].map(async group => {
                const { commentId: _id, expectedServerRevision: _revision, ...request } = group.request;
                try {
                    const result = await execute('reviews.comments.bulkTransition', { ...request,
                        commentIds: group.ids, expectedServerRevisions: group.revisions }) as ReviewCommentBulkTransitionResponseV1;
                    recordReviewCommentWrites(result.updated, params.scope);
                    for (const comment of result.updated) updated.add(comment.id);
                } catch (error) {
                    reload = true;
                    return readActionFailureEnvelope(error) ?? readActionFailureEnvelope(error instanceof Error ? error.cause : null);
                }
                return null;
            }));
            failure = failures.find(item => item !== null) ?? null;
            if (reload && entries.has(keyOf(entry.target))) await loadReviewRunComments({ ...entry.target, execute }).catch(() => undefined);
            return { updated: ids.filter(id => updated.has(id)), failed: ids.filter(id => !updated.has(id)),
                ...(failure ? { failure } : {}) };
        } finally {
            const settled = ids.filter((id, index) => writeChains.get(commentWriteKey(params.scope, id)) === chains[index]);
            setPending(entry, settled, null);
            for (const id of settled) writeChains.delete(commentWriteKey(params.scope, id));
        }
    });
    for (const chain of chains) chain.write = write.then(() => undefined, () => undefined);
    return write;
}

/** Test seam: forget every run's comments. */
export function resetReviewRunCommentsForTests(): void {
    for (const entry of entries.values()) entry.controller?.abort();
    entries.clear();
    writeChains.clear();
    frontDoor = null;
}
