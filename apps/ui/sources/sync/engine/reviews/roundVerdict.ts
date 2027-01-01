import { createStore } from 'zustand/vanilla';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { reviewRoundEvidenceKeyV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { readWorkflowGoalReviewVerdictsV1, type WorkflowGoalConditionVerdictV1, type WorkflowGoalConditionV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';

import { readAppReviewRoundEvidence } from '@/sync/api/reviews/detail';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { homeAccountChangeAffectsArtifactKinds } from '@/sync/runtime/orchestration/changesPlanner';

/** What a Review round says to whoever looks. `failed`: the last read brought no answer at all. */
export type ReviewRoundVerdict = Readonly<{ verdict?: Omit<WorkflowGoalConditionVerdictV1, 'conditionId'>; failed?: true }>;
type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope; reviewId: string; condition: WorkflowGoalConditionV1 }>;

/** The last known answer stays here between two visits, so a surface that opens again starts from it. */
export const reviewRoundVerdicts = createStore<Readonly<Record<string, ReviewRoundVerdict>>>(() => ({}));
const kinds = Object.freeze([REVIEW_ARTIFACT_KIND_V1]);

export function reviewRoundVerdictKey(scope: ServerAccountScope, round: ReviewRoundBindingV1): string {
    return serverAccountScopedResourceKey(scope, 'review.round.verdict', reviewRoundEvidenceKeyV1(round));
}
function retire(key: string): void {
    const { [key]: _gone, ...rest } = reviewRoundVerdicts.getState();
    reviewRoundVerdicts.setState(rest, true);
}

const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: (target, handlers) => subscribeAccountCatalogInvalidation(target, {
        ...handlers, retire: () => { retire(target.key); handlers.retire(); },
    }),
    load: async ({ key, scope, condition }, { signal }) => {
        try {
            const [read] = await readWorkflowGoalReviewVerdictsV1({ revision: key, conditions: [condition] },
                round => readAppReviewRoundEvidence(scope, round, signal));
            if (signal.aborted || !read) return;
            const { conditionId: _condition, ...verdict } = read;
            reviewRoundVerdicts.setState({ [key]: { verdict } });
        } catch {
            // The reader settles its own refusals; this read ended without one.
            if (!signal.aborted) reviewRoundVerdicts.setState(known => ({ [key]: { ...known[key], failed: true } }));
        }
    },
    // The reviewed files can change on their Machine without any word from Home: each look reads again.
    shouldLoadOnObserve: () => true,
    invalidateServer: () => {},
    invalidateTarget: () => {},
    matchesWake: event => homeAccountChangeAffectsArtifactKinds(event, kinds),
    prepareWake: (event, target) => event.entityIds === undefined || event.entityIds.includes(target.reviewId),
    onCredentialMutation: (_event, target) => { retire(target.key); return true; },
});

/** Reads what the Review round this condition names says, and again with every change of that Review. */
export function observeReviewRoundVerdict(scope: ServerAccountScope, round: ReviewRoundBindingV1, condition: WorkflowGoalConditionV1): () => void {
    return loader.observe({ key: reviewRoundVerdictKey(scope, round), serverId: scope.serverId, scope, reviewId: round.reviewId, condition });
}
