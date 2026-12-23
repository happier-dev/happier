import { COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Starts the recording Voice asked for and answers with what was recorded, after the person's tap when it asks first.
 * A start that was sent is always followed to its answer: a call that ended meanwhile still has a recording to stop.
 */
export async function startVoiceRecording(input: Readonly<{
    scope: ServerAccountScope;
    requestId: string;
    /** Ends with the share, the call or this tool call. */
    signal: AbortSignal;
    start: () => Promise<ActionExecuteResult>;
    onApprovalPending: () => void;
    onStarted: (answer: unknown) => void;
}>): Promise<ActionExecuteResult> {
    const { scope, requestId, signal } = input;
    if (signal.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    let result = await input.start();
    const outcome = classifyHomeActionOutcome(result);
    if (outcome.kind === 'approval_pending') {
        const { artifactId } = outcome;
        // Without a signal: a tap can still win from the withdrawal, and its recording must be found.
        const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        const withdraw = () => fireAndForget(createFrontDoorActionExecute()('approval.request.decide', { artifactId, decision: 'cancel' }, {
            surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
        }), { tag: 'VoiceComputer.recording.withdraw' });
        let reviewId: string | undefined;
        try {
            if (signal.aborted) withdraw();
            else {
                signal.addEventListener('abort', withdraw, { once: true });
                reviewId = showApprovalReview({ artifactId, serverId: scope.serverId, onDismissed: () => {} });
                input.onApprovalPending();
            }
            result = await waitForDeferredActionResult({ result, actionId: recordingIds.start, requestId,
                lifetime: account.accountLifetime,
                fetchArtifact: (id, reading) => account.fetchArtifact(id, { signal: reading, prepareRecipientKeys: false }),
            });
        } finally {
            signal.removeEventListener('abort', withdraw);
            if (reviewId) Modal.hide(reviewId);
            account.dispose();
        }
    }
    if (result.ok) input.onStarted(result.result);
    return result;
}
