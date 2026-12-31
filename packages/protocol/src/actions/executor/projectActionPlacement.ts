import { PROJECT_ACTION_INPUT_SCHEMAS_V1, ProjectWorkerNoAcceptanceFailureDetailsV1Schema,
  type PROJECT_FINITE_ACTION_RPC_METHODS_V1, type ProjectWorkerNoAcceptanceFailureDetailsV1 } from '../projectActionFamily.js';
import { ProjectDefinitionInspectOutputSchema } from '../projectDefinitionActionFamily.js';
import { ProjectWorkerActionOutputSchemasV1 } from '../specs/projectWorkers.js';
import { isProjectExecutionPrimaryOnlyRefusalV1, resolveProjectExecutionChoiceV1 } from '../../workspaces/projectWorkerPreferencesV1.js';
import { machinePoolComputersV1 } from '../../machines/pools/machinePoolPlacement.js';
import { MachinePoolResolveResultV1Schema, MachinePoolViewV1Schema } from '../../machines/pools/v1.js';
import { resolveProjectMemoryDemandV1 } from '../../workspaces/projectSetup/projectMemoryDemandV1.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../actionExecutionResult.js';
import type { ActionExecutorContext } from './types.js';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1 } from '../../machines/managed/actionsV1.js';
import { resolveManagedMachineWakeStateV1 } from '../../machines/managed/resolveMachineRetentionPolicyV1.js';
import type { AdmittedActionInputById } from '../actionSpecs.js';

export type ProjectPlacementActionExecutorV1 = (actionId: 'projects.inspect' | 'projects.worker.preferences.get'
  | 'projects.worker.status' | 'machines.pools.resolve' | 'machines.pools.get' | 'machines.managed.list', input: unknown) => Promise<ActionExecuteResult>;

function failure(errorCode: string, details?: unknown): ActionExecuteFailure {
  return { ok: false, errorCode, error: errorCode, ...(details === undefined ? {} : { details }) };
}

/** Detected targets have no portability declaration. Refuse before routing or signing an original Action. */
export function readProjectScriptCallerPlacementFailureV1(input: unknown): ActionExecuteFailure | undefined {
  const script = PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].safeParse(input);
  if (script.success && script.data.selection.kind === 'native'
    && isProjectExecutionPrimaryOnlyRefusalV1({ execution: 'primary', invocation: script.data.choice })) {
    return failure('primary_only', { remedy: 'Select a named Project Script declared portable to run it on a Worker.' });
  }
}

/**
 * Reuses a target Machine explicitly admitted by the outer actionExecutor
 * (stamped via host-internal `admittedProjectActionPlacement` for this exact
 * `(actionId, machineId)`) without repeating SOURCE/Home/pool placement RPCs.
 * Never short-circuits from ambient `executionRunTargetMachineId`. Static
 * primary-only and explicit-choice guards still run locally, and the receiving
 * host retains authoritative placement review.
 * Returns null when no explicit pre-admitted placement matches.
 */
export function readAdmittedProjectActionMachineV1(args: Readonly<{
  actionId: keyof typeof PROJECT_FINITE_ACTION_RPC_METHODS_V1;
  input: unknown;
  context: Pick<ActionExecutorContext, 'admittedProjectActionPlacement' | 'executionRunTargetMachineId'>;
}>): { ok: true; machineId: string } | ActionExecuteFailure | null {
  const preAdmitted = args.context.admittedProjectActionPlacement;
  if (!preAdmitted || preAdmitted.actionId !== args.actionId) return null;
  const admittedMachineId = typeof preAdmitted.machineId === 'string'
    ? preAdmitted.machineId.trim() : '';
  if (!admittedMachineId) return null;
  const contextTargetMachineId = typeof args.context.executionRunTargetMachineId === 'string'
    ? args.context.executionRunTargetMachineId.trim() : '';
  if (contextTargetMachineId && contextTargetMachineId !== admittedMachineId) return null;
  const parsed = PROJECT_ACTION_INPUT_SCHEMAS_V1[args.actionId].safeParse(args.input);
  if (!parsed.success) return failure('invalid_parameters');
  if ('projectService' in parsed.data) return admittedMachineId === parsed.data.projectService.machineId
    ? { ok: true, machineId: admittedMachineId } : failure('target_not_local');
  const workspace = parsed.data.workspace;
  if (args.actionId === 'projects.prepare') return { ok: true, machineId: workspace.machineId };
  const choice = 'choice' in parsed.data ? parsed.data.choice : undefined;
  const primaryOnly = args.actionId === 'projects.compute.exec'
    ? 'execution' in parsed.data && parsed.data.execution === 'primary'
    : 'selection' in parsed.data && parsed.data.selection.kind === 'native';
  if (primaryOnly && (choice?.kind === 'workers' || admittedMachineId !== workspace.machineId)) {
    return failure('primary_only');
  }
  if (choice?.kind === 'primary' && admittedMachineId !== workspace.machineId) {
    return failure('override_requires_review');
  }
  if (choice?.kind === 'workers' && choice.destination.kind === 'machine'
    && choice.destination.machineId !== admittedMachineId) {
    return failure('override_requires_review');
  }
  if (choice?.kind === 'workers' && choice.destination.kind === 'pool'
    && choice.destination.selection === 'ask') {
    return failure('choice_required');
  }
  return { ok: true, machineId: admittedMachineId };
}

