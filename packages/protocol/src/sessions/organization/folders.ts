import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';
import { SessionFolderWorkspaceRefV1Schema, SessionFolderWorkspaceRefV1StoredSchema, type SessionFolderWorkspaceRefV1 } from '../folders/folderSettings.js';
import { createProjectAnchorOfKeyV1, createWorkspaceRefResolverV1, normalizeWorkspaceRootPathV1,
  projectWorkspaceRefV1, type WorkspaceRefResolutionContextV1 } from '../../workspaces/workspaceRefResolutionV1.js';
import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '../../workspaces/workspaceRefV1.js';
import { readSessionDirectoryKind } from '../metadata/sessionDirectoryV1.js';
import { resolveSessionWorkspaceRootForMachine } from '../metadata/sessionWorkspaceLocationV1.js';

import {
  SESSION_ORGANIZATION_MAX_ID_LENGTH,
  SESSION_ORGANIZATION_MAX_KEY_LENGTH,
  SESSION_ORGANIZATION_MAX_SORT_KEY_LENGTH,
} from './constants.js';
import {
  SessionOrganizationContentEnvelopeSchema,
  SessionOrganizationDisplayStateSchema,
} from './contentSchemas.js';

const SessionOrganizationFolderIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)));
const SessionOrganizationFolderKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_KEY_LENGTH)));
const SessionOrganizationSessionIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)));
const SessionOrganizationSortKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_SORT_KEY_LENGTH)));

/** Account-level section identity; assignments keep the same Home-local folder id. */
export const QualifiedSessionSectionV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: z.string().check(z.trim(), z.minLength(1)),
  sectionId: SessionOrganizationFolderIdSchema,
}));
export type QualifiedSessionSectionV1 = z.infer<typeof QualifiedSessionSectionV1Schema>;

export const SessionOrganizationLockedReasonV1Schema = lazyZodSchema(() => z.enum([
  'account_key_unavailable', 'content_unreadable', 'invalid_stored_display', 'storage_mode_mismatch',
]));
export type SessionOrganizationLockedReasonV1 = z.infer<typeof SessionOrganizationLockedReasonV1Schema>;

export const SessionSectionDisplayV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.trim(), z.minLength(1)),
  icon: z.nullable(z.string().check(z.trim(), z.minLength(1))),
}));
export type SessionSectionDisplayV1 = z.infer<typeof SessionSectionDisplayV1Schema>;

export const SessionSectionDisplayStateV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available'), value: SessionSectionDisplayV1Schema }),
  z.strictObject({ status: z.literal('locked'), reason: SessionOrganizationLockedReasonV1Schema }),
]));
export type SessionSectionDisplayStateV1 = z.infer<typeof SessionSectionDisplayStateV1Schema>;

export const SessionSectionV1Schema = lazyZodSchema(() => z.strictObject({
  sectionId: SessionOrganizationFolderIdSchema,
  parentId: z.nullable(SessionOrganizationFolderIdSchema),
  project: z.nullable(SessionFolderWorkspaceRefV1Schema),
  displayState: SessionSectionDisplayStateV1Schema,
  sortKey: z.nullable(SessionOrganizationSortKeySchema),
}));
export type SessionSectionV1 = z.infer<typeof SessionSectionV1Schema>;

export function compareSessionSectionOrderV1(
  left: Pick<SessionSectionV1, 'sectionId' | 'sortKey'>,
  right: Pick<SessionSectionV1, 'sectionId' | 'sortKey'>,
  compareIds: (left: string, right: string) => number = compareSectionIds,
): number {
  if (left.sortKey === null && right.sortKey !== null) return 1;
  if (left.sortKey !== null && right.sortKey === null) return -1;
  if (left.sortKey !== right.sortKey) return (left.sortKey ?? '') < (right.sortKey ?? '') ? -1 : 1;
  return compareIds(left.sectionId, right.sectionId);
}

