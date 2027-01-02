import * as React from 'react';
import { reviewTryItRoundExpectationIdV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { useRepositoryWorkflowCatalog } from '@/components/workflows/library/useRepositoryWorkflowCatalog';
import { useWorkflowDefinitionLibrary } from '@/components/workflows/library/workflowLibraryReads';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import type { TryItExpectation } from '../tryIt/tryItReport';

export type ReviewSavedTestExpectation = Pick<TryItExpectation, 'scenarioId' | 'targetId' | 'row' | 'title'>;

export type SavedReviewTest =
    | Readonly<{ where: 'repository'; openRoute: ReturnType<typeof createRepositoryWorkflowEditorRoute>; title: string }>
    | Readonly<{ where: 'happier'; openRoute: ReturnType<typeof createWorkflowDefinitionRoute>; title: string }>;

/** Pass each report expectation to the returned lookup. Enable it after drawing the report. */
export function useReviewSavedTests({ reviewId, roundOrdinal, roundStartedAt, project, accountLifetime, enabled }: Readonly<{
    reviewId: string;
    roundOrdinal: number;
    roundStartedAt: number;
    project: WorkflowProjectTargetV1 | null;
    accountLifetime: ServerAccountScopeLifetime;
    enabled: boolean;
}>): (expectation: ReviewSavedTestExpectation) => SavedReviewTest | null {
    const repository = useRepositoryWorkflowCatalog(project, accountLifetime, enabled);
    const home = useWorkflowDefinitionLibrary({ accountLifetime, enabled, savedSince: roundStartedAt });

    const tests = React.useMemo(() => {
        const byExpectation = new Map<string, SavedReviewTest>();
        if (!enabled || !accountLifetime.isCurrent()) return byExpectation;
        if (project && !repository.failure) {
            for (const row of repository.rows) {
                if (row.status !== 'available' || row.savedFrom?.reviewId !== reviewId
                    || byExpectation.has(row.savedFrom.expectationId)) continue;
                byExpectation.set(row.savedFrom.expectationId, {
                    where: 'repository', title: row.displayTitle,
                    openRoute: createRepositoryWorkflowEditorRoute({ project, workflow: row.workflow }, accountLifetime),
                });
            }
        }
        if (!home.failure) {
            for (const row of home.definitions) {
                if (row.contentStatus !== 'available' || row.savedFrom?.reviewId !== reviewId
                    || byExpectation.has(row.savedFrom.expectationId)) continue;
                byExpectation.set(row.savedFrom.expectationId, {
                    where: 'happier', title: row.metadata.title,
                    openRoute: createWorkflowDefinitionRoute(row.definitionId, accountLifetime.scope.serverId),
                });
            }
        }
        return byExpectation;
    }, [accountLifetime, enabled, home.definitions, home.failure, project, repository.failure, repository.rows, reviewId]);

    return React.useCallback((expectation: ReviewSavedTestExpectation) => accountLifetime.isCurrent()
        ? tests.get(reviewTryItRoundExpectationIdV1(roundOrdinal, expectation)) ?? null : null,
    [accountLifetime, roundOrdinal, tests]);
}
