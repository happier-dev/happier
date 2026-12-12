import {
    WORKFLOW_OPERATION_ERROR_CODES_V1,
    type WorkflowOperationErrorCodeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ActionApprovalRequestCreatedResult, ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkflowActionFailureV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowTriggerWriteResult } from './workflowTriggerActions';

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

/** A refused subscription carries the committed trigger identity for the next edit. */
export function readWorkflowTriggerWebhookRefusal(result: WorkflowTriggerWriteResult): WorkflowActionError | null {
    const subscription = result.managedSep3415Webhook;
    if (subscription?.kind !== 'unavailable') return null;
    return new WorkflowActionError({
        rawCode: subscription.code,
        message: result.postWriteFailure?.error ?? subscription.code,
    });
}
