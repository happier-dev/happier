import { areWorkspaceSyncWorkerCopyProvenancesEqual,
  getWorkspaceSyncWorkerCopyV1, WorkspaceSyncStatusV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { deriveWorkspaceSyncTopology, resolveWorkspaceSyncEndpoint, resolveWorkspaceSyncExecutionMachineIdV1, resolveWorkspaceSyncTransferRoute,
  type WorkspaceSyncChildMachineFacts, type WorkspaceSyncTopology } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectWorkspaceRefV1, resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1, WorkspaceSyncPrepareBetweenResultV1, WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol';
import { resolveWorkspaceSyncWorkerTarget, type WorkspaceSyncWorkerTargetBasis } from '@happier-dev/protocol/workspaces/workspaceSyncWorkerPreparationV1';
import type { WorkspaceSyncStatusV1 } from './workspaceSyncTypes';
import type { StoredCredentials } from '@/persistence';
import type { ProjectExecutionChoiceV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readProjectAccountRows, type ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { readWorkspaceSyncRootObjectIdentity } from './workspaceSyncRootIdentity';
import { readWorkspaceSyncChildMachineFacts } from './workspaceSyncTargetAuthority';
import { managedDevcontainerChildProjectionsEqualV1 } from '@happier-dev/protocol/machines/managed/devcontainerV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { readWebLatencyTracePoint, timeWebLatencyPhase, withWebLatencyTrace } from '@/daemon/externalActions/webLatencyTrace';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';

export { assertWorkspaceSyncStatusClean, isWorkspaceSyncStatusClean, prepareWorkspaceSyncBetween, prepareWorkspaceSyncRelationship,
  resolveWorkspaceSyncWorkerTarget, type WorkspaceSyncWorkerTargetBasis } from '@happier-dev/protocol/workspaces/workspaceSyncWorkerPreparationV1';

export type WorkspaceSyncWorkerAdmittedRouteSnapshot = Readonly<{
  serverId: string;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  childMachines: readonly WorkspaceSyncChildMachineFacts[];
  topology?: WorkspaceSyncTopology;
}>;

/** Graph observations also serve exact routes already selected before approval. */
export async function readWorkspaceSyncWorkerRouteSnapshot(input: Readonly<{
  serverId: string;
  serverHttpBaseUrl: string;
  targetMachineId: string;
  sourceWorkspaceRefId: string;
  credentials: StoredCredentials;
  authorization?: ExternalActionExecutionAuthorizationV1;
  signal?: AbortSignal;
}>): Promise<ActiveProjectAccountRowsSnapshot & Readonly<{
  childMachines: readonly WorkspaceSyncChildMachineFacts[];
}>> {
  return await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
    const snapshot = await readProjectAccountRows({ serverId: input.serverId, signal: input.signal,
      selection: { kinds: ['workspace-ref', 'relationship-graph'] },
      ...(input.authorization ? { authorization: input.authorization, effectActionId: input.authorization.binding.actionId }
        : { credentials: input.credentials }) });
    const childMachines = await readWorkspaceSyncChildMachineFacts({ ...input,
      relationshipId: input.authorization?.binding.workspaceSyncAdmission?.relationshipId,
      // A managed Workspace carries its controller in the native namespace.
      // Only physical WorkspaceRefs can carry an enrolled child Machine id.
      machineIds: snapshot.workspaceRefs.flatMap(ref => !isManagedWorkspaceRefV2(ref) && ref.serverId === input.serverId
        && (ref.id === input.sourceWorkspaceRefId || ref.machineId === input.targetMachineId) ? [ref.machineId] : []) });
    return { ...snapshot, childMachines };
  });
}

