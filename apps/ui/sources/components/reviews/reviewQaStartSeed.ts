import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import type { ExecutionRunLauncherDraftSeed } from '@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft';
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
}>): ExecutionRunLauncherDraftSeed {
    const step = createReviewTryItStep();
    const tryIt = args.address ? { ...step.tryIt, app: { url: args.address } } : step.tryIt;
    const instructions = args.exploreApp
        ? ['Use the happier.qa explore-app skill to explore this app and report each feature as you finish it.', args.instructions]
            .filter(Boolean).join('\n\n')
        : args.instructions ?? '';
    const steps: ReviewDraftStep[] = [{ ...step, tryIt, ...(args.exploreApp ? { instructions } : {}) }];
    if (args.includeReview) {
        steps.unshift({ kind: 'review', reviewers: [], instructions: '' });
    }
    const input = buildExecutionRunActionDraftInputForUi({
        actionId: REVIEW_START_ACTION_ID_V1,
        sessionId: args.sessionId,
        instructions,
        extra: {
            ...(args.sessionId === null ? { target: { kind: 'detached' } } : {}),
            ...(args.exploreApp ? { scope: 'repository', cwd: args.exploreApp.cwd } : {}),
            steps,
        },
    });
    return {
        scope: args.scope, actionId: REVIEW_START_ACTION_ID_V1, input,
        ...(args.sessionId === null
            ? { sessionId: null, ...(args.exploreApp ? { workspace: args.exploreApp } : {}) }
            : { sessionId: args.sessionId }),
    };
}
