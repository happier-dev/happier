import { ProjectKeywordListIdsV1Schema, type ProjectAccountOrganizationV1, type ProjectAccountRowKeyV1, type ProjectAccountKeywordListsV1, type ProjectAccountRowPayloadV1 } from './projectAccountRowsV1.js';
import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import { isEarlierProjectBaselineRefV1, projectWorkspaceRefV1, workspaceAddressFromRefV2, type SessionProjectKeyResolutionV1 } from '../workspaces/workspaceRefResolutionV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '../workspaces/workspaceSyncTopology.js';
import { isManagedWorkspaceRefV2, QualifiedProjectKeyV1Schema, WorkspaceAddressV2Schema, WorkspaceRefV2MachineWriteSchema } from '../workspaces/workspaceRefV1.js';
import { ProjectAccountWorkspaceRefKeyV1Schema } from './workspaceRefKeyV1.js';
import { ScmRepositoryIdentificationFailureV1Schema, ScmWorktreeSchema } from '../scm/workingSnapshot.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionFailureCauseV1Schema } from '../actions/actionExecutionResult.js';

export const ProjectsListOutputV1Schema = lazyZodSchema(() => {
  const workspace = WorkspaceRefV2MachineWriteSchema.shape;
  const worktree = ScmWorktreeSchema.shape;
  return z.strictObject({
    items: z.array(z.strictObject({
      ...z.pick(WorkspaceRefV2MachineWriteSchema, { serverId: true, rootPath: true, label: true }).shape,
      projectKey: z.pick(ProjectAccountWorkspaceRefKeyV1Schema, { serverId: true, id: true }),
      project: QualifiedProjectKeyV1Schema,
      keywordListIds: z.optional(ProjectKeywordListIdsV1Schema),
      keywordListRevision: z.optional(z.int().check(z.nonnegative())),
      workspaceAddress: WorkspaceAddressV2Schema,
      machineId: z.optional(workspace.machineId),
      sourceId: z.optional(workspace.id),
      hidden: z.boolean(),
      pinned: z.boolean(),
      listed: z.boolean(),
      reachable: z.nullable(z.boolean()),
      forge: workspace.repositoryIdentity,
      /** null: not looked up. */
      worktrees: z.nullable(z.array(z.strictObject({ path: worktree.path, branch: worktree.branch,
        isCurrent: worktree.isCurrent, isMain: z.nonoptional(worktree.isMain) }))),
    })),
    repositoryIdentificationFailures: z.optional(z.array(ScmRepositoryIdentificationFailureV1Schema)),
    truncated: z.boolean(),
    coverage: z.enum(['complete', 'partial', 'unknown']),
  });
});
export type ProjectsListOutputV1 = z.infer<typeof ProjectsListOutputV1Schema>;

export type ProjectListOrganizationV1 = Readonly<{
  key: Extract<ProjectAccountRowKeyV1, { kind: 'project-organization' }>;
  value: ProjectAccountOrganizationV1;
}>;
export type ProjectListKeywordListsV1 = Readonly<{
  key: Extract<ProjectAccountRowKeyV1, { kind: 'project-keyword-lists' }>;
  revision: number;
  value: ProjectAccountKeywordListsV1;
}>;
export function projectKeywordListRowsV1(rows: readonly Readonly<{ revision: number; payload: ProjectAccountRowPayloadV1 | null }>[]): ProjectListKeywordListsV1[] {
  return rows.flatMap(({ revision, payload }) => {
    if (payload?.key.kind !== 'project-keyword-lists' || !('keywordListIds' in payload.value)) return [];
    return [{ key: payload.key, revision, value: payload.value }];
  });
}
export type ProjectListGroupV1 = Readonly<{
  projectKey: QualifiedProjectKeyV1;
  hidden: boolean;
  pinned: boolean;
  /**
   * The person added this Project (owner 11-08): its organization row decides (Add/Show = `projects.visibility.set
   * {hidden:false}`); without one, a Project the person opened or set up from a Source stays listed. A folder that
   * only a Session brought waits in "From your sessions".
   */
  listed: boolean;
  items: readonly WorkspaceRefV1[];
}>;

/**
 * Every Project key a Project's Sessions, memory and usage may carry: its anchor plus each member's own id. A
 * checkout keeps the key it was stamped with when it joins or leaves a Project; the set, not a rewrite, follows it.
 */
export function projectScopeKeysV1(group: Pick<ProjectListGroupV1, 'projectKey' | 'items'>): ReadonlySet<string> {
  return scopeKeysForProject(group.projectKey.projectKey, group.items.map(ref => ref.id));
}

function scopeKeysForProject(anchor: string, memberIds: readonly string[]): ReadonlySet<string> {
  return new Set([anchor, ...memberIds]);
}

