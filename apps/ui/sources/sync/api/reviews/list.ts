import { projectReviewResultEvidenceV1, reviewRoundEvidenceKeyV1, ReviewListResponseV1Schema, type ReviewResultEvidenceV1, type ReviewListRequestV1, type ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';

export type OpenedReviewListRow = Omit<ReviewListResponseV1['items'][number], 'roundEvidence'> & {
    evidence?: ReviewResultEvidenceV1;
    /** Opened evidence for the current edition. SCM observations can change without reopening the Artifact. */
    evidenceInput?: Pick<Parameters<typeof projectReviewResultEvidenceV1>[0], 'address' | 'record' | 'facts'>;
    openedTitle?: string;
    comparisonSubjectKind?: ReviewArtifactV1['comparisonSubjectKind'];
};
export type OpenedReviewListPage = Omit<ReviewListResponseV1, 'items'> & {
    items: OpenedReviewListRow[];
    evidenceByRound?: ReadonlyMap<string, ReviewResultEvidenceV1>;
};

async function openReviewListPage(scope: ServerAccountScope, page: ReviewListResponseV1,
    demand: ReviewListRequestV1['includeRoundEvidence'], signal: AbortSignal): Promise<OpenedReviewListPage> {
    if (!demand) return page;
    const envelopes = page.items.flatMap(row => row.roundEvidence?.contentArtifact ? [row.roundEvidence.contentArtifact] : []);
    const evidenceByRound = new Map<string, ReviewResultEvidenceV1>();
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { openReviewArtifactV1 } = await import('@happier-dev/protocol/reviews/reviewArtifactV1');
    const account = envelopes.length ? await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope).catch(() => null) : null;
    try {
        const opened = account ? await account.openArtifactContents(envelopes, { signal }).catch(() => []) : [];
        const byId = new Map(envelopes.map(({ id }, index) => [id, opened[index]]));
        const items = page.items.map(({ roundEvidence, ...row }) => {
            if (!roundEvidence) return row;
            const content = byId.get(row.reviewId);
            let record = null;
            if (content?.status === 'fulfilled' && content.value) {
                try { record = openReviewArtifactV1(content.value); } catch { /* The requested round stays unknown. */ }
            }
            let evidenceInput: OpenedReviewListRow['evidenceInput'];
            for (const facts of roundEvidence.rounds) {
                const address = { reviewId: row.reviewId, roundOrdinal: facts.roundOrdinal };
                const current = record?.reviewId === row.reviewId
                    ? record.rounds.find(({ ordinal }) => ordinal === facts.roundOrdinal) : undefined;
                const openedRound = current ? {
                    ordinal: current.ordinal, state: current.state, comparisonId: current.comparisonId,
                    comparisonCapture: current.comparisonCapture, reviewedHead: current.reviewedHead,
                    subjectCoverage: current.subjectCoverage, reviewerOutcomes: current.reviewerOutcomes,
                } : null;
                const basis = { address, facts, record: openedRound ? { reviewId: row.reviewId, rounds: [openedRound] } : null };
                evidenceByRound.set(reviewRoundEvidenceKeyV1(address),
                    projectReviewResultEvidenceV1({ ...basis, admitted: true }));
                if (facts.roundOrdinal === row.currentRoundOrdinal) evidenceInput = basis;
            }
            const evidence = evidenceInput && evidenceByRound.get(reviewRoundEvidenceKeyV1(evidenceInput.address));
            return {
                ...row,
                evidence,
                ...(evidenceInput?.record?.rounds[0]?.comparisonCapture?.input.source.kind === 'pullRequest' ? { evidenceInput } : {}),
                ...(record?.reviewId === row.reviewId
                    ? { openedTitle: record.title, comparisonSubjectKind: record.comparisonSubjectKind }
                    : {}),
            };
        });
        return { cursor: page.cursor, items, evidenceByRound };
    } finally { account?.dispose(); }
}

export type ReviewListReadResult = Readonly<{ kind: 'completed'; value: OpenedReviewListPage }>
    | Readonly<{ kind: 'failed'; failure: HomeActionFailure }>;

/** The shared Action front door captures the named Home/Account and owns admission and HTTP mapping. */
export async function readReviewList(scope: ServerAccountScope, input: ReviewListRequestV1, signal: AbortSignal): Promise<ReviewListReadResult> {
    const execute = scopedHomeActionExecutor(scope, {
        hostActionApprovalLifetime: { actionId: 'reviews.list', signal, surface: 'ui' },
    });
    try {
        const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, signal } as const;
        const result = await execute('reviews.list', input, context);
        // The factory-bound lifetime retains read approvals until settlement. The shared
        // result owner also keeps an unexpected approval receipt out of list data.
        requireActionSuccess(result, 'reviews.list');
        return { kind: 'completed', value: await openReviewListPage(scope, ReviewListResponseV1Schema.parse(result.result), input.includeRoundEvidence, signal) };
    } catch (error) {
        // Includes an unloaded Action chunk failing before the executor can normalize it.
        return { kind: 'failed', failure: homeDomainFailureFromActionFailure(
            normalizeActionExecutorThrownError(error), 'reviews.list',
        ) };
    }
}
