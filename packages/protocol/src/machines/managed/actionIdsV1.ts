import { MACHINE_REBOOT_ACTION_IDS } from '../rebootActionIdsV1.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from './acquireActionIdV1.js';
export { MANAGED_ACQUIRE_ACTION_ID_V1 };
/** The acquired computer joined; only its Session Start still runs. */
export const MANAGED_AGENT_START_PHASE_V1 = 'machines.managed.agentStart';
/** Bound Setup continues the exact admitted acquisition or its explicit Retry. */
export const MANAGED_BOUND_SETUP_REPORT_ACTION_IDS_V1 = ['machines.managed.acquire', 'machines.managed.bootstrap.retry'] as const;
import { RPC_METHODS } from '../../rpc/methods.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from '../../actions/invokeActionIdV1.js';
import { hasOwn, readRecord } from '../../inputs/inputRecords.js';
import type { ExternalActionExecutionAuthorizationV1, ReviewedActionChildHttpProofV1 } from '../../actions/externalActionApi.js';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '../../bots/templates/botTemplateActionIdsV1.js';
import { isSessionActionChildCreationRootV1 } from '../../sessions/creation/sessionCreationActionIdsV1.js';

export const MANAGED_ACTIVITY_READ_RPC_METHOD = 'managed.activity.read';
export const MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD = 'managed.admission.drain.confirm';

export const MACHINE_SETUP_PLAN_ACTION_ID_V1 = 'machines.setup.plan';
export const MACHINE_SETUP_APPLY_ACTION_ID_V1 = 'machines.setup.apply';
export const MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1 = 'machines.setup.updates.apply';
export const MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1 = 'machines.setup.updates.rollout';
export function isMachineSetupCombinedActionIdV1(actionId: string): actionId is typeof MACHINE_SETUP_APPLY_ACTION_ID_V1 | typeof MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1 {
  return actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 || actionId === MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1;
}
export const MACHINE_SETUP_REMOVE_ACTION_ID_V1 = 'machines.setup.remove';
export const MANAGED_RESIZE_ACTION_ID_V1 = 'machines.managed.resize';
export const MANAGED_DELETE_ACTION_ID_V1 = 'machines.managed.delete';
export const MANAGED_REFERENCES_GET_ACTION_ID_V1 = 'machines.managed.references.get' as const;
export function isManagedReferenceCensusActionIdV1(actionId: string): boolean {
  return actionId === MANAGED_REFERENCES_GET_ACTION_ID_V1 || actionId === MANAGED_DELETE_ACTION_ID_V1;
}
export const MANAGED_RETIRE_ACTION_ID_V1 = 'machines.managed.retire';
export const MANAGED_RETENTION_UPDATE_ACTION_ID_V1 = 'machines.managed.retention.update';
export const MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1 = 'machines.managed.controller.update';
export const MANAGED_POWER_SET_ACTION_ID_V1 = 'machines.managed.power.set';
export const MANAGED_REBUILD_ACTION_ID_V1 = 'machines.managed.rebuild';
export const MANAGED_CONTROL_ACTION_IDS_V1 = [MANAGED_POWER_SET_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1,
  MANAGED_RETENTION_UPDATE_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1, MANAGED_RETIRE_ACTION_ID_V1] as const;
export type ManagedControlActionIdV1 = typeof MANAGED_CONTROL_ACTION_IDS_V1[number];
export function isManagedResizeActionIdV1(actionId: string): actionId is typeof MANAGED_RESIZE_ACTION_ID_V1 {
  return actionId === MANAGED_RESIZE_ACTION_ID_V1;
}
export function isManagedControlAdmissionActionIdV1(actionId: string): actionId is
  'machines.managed.power.set' | typeof MANAGED_DELETE_ACTION_ID_V1 | typeof MANAGED_RESIZE_ACTION_ID_V1 {
  return actionId === 'machines.managed.power.set' || actionId === MANAGED_DELETE_ACTION_ID_V1 || isManagedResizeActionIdV1(actionId);
}