/** Keep the import cohort's relative order, including ties and the null-key tail. */
export function normalizeLegacySessionFolderSortKeysV1<T extends Readonly<{
  folderId?: string;
  folderKey: string;
  sortKey: string | null;
}>>(folders: readonly T[]): readonly T[] {
  // 0.2.6-dev.138 emitted eight decimal digits for every reordered sibling.
  if (!folders.some(folder => folder.sortKey !== null && /^\d{8}$/.test(folder.sortKey))) return folders;
  const orderView = (folder: T) => ({ sectionId: folder.folderId ?? folder.folderKey, sortKey: folder.sortKey });
  const ordered = folders.slice().sort((left, right) => compareSessionSectionOrderV1(orderView(left), orderView(right)));
  const keys = generateNKeysBetween(null, null, ordered.length);
  const keysByFolder = new Map(ordered.map((folder, index) => [folder, keys[index]!]));
  // The import writer still needs parents before children.
  return folders.map(folder => ({ ...folder, sortKey: keysByFolder.get(folder)! }));
}

function compareSectionIds(left: string, right: string): number {
  return left.localeCompare(right);
}

/** The fresh key and its next neighbor in the canonical Section order; retained rows are never repaired. */
export function resolveSessionSectionCreatePlacementV1(
  sections: readonly Pick<SessionSectionV1, 'sectionId' | 'sortKey'>[],
): Readonly<{ sortKey: string; beforeSectionId: string | null }> {
  let lastValid: Pick<SessionSectionV1, 'sectionId' | 'sortKey'> | null = null;
  let sortKey = generateKeyBetween(null, null);
  for (const section of sections) {
    if (section.sortKey === null || lastValid && compareSessionSectionOrderV1(section, lastValid) <= 0) continue;
    try {
      sortKey = generateKeyBetween(section.sortKey, null);
      lastValid = section;
    } catch {
      // Null/padded/invalid legacy keys remain untouched; only explicit reorder repairs them.
    }
  }
  // The generated key cannot equal a retained valid key, so the placeholder id
  // never participates in the comparator's equal-key identity tie-break.
  const created = { sectionId: '', sortKey };
  let before: Pick<SessionSectionV1, 'sectionId' | 'sortKey'> | null = null;
  for (const section of sections) {
    const direction = compareSessionSectionOrderV1(section, created);
    if (direction > 0 && (!before || compareSessionSectionOrderV1(section, before) < 0)) before = section;
  }
  return { sortKey, beforeSectionId: before?.sectionId ?? null };
}

export type SessionOrganizationOpenedDisplayStateV1 = Readonly<
  | { status: 'available'; value: unknown }
  | { status: 'locked'; reason: SessionOrganizationLockedReasonV1 }
>;

/** Read retained 0.2 names/workspace displays without rewriting private content. */
export function readSessionSectionDisplayV1(
  state: SessionOrganizationOpenedDisplayStateV1,
  display?: z.infer<typeof SessionOrganizationContentEnvelopeSchema> | null,
): SessionSectionDisplayStateV1 {
  if (state.status === 'locked') return state;
  const value = state.value ?? (display?.t === 'plain' ? display.v : null);
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : null;
  const parsed = SessionSectionDisplayV1Schema.safeParse({
    name: typeof value === 'string' ? value : record?.name,
    icon: record?.icon ?? null,
  });
  return parsed.success ? { status: 'available', value: parsed.data }
    : { status: 'locked', reason: 'invalid_stored_display' };
}

export function projectSessionSectionV1(folder: Readonly<{
  folderId: string;
  parentFolderId: string | null;
  sortKey: string | null;
  displayState: SessionOrganizationOpenedDisplayStateV1;
  display?: z.infer<typeof SessionOrganizationContentEnvelopeSchema> | null;
}>): SessionSectionV1 {
  return { sectionId: folder.folderId, parentId: folder.parentFolderId, project: readSessionOrganizationFolderProject(folder),
    sortKey: folder.sortKey,
    displayState: readSessionSectionDisplayV1(folder.displayState, folder.display) };
}

