import { API_TOKEN_FULL_GRANT_V1, evaluateApiTokenGrantV1, hasApiTokenGrantLimitsV1, isApiTokenGrantImplicitActionV1, type ApiTokenGrantV1 } from '../auth/apiTokenGrant.js';
import type { ActionRequiredAuthority } from './metadata.js';
import type { ActionSpec } from './actionSpecs.js';
import type { ActionId } from './actionIds.js';
import { computeActionInputApprovalDigestV1 } from './actionInputApprovalDigestV1.js';
export { computeActionInputApprovalDigestV1 } from './actionInputApprovalDigestV1.js';
import { DECISION_ACTION_IDS, EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, PERSON_PROMPT_ANSWER_ACTION_IDS, SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1, WORKSPACE_FILES_EXEC_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from './actionIds.js';
import { DISCUSSION_REACTION_MUTATE_ACTION_ID_V1 } from '../discussions/idsV1.js';
export { DECISION_ACTION_IDS } from './actionIds.js';
import {
  TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS,
  canRequestPresentUserApprovalForActionInputV1,
  isLegacyWorkflowConversionInputV1,
  isProjectSetupTrustRequestV1,
  isPublicLinkCreationActionV1,
  isSessionMessageHumanReturnInputV1,
  requiresPresentUserExecutionAuthorityForActionInputV1,
} from './presentUserApprovalAuthority.js';
export {
  TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS,
  canRequestPresentUserApprovalForActionInputV1,
  isPublicLinkCreationActionV1,
  isApprovalWithdrawalDecisionV1,
  requiresPresentUserExecutionAuthorityForActionInputV1,
} from './presentUserApprovalAuthority.js';
import { HandoffWorkspaceActionV1Schema } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { readRecord } from '../inputs/inputRecords.js';
import { isRoleActionIdV1 } from '../prompts/roles/roleActionIdsV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { DEPLOYMENT_PROMOTE_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, isDeploymentRolloutActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation } from './invocationAuthority.js';
import type { ActionExecutorContext } from './executor/types.js';
import { RoleWorkspaceWritesV1Schema, resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '../prompts/roles/roleWorkspaceWritesV1.js';

/** Assent comes from the person’s own invocation or the exact request they reviewed. */
export function hasPresentUserActionConsentV1(actionId: ActionId, input: unknown, context: ActionExecutorContext): boolean {
  const approval = context.presentUserApproval;
  if (approval) {
    return !!context.actionRequestId && !!context.runtimeAccountId
      && approval.actionId === actionId && approval.requestId === context.actionRequestId
      && approval.decidingAccountId === context.runtimeAccountId
      && approval.inputDigest === computeActionInputApprovalDigestV1(actionId, input, context.sessionTargetsV1);
  }
  return context.bypassApprovals !== true && (isPresentUserHostInvocation(context)
    || isHomeAdmittedPresentUserHostInvocation(context, actionId));
}

type ReadOnlyWorkspaceShellCommand = (command: string, cwd?: string, toolInput?: unknown) => boolean;

/** Classify the Action's workspace effect, including effects determined by its input. */
export function isActionWorkspaceWriteV1(
  spec: Pick<ActionSpec, 'id' | 'workspaceWrite'>,
  actionInput?: unknown,
  isReadOnlyWorkspaceShellCommand?: ReadOnlyWorkspaceShellCommand,
): boolean {
  if (spec.workspaceWrite) {
    if (spec.id === WORKSPACE_FILES_EXEC_ACTION_ID_V1 && isReadOnlyWorkspaceShellCommand) {
      const { command, rootPath } = readRecord(actionInput);
      return typeof command !== 'string'
        || !isReadOnlyWorkspaceShellCommand(command, typeof rootPath === 'string' ? rootPath : undefined, actionInput);
    }
    return true;
  }
  if (spec.id !== 'session.handoff') return false;
  const action = HandoffWorkspaceActionV1Schema.safeParse(readRecord(actionInput).workspaceAction);
  return action.success && (action.data.kind === 'copy_once' || action.data.kind === 'create_relationship');
}

/** The same hands-off ceiling governs an Action and its host-private effect phases. */
export function resolveWorkspaceWriteActionAdmissionV1(input: Readonly<{
  spec: Pick<ActionSpec, 'id' | 'workspaceWrite'>;
  actionInput?: unknown;
  workspaceWrites?: RoleWorkspaceWritesV1;
  currentWorkspaceWrites?: RoleWorkspaceWritesV1;
  agentCaller: boolean;
  isReadOnlyWorkspaceShellCommand?: ReadOnlyWorkspaceShellCommand;
}>): { ok: true; asksForWrite: boolean } | { ok: false; errorCode: 'workspace_write_denied' | 'workspace_write_escalation_denied' } {
  const workspaceWrites = resolveWorkspaceWritesV1(input.workspaceWrites, input.currentWorkspaceWrites);
  const writes = (workspaceWrites === 'deny' || workspaceWrites === 'ask')
    && isActionWorkspaceWriteV1(input.spec, input.actionInput, input.isReadOnlyWorkspaceShellCommand);
  if (workspaceWrites === 'deny' && writes) return { ok: false, errorCode: 'workspace_write_denied' };
  if (input.agentCaller && isRoleActionIdV1(input.spec.id)) {
    const roleInput = readRecord(input.actionInput);
    const requestedWrites = RoleWorkspaceWritesV1Schema.safeParse(roleInput.workspaceWrites ?? readRecord(roleInput.role).workspaceWrites);
    if (requestedWrites.success && resolveWorkspaceWritesV1(workspaceWrites, requestedWrites.data) !== requestedWrites.data) {
      return { ok: false, errorCode: 'workspace_write_escalation_denied' };
    }
  }
  return { ok: true, asksForWrite: workspaceWrites === 'ask' && writes };
}

export function isAutomationApprovalRequestSurface(
  surface: string | null | undefined,
  spec?: Pick<ActionSpec, 'id'>,
  input?: unknown,
): boolean {
  // Voice may propose a person-bound return, never supply that authority.
  // Agent/Plugin input retains its separate causal Session origin instead.
  if (isSessionMessageHumanReturnInputV1(spec, input)) return surface === 'voice';
  // Voice can propose the person's source disclosure through the ordinary
  // approval owner. It never supplies present-person execution authority.
  if (surface === 'voice' && spec?.id === 'discussion.second_opinion.start') return true;
  // Spoken answers are proposals for the person's existing approval flow.
  // Pass-up still requires the authenticated manager at the question owner.
  if (surface === 'voice' && spec?.id === 'session.user_action.answer') return readRecord(input).disposition !== 'pass_up';
  return surface === 'agent' || surface === 'mcp' || surface === 'plugin'
    || (surface === 'cli' && (isLegacyWorkflowConversionInputV1(spec, input)
      || isProjectSetupTrustRequestV1(spec?.id ?? '', input)));
}

function omitReceivingImageStagingDisk(review: unknown): unknown {
  const { receivingImageStagingDisk, ...machine } = readRecord(review);
  return receivingImageStagingDisk === undefined ? review : machine;
}

function deploymentReviewForDigest(review: unknown): unknown {
  const projected = omitReceivingImageStagingDisk(review);
  const deployment = readRecord(projected);
  if (!Array.isArray(deployment.runtimeMachines)) return projected;
  return {
    ...deployment,
    runtimeMachines: deployment.runtimeMachines.map((member: unknown) => {
      const row = readRecord(member);
      const machineReview = omitReceivingImageStagingDisk(row.review);
      return machineReview === row.review ? member : { ...row, review: machineReview };
    }),
  };
}

/**
 * The exact reviewed consequences a receiving executor would run for this invocation: the operands and the
 * receiving-side facts its review binds. A person's confirmation bound to this digest admits only that review.
 */
export function computeActionReviewDigestV1(actionId: ActionId, review: Readonly<{ actionArgs: unknown; preview: unknown }>): string {
  let preview = review.preview;
  if (actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && preview != null) {
    // Home signs the reviewed requester disclosure with the exact Workflow Start. The summary and
    // disclosure copy are App presentation. The steps' Actions follow from the operands, and only the receiving
    // computer lists them. Keep the operands and the rest of the structured host review in this digest.
    const { requesterCredentialDisclosure: _disclosure, requesterDisclosureSummary: _copy,
      summary: _summary, hostReviewedChildren: _steps, ...reviewed } = readRecord(preview);
    preview = reviewed;
  }
  if (isDeploymentRolloutActionIdV1(actionId)) {
    const carried = readRecord(preview);
    // Disk facts are observed for display: free space moves, and archive sizes are read only once the
    // candidate names them. The receiving archive filesystem enforces available space at transfer.
    const review = carried.deploymentReview;
    if (review !== undefined) {
      const promotion = readRecord(review);
      const deploymentReview = actionId === DEPLOYMENT_PROMOTE_ACTION_ID_V1 && promotion.deployment !== undefined
        ? { ...promotion, deployment: deploymentReviewForDigest(promotion.deployment) }
        : deploymentReviewForDigest(review);
      preview = { ...carried, deploymentReview };
    }
  }
  if (actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1) {
    const carried = readRecord(preview);
    const deploymentReview = readRecord(carried.deploymentReview);
    const { volumeRemoval, ...removal } = readRecord(deploymentReview.removal);
    // The inventory estimate can change. The reviewed service and its other consequences stay bound.
    if (volumeRemoval !== undefined) preview = { ...carried, deploymentReview: { ...deploymentReview, removal } };
  }
  let actionArgs = review.actionArgs;
  const setup = actionId === 'projects.prepare' ? readRecord(preview).setupReview : undefined;
  if (setup !== undefined) {
    // Confirming adds "these commands, this time" to the input. The review itself already binds these commands.
    const withoutConfirmedSetup = (value: unknown): unknown => {
      const { expectedEffectDigest, consentScope, ...input } = readRecord(value);
      return consentScope === 'thisTime' && expectedEffectDigest === readRecord(setup).reviewedEffectDigest ? input : value;
    };
    actionArgs = withoutConfirmedSetup(actionArgs);
    preview = { ...readRecord(preview), actionArgs: withoutConfirmedSetup(readRecord(preview).actionArgs) };
  }
  return computeCanonicalDomainSeparatedDigest('action.present-user-review.v1', [actionId,
    createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(actionArgs ?? null)),
    createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(preview ?? null))]);
}

