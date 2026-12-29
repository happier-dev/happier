import { createHostReviewedChildPortV1, invokeHostAdmittedSignedReviewedChildV1, type HostReviewedParentV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { isReviewedMachineSetupCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ActionExecuteResult, HostReviewedChildrenPlanV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/socketRpc';
import { ManagedAcquireInputV1Schema, isManagedPresetAcquireInputV1, readReviewedManagedEnrollmentIdentityV1, resolveManagedAcquireReviewV1, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1, MANAGED_ENROLLMENT_POLICY_CHILD_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_AGENT_ISOLATION_PREVIEW_ACTION_ID_V1, MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machine/agentIsolationActionIdsV1';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import { MachineAgentIsolationSetInputV1Schema } from '@happier-dev/protocol/machines/agentIsolationV1';
import { MachineAdminAccessSetInputV1Schema } from '@happier-dev/protocol/actions/specs/machine/adminAccess';
import { matchesManagedMachineEnrollmentAdminAccessV1, matchesManagedMachineEnrollmentAgentIsolationV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { isManagedMachineEnrollmentStepWithoutAccessV1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { normalizeStrictJsonValue, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readProjectServiceMoveChildMachineV1 } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import { readManagedAcquireSessionStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { isReviewedManagedAgentStartV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { readManagedWorkflowProjectFilesPlacementV1, sessionProjectFilesOpenChildrenV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { prepareWorkflowRunRepository, readDirectWorkflowPoolRepository } from '@/daemon/workflows/workflowRunRepository';

/** Restore signed native child consent through the single reviewed-child issuer. */
export async function invokeAdmittedReviewedChild(input: Readonly<{
  parent?: HostReviewedParentV1;
  /** The parent's original Account holder, opened by ordinary requester custody. */
  requesterOwnedReview: boolean;
  actionId: ActionId;
  actionInput: unknown;
  context: ActionExecutorContext;
  receivingAdmission?: SocketRpcMachineAdmissionContextV1;
  execute(value: unknown, context: ActionExecutorContext): Promise<ActionExecuteResult>;
  executeChild?(actionId: ActionId, value: unknown, context: ActionExecutorContext): Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult | null> {
  const { parent, context } = input;
  const binding = context.externalActionExecutionAuthorization?.binding;
  const verified = readRetainedVerifiedExternalActionRequester(context.externalActionExecutionAuthorization);
  const signedChild = binding?.workflowActionOrigin?.reviewedChild;
  // Ingress already verified this exact leaf and its original captured grant.
  // Restore only its child purpose; it supplies no parent/root consent authority.
  if (verified && binding && signedChild && isReviewedMachineSetupCodecV1(binding)
    && binding.admittedMachineRole === 'manage' && input.actionId === binding.actionId
    && binding.accountId === context.runtimeAccountId && binding.requestId === context.actionRequestId
    && binding.workflowActionOrigin?.requestId === binding.requestId
    && binding.machineId === context.defaultSessionMachineId
    && binding.serverIdentityId === context.serverIdentityId
    && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
    && sameStrictJsonValue(binding.target, context.externalActionTarget)
    && signedChild.inputDigest === computeActionInputApprovalDigestV1(input.actionId, input.actionInput)
    && (!input.receivingAdmission || input.receivingAdmission.actorAccountId === binding.accountId
      && input.receivingAdmission.custodianAccountId === binding.custodianAccountId
      && input.receivingAdmission.machineId === binding.machineId
      && input.receivingAdmission.installationId === binding.installationId
      && input.receivingAdmission.role === binding.admittedMachineRole)) {
    return invokeHostAdmittedSignedReviewedChildV1({ context,
      child: { ...signedChild, input: normalizeStrictJsonValue(input.actionInput) },
      ...(input.receivingAdmission ? { receivingAdmission: input.receivingAdmission } : {}),
      execute: input.execute });
  }
  // A computer its Home created has no controller to carry the review. Creating it was the consent: Home admitted
  // this exact setup or Agent isolation of that creation to the computer's own sign-in, and to no other terminal.
  if (verified && binding && 'authentication' in binding && binding.authentication.kind === 'terminal'
    && binding.managedContinuation && !binding.managedContinuation.controller
    && (input.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 || input.actionId === MACHINE_AGENT_ISOLATION_PREVIEW_ACTION_ID_V1
      || input.actionId === MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1)
    && binding.actionId === input.actionId) {
    return invokeHostAdmittedSignedReviewedChildV1({ context,
      child: { actionId: input.actionId, role: input.actionId, input: normalizeStrictJsonValue(input.actionInput),
        inputDigest: computeActionInputApprovalDigestV1(input.actionId, input.actionInput) },
      ...(input.receivingAdmission ? { receivingAdmission: input.receivingAdmission } : {}),
      execute: input.execute });
  }
  if (parent?.actionId === 'projects.service.relocate') return invokeMoveReviewedChild(input, parent);
  const continuation = binding?.managedContinuation;
  if (parent?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1) {
    if (!verified || !binding || input.actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 || binding.actionId !== input.actionId)
      return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
    const original = WorkflowRunStartRequestV1Schema.safeParse(parent.input);
    const child = WorkflowRunStartRequestV1Schema.safeParse(input.actionInput);
    if (!original.success || original.data.managedCreation || original.data.managedProjectFiles || !child.success)
      return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
    // The requester's own review can carry the unchanged root Start as its
    // parent. Leave that Start with ordinary Workflow admission.
    if (!continuation && input.requesterOwnedReview && sameStrictJsonValue(original.data, child.data)) {
      return invokeDirectWorkflowPoolStart(input);
    }
    if (!continuation?.controller || original.data.runId !== continuation.creationRequestId
      || !readRequesterAccountActionContext(context.externalActionExecutionAuthorization))
      return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
    const expected = { ...original.data, managedCreation: { homeId: binding.serverIdentityId,
      managedId: continuation.managedId, controller: continuation.controller },
      ...(child.data.managedProjectFiles ? { managedProjectFiles: child.data.managedProjectFiles } : {}) };
    if (!sameStrictJsonValue(child.data, expected)) return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
    const placement = readManagedWorkflowProjectFilesPlacementV1(binding);
    // The opened installation codec and Home's admitted creation bind the
    // original Run to this exact enrolled continuation, including its input.
    return invokeReviewedChild({ input: { ...input, execute: async (value, issued) => {
      if (!placement) return input.execute(value, issued);
      let preparationFailure: ActionExecuteFailure | undefined;
      const result = await input.execute(value, { ...issued, prepareManagedWorkflowStartProject: async () => {
        const prepared = await prepareManagedWorkflowProject({ input, issued, binding,
          authored: placement, managedId: continuation.managedId, child: child.data });
        if (!prepared.ok) {
          preparationFailure = prepared;
          throw createActionExecuteFailureError(prepared);
        }
        return prepared;
      } });
      // The Workflow failure vocabulary is closed. Return the Project Open owner's exact refusal.
      return preparationFailure ?? result;
    } }, parent, parentInput: original.data,
      children: [{ action: WORKFLOW_RUN_START_ACTION_ID_V1, role: WORKFLOW_RUN_START_ACTION_ID_V1,
        input: normalizeStrictJsonValue(expected) }], role: WORKFLOW_RUN_START_ACTION_ID_V1 });
  }
  if (!parent) return invokeDirectWorkflowPoolStart(input);
  if (parent.actionId !== 'machines.managed.acquire' || !binding || !continuation) return null;
  const acquired = ManagedAcquireInputV1Schema.safeParse(parent.input);
  if (!acquired.success) return null;
  const controller = resolveManagedAcquireReviewV1(acquired.data).controller;
  // A preset acquire may omit its controller; Home's admitted continuation then names it.
  // A controllerless browser/Account-owned acquire has no controller in either input or continuation
  // and must carry its own requester-owned review.
  if (acquired.data.selection.homeId !== binding.serverIdentityId
    || (!continuation.controller && (!input.requesterOwnedReview || controller !== undefined))
    || (continuation.controller !== undefined && controller !== undefined && !sameStrictJsonValue(controller, continuation.controller))) return null;
  if (!readRequesterAccountActionContext(context.externalActionExecutionAuthorization)) return null;
  // The person reviewed one Start inside this creation. Any other Start keeps its own ordinary review.
  const sessionStart = readManagedAcquireSessionStartV1(acquired.data.agentStart);
  if (input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && !(sessionStart
    && isReviewedManagedAgentStartV1(sessionStart, input.actionInput, binding, continuation))) return null;
  // Home admitted this creation's exact controller and guest; the opened codec
  // binds their signed continuation and original requester. Controller custody
  // may belong to a Team while the enrolled guest belongs to that requester.
  const { loadActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
  const acquireSpec = await loadActionSpecAsync('machines.managed.acquire')
    ?? (await import('@happier-dev/protocol/actions/actionSpecs')).getActionSpec('machines.managed.acquire');
  const declaration = acquireSpec.hostReviewedChildren;
  const declared = typeof declaration === 'function' ? declaration(acquired.data) : declaration ?? [];
  // A preset's enrollment policy and Setup are private: only its keyholder
  // controller opens them, so the public declaration omits those children.
  // Home admits the controller's policy or Setup child without opening the
  // preset; that signed child binding is the admitted fact restored here,
  // never a guest-side decision.
  const presetPrivateChildren: readonly ActionId[] = [
    ...MANAGED_ENROLLMENT_POLICY_CHILD_ACTION_IDS_V1,
    MACHINE_SETUP_PLAN_ACTION_ID_V1,
    MACHINE_SETUP_APPLY_ACTION_ID_V1,
  ];
  const presetPrivateChild = isManagedPresetAcquireInputV1(acquired.data)
    ? presetPrivateChildren.find(actionId => actionId === binding.actionId)
    : undefined;
  const children = presetPrivateChild && !declared.some(child => child.action === presetPrivateChild)
    ? [...declared, { action: presetPrivateChild, role: presetPrivateChild }] : declared;
  return invokeReviewedChild({ input, parent, parentInput: acquired.data, children, role: input.actionId,
    ...(isAnsweredByCreation(acquired.data, parent, input) ? { personDecision: true } : {}) });
}

/**
 * The person said yes to this creation with this access choice, or the step gives nobody access. A step with another
 * choice, or one the request couldn't show, asks for itself.
 */
function isAnsweredByCreation(reviewed: ManagedAcquireInputV1, parent: HostReviewedParentV1,
  { actionId, actionInput, context }: Pick<Parameters<typeof invokeAdmittedReviewedChild>[0], 'actionId' | 'actionInput' | 'context'>): boolean {
  const enrollmentIdentity = readReviewedManagedEnrollmentIdentityV1(reviewed);
  if (!parent.personDecision && !isManagedMachineEnrollmentStepWithoutAccessV1(actionId, enrollmentIdentity)) return false;
  const target = { homeId: reviewed.selection.homeId, machineId: context.defaultSessionMachineId ?? '', enrollmentIdentity };
  if (actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1) {
    const request = MachineAdminAccessSetInputV1Schema.safeParse(actionInput);
    return request.success && matchesManagedMachineEnrollmentAdminAccessV1(target, request.data);
  }
  if (actionId === MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1) {
    const request = MachineAgentIsolationSetInputV1Schema.safeParse(actionInput);
    return request.success && matchesManagedMachineEnrollmentAgentIsolationV1(target, request.data);
  }
  return false;
}

/** Pass the signed root's repository to Workspace admission with the original requester's child port. */
async function invokeDirectWorkflowPoolStart(input: Parameters<typeof invokeAdmittedReviewedChild>[0]): Promise<ActionExecuteResult | null> {
  const { context, executeChild } = input;
  if (input.actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 || !executeChild) return null;
  const authorization = context.externalActionExecutionAuthorization;
  const repository = readDirectWorkflowPoolRepository(authorization?.binding);
  if (!repository || !readRetainedVerifiedExternalActionRequester(authorization)) return null;
  const start = WorkflowRunStartRequestV1Schema.safeParse(input.actionInput);
  if (!start.success || start.data.managedCreation || start.data.managedProjectFiles) return null;
  const children = sessionProjectFilesOpenChildrenV1(repository);
  const port = createHostReviewedChildPortV1({ actionId: input.actionId, input: input.actionInput,
    context, plan: { children }, reviewAdmitted: true,
    ...(input.receivingAdmission ? { receivingAdmission: input.receivingAdmission } : {}),
    policies: children.map(child => ({ action: child.action, role: child.role, surface: context.surface ?? 'cli' })),
    execute: (value, caller, actionId) => executeChild(actionId, value, caller) });
  let preparationFailure: ActionExecuteFailure | undefined;
  const result = await input.execute(input.actionInput, { ...context, prepareWorkflowStartRepository: async () => {
    const prepared = await prepareWorkflowRunRepository({ ...repository, runId: start.data.runId,
      invokeReviewedChild: port.invoke, signal: context.signal });
    if (!prepared.ok) {
      preparationFailure = prepared;
      throw createActionExecuteFailureError(prepared);
    }
    return prepared.directory;
  } });
  return preparationFailure ?? result;
}

/** Prepare only the enrolled Workflow's captured source before its ordinary workspace admission. */
async function prepareManagedWorkflowProject({ input, issued, binding, authored, managedId, child }: Readonly<{
  input: Parameters<typeof invokeAdmittedReviewedChild>[0];
  issued: ActionExecutorContext;
  binding: ExternalActionExecutionAuthorizationBindingV1;
  authored: NonNullable<ReturnType<typeof readManagedWorkflowProjectFilesPlacementV1>>;
  managedId: string;
  child: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>;
}>) {
  const executeChild = input.executeChild;
  if (!executeChild) {
    return { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  }
  const executionTarget = { serverId: binding.serverIdentityId, machineId: binding.machineId };
  const placement = { kind: 'managed' as const, projectFiles: authored.projectFiles ?? child.managedProjectFiles,
    projectFilesSource: authored.projectFilesSource };
  const children = sessionProjectFilesOpenChildrenV1({ sessionPlacement: placement, executionTarget });
  const port = createHostReviewedChildPortV1({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: child,
    context: issued, plan: { children }, reviewAdmitted: true,
    ...(input.receivingAdmission ? { receivingAdmission: input.receivingAdmission } : {}),
    policies: children.map(child => ({ action: child.action, role: child.role, surface: issued.surface ?? 'cli' })),
    execute: (value, context, actionId) => executeChild(actionId, value, context) });
  const [{ createManagedSessionDirectories }, { prepareEnrolledSessionProjectFiles }] = await Promise.all([
    import('@/session/creation/managedSessionDirectories'),
    import('@/session/creation/prepareEnrolledSessionProjectFiles'),
  ]);
  const directories = createManagedSessionDirectories();
  const allocation = { sessionCreationTag: JSON.stringify([WORKFLOW_RUN_START_ACTION_ID_V1, managedId, placement]) };
  const { directory } = directories.prepareForCreation(allocation);
  const files = await prepareEnrolledSessionProjectFiles({ placement, executionTarget, targetDirectory: directory,
    invokeReviewedChild: port.invoke, signal: issued.signal });
  if (!files.ok) return files;
  if (!files.workspace) {
    // A Workflow kept in a repository is read from its folder. Any other Run starts in an empty directory.
    if (child.source.kind === 'repo') return { ok: false as const, errorCode: 'source_unavailable', error: 'source_unavailable' };
    await directories.materializeForFreshSpawn(allocation);
  }
  return { ok: true as const, withoutFolder: !files.workspace, project: { machineId: binding.machineId, directory: files.directory,
    ...(files.workspace && child.source.kind === 'repo' ? { workspaceRefId: files.workspace.workspaceId } : {}),
    sessionPlacement: { kind: 'machine' as const, target: executionTarget } } };
}

/** A Move's own Account reviewed this exact incumbent Stop at SOURCE; the receiver recomputes it from the parent alone. */
async function invokeMoveReviewedChild(input: Parameters<typeof invokeAdmittedReviewedChild>[0],
  parent: HostReviewedParentV1): Promise<ActionExecuteResult | null> {
  const { context } = input;
  const binding = context.externalActionExecutionAuthorization?.binding;
  // Only the parent Account's private invocation carries its review; Home
  // bound this exact Action to this receiving Machine, which Move names.
  if (!input.requesterOwnedReview || !binding || binding.actionId !== input.actionId
    || !readRequesterAccountActionContext(context.externalActionExecutionAuthorization)) return null;
  const machineId = readProjectServiceMoveChildMachineV1(parent.input, input.actionId);
  if (!machineId || machineId !== context.defaultSessionMachineId
    || binding.target.kind !== 'machine' || binding.target.machineId !== machineId) return null;
  const {
    projectServiceMoveOriginalAccountChildren,
    readProjectServiceMoveReviewedStopInput,
  } = await import('@/daemon/local/services/actions/projectServiceMoveChildren');
  const children = projectServiceMoveOriginalAccountChildren(parent.input);
  const child = children.find(candidate => candidate.action === input.actionId);
  return child ? invokeReviewedChild({ input: { ...input, actionInput: readProjectServiceMoveReviewedStopInput(input.actionInput) },
    parent, parentInput: parent.input, children, role: child.role }) : null;
}

async function invokeReviewedChild(params: Readonly<{
  input: Parameters<typeof invokeAdmittedReviewedChild>[0];
  parent: HostReviewedParentV1;
  parentInput: unknown;
  children: HostReviewedChildrenPlanV1['children'];
  role: string;
  /** The parent's decision covers this exact step. */
  personDecision?: true;
}>): Promise<ActionExecuteResult | null> {
  const { input, parent, children } = params;
  const { context } = input;
  let invoked = false;
  const port = createHostReviewedChildPortV1({ actionId: parent.actionId, input: params.parentInput, context,
    plan: { children }, reviewAdmitted: true, ...(params.personDecision ? { personDecision: true } : {}),
    ...(input.receivingAdmission ? { receivingAdmission: input.receivingAdmission } : {}),
    policies: children.map(child => ({ action: child.action, role: child.role, surface: context.surface ?? 'ui' })),
    execute: async (value, childContext) => {
      invoked = true;
      return input.execute(value, childContext);
    },
  });
  // No match supplies no consent: the caller runs ordinary policy exactly
  // once. A matched child failure is returned and is never dispatched again.
  const result = await port.invoke({ action: input.actionId, role: params.role, input: normalizeStrictJsonValue(input.actionInput) });
  return invoked ? result : null;
}