/** Resolve the effective scope from the root, while keeping every folder addressable. */
export function projectSessionOrganizationFolderTreeV1(
  folders: readonly (Parameters<typeof projectSessionSectionV1>[0] & Readonly<{ archivedAt: number | null }>)[],
): ReadonlyMap<string, SessionSectionV1 & Readonly<{ projectLockedReason: SessionOrganizationLockedReasonV1 | null }>> {
  const rows = new Map(folders.filter(folder => folder.archivedAt === null).map(folder => [folder.folderId, {
    ...projectSessionSectionV1(folder),
    projectLockedReason: folder.displayState.status === 'locked' ? folder.displayState.reason : null,
  }]));
  type TreeRow = NonNullable<ReturnType<typeof rows.get>>;
  const projected = new Map<string, TreeRow>();
  const resolve = (row: TreeRow, seen: Set<string>): TreeRow => {
    const cached = projected.get(row.sectionId);
    if (cached) return cached;
    const parent = row.parentId ? rows.get(row.parentId) : undefined;
    seen.add(row.sectionId);
    const root = parent && !seen.has(parent.sectionId) ? resolve(parent, seen) : null;
    const value = root
      ? { ...row, project: root.project, projectLockedReason: root.projectLockedReason }
      : { ...row, parentId: null };
    projected.set(row.sectionId, value);
    return value;
  };
  for (const row of rows.values()) resolve(row, new Set());
  return projected;
}

type SessionFolderWorkspaceScopeV1 = Extract<SessionFolderWorkspaceRefV1, { t: 'workspaceScope' }>;

type SessionFolderProjectCheckoutV1 = Readonly<{
  workspace: SessionFolderWorkspaceRefV1 | null;
  project?: QualifiedProjectKeyV1 | null;
}>;

/** Resolve both the folder's canonical sibling key and the qualified Project that names it. */
export function createSessionFolderWorkspaceIdentityV1(
  refs: readonly WorkspaceRefV1[] | undefined,
  context: WorkspaceRefResolutionContextV1 = {},
  observedCheckouts: Iterable<SessionFolderProjectCheckoutV1> = [],
) {
  const anchorOf = createProjectAnchorOfKeyV1(refs, context);
  const checkoutOf = createWorkspaceRefResolverV1(refs, context);
  const normalizeHome = context.normalizeServerId ?? ((id: string) => id.trim());
  const normalizeRoot = context.normalizeRootPath ?? normalizeWorkspaceRootPathV1;
  const checkoutKey = (home: string | null, scope: SessionFolderWorkspaceScopeV1) =>
    JSON.stringify([home, scope.t, scope.machineId, normalizeRoot(scope.rootPath) ?? scope.rootPath]);
  const qualified = (serverId: string, projectId: string) => {
    const projectKey = { serverId: normalizeHome(serverId), projectKey: anchorOf(serverId, projectId) };
    return { key: JSON.stringify([projectKey.serverId, 'project', projectKey.projectKey]), projectKey };
  };
  // A held Project heading supplies its own concrete checkout until the census is available.
  const observedByCheckout = new Map<string, ReturnType<typeof qualified> | null>();
  for (const { workspace, project } of observedCheckouts) {
    if (workspace?.t !== 'workspaceScope' || !project || !workspace.machineId) continue;
    const identity = qualified(project.serverId, project.projectKey);
    if (workspace.serverId !== null && normalizeHome(workspace.serverId) !== identity.projectKey.serverId) continue;
    const key = checkoutKey(identity.projectKey.serverId, workspace);
    const previous = observedByCheckout.get(key);
    observedByCheckout.set(key, previous === undefined || previous?.key === identity.key ? identity : null);
  }
  return (homeId: string | null, scope: SessionFolderWorkspaceRefV1 | QualifiedProjectKeyV1): Readonly<{
    key: string;
    projectKey?: QualifiedProjectKeyV1;
  }> => {
    if ('projectKey' in scope) return qualified(scope.serverId, scope.projectKey);
    const serverId = scope.serverId ?? homeId;
    const workspaceHome = serverId === null ? null : normalizeHome(serverId);
    if (scope.t === 'workspaceRef') return serverId === null
      ? { key: JSON.stringify([workspaceHome, 'project', scope.workspaceRefId]) }
      : qualified(serverId, scope.workspaceRefId);
    if (scope.t === 'managedSessions') return { key: JSON.stringify([workspaceHome, scope.t, scope.machineId]) };
    const key = checkoutKey(workspaceHome, scope);
    if (serverId !== null && scope.machineId) {
      const checkout = checkoutOf({ serverId, machineId: scope.machineId, rootPath: scope.rootPath });
      if (checkout.kind === 'resolved') return qualified(serverId, projectWorkspaceRefV1(checkout.ref).projectKey);
      if (checkout.kind === 'missing') return observedByCheckout.get(key) ?? { key };
    }
    return { key };
  };
}

