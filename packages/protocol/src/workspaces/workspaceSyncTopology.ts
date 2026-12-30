import type { WorkspaceSyncRelationshipV1 } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { isManagedWorkspaceRefV2, type ManagedWorkspaceRefV2, type MachineWorkspaceRefV1, type WorkspaceRefV1 } from './workspaceRefV1.js';
import { createWorkspaceRefResolverV1, resolveWorkspaceRefV1, type WorkspaceRefResolutionContextV1 } from './workspaceRefResolutionV1.js';
import { isManagedDevcontainerChildProjectionCurrentV1,
  type DevcontainerChildProjectionV1 } from '../machines/managed/devcontainerV1.js';
import type { ManagedMachineV1 } from '../machines/managed/managedMachineV1.js';
import { RpcError } from '../rpc/errors.js';
import { getPathRemainderWithinBase, normalizeSessionHandoffWorkspaceRootPath } from '../sessions/control/handoff/workspaceTransferSourcePathSafety.js';

/** Native mapping from its current owner row or Home's authenticated relationship admission. */
export type WorkspaceSyncChildMachineFacts = Readonly<{
  serverId: string;
  machineId: string;
  installationId: string;
  projection: DevcontainerChildProjectionV1;
  controller: Readonly<{ machineId: string; installationId: string; available: boolean }>;
}> & (Readonly<{ managedMachine: ManagedMachineV1; admittedRelationshipId?: never }>
  | Readonly<{ managedMachine?: undefined; admittedRelationshipId: string }>);

export type WorkspaceSyncChildMachineProjection = Pick<WorkspaceSyncChildMachineFacts, 'serverId' | 'machineId' | 'projection'>;

type WorkspaceSyncEndpointContext = Readonly<{
  workspaceRefs: readonly WorkspaceRefV1[];
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
  context?: WorkspaceRefResolutionContextV1;
  /** Pre-purpose addressing only; effect owners still require physical_sync. */
  purpose?: 'physical_sync' | 'admitted_mapping';
}>;
type WorkspaceSyncEndpointUnavailable = Readonly<{ ok: false; code: 'workspace_sync_child_unavailable' }>;
export type WorkspaceSyncNamespace = Pick<MachineWorkspaceRefV1, 'serverId' | 'machineId' | 'rootPath' | 'projectKey'>
  | Pick<ManagedWorkspaceRefV2, 'v' | 'kind' | 'managedId' | 'controller' | 'machineId' | 'serverId' | 'rootPath' | 'projectKey'>;

export function isManagedWorkspaceSyncNamespaceV2(namespace: WorkspaceSyncNamespace): namespace is Extract<WorkspaceSyncNamespace, { kind: 'managed' }> {
  return isManagedWorkspaceRefV2(namespace);
}

/** The installed daemon that executes effects; a native guest never becomes a Machine. */
export function resolveWorkspaceSyncExecutionMachineIdV1(namespace: Pick<MachineWorkspaceRefV1, 'machineId'>
  | Pick<ManagedWorkspaceRefV2, 'kind' | 'controller'>): string {
  return isManagedWorkspaceRefV2(namespace) ? namespace.controller.machineId : namespace.machineId;
}

/** Current retained child identity, shared by transport and endpoint resolution. */
function readCurrentWorkspaceSyncChild(input: Readonly<{
  namespace: WorkspaceSyncNamespace;
  workspace?: WorkspaceRefV1;
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
  context?: WorkspaceRefResolutionContextV1;
}>): Readonly<{ ok: true; fact?: WorkspaceSyncChildMachineFacts }> | WorkspaceSyncEndpointUnavailable {
  const workspace = input.namespace;
  const unavailable = { ok: false as const, code: 'workspace_sync_child_unavailable' as const };
  if (isManagedWorkspaceSyncNamespaceV2(workspace)) return { ok: true };
  const facts = input.childMachines?.filter(fact => fact.serverId === workspace.serverId && fact.machineId === workspace.machineId) ?? [];
  if (facts.length === 0) return { ok: true };
  if (facts.length !== 1) return unavailable;
  const fact = facts[0]!;
  const row = fact.managedMachine;
  if (!fact.installationId || (row ? !isManagedDevcontainerChildProjectionCurrentV1({ homeId: workspace.serverId,
      machineId: workspace.machineId, managedMachine: row, projection: fact.projection }) : !fact.admittedRelationshipId)) return unavailable;
  return { ok: true, fact };
}

