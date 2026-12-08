import * as z from '../zodRuntimePolicy.js';

import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { lazyDefinition } from '../lazyZodSchema.js';
import {
  areWorkspaceSyncRelationshipDefinitionsEqual,
  areWorkspaceSyncWorkerCopyProvenancesEqual,
  WorkspaceSyncRelationshipV1Schema,
  type WorkspaceSyncRelationshipV1,
} from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { isManagedWorkspaceRefV2, WorkspaceRefV1Schema, type WorkspaceRefV1, type QualifiedProjectKeyV1 } from '../workspaces/workspaceRefV1.js';
import { createWorkspaceRefResolverV1, resolveWorkspaceRefV1 } from '../workspaces/workspaceRefResolutionV1.js';
import { projectProjectListV1 } from './projectListProjectionV1.js';
import { deriveWorkspaceSyncTopology } from '../workspaces/workspaceSyncTopology.js';

/** Opened Account-owned records. Physical revisions/envelopes belong to the row transport. */
export type ProjectAccountSnapshotV1 = Readonly<{
  workspaceRefs: readonly WorkspaceRefV1[];
  relationships: readonly WorkspaceSyncRelationshipV1[];
}>;

type IndexedProjectAccountSnapshotV1 = Readonly<{
  snapshot: ProjectAccountSnapshotV1;
  resolveRef: ReturnType<typeof createWorkspaceRefResolverV1<WorkspaceRefV1>>;
}>;

const ProjectAccountSnapshotFieldsV1Schema = lazyDefinition(() => z.strictObject({
  workspaceRefs: z._default(z.array(WorkspaceRefV1Schema), []),
  relationships: z._default(z.array(WorkspaceSyncRelationshipV1Schema), []),
}));

function indexSnapshot(
  snapshot: ProjectAccountSnapshotV1,
  issue: (path: (string | number)[], message: string) => void,
): IndexedProjectAccountSnapshotV1 {
  const resolveRef = createWorkspaceRefResolverV1(snapshot.workspaceRefs);
  snapshot.workspaceRefs.forEach((ref, index) => {
    if (resolveRef({ id: ref.id, serverId: ref.serverId }).kind !== 'resolved') {
      issue(['workspaceRefs', index, 'id'], 'qualified workspace reference id must be unique');
    }
  });
  const relationshipIds = new Set<string>();
  snapshot.relationships.forEach((relationship, index) => {
    if (relationshipIds.has(relationship.relationshipId)) {
      issue(['relationships', index, 'relationshipId'], 'workspace relationship id must be unique');
    }
    relationshipIds.add(relationship.relationshipId);
    const alpha = resolveRef({ id: relationship.alphaWorkspaceRefId });
    const beta = resolveRef({ id: relationship.betaWorkspaceRefId });
    for (const [field, resolution] of [['alphaWorkspaceRefId', alpha], ['betaWorkspaceRefId', beta]] as const) {
      if (resolution.kind !== 'resolved') {
        issue(['relationships', index, field], 'workspace relationship reference must exist unambiguously');
      }
    }
    if (alpha.kind === 'resolved' && beta.kind === 'resolved' && alpha.ref.serverId.trim() !== beta.ref.serverId.trim()) {
      issue(['relationships', index], 'workspace relationship references must share a Home');
    }
  });
  return { snapshot, resolveRef };
}

export const ProjectAccountSnapshotV1Schema = lazyDefinition(() => ProjectAccountSnapshotFieldsV1Schema.check(
  z.superRefine((snapshot, context) => {
    indexSnapshot(snapshot, (path, message) => context.addIssue({ code: 'custom', path, message }));
  }),
));

const indexParsedSnapshot = z.transform((snapshot: z.output<typeof ProjectAccountSnapshotFieldsV1Schema>, context) =>
  indexSnapshot(snapshot, (path, message) => context.issues.push({ code: 'custom', input: snapshot, path, message })));