/** The ordinary spawn reviews these finite setup effects before starting its Agent. */
export const SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1 = {
  plan: { action: MACHINE_SETUP_PLAN_ACTION_ID_V1, role: 'session_spawn_setup_plan' },
  apply: { action: MACHINE_SETUP_APPLY_ACTION_ID_V1, role: 'session_spawn_setup_apply' },
} as const;

/** Backup configuration uses the ordinary receiving Machine setup children. */
export const BACKUP_RECEIVER_SETUP_CHILDREN_V1 = {
  plan: { action: MACHINE_SETUP_PLAN_ACTION_ID_V1, role: 'backup.receiver.plan' },
  apply: { action: MACHINE_SETUP_APPLY_ACTION_ID_V1, role: 'backup.receiver.apply' },
} as const;

/** Readiness discovers first; mutating acquisition retains ordinary Manage admission. */
export const SESSION_AGENT_READINESS_ROOT_ACTION_ID_V1 = 'session.spawn_new';
export const SESSION_AGENT_READINESS_CHILDREN_V1 = {
  inventory: { action: 'machines.agents.list', role: 'session_agent_inventory' },
  acquire: { action: 'machines.agents.install', role: 'session_agent_acquire' },
  status: { action: 'machines.agents.install.status', role: 'session_agent_acquire_status' },
} as const;
export type SessionAgentReadinessActionIdV1 = typeof SESSION_AGENT_READINESS_CHILDREN_V1[keyof typeof SESSION_AGENT_READINESS_CHILDREN_V1]['action'];

export function readSessionAgentReadinessRoleV1(actionId: string): string | undefined {
  return Object.values(SESSION_AGENT_READINESS_CHILDREN_V1).find(child => child.action === actionId)?.role;
}

/** Readiness keeps the admitted Session creator's root, including nested Copy and Prepare. */
export function isSessionAgentReadinessRootActionIdV1(actionId: string): boolean {
  return actionId === SESSION_AGENT_READINESS_ROOT_ACTION_ID_V1
    || actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 || isSessionActionChildCreationRootV1(actionId);
}

/** A host-reviewed readiness child retains its original selected installation. */
export function readSessionAgentReadinessChildActionV1(
  binding: ExternalActionExecutionAuthorizationV1['binding'] | undefined,
  reviewedChild: ReviewedActionChildHttpProofV1 | undefined,
  selectedTarget?: Readonly<{ machineId: string; installationId: string }>,
): SessionAgentReadinessActionIdV1 | null {
  if (!binding || !reviewedChild || binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId
    || selectedTarget && (selectedTarget.machineId !== binding.machineId || selectedTarget.installationId !== binding.installationId)) return null;
  const child = Object.values(SESSION_AGENT_READINESS_CHILDREN_V1).find(candidate => candidate.action === reviewedChild.actionId
    && candidate.role === reviewedChild.role);
  if (!child) return null;
  // A contributed Start owns its selected Agent's read. Setup retains its ordinary admission.
  const contributedInventory = binding.actionId === ACTION_INVOKE_ACTION_ID_V1 && binding.contributedActionId !== undefined
    && child === SESSION_AGENT_READINESS_CHILDREN_V1.inventory;
  return isSessionAgentReadinessRootActionIdV1(binding.actionId) || contributedInventory ? child.action : null;
}

/** These finite native leaves need invocation data, not requester Account content. */
export function isMachineSetupNativeCodecActionIdV1(actionId: string): boolean {
  return actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 || actionId === MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1
    || actionId === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action
    || MACHINE_REBOOT_ACTION_IDS.some(id => id === actionId);
}

/** Selects ordinary setup routing; admission remains owned by the caller's reviewed-child boundary. */
export function isMachineSetupPlanOrApplyActionIdV1(actionId: string): boolean {
  return actionId === SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action
    || actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1;
}

/** Native setup roots share the ordinary Machine method/effect authorization owner. */
export function isOrdinaryMachineSetupNativeActionIdV1(actionId: string): actionId is
  'machines.setup.plan' | typeof MACHINE_SETUP_APPLY_ACTION_ID_V1 | typeof MACHINE_SETUP_REMOVE_ACTION_ID_V1 | 'machines.setup.updates.apply' {
  return isMachineSetupPlanOrApplyActionIdV1(actionId)
    || actionId === MACHINE_SETUP_REMOVE_ACTION_ID_V1 || actionId === 'machines.setup.updates.apply';
}