/** Root siblings share an Account's qualified Project, including retained checkout-scoped folder rows. */
export function createSessionFolderSiblingIdentityV1(
  refs: readonly WorkspaceRefV1[] | undefined,
  context: WorkspaceRefResolutionContextV1 = {},
  observedCheckouts?: Iterable<SessionFolderProjectCheckoutV1>,
) {
  const resolveWorkspace = createSessionFolderWorkspaceIdentityV1(refs, context, observedCheckouts);
  const normalizeHome = context.normalizeServerId ?? ((id: string) => id.trim());
  return (homeId: string | null, parentId: string | null, scope: SessionFolderWorkspaceRefV1 | QualifiedProjectKeyV1 | null): string => {
    if (parentId === null && scope !== null) return resolveWorkspace(homeId, scope).key;
    const home = homeId === null ? null : normalizeHome(homeId);
    return parentId === null ? JSON.stringify([home, 'sections']) : JSON.stringify([home, 'parent', parentId]);
  };
}

export type SessionFolderProjectFactsV1 = Readonly<{
  projectKey?: QualifiedProjectKeyV1 | null;
  workspace?: SessionFolderWorkspaceRefV1 | null;
  workspaceId?: string | null;
  serverId?: string;
}>;

/** Filing does not change the Session's Project or execution checkout. */
export function sessionFolderProjectAcceptsSessionV1(
  folder: SessionFolderWorkspaceRefV1 | null,
  session: SessionFolderProjectFactsV1,
  folderProject?: QualifiedProjectKeyV1 | null,
): boolean {
  if (!folder && !folderProject) return true;
  if (folderProject && session.projectKey) return folderProject.serverId === session.projectKey.serverId
    && folderProject.projectKey === session.projectKey.projectKey;
  if (!folder) return false;
  if (folder.t === 'workspaceRef') {
    const serverId = session.projectKey?.serverId ?? session.serverId ?? session.workspace?.serverId;
    if (folder.serverId !== serverId) return false;
    return folder.workspaceRefId === session.projectKey?.projectKey || folder.workspaceRefId === session.workspaceId
      || (session.workspace?.t === 'workspaceRef' && folder.workspaceRefId === session.workspace.workspaceRefId);
  }
  const workspace = session.workspace;
  if (!workspace || workspace.serverId !== folder.serverId || workspace.t !== folder.t) return false;
  if (folder.t === 'managedSessions') return workspace.t === 'managedSessions' && workspace.machineId === folder.machineId;
  const root = normalizeWorkspaceRootPathV1(folder.rootPath);
  return root !== null && workspace.t === 'workspaceScope' && workspace.machineId === folder.machineId
    && normalizeWorkspaceRootPathV1(workspace.rootPath) === root;
}

export function readSessionFolderProjectFactsV1(input: Readonly<{
  serverId: string;
  projectKey?: string | null;
  workspaceId?: string | null;
  metadata?: unknown;
}>): SessionFolderProjectFactsV1 {
  const { serverId, projectKey, metadata } = input;
  const record = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  const workspaceId = input.workspaceId ?? ('workspaceId' in record && typeof record.workspaceId === 'string'
    ? record.workspaceId : null);
  const machineId = 'machineId' in record && typeof record.machineId === 'string' ? record.machineId.trim() : null;
  const rootPath = 'path' in record && typeof record.path === 'string' && machineId
    ? normalizeWorkspaceRootPathV1(resolveSessionWorkspaceRootForMachine({ metadata, machineId, candidatePath: record.path }).machinePath)
    : null;
  const workspace = machineId && readSessionDirectoryKind(metadata) === 'managed'
    ? { t: 'managedSessions' as const, serverId, machineId }
    : rootPath && machineId ? { t: 'workspaceScope' as const, serverId, machineId, rootPath }
      : workspaceId ? { t: 'workspaceRef' as const, serverId, workspaceRefId: workspaceId } : null;
  return { serverId, projectKey: projectKey ? { serverId, projectKey } : null, workspaceId, workspace };
}

