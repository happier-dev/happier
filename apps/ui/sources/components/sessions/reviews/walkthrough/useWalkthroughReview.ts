import * as React from 'react';
import { reviewFollowUpParentKey } from '@happier-dev/protocol/reviews/resolveEffectiveReviewFindings';
import { projectReviewFindingsOverlay, type ReviewFindingsOverlayReview } from '@happier-dev/protocol/reviews/projectReviewFindingsOverlay';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ReviewLaunchFailure } from '@happier-dev/protocol/reviews/reviewLaunchFailure';
import type { ReviewCommentAnchorV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewFindingsV1 } from '@happier-dev/protocol/messages/structured/reviewFindingsV1';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import type { ScmDiffSummaryOutputState, ScmDiffSummaryReviewRun, ScmDiffSummaryWalkthrough } from '@happier-dev/protocol/scm/diffSummary';

import { useReviewDetail } from '@/components/reviews/useReviewDetail';
import { readReviewPayload } from '@/components/sessions/reviews/findings/readReviewPayload';
import { resolveReviewRunOutput, resolveReviewRunStatus } from '@/components/sessions/reviews/findings/resolveReviewRunStatus';
import { useReviewRunsComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { resolveEffectiveReviewFindings } from '@/components/sessions/reviews/messages/resolveEffectiveReviewFindings';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { useSessionReviewFollowUps } from '@/sync/domains/state/storage';
import { sessionExecutionRunGet } from '@/sync/ops/sessionExecutionRuns';
import { ExecutionRunGetResponseAnswerSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import type { ScmDiffSummaryHost } from '@/sync/ops/scmDiffSummary/results';
import { subscribeExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { loadReviewRunComments, reviewRunCommentsTargetFromFindings } from '@/sync/domains/reviews/comments/reviewRunComments';

import { buildWalkthroughReviewOverlay, type WalkthroughReviewOverlay } from './reviewWalkthroughOverlay';
import { resolveReviewWalkthroughProgress, type ReviewWalkthroughProgress } from './reviewWalkthroughProgress';

type ReviewRunRead = Readonly<{
    runId: string;
    run: ExecutionRunPublicState | null;
    payload: ReviewFindingsV1 | ReviewFindingsV2 | null;
    state: 'loading' | 'readable' | 'unread' | 'failed';
    failure?: ActionExecuteFailure;
}>;

export type WalkthroughReviewProducer = Readonly<{
    kind: 'generation' | 'review';
    runId?: string;
    modelId?: string;
    reviewedRuns?: readonly ScmDiffSummaryReviewRun[];
    launchFailures?: readonly ReviewLaunchFailure[];
    narrationMode?: 'continued_review' | 'seeded_narrator';
    comparisonFreshness?: 'unchanged' | 'changed' | 'unknown';
    narratedAtMs?: number;
}> | null | undefined;

export type WalkthroughReviewState = Readonly<{
    overlay: WalkthroughReviewOverlay;
    progress: ReviewWalkthroughProgress;
    reviewRunIds: readonly string[];
    /** Each reviewer's comment snapshot: the durable triage of every finding. */
    comments: ReturnType<typeof useReviewRunsComments>;
    reviewerLabelByRunId: Readonly<Record<string, string>>;
    readStateByRunId: Readonly<Record<string, ReviewRunRead['state']>>;
    failureByRunId?: Readonly<Record<string, ActionExecuteFailure>>;
    narrationMode: 'continued_review' | 'seeded_narrator' | null;
    /** When the review that a seeded narrator read finished ("11:04"). */
    reviewedAtMs: number | null;
    comparisonFreshness: 'unchanged' | 'changed' | 'unknown' | null;
    retry(): Promise<void>;
}>;

const NO_READS: readonly ReviewRunRead[] = Object.freeze([]);
const NO_PRODUCER_RUNS: readonly ScmDiffSummaryReviewRun[] = Object.freeze([]);

export function indexWalkthroughReviewEntries<
    TRead extends Readonly<{ runId: string }>,
    TRecorded extends Readonly<{ runId: string }>,
>(input: Readonly<{
    runIds: readonly string[];
    runReads: readonly TRead[];
    producerRuns: readonly TRecorded[];
    commentRunIds: readonly string[];
}>): Readonly<{
    readByRunId: ReadonlyMap<string, TRead>;
    recordedByRunId: ReadonlyMap<string, TRecorded>;
    commentIndexByRunId: ReadonlyMap<string, number>;
}> {
    const readByRunId = new Map<string, TRead>();
    for (const read of input.runReads) {
        const id = read.runId;
        if (!readByRunId.has(id)) readByRunId.set(id, read);
    }
    const recordedByRunId = new Map<string, TRecorded>();
    for (const run of input.producerRuns) {
        const id = run.runId;
        if (!recordedByRunId.has(id)) recordedByRunId.set(id, run);
    }
    const commentIndexByRunId = new Map<string, number>();
    for (let index = 0; index < input.commentRunIds.length; index += 1) {
        const id = input.commentRunIds[index]!;
        if (!commentIndexByRunId.has(id)) commentIndexByRunId.set(id, index);
    }
    return { readByRunId, recordedByRunId, commentIndexByRunId };
}

/**
 * A walkthrough's review (Walkthrough lab WT5): the reviewer Runs a review-produced result names (or the
 * ones a start just launched), each Run's own result and status read through the Run host, findings made
 * effective by their follow-ups, placed by the protocol overlay. Reading never calls a model; it refreshes
 * on the canonical Run activity signal.
 */
export function useWalkthroughReview(params: Readonly<{
    host: ScmDiffSummaryHost;
    cwd: string;
    scope: ServerAccountScope | null;
    comparison: ScmComparison | null;
    walkthrough: Readonly<{ state: ScmDiffSummaryOutputState; value?: ScmDiffSummaryWalkthrough }> | null;
    producer: WalkthroughReviewProducer;
    /** Reviewer Runs a start from this view launched, before the result names them. */
    startedReviewRunIds?: readonly string[] | null;
}>): WalkthroughReviewState | null {
    const { comparison, walkthrough, producer } = params;
    const sessionId = params.host.sessionId ?? '';
    const machineId = params.host.machineId ?? null;
    const serverId = params.scope?.serverId ?? null;
    const accountId = params.scope?.accountId ?? null;
    const scope = React.useMemo(() => (serverId && accountId ? { serverId, accountId } : null), [accountId, serverId]);
    const runKey = [...new Set([
        ...(producer?.kind === 'review' ? producer.reviewedRuns ?? [] : []).map((run) => run.runId),
        ...(params.startedReviewRunIds ?? []),
    ])].join('\u0000');
    const runIds = React.useMemo(() => (runKey ? runKey.split('\u0000') : []), [runKey]);
    const readKey = JSON.stringify([serverId, accountId, sessionId, machineId, params.cwd, runKey,
        producer?.narratedAtMs, producer?.reviewedRuns?.map(run => [run.runId, run.status, run.hasOutput])]);

    const [reads, setReads] = React.useState<Readonly<{ key: string; reads: readonly ReviewRunRead[] }>>({ key: '', reads: NO_READS });
    const [retryVersion, setRetryVersion] = React.useState(0);
    React.useEffect(() => {
        if (!scope || runIds.length === 0 || (!sessionId && !machineId)) return;
        let current = true;
        let loading = false;
        const selectedRunIds = new Set(runIds);
        const pendingRunIds = new Set<string>();
        const load = async (requestedRunIds: readonly string[] = runIds) => {
            if (!current) return;
            for (const runId of requestedRunIds) pendingRunIds.add(runId);
            if (loading) return;
            loading = true;
            setReads((previous) => previous.key === readKey ? previous : ({
                key: readKey,
                reads: runIds.map((runId) => ({ runId, run: null, payload: null, state: 'loading' })),
            }));
            while (current && pendingRunIds.size > 0) {
                const requested = [...pendingRunIds];
                pendingRunIds.clear();
                const next = await Promise.all(requested.map(async (runId): Promise<ReviewRunRead> => {
                    const got = await (sessionId
                        ? sessionExecutionRunGet(sessionId, { runId, includeStructured: true, includeLatestToolResult: false }, { serverId: scope.serverId, scope })
                        : createDefaultActionExecutor().execute('execution.run.get', { sessionId: null, runId, includeStructured: true, includeLatestToolResult: false }, {
                            serverId: scope.serverId, expectedAccountId: scope.accountId, executionRunTargetMachineId: machineId!,
                            externalActionTarget: { kind: 'machine', machineId: machineId!, project: { machineId: machineId!, directory: params.cwd } },
                        }).then(result => result.ok ? ExecutionRunGetResponseAnswerSchema.parse(result.result) : result))
                        .catch(error => ({ ok: false as const, ...normalizeActionExecutorThrownError(error, 'execution.run.get') }));
                    const failure = readActionFailureEnvelope(got);
                    const payload = got && 'run' in got ? readReviewPayload(got.structuredMeta, got.reviewFindings) : null;
                    return got && 'run' in got
                        ? { runId, run: got.run, payload, state: payload ? 'readable' : 'unread' }
                        : { runId, run: null, payload: null, state: 'failed', ...(failure ? { failure } : {}) };
                }));
                if (current) setReads((previous) => {
                    const previousReads = previous.key === readKey ? previous.reads : NO_READS;
                    const updatesByRunId = new Map(next.map(read => [read.runId, read]));
                    const incoming = previousReads.map(last => {
                        const read = updatesByRunId.get(last.runId);
                        if (!read) return last;
                        return read.state === 'readable' ? read : { ...read, run: read.run ?? last.run, payload: last.payload };
                    });
                    const nextReads = retainKeyedRows(previousReads, incoming, read => read.runId);
                    return previous.key === readKey && nextReads === previous.reads ? previous : { key: readKey, reads: nextReads };
                });
            }
            loading = false;
        };
        fireAndForget(load(), { tag: 'useWalkthroughReview.load' });
        const unsubscribe = sessionId ? subscribeExecutionRunActivity({ serverId: scope.serverId, sessionId }, (notification) => {
            if (notification.runId !== null && !selectedRunIds.has(notification.runId)) return;
            fireAndForget(load(notification.runId === null ? runIds : [notification.runId]), { tag: 'useWalkthroughReview.refresh' });
        }) : () => {};
        return () => { current = false; unsubscribe(); };
    }, [runIds, readKey, scope, sessionId, machineId, params.cwd, retryVersion]);
    const runReads = reads.key === readKey ? reads.reads : NO_READS;
    const commentRunIds = React.useMemo(() => runReads.filter(read => read.state !== 'loading').map(read => read.runId), [runReads]);
    const reviewIdsByRunId = React.useMemo(() => Object.fromEntries(runReads.flatMap(read => read.payload
        ? [[read.runId, reviewRunCommentsTargetFromFindings(read.payload).reviewId]] : [])), [runReads]);

    const producerRuns = producer?.kind === 'review' ? producer.reviewedRuns ?? NO_PRODUCER_RUNS : NO_PRODUCER_RUNS;
    const admittedRound = React.useMemo(() => {
        const first = producerRuns[0]?.reviewRound;
        return first && producerRuns.length === runIds.length && producerRuns.every(run => run.reviewRound?.reviewId === first.reviewId
            && run.reviewRound?.roundOrdinal === first.roundOrdinal) ? first : undefined;
    }, [producerRuns, runIds.length]);
    const reviewEntriesIndex = React.useMemo(
        () => indexWalkthroughReviewEntries({ runIds, runReads, producerRuns, commentRunIds }),
        [runIds, runReads, producerRuns, commentRunIds],
    );

    const commentIdsByRunId = React.useMemo(() => Object.fromEntries(runIds.map(runId => [
        runId, [...new Set([
            ...(reviewEntriesIndex.recordedByRunId.get(runId)?.commentIds ?? []),
            ...(reviewEntriesIndex.readByRunId.get(runId)?.payload?.findings ?? []).flatMap(finding => finding.comment ? [finding.comment.id] : []),
        ])],
    ])), [runIds, reviewEntriesIndex]);
    const comments = useReviewRunsComments({ scope: sessionId ? scope : null, sessionId, runIds: commentRunIds, reviewIdsByRunId, commentIdsByRunId, enabled: Boolean(sessionId) && commentRunIds.length > 0 });
    const outputs = React.useMemo(() => runIds.map(runId => {
        const commentIndex = reviewEntriesIndex.commentIndexByRunId.get(runId);
        return resolveReviewRunOutput({ payload: reviewEntriesIndex.readByRunId.get(runId)?.payload,
            recorded: reviewEntriesIndex.recordedByRunId.get(runId), comments: commentIndex === undefined ? undefined : comments[commentIndex] });
    }), [runIds, reviewEntriesIndex, comments]);
    const addressedReviewId = React.useMemo(() => {
        if (admittedRound) return admittedRound.reviewId;
        if (producerRuns.some(run => run.reviewRound)) return undefined;
        const ids = new Set(outputs.flatMap(output => output.findings.flatMap(finding =>
            finding.comment?.reviewId ? [finding.comment.reviewId] : [])));
        return ids.size === 1 ? ids.values().next().value : undefined;
    }, [admittedRound, producerRuns, outputs]);
    const detail = useReviewDetail(addressedReviewId ?? '', { scope, enabled: Boolean(scope && addressedReviewId), includeRecord: true });
    const record = detail.data?.record;
    const roundState = React.useMemo(() => {
        if (admittedRound) return record?.rounds.find(round => round.ordinal === admittedRound.roundOrdinal)?.state;
        // An older finding names its Review but not its round. A retained Run can
        // appear in several rounds, so only a single exact match supplies state.
        const matching = record?.rounds.filter(round => {
            const recordedRuns = new Set([
                ...round.runs.flatMap(run => run.kind === 'execution' ? [run.runId] : []),
                ...(round.reviewerOutcomes ?? []).flatMap(outcome => outcome.runId ? [outcome.runId] : []),
            ]);
            return runIds.every(runId => recordedRuns.has(runId));
        });
        return matching?.length === 1 ? matching[0]?.state : undefined;
    }, [admittedRound, record, runIds]);
    const roundReadState = addressedReviewId && !roundState
        ? detail.status === 'ready' || detail.status === 'error' ? 'unavailable' : 'loading'
        : undefined;
    const followUpKeys = React.useMemo(() => runIds.map(runId => {
        const runRef = reviewEntriesIndex.readByRunId.get(runId)?.payload?.runRef;
        return runRef ? reviewFollowUpParentKey(runRef) : null;
    }), [runIds, reviewEntriesIndex]);
    const followUps = useSessionReviewFollowUps(sessionId, followUpKeys);
    const retry = React.useCallback(async () => {
        setRetryVersion(version => version + 1);
        if (addressedReviewId) await detail.refresh();
        if (scope && sessionId) await Promise.all(commentRunIds.map(runId => loadReviewRunComments({ scope, sessionId, runId,
            ...(reviewIdsByRunId[runId] ? { reviewId: reviewIdsByRunId[runId] } : {}),
            commentIds: commentIdsByRunId[runId] }).catch(() => undefined)));
    }, [addressedReviewId, detail.refresh, scope, sessionId, commentRunIds, reviewIdsByRunId, commentIdsByRunId]);

    return React.useMemo(() => {
        if (runIds.length === 0) return null;
        const reviewerLabelByRunId: Record<string, string> = {};
        const readStateByRunId: Record<string, ReviewRunRead['state']> = {};
        const outputReadStateByRunId: Record<string, 'ready' | 'loading' | 'unavailable'> = {};
        const reviews = runIds.map((runId, index): ReviewFindingsOverlayReview => {
            const read = reviewEntriesIndex.readByRunId.get(runId);
            const recorded = reviewEntriesIndex.recordedByRunId.get(runId);
            const payload = read?.payload ?? null;
            const readState = read?.state ?? 'loading';
            readStateByRunId[runId] = readState;
            const backendTarget = read?.run?.backendTarget ?? null;
            reviewerLabelByRunId[runId] = resolveExecutionRunBackendLabel(backendTarget)
                ?? payload?.runRef.backendId ?? recorded?.backendId ?? runId;
            const runRef = payload?.runRef ?? { runId, callId: read?.run?.callId ?? recorded?.callId ?? runId, backendId: recorded?.backendId ?? '' };
            const commentIdx = reviewEntriesIndex.commentIndexByRunId.get(runId);
            const snapshot = commentIdx === undefined ? undefined : comments[commentIdx];
            const output = outputs[index]!;
            outputReadStateByRunId[runId] = output.readState;
            const findings = payload ? resolveEffectiveReviewFindings({ runRef, initialFindings: payload.findings, followUps: followUps[index] }).findings : output.findings;
            const anchorsByFindingId: Record<string, ReviewCommentAnchorV1> = {};
            for (const comment of snapshot?.comments ?? []) {
                if (comment.findingId) anchorsByFindingId[comment.findingId] = comment.anchor;
            }
            const status = resolveReviewRunStatus({ run: read?.run, payload, recorded });
            return {
                runRef,
                comparisonId: (payload && 'comparisonId' in payload && typeof payload.comparisonId === 'string' ? payload.comparisonId : undefined) ?? recorded?.comparisonId,
                findings,
                ...(status ? { status } : {}),
                hasOutput: output.hasOutput,
                ...(output.reviewOutcome ? { reviewOutcome: output.reviewOutcome } : {}),
                ...(payload && 'limits' in payload && payload.limits?.findingsTruncated ? { findingsTruncated: true } : {}),
                anchorsByFindingId,
            };
        });
        const overlay = buildWalkthroughReviewOverlay({
            overlay: projectReviewFindingsOverlay({ comparison, walkthrough: walkthrough?.value ?? null, reviews }),
            stops: walkthrough?.value?.stops ?? [],
            reviewerLabelByRunId,
            readStateByRunId: outputReadStateByRunId,
            launchFailures: producer?.launchFailures,
            roundState,
            roundReadState,
        });
        const narrationMode = producer?.kind === 'review' ? producer.narrationMode ?? null : null;
        const producerRunId = producer?.kind === 'review' ? producer.runId ?? null : null;
        const findingsOnlyReviewer = runIds.length === 1 && narrationMode !== 'seeded_narrator'
            && producerRunId !== null && producerRunId !== runIds[0];
        const finishedAt = runReads.reduce((max, read) => Math.max(max, read.payload?.generatedAtMs ?? read.run?.finishedAtMs ?? 0), 0);
        const progress = resolveReviewWalkthroughProgress({
            review: overlay.summary,
            narration: walkthrough ? {
                state: walkthrough.state,
                mode: narrationMode,
                narratorLabel: producer?.modelId ?? null,
                findingsOnlyReviewer,
            } : null,
        });
        return {
            overlay,
            progress,
            reviewRunIds: runIds,
            comments,
            reviewerLabelByRunId,
            readStateByRunId,
            failureByRunId: Object.fromEntries(runReads.flatMap(read => read.failure ? [[read.runId, read.failure]] : [])),
            narrationMode,
            reviewedAtMs: finishedAt > 0 ? finishedAt : null,
            comparisonFreshness: producer?.kind === 'review' ? producer.comparisonFreshness ?? null : null,
            retry,
        };
    }, [comments, comparison, followUps, outputs, producer, reviewEntriesIndex, roundReadState, roundState, runIds, runReads, walkthrough, retry]);
}