/** These setup effects complete through their receiving host Operation. */
export function isMachineSetupOperationActionIdV1(actionId: string): actionId is
  typeof MACHINE_SETUP_APPLY_ACTION_ID_V1 | typeof MACHINE_SETUP_REMOVE_ACTION_ID_V1
  | typeof MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1 | typeof MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1 {
  return isOrdinaryMachineSetupNativeActionIdV1(actionId) && actionId !== MACHINE_SETUP_PLAN_ACTION_ID_V1
    || actionId === MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1;
}

export const MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 = 'machines.managed.bootstrap.retry';
export const MANAGED_CANCEL_ACTION_ID_V1 = 'machines.managed.cancel';
export const MANAGED_INSPECT_ACTION_ID_V1 = 'machines.managed.inspect';
export const MANAGED_EXEC_ACTION_ID_V1 = 'machines.managed.exec';
const MANAGED_HTTP_CONTROLLER_ACTION_IDS_V1 = [
  MANAGED_ACQUIRE_ACTION_ID_V1, 'machines.managed.inspect', MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1,
  'machines.managed.cancel', ...MANAGED_CONTROL_ACTION_IDS_V1,
] as const;
/** Exact effect vocabularies of the existing managed HTTP purposes. */
export const MANAGED_HTTP_EFFECT_ACTION_IDS_V1 = {
  controller: MANAGED_HTTP_CONTROLLER_ACTION_IDS_V1,
  setupPlanOrApply: [MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1],
  setupApply: [MACHINE_SETUP_APPLY_ACTION_ID_V1],
  setupSkip: ['machines.managed.setup.skip'],
  cancel: ['machines.managed.cancel'],
  acquire: [MANAGED_ACQUIRE_ACTION_ID_V1],
  acquireOrRetry: MANAGED_BOUND_SETUP_REPORT_ACTION_IDS_V1,
  pairingApproval: [...MANAGED_BOUND_SETUP_REPORT_ACTION_IDS_V1, MANAGED_REBUILD_ACTION_ID_V1],
  controllerWithCredentialInstall: [...MANAGED_HTTP_CONTROLLER_ACTION_IDS_V1, 'machines.managed.credentials.install'],
  credentialInstall: ['machines.managed.credentials.install'],
} as const;
export function isManagedPairingApprovalActionIdV1(actionId: string): boolean {
  return MANAGED_HTTP_EFFECT_ACTION_IDS_V1.pairingApproval.some(action => action === actionId);
}
export const MACHINE_PROVISIONERS_LIST_ACTION_ID_V1 = 'machines.provisioners.list';
export const MANAGED_MACHINE_ACTION_IDS_V1 = [
  MACHINE_PROVISIONERS_LIST_ACTION_ID_V1, 'machines.provisioners.check', 'machines.provisioners.options',
  MANAGED_ACQUIRE_ACTION_ID_V1, 'machines.managed.list', 'machines.managed.get', 'machines.managed.birth.get', MANAGED_REFERENCES_GET_ACTION_ID_V1,
  'machines.managed.inspect', MANAGED_EXEC_ACTION_ID_V1, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, 'machines.managed.cancel',
  'machines.managed.credentials.install',
  'machines.managed.setup.skip', 'machines.setup.plan', MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_REMOVE_ACTION_ID_V1, MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1, MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1,
  'machines.managed.power.set', 'machines.managed.rebuild', 'machines.managed.resize', 'machines.managed.retention.update', 'machines.managed.delete',
  'machines.managed.controller.update', MANAGED_RETIRE_ACTION_ID_V1,
] as const;
export type ManagedMachineActionIdV1 = typeof MANAGED_MACHINE_ACTION_IDS_V1[number];

