import { isPreparedHostedDeploymentActionV1 } from '../deployments/deploymentDeployIntentV1.js';
import { hasManagedInventoryDeleteTargetV1, MANAGED_DELETE_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { DECISION_ACTION_IDS } from './actionIds.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from './actionIdsReviewHumanV1.js';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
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

/**
 * Person-class Actions: scoped external credentials (API tokens, embeds) never
 * run them, and automation callers default to Ask. A host caller whose Ask the
 * user waived runs them like any other Action.
 */
export function hasWorkflowTriggerArmingInputV1(actionId: string, input: unknown): boolean {
  if (actionId !== WORKFLOW_TRIGGER_ADD_ACTION_ID && actionId !== WORKFLOW_TRIGGER_UPDATE_ACTION_ID) return false;
  const { armingCustody, termsAcceptance, observationOnly, patch } = readRecord(input);
  return armingCustody !== undefined || termsAcceptance !== undefined
    || readRecord(actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID ? observationOnly : patch).brokerDelivery !== undefined;
}

export function isPrivateSearchConsoleEnrollmentInputV1(actionId: string, input: unknown): boolean {
  const request = readRecord(input);
  const target = actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID ? request.cloudGrowth
    : actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID ? readRecord(request.patch).cloudGrowth
    : undefined;
  const growth = readRecord(target);
  return growth.jobKind === 'gsc_sync' && growth.secret === undefined;
}

type InputClause = (spec: Pick<ActionSpec, 'id' | 'requiredAuthority'>, input: unknown) => boolean;

/**
 * The inputs that make an Action person-only, one entry per Action. The predicate below runs this table, and lists that
 * have no input read its keys, so a clause added here is both enforced and said ("some uses must be done in Happier").
 */
const PRESENT_USER_INPUT_CLAUSES: Readonly<Record<string, InputClause>> = {
  [MANAGED_DELETE_ACTION_ID_V1]: (_spec, input) => hasManagedInventoryDeleteTargetV1(input),
  [DEPLOYMENT_DEPLOY_ACTION_ID_V1]: (spec, input) => isPreparedHostedDeploymentActionV1(spec.id, input),
  [DEPLOYMENT_ROLLBACK_ACTION_ID_V1]: (spec, input) => isPreparedHostedDeploymentActionV1(spec.id, input),
  'projects.prepare': (spec, input) => isProjectSetupTrustRequestV1(spec.id, input),
  [WORKFLOW_TRIGGER_ADD_ACTION_ID]: (spec, input) => hasWorkflowTriggerArmingInputV1(spec.id, input) || isPrivateSearchConsoleEnrollmentInputV1(spec.id, input),
  [WORKFLOW_TRIGGER_UPDATE_ACTION_ID]: (spec, input) => isLegacyWorkflowConversionInputV1(spec, input) || hasWorkflowTriggerArmingInputV1(spec.id, input) || isPrivateSearchConsoleEnrollmentInputV1(spec.id, input),
  [DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1]: (_spec, input) => readRecord(input).termsAcceptance !== undefined,
  'session.message.send': (spec, input) => isSessionMessageHumanReturnInputV1(spec, input),
  'doc.comment.reply': (_spec, input) => {
    const participants = readRecord(input).participants;
    return Array.isArray(participants) && participants.length > 0;
  },
  'session.open': (_spec, input) => typeof input === 'object' && input !== null
    && 'approvedNewDirectoryCreation' in input && input.approvedNewDirectoryCreation === true,
};

/** The Actions some input makes person-only: the table's keys. */
export const PRESENT_USER_FOR_SOME_INPUTS_ACTION_IDS_V1: readonly string[] = Object.freeze(Object.keys(PRESENT_USER_INPUT_CLAUSES));

export function mayRequirePresentUserForSomeInputsV1(spec: Pick<ActionSpec, 'id' | 'requiredAuthority'>): boolean {
  return Object.hasOwn(PRESENT_USER_INPUT_CLAUSES, spec.id) && !requiresPresentUserExecutionAuthorityForActionInputV1(spec, undefined);
}

export function requiresPresentUserExecutionAuthorityForActionInputV1(
  spec: Pick<ActionSpec, 'id' | 'requiredAuthority'>,
  input?: unknown,
): boolean {
  return spec.requiredAuthority === 'present_user'
    || isPublicLinkCreationActionV1(spec.id)
    || (Object.hasOwn(PRESENT_USER_INPUT_CLAUSES, spec.id) && PRESENT_USER_INPUT_CLAUSES[spec.id]!(spec, input));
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
