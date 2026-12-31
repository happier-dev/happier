import type { ExternalActionRequestEnvelope } from './externalActionApi.js';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, EXECUTION_RUN_WAIT_ACTION_ID_V1, isCrewRowRunActionV1, isExecutionRunStartActionIdV1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, SESSION_HANDOFF_ACTION_ID_V1, SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1,
  SESSION_OPEN_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_ACTION_IDS_V1, WORKFLOW_READ_ACTION_IDS, WORKFLOW_RUN_START_ACTION_ID_V1 } from './actionIds.js';
import { isMachineTerminalOpenOrRestartActionIdV1 } from './specs/machineTerminalActionIdsV1.js';
import { isProjectWorkerExecutionActionIdV1 } from './projectActionIdsV1.js';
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

/**
 * A Review or a request for Runs that the person's own device carries out: only its Runs are asked of the Session. A Crew
 * row's facts are read on the Machine, so a request that names one stays there.
 */
export function startsRunsFromOwnDeviceV1(actionId: string, input: unknown): boolean {
  const kind = readAgentStartActionV1(actionId)?.kind;
  return kind === 'review' || kind === 'execution_run' && readCrewRunRowSelectorV1(actionId, input) === undefined;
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

/** What another person's request names besides its target: a computer by its id, or something whose computer only the Home knows. */
export type NamedMachineV1 = Readonly<{ machineId: string }> | Readonly<{ unlocated: true }>;

/**
 * The target is where a drive executes. Its input can name further computers: the one a preview, a folder or a recording is
 * on, a pool's, the one a preset makes, a managed Machine, or whatever runs an Environment. A start can name them as well,
 * for its Agent or the files it takes along, a read for what it shows, a Stop for the work it ends, a record for where
 * something lies. So every Action counts except an App's own, which its host checks for the person there. A model a computer serves is no work there.
 */
export function readActionNamedMachinesV1(actionId: string, input: unknown, context: ActionExecutorContext): readonly NamedMachineV1[] {
  const spec = findActionSpec(actionId);
  const drives = startsOrDrivesMachineV1(actionId);
  if (!spec || spec.executionPlacement === 'client' && !drives) return [];
  const named: NamedMachineV1[] = [];
  const routed = context.externalActionTarget;
  if (routed?.kind === 'machine') {
    if (routed.project?.sessionPlacement?.kind === 'preset') named.push({ unlocated: true });
    // A drive's own target is decided with the drive, and a Stop goes wherever the Session it ends runs.
    if (isReadOutsideAppActionV1(actionId)) named.push({ machineId: routed.machineId });
  }
  // A wait repeats what the last one returned, and a Board item is only shown; a computer in there is no choice.
  const { after, ...waited } = readRecord(input);
  const { item, ...placed } = readRecord(input);
  const chosen = actionId === EXECUTION_RUN_WAIT_ACTION_ID_V1 ? waited : actionId === 'session.board.item.upsert' ? placed : input;
  visitNamedIds(chosen, (key, id) => {
    if (key === 'managedId' && id === context.defaultSessionManagedId) return;
    if (isUnlocatedIdKey(key)) named.push({ unlocated: true });
    else if (isMachineIdKey(key)) named.push({ machineId: id });
  });
  return named;
}

export function startsOrDrivesMachineV1(actionId: string): boolean {
  return isAgentStartActionV1(actionId) || hasAgentMachineDriveActionV1(actionId);
}

/** An App's own read acts for the person at that App, which its host checks. */
export function isReadOutsideAppActionV1(actionId: string): boolean {
  const spec = findActionSpec(actionId);
  return spec !== undefined && (spec.sideEffectClass === 'read' || spec.sideEffectClass === 'none') && spec.executionPlacement !== 'client';
}

/** The ids of every computer an input names, and of the pools, managed Machines and Environments that have one. */
export function listNamedComputerIdsV1(input: unknown): readonly string[] {
  const ids: string[] = [];
  visitNamedIds(input, (key, id) => {
    if (isUnlocatedIdKey(key) || isMachineIdKey(key)) ids.push(id);
  });
  return ids;
}

/** Which computer such an id stands for, only the Home knows. */
function isUnlocatedIdKey(key: string): boolean {
  return /^(?:pool|managed|environment)Ids?$/.test(key);
}

function isMachineIdKey(key: string): boolean {
  return /(?:^m|M)achineIds?$/.test(key);
}

function visitNamedIds(value: unknown, visit: (key: string, id: string) => void): void {
  if (Array.isArray(value)) { value.forEach(item => visitNamedIds(item, visit)); return; }
  for (const [key, nested] of Object.entries(readRecord(value))) {
    for (const value of Array.isArray(nested) ? nested : [nested]) {
      const id = readNonEmptyString(value);
      if (id) visit(key, id);
    }
    if (key !== 'nativeDelivery') visitNamedIds(nested, visit);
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

/**
 * A person's own terminal, Run, Project script or compute command, Session resume or answer to a waiting request can start a computer.
 * A new Session counts as a message. The `session.open` Action needs the computer only on resume.
 */
export function isManagedWakeOwnPressActionId(actionId: string): boolean {
  return isMachineTerminalOpenOrRestartActionIdV1(actionId) || isProjectWorkerExecutionActionIdV1(actionId)
    || actionId === WORKFLOW_RUN_START_ACTION_ID_V1
    || actionId === SESSION_OPEN_ACTION_ID_V1 || actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
    || isAgentStartActionV1(actionId) && actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1;
}

/** A controller carries out these starts and new Session starts under its installed Account when the requester has Use. Home decides the start. */
export function isManagedWakeStartedForRequesterActionId(actionId: string): boolean {
  return isManagedWakeOwnPressActionId(actionId) || actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
}

/** Work that keeps the requester's sign-in on the Machine and reads their Account content there. */
export function readsAccountContentOnMachineV1(actionId: string): boolean {
  return isAgentStartActionV1(actionId) || isExecutionRunStartActionIdV1(actionId) || actionId === SESSION_HANDOFF_ACTION_ID_V1
    || actionId === SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1 || actionId === WORKFLOW_RUN_START_ACTION_ID_V1
    || actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 || actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1;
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