/** Admitted addressing selects an installed RPC recipient, never a WorkspaceRef or filesystem authority. */
export function resolveWorkspaceSyncTransportAddress(input: Readonly<{
  namespace: WorkspaceSyncNamespace;
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
  context?: WorkspaceRefResolutionContextV1;
}>): Readonly<{ ok: true; address: Readonly<{ machineId: string; installationId?: string; managedId?: string }> }> | WorkspaceSyncEndpointUnavailable {
  if (isManagedWorkspaceSyncNamespaceV2(input.namespace)) return { ok: true, address: {
    ...input.namespace.controller, managedId: input.namespace.managedId,
  } };
  const current = readCurrentWorkspaceSyncChild(input);
  if (!current.ok) return current;
  const fact = current.fact;
  return { ok: true, address: { machineId: input.namespace.machineId,
    ...(fact ? { installationId: fact.installationId } : {}) } };
}

/** Copy/flush custody stays on the workspace Machine. */
export function resolveWorkspaceSyncEndpoint(input: WorkspaceSyncEndpointContext & Readonly<{ workspace: WorkspaceRefV1 }>):
  Readonly<{ ok: true; workspace: WorkspaceRefV1; endpoint: WorkspaceRefV1 }> | WorkspaceSyncEndpointUnavailable;
/** Admitted native namespaces need no logical row in the physical writer's Account graph. */
export function resolveWorkspaceSyncEndpoint(input: WorkspaceSyncEndpointContext & Readonly<{
  namespace: WorkspaceSyncNamespace;
}>): Readonly<{ ok: true; endpoint: WorkspaceRefV1 }> | WorkspaceSyncEndpointUnavailable;
export function resolveWorkspaceSyncEndpoint(input: WorkspaceSyncEndpointContext & (
  Readonly<{ workspace: WorkspaceRefV1 }> | Readonly<{ namespace: WorkspaceSyncNamespace }>
)): Readonly<{ ok: true; workspace?: WorkspaceRefV1; endpoint: WorkspaceRefV1 }> | WorkspaceSyncEndpointUnavailable {
  const workspace = 'workspace' in input ? input.workspace : input.namespace;
  const unavailable = { ok: false as const, code: 'workspace_sync_child_unavailable' as const };
  const unchanged = 'workspace' in input ? { ok: true as const, workspace: input.workspace, endpoint: input.workspace } : unavailable;
  if (isManagedWorkspaceSyncNamespaceV2(workspace)) {
    if ('workspace' in input) return unchanged;
    const { projectKey: _projectKey, ...locator } = workspace;
    const native = resolveWorkspaceRefV1(input.workspaceRefs, locator, input.context);
    return native.kind === 'resolved' ? { ok: true, endpoint: native.ref } : unavailable;
  }
  const current = readCurrentWorkspaceSyncChild({ namespace: workspace, childMachines: input.childMachines, context: input.context,
    ...('workspace' in input ? { workspace: input.workspace } : {}) });
  if (!current.ok) return current;
  if ('workspace' in input) return unchanged;
  const { projectKey: _projectKey, ...locator } = workspace;
  const native = resolveWorkspaceRefV1(input.workspaceRefs, locator, input.context);
  return native.kind === 'resolved' ? { ok: true, endpoint: native.ref } : unavailable;
}

export type WorkspaceSyncEndpointRole = 'alpha' | 'beta';

export type WorkspaceSyncRelationshipEndpointRoles = Readonly<{
  sourceEndpointRole: WorkspaceSyncEndpointRole;
  targetEndpointRole: WorkspaceSyncEndpointRole;
}>;

