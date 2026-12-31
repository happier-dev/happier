import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { isReviewTriageRunActionV1 } from '@happier-dev/protocol/actions/actionIds';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { ReviewTriageOverlaySchema } from '@happier-dev/protocol/messages/structured/reviewFindingsV1';
import { ReviewCommentActionInputSchemasV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewCommentMutationActionIdV1Schema } from '@happier-dev/protocol/reviews/comments/content';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundAddressV1';
import { readReviewFindingDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';

import { carryRunnerDaemonMemberTranscriptFilesystem } from '@/agent/runtime/session/process/runnerDaemonPluginServices';

export function bindReviewRunActionAdmission(intentInput: unknown): (services: PluginServices) => PluginServices {
    const admittedRound = ReviewRoundBindingV1Schema.safeParse(readRecord(intentInput).reviewRound);
    const reviewId = admittedRound.success ? admittedRound.data.reviewId : undefined;
    function decidesFinding(actionId: string, rawInput: unknown): boolean {
        const input = readRecord(rawInput);
        if (isReviewTriageRunActionV1(actionId, input.actionId)) {
            // Triage can resolve explicit comment IDs independently of its target Run.
            const overlay = ReviewTriageOverlaySchema.safeParse(input.input);
            return overlay.success && overlay.data.findings.some(({ status }) => status === 'accept' || status === 'reject');
        }
        const action = ReviewCommentMutationActionIdV1Schema.safeParse(actionId);
        if (!action.success) return false;
        const transition = ReviewCommentActionInputSchemasV1[action.data].safeParse(rawInput);
        if (!transition.success || !('toState' in transition.data)) return false;
        // Home binds an explicitly named Review to each mutated comment. A legacy
        // scope cannot prove that the finding belongs to a different Review.
        if (reviewId && transition.data.reviewId && transition.data.reviewId !== reviewId) return false;
        const decision = readReviewFindingDecisionV1(transition.data.reviewTriageStatus, transition.data.toState);
        return decision === 'accept' || decision === 'reject';
    }
    return services => {
        const execute = new Proxy(services.actions.execute, {
            async apply(execute, receiver, args: readonly unknown[]) {
                const [actionId, input] = args;
                if (typeof actionId === 'string' && decidesFinding(actionId, input)) {
                    throw new PluginError({ code: 'permission_exceeds_ceiling',
                        message: 'A Review or Judge Run can suggest decisions. The Session or person responsible for the Review decides.' });
                }
                return Reflect.apply(execute, receiver, args);
            },
        });
        const boundServices = Object.freeze({ ...services, actions: Object.freeze({ ...services.actions, execute }) });
        carryRunnerDaemonMemberTranscriptFilesystem(services, boundServices);
        return boundServices;
    };
}
