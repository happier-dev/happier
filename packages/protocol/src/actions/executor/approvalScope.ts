import type { ActionId } from '../actionIds.js';
import { consumeApprovedEnvironmentApprovalScopeV1, readExplicitActionApprovalPreferenceV1,
  type ActionApprovalPolicyScopeV1 } from '../actionApprovalPolicy.js';
import type { ApprovalRequestV2 } from '../../approvals/approvalRequestV1.js';
import type { ActionsSettingsV1 } from '../actionSettings.js';
import type { ActionSpec } from '../actionSpecs.js';
import { isPresentUserHostInvocation } from '../invocationAuthority.js';
import type { AutomationSubjectContextV1 } from '../../automations/automationSubjectV1.js';
import { DEPLOYMENT_DATA_SIZE_ACTION_ID_V1, DEPLOYMENT_LOGS_READ_ACTION_ID_V1, DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
  DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, isDeploymentActionIdV1 } from '../../deployments/deploymentActionIdsV1.js';
import { isDeploymentTelemetryCompareAdmissionV1 } from '../../deployments/deploymentReadAdmissionV1.js';
import { MachineServiceLogsReadInputV1Schema, MachineServiceControlInputV1Schema } from '../specs/machine/services.js';
import { MachineServiceExecInputV1Schema } from '../specs/machine/services.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readHostAdmittedReviewedChildRoleV1, readHostReviewedChildEnvironmentApprovalScopeV1 } from './deploymentRoleChild.js';
import type { ActionHomeEquivalence } from './coreInvocation.js';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { resolveSessionControlTarget } from './sessionScope.js';

export type ActionApprovalScopeAdmissionV1 = Readonly<{
  approvalScope?: ActionApprovalPolicyScopeV1;
  /** The resolver admitted an Environment-declared Action with no Environment operand. */
  globalEnvironmentScope?: true;
  approvalSettings?: ActionsSettingsV1;
  readAdmittedEnvironment?: import('../actionApprovalPolicy.js').ActionEnvironmentApprovalScopeAdmissionV1['readAdmittedEnvironment'];
  automationSubjects?: readonly AutomationSubjectContextV1[];
}>;

export function projectBuiltInEnvironmentApprovalScopeV1(
  admission: Pick<ActionApprovalScopeAdmissionV1, 'approvalScope' | 'globalEnvironmentScope'>,
): ApprovalRequestV2['environmentApprovalScope'] {
  if (admission.approvalScope?.kind === 'environment') return admission.approvalScope;
  return admission.globalEnvironmentScope ? null : undefined;
}