export function readSessionOrganizationFolderProject(folder: Readonly<{
  displayState: SessionOrganizationOpenedDisplayStateV1;
  display?: z.infer<typeof SessionOrganizationContentEnvelopeSchema> | null;
}>): z.infer<typeof SessionFolderWorkspaceRefV1Schema> | null {
  if (folder.displayState.status !== 'available') return null;
  const value = folder.displayState.value ?? (folder.display?.t === 'plain' ? folder.display.v : null);
  if (!value || typeof value !== 'object' || !('workspace' in value)) return null;
  const parsed = SessionFolderWorkspaceRefV1StoredSchema.safeParse(value.workspace);
  if (!parsed.success) return null;
  const workspace = parsed.data;
  // The 0.2 Session folder writer stripped the separator from absolute drive roots.
  return workspace.t === 'workspaceScope' && /^[a-z]:$/.test(workspace.rootPath)
    ? { ...workspace, rootPath: `${workspace.rootPath}/` }
    : workspace;
}

/** The stored tree can contain unloaded Sessions. Walk definitions, then look up only these assignments. */
export function collectSessionOrganizationFolderSubtreeIds(
  folders: readonly Readonly<{ folderId: string; parentFolderId: string | null; archivedAt: number | null }>[],
  rootId: string,
): ReadonlySet<string> {
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (folder.archivedAt !== null || !folder.parentFolderId) continue;
    const siblings = children.get(folder.parentFolderId);
    if (siblings) siblings.push(folder.folderId);
    else children.set(folder.parentFolderId, [folder.folderId]);
  }
  const ids = new Set([rootId]);
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child);
  }
  return ids;
}

export const SessionOrganizationFolderSchema = lazyZodSchema(() => z.strictObject({
    folderId: SessionOrganizationFolderIdSchema,
    folderKey: SessionOrganizationFolderKeySchema,
    parentFolderId: z.nullable(SessionOrganizationFolderIdSchema),
    parentFolderKey: z.nullable(SessionOrganizationFolderKeySchema),
    sortKey: z.nullable(SessionOrganizationSortKeySchema),
    display: z.nullable(SessionOrganizationContentEnvelopeSchema),
    displayState: z.optional(SessionOrganizationDisplayStateSchema),
    archivedAt: z.nullable(z.number().check(z.int(), z.nonnegative())),
    createdAt: z.number().check(z.int(), z.nonnegative()),
    updatedAt: z.number().check(z.int(), z.nonnegative()),
  }));
export type SessionOrganizationFolder = z.infer<typeof SessionOrganizationFolderSchema>;

export const SessionFolderAssignmentSchema = lazyZodSchema(() => z.strictObject({
    sessionId: SessionOrganizationSessionIdSchema,
    folderId: SessionOrganizationFolderIdSchema,
  }));
export type SessionFolderAssignment = z.infer<typeof SessionFolderAssignmentSchema>;

export const OrganizationFolderEntityKindV1Schema = lazyZodSchema(() => z.enum(['session', 'workflow']));

export const OrganizationEntityFolderAssignmentV1Schema = lazyZodSchema(() => z.strictObject({
  entityKind: z.literal('workflow'),
  entityId: SessionOrganizationSessionIdSchema,
  folderId: SessionOrganizationFolderIdSchema,
}));
export type OrganizationEntityFolderAssignmentV1 = z.infer<typeof OrganizationEntityFolderAssignmentV1Schema>;

export const SessionFolderAssignmentMutationResultSchema = lazyZodSchema(() => z.strictObject({
    sessionId: SessionOrganizationSessionIdSchema,
    folderId: z.nullable(SessionOrganizationFolderIdSchema),
  }));
export type SessionFolderAssignmentMutationResult = z.infer<typeof SessionFolderAssignmentMutationResultSchema>;