export type WorkspaceSyncTransferDirection = Readonly<{
  sourceEndpointRole: WorkspaceSyncEndpointRole;
  targetEndpointRole: WorkspaceSyncEndpointRole;
}>;

export type DerivedWorkspaceSyncSet = Readonly<{
  hubWorkspaceRefId: string;
  controllerMachineId: string;
  relationships: readonly WorkspaceSyncRelationshipV1[];
}>;

export type WorkspaceSyncTopologyIssue = Readonly<{
  code: 'missing_workspace_ref' | 'ambiguous_workspace_ref' | 'invalid_workspace_ref' | 'invalid_controller' | 'duplicate_endpoint_pair' | 'unsupported_component';
  relationshipIds: readonly string[];
  workspaceRefIds: readonly string[];
}>;

export type WorkspaceSyncTopology = Readonly<{
  sets: readonly DerivedWorkspaceSyncSet[];
  issues: readonly WorkspaceSyncTopologyIssue[];
  setByWorkspaceRefId: ReadonlyMap<string, DerivedWorkspaceSyncSet>;
}>;

export type WorkspaceSyncTransferRoute =
  | Readonly<{ ok: true; kind: 'same_workspace'; relationships: readonly [] }>
  | Readonly<{
      ok: true;
      kind: 'direct' | 'via_hub';
      hubWorkspaceRefId: string;
      controllerMachineId: string;
      relationships: readonly WorkspaceSyncRelationshipV1[];
    }>
  | Readonly<{
      ok: false;
      code: 'workspace_ref_not_ready' | 'route_not_found' | 'topology_invalid' | 'workspace_sync_child_unavailable';
      workspaceRefId?: string;
    }>
  | Readonly<{
      ok: false;
      code: 'relationship_paused' | 'direction_mismatch';
      relationshipId: string;
    }>;

export function resolveWorkspaceSyncRelationshipEndpointRoles(input: Readonly<{
  mode: WorkspaceSyncRelationshipV1['mode'];
  controllerMachineId: string;
  alphaMachineId: string;
  betaMachineId: string;
}>): WorkspaceSyncRelationshipEndpointRoles | null {
  const controllerMachineId = input.controllerMachineId.trim();
  const alphaMachineId = input.alphaMachineId.trim();
  const betaMachineId = input.betaMachineId.trim();
  if (input.mode !== 'keep_both_in_sync') {
    return alphaMachineId === controllerMachineId
      ? { sourceEndpointRole: 'alpha', targetEndpointRole: 'beta' }
      : null;
  }
  // A same-Machine pair retains the established alpha-source convention.
  if (alphaMachineId === controllerMachineId) {
    return { sourceEndpointRole: 'alpha', targetEndpointRole: 'beta' };
  }
  if (betaMachineId === controllerMachineId) {
    return { sourceEndpointRole: 'beta', targetEndpointRole: 'alpha' };
  }
  return null;
}

export function resolveWorkspaceSyncRelationshipTransferDirection(input: Readonly<{
  relationship: WorkspaceSyncRelationshipV1;
  sourceWorkspaceRefId: string;
  targetWorkspaceRefId: string;
}>): WorkspaceSyncTransferDirection | null {
  const { relationship, sourceWorkspaceRefId, targetWorkspaceRefId } = input;
  if (sourceWorkspaceRefId === targetWorkspaceRefId) return null;
  const forward = sourceWorkspaceRefId === relationship.alphaWorkspaceRefId
    && targetWorkspaceRefId === relationship.betaWorkspaceRefId;
  if (forward) return { sourceEndpointRole: 'alpha', targetEndpointRole: 'beta' };
  const reverse = sourceWorkspaceRefId === relationship.betaWorkspaceRefId
    && targetWorkspaceRefId === relationship.alphaWorkspaceRefId;
  if (reverse && relationship.mode === 'keep_both_in_sync') {
    return { sourceEndpointRole: 'beta', targetEndpointRole: 'alpha' };
  }
  return null;
}

