import { WorkspaceRefV1WriteSchema, ManagedWorkspaceRefV2WriteSchema, isManagedWorkspaceRefV2,
    type MachineWorkspaceRefV1, type ManagedWorkspaceRefV2, type WorkspaceAddressV2,
    type WorkspaceProjectFactsV1, type WorkspaceRefV1 } from './workspaceRefV1.js';
import { resolveWorkspaceRefV1, enrichWorkspaceRefV1, resolveWorkspaceProjectKeyV1, workspaceAddressFromRefV2 } from './workspaceRefResolutionV1.js';
import { readWorkspacePathSpellingV1 } from './readWorkspacePathSpellingV1.js';

/**
 * Canonical Account Project ref materialization for a daemon-resolved workspace
 * scope. Callers must supply an already-authorized canonical root; this owner
 * only assigns/reuses its stable Account identity.
 */
export function materializeWorkspaceRefForMachineRoot(
    workspaceRefs: readonly WorkspaceRefV1[],
    input: Readonly<{
        serverId: string;
        machineId: string;
        rootPath: string;
        label?: string;
        /** Host-proven native parent or copy source; only a new ref may inherit its current anchor. */
        parentWorkspace?: WorkspaceAddressV2;
        /** Main checkout root proven by the selected host SCM backend. */
        parentRootPath?: string;
        nowMs: number;
        createId: () => string;
    }> & Pick<WorkspaceProjectFactsV1, 'repositoryIdentity' | 'source'>,
): Readonly<{ workspaceRefs: readonly WorkspaceRefV1[]; workspaceRef: MachineWorkspaceRefV1; created: boolean }> {
    const serverId = input.serverId.trim();
    const machineId = input.machineId.trim();
    const rootPath = readWorkspacePathSpellingV1(input.rootPath);
    if (!serverId || !machineId || !rootPath) {
        throw Object.assign(new Error('Workspace scope is incomplete'), { code: 'workspace_ref_invalid' });
    }
    const resolution = resolveWorkspaceRefV1(workspaceRefs, { serverId, machineId, rootPath });
    if (resolution.kind === 'ambiguous') {
        throw Object.assign(new Error('Workspace scope has multiple Account identities'), { code: 'workspace_ref_ambiguous' });
    }
    if (resolution.kind === 'invalid') throw Object.assign(new Error(resolution.reason), { code: 'workspace_ref_invalid' });
    const facts = {
        ...(input.repositoryIdentity ? { repositoryIdentity: input.repositoryIdentity } : {}),
        ...(input.source ? { source: input.source } : {}),
    };
    if (resolution.kind === 'resolved') {
        const existing = resolution.ref;
        // A checkout that first learns its repository joins that repository's Project (the enrichment owner decides).
        const workspaceRef = WorkspaceRefV1WriteSchema.parse(enrichWorkspaceRefV1(existing, facts, workspaceRefs));
        const next = workspaceRefs.map(ref => ref === existing ? workspaceRef : ref);
        return Object.freeze({ workspaceRefs: Object.freeze(next), workspaceRef, created: false });
    }

    let currentRefs = workspaceRefs;
    let parentWorkspace = input.parentWorkspace;
    if (!parentWorkspace && input.parentRootPath) {
        const parent = materializeWorkspaceRefForMachineRoot(currentRefs, {
            serverId, machineId, rootPath: input.parentRootPath, ...facts,
            nowMs: input.nowMs, createId: input.createId,
        });
        currentRefs = parent.workspaceRefs;
        parentWorkspace = workspaceAddressFromRefV2(parent.workspaceRef);
    }
    const id = input.createId();
    let parentProjectKey: string | undefined;
    if (parentWorkspace) {
        const parent = resolveWorkspaceRefV1(currentRefs, { serverId, id: parentWorkspace.workspaceId });
        if (parentWorkspace.serverId !== serverId || parent.kind !== 'resolved'
            || resolveWorkspaceRefV1([parent.ref], parentWorkspace).kind !== 'resolved') {
            throw Object.assign(new Error('Parent workspace is no longer current'), { code: 'workspace_ref_not_ready' });
        }
        parentProjectKey = parent.ref.projectKey ?? parent.ref.id;
    }
    const parsed = WorkspaceRefV1WriteSchema.safeParse({
        id,
        ...facts,
        projectKey: parentProjectKey ?? resolveWorkspaceProjectKeyV1(currentRefs, { serverId, id, ...facts }),
        serverId,
        machineId,
        rootPath,
        ...(input.label?.trim() ? { label: input.label.trim() } : {}),
        createdAtMs: input.nowMs,
    });
    if (!parsed.success) {
        throw Object.assign(new Error('Workspace scope could not be materialized'), { code: 'workspace_ref_invalid' });
    }
    const next = Object.freeze([...currentRefs, parsed.data]);
    return Object.freeze({ workspaceRefs: next, workspaceRef: parsed.data, created: true });
}