export function canCredentialAnswerDetachedRunV1(grant: ApiTokenGrantV1 | null | undefined): boolean {
  return grant?.approve === true && !hasApiTokenGrantLimitsV1(grant);
}

export function canCredentialDecideV1(input: Readonly<{ authority: ActionRequiredAuthority; grant: ApiTokenGrantV1 | null }>): boolean {
  return input.authority === 'present_user' || input.grant?.approve === true;
}

/** Decisions are opt-in; they never grant token, security, trust or policy authority. */
/**
 * How a key, an assistant or a profile can hold an Action, for every list that offers Actions to choose: held by other
 * means (`implicit`), refused to any credential because only the person can run it (`person_only`, the refusal this
 * owner gives a full grant), or chosen. An Action that needs a person only for some inputs stays choosable; its run
 * still meets the refusal.
 */
export function resolveCredentialActionChoiceV1(spec: Pick<ActionSpec, 'id' | 'requiredAuthority' | 'approvalInputCustody'>):
  'implicit' | 'person_only' | 'selectable' {
  if (isApiTokenGrantImplicitActionV1(spec.id)) return 'implicit';
  return resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation', grant: API_TOKEN_FULL_GRANT_V1,
    hasExternalCredential: true, surface: 'api' }).ok ? 'selectable' : 'person_only';
}