/** Only these managed roots can issue a locally opened opaque-preset provider child. */
export function isManagedOpaquePresetReviewedChildRootActionV1(actionId: string): boolean {
  return actionId === 'machines.managed.acquire'
    || actionId === 'machines.managed.bootstrap.retry'
    || actionId === 'machines.managed.inspect';
}

/** Creator mutations retain the exact admitted resource and its controller. */
export const MANAGED_CREATION_MUTATION_ACTION_IDS_V1 = ['machines.managed.cancel', 'machines.managed.setup.skip'] as const;
export function isManagedCreationMutationActionIdV1(actionId: string): actionId is typeof MANAGED_CREATION_MUTATION_ACTION_IDS_V1[number] {
  return MANAGED_CREATION_MUTATION_ACTION_IDS_V1.some(id => id === actionId);
}

/**
 * What the enrollment requester may start on its own managed resource without Manage: finish or
 * abandon creation, and Delete it after reviewing its dependencies. Home admits each one through its
 * creator owner (`requireManagedCreationAccessInTx` for Cancel and Delete); resize, Archive, controller
 * moves and power stay with Manage, except a Start (`isManagedStartV1`), which has its own rule.
 */
export const MANAGED_CREATOR_ACTION_IDS_V1 = [
  'machines.managed.bootstrap.respond', MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, 'machines.managed.cancel',
  'machines.managed.setup.skip', MACHINE_SETUP_APPLY_ACTION_ID_V1, MANAGED_REFERENCES_GET_ACTION_ID_V1, 'machines.managed.delete',
] as const;
export function isManagedCreatorActionIdV1(actionId: string): actionId is typeof MANAGED_CREATOR_ACTION_IDS_V1[number] {
  return MANAGED_CREATOR_ACTION_IDS_V1.some(id => id === actionId);
}

/** Creation and recovery consume the same reviewed enrollment policy children. */
export const MANAGED_ENROLLMENT_POLICY_CHILD_ACTION_IDS_V1 = [
  'machines.setup.adminAccess.set', 'machines.agentIsolation.preview', 'machines.agentIsolation.set',
] as const;

/** Exact child Actions of the retained creation, never a general guest grant. */
export const MANAGED_MACHINE_CREATION_CHILD_ACTION_IDS_V1 = [
  'session.spawn_new', 'workflow.run.start', 'machines.setup.plan', 'machines.setup.apply', ...MANAGED_ENROLLMENT_POLICY_CHILD_ACTION_IDS_V1,
] as const;

/** An enrolled creation continues only the same kind of Work on its guest. */
export function isManagedCreationContinuationRootV1(rootActionId: string, childActionId: string): boolean {
  if (!MANAGED_MACHINE_CREATION_CHILD_ACTION_IDS_V1.some(id => id === childActionId)) return false;
  if (rootActionId === 'machines.managed.acquire' || rootActionId === 'session.spawn_new') return childActionId !== 'workflow.run.start';
  if (rootActionId === 'workflow.run.start') return childActionId !== 'session.spawn_new';
  return isManagedEnrollmentRecoveryChildV1(rootActionId, childActionId);
}

export function isManagedEnrollmentPolicyChildActionIdV1(actionId: string): boolean {
  return MANAGED_ENROLLMENT_POLICY_CHILD_ACTION_IDS_V1.some(id => id === actionId);
}

/** Recovery completes only the retained enrollment policy, never unrelated creation effects. */
export function isManagedEnrollmentRecoveryChildV1(rootActionId: string, childActionId: string): boolean {
  const isolation = childActionId === 'machines.agentIsolation.preview' || childActionId === 'machines.agentIsolation.set';
  return rootActionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 && isManagedEnrollmentPolicyChildActionIdV1(childActionId)
    || rootActionId === 'machines.managed.inspect' && isolation;
}

/** A Start or Resume now: the one change to a computer that somebody who can't manage it may ask for. */
export function isManagedStartV1(control: Readonly<{ actionId: string; input?: unknown }>): boolean {
  const input = readRecord(control.input);
  return control.actionId === MANAGED_POWER_SET_ACTION_ID_V1 && input.when === 'now' && (input.intent === 'start' || input.intent === 'resume');
}

