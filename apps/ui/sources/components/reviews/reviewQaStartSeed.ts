import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import type { ExecutionRunLauncherDraftSeed } from '@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft';
import type { ComparisonReviewDraftInput } from '@/components/sessions/runs/launcher/useComparisonReviewDraft';
import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { createReviewTryItStep, type ReviewDraftStep } from './start/reviewTryItDraft';

export function reviewQaStartSeed(args: Readonly<{
    scope: ServerAccountScope;
    sessionId: string | null;
    instructions?: string;
    address?: string;
    includeReview?: boolean;
    exploreApp?: Readonly<{ machineId: string; cwd: string; workspaceId?: string }>;
    /** The Project this starts from, without a Session. */
    workspace?: Readonly<{ machineId: string; cwd: string; workspaceId?: string }>;
    /** The comparison chosen in that Project's Changes. */
    comparisonReview?: ComparisonReviewDraftInput;
}>): ExecutionRunLauncherDraftSeed {
    const step = createReviewTryItStep();
    const workspace = args.exploreApp ?? args.workspace;
    const tryIt = { ...step.tryIt, ...(args.address ? { app: { url: args.address } } : {}),
        ...(args.exploreApp ? { exploreApp: true as const } : {}) };
    const steps: ReviewDraftStep[] = [{ ...step, tryIt }];
    if (args.includeReview) {
        steps.unshift({ kind: 'review', reviewers: [], instructions: '' });
    }
    const input = buildExecutionRunActionDraftInputForUi({
        actionId: REVIEW_START_ACTION_ID_V1,
        sessionId: args.sessionId,
        instructions: args.instructions ?? '',
        extra: {
            ...(args.sessionId === null ? { target: { kind: 'detached' } } : {}),
            ...(args.exploreApp ? { scope: 'repository', cwd: args.exploreApp.cwd } : {}),
            steps,
        },
    });
    return {
        scope: args.scope, actionId: REVIEW_START_ACTION_ID_V1, input,
        ...(args.sessionId === null
            ? { sessionId: null, ...(workspace ? { workspace } : {}),
                ...(args.comparisonReview ? { comparisonReview: args.comparisonReview } : {}) }
            : { sessionId: args.sessionId }),
    };
}