/** Native filesystem identity stays qualified by its managed owner, never its routing Machine. */
export function materializeWorkspaceRefForManagedRoot(
    workspaceRefs: readonly WorkspaceRefV1[],
    input: Readonly<{
        serverId: string;
        managedId: string;
        controller: ManagedWorkspaceRefV2['controller'];
        rootPath: string;
        parentWorkspace?: WorkspaceAddressV2;
        nowMs: number;
        createId: () => string;
    }> & Pick<WorkspaceProjectFactsV1, 'repositoryIdentity'>,
): Readonly<{ workspaceRefs: readonly WorkspaceRefV1[]; workspaceRef: ManagedWorkspaceRefV2; created: boolean }> {
    const serverId = input.serverId.trim();
    const managedId = input.managedId.trim();
    const rootPath = readWorkspacePathSpellingV1(input.rootPath) ?? '';
    const controller = { machineId: input.controller.machineId.trim(), installationId: input.controller.installationId.trim() };
    const resolution = resolveWorkspaceRefV1(workspaceRefs, { v: 2, kind: 'managed', serverId, managedId, controller, rootPath });
    if (resolution.kind === 'ambiguous') {
        throw Object.assign(new Error('Workspace scope has multiple Account identities'), { code: 'workspace_ref_ambiguous' });
    }
    if (resolution.kind === 'invalid') throw Object.assign(new Error(resolution.reason), { code: 'workspace_ref_invalid' });
    const repositoryIdentity = input.repositoryIdentity;
    if (resolution.kind === 'resolved' && isManagedWorkspaceRefV2(resolution.ref)) {
        const existing = resolution.ref;
        if (!repositoryIdentity || existing.repositoryIdentity) {
            return { workspaceRefs, workspaceRef: existing, created: false };
        }
        const workspaceRef = ManagedWorkspaceRefV2WriteSchema.parse({ ...existing, repositoryIdentity });
        const next = workspaceRefs.map(ref => ref === existing ? workspaceRef : ref);
        return { workspaceRefs: Object.freeze(next), workspaceRef, created: false };
    }
    const id = input.createId();
    let projectKey = id;
    if (input.parentWorkspace) {
        const parent = resolveWorkspaceRefV1(workspaceRefs, input.parentWorkspace);
        if (input.parentWorkspace.serverId !== serverId || parent.kind !== 'resolved') {
            throw Object.assign(new Error('Parent workspace is no longer current'), { code: 'workspace_ref_not_ready' });
        }
        projectKey = parent.ref.projectKey ?? parent.ref.id;
    }
    const workspaceRef = ManagedWorkspaceRefV2WriteSchema.parse({ id, serverId, v: 2, kind: 'managed',
        managedId, controller, rootPath, projectKey, createdAtMs: input.nowMs,
        ...(repositoryIdentity ? { repositoryIdentity } : {}) });
    return { workspaceRefs: Object.freeze([...workspaceRefs, workspaceRef]), workspaceRef, created: true };
}

export type WorkspaceSyncEndpointSelectionV1 = Readonly<{
  /** Host-derived Account Home scope; never accepted as a user-entered identity. */
  serverId: string;
  sourceMachineId: string;
  sourceRootPath: string;
  targetRootPath: string;
  sourceWorkspaceRefId?: string;
  sourceAddress?: WorkspaceAddressV2;
  targetWorkspaceRefId?: string;
  purpose?: 'worker_clean_copy' | 'project_files' | 'project_files_copy_once';
}> & (Readonly<{ targetMachineId: string; targetManaged?: never }>
  | Readonly<{ targetMachineId?: never; targetManaged: Pick<ManagedWorkspaceRefV2, 'managedId' | 'controller'> }>);


/** Derive both endpoints against one Project graph before committing its Account rows. */
export function materializeWorkspaceSyncEndpointsV1(
  refs: readonly WorkspaceRefV1[],
  input: WorkspaceSyncEndpointSelectionV1,
  { nowMs, createId }: Readonly<{ nowMs(): number; createId(): string }>,
) {
  const finiteCopy = input.purpose === 'project_files_copy_once';
  const unavailable = (message: string) => Object.assign(new Error(message), { code: 'workspace_ref_not_ready' });
  const sourceAddress = input.sourceAddress;
  const first = sourceAddress
    ? (() => {
        const source = resolveWorkspaceRefV1(refs, sourceAddress);
        if (source.kind !== 'resolved' || (finiteCopy
          && (sourceAddress.serverId !== input.serverId || isManagedWorkspaceRefV2(sourceAddress)
            || isManagedWorkspaceRefV2(source.ref) || source.ref.machineId !== sourceAddress.machineId
            || source.ref.rootPath !== sourceAddress.rootPath))) {
          throw unavailable(finiteCopy
            ? 'The selected Project source is unavailable' : 'Prepared managed source is no longer current');
        }
        return { workspaceRef: source.ref, workspaceRefs: refs };
      })()
    : materializeWorkspaceRefForMachineRoot(refs, {
        serverId: input.serverId,
        machineId: input.sourceMachineId,
        rootPath: input.sourceRootPath,
        nowMs: nowMs(),
        createId: () => input.sourceWorkspaceRefId ?? createId(),
      });
  const targetInput = {
    serverId: input.serverId,
    rootPath: input.targetRootPath,
    ...(input.purpose ? { parentWorkspace: workspaceAddressFromRefV2(first.workspaceRef) } : {}),
    nowMs: nowMs(),
    createId: () => input.targetWorkspaceRefId ?? createId(),
  };
  const second = input.targetManaged
    ? materializeWorkspaceRefForManagedRoot(first.workspaceRefs, { ...targetInput, ...input.targetManaged })
    : materializeWorkspaceRefForMachineRoot(first.workspaceRefs, { ...targetInput, machineId: input.targetMachineId });
  if ((input.sourceWorkspaceRefId && first.workspaceRef.id !== input.sourceWorkspaceRefId)
    || (input.targetWorkspaceRefId && second.workspaceRef.id !== input.targetWorkspaceRefId)) {
    throw unavailable('Prepared workspace endpoint identity differs from its existing root');
  }
  return { source: first.workspaceRef, target: second.workspaceRef, targetCreated: second.created, workspaceRefs: second.workspaceRefs };
}
