import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { randomBytes } from 'node:crypto';

import { APPROVAL_NOT_SUPPORTED_REASONS_V1, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createWorkflowActionApprovalSigningInputV1, digestWorkflowActionApprovalInputV1, WorkflowActionApprovalFactsV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import type { AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import type { ActionExecuteFailure, ActionExecutorContext, ActionPrepareResult, TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { describeUnavailableWorkflowTeamModelV1, readWorkflowStepTeamModelV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { doesRestrictedWorkflowStepNeedRequesterAccountV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import type { WorkflowTeamModelSelectionV1 } from '@happier-dev/protocol/sessions/creation/enrolledWorkflowRunStepV1';
import { isPressedMachineSetupStepV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ActionIdSchema, isReviewRecordStepActionIdV1, isScmActionIdV1, REVIEW_SETTLE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveArmedActionKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';

import { mintExternalActionExecutionAuthorization } from '@/api/externalActionAuthorizationHttp';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { matchesRestrictedPressedWorkflowRunV1 } from '@happier-dev/protocol/auth/authToken';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import type { ExecutionRunTeamModelReads } from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readRestrictedSessionHttpAuthority } from '@/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { createScopedSessionTeamModelReads } from '@/daemon/spawn/scopedSessionHomeCalls';
import type { StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

import type { WorkflowActionStepReview } from './coordinator';
import { signAsThisComputer } from './heldWorkflowSessionStart';

const failed = (errorCode: string, failureCause?: ActionExecuteFailure['failureCause']): ActionExecuteFailure => (
  { ok: false, errorCode, error: errorCode, effectAttempted: false, ...(failureCause ? { failureCause } : {}) });

/** What this computer's worker holds for the one Run it was made for: who acts here, and whether that still holds. */
export type PressedWorkflowRunAdmission = Readonly<{
  runId: string;
  accountCurrentness: AutomationAccountCurrentnessWitnessV1;
  recipientFingerprint?: string;
  /** Home's accepted start, projected for the named Review's record. */
  reviewAuthorization?: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;
}>;
export type EnrolledRunAdmission = Required<Pick<ActionExecutorContext, 'machineAdmission' | 'verifyMachineAdmissionCurrent'>> &
  Readonly<{ pressed?: PressedWorkflowRunAdmission }>;

/**
 * Another built-in Action of the one Run this cold computer was enrolled for. Its own sign-in does nothing for the
 * person, so the Home signs each such step: only for this Run, and only for an Action the person's saved start holds.
 * It asks once the step is recorded. Null for every other computer, where the Run's own sign-in does its Actions.
 */
export async function prepareEnrolledRunAction(deps: Readonly<{
  credentials: StoredCredentials;
  runId: string;
  serverId: string;
  serverIdentityId?: string;
  serverHttpBaseUrl: string;
  machineId: string;
  admission?: EnrolledRunAdmission;
  /** Whether the definition this computer opened for the Run has this Action as the step with this name. */
  isAcceptedStep: (creationKey: string, actionId: ActionId) => boolean | Promise<boolean>;
  /** The ordinary Action host, with the choices from the saved start. */
  prepare: (...args: [context: ActionExecutorContext, options?: { resolveWorkflowApproval: true }]) => Promise<ActionPrepareResult>;
  /** Session creation already mints its own child authority for the prepared launch. */
  prepareScopedSessionStart?: (context: ActionExecutorContext) => ActionPrepareResult | null;
}>, rawActionId: string, input: unknown, context: ActionExecutorContext,
review?: WorkflowActionStepReview): Promise<ActionPrepareResult | null> {
  const scope = readRestrictedMachineCredentialScope(deps.credentials.token);
  const actionId = ActionIdSchema.safeParse(rawActionId).data;
  const pressed = deps.admission?.pressed;
  if ((!scope && !pressed) || !actionId) return null;
  const { actionKeySeed, actionChoices } = deps.credentials.heldWorkflowRun?.birth.launchFacts ?? deps.credentials.pressedWorkflowRun?.launchFacts ?? {};
  const reviewAuthorization = pressed?.reviewAuthorization;
  const namedReviewId = reviewAuthorization?.binding.workflowStartRuns?.reviewId;
  const reviewer = namedReviewId !== undefined && actionId === REVIEW_START_ACTION_ID_V1
    ? ReviewStartInputSchema.safeParse(input).data : undefined;
  const admittedReviewer = namedReviewId !== undefined && reviewer?.reviewRoundSettlement === 'workflow'
    && reviewer.reviewReviewerId !== undefined && reviewer.reviewRound?.reviewId === namedReviewId;
  // The Review Workflow already brought this round's reviewer and its sign-in.
  if (pressed && !admittedReviewer && doesRestrictedWorkflowStepNeedRequesterAccountV1({ actionId, input, machineId: deps.machineId,
    machineRole: deps.admission?.machineAdmission.role, target: context.externalActionTarget })) {
    return { kind: 'settled', result: failed('requester_account_material_unavailable') };
  }
  if (!pressed && (!actionKeySeed || !actionChoices)) return { kind: 'settled', result: failed('automation_rearm_required') };
  const plain = pressed?.accountCurrentness.mode === 'plain';
  const pin = deps.credentials.heldWorkflowRun?.stepApprovalAccountMlDsa65Pk;
  const invoke: Extract<ActionPrepareResult, { kind: 'ready' }>['invocation']['run'] = async () => {
    const recordId = context.workflowSessionInput?.purpose === 'invocation' ? context.workflowSessionInput.invocationRecordId : undefined;
    if (pressed && (!recordId || !await deps.isAcceptedStep(`workflow:${deps.runId}:${recordId}`, actionId))) {
      return failed('credential_scope_denied');
    }
    const session = deps.prepareScopedSessionStart?.(context);
    if (session) return session.kind === 'ready' ? await session.invocation.run() : session.result;
    // Home's admitted start covers settlement in its named Review after the invocation is recorded.
    const signed = actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1 && reviewAuthorization
      ? { ...context, externalActionExecutionAuthorization: reviewAuthorization }
      : await signEnrolledRunAction(deps, scope, actionId, actionKeySeed, input, context);
    if ('ok' in signed) return signed;
    const prepared = await deps.prepare(signed);
    return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
  };
  // The confidential question is the only confirmation. The admitted invocation opens it after it is recorded.
  if (actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1) return { kind: 'ready', invocation: { run: invoke } };
  const prepareWithReview = reviewAuthorization && (admittedReviewer || isReviewRecordStepActionIdV1(actionId));
  const approval = await prepareWorkflowRunActionApproval({
    runId: deps.runId, actionId, input, context, review, plain, pin, pressed: Boolean(pressed),
    // Preparation can read the Review before Home issues the recorded invocation's own step proof.
    prepareAction: prepareWithReview ? (preparation, options) => deps.prepare({
      ...preparation, externalActionExecutionAuthorization: reviewAuthorization,
    }, options) : deps.prepare,
  });
  if (approval.kind === 'settled') return approval;
  context = approval.context;
  return { kind: 'ready', invocation: { run: invoke } };
}

export async function prepareWorkflowRunActionApproval({
  runId, actionId, input, context, review, plain, pin, pressed, prepareAction,
}: Readonly<{
  runId: string;
  actionId: ActionId;
  input: unknown;
  context: ActionExecutorContext;
  review?: WorkflowActionStepReview;
  plain: boolean;
  pin?: string;
  pressed: boolean;
  prepareAction: Parameters<typeof prepareEnrolledRunAction>[0]['prepare'];
}>): Promise<Extract<ActionPrepareResult, { kind: 'settled' }> | { kind: 'ready'; context: ActionExecutorContext }> {
  const approvalFacts = review && (pressed || pin) ? WorkflowActionApprovalFactsV1Schema.safeParse({
    actionId, input, actionRecordId: review.actionRecordId,
  }).data : undefined;
  const question = plain || pin ? approvalFacts : undefined;
  let answer = question && review ? await review.read() : undefined;
  if (!answer) {
    const prepare = () => prepareAction(context, approvalFacts ? { resolveWorkflowApproval: true } : undefined);
    const chosen = review ? await review.trackPreparation(prepare) : await prepare();
    if (chosen.kind === 'settled') {
      const cause = chosen.result.ok ? undefined : chosen.result.failureCause;
      const reason = cause && 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined;
      if (!question || !review || chosen.result.ok || chosen.result.errorCode !== 'approvals_not_supported'
        || (reason !== APPROVAL_NOT_SUPPORTED_REASONS_V1.requestCreationUnavailable
          && reason !== APPROVAL_NOT_SUPPORTED_REASONS_V1.requesterSignInRequired)) return chosen;
      answer = await review.ask(question);
    }
  }
  if (answer && question) {
    const facts = WorkflowActionApprovalFactsV1Schema.safeParse(answer.result).data;
    const inputDigest = digestWorkflowActionApprovalInputV1(question.input);
    const approved = facts?.answer;
    let valid = false;
    if (facts && answer.lifecycle === 'completed' && answer.contentRevision && approved?.decision === 'allow'
      && facts.actionRecordId === question.actionRecordId && facts.actionId === actionId
      && BigInt(approved.revision) + 1n === BigInt(answer.contentRevision)
      && digestWorkflowActionApprovalInputV1(facts.input) === inputDigest) {
      // Home authenticated the requester when recording a Plain answer. An encrypted answer also proves the requester’s key.
      valid = plain;
      if (!plain && pin && approved.signature) {
        try {
          valid = await verifyAccountMlDsa65(createWorkflowActionApprovalSigningInputV1({
            runId, recordId: answer.recordId, actionId, inputDigest,
            revision: approved.revision, decision: approved.decision,
          }), decodeBase64(approved.signature, 'base64url'), decodeBase64(pin, 'base64url'));
        } catch {
          valid = false;
        }
      }
    }
    if (!valid) return { kind: 'settled', result: failed('approval_rejected') };
    // Keep the signed answer tied to the recorded input. The executor matches the review against its parsed input.
    const parsedInput = getActionSpec(actionId).inputSchema.safeParse(question.input);
    const reviewInput = parsedInput.success ? projectNativeJsonValueForTransport(parsedInput.data) : question.input;
    const admitted = await invokeHostReviewedChildV1({
      parent: { actionId: 'workflow.run.invocations.complete_review', personDecision: true,
        input: { runId, invocation: { recordId: answer.recordId } } },
      child: { action: actionId, role: question.actionRecordId, input: reviewInput },
      context, invocationServices: context.invocationServices, reviewAdmitted: true,
      execute: async (_input, reviewedContext) => ({
        kind: 'ready' as const, context: { ...reviewedContext, bypassApprovals: true },
      }),
    });
    return 'ok' in admitted ? { kind: 'settled', result: admitted } : admitted;
  }
  return { kind: 'ready', context };
}

type EnrolledRunActionSigning = Pick<Parameters<typeof prepareEnrolledRunAction>[0],
  'credentials' | 'runId' | 'serverId' | 'serverIdentityId' | 'serverHttpBaseUrl' | 'machineId' | 'admission'>
  & Partial<Pick<Parameters<typeof prepareEnrolledRunAction>[0], 'isAcceptedStep'>>;

/**
 * The confirmed Team model of an Agent step that runs without a Session of its own. The Home signs the step exactly as
 * it signs the start of a step's Session, and confirms the model there. The Team's offer and the broker open then use
 * that signature, so the Home decides on each of them what it decides for that Session.
 */
export async function openPressedStepTeamModelReads(deps: Omit<EnrolledRunActionSigning, 'isAcceptedStep'>,
  selection: TeamCredentialProviderModelSelectionV1, context: ActionExecutorContext): Promise<ExecutionRunTeamModelReads> {
  const unavailable = failed('team_credential_provider_binding_unavailable');
  const { credentials } = deps;
  const lent = readWorkflowStepTeamModelV1(selection,
    credentials.pressedWorkflowRun?.signIns ?? credentials.heldWorkflowRun?.birth.signIns);
  const recordId = context.workflowSessionInput?.purpose === 'invocation' ? context.workflowSessionInput.invocationRecordId : undefined;
  const signed = lent && deps.admission?.pressed
    ? await signEnrolledRunAction(deps, readRestrictedMachineCredentialScope(credentials.token), SESSION_SPAWN_NEW_ACTION_ID_V1,
      undefined, { creationKey: `workflow:${deps.runId}:${recordId}` }, context, lent.model) : unavailable;
  const authorization = 'ok' in signed ? undefined : signed.externalActionExecutionAuthorization;
  const authority = authorization && readRestrictedSessionHttpAuthority(authorization, credentials.token);
  if (authority) return { ...createScopedSessionTeamModelReads({ authority, token: credentials.token }),
    ...(lent?.payload ? { lentDirectMaterial: lent.payload } : {}) };
  // The Home names no reason when it no longer confirms this model for the step.
  const refusal = 'ok' in signed && signed.errorCode !== 'credential_scope_denied' && signed.errorCode !== 'invalid_envelope' ? signed : unavailable;
  throw createActionExecuteFailureError(refusal.errorCode === unavailable.errorCode
    ? { ...refusal, error: describeUnavailableWorkflowTeamModelV1(selection.modelId) } : refusal);
}

async function signEnrolledRunAction(deps: EnrolledRunActionSigning,
  scope: ReturnType<typeof readRestrictedMachineCredentialScope>, actionId: ActionId, actionKeySeed: string | undefined, input: unknown,
  context: ActionExecutorContext, teamModel?: WorkflowTeamModelSelectionV1,
): Promise<ActionExecutorContext | ActionExecuteFailure> {
  const { credentials: { token, heldWorkflowRun }, runId, serverIdentityId, serverHttpBaseUrl, machineId } = deps;
  const pressed = deps.admission?.pressed;
  const accountId = pressed ? deps.admission?.machineAdmission.actorAccountId : readAccountIdFromToken(token);
  const scopeMatches = pressed ? (!scope || matchesRestrictedPressedWorkflowRunV1(scope, runId))
    && pressed.runId === runId && deps.admission?.machineAdmission.custodianAccountId === readAccountIdFromToken(token)
    && deps.admission?.machineAdmission.machineId === machineId
    : scope?.managedEnrollment?.requestId === runId && heldWorkflowRun?.runId === runId && Boolean(actionKeySeed);
  const recordId = context.workflowSessionInput?.purpose === 'invocation' ? context.workflowSessionInput.invocationRecordId : undefined;
  const requestId = `workflow:${runId}:${recordId}`;
  if (!accountId || !scopeMatches || !serverIdentityId || !recordId
    || (!pressed && !await deps.isAcceptedStep?.(requestId, actionId))) return failed('credential_scope_denied');
  const target = { kind: 'machine' as const, machineId };
  const seed = !pressed && actionKeySeed ? decodeBase64(actionKeySeed) : undefined;
  const armedActionKey = seed ? deriveArmedActionKeyV1(seed, actionId) : undefined;
  try {
    const envelope = pressed?.accountCurrentness.mode === 'plain'
      ? ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target, input })
      : sealExternalActionRequestV2({
      binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId, target },
      // Only this computer runs it, from the input it holds. The Home signs these exact bytes and opens nothing.
      material: { type: 'dataKey', machineKey: randomBytes(32) }, writePolicy: 'invocation', input,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: length => new Uint8Array(randomBytes(length)),
    });
    const { signal } = context;
    const minted = await mintExternalActionExecutionAuthorization({ actionId, envelope, machineId, serverHttpBaseUrl,
      enrolledWorkflowRunStep: { runId, creationKey: requestId, ...(teamModel ? { teamModel } : {}) },
      ...(teamModel && pressed?.accountCurrentness.mode === 'e2ee' ? { restrictedSpawnBeforeActionSelection: [] } : {}),
      ...(armedActionKey ? { armedActionKey: encodeBase64(armedActionKey, 'base64url') } : {}),
      signRequest: signAsThisComputer(token), ...(signal ? { signal } : {}) });
    if (!minted.ok) return failed(minted.failureCause?.errorCode === 'automation_rearm_required' ? 'automation_rearm_required' : minted.code, minted.failureCause);
    const { installationRecipient: _installationRecipient, ...authorized } = minted.authorization;
    const { binding } = authorized;
    const installation = await readOrCreateInstallationIdentity();
    if (binding.actionId !== actionId || binding.requestId !== requestId || binding.accountId !== accountId
      || binding.enrolledWorkflowRunStep?.runId !== runId || binding.machineId !== machineId
      || (teamModel && !sameStrictJsonValue(teamModel, binding.enrolledWorkflowRunStep.teamModel, { omitUndefinedObjectMembers: true }))
      || (pressed && (binding.enrolledWorkflowRunStep.pressed !== true || binding.accountEncryptionMode !== pressed.accountCurrentness.mode
        || binding.custodianAccountId !== deps.admission?.machineAdmission.custodianAccountId
        || binding.installationId !== deps.admission?.machineAdmission.installationId || binding.sealsRequesterSignIn))) {
      return failed('credential_scope_denied');
    }
    // Command, SCM and Setup effects use this computer's admission for their exact signed step.
    const admission = actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 || actionId === 'machines.command.run' || isPressedMachineSetupStepV1(binding) || isScmActionIdV1(actionId) ? deps.admission : undefined;
    if (admission && (admission.machineAdmission.actorAccountId !== binding.accountId
      || admission.machineAdmission.machineId !== binding.machineId)) return failed('credential_scope_denied');
    const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: authorized, serverId: deps.serverId,
      serverIdentityId, serverHttpBaseUrl, target, installationId: installation.installationId, privateKey: installation.privateKey,
      ...(pressed ? { isCurrent: deps.admission?.verifyMachineAdmissionCurrent } : {}),
      // The Agent process that opens the model can outlive this step's own signal; the Run's currentness still ends it.
      rootAdmitted: true, ...(signal && !teamModel ? { signal } : {}) });
    // The signed target names only this computer. The step's folder is the one this computer read from the Run it opened,
    // so it is always written here, over anything that came with the context, and never taken from the Home's answer.
    const accepted = context.externalActionTarget;
    return authorization ? { ...context, ...admission, externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      workflowStartProject: accepted?.kind === 'machine' ? accepted.project : undefined }
      : failed('credential_scope_denied');
  } finally {
    seed?.fill(0);
    armedActionKey?.fill(0);
  }
}
