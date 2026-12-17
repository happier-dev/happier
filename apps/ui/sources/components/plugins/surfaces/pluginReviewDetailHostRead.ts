import { createPluginUiResourceStore, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { projectReviewRoundQualityV1, readReviewRoundRangeV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewPrRoundQualityV1 } from '@happier-dev/protocol/reviews/reviewQualityPresentationV1';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { getReviewDetailSnapshot, reviewDetailKey, subscribeReviewDetail, type ReviewDetailData } from '@/sync/store/domains/reviews/detail';

/** Resource demand borrows the Review detail owner's reads and AccountChange observation. */
export function createPluginReviewDetailHostReadStore(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
}>): PluginUiResourceStore {
    // The Action reader reaches plugin composition, so acquire it after composition loads.
    const owner = () => import('@/sync/engine/reviews/detail');
    const reviewInputFor = (resource: Parameters<PluginUiResourceStore['getEntry']>[0]) => {
        if (typeof resource === 'string' || !('hostRead' in resource) || resource.hostRead !== 'review.get') {
            throw Object.assign(new Error('Unsupported Review host read'), { code: 'unsupported_method', retryable: false });
        }
        return resource.input;
    };
    const readSnapshot = async (reviewId: string, signal?: AbortSignal): Promise<ReviewDetailData> => {
        const engine = await owner();
        const key = reviewDetailKey(input.lifetime.scope, reviewId);
        let release = () => {};
        let unsubscribe = () => {};
        let abort = () => {};
        try {
            return await new Promise<ReviewDetailData>((resolve, reject) => {
                abort = () => reject(Object.assign(new Error('Review read cancelled'), { code: 'plugin_resource_aborted', retryable: false }));
                signal?.addEventListener('abort', abort, { once: true });
                if (signal?.aborted) { abort(); return; }
                const settle = () => {
                    const snapshot = getReviewDetailSnapshot(key);
                    if (snapshot.error) {
                        reject(Object.assign(new Error(snapshot.error.code ?? snapshot.error.kind), {
                            code: isAuthoritativeScopedSnapshotRefusalKind(snapshot.error.kind) ? 'permission_denied' : snapshot.error.code ?? snapshot.error.kind,
                            retryable: snapshot.error.retryable,
                        }));
                    } else if (snapshot.status === 'ready' && !snapshot.stale && snapshot.data && snapshot.data.record !== undefined) resolve(snapshot.data);
                };
                unsubscribe = subscribeReviewDetail(key, settle);
                // Invalidations consume a settled refusal instead of issuing another request.
                // Explicit recovery below is the canonical owner's refresh operation.
                if (!getReviewDetailSnapshot(key).error) release = engine.observeReviewDetail(input.lifetime.scope, reviewId, { includeRecord: true });
                settle();
            });
        } finally { signal?.removeEventListener('abort', abort); unsubscribe(); release(); }
    };
    const readRoundEvidence = async (value: ReviewDetailData, options: Readonly<{
        roundOrdinal?: number; includeWalkthrough?: false; signal?: AbortSignal;
    }>) => {
        const { roundOrdinal: requestedOrdinal, includeWalkthrough, signal } = options;
        const { review } = value;
        const roundOrdinal = requestedOrdinal ?? review.currentRoundOrdinal;
        const round = value.record?.rounds.find(candidate => candidate.ordinal === roundOrdinal);
        if (!round || (review.subjectKind !== 'pull_request' && (requestedOrdinal === undefined || !round.reviewedHead))) return undefined;
        const range = readReviewRoundRangeV1(round);
        const roundRevision = round.reviewedHead ? { roundOrdinal, reviewedHead: round.reviewedHead, range } : undefined;
        if (round.state !== 'completed' && round.state !== 'partial') return { roundRevision, roundRange: range };
        try {
            const { settings, settingsScope } = getStorage().getState();
            const aggregation = areServerAccountScopesEqual(settingsScope, input.lifetime.scope)
                ? settings.reviewQualityAggregation : 'lowest';
            const quality = projectReviewRoundQualityV1(round, aggregation);
            const roundQuality: ReviewPrRoundQualityV1 | undefined = quality ? {
                roundOrdinal, aggregation: quality.aggregation, score: quality.score,
                reviewers: quality.reviewers.map(({ displayName, score }) => ({ displayName, score })),
            } : undefined;
            const walkthrough = includeWalkthrough !== false && round.comparisonCapture
                ? await (await import('@/sync/ops/scmDiffSummary/readCapturedScmWalkthrough'))
                    .readCapturedScmWalkthrough(round.comparisonCapture, input.lifetime, signal).catch(error => {
                        if (!input.lifetime.isCurrent() || signal?.aborted) throw error;
                        return undefined;
                    })
                : undefined;
            const roundWalkthrough = walkthrough?.stops.length ? {
                roundOrdinal, stops: walkthrough.stops.map(({ title, explanationMarkdown }) => ({ title, explanationMarkdown })),
            } : undefined;
            return { roundRevision, roundRange: range, roundQuality, roundWalkthrough };
        } catch (error) {
            if (!input.lifetime.isCurrent() || signal?.aborted) throw error;
            // Locked or unavailable Review content leaves metadata and findings available.
            return { roundRevision, roundRange: range };
        }
    };
    const store = createPluginUiResourceStore({ accountLifetime: input.lifetime, client: {
        async readResource(resource, options) {
            const { reviewId, roundOrdinal, includeWalkthrough } = reviewInputFor(resource);
            const value = await readSnapshot(reviewId, options?.signal);
            const evidence = await readRoundEvidence(value, { roundOrdinal, includeWalkthrough, signal: options?.signal });
            const roundRevisions = roundOrdinal === undefined ? undefined : value.record?.rounds.flatMap(round =>
                round.ordinal >= roundOrdinal && round.reviewedHead
                    ? [{ ordinal: round.ordinal, reviewedHead: round.reviewedHead, range: readReviewRoundRangeV1(round) }]
                    : []);
            const bytes = new TextEncoder().encode(JSON.stringify({ review: value.review, human: value.human, ...evidence, roundRevisions }));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
        async watchResource(resource, listener, options) {
            const { reviewId, roundOrdinal } = reviewInputFor(resource);
            const engine = await owner();
            if (options?.signal?.aborted) return { dispose() {} };
            const key = reviewDetailKey(input.lifetime.scope, reviewId);
            const release = engine.observeReviewDetail(input.lifetime.scope, reviewId, { includeRecord: true });
            const unsubscribe = subscribeReviewDetail(key, () => {
                const snapshot = getReviewDetailSnapshot(key);
                if (snapshot.error || snapshot.status === 'ready' && !snapshot.stale) listener({ kind: 'invalidated' });
            });
            const unsubscribeSettings = getStorage().subscribe(() => {
                const data = getReviewDetailSnapshot(key).data;
                const ordinal = roundOrdinal ?? data?.review.currentRoundOrdinal;
                const round = data?.record?.rounds.find(candidate => candidate.ordinal === ordinal);
                if (round?.reviewerQuality?.length) listener({ kind: 'invalidated' });
            }, { settings: ['reviewQualityAggregation'], settingsScope: true });
            const dispose = () => {
                unsubscribe(); unsubscribeSettings(); release();
                options?.signal?.removeEventListener('abort', dispose);
            };
            options?.signal?.addEventListener('abort', dispose, { once: true });
            if (options?.signal?.aborted) dispose();
            return { dispose };
        },
    } });
    return Object.freeze({
        getEntry(resource) {
            const entry = store.getEntry(resource);
            const refresh = async () => {
                const { reviewId } = reviewInputFor(resource);
                await (await owner()).refreshReviewDetail(input.lifetime.scope, reviewId);
                return await entry.refresh();
            };
            return Object.freeze({ ...entry, refresh,
                select(projection, selector) {
                    const selected = entry.select(projection, selector);
                    return Object.freeze({ ...selected, refresh: async () => { await refresh(); } });
                },
            });
        },
        dispose: store.dispose,
    } satisfies PluginUiResourceStore);
}
