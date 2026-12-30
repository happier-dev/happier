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
}>): ExecutionRunLauncherDraftSeed {
    const step = createReviewTryItStep();
    const tryIt = args.address ? { ...step.tryIt, app: { url: args.address } } : step.tryIt;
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
            steps,
        },
    });
    return { scope: args.scope, sessionId: args.sessionId, actionId: REVIEW_START_ACTION_ID_V1, input };
}