/** Addresses the incumbent finite Action using the same frontdoor's SOURCE reads
 * and B6 precedence/pool owners. This neither admits nor launches the target. */
async function resolveProjectActionMachine(args: Readonly<{
  actionId: keyof typeof PROJECT_FINITE_ACTION_RPC_METHODS_V1;
  input: unknown;
  context: Pick<ActionExecutorContext, 'actionRequestId' | 'executionRunTargetMachineId'>;
  executeCanonicalAction?: ProjectPlacementActionExecutorV1;
  createRequestKey: () => string;
  /** Captured original Account Home; hosted principals cannot borrow an ambient wake path. */
  homeId?: string;
  /** Optional caller hint: skips the full `machines.managed.list` wake scan when the candidate is already an online non-managed Machine. */
  isCandidateOnlineNonManagedMachine?: (machineId: string) => boolean;
}>): Promise<{ ok: true; machineId: string } | ActionExecuteFailure> {
  const { actionId, context } = args;
  const parsed = PROJECT_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(args.input);
  if (!parsed.success) return failure('invalid_parameters');
  if ('projectService' in parsed.data) {
    const { machineId } = parsed.data.projectService;
    return args.context.executionRunTargetMachineId && args.context.executionRunTargetMachineId !== machineId
      ? failure('target_not_local') : { ok: true, machineId };
  }
  const workspace = parsed.data.workspace;
  const choice = 'choice' in parsed.data ? parsed.data.choice : undefined;
  let machineId = choice?.kind === 'workers' && choice.destination.kind === 'machine'
    ? choice.destination.machineId : workspace.machineId;
  // Script worker intent requires current SOURCE declaration permission, even
  // for an exact target. Exact ad-hoc intent retains its incumbent carrier.
  if (actionId !== 'projects.prepare' && (!choice || choice.kind === 'workers' && choice.destination.kind === 'pool'
    || actionId === 'projects.script.run' && choice?.kind === 'workers'
    || 'execution' in parsed.data && parsed.data.execution === 'primary'
    || context.executionRunTargetMachineId !== undefined)) {
    const executeRead = args.executeCanonicalAction;
    if (!executeRead) return failure('project_placement_unavailable');
    const inspectionRead = executeRead('projects.inspect', { workspace, read: { kind: 'placement' } });
    const address = { serverId: workspace.serverId, refId: workspace.workspaceId };
    const preferenceRead = executeRead('projects.worker.preferences.get', { workspace: address });
    const invocationPoolId = context.executionRunTargetMachineId
      && choice?.kind === 'workers' && choice.destination.kind === 'pool'
      && choice.destination.selection === 'automatic'
      ? choice.destination.poolId : undefined;
    const poolRead = invocationPoolId ? executeRead('machines.pools.get', { poolId: invocationPoolId }) : undefined;
    const explicitWorkerMachineId = choice?.kind === 'workers' && choice.destination.kind === 'machine'
      ? choice.destination.machineId : undefined;
    const staticPrimaryOnly = ('execution' in parsed.data && parsed.data.execution === 'primary')
      || (actionId === 'projects.script.run' && (parsed.data as AdmittedActionInputById['projects.script.run']).selection.kind === 'native');
    const managedListRead = args.homeId && explicitWorkerMachineId && !staticPrimaryOnly
      && !args.isCandidateOnlineNonManagedMachine?.(explicitWorkerMachineId)
      ? executeRead('machines.managed.list', { homeId: args.homeId }) : undefined;
    // For explicit single-machine compute.exec on a known non-managed online worker,
    // overlap projects.worker.status with projects.inspect + preferences.get while
    // retaining 100% of SOURCE/preference refusal precedence and re-querying if the
    // manifest specifies a larger workspace memoryDemand.
    const initialInputMemoryDemand = 'memoryDemand' in parsed.data ? parsed.data.memoryDemand : undefined;
    const prefetchedWorkerStatus = actionId === 'projects.compute.exec'
      && explicitWorkerMachineId
      && explicitWorkerMachineId === context.executionRunTargetMachineId
      && choice?.kind === 'workers'
      && choice.destination.kind === 'machine'
      && !staticPrimaryOnly
      && !managedListRead
      ? executeRead('projects.worker.status', {
        workspace: address,
        destination: choice.destination,
        purpose: 'finite',
        ...(initialInputMemoryDemand ? { memoryDemand: initialInputMemoryDemand } : {}),
      })
      : undefined;
    // These independent reads share this invocation's captured authority. SOURCE
    // validation still owns refusal precedence; observe early Home rejections
    // until that validation decides whether their results are needed below.
    void preferenceRead.catch(() => {});
    void poolRead?.catch(() => {});
    void managedListRead?.catch(() => {});
    void prefetchedWorkerStatus?.catch(() => {});
    const inspection = await inspectionRead;
    if (!inspection.ok) return inspection;
    const opened = ProjectDefinitionInspectOutputSchema.safeParse(inspection.result);
    if (!opened.success) return failure('invalid_action_output');
    if (opened.data.definition.document?.status === 'invalid') return failure('invalid_manifest');
    const manifest = opened.data.effectiveDefinition?.effectiveManifest ?? opened.data.definition.document?.manifest;
    const script = actionId === 'projects.script.run' ? parsed.data as AdmittedActionInputById['projects.script.run'] : undefined;
    const named = script?.selection.kind === 'named' ? manifest?.scripts?.[script.selection.name] : undefined;
    if (script?.selection.kind === 'named' && !named) return failure('project_script_not_found');
    const preference = await preferenceRead;
    if (!preference.ok) return preference;
    const observed = ProjectWorkerActionOutputSchemasV1['projects.worker.preferences.get'].safeParse(preference.result);
    if (!observed.success) return failure('invalid_action_output');
    // Ask/primary need a freshly submitted exact choice under the current
    // target owner, never a silent SOURCE switch using an old confirmation.
    const unavailableReason = (reason: string) => observed.data.status === 'ready' && observed.data.preference.unavailable !== 'fail'
      ? 'choice_required' : reason;
    const workerRefusal = (reason: string, workerCopy?: ProjectWorkerNoAcceptanceFailureDetailsV1['workerCopy']) => {
      const details = observed.data.status === 'ready' ? ProjectWorkerNoAcceptanceFailureDetailsV1Schema.safeParse({
        kind: 'no_worker_can_accept', unavailable: observed.data.preference.unavailable, reason,
        ...(workerCopy ? { workerCopy } : {}),
      }) : null;
      return failure(reason === 'worker_copy_missing' || reason === 'workspace_sync_paused' || reason === 'workspace_sync_conflicted'
        ? reason : unavailableReason(reason), details?.success ? details.data : undefined);
    };
    const execution = actionId === 'projects.compute.exec' ? ('execution' in parsed.data ? parsed.data.execution ?? 'portable' : 'portable')
      : named?.execution ?? 'primary';
    let acceptedMachineMatchesInvocationPool = false;
    if (invocationPoolId && poolRead) {
      const poolResult = await poolRead;
      if (poolResult.ok) {
        const view = MachinePoolViewV1Schema.safeParse(poolResult.result);
        acceptedMachineMatchesInvocationPool = view.success
          && view.data.pool.id === invocationPoolId
          && machinePoolComputersV1(view.data.pool.members).some(member =>
            member.machineId === context.executionRunTargetMachineId
            && member.enabled
            && member.state === 'connected');
      }
    }
    const resolved = resolveProjectExecutionChoiceV1({ execution, sourceMachineId: workspace.machineId,
      adHoc: actionId === 'projects.compute.exec', invocation: choice,
      ...(script?.selection.kind === 'named' ? { scriptName: script.selection.name } : {}),
      ...(context.executionRunTargetMachineId ? { acceptedMachineId: context.executionRunTargetMachineId } : {}),
      ...(acceptedMachineMatchesInvocationPool ? { acceptedMachineMatchesInvocationPool: true } : {}),
      preference: observed.data.status === 'ready' ? { status: 'ready', value: observed.data.preference } : { status: observed.data.status },
    });
    if (resolved.status === 'refused') return failure(resolved.reason);
    if (resolved.choice.kind === 'primary') machineId = workspace.machineId;
    else {
      const memoryDemand = resolveProjectMemoryDemandV1('memoryDemand' in parsed.data ? parsed.data.memoryDemand : undefined,
        named?.memoryDemand, manifest?.workspace?.memoryDemand);
      const destination = resolved.choice.destination;
      if (destination.kind === 'pool') {
        if (destination.selection === 'ask') return failure('choice_required');
        const selection = await executeRead('machines.pools.resolve', { poolId: destination.poolId,
          requestKey: context.actionRequestId ?? args.createRequestKey(), purpose: 'finite', workspace: address,
          ...(memoryDemand ? { memoryDemand } : {}),
        });
        if (!selection.ok) return selection;
        const candidate = MachinePoolResolveResultV1Schema.safeParse(selection.result);
        if (!candidate.success) return failure('invalid_action_output');
        if (candidate.data.kind === 'unavailable') return workerRefusal(candidate.data.reason);
        if (candidate.data.kind !== 'resolved') return failure('invalid_action_output');
        machineId = candidate.data.machineId;
      } else {
        if (args.homeId && !args.isCandidateOnlineNonManagedMachine?.(destination.machineId)) {
          const inventory = await (managedListRead ?? executeRead('machines.managed.list', { homeId: args.homeId }));
          if (inventory.ok) {
            const rows = ManagedMachineActionOutputSchemasV1['machines.managed.list'].safeParse(inventory.result);
            if (!rows.success) return failure('invalid_action_output');
            const machines = rows.data.machines.map(unwrapManagedMachineReadV1);
            if (machines.some(row => row.homeId !== args.homeId)) return failure('invalid_action_output');
            const targets = machines.filter(row => row.enrolledMachineId === destination.machineId);
            const managed = targets.length === 1 ? targets[0] : undefined;
            if (managed?.wakeOnAcceptedMessage && resolveManagedMachineWakeStateV1(managed, destination.machineId)) {
              // C52 rechecks requester/controller custody and wakes this SAME finite
              // root. Guest capability/copy/load admission belongs after Running,
              // never a pre-wake RPC to a deliberately stopped guest.
              return { ok: true, machineId: destination.machineId };
            }
          }
          // Unsupported/denied managed reads cannot authorize wake. Ordinary
          // connected workers still use their existing discriminating status read.
        }
        const canReusePrefetchedStatus = prefetchedWorkerStatus !== undefined
          && destination.machineId === explicitWorkerMachineId
          && memoryDemand?.bytes === initialInputMemoryDemand?.bytes;
        const status = await (canReusePrefetchedStatus
          ? prefetchedWorkerStatus
          : executeRead('projects.worker.status', { workspace: address, destination, purpose: 'finite',
              ...(memoryDemand ? { memoryDemand } : {}),
            }));
        if (!status.ok) return status;
        const worker = ProjectWorkerActionOutputSchemasV1['projects.worker.status'].safeParse(status.result);
        if (!worker.success || worker.data.eligible && (worker.data.candidate.serverId !== workspace.serverId
          || worker.data.candidate.machineId !== destination.machineId)) return failure('invalid_action_output');
        if (!worker.data.eligible) {
          const facts = worker.data.workerCopy;
          if (facts && (facts.serverId !== workspace.serverId || facts.sourceWorkspaceRefId !== workspace.workspaceId
            || facts.sourceMachineId !== workspace.machineId || facts.targetMachineId !== destination.machineId)) return failure('invalid_action_output');
          return workerRefusal(worker.data.explanation, facts);
        }
        machineId = destination.machineId;
      }
    }
  }
  return { ok: true, machineId };
}

/** A placement refusal precedes dispatch of the requested Action, even when a read's reply was lost. */
export async function resolveProjectActionMachineV1(
  args: Parameters<typeof resolveProjectActionMachine>[0],
): ReturnType<typeof resolveProjectActionMachine> {
  const placement = await resolveProjectActionMachine(args);
  return placement.ok ? placement : { ...placement, effectAttempted: false };
}