/** Group definitions by connected WorkspaceRefs before resolving their endpoints. */
export function groupWorkspaceSyncConnectedRelationships(
  relationships: readonly WorkspaceSyncRelationshipV1[],
): readonly (readonly WorkspaceSyncRelationshipV1[])[] {
  const byRef = new Map<string, WorkspaceSyncRelationshipV1[]>();
  for (const relationship of relationships) {
    for (const refId of [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId]) {
      const entries = byRef.get(refId) ?? [];
      entries.push(relationship);
      byRef.set(refId, entries);
    }
  }
  const visited = new Set<string>();
  const visitedRefs = new Set<string>();
  const components: WorkspaceSyncRelationshipV1[][] = [];
  for (const relationship of relationships) {
    if (visited.has(relationship.relationshipId)) continue;
    const component: WorkspaceSyncRelationshipV1[] = [];
    const pending = [relationship];
    visited.add(relationship.relationshipId);
    for (let index = 0; index < pending.length; index += 1) {
      const current = pending[index]!;
      component.push(current);
      for (const refId of [current.alphaWorkspaceRefId, current.betaWorkspaceRefId]) {
        if (visitedRefs.has(refId)) continue;
        visitedRefs.add(refId);
        for (const adjacent of byRef.get(refId) ?? []) {
          if (visited.has(adjacent.relationshipId)) continue;
          visited.add(adjacent.relationshipId);
          pending.push(adjacent);
        }
      }
    }
    components.push(component);
  }
  return components;
}

/** Resolve read placement from the same topology on every Action host. */
export function resolveWorkspaceSyncReadControllerV1(input: Readonly<{
  serverId: string;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  controllerMachineId?: string;
  workspaceRefId?: string;
  relationshipId?: string;
  context?: WorkspaceRefResolutionContextV1;
}>): string {
  const fail = (code: string): never => { throw Object.assign(new RpcError(code, code), { code }); };
  const resolveMany = input.workspaceRefId ? createWorkspaceRefResolverV1(input.workspaceRefs, input.context) : undefined;
  const resolveRef = (id: string) => {
    const target = { id, serverId: input.serverId };
    return resolveMany?.(target) ?? resolveWorkspaceRefV1(input.workspaceRefs, target, input.context);
  };
  const hasRef = (id: string) => resolveRef(id).kind === 'resolved';
  let resolvedController: string | undefined;
  if (input.workspaceRefId) {
    const memberId = input.workspaceRefId;
    const member = resolveRef(memberId);
    if (member.kind !== 'resolved') return fail('workspace_ref_not_ready');
    const topology = deriveWorkspaceSyncTopology(input, resolveMany);
    const matching = topology.sets.filter(set => set.relationships.some(relationship =>
      relationship.alphaWorkspaceRefId === memberId || relationship.betaWorkspaceRefId === memberId));
    if (matching.length > 1 || topology.issues.some(issue => issue.workspaceRefIds.includes(memberId))) {
      return fail('workspace_sync_topology_invalid');
    }
    const set = matching[0];
    // An enrolled checkout with no links still has a valid empty list. Its
    // Machine answers membership; it does not create a relationship or route.
    resolvedController = set?.controllerMachineId ?? resolveWorkspaceSyncExecutionMachineIdV1(member.ref);
  }
  if (input.relationshipId) {
    const relationship = input.relationships.find(entry => entry.relationshipId === input.relationshipId);
    if (!relationship || !hasRef(relationship.alphaWorkspaceRefId) || !hasRef(relationship.betaWorkspaceRefId)) {
      return fail('relationship_not_ready');
    }
    if (resolvedController && resolvedController !== relationship.controllerMachineId) return fail('relationship_changed');
    resolvedController = relationship.controllerMachineId;
  }
  if (input.controllerMachineId && resolvedController && input.controllerMachineId !== resolvedController) {
    return fail('relationship_changed');
  }
  return resolvedController ?? input.controllerMachineId ?? fail('relationship_not_ready');
}