/** Expand only the selected anchors from one already admitted Home census. */
export function createProjectScopeKeyLookupV1(
  serverId: string,
  projectKeys: Iterable<string>,
  workspaceRefs: readonly WorkspaceRefV1[] | undefined,
  normalizeServerId = (id: string) => id.trim(),
): (projectKey: string) => ReadonlySet<string> {
  const membersByAnchor = new Map<string, string[]>();
  for (const key of new Set(projectKeys)) membersByAnchor.set(key, []);
  if (membersByAnchor.size > 0 && workspaceRefs?.length) {
    const home = normalizeServerId(serverId);
    for (const ref of workspaceRefs) {
      if (normalizeServerId(ref.serverId) !== home) continue;
      const anchor = projectWorkspaceRefV1(ref).projectKey;
      membersByAnchor.get(anchor)?.push(ref.id);
    }
  }
  // Request identity must survive a different census delivery order.
  const scopes = new Map([...membersByAnchor].map(([anchor, members]) =>
    [anchor, scopeKeysForProject(anchor, members.sort())] as const));
  return key => scopes.get(key) ?? scopeKeysForProject(key, []);
}

/** Stable across hydration order; comparing paths does not change their stored spelling. */
export function compareProjectWorkspaceRefsV1(a: WorkspaceRefV1, b: WorkspaceRefV1): number {
  return (b.lastOpenedAtMs ?? -1) - (a.lastOpenedAtMs ?? -1)
    || b.createdAtMs - a.createdAtMs || a.rootPath.localeCompare(b.rootPath) || a.id.localeCompare(b.id);
}

/**
 * UI and CLI group by each checkout's accepted anchor. Upstream grouping is materialized into that anchor when a
 * checkout is accepted or first learns its repository (`resolveWorkspaceProjectKeyV1`), never guessed here from
 * folder names or remotes.
 */
export function projectProjectListV1(input: Readonly<{
  serverId: string; workspaceRefs: readonly WorkspaceRefV1[];
  organizations?: readonly ProjectListOrganizationV1[];
  keywordLists?: readonly ProjectListKeywordListsV1[];
  normalizeServerId?: (id: string) => string;
  includeHidden?: boolean; includeKeywordListIds?: boolean; machineId?: string; limit?: number;
  /** `listed`: only Projects the person added (the Projects list, `projects.list`); `all` (default): every visible one. */
  listing?: 'listed' | 'all';
  coverage?: 'complete' | 'partial' | 'unknown';
}>) {
  const normalize = input.normalizeServerId ?? ((id: string) => id.trim());
  const home = normalize(input.serverId);
  const organizations = new Map((input.organizations ?? []).filter(row => normalize(row.key.serverId) === home)
    .map(row => [row.key.projectKey, row.value]));
  const refsByProject = new Map<string, WorkspaceRefV1[]>();
  const lastOpenedByProject = new Map<string, number>();
  for (const ref of input.workspaceRefs) {
    if (normalize(ref.serverId) !== home) continue;
    const anchor = projectWorkspaceRefV1(ref).projectKey;
    lastOpenedByProject.set(anchor, Math.max(lastOpenedByProject.get(anchor) ?? -1, ref.lastOpenedAtMs ?? -1));
    const refs = refsByProject.get(anchor);
    if (refs) refs.push(ref); else refsByProject.set(anchor, [ref]);
  }
  const groups: ProjectListGroupV1[] = [...refsByProject].map(([anchor, refs]) => {
    const organization = organizations.get(anchor);
    // A Project is remembered as opened as a whole, so its folders tie there. On each computer the folder it began
    // with leads them; a working copy made later, by a person, a Session or a Workflow's step, never does by itself.
    const ownFolders = new Map<string, WorkspaceRefV1>();
    for (const ref of refs) {
      const machineId = resolveWorkspaceSyncExecutionMachineIdV1(ref);
      const own = ownFolders.get(machineId);
      if (!own || isEarlierProjectBaselineRefV1(ref, own)) ownFolders.set(machineId, ref);
    }
    const isOwnFolder = (ref: WorkspaceRefV1) => ownFolders.get(resolveWorkspaceSyncExecutionMachineIdV1(ref)) === ref;
    return {
      projectKey: { serverId: input.serverId, projectKey: anchor },
      hidden: organization?.hidden === true, pinned: organization?.pinned === true,
      listed: organization ? organization.hidden !== true : refs.some(ref => ref.lastOpenedAtMs != null || ref.source !== undefined),
      items: refs.sort((a, b) => resolveWorkspaceSyncExecutionMachineIdV1(a).localeCompare(resolveWorkspaceSyncExecutionMachineIdV1(b))
        || (b.lastOpenedAtMs ?? -1) - (a.lastOpenedAtMs ?? -1)
        || Number(isOwnFolder(b)) - Number(isOwnFolder(a)) || compareProjectWorkspaceRefsV1(a, b)),
    };
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || (lastOpenedByProject.get(b.projectKey.projectKey) ?? -1) - (lastOpenedByProject.get(a.projectKey.projectKey) ?? -1)
    || a.projectKey.projectKey.localeCompare(b.projectKey.projectKey));
  const projectGroups = groups.filter(group => !group.hidden);
  const hiddenProjectGroups = groups.filter(group => group.hidden);
  const listedProjectGroups = projectGroups.filter(group => group.listed);
  const newestMember = (group: ProjectListGroupV1) => Math.max(...group.items.map(ref => ref.createdAtMs));
  const unlistedProjectGroups = projectGroups.filter(group => !group.listed)
    .sort((a, b) => newestMember(b) - newestMember(a) || a.projectKey.projectKey.localeCompare(b.projectKey.projectKey));
  const keywordLists = new Map((input.includeKeywordListIds ? input.keywordLists ?? [] : [])
    .filter(row => normalize(row.key.serverId) === home).map(row => [row.key.projectKey, row]));
  const leaves = (input.includeHidden === true ? groups : projectGroups)
    .filter(group => input.listing !== 'listed' || group.listed || group.hidden).flatMap(group => {
      const association = keywordLists.get(group.projectKey.projectKey);
      return group.items.filter(ref => input.machineId === undefined || ref.machineId === input.machineId)
        .map(ref => ({ ref, project: group.projectKey, projectKey: { serverId: ref.serverId, id: ref.id },
          ...(association ? { keywordListIds: association.value.keywordListIds, keywordListRevision: association.revision } : {}),
          workspaceAddress: workspaceAddressFromRefV2(ref), hidden: group.hidden, pinned: group.pinned, listed: group.listed,
          serverId: ref.serverId, rootPath: ref.rootPath,
          ...(!isManagedWorkspaceRefV2(ref) ? { machineId: ref.machineId } : {}),
          ...(ref.label ? { label: ref.label } : {}),
          ...(ref.source ? { sourceId: ref.source.sourceId } : {}) }));
    });
  const items = input.limit === undefined ? leaves : leaves.slice(0, input.limit);
  const truncated = items.length < leaves.length || (input.coverage ?? 'complete') !== 'complete';
  return { projectGroups, hiddenProjectGroups, listedProjectGroups, unlistedProjectGroups, items, truncated,
    coverage: truncated ? input.coverage === 'unknown' ? 'unknown' as const : 'partial' as const : 'complete' as const };
}

/** Context follows the accepted qualified Project anchor; competing Sources cannot select a writer. */
export const ProjectContextSourceResolutionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('personal') }),
  z.strictObject({ kind: z.literal('source'), sourceId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('unavailable'), failureCause: z.optional(ActionFailureCauseV1Schema) }),
]));
export type ProjectContextSourceResolutionV1 = z.infer<typeof ProjectContextSourceResolutionV1Schema>;

