import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import type { ReviewCommentUiActionExecutor } from '@/sync/domains/reviews/comments/api';

import { observeReviewCommentChanges } from '@/sync/domains/reviews/comments/commentChanges';
import {
    EMPTY_REVIEW_RUN_COMMENTS_SNAPSHOT,
    createReviewCommentExecutor,
    decideReviewRunFinding,
    decideReviewRunFindings,
    ensureReviewRunComments,
    loadMoreReviewRunComments,
    loadRemainingReviewRunComments,
    loadReviewRunComments,
    markReviewRunCommentsFailed,
    readReviewRunComments,
    reopenReviewComment,
    replyToReviewComment,
    subscribeReviewRunComments,
    undoReviewRunFindingDecision,
    type ReviewRunCommentsSnapshot,
    type ReviewRunCommentsTarget,
    type ReviewFindingBulkDecisionResult,
} from '@/sync/domains/reviews/comments/reviewRunComments';
import type { OpenedArtifactViewContent } from '@/sync/engine/artifacts/syncArtifacts';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isFailureToReachHome } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readAgainWhenHomeAnswers } from '@/sync/ops/reviews/reviewWalkthrough';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type ReviewCommentsModel = ReviewRunCommentsSnapshot & Readonly<{
    refresh: () => Promise<void>;
    loadMore: () => Promise<void>;
    decide: (commentId: string, decision: ReviewTriageStatus) => Promise<boolean>;
    undoDecision: (commentId: string, expectedServerRevision: number) => Promise<boolean>;
    decideMany: (commentIds: readonly string[], decision: ReviewTriageStatus) => Promise<ReviewFindingBulkDecisionResult>;
    reply: (commentId: string, body: string, clientMutationId?: string) => Promise<void>;
    reopen: (commentId: string) => Promise<void>;
}>;

const EMPTY_REVIEW_COMMENTS_MODEL: ReviewCommentsModel = Object.freeze({
    ...EMPTY_REVIEW_RUN_COMMENTS_SNAPSHOT,
    refresh: () => Promise.resolve(),
    loadMore: () => Promise.resolve(),
    decide: () => Promise.resolve(false),
    undoDecision: () => Promise.resolve(false),
    decideMany: (commentIds: readonly string[]) => Promise.resolve({ updated: [], failed: commentIds }),
    reply: () => Promise.reject(new Error('review_comment_reference_unavailable')),
    reopen: () => Promise.reject(new Error('review_comment_reference_unavailable')),
});

/** Each reviewer run's comment window and actions, in the order of `runIds`. */
export type ReviewRunsCommentsSnapshot = readonly ReviewCommentsModel[];