/** Every new target selection observes native usability, regardless of its entry. */
export async function readWorkspaceSyncWorkerTargetSnapshot(input: Parameters<typeof readWorkspaceSyncWorkerRouteSnapshot>[0] & Readonly<{
  readRelationshipStatuses?: (controllerMachineId: string) => Promise<readonly WorkspaceSyncStatusV1[]>;
}>): Promise<Awaited<ReturnType<typeof readWorkspaceSyncWorkerRouteSnapshot>> & Readonly<{
  relationshipStatuses: readonly WorkspaceSyncStatusV1[];
  topology?: WorkspaceSyncTopology;
}>> {
  const snapshot = await readWorkspaceSyncWorkerRouteSnapshot(input);
  const source = resolveWorkspaceRefV1(snapshot.workspaceRefs, { serverId: input.serverId, id: input.sourceWorkspaceRefId });
  if (source.kind !== 'resolved' || source.ref.machineId === input.targetMachineId) {
    return { ...snapshot, relationshipStatuses: [] };
  }
  const endpoint = resolveWorkspaceSyncEndpoint({ ...snapshot, workspace: source.ref });
  if (!endpoint.ok) return { ...snapshot, relationshipStatuses: [] };
  const topology = deriveWorkspaceSyncTopology({ ...snapshot, serverId: input.serverId });
  if (topology.issues.some(issue => issue.workspaceRefIds.includes(source.ref.id))) {
    return { ...snapshot, topology, relationshipStatuses: [] };
  }
  const component = topology.sets.find(set =>
    set.relationships.some(relationship => relationship.alphaWorkspaceRefId === endpoint.endpoint.id
      || relationship.betaWorkspaceRefId === endpoint.endpoint.id));
  if (!component?.controllerMachineId) {
    return { ...snapshot, topology, relationshipStatuses: [] };
  }
  const targetCopyEndpointIds = new Set(component.relationships.flatMap(relationship => {
    const targetRefId = getWorkspaceSyncWorkerCopyV1(relationship)?.targetWorkspaceRefId;
    return targetRefId ? [targetRefId] : [];
  }));
  const hasTargetMachineCopy = targetCopyEndpointIds.size > 0 && snapshot.workspaceRefs.some(ref => {
    if (ref.serverId !== input.serverId || ref.machineId !== input.targetMachineId) return false;
    const resolved = resolveWorkspaceSyncEndpoint({ ...snapshot, workspace: ref });
    return resolved.ok && targetCopyEndpointIds.has(resolved.endpoint.id);
  });
  if (!hasTargetMachineCopy) {
    return { ...snapshot, topology, relationshipStatuses: [] };
  }
  input.signal?.throwIfAborted();
  const controller = component.controllerMachineId;
  const readStatuses = input.readRelationshipStatuses ?? (async (machineId: string) => {
    const { callMachineRpc } = await import('@/session/transport/rpc/machineRpc');
    const response = readMachineActionRpcResult(await callMachineRpc({ credentials: input.credentials, serverUrl: input.serverHttpBaseUrl,
      machineId, method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST, request: {}, signal: input.signal }));
    return typeof response === 'object' && response !== null && 'statuses' in response && Array.isArray(response.statuses)
      ? response.statuses : [];
  });
  const relationshipStatuses = (await readStatuses(controller)).flatMap(value => {
    const parsed = WorkspaceSyncStatusV1Schema.safeParse(value);
    return parsed.success && parsed.data.controllerMachineId === controller ? [parsed.data] : [];
  });
  return { ...snapshot, topology, relationshipStatuses };
}

