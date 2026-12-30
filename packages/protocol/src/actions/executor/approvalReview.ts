import { readRecord } from '../../inputs/inputRecords.js';
import { computeActionInputApprovalDigestV1 } from '../decisionAuthority.js';
import { sameStrictJsonValue, StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { ACTION_INVOKE_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import type { ActionExecutorContext } from './types.js';
import { isPresentUserHostInvocation, isStandaloneTerminalCliInvocation, isHomeAdmittedPresentUserHostInvocation, pluginActionInvokeConfirmationMismatchV1, readHomeDeliveredContextV1 } from '../invocationAuthority.js';
import { readExternalActionBindingAuthority } from '../externalActionBindingAuthority.js';
import { isDeploymentActionIdV1 } from '../../deployments/deploymentActionIdsV1.js';
import { isProjectFiniteActionIdV1, TEST_INBOX_CODE_READ_ACTION_ID_V1 } from '../projectActionIdsV1.js';
import { admitDeploymentHomeInputV1 } from './deploymentHomeAdmission.js';
import { getActionSpec } from '../actionSpecs.js';
import type { ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '../externalActionApi.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actionIds.js';
import { projectManagedAgentStartActionInputV1, type ManagedAcquireAgentStartV1 } from '../../machines/managed/agentStartV1.js';
import { SessionSpawnNewMachineActionInputV2Schema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { materializeSessionCreationActionInput } from './sessionSpawn.js';

/** Bind a host's completed Confirm to the captured Account, target and normalized intent. */
export function bindPresentUserActionConfirmationV1(actionId: ActionId, input: unknown, context: ActionExecutorContext,
  reviewDigest?: string, reviewedDeploymentInput?: unknown): ActionExecutorContext {
  // A supplied marker belongs to its original invocation, including legacy default-only markers.
  if (context.presentUserConfirmation || !isPresentUserHostInvocation(context)
    || !context.runtimeAccountId || !context.actionRequestId || !(context.serverIdentityId ?? context.serverId)) return context;
  const target = context.externalActionTarget;
  const parsed = getActionSpec(actionId).inputSchema.safeParse(input);
  const normalizedInput = parsed.success ? parsed.data : input;
  // The executor names the Home before digests; confirmation answers that same admitted intent.
  const home = isDeploymentActionIdV1(actionId) || isProjectFiniteActionIdV1(actionId)
    ? admitDeploymentHomeInputV1(normalizedInput, context, undefined,
      actionId === TEST_INBOX_CODE_READ_ACTION_ID_V1 ? 'projectService' : 'workspace') : null;
  const admittedInput = home && 'input' in home ? home.input : normalizedInput;
  const reviewed = reviewedDeploymentInput === undefined ? undefined : StrictJsonValueSchema.safeParse(reviewedDeploymentInput).data;
  return { ...context, authority: 'present_user', actionCaller: { kind: 'host' }, presentUserConfirmation: {
    actionId, inputDigest: computeActionInputApprovalDigestV1(actionId, admittedInput, context.sessionTargetsV1),
    ...(reviewDigest ? { reviewDigest, ...(reviewed === undefined ? {} : { reviewedDeploymentInput: reviewed }) } : {}),
    requestId: context.actionRequestId,
    accountId: context.runtimeAccountId, serverId: context.serverIdentityId ?? context.serverId!,
    target: target ? target.kind === 'session' ? { kind: 'session', sessionId: target.sessionId }
      : { kind: 'machine', machineId: target.machineId, ...(target.project ? { project: { ...target.project } } : {}) } : null,
  } };
}

/** Both a witnessed Artifact decision and a native Confirm record the same reviewed parent. */
export function recordPresentUserApprovalV1(args: Readonly<{
  actionId: ActionId;
  input: unknown;
  requestId: string;
  artifactId?: string;
  requestSurface?: ActionExecutorContext['surface'];
  decidingAccountId?: string;
  decidedAtMs?: number;
  reviewDigest?: string;
}>): NonNullable<ActionExecutorContext['presentUserApproval']> {
  return {
    ...(args.artifactId ? { artifactId: args.artifactId } : {}),
    actionId: args.actionId, requestId: args.requestId,
    inputDigest: computeActionInputApprovalDigestV1(args.actionId, args.input),
    ...(args.reviewDigest ? { reviewDigest: args.reviewDigest } : {}),
    ...(args.requestSurface ? { requestSurface: args.requestSurface } : {}),
    ...(args.decidingAccountId ? { decidingAccountId: args.decidingAccountId } : {}),
    ...(args.decidedAtMs === undefined ? {} : { decidedAtMs: args.decidedAtMs }),
  };
}

// Confirmation belongs to one invocation. Weak membership retains no completed operation or timer.
const consumedConfirmations = new WeakSet<object>();
// A delivered approval arrives by id. One approval carries out one change, so a second arrival is refused.
const consumedDeliveredApprovals = new Set<string>();

/** Comparison categories only: never include either compared value. */
const currentIntentMismatchFields = ['account', 'binding', 'fingerprint_source', 'version', 'surface', 'child_proof'] as const;
export type CurrentIntentMismatchV1 = Readonly<{
  field: typeof currentIntentMismatchFields[number];
}>;

/** Read the owner's closed diagnostic vocabulary from a public failure envelope. */
export function readCurrentIntentMismatchFieldV1(value: unknown): CurrentIntentMismatchV1['field'] | undefined {
  return currentIntentMismatchFields.find(field => field === value);
}

function confirmationMismatch(actionId: ActionId, input: unknown, context: ActionExecutorContext,
  inputDigest?: string): CurrentIntentMismatchV1 | null {
  const confirmation = context.presentUserConfirmation;
  const binding = context.externalActionExecutionAuthorization?.binding;
  if (!confirmation || consumedConfirmations.has(confirmation) || confirmation.actionId !== actionId) return { field: 'child_proof' };
  if (!context.runtimeAccountId || confirmation.accountId !== context.runtimeAccountId
    || binding && binding.accountId !== context.runtimeAccountId) return { field: 'account' };
  if (context.externalActionCredential || context.rpcSessionAuthorization
    || binding && !((readExternalActionBindingAuthority(binding) === 'present_user'
        || isStandaloneTerminalCliInvocation(context))
      && binding.requestId === context.actionRequestId
      && binding.actionId === actionId && sameStrictJsonValue(binding.target, context.externalActionTarget))
    || !context.actionRequestId || confirmation.requestId !== context.actionRequestId
    || confirmation.serverId !== (context.serverIdentityId ?? context.serverId)
    || !sameStrictJsonValue(confirmation.target ?? null, context.externalActionTarget ?? null)) return { field: 'binding' };
  return confirmation.inputDigest === (inputDigest ?? computeActionInputApprovalDigestV1(actionId, input, context.sessionTargetsV1))
    ? null : { field: 'fingerprint_source' };
}

/** Match a completed confirmation before disclosing its selected data. The executor consumes it. */
export function hasMatchingPresentUserActionConfirmationV1(actionId: ActionId, input: unknown,
  context: ActionExecutorContext): boolean {
  return confirmationMismatch(actionId, input, context) === null;
}

/** Consume the host's completed confirmation for this exact normalized invocation. */
export function admitPresentUserConfirmationV1(actionId: ActionId, input: unknown,
  invocation: ActionExecutorContext): NonNullable<ActionExecutorContext['presentUserApproval']> | null {
  const context = isHomeAdmittedPresentUserHostInvocation(invocation, actionId) ? readHomeDeliveredContextV1(invocation) : invocation;
  // A terminal keeps its automation floor while spending its exact in-flow confirmation.
  if ((!isPresentUserHostInvocation({ ...context, externalActionExecutionAuthorization: undefined })
      && !isStandaloneTerminalCliInvocation(context))
    || context.actionCaller?.kind !== 'host' || confirmationMismatch(actionId, input, context)) return null;
  consumedConfirmations.add(context.presentUserConfirmation!);
  return recordPresentUserApprovalV1({ actionId, input, requestId: context.actionRequestId!,
    requestSurface: context.surface, decidingAccountId: context.runtimeAccountId, decidedAtMs: Date.now() });
}

/** Whether a new computer received the reviewed Start itself: only that computer and the Preset's own files may differ. */
export function isReviewedManagedAgentStartV1(reviewed: ManagedAcquireAgentStartV1, actionInput: unknown,
  binding: ExternalActionExecutionAuthorizationBindingV1,
  continuation: NonNullable<ExternalActionExecutionAuthorizationBindingV1['managedContinuation']>): boolean {
  const received = SessionSpawnNewMachineActionInputV2Schema.safeParse(actionInput);
  if (!received.success) return false;
  const placement = received.data.sessionPlacement;
  const expected = projectManagedAgentStartActionInputV1(reviewed, {
    executionTarget: { serverId: binding.serverIdentityId, machineId: binding.machineId },
    managedCreation: { homeId: binding.serverIdentityId, managedId: continuation.managedId, controller: continuation.controller },
    ...(placement?.kind === 'managed' && placement.projectFiles ? { projectFiles: placement.projectFiles } : {}),
  });
  // A Start whose author named no creation key takes this signed request's own key on either side of the wire.
  const keyed = (start: unknown) => materializeSessionCreationActionInput(SESSION_SPAWN_NEW_ACTION_ID_V1, start, { actionRequestId: binding.requestId });
  return sameStrictJsonValue(keyed(received.data), keyed(expected), { omitUndefinedObjectMembers: true });
}

/**
 * Recognise a Session delivery, or an approved start that goes on at its new computer, as the approved request its
 * host is running. The record holds the one decision; `executing` is its host's single claim.
 */
export function admitDeliveredApprovalV1(actionId: ActionId, input: unknown, context: ActionExecutorContext,
  request: ApprovalRequest | null, isThisHome: (serverId: string) => boolean): NonNullable<ActionExecutorContext['presentUserApproval']> | null {
  if (request?.v !== 2 || request.actionId !== actionId || request.status !== 'executing' || request.requesterConfirmation
    || request.decision?.kind !== 'approve' || request.decision.authority !== 'present_user') return null;
  const { deliveredApprovalArtifactId: artifactId, actionCaller: caller } = context;
  if (!artifactId || consumedDeliveredApprovals.has(artifactId)) return null;
  const origin = request.executionOriginV1;
  if (origin.caller.kind !== 'session' || caller?.kind !== 'session' || origin.caller.sessionId !== caller.sessionId
    || !context.actionRequestId || origin.requestId !== context.actionRequestId
    || !context.runtimeAccountId || origin.accountId !== context.runtimeAccountId
    || !isThisHome(origin.serverIdentityId ?? origin.serverId)) return null;
  const approved = getActionSpec(actionId).inputSchema.safeParse(request.actionArgs);
  if (!approved.success) return null;
  const binding = context.externalActionExecutionAuthorization?.binding;
  const continuation = context.managedContinuationSessionCreationTag ? binding?.managedContinuation : undefined;
  if (binding && continuation) {
    // Home made this computer for the approved request, so the request names its Preset. Everything else has to be equal.
    if (actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || binding.actionId !== actionId || binding.accountId !== origin.accountId
      || binding.requestId !== origin.requestId || continuation.creationRequestId !== origin.requestId
      || !isReviewedManagedAgentStartV1(approved.data as ManagedAcquireAgentStartV1, input, binding, continuation)) return null;
  } else if (!origin.sessionId || origin.sessionId !== context.rpcSessionAuthorization?.sessionId
    || computeActionInputApprovalDigestV1(actionId, approved.data) !== computeActionInputApprovalDigestV1(actionId, input)) return null;
  consumedDeliveredApprovals.add(artifactId);
  return recordPresentUserApprovalV1({ artifactId, actionId, input,
    requestId: origin.requestId, requestSurface: origin.surface, decidingAccountId: request.decision.decidingAccountId ?? origin.accountId,
    decidedAtMs: request.decision.decidedAtMs });
}

/** The target gate consumes only this Account relay's exact already-confirmed wrapper. */
export function admitAccountActionInvokeConfirmationV1(input: unknown, context: ActionExecutorContext,
  pluginInputDigest: string | null): Readonly<{ admitted: true } | { admitted: false; mismatch: CurrentIntentMismatchV1 }> {
  const refused = (mismatch: CurrentIntentMismatchV1) => ({ admitted: false as const, mismatch });
  const binding = context.externalActionExecutionAuthorization?.binding;
  if (!binding || readExternalActionBindingAuthority(binding) !== 'present_user'
    || binding.serverIdentityId !== (context.serverIdentityId ?? context.serverId)) return refused({ field: 'binding' });
  const originMismatch = pluginActionInvokeConfirmationMismatchV1(context);
  const mismatch = context.presentUserConfirmation
    ? originMismatch ? { field: originMismatch }
      : !pluginInputDigest ? { field: 'fingerprint_source' as const }
        : confirmationMismatch(ACTION_INVOKE_ACTION_ID_V1, input, context, pluginInputDigest)
    : { field: 'child_proof' as const };
  if (!mismatch) {
    consumedConfirmations.add(context.presentUserConfirmation!);
    return { admitted: true };
  }
  // The generic host Action executor already consumed and admitted its private proof.
  const review = context.presentUserApproval;
  if (typeof readRecord(input).expectedContributorOccurrenceId !== 'string'
    || !isHomeAdmittedPresentUserHostInvocation(context, ACTION_INVOKE_ACTION_ID_V1)
    || !review || consumedConfirmations.has(review) || review.actionId !== ACTION_INVOKE_ACTION_ID_V1) return refused(mismatch);
  if (review.requestId !== context.actionRequestId) return refused({ field: 'binding' });
  if (review.decidingAccountId !== context.runtimeAccountId) return refused({ field: 'account' });
  if (review.inputDigest !== computeActionInputApprovalDigestV1(ACTION_INVOKE_ACTION_ID_V1, input)) return refused({ field: 'fingerprint_source' });
  consumedConfirmations.add(review);
  return { admitted: true };
}
