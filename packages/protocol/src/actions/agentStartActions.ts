import type { ExternalActionRequestEnvelope } from './externalActionApi.js';
import { ACTION_INVOKE_ACTION_ID_V1, isCrewRowRunActionV1, isExecutionRunStartActionIdV1, SESSION_HANDOFF_ACTION_ID_V1, SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_ACTION_IDS_V1, WORKFLOW_READ_ACTION_IDS, WORKFLOW_RUN_START_ACTION_ID_V1 } from './actionIds.js';
import { isMachineTerminalOpenOrRestartActionIdV1 } from './specs/machineTerminalActionIdsV1.js';
import { readNonEmptyString, readRecord } from '../inputs/inputRecords.js';
import { findActionSpec } from './actionSpecs.js';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from './workflowTriggerActionIds.js';
import { SessionSpawnNewHomePlacementV1Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import type { ActionExecutorContext, ActionMachineRuntimeDemandV1 } from './executor/types.js';
import { resolveExternalActionTargetFromInputV1 } from './externalActionTargetSelectors.js';
import { resolveMachineRpcGovernance } from '../machines/peer/mediation/rpc/governanceV1.js';
import { resolveMachineRpcRoutePolicy } from '../machines/peer/mediation/rpc/routePolicyV1.js';

/** Native Starts have their own admission; other drives use the Action runtime declaration. */
const AGENT_START_ACTIONS_V1 = {
  [SESSION_SPAWN_NEW_ACTION_ID_V1]: { kind: 'spawn_new' },
  'review.start': { kind: 'review' },
  'execution.run.start': { kind: 'execution_run', source: 'execution_run', intent: undefined },
  'subagents.plan.start': { kind: 'execution_run', source: 'subagents_plan', intent: 'plan' },
  'subagents.delegate.start': { kind: 'execution_run', source: 'subagents_delegate', intent: 'delegate' },
  'voice_agent.start': { kind: 'execution_run', source: 'voice_agent', intent: 'voice_agent' },
} as const;

type AgentStartActionV1 = typeof AGENT_START_ACTIONS_V1[keyof typeof AGENT_START_ACTIONS_V1];

export function readAgentStartActionV1(actionId: string): AgentStartActionV1 | undefined {
  return Object.hasOwn(AGENT_START_ACTIONS_V1, actionId)
    ? AGENT_START_ACTIONS_V1[actionId as keyof typeof AGENT_START_ACTIONS_V1] : undefined;
}

export function readCrewRunRowSelectorV1(actionId: string, input: unknown): string | undefined {
  return isCrewRowRunActionV1(actionId) ? readNonEmptyString(readRecord(input).crewRowId) ?? undefined : undefined;
}

type AgentMachineReachSpecV1 = NonNullable<ReturnType<typeof findActionSpec>>;

/**
 * The Agent Machine limit ("start or drive work on") covers every effect that executes, mutates or drives work on a
 * Machine. An Action that wakes a Machine, or declares `drive`, always counts; one that declares `outside` (Stop or
 * cancel of existing work, Home's own records) never does; otherwise any Machine- or Session-placed effect counts.
 */
function drivesAgentMachine(spec: AgentMachineReachSpecV1): boolean {
  if (spec.machineRuntimeDemandForInput) return true;
  if (spec.agentMachineReach) return spec.agentMachineReach === 'drive';
  const placements = spec.executionPlacements ?? [spec.executionPlacement];
  return placements.some((placement) => placement === 'machine' || placement === 'session')
    && spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'none';
}

/** Hydrate Agent policy for Actions that drive a Machine, before resolving their input. */
export function hasAgentMachineDriveActionV1(actionId: string): boolean {
  const spec = isAgentStartActionV1(actionId) ? undefined : findActionSpec(actionId);
  return spec !== undefined && drivesAgentMachine(spec);
}

/** Home's issuance mint decides reach on the saved Workflow's placement, which only Home holds. */
function hasHomeAdmittedMachinePlacement(actionId: string): boolean {
  return actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID;
}

/** A runtime demand names its target. Other drives use the Action selector or the effect's admission. */
export function readAgentMachineDriveActionV1(actionId: string, input: unknown,
  context: ActionExecutorContext): ActionMachineRuntimeDemandV1 | null {
  const spec = isAgentStartActionV1(actionId) ? undefined : findActionSpec(actionId);
  if (!spec || !drivesAgentMachine(spec) || hasHomeAdmittedMachinePlacement(actionId)) return null;
  if (spec.machineRuntimeDemandForInput) return spec.machineRuntimeDemandForInput(input, context);
  const target = resolveExternalActionTargetFromInputV1(spec.id, input, context) ?? context.externalActionTarget;
  return target?.kind === 'machine' || target?.kind === 'session'
    ? { target, ...(context.serverId ? { serverId: context.serverId } : {}) } : null;
}

/** What another person's drive or start names besides its target: a computer by its id, or something whose computer only the Home knows. */
export type NamedMachineV1 = Readonly<{ machineId: string }> | Readonly<{ unlocated: true }>;

/**
 * The target is where a drive executes. Its input can name further computers: the one a preview, a folder or a recording is
 * on, a pool's, the one a preset makes, a managed Machine, or whatever runs an Environment. A start can name them as well,
 * for its Agent or the files it takes along. A model a computer serves is no work there.
 */
export function readAgentDriveNamedMachinesV1(actionId: string, input: unknown, context: ActionExecutorContext): readonly NamedMachineV1[] {
  if (!isAgentStartActionV1(actionId) && !hasAgentMachineDriveActionV1(actionId)) return [];
  const named: NamedMachineV1[] = [];
  const request = readRecord(input);
  const routed = context.externalActionTarget;
  if (readAgentMachineDriveActionV1(actionId, input, context)?.target.kind === 'managed-machine'
    || readNonEmptyString(request.environmentId) || readNonEmptyString(readRecord(request.target).environmentId)
    || routed?.kind === 'machine' && routed.project?.sessionPlacement?.kind === 'preset') named.push({ unlocated: true });
  visitNamedIds(input, (key, id) => {
    if (key === 'poolId' || key === 'managedId') named.push({ unlocated: true });
    else if (isMachineIdKey(key)) named.push({ machineId: id });
  });
  return named;
}

/** The ids of every computer an input names, and of the pools, managed Machines and Environments that have one. */
export function listNamedComputerIdsV1(input: unknown): readonly string[] {
  const ids: string[] = [];
  visitNamedIds(input, (key, id) => {
    if (key === 'poolId' || key === 'managedId' || key === 'environmentId' || isMachineIdKey(key)) ids.push(id);
  });
  return ids;
}

function isMachineIdKey(key: string): boolean {
  return key === 'machineId' || key.endsWith('MachineId');
}

function visitNamedIds(value: unknown, visit: (key: string, id: string) => void): void {
  if (Array.isArray(value)) { value.forEach(item => visitNamedIds(item, visit)); return; }
  for (const [key, nested] of Object.entries(readRecord(value))) {
    const id = readNonEmptyString(nested);
    if (id) visit(key, id);
    else if (key !== 'nativeDelivery') visitNamedIds(nested, visit);
  }
}

/**
 * The same fact for a raw Machine RPC: an Action-bound or Action-named method is its Action (a Start included), and a method
 * without an Action carries its own row fact. An unknown Action fails closed as a drive.
 */
export function isAgentMachineDriveRpcMethodV1(method: string): boolean {
  const governance = resolveMachineRpcGovernance(method);
  const actionSpecId = resolveMachineRpcRoutePolicy(method).actionSpecId ?? governance.actionSpecId
    ?? (findActionSpec(method) ? method : undefined);
  if (!actionSpecId) return governance.agentMachineReach !== 'outside';
  if (isAgentStartActionV1(actionSpecId)) return true;
  const spec = findActionSpec(actionSpecId);
  return spec === undefined || drivesAgentMachine(spec);
}

export function isAgentStartActionV1(actionId: string): boolean {
  return readAgentStartActionV1(actionId) !== undefined;
}

/** Work that keeps the requester's sign-in on the Machine and reads their Account content there. */
export function readsAccountContentOnMachineV1(actionId: string): boolean {
  return isAgentStartActionV1(actionId) || isExecutionRunStartActionIdV1(actionId) || actionId === SESSION_HANDOFF_ACTION_ID_V1
    || actionId === SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1 || actionId === WORKFLOW_RUN_START_ACTION_ID_V1;
}

/**
 * Whether a request can start an Agent or change a Workflow, the work the Agent start rules are about. A terminal
 * counts as soon as it opens with a launch, because that can be an Agent's own screen. A plugin's Action or one this
 * version does not know also counts.
 */
export function mayStartAgentOrChangeWorkflowV1(actionId: string, input: unknown): boolean {
  if (isMachineTerminalOpenOrRestartActionIdV1(actionId)) return readRecord(input).launch !== undefined;
  return findActionSpec(actionId) === undefined || actionId === ACTION_INVOKE_ACTION_ID_V1 || readsAccountContentOnMachineV1(actionId)
    || WORKFLOW_ACTION_IDS_V1.some(id => id === actionId && !WORKFLOW_READ_ACTION_IDS.has(id));
}

/**
 * Every Action that declares a Machine drive is a drive for reach, whatever its envelope version or input:
 * an operand cannot opt out (a `session.open` without Resume intent still resumes an inactive Session).
 * A readable v1 operand only narrows the target to the exact Session or Machine it names.
 */
export function readExternalActionMachineReachTargetV1(
  actionId: string,
  envelope: ExternalActionRequestEnvelope,
  fallback?: { kind: 'machine'; machineId: string },
): Readonly<{ kind: 'machine'; machineId: string } | { kind: 'session'; sessionId: string } | { kind: 'home' } | { kind: 'unresolved' }> | null {
  if (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && envelope.v === 1
    && SessionSpawnNewHomePlacementV1Schema.safeParse(readRecord(envelope.input).sessionPlacement).success) {
    return { kind: 'home' };
  }
  const target = envelope.target ?? fallback;
  if (isAgentStartActionV1(actionId)) return target ?? { kind: 'unresolved' };
  if (!hasAgentMachineDriveActionV1(actionId) || hasHomeAdmittedMachinePlacement(actionId)) return null;
  const demand = envelope.v === 2 ? null : readAgentMachineDriveActionV1(actionId, envelope.input, {
    ...(target ? { externalActionTarget: target } : {}),
    ...(target?.kind === 'session' ? { defaultSessionId: target.sessionId } : {}),
  });
  return demand?.target.kind === 'machine' || demand?.target.kind === 'session' ? demand.target : target ?? { kind: 'unresolved' };
}