export function deriveWorkspaceSyncTopology(input: Readonly<{
  serverId?: string;
  context?: WorkspaceRefResolutionContextV1;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
}>, resolveRef?: ReturnType<typeof createWorkspaceRefResolverV1<WorkspaceRefV1>>): WorkspaceSyncTopology {
  const setByWorkspaceRefId = new Map<string, DerivedWorkspaceSyncSet>();
  if (input.relationships.length === 0) return { sets: [], issues: [], setByWorkspaceRefId };
  const lookup = resolveRef ?? createWorkspaceRefResolverV1(input.workspaceRefs, input.context);
  const refs = new Map<string, WorkspaceRefV1>();
  const unresolvedRefs = new Map<string, 'missing' | 'ambiguous' | 'invalid'>();
  const endpointIds = new Set(input.relationships.flatMap((relationship) => [
    relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId,
  ]));
  for (const id of endpointIds) {
    const resolution = lookup({ id, serverId: input.serverId });
    if (resolution.kind === 'resolved') refs.set(id, resolution.ref);
    else unresolvedRefs.set(id, resolution.kind);
  }
  const issues: WorkspaceSyncTopologyIssue[] = [];
  const sets: DerivedWorkspaceSyncSet[] = [];
  const seenPairs = new Map<string, WorkspaceSyncRelationshipV1>();

  for (const relationship of input.relationships) {
    const missing = [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId]
      .filter((refId) => !refs.has(refId));
    if (missing.length > 0) continue;
    const pair = [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId].sort().join('\u0000');
    const previous = seenPairs.get(pair);
    if (previous) {
      issues.push({
        code: 'duplicate_endpoint_pair',
        relationshipIds: [previous.relationshipId, relationship.relationshipId],
        workspaceRefIds: [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId],
      });
    } else {
      seenPairs.set(pair, relationship);
    }
  }

  for (const component of groupWorkspaceSyncConnectedRelationships(input.relationships)) {
    const relationshipIds = component.map(({ relationshipId }) => relationshipId);
    const workspaceRefIds = [...new Set(component.flatMap((relationship) => [
      relationship.alphaWorkspaceRefId,
      relationship.betaWorkspaceRefId,
    ]))];
    for (const kind of ['missing', 'ambiguous', 'invalid'] as const) {
      const unresolvedWorkspaceRefIds = workspaceRefIds.filter((id) => unresolvedRefs.get(id) === kind);
      if (unresolvedWorkspaceRefIds.length > 0) {
        issues.push({
          code: `${kind}_workspace_ref`,
          relationshipIds,
          workspaceRefIds: unresolvedWorkspaceRefIds,
        });
      }
    }
    if (workspaceRefIds.some((id) => unresolvedRefs.has(id))) continue;
    const resolved = component.map((relationship) => {
      const alpha = refs.get(relationship.alphaWorkspaceRefId);
      const beta = refs.get(relationship.betaWorkspaceRefId);
      const roles = resolveWorkspaceSyncRelationshipEndpointRoles({
        mode: relationship.mode,
        controllerMachineId: relationship.controllerMachineId,
        alphaMachineId: resolveWorkspaceSyncExecutionMachineIdV1(alpha!),
        betaMachineId: resolveWorkspaceSyncExecutionMachineIdV1(beta!),
      });
      return { relationship, roles };
    });
    const invalidControllers = resolved.filter(({ roles }) => roles === null);
    for (const { relationship } of invalidControllers) {
      issues.push({
        code: 'invalid_controller',
        relationshipIds,
        workspaceRefIds: [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId],
      });
    }
    if (invalidControllers.length > 0) continue;

    const hubs = new Set(resolved.map(({ relationship, roles }) => (
      roles!.sourceEndpointRole === 'alpha'
        ? relationship.alphaWorkspaceRefId
        : relationship.betaWorkspaceRefId
    )));
    const controllers = new Set(component.map(({ controllerMachineId }) => controllerMachineId));
    if (hubs.size !== 1 || controllers.size !== 1) {
      issues.push({ code: 'unsupported_component', relationshipIds, workspaceRefIds });
      continue;
    }
    const hubWorkspaceRefId = [...hubs][0]!;
    const spokes = resolved.map(({ relationship, roles }) => (
      roles!.targetEndpointRole === 'alpha'
        ? relationship.alphaWorkspaceRefId
        : relationship.betaWorkspaceRefId
    ));
    if (new Set(spokes).size !== spokes.length || spokes.includes(hubWorkspaceRefId)) {
      issues.push({ code: 'unsupported_component', relationshipIds, workspaceRefIds });
      continue;
    }
    const set = {
      hubWorkspaceRefId,
      controllerMachineId: [...controllers][0]!,
      relationships: component,
    };
    sets.push(set);
    for (const id of workspaceRefIds) setByWorkspaceRefId.set(id, set);
  }

  return { sets, issues, setByWorkspaceRefId };
}

