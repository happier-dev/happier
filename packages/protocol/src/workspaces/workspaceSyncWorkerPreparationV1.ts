import { getWorkspaceSyncWorkerCopyV1, type WorkspaceSyncPrepareBetweenResultV1, type WorkspaceSyncRelationshipV1,
  type WorkspaceSyncStatusV1 } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { readRpcErrorCode } from '../rpc/errorIdentity.js';
import { resolveWorkspaceRefV1 } from './workspaceRefResolutionV1.js';
import type { WorkspaceRefV1 } from './workspaceRefV1.js';
import { deriveWorkspaceSyncTopology, resolveWorkspaceSyncEndpoint, resolveWorkspaceSyncTransferRoute,
  type WorkspaceSyncChildMachineFacts, type WorkspaceSyncTopology, type WorkspaceSyncTransferRoute } from './workspaceSyncTopology.js';

export type WorkspaceSyncWorkerTargetBasis = Readonly<{
  source: WorkspaceRefV1;
  target: WorkspaceRefV1;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
}>;

/** Exact-Machine resolution within Sync's supported component, without effects or alternate selection. */
export function resolveWorkspaceSyncWorkerTarget(input: Readonly<{
  serverId: string;
  sourceWorkspaceRefId: string;
  targetMachineId: string;
  /** An exact workspace already chosen by the parent's admitted child plan. */
  targetWorkspaceRefId?: string;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
  /** Absent when this caller can't read them: the copy that follows then tells a conflict or a pause. */
  relationshipStatuses?: readonly WorkspaceSyncStatusV1[];
}>, computedTopology?: WorkspaceSyncTopology): (WorkspaceSyncWorkerTargetBasis & Readonly<{ ok: true }>) | Readonly<{ ok: false; errorCode: string; targetCount?: number }> {
  const source = resolveWorkspaceRefV1(input.workspaceRefs, { serverId: input.serverId, id: input.sourceWorkspaceRefId });
  if (source.kind !== 'resolved') return { ok: false, errorCode: 'workspace_ref_not_ready' };
  if (source.ref.machineId === input.targetMachineId) {
    return { ok: true, source: source.ref, target: source.ref, workspaceRefs: [source.ref], relationships: [] };
  }
  const sourceEndpoint = resolveWorkspaceSyncEndpoint({ ...input, workspace: source.ref });
  if (!sourceEndpoint.ok) return { ok: false, errorCode: sourceEndpoint.code };
  const topology = computedTopology ?? deriveWorkspaceSyncTopology(input);
  if (topology.issues.some(issue => issue.workspaceRefIds.includes(source.ref.id))) {
    return { ok: false, errorCode: 'topology_invalid' };
  }
  const component = topology.sets.find(set => set.relationships.some(relationship =>
    relationship.alphaWorkspaceRefId === sourceEndpoint.endpoint.id || relationship.betaWorkspaceRefId === sourceEndpoint.endpoint.id));
  if (!component) return { ok: false, errorCode: 'worker_copy_missing' };
  const statuses = new Map((input.relationshipStatuses ?? []).map(status => [status.relationshipId, status]));
  const matchingCopyTargets: Array<Readonly<{
    ref: WorkspaceRefV1;
    copyLinks: readonly WorkspaceSyncRelationshipV1[];
    route: WorkspaceSyncTransferRoute;
  }>> = [];
  const targets = input.workspaceRefs.flatMap(ref => {
    if (ref.serverId !== input.serverId
      || (input.targetWorkspaceRefId !== undefined && ref.id !== input.targetWorkspaceRefId)
      || ref.machineId !== input.targetMachineId) return [];
    const resolved = resolveWorkspaceSyncEndpoint({ ...input, workspace: ref });
    if (!resolved.ok) return [];
    const copyLinks = component.relationships.filter(relationship =>
      getWorkspaceSyncWorkerCopyV1(relationship)?.targetWorkspaceRefId === resolved.endpoint.id);
    if (copyLinks.length === 0) return [];
    const route = resolveWorkspaceSyncTransferRoute({ ...input, targetWorkspaceRefId: ref.id }, topology);
    const candidate = { ref, copyLinks, route };
    matchingCopyTargets.push(candidate);
    if (!copyLinks.some(relationship => relationship.enabled)) return [];
    // The parent already admitted this exact copy; replay consumes its route.
    if (input.targetWorkspaceRefId !== undefined) return [candidate];
    if (!route.ok) return route.code !== 'relationship_paused' ? [candidate] : [];
    if (!input.relationshipStatuses) return [candidate];
    return route.relationships.every(relationship => {
      const status = statuses.get(relationship.relationshipId);
      return status?.controllerMachineId === relationship.controllerMachineId
        && status.conflictCount === 0
        && (status.state === 'starting' || status.state === 'watching' || status.state === 'flushing');
    }) ? [candidate] : [];
  });
  if (targets.length !== 1) {
    if (targets.length > 1) return { ok: false, errorCode: 'workspace_sync_target_ambiguous', targetCount: targets.length };
    if (matchingCopyTargets.length > 0) {
      let hasConflicted = false;
      let hasPaused = false;
      for (const candidate of matchingCopyTargets) {
        const { copyLinks, route } = candidate;
        const inspectedLinks = route.ok && route.kind !== 'same_workspace' ? route.relationships : copyLinks;
        for (const relationship of inspectedLinks) {
          const status = statuses.get(relationship.relationshipId);
          if (status?.controllerMachineId === relationship.controllerMachineId
            && (status.state === 'conflicted' || status.conflictCount > 0)) {
            hasConflicted = true;
          }
          if (!relationship.enabled || (status?.controllerMachineId === relationship.controllerMachineId && status.state === 'paused')) {
            hasPaused = true;
          }
        }
        if (!route.ok && route.code === 'relationship_paused') hasPaused = true;
      }
      if (hasConflicted) return { ok: false, errorCode: 'workspace_sync_conflicted' };
      if (hasPaused) return { ok: false, errorCode: 'workspace_sync_paused' };
    }
    return { ok: false, errorCode: 'worker_copy_missing' };
  }
  const { ref: target, route } = targets[0]!;
  if (!route.ok) return { ok: false, errorCode: route.code };
  const routeRefs = new Set(route.relationships.flatMap(relationship =>
    [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId]));
  return { ok: true, source: source.ref, target,
    workspaceRefs: input.workspaceRefs.filter(ref => ref.serverId === input.serverId
      && (routeRefs.has(ref.id) || ref.id === source.ref.id || ref.id === target.id)),
    relationships: route.relationships, ...(input.childMachines ? { childMachines: input.childMachines } : {}) };
}

