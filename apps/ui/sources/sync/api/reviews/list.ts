import { projectReviewResultEvidenceV1, reviewRoundEvidenceKeyV1, REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, ReviewListResponseV1Schema, type ReviewResultEvidenceV1, type ReviewRoundEvidenceAddressV1, type ReviewRoundEvidenceFactsV1, type ReviewListRequestV1, type ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readReviewRoundRangeV1, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { supportsReviewOriginRun } from './originRun';

export type OpenedReviewListRow = Omit<ReviewListResponseV1['items'][number], 'roundEvidence'> & {
    evidence?: ReviewResultEvidenceV1;
    /** Facts for explicitly requested rounds whose Review body opened on this device. */
    addressedRoundFacts?: readonly ReviewRoundEvidenceFactsV1[];
    /** Opened evidence for the current edition. SCM observations can change without reopening the Artifact. */
    evidenceInput?: Pick<Parameters<typeof projectReviewResultEvidenceV1>[0], 'address' | 'record' | 'facts'>;
    openedTitle?: string;
    /** Who asked for the Review and who reviews its current round, from the opened record. */
    requestedBy?: ReviewArtifactV1['requestedBy'];
    openedRound?: Pick<ReviewArtifactV1['rounds'][number], 'reviewerIds' | 'reviewerDisplayNames'
        | 'reviewerAgentIds' | 'reviewerEngineIds' | 'tryItReviewerIds'>;
    roundComparisons?: readonly Readonly<{
        roundOrdinal: number;
        comparison: NonNullable<ReturnType<typeof readReviewRoundRangeV1>>;
    }>[];
    comparisonSubjectKind?: ReviewArtifactV1['comparisonSubjectKind'];
    /** How each round of the opened Review ended, the Document edition it read, and who reviewed it. */
    rounds?: readonly Pick<ReviewArtifactV1['rounds'][number], 'ordinal' | 'state' | 'startedAt' | 'finishedAt' | 'subject' | 'runs' | 'reviewerIds'
        | 'reviewerDisplayNames' | 'reviewerAgentIds' | 'reviewerEngineIds' | 'tryItReviewerIds' | 'reviewerOutcomes'>[];
};
export type OpenedReviewListPage = Omit<ReviewListResponseV1, 'items'> & {
    items: OpenedReviewListRow[];
    evidenceByRound?: ReadonlyMap<string, ReviewResultEvidenceV1>;
};

type OpenedListedReview = Readonly<{ record: ReviewArtifactV1; artifact: DecryptedArtifact }>;

async function openListedReviewRecords(scope: ServerAccountScope, page: ReviewListResponseV1,
    signal: AbortSignal): Promise<ReadonlyMap<string, OpenedListedReview>> {
    const envelopes = page.items.flatMap(row => row.roundEvidence?.contentArtifact ? [row.roundEvidence.contentArtifact] : []);
    const records = new Map<string, OpenedListedReview>();
    if (!envelopes.length) return records;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { openReviewArtifactV1 } = await import('@happier-dev/protocol/reviews/reviewArtifactV1');
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope).catch(() => null);
    if (!account) return records;
    try {
        const opened = await account.openArtifactContents(envelopes, { signal }).catch(() => []);
        for (const [index, result] of opened.entries()) {
            if (result.status !== 'fulfilled' || !result.value) continue;
            try {
                const record = openReviewArtifactV1(result.value);
                if (record.reviewId === envelopes[index]?.id) records.set(record.reviewId, { record, artifact: result.value.artifact });
            } catch { /* An unavailable Review does not supply evidence. */ }
        }
        return records;
    } finally { account.dispose(); }
}