export function resolveCredentialActionAdmissionV1(input: Readonly<{
  spec: Pick<ActionSpec, 'id' | 'requiredAuthority' | 'approvalInputCustody'>;
  authority: ActionRequiredAuthority;
  grant: ApiTokenGrantV1 | null;
  surface?: string | null;
  hasExternalCredential?: boolean;
  actionInput?: unknown;
  /** Host-stamped native Realtime input restriction, never a grant or Action input. */
  nativeRealtimeInput?: true;
  /** Host-stamped: a document an agent wrote chose this Action, so it cannot answer for the person. Never a grant or Action input. */
  agentAuthoredContent?: true;
  /** Host-validated current Session question origin; eligibility remains with the receiving question owner. */
  hasSessionQuestionAnswerOrigin?: boolean;
  /** Host-stamped: the person's own press in the app (`isPresentUserHostInvocation`). Never a grant or Action input. */
  presentUserHostInvocation?: true;
}>): { ok: true } | { ok: false; errorCode: 'present_user_required' } {
  if ((input.nativeRealtimeInput || input.agentAuthoredContent) && (
    (DECISION_ACTION_IDS as readonly string[]).includes(input.spec.id)
    || input.spec.id === EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1
    || input.spec.id === 'session.permission.remote.respond'
  )) return { ok: false, errorCode: 'present_user_required' };
  // A reaction is the person's own mark: only their own press in the app makes it, never automation or a credential.
  if (input.spec.id === DISCUSSION_REACTION_MUTATE_ACTION_ID_V1 || input.spec.id === SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1) {
    return input.presentUserHostInvocation ? { ok: true } : { ok: false, errorCode: 'present_user_required' };
  }
  // Answering a question, plan or setup prompt is an approval too. Spoken Realtime answers keep their own rule below.
  if (input.agentAuthoredContent && (PERSON_PROMPT_ANSWER_ACTION_IDS as readonly string[]).includes(input.spec.id)) {
    return { ok: false, errorCode: 'present_user_required' };
  }
  if (input.spec.id === 'session.user_action.answer' && input.hasSessionQuestionAnswerOrigin
    && !input.hasExternalCredential && !input.grant) return { ok: true };
  // Host Agent/MCP decisions reach the shared, user-waivable approval
  // policy, including the authenticated Home mint before a local surface is
  // known. External credentials retain their separate opt-in approve authority.
  if (input.spec.id === 'session.permission.respond' || input.spec.id === 'approval.request.decide') {
    return canCredentialDecideV1(input)
      || (input.surface !== 'api' && input.surface !== 'voice' && !input.hasExternalCredential && !input.grant)
      ? { ok: true }
      : { ok: false, errorCode: 'present_user_required' };
  }
  if (!requiresPresentUserExecutionAuthorityForActionInputV1(input.spec, input.actionInput) || input.authority === 'present_user') return { ok: true };
  // Host automation reaches the ordinary, user-waivable approval policy.
  // Scoped external credentials (the API surface) are never a person.
  if (!input.hasExternalCredential && !input.grant && input.surface !== 'api') return { ok: true };
  if ((DECISION_ACTION_IDS as readonly string[]).includes(input.spec.id) && canCredentialDecideV1(input)) return { ok: true };
  // A full grant with Approve can answer. The Run receiver checks which Account owns the Run.
  if (input.spec.id === EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1 && canCredentialAnswerDetachedRunV1(input.grant)) return { ok: true };
  if (input.grant && (TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS as readonly string[]).includes(input.spec.id)
    && evaluateApiTokenGrantV1({ grant: { ...input.grant, targets: null }, actionId: input.spec.id }).ok) return { ok: true };
  return { ok: false, errorCode: 'present_user_required' };
}