export function isWorkspaceSyncStatusClean(status: WorkspaceSyncStatusV1): boolean {
  const { alpha, beta } = status.endpointStates;
  return alpha !== null
    && beta !== null
    && alpha.connected
    && beta.connected
    && alpha.scanned
    && beta.scanned
    && alpha.scanProblemCount === 0
    && beta.scanProblemCount === 0
    && alpha.transitionProblemCount === 0
    && beta.transitionProblemCount === 0
    && status.conflictCount === 0
    && status.state !== 'paused'
    && status.state !== 'disconnected'
    && status.state !== 'conflicted'
    && status.state !== 'controller_unavailable'
    && status.state !== 'error'
    && status.state !== 'stopped';
}

export function assertWorkspaceSyncStatusClean(status: WorkspaceSyncStatusV1): WorkspaceSyncStatusV1 {
  if (!isWorkspaceSyncStatusClean(status)) {
    throw Object.assign(new Error('Workspace synchronization did not complete cleanly'), {
      code: 'workspace_sync_not_clean',
      status,
    });
  }
  return status;
}

export async function prepareWorkspaceSyncRelationship(
  sync: Readonly<{ flush(relationshipId: string, signal?: AbortSignal): Promise<WorkspaceSyncStatusV1> }>,
  relationshipId: string,
  signal?: AbortSignal,
): Promise<WorkspaceSyncStatusV1> {
  return assertWorkspaceSyncStatusClean(await sync.flush(relationshipId, signal));
}

function errorCode(error: unknown, fallback: string): string {
  return readRpcErrorCode(error) ?? (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : fallback);
}

type WorkspaceSyncPreparationSnapshot = Readonly<{
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
  topology?: WorkspaceSyncTopology;
}>;

/** Ordered, ephemeral pair/star barrier. Execute the admitted route and endpoints;
 * withdrawals apply to the next admission, while local cancellation stops this one. */
export async function prepareWorkspaceSyncBetween(input: Readonly<{
  serverId?: string;
  sourceWorkspaceRefId: string;
  targetWorkspaceRefId: string;
  /** A controller may supply the observation it just admitted, before any effect. */
  initial?: WorkspaceSyncPreparationSnapshot;
  readCurrent(): Promise<WorkspaceSyncPreparationSnapshot>;
  flush(relationshipId: string, signal: AbortSignal | undefined, admitted: Readonly<{
    relationship: WorkspaceSyncRelationshipV1; workspaceRefs: readonly WorkspaceRefV1[];
  }>): Promise<WorkspaceSyncStatusV1>;
  signal?: AbortSignal;
}>): Promise<WorkspaceSyncPrepareBetweenResultV1> {
  const initial = input.initial ?? await input.readCurrent();
  const route = resolveWorkspaceSyncTransferRoute({
    ...initial,
    serverId: input.serverId,
    sourceWorkspaceRefId: input.sourceWorkspaceRefId,
    targetWorkspaceRefId: input.targetWorkspaceRefId,
  }, initial.topology);
  if (!route.ok) return { ok: false, errorCode: route.code, completed: [], ...('relationshipId' in route ? { blockedRelationshipId: route.relationshipId } : {}) };
  if (route.kind === 'same_workspace') return { ok: true, traversed: [] };

  const completed: Extract<WorkspaceSyncPrepareBetweenResultV1, { ok: true }>['traversed'][number][] = [];
  for (const relationship of route.relationships) {
    input.signal?.throwIfAborted();
    try {
      const status = await input.flush(relationship.relationshipId, input.signal, {
        relationship,
        workspaceRefs: initial.workspaceRefs.filter(ref => ref.id === relationship.alphaWorkspaceRefId || ref.id === relationship.betaWorkspaceRefId),
      });
      assertWorkspaceSyncStatusClean(status);
      completed.push({
        relationshipId: relationship.relationshipId,
        policyDigest: relationship.contentPolicy.policyDigest,
        status,
      });
    } catch (error) {
      const status = typeof error === 'object' && error !== null && 'status' in error
        ? error.status as WorkspaceSyncStatusV1
        : undefined;
      return {
        ok: false,
        errorCode: errorCode(error, 'workspace_sync_prepare_failed'),
        completed,
        blockedRelationshipId: relationship.relationshipId,
        ...(status ? { blockedStatus: status } : {}),
      };
    }
  }
  return { ok: true, traversed: completed };
}