function useReviewCommentTargets(params: Readonly<{
    targets: readonly ReviewRunCommentsTarget[];
    enabled: boolean;
    refresh?: boolean;
    references?: Readonly<Record<string, readonly string[]>>;
    addressedCommentId?: string;
    execute?: ReviewCommentUiActionExecutor;
}>): ReviewRunsCommentsSnapshot {
    const { targets, enabled, refresh, references, addressedCommentId, execute } = params;
    const actions = React.useMemo(() => targets.map(target => ({
        refresh: () => loadReviewRunComments({ ...target, execute }),
        loadMore: () => loadMoreReviewRunComments({ ...target, execute }),
        decide: (commentId: string, decision: ReviewTriageStatus) => decideReviewRunFinding({ ...target, execute, commentId, decision }),
        undoDecision: (commentId: string, expectedServerRevision: number) =>
            undoReviewRunFindingDecision({ ...target, execute, commentId, expectedServerRevision }),
        decideMany: (commentIds: readonly string[], decision: ReviewTriageStatus) => decideReviewRunFindings({ ...target, execute, commentIds, decision }),
        reply: (commentId: string, body: string, clientMutationId?: string) => replyToReviewComment({ ...target, execute, commentId, body, clientMutationId }),
        reopen: (commentId: string) => reopenReviewComment({ ...target, execute, commentId }),
    })), [execute, targets]);
    const cacheRef = React.useRef<Readonly<{
        sources: readonly ReviewRunCommentsSnapshot[];
        actions: typeof actions;
        models: ReviewRunsCommentsSnapshot;
    }>>({ sources: [], actions: [], models: [] });
    const subscribe = React.useCallback((listener: () => void) => {
        const unsubscribers = targets.map(target => subscribeReviewRunComments(target, listener));
        return () => { for (const unsubscribe of unsubscribers) unsubscribe(); };
    }, [targets]);
    const getSnapshot = React.useCallback(() => {
        const sources = targets.map(target => readReviewRunComments(target));
        const previous = cacheRef.current;
        const models = sources.map((source, index) => source === previous.sources[index] && actions[index] === previous.actions[index]
            ? previous.models[index]! : { ...source, ...actions[index]! });
        if (previous.models.length === models.length && previous.models.every((model, index) => model === models[index])) return previous.models;
        cacheRef.current = { sources, actions, models };
        return models;
    }, [actions, targets]);
    const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

    React.useEffect(() => {
        if (!enabled) return;
        const releases = targets.map(target => observeReviewCommentChanges({ ...target, execute,
            readComments: () => readReviewRunComments(target).comments,
            reload: () => loadReviewRunComments({ ...target, execute }),
            onReadFailed: error => markReviewRunCommentsFailed(target, error),
        }));
        return () => { for (const release of releases) release(); };
    }, [enabled, execute, targets]);

    React.useEffect(() => {
        if (!enabled) return;
        const load = refresh ? loadReviewRunComments : ensureReviewRunComments;
        for (const target of targets) {
            fireAndForget(load({ ...target, execute, addressedCommentId, commentIds: target.runId ? references?.[target.runId] : undefined }).catch(() => undefined),
                { tag: 'useReviewRunsComments.load' });
        }
    }, [addressedCommentId, enabled, execute, references, refresh, targets]);
    return snapshot;
}

/** An opened SCM comment selector consumes the same window as native Reviews and run adapters. */
export function useReviewCommentsWindow(params: Readonly<{
    target: ReviewRunCommentsTarget | null;
    enabled: boolean;
    execute: ReviewCommentUiActionExecutor;
}>): ReviewCommentsModel {
    const { target, enabled, execute } = params;
    const targets = React.useMemo(() => target && enabled ? [target] : [], [enabled, target]);
    return useReviewCommentTargets({ targets, enabled, execute })[0] ?? EMPTY_REVIEW_COMMENTS_MODEL;
}

/**
 * The durable comments of a review's runs (one per reviewer), shared with every other surface.
 * The run pane reloads on open; transcript cards reuse the loaded windows.
 */
const EMPTY_COMMENT_IDS_BY_RUN_ID: Readonly<Record<string, readonly string[]>> = Object.freeze({});
const EMPTY_REVIEW_IDS_BY_RUN_ID: Readonly<Record<string, string | undefined>> = Object.freeze({});

export function useReviewRunsComments(params: Readonly<{
    scope: ServerAccountScope | null;
    sessionId: string;
    runIds: readonly string[];
    reviewIdsByRunId?: Readonly<Record<string, string | undefined>>;
    commentIdsByRunId?: Readonly<Record<string, readonly string[]>>;
    enabled: boolean;
    refresh?: boolean;
}>): ReviewRunsCommentsSnapshot {
    const { sessionId, enabled, refresh } = params;
    const serverId = params.scope?.serverId ?? null;
    const accountId = params.scope?.accountId ?? null;
    const scope = React.useMemo(() => (serverId && accountId ? { serverId, accountId } : null), [accountId, serverId]);
    const runKey = params.runIds.join('\u0000');
    const runIds = React.useMemo(() => (runKey && scope ? runKey.split('\u0000') : []), [runKey, scope]);
    const nextReferences = params.commentIdsByRunId ?? EMPTY_COMMENT_IDS_BY_RUN_ID;
    const referencesRef = React.useRef<Readonly<Record<string, readonly string[]>>>(nextReferences);
    if (referencesRef.current !== nextReferences && !sameStrictJsonValue(referencesRef.current, nextReferences, { omitUndefinedObjectMembers: true })) {
        referencesRef.current = nextReferences;
    }
    const references = referencesRef.current;
    const nextReviewIds = params.reviewIdsByRunId ?? EMPTY_REVIEW_IDS_BY_RUN_ID;
    const reviewIdsRef = React.useRef<Readonly<Record<string, string | undefined>>>(nextReviewIds);
    if (reviewIdsRef.current !== nextReviewIds && !sameStrictJsonValue(reviewIdsRef.current, nextReviewIds, { omitUndefinedObjectMembers: true })) {
        reviewIdsRef.current = nextReviewIds;
    }
    const reviewIds = reviewIdsRef.current;
    const targets = React.useMemo(() => scope ? runIds.map(runId => ({ scope, sessionId, runId,
        ...(reviewIds[runId] ? { reviewId: reviewIds[runId] } : {}) })) : [], [runIds, scope, sessionId, reviewIds]);
    return useReviewCommentTargets({ targets, references, enabled, refresh });
}

