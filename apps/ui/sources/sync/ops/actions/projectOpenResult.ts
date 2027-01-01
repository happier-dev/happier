import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { OpenProjectResultV1Schema, projectOpenProjectRefusalV1, type OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { type ActionApprovalRequestCreatedResult, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

/** Wait for the committed Workspace's row before UI Open hands it to Focus. */
export async function completeUiProjectOpenResult(account: LazyActionAccountContext | undefined, response: unknown,
    options: Readonly<{ signal?: AbortSignal; requestId?: string }>): Promise<OpenProjectResultV1 | ActionApprovalRequestCreatedResult | ActionExecuteFailure> {
    const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(response);
    if (approval.success && approval.data.actionId === 'projects.open') return approval.data;
    const result = OpenProjectResultV1Schema.parse(response);
    if (account && result.kind === 'opened') {
        try {
            await withActionAccountRequestSignal(account, options.signal,
                ownedSignal => createUiProjectAccountRowsClient(account).waitForWorkspaceRef(result.workspace, ownedSignal));
        } catch {
            // Preserve the committed Open. Focus can recover its row through the existing accepted address.
        }
    }
    // Leave the native review operand to the Action's existing confirmation path.
    if (result.kind === 'refused' && result.code !== 'workspace_private_checkout_review_required' && options.requestId) {
        return { ...projectOpenProjectRefusalV1(result), requestId: options.requestId };
    }
    return result;
}
