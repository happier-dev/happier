import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { ScmRevisionRangeV1 } from '@happier-dev/protocol/scm/comparison';

import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { buildProjectRouteHref, type ProjectRouteHref } from '@/components/projects/detail/projectRouteState';
import { useReviewList } from '@/components/reviews/useReviewList';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';

type AvailableReview = Readonly<{
    kind: 'available';
    reviewId: string;
    roundOrdinal: number;
    state: ReviewListItemV1['state'];
    href: ReturnType<typeof reviewViewRoute>;
}>;

export type ExperimentTryReview = Readonly<{ kind: 'none' }> | AvailableReview
    | Readonly<{ kind: 'unavailable'; reason: HomeActionFailure }>;
export type ExperimentReviewHref = ProjectRouteHref | AvailableReview['href'];
export type ExperimentTryReviewLinks = Readonly<{
    review: ExperimentTryReview;
    comparisonHref?: ProjectRouteHref;
}>;
export type ExperimentReviewByTry = ReadonlyMap<string, ExperimentTryReviewLinks>;

type ReviewableTry = Readonly<{ id: string; fullRevision?: string; reviewComparison?: ScmRevisionRangeV1 }>;
const NO_REVIEW = { kind: 'none' } as const;

export function useExperimentReviews({ scope, runId, tries, project }: Readonly<{
    scope: ServerAccountScope;
    runId: string;
    tries: readonly ReviewableTry[];
    project?: Readonly<{ workspaceRefId: string; directory: string }> | undefined;
}>): ExperimentReviewByTry {
    const { serverId } = scope;
    const workspaceRefId = project?.workspaceRefId;
    const directory = project?.directory;
    const { items, error } = useReviewList({ originRunId: runId, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 }, {
        scope, enabled: tries.some(tryItem => tryItem.fullRevision !== undefined),
    });
    return React.useMemo(() => {
        const matches = new Map<string, AvailableReview>();
        if (error?.kind !== 'unsupported') {
            for (const row of items ?? []) {
                for (const { comparison, roundOrdinal } of row.roundComparisons ?? []) {
                    const previous = matches.get(comparison.headOid);
                    // The list is newest first. Within its matching Review, open the latest round for this revision.
                    if (previous && (previous.reviewId !== row.reviewId || previous.roundOrdinal >= roundOrdinal)) continue;
                    matches.set(comparison.headOid, {
                        kind: 'available', reviewId: row.reviewId, roundOrdinal, state: row.state,
                        href: reviewViewRoute(row.reviewId, { serverId, roundOrdinal }),
                    });
                }
            }
        }
        const withoutMatch: ExperimentTryReview = error && error.kind !== 'unsupported'
            ? { kind: 'unavailable', reason: error } : NO_REVIEW;
        const model = new Map<string, ExperimentTryReviewLinks>();
        for (const { id, fullRevision, reviewComparison } of tries) {
            const review = fullRevision === undefined ? NO_REVIEW : matches.get(fullRevision) ?? withoutMatch;
            const comparisonHref = workspaceRefId && directory && reviewComparison
                ? buildProjectRouteHref({ workspaceRefId, serverId, selection: { kind: 'builtin', page: 'changes' },
                    activeRootPath: directory, defaultRootPath: directory,
                    details: { kind: 'scmReview', comparison: reviewComparison, view: 'files', originRunId: runId },
                }) : undefined;
            model.set(id, { review, ...(comparisonHref === undefined ? {} : { comparisonHref }) });
        }
        return model;
    }, [directory, error, items, runId, serverId, tries, workspaceRefId]);
}