async function openReviewListPage(scope: ServerAccountScope, page: ReviewListResponseV1,
    demand: ReviewListRequestV1['includeRoundEvidence'], includeRoundComparisons: boolean, signal: AbortSignal): Promise<OpenedReviewListPage> {
    if (!demand) return page;
    const records = await openListedReviewRecords(scope, page, signal);
    const evidenceByRound = new Map<string, ReviewResultEvidenceV1>();
    const items = page.items.map(({ roundEvidence, ...row }) => {
        if (!roundEvidence) return row;
        const record = records.get(row.reviewId)?.record;
        const currentRound = record?.rounds.find(({ ordinal }) => ordinal === row.currentRoundOrdinal);
        let evidenceInput: OpenedReviewListRow['evidenceInput'];
        const addressedRoundFacts: ReviewRoundEvidenceFactsV1[] = [];
        for (const facts of roundEvidence.rounds) {
            const address = { reviewId: row.reviewId, roundOrdinal: facts.roundOrdinal };
            const current = record?.rounds.find(({ ordinal }) => ordinal === facts.roundOrdinal);
            const openedRound = current ? {
                ordinal: current.ordinal, state: current.state, comparisonId: current.comparisonId,
                comparisonCapture: current.comparisonCapture, reviewedHead: current.reviewedHead,
                subjectCoverage: current.subjectCoverage, reviewerOutcomes: current.reviewerOutcomes,
            } : null;
            const basis = { address, facts, record: openedRound ? { reviewId: row.reviewId, rounds: [openedRound] } : null };
            evidenceByRound.set(reviewRoundEvidenceKeyV1(address),
                projectReviewResultEvidenceV1({ ...basis, admitted: true }));
            if (demand !== true && current) addressedRoundFacts.push(facts);
            if (facts.roundOrdinal === row.currentRoundOrdinal) evidenceInput = basis;
        }
        const evidence = evidenceInput && evidenceByRound.get(reviewRoundEvidenceKeyV1(evidenceInput.address));
        return {
            ...row,
            evidence,
            ...(addressedRoundFacts.length ? { addressedRoundFacts } : {}),
            ...(evidenceInput?.record?.rounds[0]?.comparisonCapture?.input.source.kind === 'pullRequest' ? { evidenceInput } : {}),
            ...(record
                ? { openedTitle: record.title, comparisonSubjectKind: record.comparisonSubjectKind, requestedBy: record.requestedBy,
                    rounds: record.rounds.map(({ ordinal, state, startedAt, finishedAt, subject, runs, reviewerIds, reviewerDisplayNames, reviewerAgentIds,
                        reviewerEngineIds, tryItReviewerIds, reviewerOutcomes }) => ({ ordinal, state, startedAt, finishedAt, subject, runs, reviewerIds,
                        reviewerDisplayNames, reviewerAgentIds, reviewerEngineIds, tryItReviewerIds, reviewerOutcomes })) }
                : {}),
            ...(currentRound ? { openedRound: {
                reviewerIds: currentRound.reviewerIds, reviewerDisplayNames: currentRound.reviewerDisplayNames,
                reviewerAgentIds: currentRound.reviewerAgentIds, reviewerEngineIds: currentRound.reviewerEngineIds,
                tryItReviewerIds: currentRound.tryItReviewerIds,
            } } : {}),
            ...(includeRoundComparisons && record ? {
                roundComparisons: record.rounds.flatMap(round => {
                    const comparison = readReviewRoundRangeV1(round);
                    return comparison ? [{ roundOrdinal: round.ordinal, comparison }] : [];
                }),
            } : {}),
        };
    });
    return { cursor: page.cursor, items, evidenceByRound };
}

type ReviewListResult<T> = Readonly<{ kind: 'completed'; value: T }>
    | Readonly<{ kind: 'failed'; failure: HomeActionFailure }>;
export type ReviewListReadResult = ReviewListResult<OpenedReviewListPage>;
export type DocumentReviewRound = ReviewRoundEvidenceAddressV1 & Readonly<{ bodyVersion: number;
    owningTask?: import('@happier-dev/protocol/todos/taskResourceAddressV1').TaskResourceAddressV1;
    /** The opened round: who read, when, and how it ended. */
    round: ReviewArtifactV1['rounds'][number];
    openedArtifact: DecryptedArtifact;
}>;
export type DocumentReviewListReadResult = ReviewListResult<Readonly<{
    rounds: readonly DocumentReviewRound[];
    /** False if an admitted Review could not be opened or a round's Document was unknown. */
    complete: boolean;
}>>;