/** Installed finite and service consumers share the same exact route and clean preparation. */
export function createWorkspaceSyncWorkerPreparation(input: Readonly<{
  serverId: string;
  serverHttpBaseUrl: string;
  targetMachineId: string;
  credentials: StoredCredentials;
  authorization?: ExternalActionExecutionAuthorizationV1;
  prepareBetween(
    request: Readonly<{ sourceWorkspaceRefId: string; targetWorkspaceRefId: string }>,
    signal: AbortSignal,
    admittedRoute?: WorkspaceSyncWorkerAdmittedRouteSnapshot,
  ): Promise<WorkspaceSyncPrepareBetweenResultV1>;
}>) {
  const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
  const resolvedSnapshots = new WeakMap<WorkspaceSyncWorkerTargetBasis, Awaited<ReturnType<typeof readWorkspaceSyncWorkerTargetSnapshot>>>();
  const assertHomeIdentity = async (source: WorkspaceRefV1) => {
    if (!await isServerProfileHomeIdentity(input.serverId, source.serverId)) fail('target_mismatch');
  };
  const readTargetSnapshot = async (signal: AbortSignal, source: WorkspaceRefV1) => {
    await assertHomeIdentity(source);
    return await readWorkspaceSyncWorkerTargetSnapshot({ ...input, serverId: source.serverId,
      signal, sourceWorkspaceRefId: source.id });
  };
  const readRouteSnapshot = async (signal: AbortSignal, source: WorkspaceRefV1) => {
    await assertHomeIdentity(source);
    return await readWorkspaceSyncWorkerRouteSnapshot({ ...input, serverId: source.serverId,
      signal, sourceWorkspaceRefId: source.id });
  };
  return {
    resolveWorkerTarget: async ({ source, signal }: Readonly<{ source: WorkspaceRefV1; signal: AbortSignal }>): Promise<WorkspaceSyncWorkerTargetBasis> => {
      signal.throwIfAborted();
      const snapshot = await readTargetSnapshot(signal, source);
      const basis = resolveWorkspaceSyncWorkerTarget({ serverId: source.serverId,
        sourceWorkspaceRefId: source.id, targetMachineId: input.targetMachineId,
        workspaceRefs: snapshot.workspaceRefs, relationships: snapshot.relationships, childMachines: snapshot.childMachines,
        relationshipStatuses: snapshot.relationshipStatuses }, snapshot.topology);
      if (!basis.ok) return fail(basis.errorCode);
      if (basis.source.machineId !== source.machineId || basis.source.rootPath !== source.rootPath
        || basis.source.projectKey !== source.projectKey
        || projectWorkspaceRefV1(basis.target).projectKey !== projectWorkspaceRefV1(source).projectKey) fail('project_workspace_changed');
      await readWorkspaceSyncRootObjectIdentity(basis.target.rootPath);
      resolvedSnapshots.set(basis, snapshot);
      return basis;
    },
    prepareDequeue: async ({ choice, basis, signal, recheckCurrent }: Readonly<{
      workspace: WorkspaceRefV1; choice: ProjectExecutionChoiceV1; basis?: WorkspaceSyncWorkerTargetBasis; signal: AbortSignal; recheckCurrent?: boolean;
    }>): Promise<Extract<WorkspaceSyncPrepareBetweenResultV1, { ok: true }> | void> => withWebLatencyTrace(
      readWebLatencyTracePoint()?.requestId ?? input.authorization?.binding.requestId,
      () => timeWebLatencyPhase('workspaceSync.worker.prepareDequeue', async () => {
        signal.throwIfAborted();
        if (choice.kind !== 'workers') return;
        if (!basis) return fail('workspace_sync_source_unavailable');
        const cached = resolvedSnapshots.get(basis);
        resolvedSnapshots.delete(basis);
        let current: Awaited<ReturnType<typeof readWorkspaceSyncWorkerRouteSnapshot>>;
        let reusedAdmittedRoute: WorkspaceSyncWorkerAdmittedRouteSnapshot | undefined;
        let reusedTopology: WorkspaceSyncTopology | undefined;
        if (!recheckCurrent && cached) {
          await assertHomeIdentity(basis.source);
          current = cached;
          reusedTopology = cached.topology;
          reusedAdmittedRoute = {
            serverId: basis.source.serverId,
            workspaceRefs: cached.workspaceRefs.filter(ref => ref.serverId === basis.source.serverId),
            relationships: cached.relationships,
            childMachines: cached.childMachines,
            ...(cached.topology ? { topology: cached.topology } : {}),
          };
        } else {
          current = await readRouteSnapshot(signal, basis.source);
        }
        assertWorkspaceSyncWorkerTargetCurrent(basis, { ...current, serverId: basis.source.serverId }, reusedTopology);
        await readWorkspaceSyncRootObjectIdentity(basis.target.rootPath);
        const prepared = await input.prepareBetween(
          { sourceWorkspaceRefId: basis.source.id, targetWorkspaceRefId: basis.target.id },
          signal,
          reusedAdmittedRoute,
        );
        if (!prepared.ok) return fail(prepared.errorCode);
        signal.throwIfAborted();
        return prepared;
      })),
  };
}