const IndexedProjectAccountSnapshotV1Schema = lazyDefinition(() => z.pipe(ProjectAccountSnapshotFieldsV1Schema, indexParsedSnapshot));
const StoredProjectAccountSnapshotV1Schema = lazyDefinition(() => createStoredReadSchema(IndexedProjectAccountSnapshotV1Schema));

/** Malformed known records refuse; historical extras are projected away without choosing a duplicate. */
export function parseProjectAccountSnapshotV1(raw: unknown): ProjectAccountSnapshotV1 {
  return parseIndexedProjectAccountSnapshotV1(raw).snapshot;
}

/** Carry the parsed census's exact-reference lookup through one Account operation. */
export function parseIndexedProjectAccountSnapshotV1(raw: unknown): IndexedProjectAccountSnapshotV1 {
  return StoredProjectAccountSnapshotV1Schema.parse(raw);
}

/** A complete private-row read owns Project references; retained organization preferences are not anchors. */
export function resolveProjectAccountReferenceV1(
  snapshot: Pick<ProjectAccountSnapshotV1, 'workspaceRefs'>,
  project: QualifiedProjectKeyV1,
  normalizeServerId?: (id: string) => string,
): 'referenced' | 'unreferenced' {
  const projection = projectProjectListV1({ serverId: project.serverId, workspaceRefs: snapshot.workspaceRefs, normalizeServerId });
  return projection.projectGroups.some(group => group.projectKey.projectKey === project.projectKey) ? 'referenced' : 'unreferenced';
}

/** Forget is metadata-only and idempotent; even paused links retain their endpoints. */
export function resolveProjectAccountWorkspaceRefRemovalV1(
  snapshot: Readonly<{ workspaceRefs: readonly WorkspaceRefV1[]; relationships: readonly Pick<WorkspaceSyncRelationshipV1,
    'relationshipId' | 'alphaWorkspaceRefId' | 'betaWorkspaceRefId'>[] }>,
  input: Readonly<{ serverId: string; workspaceRefId: string }>,
  context?: Parameters<typeof resolveWorkspaceRefV1>[2],
): readonly WorkspaceRefV1[] {
  const result = resolveWorkspaceRefV1(snapshot.workspaceRefs, { serverId: input.serverId.trim(), id: input.workspaceRefId.trim() }, context);
  if (result.kind === 'missing') return snapshot.workspaceRefs;
  if (result.kind !== 'resolved') throw Object.assign(new Error(`workspace_ref_${result.kind}`), { code: `workspace_ref_${result.kind}` });
  const relationshipIds = snapshot.relationships.filter(link => link.alphaWorkspaceRefId.trim() === result.ref.id.trim() || link.betaWorkspaceRefId.trim() === result.ref.id.trim())
    .map(link => link.relationshipId);
  if (relationshipIds.length > 0) throw Object.assign(new Error('workspace_ref_in_use'), { code: 'workspace_ref_in_use', relationshipIds });
  return snapshot.workspaceRefs.filter(ref => ref !== result.ref);
}

/** The sole opened-record identity/topology admission owner for UI and CLI semantic mutations. */
export function assertProjectAccountSnapshotTransition(
  previous: ProjectAccountSnapshotV1,
  next: ProjectAccountSnapshotV1,
): void {
  const previousIndex = IndexedProjectAccountSnapshotV1Schema.parse({ workspaceRefs: previous.workspaceRefs, relationships: previous.relationships });
  const nextIndex = IndexedProjectAccountSnapshotV1Schema.parse({ workspaceRefs: next.workspaceRefs, relationships: next.relationships });
  assertIndexedProjectAccountSnapshotTransition(
    { ...previousIndex, snapshot: previous },
    { ...nextIndex, snapshot: next },
  );
}

