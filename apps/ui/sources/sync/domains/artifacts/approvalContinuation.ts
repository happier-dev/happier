import { ActionIdSchema, SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { requiresConfidentialActionChoice } from '@happier-dev/protocol/actions/executor/confidentialInputs';
import { isApprovedTargetActionUnclaimed } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isTargetApproval, resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';

/** Where the same saved approval can still be spent. Private choices entered for one live run cannot be recovered. */
export function readApprovedRequestContinuation(
    request: ApprovalRequest | TargetActionApprovalRequestV1,
): 'app' | 'computer' | null {
    if (!isApprovedTargetActionUnclaimed(request)) return null;
    if (!isTargetApproval(request)) {
        const action = ActionIdSchema.safeParse(request.actionId);
        if (request.actionId === SECRET_REQUEST_ACTION_ID_V1
            || action.success && requiresConfidentialActionChoice(action.data, request.preview)) return null;
    }
    const executor = resolveApprovalExecutor(request);
    if (executor.kind === 'daemon' || isTargetApproval(request)
        && executor.kind === 'live_invocation' && executor.daemonMachineId !== undefined) return 'computer';
    return executor.kind === 'app' && !isTargetApproval(request) ? 'app' : null;
}