/** Retain physical addresses and ordered edge custody; dequeue uses current approved Sync policy. */
export function assertWorkspaceSyncWorkerTargetCurrent(basis: WorkspaceSyncWorkerTargetBasis, current: Readonly<{
  serverId: string;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
}>, computedTopology?: WorkspaceSyncTopology): void {
  const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
  for (const accepted of basis.childMachines ?? []) {
    const matches = current.childMachines?.filter(fact => fact.serverId === accepted.serverId && fact.machineId === accepted.machineId) ?? [];
    if (matches.length !== 1 || matches[0]!.installationId !== accepted.installationId
      || !managedDevcontainerChildProjectionsEqualV1(matches[0]!.projection, accepted.projection)) fail('workspace_sync_child_unavailable');
  }
  for (const accepted of basis.workspaceRefs) {
    const ref = resolveWorkspaceRefV1(current.workspaceRefs, { serverId: current.serverId, id: accepted.id });
    if (ref.kind !== 'resolved' || ref.ref.machineId !== accepted.machineId
      || ref.ref.rootPath !== accepted.rootPath || ref.ref.projectKey !== accepted.projectKey) fail('workspace_ref_changed');
  }
  const route = resolveWorkspaceSyncTransferRoute({ ...current,
    sourceWorkspaceRefId: basis.source.id, targetWorkspaceRefId: basis.target.id }, computedTopology);
  if (!route.ok && route.code === 'workspace_sync_child_unavailable') fail(route.code);
  if (!route.ok || route.relationships.length !== basis.relationships.length
    || route.relationships.some((relationship, index) => {
      const accepted = basis.relationships[index]!;
      return relationship.relationshipId !== accepted.relationshipId
        || relationship.controllerMachineId !== accepted.controllerMachineId
        || relationship.alphaWorkspaceRefId !== accepted.alphaWorkspaceRefId
        || relationship.betaWorkspaceRefId !== accepted.betaWorkspaceRefId
        || !areWorkspaceSyncWorkerCopyProvenancesEqual(relationship, accepted);
    })) fail('relationship_changed');
}

/**
 * `component`: a queued spoke-to-spoke operation can depend on either edge while running on a third Machine.
 * `relationship`: only this link's own two Machines (definition-only retirement, Sync owner ruling 2026-11-24 14:32Z:
 * "ask the other Machine"); a component Machine can belong to another person, whose Machine this requester cannot read.
 */
export function resolveWorkspaceSyncRelationshipDependencyMachines(input: Readonly<{
  serverId: string;
  relationshipId: string;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  scope?: 'component' | 'relationship';
}>): string[] {
  const component = deriveWorkspaceSyncTopology(input).sets
    .find(set => set.relationships.some(relationship => relationship.relationshipId === input.relationshipId));
  if (!component) throw Object.assign(new Error('workspace_sync_dependencies_unavailable'), { code: 'workspace_sync_dependencies_unavailable' });
  const endpointIds = new Set(component.relationships
    .filter(relationship => input.scope !== 'relationship' || relationship.relationshipId === input.relationshipId)
    .flatMap(relationship => [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId]));
  return [...new Set(input.workspaceRefs.filter(ref => ref.serverId === input.serverId && endpointIds.has(ref.id))
    .map(resolveWorkspaceSyncExecutionMachineIdV1))];
}