/** A native Review window, optionally restricted to one run, with the shared pager and decisions. */
export function useReviewComments(params: Readonly<{
    scope: ServerAccountScope | null;
    reviewId: string | null;
    runId?: string | null;
    enabled: boolean;
    refresh?: boolean;
    openedContent?: OpenedArtifactViewContent;
    loadAll?: boolean;
    /** The comment a link opens; read by its id when the first page leaves it out. */
    addressedCommentId?: string;
}>): ReviewCommentsModel {
    const serverId = params.scope?.serverId ?? null;
    const accountId = params.scope?.accountId ?? null;
    const { reviewId, runId, enabled, refresh } = params;
    const target = React.useMemo<ReviewRunCommentsTarget | null>(() => serverId && accountId && reviewId
        ? { scope: { serverId, accountId }, reviewId, ...(runId ? { runId } : {}) } : null,
    [serverId, accountId, reviewId, runId]);
    const targets = React.useMemo(() => target ? [target] : [], [target]);
    const openedContent = params.openedContent;
    const execute = React.useMemo(() => target && openedContent ? createReviewCommentExecutor(target.scope, openedContent) : undefined,
        [target, openedContent]);
    const snapshots = useReviewCommentTargets({ targets, enabled, refresh, execute, addressedCommentId: params.addressedCommentId });
    const model = snapshots[0] ?? EMPTY_REVIEW_COMMENTS_MODEL;
    const continueReading = enabled && params.loadAll && model.status === 'loaded' && model.cursor != null && !model.loadMoreFailed;
    React.useEffect(() => {
        if (!target || !continueReading) return;
        const controller = new AbortController();
        // The owner surfaces continuation errors and retains the cursor for the Retry action.
        fireAndForget(loadRemainingReviewRunComments({ ...target, execute }, controller.signal).catch(() => undefined),
            { tag: 'useReviewComments.loadRemaining' });
        return () => controller.abort();
    }, [continueReading, execute, target]);

    // A read the connection lost is made once more when the Home answers; after that Retry is the person's.
    const readLost = enabled && (model.status === 'failed' || model.loadMoreFailed) && isFailureToReachHome(model.failure);
    const readKept = model.status === 'loaded' && !model.loadingMore && !model.loadMoreFailed;
    const repeatedFor = React.useRef<ReviewRunCommentsTarget | null>(null);
    React.useEffect(() => { if (readKept) repeatedFor.current = null; }, [readKept]);
    React.useEffect(() => {
        if (!target || !readLost || repeatedFor.current === target) return;
        const controller = new AbortController();
        fireAndForget(readAgainWhenHomeAnswers(target.scope, controller.signal, () => {
            repeatedFor.current = target;
            // The window keeps its own failure; handed on, the connection owner would repeat the read without end.
            return loadMoreReviewRunComments({ ...target, execute }).catch(() => undefined);
        }, () => false).catch(() => undefined), { tag: 'useReviewComments.readAgain' });
        return () => controller.abort();
    }, [execute, readLost, target]);
    return model;
}
