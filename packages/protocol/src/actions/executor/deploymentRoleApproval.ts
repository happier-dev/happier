import { sameStrictJsonValue, projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { admitSessionSpawnNewTargetedAuthoringInputV2, SessionSpawnNewMachineActionInputV2Schema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { sessionProjectFilesOpenChildrenV1 } from '../../sessions/creation/sessionProjectFilesOpenV1.js';
import { MachineSetupPlanResultV1Schema, readReviewedManagedEnrollmentIdentityV1, type ManagedAcquireInputV1 } from '../../machines/managed/actionsV1.js';
import { isDelegatedPresetStartV1 } from '../../auth/restrictedMachineCredentialScope.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../../machines/managed/actionIdsV1.js';
import { isManagedMachineEnrollmentStepWithoutAccessV1 } from '../../machines/managed/enrollmentIdentityV1.js';
import { readActionAccountChangeRefusalV1 } from './accountChangeRefusal.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { parseActionSurfaceKey } from './callerContext.js';
import { resolveActionSurfaceAvailability } from '../actionSurfaceAvailability.js';
import { formatQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { readExplicitActionApprovalPreferenceV1, resolveActionApprovalRouting, readPersonsYesV1, type ActionApprovalPolicyScopeV1 } from '../actionApprovalPolicy.js';
import { readWorkflowTokenApprovalSurface, resolveApprovalSurface, sharesAgentApprovalDefault } from '../actionApprovalSurface.js';
import { isHomeAdmittedPresentUserHostInvocation, readHomeDeliveredContextV1 } from '../invocationAuthority.js';
import { isHomeKeptRunStartV1 } from '../externalActionBindingAuthority.js';
import { ACTION_INVOKE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1 } from '../sessionWorkspaceReturnActionIdsV1.js';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '../actionSpecs.js';
import { resolveProfiledActionsSettingsV1 } from '../approvalProfiles.js';
import { computeActionInputApprovalDigestV1 } from '../decisionAuthority.js';
import { readActionApprovalScopeAdmissionV1, type ActionApprovalScopeAdmissionV1 } from './approvalScope.js';
import type { ActionHomeEquivalence, PreparedCoreAdmission } from './coreInvocation.js';
import type { ActionSettingsActionId } from '../actionSettings.js';
import type { ActionExecutorContext, ActionExecutorDeps, ActionExecuteFailure, ActionExecuteResult, HostReviewedChildrenPlanV1, HostReviewedChildrenPreparationV1, HostReviewedChildInvocationV1 } from './types.js';
import { invokeHostReviewedChildV1, isHostAdmittedReviewedChildPolicyV1, readHostAdmittedReviewedChildV1, readHostReviewedChildOperationV1, retainHostReviewedChildCredentialScopeAdmissionV1, type HostReviewedChildPolicyV1 } from './deploymentRoleChild.js';
import { HostReviewedChildrenPlanV1Schema, readReviewedDeploymentDomainRemovalsV1 } from './hostReviewedChildrenV1.js';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, isDeploymentDomainDnsVerifyActionIdV1 } from '../../deployments/deploymentActionIdsV1.js';

/** Stored review facts are closed; they never create a host invocation port. */
export function readHostReviewedChildrenPlanV1(value: unknown): HostReviewedChildrenPlanV1 | undefined {
  const parsed = HostReviewedChildrenPlanV1Schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
/** Resolve demanded child policy once at the parent's natural preparation boundary. */
export function prepareHostReviewedChildPolicyV1(child: HostReviewedChildrenPlanV1['children'][number],
  context: ActionExecutorContext, approvalScope?: ActionApprovalPolicyScopeV1, reviewAdmitted = false, parentActionId?: ActionId,
): (HostReviewedChildPolicyV1 & Readonly<{ requiredActionIds: readonly string[]; personDecisionRequired?: true }>) | null {
  const settings = context.actionsSettings;
  const surface = resolveApprovalSurface(context);
  if (!settings || surface.kind === 'ambiguous') return null;
  const credentialSurface = readWorkflowTokenApprovalSurface(context, 'saved_approval');
  const operand = child.input === undefined ? child.scopeInput : child.input;
  const explicitlyRequired = (id: ActionSettingsActionId) => {
    // A token that names the parent Action already answered for its steps.
    const personsYes = readPersonsYesV1(context, id, operand, parentActionId, 'saved_approval');
    if (personsYes === 'named_token' && context.surface !== 'plugin') return false;
    const profiled = resolveProfiledActionsSettingsV1(settings, context.approvalProfileId, {
      actionId: id,
      boundProfile: context.approvalProfile ?? null,
      approvalProfileTeamOrGroupDerived: context.approvalProfileTeamOrGroupDerived,
      credentialSurface,
      context,
    }).settings;
    return readExplicitActionApprovalPreferenceV1(id, profiled, context, approvalScope, personsYes) === true;
  };
  const candidateIds: readonly ActionSettingsActionId[] = typeof child.action === 'string'
    ? [child.action] : [ACTION_INVOKE_ACTION_ID_V1, formatQualifiedPluginActionId(child.action)];
  // Home signs the App's press for the Action the person pressed. On their own computer its steps are the same press,
  // as when the App runs them itself; a saved "Ask first" and a step's own confirmation still count.
  // A Run it kept for a new computer starts there with that same press.
  const signed = context.externalActionExecutionAuthorization?.binding;
  const keptPress = signed !== undefined && signed.actionId === parentActionId && isHomeKeptRunStartV1(signed);
  const ownPress = parentActionId !== undefined && context.surface === 'ui' && context.callerSurface !== 'foreign_session_html'
    && signed !== undefined && signed.accountId === signed.custodianAccountId
    && (keptPress || isHomeAdmittedPresentUserHostInvocation(context, parentActionId));
  const routingContext = { ...(ownPress ? { ...readHomeDeliveredContextV1(context), externalActionExecutionAuthorization: undefined,
    ...(keptPress ? { authority: 'present_user' as const } : {}) } : context),
    bypassApprovals: false };
  let personDecisionRequired = false;
  const requiredActionIds = candidateIds.filter(id => {
      const routing = typeof child.action === 'string'
      ? resolveActionApprovalRouting({ actionId: child.action, spec: getActionSpec(child.action),
        input: child.input === undefined ? child.scopeInput : child.input,
        context: routingContext, settings, reviewAdmitted,
        // Fresh preparation reads child preferences. An admitted parent
        // already answers that policy through the same review owner.
        ...(context.bypassApprovals === true ? { defaultUiConfirmation: false,
          requiredByPolicy: explicitlyRequired(id) } : {}),
        ...(parentActionId ? { reviewedParentActionId: parentActionId } : {}),
        ...(approvalScope ? { approvalScope } : {}) })
      : resolveActionApprovalRouting({ actionId: ACTION_INVOKE_ACTION_ID_V1, profileActionId: id, spec: getActionSpec(ACTION_INVOKE_ACTION_ID_V1),
        input: child.input === undefined ? child.scopeInput : child.input,
        context: routingContext, settings, reviewAdmitted,
        requiredByPolicy: explicitlyRequired(id),
        ...(parentActionId ? { reviewedParentActionId: parentActionId } : {}),
        ...(approvalScope ? { approvalScope } : {}) });
      // A present person decides their own invocation; anyone else's step names who must decide the whole Action.
      personDecisionRequired ||= routing.deciderRequirement === 'person' && context.authority !== 'present_user';
      return routing.required || routing.uiConfirmationRequired === true;
    });
  return { action: child.action, role: child.role, surface: surface.surface, requiredActionIds,
    ...(personDecisionRequired ? { personDecisionRequired: true as const } : {}) };
}

/** Prepare demanded effects once; prepared dispatch retains this exact admission. */
export async function prepareHostReviewedChildrenV1(params: Readonly<{
  actionId: ActionId; input: unknown; context: ActionExecutorContext; deps: ActionExecutorDeps;
  prepared?: HostReviewedChildrenPreparationV1;
  declaredChildren?: HostReviewedChildrenPlanV1['children'];
  /** The root's exact confirmation answers its internal child policy once. */
  reviewAdmitted?: boolean;
  approvalScopeAdmission?: ActionApprovalScopeAdmissionV1;
  existing?: PreparedCoreAdmission; approvalReplay: boolean; isSameHome: ActionHomeEquivalence;
  executeChild(actionId: ActionId, input: unknown, context: ActionExecutorContext): Promise<ActionExecuteResult>;
  admitCredentialScope(actionId: ActionId, context: ActionExecutorContext, input: unknown): Promise<ActionExecuteFailure | null>;
}>): Promise<Readonly<{ plan?: HostReviewedChildrenPlanV1; policies?: readonly HostReviewedChildPolicyV1[];
  input?: HostReviewedChildrenPreparationV1['input'];
  executeAdmittedAction?: HostReviewedChildrenPreparationV1['executeAdmittedAction'];
  prepareExecutionContext?: HostReviewedChildrenPreparationV1['prepareExecutionContext'];
  approvalPreview?: HostReviewedChildrenPreparationV1['approvalPreview'];
  deciderRequirement?: HostReviewedChildrenPreparationV1['deciderRequirement'];
  nativeConfirmationSubject?: HostReviewedChildrenPreparationV1['nativeConfirmationSubject'];
  admittedReviewedChild?: true;
  requiredByPolicy?: true;
  answeredByRequesterDevice?: true;
  reviewRequired: boolean }> | ActionExecuteResult> {
  const { actionId, context, deps, existing } = params;
  if (existing) return { plan: existing.hostReviewedChildren, policies: existing.hostReviewedChildPolicies,
    ...(existing.prepareExecutionContext ? { prepareExecutionContext: existing.prepareExecutionContext } : {}),
    ...(existing.admittedReviewedChild ? { admittedReviewedChild: true } : {}),
    ...(existing.executeAdmittedAction ? { executeAdmittedAction: existing.executeAdmittedAction } : {}), reviewRequired: false };
  const parent = () => ({ actionId, input: projectNativeJsonValueForTransport(params.input) as Record<string, import('../../json/strictJsonValue.js').JsonValue> });
  let parentScopeAdmission: Promise<ActionApprovalScopeAdmissionV1 | ActionExecuteFailure> | undefined;
  const readParentScopeAdmission = () => {
    // Ordinary admission already owns this fact. Explicit Artifact creation
    // needs it only when a demanded child inherits the parent's scope.
    return params.approvalScopeAdmission ?? (parentScopeAdmission ??= readActionApprovalScopeAdmissionV1({ actionId,
      spec: getActionSpec(actionId), input: params.input, context, deps,
      phase: params.approvalReplay ? 'replay' : 'prepare', isSameHome: params.isSameHome }));
  };
  let policyContext: ActionExecutorContext | undefined;
  const readChildPolicyContext = () => {
    if (policyContext) return policyContext;
    const hostSettings = deps.readActionsSettings?.(context) ?? context.actionsSettings;
    policyContext = hostSettings && hostSettings !== context.actionsSettings
      ? { ...context, actionsSettings: hostSettings } : context;
    return policyContext;
  };
  const invokePreparationChild = async (child: HostReviewedChildInvocationV1) => {
    const scope = await readParentScopeAdmission();
    if ('ok' in scope) return scope;
    const policy = prepareHostReviewedChildPolicyV1(child, readChildPolicyContext(), scope.approvalScope, false, actionId);
    return invokeHostReviewedChildV1({ parent: parent(), context, child,
      // Explicit Require still enters ordinary review without an accepted parent.
      ...(policy && policy.requiredActionIds.length === 0 ? { admittedReview: policy } : {}),
      execute: (input, context, childId) => params.executeChild(childId, input, context) });
  };
  const admitChildCredentialScope = async (child: HostReviewedChildInvocationV1) => {
    const admitted = await invokeHostReviewedChildV1({ parent: parent(), context, child,
      execute: async (input, context, childId) => {
        const failure = await params.admitCredentialScope(childId, context, input);
        return failure ?? { ok: true as const, result: null };
      } });
    return admitted.ok ? null : admitted;
  };
  const reviewedChild = readHostReviewedChildOperationV1(context, actionId, params.input);
  const admittedLeaf = readHostAdmittedReviewedChildV1(context);
  // The exact admitted child consumes its original closed plan, not another preparation or review.
  const admittedChild = isHostAdmittedReviewedChildPolicyV1(reviewedChild, actionId, params.input)
    || admittedLeaf?.actionId === actionId && sameStrictJsonValue(admittedLeaf.input, params.input);
  // The person reviewed this exact Start inside its parent, including the folder it names, but the parent
  // lists only the Start. The Start still lists its own Project files steps, answered by that same review.
  const admittedStart = admittedChild && actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
  // Create retains its exact-head person requirement. Configure retains its
  // demanded bindings writer after the destination proof and backup save. The
  // maintenance switch still lists its Domain writes, which only a saved Ask holds.
  if (admittedChild && !admittedStart && actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1
    && actionId !== DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 && actionId !== DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1)
    return { admittedReviewedChild: true, reviewRequired: false };
  // A private-schema host original is still original work.
  const machineRuntimeDemand = reviewedChild || admittedStart ? null
    : getActionSpec(actionId).machineRuntimeDemandForInput?.(params.input, context);
  const prepared = admittedStart ? undefined : params.prepared ?? (actionId === 'template.instantiate' && deps.prepareBotTemplateInstantiation
    ? await deps.prepareBotTemplateInstantiation({ input: params.input,
      invokeChild: invokePreparationChild,
      context: { ...context, runActionOperation: context.runActionOperation ?? deps.runActionOperation } })
    : actionId === 'template.release' && deps.prepareBotTemplateRelease
      ? await deps.prepareBotTemplateRelease({ input: params.input, context })
    : actionId === 'template.updates.apply' && deps.prepareBotTemplateUpdate
      ? await deps.prepareBotTemplateUpdate({ input: params.input,
        invokeChild: invokePreparationChild,
        context: { ...context, runActionOperation: context.runActionOperation ?? deps.runActionOperation } })
    : await deps.prepareHostReviewedChildren?.({ actionId, input: params.input, context, invokeChild: invokePreparationChild,
      ...(params.approvalReplay ? { approvalReplay: true as const } : {}),
      ...(machineRuntimeDemand ? { machineRuntimeDemand } : {}) }));
  if (prepared && 'ok' in prepared) return prepared;
  let approvalPreview = prepared?.approvalPreview;
  const spawn = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
    && resolveActionExecutionPlacementForInput(getActionSpec(actionId), params.input, context.actionCaller, context.surface ?? 'ui') === 'machine'
    ? admitSessionSpawnNewTargetedAuthoringInputV2(SessionSpawnNewMachineActionInputV2Schema.parse(params.input)) : undefined;
  const projectFiles: Pick<HostReviewedChildrenPreparationV1, 'children' | 'prepareExecutionContext'> | undefined = spawn
    ? await (deps.prepareSessionSpawnProjectFilesReview?.(spawn, context) ?? { children: sessionProjectFilesOpenChildrenV1(spawn) })
    : undefined;
  const witness = context.presentUserApproval;
  const retained = params.approvalReplay || witness?.actionId === actionId
    ? context.approvedActionReplay?.hostReviewedChildren : undefined;
  // A Preset makes a new computer for this Session or Workflow. Its question is asked here, once, before anything is made: for an Agent or
  // an automation, and for a person whose computer comes from somebody else's, which can't ask them. The yes to it runs as
  // the person who gave it, so the accepted review says that the question was part of it.
  const presetDefaults = spawn && !admittedStart && !(context.externalActionExecutionAuthorization && isDelegatedPresetStartV1(context.externalActionExecutionAuthorization.binding))
    ? context.sessionCreationDefaults : undefined;
  const presetCustodian = presetDefaults?.managedPresetControllerAccess?.custodian;
  const newComputerRole = presetDefaults?.managedPresetAcquisition ? 'acquire-session-sandbox' : prepared?.newComputerRole;
  const newComputerChildren: HostReviewedChildrenPlanV1['children'] = newComputerRole
    && (presetCustodian && presetCustodian.accountId !== context.runtimeAccountId
      || (retained ? retained.children.some(child => child.action === MANAGED_ACQUIRE_ACTION_ID_V1 && child.role === newComputerRole)
        : !params.approvalReplay && context.authority !== 'present_user'))
    ? [{ action: MANAGED_ACQUIRE_ACTION_ID_V1, role: newComputerRole }] : [];
  const setup = admittedStart ? undefined : spawn?.machineSetupPlanInput;
  if (setup) {
    if (!deps.machineSetupPlan) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const result = await deps.machineSetupPlan({ input: { ...setup, mode: 'effects' }, context, signal: context.signal });
    const failure = readActionFailureEnvelope(result);
    if (failure) return failure;
    const plan = MachineSetupPlanResultV1Schema.safeParse(result);
    if (!plan.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    approvalPreview = projectNativeJsonValueForTransport({
      ...(approvalPreview === undefined ? {} : { preparation: approvalPreview }), machineSetup: plan.data,
    });
  }
  const declaredChildren = admittedStart ? undefined : params.declaredChildren;
  const declarations = prepared || projectFiles || newComputerChildren.length || declaredChildren ? {
    children: [...(prepared?.children ?? []), ...(projectFiles?.children ?? []), ...newComputerChildren, ...(declaredChildren ?? [])],
  } : undefined;
  // An admitted parent-only review still has a plan when replay returns no child effects.
  const requiresPlan = declarations && (declarations.children.length > 0 || prepared?.requiredByPolicy === true);
  const plan = requiresPlan ? readHostReviewedChildrenPlanV1(declarations)
    : params.approvalReplay && declarations && retained?.children.length === 0 ? retained : undefined;
  if (requiresPlan && !plan) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  // Private replay already claimed the exact accepted Artifact decision. It
  // covers this retained plan without turning automation into person consent.
  // A Workflow's person-approved input edit answers Start. Only unchanged child
  // operands retain the original review; other steps use their own policy.
  const narrowedWorkflowChildren = actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && params.approvalReplay
    && context.approvedActionReplay?.workflowProposalInputs
    ? new Set(plan?.children.filter(child => retained?.children.some(before => sameStrictJsonValue(child, before))))
    : undefined;
  const reviewAccepted = narrowedWorkflowChildren !== undefined || Boolean(plan && retained && sameStrictJsonValue(plan, retained)
    && (params.approvalReplay || context.approvedActionReplay && witness
      && witness.artifactId === context.approvedActionReplay.artifactId && witness.actionId === actionId
      && witness.requestId === context.actionRequestId && witness.decidingAccountId
      && witness.inputDigest === computeActionInputApprovalDigestV1(actionId, params.input)));
  if (retained && !reviewAccepted || params.approvalReplay && plan && !reviewAccepted && !admittedStart) {
    if (actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1) {
      const before = readReviewedDeploymentDomainRemovalsV1(retained);
      const after = readReviewedDeploymentDomainRemovalsV1(plan);
      const changed = [...new Set([
        ...before.filter(({ child }) => !after.some(item => sameStrictJsonValue(item.child, child))).map(item => item.hostname),
        ...after.filter(({ child }) => !before.some(item => sameStrictJsonValue(item.child, child))).map(item => item.hostname),
      ])];
      if (changed.length) {
        const remedy = `The Domain removal in this Delete changed for ${changed.join(', ')}. Open a fresh Delete review.`;
        return { ok: false, errorCode: 'approval_stale', error: remedy, effectAttempted: false,
          details: { requiredFact: 'deploymentActionResult', remedy } };
      }
    }
    return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
  }
  const policies: HostReviewedChildPolicyV1[] = [];
  let childRequiresPerson = false;
  // Asking for the computer already answers the steps that give nobody access on it, unless the person set such a step to Ask.
  const newComputerIdentity = actionId === MANAGED_ACQUIRE_ACTION_ID_V1
    ? readReviewedManagedEnrollmentIdentityV1(params.input as ManagedAcquireInputV1) : undefined;
  for (const child of plan?.children ?? []) {
    // The child would be refused when it runs, after its parent already made something.
    const accountChangeRefusal = typeof child.action === 'string'
      ? readActionAccountChangeRefusalV1(child.action, child.input ?? child.scopeInput, context) : null;
    if (accountChangeRefusal) return accountChangeRefusal;
    // Turned off for this caller, making computers refuses the start before its question, not after a yes.
    const callerSurface = !params.approvalReplay && newComputerChildren.length > 0 && child.action === MANAGED_ACQUIRE_ACTION_ID_V1 ? parseActionSurfaceKey(context.surface) : null;
    if (callerSurface) {
      const { actionsSettings } = readChildPolicyContext();
      const availability = resolveActionSurfaceAvailability({ actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
        definition: getActionSpec(MANAGED_ACQUIRE_ACTION_ID_V1), surface: callerSurface, hostInternal: true,
        ...(context.callerSurface ? { callerSurface: context.callerSurface } : {}),
        settings: actionsSettings ? resolveProfiledActionsSettingsV1(actionsSettings, context.approvalProfileId, {
          actionId: MANAGED_ACQUIRE_ACTION_ID_V1, boundProfile: context.approvalProfile ?? null,
          approvalProfileTeamOrGroupDerived: context.approvalProfileTeamOrGroupDerived, context }).settings : null });
      if (!availability.available) return { ok: false, errorCode: 'action_disabled', error: 'action_disabled', details: availability };
    }
    const qualifiedId = typeof child.action === 'string' ? null : formatQualifiedPluginActionId(child.action);
    const definition = qualifiedId && isDeploymentDomainDnsVerifyActionIdV1(actionId)
      ? deps.listContributedActionDefinitions?.({ id: qualifiedId }).find(candidate => candidate.id === qualifiedId)
      : undefined;
    // The read root cannot acquire credentials for a selected writer. Author-declared
    // semantics come from the canonical contribution projection, never Action ids.
    if (isDeploymentDomainDnsVerifyActionIdV1(actionId)) {
      const effect = typeof child.action === 'string' ? getActionSpec(child.action).sideEffectClass : definition?.sideEffectClass;
      if (effect !== 'read' && effect !== 'none')
        return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
    }
    // Concrete demanded effects are admitted before any parent effect or Ask.
    // Dynamic operands remain at their existing dispatch-time target boundary.
    if (child.input !== undefined) {
      const failure = await admitChildCredentialScope({ action: child.action, role: child.role, input: child.input });
      if (failure) return failure;
    }
    if (narrowedWorkflowChildren && !narrowedWorkflowChildren.has(child)) continue;
    const childId = typeof child.action === 'string' ? child.action : 'action.invoke';
    const operand = child.input === undefined ? child.scopeInput : child.input;
    const input = typeof child.action === 'string' ? operand : { action: child.action, input: operand };
    const consumesReview = params.approvalReplay && reviewAccepted;
    const scope = consumesReview ? undefined : operand === undefined ? await readParentScopeAdmission()
      : await readActionApprovalScopeAdmissionV1({ actionId: childId, spec: getActionSpec(childId), input,
      context, deps, phase: 'prepare', isSameHome: params.isSameHome });
    if (scope && 'ok' in scope) return scope;
    const surface = resolveApprovalSurface(context);
    const childSettings = readChildPolicyContext().actionsSettings;
    const answeredByCreation = childSettings && isManagedMachineEnrollmentStepWithoutAccessV1(childId, newComputerIdentity)
      && readExplicitActionApprovalPreferenceV1(childId, childSettings, context, scope?.approvalScope) !== true;
    // The person chose the Project's files on the Start they just pressed, and "Bring back…" opens them only to show the
    // changes before anything is applied. Only their own Ask on opening Projects asks again.
    // The same holds for the computer a Preset makes for this start, unless an Agent starts it: then the choice for new computers counts in full.
    const childContext = childId === 'projects.open'
      && (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 || actionId === SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1)
      && context.surface === 'ui' && context.authority === 'present_user' || newComputerChildren.length > 0 && childId === MANAGED_ACQUIRE_ACTION_ID_V1 && !sharesAgentApprovalDefault(surface)
      || admittedChild && actionId === DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1
      ? { ...readChildPolicyContext(), bypassApprovals: true } : readChildPolicyContext();
    const policy = (consumesReview || answeredByCreation) && surface.kind !== 'ambiguous'
      ? { action: child.action, role: child.role, surface: surface.surface }
      : prepareHostReviewedChildPolicyV1(child, childContext, scope?.approvalScope, admittedStart || params.reviewAdmitted, actionId);
    if (!policy) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
    if ('personDecisionRequired' in policy && policy.personDecisionRequired) childRequiresPerson = true;
    policies.push(child.input !== undefined ? retainHostReviewedChildCredentialScopeAdmissionV1(policy, context) : policy);
  }
  const personReviewRequired = prepared?.requiredByPolicy === true && !reviewAccepted
    && (params.reviewAdmitted !== true || prepared.answeredByRequesterDevice === true);
  const prepareProjectFilesExecution = projectFiles?.prepareExecutionContext;
  const prepareExecutionContext = prepareProjectFilesExecution ? async (execution: ActionExecutorContext) =>
    prepareProjectFilesExecution(await prepared?.prepareExecutionContext?.(execution) ?? execution) : prepared?.prepareExecutionContext;
  const admittedPlan = narrowedWorkflowChildren ? { children: [...narrowedWorkflowChildren] } : plan;
  return { ...(admittedPlan ? { plan: admittedPlan } : {}), ...(policies.length ? { policies } : {}),
    ...(admittedChild && !personReviewRequired ? { admittedReviewedChild: true as const } : {}),
    ...(personReviewRequired ? { requiredByPolicy: true as const } : {}),
    ...(personReviewRequired && prepared?.answeredByRequesterDevice ? { answeredByRequesterDevice: true as const } : {}),
    ...((prepared?.deciderRequirement || childRequiresPerson) && !reviewAccepted ? { deciderRequirement: 'person' as const } : {}),
    ...(prepared?.input === undefined ? {} : { input: prepared.input }),
    ...(prepareExecutionContext ? { prepareExecutionContext } : {}),
    ...(approvalPreview === undefined ? {} : { approvalPreview }),
    ...(prepared?.nativeConfirmationSubject === undefined ? {} : { nativeConfirmationSubject: prepared.nativeConfirmationSubject }),
    ...(prepared?.executeAdmittedAction ? { executeAdmittedAction: prepared.executeAdmittedAction } : {}),
    reviewRequired: personReviewRequired || !reviewAccepted && policies.some(policy => (policy.requiredActionIds?.length ?? 0) > 0) };
}