/** Admit a proposal whose previous and next snapshots were already opened by the parser. */
export function assertIndexedProjectAccountSnapshotTransition(
  { snapshot: previous, resolveRef: resolvePreviousRef }: IndexedProjectAccountSnapshotV1,
  { snapshot: next, resolveRef: resolveNextRef }: IndexedProjectAccountSnapshotV1,
): void {
  for (const previousRef of previous.workspaceRefs) {
    const nextResolution = resolveNextRef({ id: previousRef.id, serverId: previousRef.serverId });
    // A checkout's Project may change (owner 11-08: Group/Separate, or its repository first arriving); its exact
    // execution target and root never do, and an explicit Project key is never dropped.
    if (nextResolution.kind === 'resolved'
      && (isManagedWorkspaceRefV2(previousRef) !== isManagedWorkspaceRefV2(nextResolution.ref)
        || (isManagedWorkspaceRefV2(previousRef) && isManagedWorkspaceRefV2(nextResolution.ref)
          ? nextResolution.ref.managedId !== previousRef.managedId
            || nextResolution.ref.controller.machineId !== previousRef.controller.machineId
            || nextResolution.ref.controller.installationId !== previousRef.controller.installationId
          : nextResolution.ref.machineId !== previousRef.machineId)
        || nextResolution.ref.rootPath !== previousRef.rootPath
        || (previousRef.projectKey !== undefined && nextResolution.ref.projectKey === undefined))) {
      throw Object.assign(new Error('Workspace identity cannot be rebound'), { code: 'workspace_ref_in_use' });
    }
  }
  const previousRelationships = new Map(previous.relationships.map((relationship) => [relationship.relationshipId, relationship] as const));
  for (const relationship of next.relationships) {
    const prior = previousRelationships.get(relationship.relationshipId);
    if (prior && (!areWorkspaceSyncRelationshipDefinitionsEqual(prior, relationship)
      || !areWorkspaceSyncWorkerCopyProvenancesEqual(prior, relationship))) {
      throw Object.assign(new Error('Workspace relationship immutable definition cannot change'), { code: 'relationship_definition_conflict' });
    }
    if (prior) {
      for (const refId of [prior.alphaWorkspaceRefId, prior.betaWorkspaceRefId]) {
        const previousResolution = resolvePreviousRef({ id: refId });
        if (previousResolution.kind === 'resolved'
          && resolveNextRef({ id: previousResolution.ref.id, serverId: previousResolution.ref.serverId }).kind !== 'resolved') {
          throw Object.assign(new Error('Workspace identity cannot be rebound'), { code: 'workspace_ref_in_use' });
        }
      }
    }
  }
  const requiringAdmission = next.relationships.filter((relationship) => {
    const prior = previousRelationships.get(relationship.relationshipId);
    return !prior || (!prior.enabled && relationship.enabled);
  });
  if (requiringAdmission.length === 0) return;

  const topology = deriveWorkspaceSyncTopology({
    workspaceRefs: next.workspaceRefs,
    relationships: next.relationships,
  }, resolveNextRef);
  const nextByRef = new Map<string, Set<string>>();
  const nextByRelationship = new Map(next.relationships.map((relationship) => [relationship.relationshipId, relationship] as const));
  for (const relationship of next.relationships) {
    for (const refId of [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId]) {
      const ids = nextByRef.get(refId) ?? new Set<string>();
      ids.add(relationship.relationshipId);
      nextByRef.set(refId, ids);
    }
  }
  const affected = new Set(requiringAdmission.map((relationship) => relationship.relationshipId));
  const pending = [...affected];
  const visitedRefs = new Set<string>();
  for (let index = 0; index < pending.length; index += 1) {
    const relationship = nextByRelationship.get(pending[index]);
    if (!relationship) continue;
    for (const refId of [relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId]) {
      if (visitedRefs.has(refId)) continue;
      visitedRefs.add(refId);
      for (const adjacentId of nextByRef.get(refId) ?? []) {
        if (affected.has(adjacentId)) continue;
        affected.add(adjacentId);
        pending.push(adjacentId);
      }
    }
  }
  const issues = topology.issues.filter((issue) => issue.relationshipIds.some((id) => affected.has(id)));
  if (issues.length > 0) {
    throw Object.assign(new Error('Workspace sync topology is unsupported'), { code: 'workspace_sync_topology_invalid', issues });
  }
}
