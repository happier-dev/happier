import {
    WORKFLOW_OPERATION_ERROR_CODES_V1,
    type WorkflowOperationErrorCodeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ActionApprovalRequestCreatedResult, ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkflowActionFailureV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED, HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/automations/event-setup-result';
import { MCP_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { WorkflowTriggerWriteResult } from './workflowTriggerActions';

export const WORKFLOW_TRIGGER_PROJECT_REQUIRED = 'trigger_project_required';

/**
 * An owner-reported failure from the shared Action front door.
 *
 * One owner for every workflow Action caller — definitions, Run now, the Run
 * list and Run detail — so a surface can branch on `run_access_denied` or
 * `currentness_conflict` without matching prose, and so there is a single place
 * that decides what counts as a workflow error code.
 *
 * The shared Action front door also carries plugin and policy failures.
 * `code` preserves the owner's code; workflow presentation narrows it through
 * isWorkflowOperationErrorCode without inventing a workflow meaning.
 */
export class WorkflowActionError extends Error {
    readonly code: string | null;
    readonly rawCode: string | null;
    readonly failure: WorkflowActionFailureV1 | null;
    readonly requestId: string | undefined;
    readonly actionFailure: ActionExecuteFailure | undefined;
    readonly approval: ActionApprovalRequestCreatedResult | undefined;
    /** The owner's opaque failure details, for callers that read a code's documented details (an options dependency). */
    readonly rawDetails: unknown;

    constructor(params: Readonly<{ message: string; rawCode: string | null; failure?: WorkflowActionFailureV1; rawDetails?: unknown; requestId?: string; approval?: ActionApprovalRequestCreatedResult; actionFailure?: ActionExecuteFailure }>) {
        // The Workflow presenter supplies the copy for closed Workflow codes.
        super(isWorkflowOperationErrorCode(params.rawCode) ? params.rawCode : params.message);
        this.name = 'WorkflowActionError';
        this.rawCode = params.rawCode;
        this.failure = params.failure ?? null;
        this.requestId = params.actionFailure?.requestId ?? params.requestId;
        this.actionFailure = params.actionFailure;
        this.approval = params.approval;
        this.rawDetails = params.rawDetails;
        this.code = params.rawCode;
    }

    get failureCause(): ActionExecuteFailure['failureCause'] {
        return this.actionFailure?.failureCause;
    }
}

export function isWorkflowOperationErrorCode(
    value: string | null,
): value is WorkflowOperationErrorCodeV1 {
    return value !== null && (WORKFLOW_OPERATION_ERROR_CODES_V1 as readonly string[]).includes(value);
}

export function isWorkflowWebhookRemovalFailure(failure: ActionExecuteFailure | undefined):
    failure is ActionExecuteFailure & { errorCode: typeof MCP_WEBHOOK_REMOVAL_UNCONFIRMED | typeof GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED | typeof HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED } {
    return failure?.errorCode === MCP_WEBHOOK_REMOVAL_UNCONFIRMED
        || failure?.errorCode === GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED
        || failure?.errorCode === HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED;
}

/** A refusal shown by the editor can coexist with a warning about the old subscription. */
export function readWorkflowTriggerPostWriteFailure(
    result: WorkflowTriggerWriteResult | undefined,
): WorkflowTriggerWriteResult['postWriteFailure'] {
    const failure = result?.postWriteFailure;
    return result?.managedSep3415Webhook?.kind === 'unavailable' && !isWorkflowWebhookRemovalFailure(failure)
        ? undefined : failure;
}

/** A refused subscription carries the committed trigger identity for the next edit. */
export function readWorkflowTriggerWebhookRefusal(result: WorkflowTriggerWriteResult): WorkflowActionError | null {
    const subscription = result.managedSep3415Webhook;
    if (subscription?.kind !== 'unavailable') return null;
    const { postWriteFailure } = result;
    return new WorkflowActionError({
        rawCode: subscription.code,
        message: isWorkflowWebhookRemovalFailure(postWriteFailure) ? subscription.code : postWriteFailure?.error ?? subscription.code,
    });
}