export function resolveProjectContextSourceV1(input: Readonly<{
  projectRef: QualifiedProjectKeyV1; workspaceRefs: readonly WorkspaceRefV1[]; organizationPresent: boolean;
}>): ProjectContextSourceResolutionV1 {
  const target = QualifiedProjectKeyV1Schema.safeParse(input.projectRef);
  if (!target.success) return { kind: 'unavailable' };
  const projection = projectProjectListV1({ serverId: target.data.serverId, workspaceRefs: input.workspaceRefs });
  const group = [...projection.projectGroups, ...projection.hiddenProjectGroups]
    .find(candidate => candidate.projectKey.projectKey === target.data.projectKey);
  if (!group && !input.organizationPresent) return { kind: 'unavailable' };
  const sources = new Set((group?.items ?? []).flatMap(ref => ref.source ? [ref.source.sourceId] : []));
  if (sources.size > 1) return { kind: 'unavailable' };
  const sourceId = sources.values().next().value;
  return sourceId === undefined ? { kind: 'personal' } : { kind: 'source', sourceId };
}

/** Source admission consumes the accepted Session identity; an unavailable census is never personal. */
export function resolveSessionProjectContextSourceV1(input: Readonly<{
  resolution: SessionProjectKeyResolutionV1; workspaceRefs: readonly WorkspaceRefV1[];
}>): ProjectContextSourceResolutionV1 {
  if (input.resolution.kind === 'none') return { kind: 'personal' };
  if (input.resolution.kind === 'unavailable') return input.resolution;
  return resolveProjectContextSourceV1({ projectRef: input.resolution.projectKey,
    workspaceRefs: input.workspaceRefs, organizationPresent: false });
}

/** Prompt inheritance starts from the Session's checkout in the same Home census. */
export function resolveSessionProjectPromptSourceV1(input: Readonly<{
  checkout: WorkspaceRefV1; workspaceRefs: readonly WorkspaceRefV1[];
}>): Exclude<ProjectContextSourceResolutionV1, { kind: 'unavailable' }> {
  if (input.checkout.source) return { kind: 'source', sourceId: input.checkout.source.sourceId };
  const inherited = resolveProjectContextSourceV1({
    projectRef: projectWorkspaceRefV1(input.checkout), workspaceRefs: input.workspaceRefs, organizationPresent: false,
  });
  // The admitted checkout is in the census, so its group exists. Competing Sources retain private prompts.
  return inherited.kind === 'unavailable' ? { kind: 'personal' } : inherited;
}
