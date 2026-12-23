import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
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
 * Puts a request Voice made in front of the person, wherever they are in the App, and returns what closes it again.
 * Closed without an answer, it stays waiting in the Inbox.
 */
export function showVoiceApproval(artifactId: string, scope: ServerAccountScope): () => void {
    const reviewId = showApprovalReview({ artifactId, serverId: scope.serverId, onDismissed: () => {} });
    return () => { if (reviewId) Modal.hide(reviewId); };
}

/** Takes back a request Voice made: its card can no longer be approved. One that was already approved goes on. */
export function withdrawVoiceApproval(artifactId: string, scope: ServerAccountScope): void {
    fireAndForget(createFrontDoorActionExecute()('approval.request.decide', { artifactId, decision: 'cancel' }, {
        surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
    }), { tag: 'Voice.approval.withdraw' });
}

/**
 * Follows an Action Voice asked for past its own approval: the tool call stays open, so Voice hears what was done and
 * never that something was only asked. Ending `signal`, or `withdraw`, takes the request back.
 */
export async function settleAfterVoiceApprovalTap(input: Readonly<{
    result: ActionExecuteResult;
    actionId: ActionId;
    requestId: string;
    scope: ServerAccountScope;
    signal?: AbortSignal;
    /** Put the request in front of the person. The returned function runs once it is answered. */
    onPending(request: Readonly<{ artifactId: string; withdraw(): void }>): (() => void) | void;
}>): Promise<ActionExecuteResult> {
    const { result, scope, signal } = input;
    const outcome = classifyHomeActionOutcome(result);
    if (outcome.kind !== 'approval_pending') return result;
    const { artifactId } = outcome;
    // Without a signal: a tap can still win from the withdrawal, and what it did must be found.
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const withdraw = () => withdrawVoiceApproval(artifactId, scope);
    let answered: (() => void) | void = undefined;
    try {
        if (signal?.aborted) withdraw();
        else {
            signal?.addEventListener('abort', withdraw, { once: true });
            answered = input.onPending({ artifactId, withdraw });
        }
        return await waitForDeferredActionResult({ result, actionId: input.actionId, requestId: input.requestId,
            lifetime: account.accountLifetime,
            fetchArtifact: (id, reading) => account.fetchArtifact(id, { signal: reading, prepareRecipientKeys: false }),
        });
    } finally {
        signal?.removeEventListener('abort', withdraw);
        answered?.();
        account.dispose();
    }
}