/** A creator can address these Actions to the controller of their own enrolled computer. */
export function isManagedCreatorLifecycleInvocationV1(invocation: Readonly<{ actionId: string; input?: unknown }>): boolean {
  return invocation.actionId === MANAGED_DELETE_ACTION_ID_V1 || invocation.actionId === MANAGED_CANCEL_ACTION_ID_V1
    || invocation.actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 || invocation.actionId === MANAGED_INSPECT_ACTION_ID_V1
    || isManagedStartV1(invocation);
}

/** Power and Delete share the admitted native-control lifecycle. */
export function isManagedPowerOrDeleteActionIdV1(actionId: string): actionId is
  'machines.managed.power.set' | 'machines.managed.delete' {
  return actionId === 'machines.managed.power.set' || actionId === 'machines.managed.delete';
}

/** Finite foreground native controls need execution authority before their first effect. */
export function isManagedAccountNativeControlInvocationV1(actionId: string, input: unknown): boolean {
  return isManagedResizeActionIdV1(actionId)
    || isManagedPowerOrDeleteActionIdV1(actionId) && readRecord(input).when === 'now';
}

/** Inspect and native controls read the retained row under their admitted root. */
export function managedAccountNativeReadEffectActionIdV1(rootActionId: string, rootInput: unknown, effectActionId: string): string {
  return effectActionId === MANAGED_GET_ACTION_ID_V1
    && (rootActionId === MANAGED_INSPECT_ACTION_ID_V1 || isManagedAccountNativeControlInvocationV1(rootActionId, rootInput))
    ? rootActionId : effectActionId;
}

/** Inventory Delete addresses a provider observation instead of a retained Machine. */
export function hasManagedInventoryDeleteTargetV1(input: unknown): boolean {
  return hasOwn(readRecord(input), 'providerInventory');
}

/** Deferred controls keep the same executor: its reconciler owns the idle wait. Home owns admission. */
export function isManagedRetainedControlInvocation(actionId: string, input: unknown): actionId is
  'machines.managed.inspect' | typeof MANAGED_EXEC_ACTION_ID_V1 | typeof MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 | 'machines.managed.power.set' | 'machines.managed.delete' | 'machines.managed.resize'
  | 'machines.managed.rebuild' | typeof MANAGED_RETENTION_UPDATE_ACTION_ID_V1 | typeof MANAGED_CREATION_MUTATION_ACTION_IDS_V1[number] {
  if (actionId === MANAGED_DELETE_ACTION_ID_V1 && hasManagedInventoryDeleteTargetV1(input)) return false;
  return actionId === 'machines.managed.inspect' || actionId === MANAGED_EXEC_ACTION_ID_V1 || actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
    || isManagedCreationMutationActionIdV1(actionId) || actionId === MANAGED_RETENTION_UPDATE_ACTION_ID_V1
    || actionId === 'machines.managed.resize' || actionId === 'machines.managed.rebuild'
    || isManagedPowerOrDeleteActionIdV1(actionId);
}

/** Managed Actions with a retained or native effect; the others read. */
export function isManagedEffectActionIdV1(actionId: string): boolean {
  return actionId === MANAGED_ACQUIRE_ACTION_ID_V1 || actionId === 'machines.managed.credentials.install'
    || isMachineSetupOperationActionIdV1(actionId) || actionId === 'machines.managed.setup.skip'
    || actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 || actionId === 'machines.managed.cancel'
    || MANAGED_CONTROL_ACTION_IDS_V1.some(control => control === actionId);
}

/** Managed Actions the Account host executes; the others run on the selected Machine. */
export function isManagedAccountPlacedActionIdV1(actionId: string): boolean {
  return actionId === 'machines.provisioners.list' || actionId === 'machines.provisioners.check'
    || actionId === 'machines.provisioners.options' || actionId === MANAGED_ACQUIRE_ACTION_ID_V1
    || actionId === 'machines.managed.list' || actionId === 'machines.managed.get' || actionId === 'machines.managed.birth.get'
    || actionId === MANAGED_REFERENCES_GET_ACTION_ID_V1 || isManagedCreationMutationActionIdV1(actionId)
    || isManagedPowerOrDeleteActionIdV1(actionId) || isManagedResizeActionIdV1(actionId) || actionId === 'machines.managed.inspect'
    || actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 || isManagedMetadataControlActionIdV1(actionId);
}