/** Exact scope comes from the admitted owner, never caller context or a policy snapshot. */
export async function readActionApprovalScopeAdmissionV1(args: Readonly<{
  actionId: ActionId;
  spec: ActionSpec;
  input: unknown;
  context: ActionExecutorContext;
  deps: ActionExecutorDeps;
  phase: 'prepare' | 'dispatch' | 'replay';
  dispatchImmediately?: boolean;
  /** Explicit Ask creation only needs to add the durable Environment result. */
  environmentOnly?: boolean;
  isSameHome: ActionHomeEquivalence;
}>): Promise<ActionApprovalScopeAdmissionV1 | ActionExecuteFailure> {
  const { actionId, spec, input, context, deps } = args;
  const projection = typeof spec.approvalScope === 'object'
    ? spec.approvalScope.project?.(input, { serverId: context.serverIdentityId ?? context.serverId }) : undefined;
  const declaredScope = projection ? projection.scope : spec.approvalScope;
  const automationSubjects = projection?.subjects.map(subject => ({ role: 'operand' as const, subject }));
  const operandFacts = automationSubjects?.length ? { automationSubjects } : {};
  const environmentScoped = declaredScope === 'environment'
    || actionId === 'deployments.environments.create' && readRecord(input).purpose === 'preview';
  const dynamicMachineOrEnvironmentScope = declaredScope !== null && typeof declaredScope === 'object'
    && declaredScope.subjectKinds.includes('machine')
    && declaredScope.subjectKinds.includes('environment');
  if (args.phase === 'replay' && (environmentScoped || context.approvedActionReplay?.environmentApproval)) {
    const retained = context.approvedActionReplay?.environmentApproval;
    if (retained && (retained.actionId !== actionId || retained.scope === undefined)) {
      return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
    }
    const retainedScope = retained?.scope;
    const expectsEnvironmentScope = environmentScoped
      || (dynamicMachineOrEnvironmentScope && retainedScope?.kind === 'environment');
    const admission = consumeApprovedEnvironmentApprovalScopeV1(expectsEnvironmentScope, retainedScope);
    if (admission && 'ok' in admission) return admission;
    return { ...operandFacts, ...(admission?.scope ? { approvalScope: admission.scope } : {}) };
  }
  if (args.environmentOnly && !environmentScoped) return operandFacts;
  if (typeof spec.approvalScope === 'object' && spec.approvalScope.machineRuntimeDemand) {
    if (args.phase === 'replay') {
      const retained = context.approvedActionReplay?.machineApproval;
      return retained?.actionId === actionId ? { ...operandFacts, approvalScope: retained.scope } : operandFacts;
    }
    const demand = spec.machineRuntimeDemandForInput?.(input, context);
    if (!demand) return operandFacts;
    if (demand.serverId && context.serverId && !args.isSameHome(demand.serverId, context.serverId)) return wrongHome();
    if (demand.target.kind === 'machine') return { ...operandFacts,
      approvalScope: { kind: 'machine', machineId: demand.target.machineId } };
    if (demand.target.kind === 'session' && (context.expectedSessionMachineId || deps.sessionStatusGet)) {
      // Session placement is read only when a saved Machine row needs it. Preparation
      // that already resolved placement supplies the same fact without another read.
      const settings = deps.readActionsSettings?.(context) ?? context.actionsSettings;
      const machinePreference = settings?.scopedApprovalPreferences?.some(row => row.actionId === actionId && row.scope.kind === 'machine')
        || context.sessionApprovalConsents?.rows.some(row => row.actionId === actionId && row.scope?.kind === 'machine');
      const scopedFacts = settings ? { ...operandFacts, approvalSettings: settings } : operandFacts;
      if (!context.expectedSessionMachineId && !machinePreference) return scopedFacts;
      const target = await resolveSessionControlTarget(deps, context, demand.target.sessionId);
      return target.ok ? { ...scopedFacts, approvalScope: { kind: 'machine', machineId: target.machineId } } : target;
    }
    return operandFacts;
  }
  const nativeBuildLog = actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1
    && readRecord(input).kind === 'build' && typeof readRecord(input).machineId === 'string';
  if (spec.approvalScope === 'environment' && spec.sideEffectClass === 'read' && spec.approvalPolicy?.uiConfirmation === 'direct'
    && ((spec.serverTransport?.method === 'GET' && spec.executionPlacement === 'account' && !spec.executionPlacementForInput)
      || actionId === DEPLOYMENT_DATA_SIZE_ACTION_ID_V1 || nativeBuildLog)
    && isDeploymentActionIdV1(actionId) && args.phase === 'prepare' && args.dispatchImmediately
    && context.surface === 'ui' && context.callerSurface === undefined && isPresentUserHostInvocation(context)
    && !context.approvalProfileId && !context.approvalProfile && !context.sessionApprovalConsents?.rows.length) {
    // Home admits access in the read transport. Keep the exact scope for Ask and whenever
    // an Environment or its Preview template could supply a saved preference.
    const settings = deps.readActionsSettings?.(context) ?? context.actionsSettings;
    if (settings && !settings.scopedApprovalPreferences?.some(row => row.actionId === actionId
      && row.scope.kind === 'environment')
      && readExplicitActionApprovalPreferenceV1(actionId, settings, context) !== true) return { approvalSettings: settings };
  }
  if (actionId === 'machines.services.exec') {
    const request = MachineServiceExecInputV1Schema.parse(input);
    if (context.serverId && !args.isSameHome(request.serverId, context.serverId)) return wrongHome();
    // A separate public invocation cannot mint P41's live admitted parent.
    // Its host-only candidate factory consumes that same parent directly.
    if (request.target.kind !== 'current') return { ok: false,
      errorCode: 'service_admission_unavailable', error: 'service_admission_unavailable' };
    const resolved = await deps.machineServiceScope?.({ actionId, input: {
      serverId: request.serverId, machineId: request.machineId,
      serviceId: request.target.serviceId, expectedGeneration: request.target.expectedGeneration,
    }, context });
    if (!resolved) return { ok: false, errorCode: 'service_admission_unavailable', error: 'service_admission_unavailable' };
    return 'ok' in resolved ? resolved : { approvalScope: resolved };
  }
  if (environmentScoped && args.phase !== 'replay') {
    const admittedScope = readHostReviewedChildEnvironmentApprovalScopeV1(context, actionId, input);
    if (admittedScope) return { ...operandFacts, approvalScope: admittedScope };
    // The host already reviewed this exact read. Home enforces the signed Compare scope on the receipt transport.
    if ((actionId === DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1 || actionId === DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1)
      && isDeploymentTelemetryCompareAdmissionV1(context.externalActionExecutionAuthorization?.binding.deploymentReadAdmission)
      && readHostAdmittedReviewedChildRoleV1(context, actionId, input) === 'actions.execute') return operandFacts;
    if (!deps.resolveEnvironmentApprovalScope) return unavailable();
    const admission = await deps.resolveEnvironmentApprovalScope({ actionId, input, context, phase: args.phase });
    if ('ok' in admission) return admission;
    const { scope, readAdmittedEnvironment } = admission;
    return scope ? { ...operandFacts, approvalScope: scope,
      ...(args.dispatchImmediately && readAdmittedEnvironment ? { readAdmittedEnvironment } : {}) }
      : { ...operandFacts, globalEnvironmentScope: true };
  }
  if (actionId === 'machines.services.logs.read' || actionId === 'machines.services.control') {
    const target = actionId === 'machines.services.control' ? MachineServiceControlInputV1Schema.parse(input) : MachineServiceLogsReadInputV1Schema.parse(input);
    if (context.serverId && !args.isSameHome(target.serverId, context.serverId)) return wrongHome();
    const resolved = await deps.machineServiceScope?.({ actionId, input: target, context });
    return resolved && 'ok' in resolved ? resolved : { ...(resolved ? { approvalScope: resolved } : {}) };
  }
  if (declaredScope === 'machine') {
    const target = readRecord(input);
    if (typeof target.serverId === 'string' && context.serverId && !args.isSameHome(target.serverId, context.serverId)) return wrongHome();
    if (typeof target.machineId === 'string' && target.machineId.length > 0) {
      return { ...operandFacts, approvalScope: { kind: 'machine', machineId: target.machineId } };
    }
  }
  return operandFacts;
}

function unavailable(): ActionExecuteFailure {
  return { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' };
}

function wrongHome(): ActionExecuteFailure {
  return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
}
