import { SessionPendingEditInputV1Schema, SessionPendingRetryInputV1Schema } from '../../specs/session/pendingEdit.js';
import { clientActionUnavailable } from '../../clientDispatchV1.js';
import { withoutClientActionInput } from '../../clientActionInput.js';
import { completeActionResult } from '../resultProjection.js';
import type { CoreInvocation } from '../coreInvocation.js';
import { isApprovalResultLocalIdV1 } from '../../../approvals/approvalRequestV1.js';

/**
 * A queued approval answer comes from a person, so the edit and withdraw Actions refuse it for every caller.
 * An edit's replacement key is checked too, so no edit gives a waiting message an answer's key.
 */
export function refuseApprovalAnswerChange(localId: string, replacementLocalId?: string) {
  return isApprovalResultLocalIdV1(localId) || isApprovalResultLocalIdV1(replacementLocalId) ? { ok: false as const, errorCode: 'permission_denied',
    error: "This is a person's answer to an approval. It can't be changed or withdrawn." } : null;
}

export async function dispatchSessionPendingClientAction(inv: Pick<CoreInvocation, 'actionId' | 'parsed' | 'ctx' | 'deps'>) {
  if (inv.actionId === 'session.pending.retry') {
    const retryRequested = await inv.deps.sessionPendingRetry?.({
      input: SessionPendingRetryInputV1Schema.parse(withoutClientActionInput(inv.parsed.data)), context: inv.ctx,
    });
    return retryRequested ? completeActionResult({ status: 'retry_requested' }) : clientActionUnavailable(inv.actionId);
  }
  if (inv.actionId !== 'session.pending.edit') return null;
  if (!inv.deps.sessionPendingEdit) return { ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action' };
  const input = SessionPendingEditInputV1Schema.parse(withoutClientActionInput(inv.parsed.data));
  return refuseApprovalAnswerChange(input.localId, input.replacementLocalId)
    ?? completeActionResult(await inv.deps.sessionPendingEdit({ input, context: inv.ctx }));
}