function relationshipContainsRef(relationship: WorkspaceSyncRelationshipV1, workspaceRefId: string): boolean {
  return relationship.alphaWorkspaceRefId === workspaceRefId
    || relationship.betaWorkspaceRefId === workspaceRefId;
}

/**
 * Derives the only supported transfer route from the current pair/star
 * definitions. It never searches for an alternate route after selecting a
 * component, rewrites endpoint ids, or relaxes one-way direction.
 */
export function resolveWorkspaceSyncTransferRoute(input: Readonly<{
  serverId?: string;
  context?: WorkspaceRefResolutionContextV1;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  sourceWorkspaceRefId: string;
  targetWorkspaceRefId: string;
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
}>, computedTopology?: WorkspaceSyncTopology,
  resolveRef?: ReturnType<typeof createWorkspaceRefResolverV1<WorkspaceRefV1>>): WorkspaceSyncTransferRoute {
  let sourceWorkspaceRefId = input.sourceWorkspaceRefId.trim();
  let targetWorkspaceRefId = input.targetWorkspaceRefId.trim();
  const lookup: NonNullable<typeof resolveRef> = resolveRef
    ?? (locator => resolveWorkspaceRefV1(input.workspaceRefs, locator, input.context));
  const source = lookup({ id: sourceWorkspaceRefId, serverId: input.serverId });
  if (source.kind !== 'resolved') {
    return { ok: false, code: 'workspace_ref_not_ready', workspaceRefId: sourceWorkspaceRefId };
  }
  const target = lookup({ id: targetWorkspaceRefId, serverId: input.serverId });
  if (target.kind !== 'resolved') {
    return { ok: false, code: 'workspace_ref_not_ready', workspaceRefId: targetWorkspaceRefId };
  }
  const sourceEndpoint = resolveWorkspaceSyncEndpoint({ ...input, workspace: source.ref });
  const targetEndpoint = resolveWorkspaceSyncEndpoint({ ...input, workspace: target.ref });
  if (!sourceEndpoint.ok) return sourceEndpoint;
  if (!targetEndpoint.ok) return targetEndpoint;
  sourceWorkspaceRefId = sourceEndpoint.endpoint.id;
  targetWorkspaceRefId = targetEndpoint.endpoint.id;
  if (sourceWorkspaceRefId === targetWorkspaceRefId) {
    return { ok: true, kind: 'same_workspace', relationships: [] };
  }

  const topology = computedTopology ?? deriveWorkspaceSyncTopology({
    serverId: input.serverId,
    context: input.context,
    workspaceRefs: input.workspaceRefs,
    relationships: input.relationships,
  });
  const issue = topology.issues.find((candidate) => (
    candidate.workspaceRefIds.includes(sourceWorkspaceRefId)
    || candidate.workspaceRefIds.includes(targetWorkspaceRefId)
    || candidate.relationshipIds.some((relationshipId) => {
      const relationship = input.relationships.find((entry) => entry.relationshipId === relationshipId);
      return relationship !== undefined
        && relationshipContainsRef(relationship, sourceWorkspaceRefId)
        && relationshipContainsRef(relationship, targetWorkspaceRefId);
    })
  ));
  if (issue) return { ok: false, code: 'topology_invalid' };

  const set = topology.setByWorkspaceRefId.get(sourceWorkspaceRefId);
  if (!set || set !== topology.setByWorkspaceRefId.get(targetWorkspaceRefId)) {
    return { ok: false, code: 'route_not_found' };
  }

  const direct = set.relationships.find((relationship) => (
    relationshipContainsRef(relationship, sourceWorkspaceRefId)
    && relationshipContainsRef(relationship, targetWorkspaceRefId)
  ));
  const relationships = direct
    ? [direct]
    : [
        set.relationships.find((relationship) => (
          relationshipContainsRef(relationship, sourceWorkspaceRefId)
          && relationshipContainsRef(relationship, set.hubWorkspaceRefId)
        )),
        set.relationships.find((relationship) => (
          relationshipContainsRef(relationship, set.hubWorkspaceRefId)
          && relationshipContainsRef(relationship, targetWorkspaceRefId)
        )),
      ];
  if (relationships.some((relationship) => relationship === undefined)) {
    return { ok: false, code: 'route_not_found' };
  }
  const ordered = relationships as readonly WorkspaceSyncRelationshipV1[];
  let from = sourceWorkspaceRefId;
  for (const relationship of ordered) {
    if (!relationship.enabled) {
      return { ok: false, code: 'relationship_paused', relationshipId: relationship.relationshipId };
    }
    const to = relationshipContainsRef(relationship, targetWorkspaceRefId)
      ? targetWorkspaceRefId
      : set.hubWorkspaceRefId;
    if (!resolveWorkspaceSyncRelationshipTransferDirection({
      relationship,
      sourceWorkspaceRefId: from,
      targetWorkspaceRefId: to,
    })) {
      return { ok: false, code: 'direction_mismatch', relationshipId: relationship.relationshipId };
    }
    from = to;
  }
  return {
    ok: true,
    kind: direct ? 'direct' : 'via_hub',
    hubWorkspaceRefId: set.hubWorkspaceRefId,
    controllerMachineId: set.controllerMachineId,
    relationships: ordered,
  };
}