/** The shared Action front door captures the named Home/Account and owns admission and HTTP mapping. */
async function readReviewListPage<T>(scope: ServerAccountScope, input: ReviewListRequestV1, signal: AbortSignal,
    project: (page: ReviewListResponseV1) => Promise<T>): Promise<ReviewListResult<T>> {
    const execute = scopedHomeActionExecutor(scope, {
        hostActionApprovalLifetime: { actionId: 'reviews.list', signal, surface: 'ui' },
    });
    try {
        if (input.originRunId !== undefined && !await supportsReviewOriginRun(scope.serverId, signal)) {
            return { kind: 'failed', failure: homeDomainFailureFromActionFailure(
                { errorCode: 'unsupported_action' }, 'reviews.list',
            ) };
        }
        const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, signal } as const;
        const result = await execute('reviews.list', input, context);
        // The factory-bound lifetime retains read approvals until settlement. The shared
        // result owner also keeps an unexpected approval receipt out of list data.
        requireActionSuccess(result, 'reviews.list');
        return { kind: 'completed', value: await project(ReviewListResponseV1Schema.parse(result.result)) };
    } catch (error) {
        // Includes an unloaded Action chunk failing before the executor can normalize it.
        return { kind: 'failed', failure: homeDomainFailureFromActionFailure(
            normalizeActionExecutorThrownError(error), 'reviews.list',
        ) };
    }
}

async function readDocumentReviewList(scope: ServerAccountScope, documentArtifactId: string,
    signal: AbortSignal): Promise<DocumentReviewListReadResult> {
    const rounds: DocumentReviewRound[] = [];
    let complete = true;
    let cursor: ReviewListResponseV1['cursor'] = null;
    do {
        // Home can filter by subject kind. The exact Document is only in the opened round.
        const page: ReviewListResult<ReviewListResponseV1['cursor']> = await readReviewListPage(scope, {
            subjectKind: 'document', includeRoundEvidence: true, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1,
            ...(cursor === null ? {} : { cursor }),
        }, signal, async response => {
            const records = await openListedReviewRecords(scope, response, signal);
            signal.throwIfAborted();
            for (const { reviewId, owningTask } of response.items) {
                const opened = records.get(reviewId);
                if (!opened) {
                    complete = false;
                    continue;
                }
                for (const round of opened.record.rounds) {
                    const { ordinal, subject } = round;
                    if (!subject) complete = false;
                    else if (subject.artifactId === documentArtifactId) {
                        rounds.push({ reviewId, roundOrdinal: ordinal, bodyVersion: subject.bodyVersion, round, openedArtifact: opened.artifact, ...(owningTask ? { owningTask } : {}) });
                    }
                }
            }
            return response.cursor;
        });
        if (page.kind === 'failed') return page;
        cursor = page.value;
    } while (cursor !== null);
    return { kind: 'completed', value: { rounds, complete } };
}

export function readReviewList(scope: ServerAccountScope, input: Readonly<{ documentArtifactId: string }>,
    signal: AbortSignal): Promise<DocumentReviewListReadResult>;
export function readReviewList(scope: ServerAccountScope, input: ReviewListRequestV1,
    signal: AbortSignal): Promise<ReviewListReadResult>;
export function readReviewList(scope: ServerAccountScope,
    input: ReviewListRequestV1 | Readonly<{ documentArtifactId: string }>,
    signal: AbortSignal): Promise<ReviewListReadResult | DocumentReviewListReadResult> {
    if ('documentArtifactId' in input) return readDocumentReviewList(scope, input.documentArtifactId, signal);
    const includeRoundComparisons = input.originRunId !== undefined;
    const request = includeRoundComparisons ? { ...input, includeRoundEvidence: true as const } : input;
    return readReviewListPage(scope, request, signal,
        page => openReviewListPage(scope, page, request.includeRoundEvidence, includeRoundComparisons, signal));
}
