import { isPreparedHostedDeploymentActionV1 } from '../deployments/deploymentDeployIntentV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { DECISION_ACTION_IDS } from './actionIds.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from './actionIdsReviewHumanV1.js';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from './workflowTriggerActionIds.js';
import type { ActionSpec } from './specs/definition.js';

export const TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS = ['session.user_action.answer'] as const;

// Rejecting or cancelling an approval never authorizes its requested effect.
export function isApprovalWithdrawalDecisionV1(decision: unknown): boolean {
  return decision === 'reject' || decision === 'cancel';
}

/** Classification only; the Action schema admits operands before routing or execution. */
export function isProjectSetupTrustRequestV1(actionId: string, input: unknown): boolean {
  return actionId === 'projects.prepare' && typeof input === 'object' && input !== null
    && 'consentScope' in input && input.consentScope === 'untilChanged';
}

export function isLegacyWorkflowConversionInputV1(spec: Pick<ActionSpec, 'id'> | undefined, input: unknown): boolean {
  return spec?.id === 'workflow.trigger.update' && readRecord(input).confirmLegacyConversion === true;
}

export function isSessionMessageHumanReturnInputV1(spec: Pick<ActionSpec, 'id'> | undefined, input: unknown): boolean {
  const data = readRecord(input);
  return spec?.id === 'session.message.send' && data.reply === 'return' && typeof data.returnToSessionId === 'string';
}

/** Public creation shares one authority and disclosure classification. */
export function isPublicLinkCreationActionV1(actionId: string): boolean {
  return actionId === 'artifact.public_link.create' || actionId === 'session.public_link.create';
}

export function isPrivateSearchConsoleEnrollmentInputV1(actionId: string, input: unknown): boolean {
  const request = readRecord(input);
  const target = actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID ? request.cloudGrowth
    : actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID ? readRecord(request.patch).cloudGrowth
    : undefined;
  const growth = readRecord(target);
  return growth.jobKind === 'gsc_sync' && readRecord(growth.secret).issuer === 'private_broker';
}

/**
 * Person-class Actions: scoped external credentials (API tokens, embeds) never
 * run them, and automation callers default to Ask. A host caller whose Ask the
 * user waived runs them like any other Action.
 */
export function hasWorkflowTriggerArmingInputV1(actionId: string, input: unknown): boolean {
  if (actionId !== WORKFLOW_TRIGGER_ADD_ACTION_ID && actionId !== WORKFLOW_TRIGGER_UPDATE_ACTION_ID) return false;
  const { armingCustody, termsAcceptance } = readRecord(input);
  return armingCustody !== undefined || termsAcceptance !== undefined;
}

export function requiresPresentUserExecutionAuthorityForActionInputV1(
  spec: Pick<ActionSpec, 'id' | 'requiredAuthority'>,
  input?: unknown,
): boolean {
  const initialDocParticipants = spec.id === 'doc.comment.reply' ? readRecord(input).participants : undefined;
  return spec.requiredAuthority === 'present_user'
    || isPreparedHostedDeploymentActionV1(spec.id, input)
    || isProjectSetupTrustRequestV1(spec.id, input)
    || isPublicLinkCreationActionV1(spec.id)
    || isLegacyWorkflowConversionInputV1(spec, input)
    || hasWorkflowTriggerArmingInputV1(spec.id, input)
    || isPrivateSearchConsoleEnrollmentInputV1(spec.id, input)
    || ((spec.id === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1)
      && readRecord(input).termsAcceptance !== undefined)
    || isSessionMessageHumanReturnInputV1(spec, input)
    || (Array.isArray(initialDocParticipants) && initialDocParticipants.length > 0)
    || (spec.id === 'session.open' && typeof input === 'object' && input !== null
      && 'approvedNewDirectoryCreation' in input && input.approvedNewDirectoryCreation === true);
}

/**
 * Person-class Actions default to Ask for automation callers (agent, MCP, plugin).
 * That default is ordinary user-changeable approval policy, never a floor.
 */
export function canRequestPresentUserApprovalForActionInputV1(
  spec: Pick<ActionSpec, 'id' | 'requiredAuthority' | 'approvalInputCustody'>,
  input?: unknown,
): boolean {
  return spec.id !== REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict
    && !(DECISION_ACTION_IDS as readonly string[]).includes(spec.id)
    && requiresPresentUserExecutionAuthorityForActionInputV1(spec, input);
}