/** Resolve the saved link and the Session's cwd beneath its source endpoint. */
export function resolveWorkspaceSyncHandoffRoute(input: Readonly<{
  serverId: string;
  sourceMachineId: string;
  sourceSessionPath: string;
  targetMachineId: string;
  targetRootPath?: string;
  relationshipId?: string;
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
  childMachines?: readonly WorkspaceSyncChildMachineFacts[];
  context?: WorkspaceRefResolutionContextV1;
}>): Readonly<
  | {
      ok: true;
      source: WorkspaceRefV1;
      target: WorkspaceRefV1;
      targetRootPath: string;
      sessionRelativeCwd: string;
      controllerMachineId: string;
      route: Extract<WorkspaceSyncTransferRoute, { ok: true }>;
    }
  | {
      ok: false;
      code: 'workspace_ref_not_ready' | 'relationship_source_mismatch' | 'relationship_target_mismatch'
        | 'workspace_sync_child_unavailable' | 'workspace_root_unsafe';
    }
> {
  const { context, relationships } = input;
  const normalizeServerId = (id: string) => context?.normalizeServerId?.(id.trim()) ?? id.trim();
  const serverId = normalizeServerId(input.serverId);
  const sourceMachineId = input.sourceMachineId.trim();
  const targetMachineId = input.targetMachineId.trim();
  if (!serverId || !sourceMachineId || !targetMachineId) return { ok: false, code: 'workspace_ref_not_ready' };

  const workspaceRefs = input.workspaceRefs.filter((ref) => normalizeServerId(ref.serverId) === serverId);
  const endpointContext = { workspaceRefs, childMachines: input.childMachines, context };
  const relationshipId = input.relationshipId?.trim();
  const selectedRelationship = relationships.find((relationship) => relationship.relationshipId === relationshipId);
  const sourceCandidates = [];
  for (const source of workspaceRefs) {
    if (source.machineId?.trim() !== sourceMachineId) continue;
    const sessionRelativeCwd = getPathRemainderWithinBase(input.sourceSessionPath, source.rootPath);
    if (sessionRelativeCwd === null) continue;
    const endpoint = resolveWorkspaceSyncEndpoint({ ...endpointContext, workspace: source });
    if (!endpoint.ok) return endpoint;
    if (selectedRelationship && endpoint.endpoint.id !== selectedRelationship.alphaWorkspaceRefId
      && endpoint.endpoint.id !== selectedRelationship.betaWorkspaceRefId) continue;
    sourceCandidates.push({ source, endpoint: endpoint.endpoint, sessionRelativeCwd });
  }
  if (sourceCandidates.length === 0) return { ok: false, code: 'relationship_source_mismatch' };

  const requestedRoot = normalizeSessionHandoffWorkspaceRootPath(input.targetRootPath);
  if (input.targetRootPath !== undefined && requestedRoot === null) return { ok: false, code: 'workspace_root_unsafe' };
  const targetResolution = requestedRoot === null ? null : resolveWorkspaceRefV1(
    workspaceRefs, { serverId, machineId: targetMachineId, rootPath: requestedRoot }, context,
  );
  const targetCandidates = targetResolution === null
    ? workspaceRefs.filter((ref) => ref.machineId?.trim() === targetMachineId)
    : targetResolution.kind === 'resolved' ? [targetResolution.ref] : [];
  // Every candidate pair reads the same rows: index them once.
  const resolveRef = createWorkspaceRefResolverV1(workspaceRefs, context);
  const topology = deriveWorkspaceSyncTopology({ serverId, workspaceRefs, relationships, context }, resolveRef);
  const routeCandidates = [];
  for (const candidate of sourceCandidates) {
    for (const target of targetCandidates) {
      const route = resolveWorkspaceSyncTransferRoute({
        ...endpointContext,
        serverId,
        relationships,
        sourceWorkspaceRefId: candidate.source.id,
        targetWorkspaceRefId: target.id,
      }, topology, resolveRef);
      if (!route.ok) {
        if (route.code === 'workspace_sync_child_unavailable') return { ok: false, code: route.code };
        continue;
      }
      if (relationshipId !== undefined && (route.kind !== 'direct' || route.relationships[0]?.relationshipId !== relationshipId)) continue;
      routeCandidates.push({ ...candidate, target, route });
    }
  }
  const firstRoute = routeCandidates[0];
  const source = firstRoute?.source ?? sourceCandidates[0]!.source;
  if ((!firstRoute && sourceCandidates.length > 1)
    || routeCandidates.some((candidate) => candidate.source.id !== source.id)) {
    return { ok: false, code: 'relationship_source_mismatch' };
  }
  const sourceRoot = normalizeSessionHandoffWorkspaceRootPath(source.rootPath);
  if (sourceRoot === null) return { ok: false, code: 'workspace_root_unsafe' };
  if (resolveWorkspaceRefV1(workspaceRefs, { serverId, machineId: sourceMachineId, rootPath: sourceRoot }, context).kind !== 'resolved') {
    return { ok: false, code: 'relationship_source_mismatch' };
  }
  if (!firstRoute || routeCandidates.length !== 1) return { ok: false, code: 'relationship_target_mismatch' };

  const { target, route, endpoint, sessionRelativeCwd } = firstRoute;
  const targetRootPath = normalizeSessionHandoffWorkspaceRootPath(target.rootPath);
  if (targetRootPath === null) return { ok: false, code: 'workspace_root_unsafe' };
  // An inferred folder must still identify this endpoint when the picker submits it.
  if (!targetResolution && resolveWorkspaceRefV1(
    workspaceRefs, { serverId, machineId: targetMachineId, rootPath: targetRootPath }, context,
  ).kind !== 'resolved') return { ok: false, code: 'relationship_target_mismatch' };
  return {
    ok: true, source, target, route, sessionRelativeCwd, targetRootPath,
    controllerMachineId: route.kind === 'same_workspace' ? resolveWorkspaceSyncExecutionMachineIdV1(endpoint) : route.controllerMachineId,
  };
}