const managedComputerActionIds: ReadonlySet<string> = new Set([...MANAGED_MACHINE_ACTION_IDS_V1, ...MANAGED_CREATOR_ACTION_IDS_V1]
  .filter(id => !isMachineSetupPlanOrApplyActionIdV1(id) && !isMachineSetupOperationActionIdV1(id)));
/** Actions about a managed computer, which its input names by managed ID. Setup works on the computer it runs on. */
export function isManagedComputerActionIdV1(actionId: string): boolean {
  return managedComputerActionIds.has(actionId);
}

/** Retained managed controls can execute on either the Account or the admitted Machine. */
export function isManagedAccountOrMachineControlActionIdV1(actionId: string): boolean {
  return isManagedControlAdmissionActionIdV1(actionId)
    || actionId === MANAGED_INSPECT_ACTION_ID_V1 || actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
    || isManagedMetadataControlActionIdV1(actionId) && actionId !== MANAGED_RETIRE_ACTION_ID_V1;
}

/** Provisioning discovery and acquisition route to a Machine when a controller is selected. */
export function isManagedProvisionerPlacementActionIdV1(actionId: string): boolean {
  return actionId === 'machines.provisioners.list' || actionId === 'machines.provisioners.check'
    || actionId === 'machines.provisioners.options' || actionId === MANAGED_ACQUIRE_ACTION_ID_V1;
}

/** Private reference reads and native Setup use their owning readers, without a managed Home endpoint. */
export function isManagedActionWithoutServerTransportV1(actionId: string): boolean {
  return actionId === MANAGED_REFERENCES_GET_ACTION_ID_V1 || actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1
    || isMachineSetupOperationActionIdV1(actionId);
}

/** Managed Actions a person confirms directly in the UI; other effects follow the approval policy. */
export function isManagedDirectConfirmationActionIdV1(actionId: string): boolean {
  return actionId === MANAGED_ACQUIRE_ACTION_ID_V1
    || actionId === MANAGED_POWER_SET_ACTION_ID_V1 || actionId === 'machines.managed.retention.update'
    || actionId === 'machines.managed.controller.update' || actionId === 'machines.managed.setup.skip';
}

/** Reviewed combined setup reads retain the parent root, never a generic child permission. */
export function isMachineSetupPlanRpcChildV1(input: Readonly<{
  rootActionId?: string; effectActionId?: string; method?: string;
}>): boolean {
  return (input.rootActionId === 'machines.setup.plan' || input.rootActionId === 'machines.setup.apply'
    || input.rootActionId === 'machines.setup.remove')
    && input.effectActionId === 'machines.setup.plan' && input.method === RPC_METHODS.MACHINE_SETUP_PLAN;
}

/** Credential admission maps a native provisioning root to its declared role. */
export function readManagedProvisionerCredentialRootRoleV1(actionId: string): 'check' | 'options' | 'all' | null {
  if (actionId === 'machines.provisioners.check') return 'check';
  if (actionId === 'machines.provisioners.options') return 'options';
  return actionId === 'machines.managed.acquire' ? 'all' : null;
}

export const MANAGED_GET_ACTION_ID_V1 = 'machines.managed.get';
export const MANAGED_LIST_ACTION_ID_V1 = 'machines.managed.list';

/** These controls settle at Home and have no controller-native effect. */
export function isManagedMetadataControlActionIdV1(actionId: string): actionId is
  typeof MANAGED_RETENTION_UPDATE_ACTION_ID_V1 | typeof MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1 | typeof MANAGED_RETIRE_ACTION_ID_V1 {
  return actionId === MANAGED_RETENTION_UPDATE_ACTION_ID_V1
    || actionId === MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1 || actionId === MANAGED_RETIRE_ACTION_ID_V1;
}
