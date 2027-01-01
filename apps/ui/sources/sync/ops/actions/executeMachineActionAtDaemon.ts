import { readCrewRunRowSelectorV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { projectExternalSessionCloudActionScopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { completeActionResult, settleActionOutput } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, isComputerVoiceShareActionId, isSessionSpawnNewActionIdV1, isWorkspaceSyncRelationshipWriteActionId, REVIEW_NEW_ROUND_ACTION_ID_V1, SESSION_RUNTIME_REFRESH_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec, hasDeclaredActionDaemonIngress, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { DEPLOYMENT_TEARDOWN_ACTION_ID_V1, isDeploymentAccountMachineTransportActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isMachineTerminalOpenOrRestartActionIdV1 } from '@happier-dev/protocol/actions/specs/machineTerminalActionIdsV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { actionInputValidationFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { PluginSurfaceActionExecutorContext } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { randomUUID } from '@/platform/randomUUID';
import { readDeploymentRolloutSemanticInput } from '@happier-dev/protocol/actions/executor/approvalPreparation';

export const readUiAdmittedActionId = (actionId: string, input: unknown) =>
    actionId === 'approval.request.create' && input !== null && typeof input === 'object'
        && 'actionId' in input && typeof input.actionId === 'string' ? input.actionId : actionId;

/** Keep a Try it retry on the owning Machine so its Workflow starts under the admitted Review. */
export function readUiTryItRetryMachineTarget(actionId: string, input: unknown, context?: ActionExecutorContext) {
    return actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && context?.surface === 'ui'
        && isPresentUserHostInvocation(context) && readRecord(input).tryItScope !== undefined
        && context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget : undefined;
}

/** The originating UI delegates these declarations to the receiving Machine. */
export function isUiMachineOwnedAdmissionAction(actionId: string, input: unknown, context?: ActionExecutorContext): boolean {
    // The selected desktop lives on the Machine. Forward the whole mounted Action
    // so the private selection read stays with its parent and admitted requester.
    if (context?.surface === 'voice' && context.voiceActionTransport === 'mounted_client'
        && context.externalActionTarget?.kind === 'machine' && isComputerVoiceShareActionId(actionId)) return true;
    // Approval creation is account-owned. Its nested target is dispatched only
    // after the person decides; routing the request itself to the daemon loses
    // the account executor's machine-access capability and reports a false
    // target_unavailable even when the daemon is online.
    if (actionId === 'approval.request.create') return false;
    if (isWorkspaceSyncRelationshipWriteActionId(actionId) || readUiTryItRetryMachineTarget(actionId, input, context)) return true;
    const parsed = ActionIdSchema.safeParse(readUiAdmittedActionId(actionId, input));
    if (!parsed.success) return false;
    if (projectExternalSessionCloudActionScopeV1(parsed.data, input) || readCrewRunRowSelectorV1(parsed.data, input)) return true;
    if (isSessionSpawnNewActionIdV1(parsed.data)) {
        // The signed-in App reads the linked Review and takes its Task between Session birth and first input.
        return readRecord(input).reviewHandover === undefined
            && resolveActionExecutionPlacementForInput(getActionSpec(parsed.data), input, undefined, 'ui') === 'machine';
    }
    if (isDeploymentAccountMachineTransportActionIdV1(parsed.data)) return true;
    if (parsed.data === SESSION_RUNTIME_REFRESH_ACTION_ID_V1 || parsed.data === EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID) {
        return doesExternalActionConsumeRequesterAccountContentV1({ actionId: parsed.data, input });
    }
    // Only the computer can read which script the id stands for, so a person who presses gets its question, not one from here.
    if (context?.surface === 'ui' && isPresentUserHostInvocation(context)
        && isMachineTerminalOpenOrRestartActionIdV1(parsed.data) && readRecord(readRecord(input).launch).kind === 'package_script') return true;
    const spec = getActionSpec(parsed.data);
    if (!hasDeclaredActionDaemonIngress(spec, 'ui')) return false;
    const placement = resolveActionExecutionPlacementForInput(spec, input, undefined, 'ui');
    return placement === 'machine' || placement === 'session';
}

/** Runs the Machine-owned Action; a review digest means the person confirmed the review the Machine carried back. */
type ExecuteAction = (input: unknown, reviewDigest?: string, reviewedDeploymentInput?: unknown, preview?: unknown) => Promise<unknown>;

type ConfirmPresentUserAction = NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>;
/** The person's executor's own approval preview builder: the one owner of facts only this device knows (requester custody). */
type BuildCarriedPreview = NonNullable<ActionExecutorDeps['buildApprovalPreview']>;
/** Tells the receiving executor its carried review ended without a yes, so it frees what it held for that answer. */
type DeclineCarriedReview = (preview: unknown) => Promise<void>;

/** A confirmed re-send is a new invocation. The control that was pressed follows it, so its Stop names the request that runs. */
export function reissueConfirmedActionRequest<Context extends ActionExecutorContext
    & Pick<PluginSurfaceActionExecutorContext, 'presentedActionControlRequestId' | 'onActionControlRequestReissued'>>(context: Context): Context {
    const actionRequestId = randomUUID();
    if (context.presentedActionControlRequestId && context.presentedActionControlRequestId === context.actionRequestId) {
        context.onActionControlRequestReissued?.(actionRequestId);
    }
    return { ...context, actionRequestId };
}

const REVIEW_DIGEST = /^[A-Za-z0-9_-]{43}$/u;

/** The exact review a receiving executor carried back with its refusal, if it carried one. */
export function readCarriedReview(result: Extract<ActionExecuteResult, { ok: false }>): Readonly<{ actionArgs: unknown; preview: unknown; reviewDigest: string }> | null {
    const details = result.details;
    if (!details || typeof details !== 'object') return null;
    const { review, reviewDigest } = details as { review?: unknown; reviewDigest?: unknown };
    const preview = review && typeof review === 'object' ? (review as { preview?: unknown }).preview : undefined;
    // The digest binds consequences the person must see: without the preview there is nothing to confirm (fail closed).
    if (typeof reviewDigest !== 'string' || !REVIEW_DIGEST.test(reviewDigest) || !preview || typeof preview !== 'object') return null;
    return { actionArgs: (review as { actionArgs?: unknown }).actionArgs, preview, reviewDigest };
}

/**
 * A receiving executor without a presenter (the daemon, an Environment's controller) refuses a present person's own
 * UI press before any effect and carries back the exact review its approval builder produced. The person's
 * executor owns the confirmation host (docs/actions.md): it presents that review and binds replay of the caller's
 * intent to its digest. Open replays the host-prepared destination. The receiving executor admits the confirmation
 * only while the reviewed consequences still hold. It never creates a self-approval request. A press that already carried a confirmation,
 * a refusal without a carried review, or any request that is not the person's own (Agent, Session, plugin, another
 * person) keeps the refusal and its own approval path. `executeConfirmed` also gets the preview the person said yes to.
 *
 * `buildPreview` completes the carried review with what only this device knows (the requester disclosure of a
 * Session or Workflow start on another person's Machine). The Action executor passes its own builder. Plugin Resource
 * reads and `action.invoke` pass none: their reviews never describe such a start, and a foreign Workflow start is
 * refused at the Home mint without the confirmation the builder's disclosure carries.
 */
export async function confirmOwnUiRefusal(actionId: ActionId, input: unknown, context: ActionExecutorContext,
    result: ActionExecuteResult, confirm: ConfirmPresentUserAction | undefined,
    executeConfirmed: (confirmedInput: unknown, reviewDigest: string, reviewedDeploymentInput: unknown, preview: unknown) => Promise<ActionExecuteResult>,
    buildPreview?: BuildCarriedPreview, decline?: DeclineCarriedReview): Promise<ActionExecuteResult> {
    if (result.ok || result.errorCode !== 'action_interactive_review_required' || !confirm || context.surface !== 'ui'
        || context.interactivePresentation === 'unavailable' || !isPresentUserHostInvocation(context)
        || context.presentUserConfirmation) return result;
    const review = readCarriedReview(result);
    if (!review) return result;
    const spec = getActionSpec(actionId);
    // Live-only custody keeps execution inputs on this invocation and gives the presenter the carried projection.
    // Ordinary replay preserves intent so the receiver can rebuild its review. Open's native owner requires the prepared destination.
    const liveOnly = spec.approvalInputCustody === 'live_only';
    const parsed = spec.inputSchema.safeParse(!liveOnly && actionId === 'projects.open' ? review.actionArgs : input);
    if (!parsed.success) return result;
    const operands = readRecord(parsed.data);
    // Preview confirms the original read. No teardown Receipt has been prepared for it.
    const compactCandidate = readDeploymentRolloutSemanticInput(actionId, parsed.data)
        || actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1 && operands.mode !== 'preview' && !('contentArtifactId' in operands);
    const confirmationInput = liveOnly || compactCandidate || actionId === ACTION_INVOKE_ACTION_ID_V1 ? review.actionArgs : parsed.data;
    // The receiving executor cannot know what only this device knows (who the requester is, whose sign-in the host will
    // use). The same builder that proposes an Approval Artifact completes the carried preview before the person decides.
    let confirmed = false;
    let preview: unknown;
    try {
        preview = buildPreview
            // The carried preview is wire data; its own fields win over these required defaults.
            ? await buildPreview({ actionId, input: confirmationInput, context,
                defaultPreview: { actionId, actionArgs: confirmationInput, summary: '', ...readRecord(review.preview) } })
            : review.preview;
        const previewFailure = readActionFailureEnvelope(preview);
        if (previewFailure) return previewFailure;
        confirmed = await confirm({ actionId, input: confirmationInput, context, preview }) && !context.signal?.aborted;
    } finally {
        if (!confirmed) await decline?.(review.preview);
    }
    if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled', effectAttempted: false };
    if (!confirmed) return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled', effectAttempted: false };
    const executed = await executeConfirmed(parsed.data, review.reviewDigest, compactCandidate ? review.actionArgs : undefined, preview);
    // A first confirmation may precede native destination preparation. Present a
    // changed destination through this same surface; an unchanged refusal stays refused.
    if (actionId === 'projects.open' && !executed.ok && executed.errorCode === 'action_interactive_review_required') {
        const next = readCarriedReview(executed);
        if (next && !sameStrictJsonValue(next.actionArgs, parsed.data)) {
            return confirmOwnUiRefusal(actionId, parsed.data, context, executed, confirm, executeConfirmed, buildPreview, decline);
        }
    }
    return executed;
}

/** The daemon admits the Action; the originating UI presents the review it carries back when it cannot present it. */
export async function executeMachineActionAtDaemon(
    actionId: ActionId,
    input: unknown,
    context: ActionExecutorContext,
    execute: ExecuteAction,
    confirm?: ConfirmPresentUserAction,
    buildPreview?: BuildCarriedPreview,
    decline?: DeclineCarriedReview,
): Promise<ActionExecuteResult> {
    if (context.externalActionCredential || context.externalActionExecutionAuthorization || context.rpcSessionAuthorization) {
        return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
    }
    const spec = getActionSpec(actionId);
    const parsed = spec.inputSchema.safeParse(input);
    if (!parsed.success) return actionInputValidationFailure(parsed.error);
    const settle = (result: ActionExecuteResult) => result.ok
        ? settleActionOutput(actionId, result, undefined, 'answer') : result;
    const result = completeActionResult(await execute(parsed.data));
    return result.ok ? settle(result) : confirmOwnUiRefusal(actionId, parsed.data, context, result, confirm,
        async (confirmedInput, reviewDigest, reviewedDeploymentInput, preview) =>
            settle(completeActionResult(await execute(confirmedInput, reviewDigest, reviewedDeploymentInput, preview))), buildPreview, decline);
}
