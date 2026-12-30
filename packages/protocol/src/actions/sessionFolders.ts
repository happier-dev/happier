import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { collectSessionOrganizationFolderSubtreeIds, projectSessionOrganizationFolderTreeV1,
  createSessionFolderSiblingIdentityV1, createSessionFolderWorkspaceIdentityV1,
  projectSessionSectionV1, compareSessionSectionOrderV1, resolveSessionSectionCreatePlacementV1, sessionFolderProjectAcceptsSessionV1,
  SessionSectionV1Schema, SessionSectionDisplayV1Schema, type SessionSectionV1, type SessionFolderProjectFactsV1,
  type SessionFolderAssignment, type SessionOrganizationFolder, type SessionOrganizationOpenedDisplayStateV1 } from '../sessions/organization/folders.js';
import { SessionFolderWorkspaceRefV1Schema } from '../sessions/folders/folderSettings.js';
import { CreateOrUpdateSessionOrganizationFolderRequestSchema, DeleteSessionOrganizationFolderRequestSchema,
  SessionOrganizationFolderWriteRequestSchema, SetSessionFolderAssignmentResponseSchema, type SessionOrganizationFolderWriteRequest,
  type DeleteSessionOrganizationFolderRequest, type DeleteSessionOrganizationFolderResponse } from '../sessions/organization/mutations.js';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchRequestV1Schema, SessionSectionSetInputV1Schema,
  readSessionOrganizationBatchResponseV1, type SessionOrganizationBatchResponseV1 } from '../sessions/organization/batch.js';
import { SessionOrganizationSnapshotRequestSchema, sessionOrganizationSnapshotRequestFromQueryV1,
  type SessionOrganizationSnapshotRequest } from '../sessions/organization/snapshot.js';
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '../sessions/organization/constants.js';
import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import type { WorkspaceRefResolutionContextV1 } from '../workspaces/workspaceRefResolutionV1.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { SessionSectionRefV1Schema, isSessionStopChildEffectV1 } from './sessionFolderArchive.js';
export { readAdmittedSessionStopRpcV1, SessionSectionRefV1Schema, readSessionStopChildTargetV1, isSessionStopChildV1, isSessionStopChildRootV1, isSessionStopChildEffectV1, isSessionStopPhaseRootV1 } from './sessionFolderArchive.js';
import { SessionArchiveActionResultV1Schema } from '../sessions/control/contract.js';
import { readActionFailureEnvelope } from './executor/actionFailureEnvelope.js';
import { isActionOutcomeUnknownErrorCodeV1, projectUnexpectedActionFailureV1, type ActionExecuteFailure, type ActionExecuteResult } from './actionExecutionResult.js';

const id = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export const SessionSectionsCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  name: SessionSectionDisplayV1Schema.shape.name, icon: z.optional(SessionSectionDisplayV1Schema.shape.icon),
  parentId: z.optional(id), project: z.optional(SessionFolderWorkspaceRefV1Schema),
}).check(z.refine(value => !value.parentId || !value.project, 'Project is only specified for a root folder')));
export const SessionSectionsUpdateInputV1Schema = lazyZodSchema(() => z.strictObject({
  folderId: id, name: z.optional(SessionSectionDisplayV1Schema.shape.name), icon: z.optional(SessionSectionDisplayV1Schema.shape.icon),
  parentId: z.optional(z.nullable(id)),
}).check(z.refine(value => value.name !== undefined || value.icon !== undefined || value.parentId !== undefined, 'Provide a name, icon or parent')));
export const SessionSectionsReorderInputV1Schema = lazyZodSchema(() => z.strictObject({ folderId: id, beforeFolderId: z.nullable(id) }));
export { SessionSectionSetInputV1Schema } from '../sessions/organization/batch.js';
/** Each Session keeps request order and its own outcome; a refused Session never fails its siblings. */
export const SessionSectionSetSessionResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({ sessionId: id, ok: z.literal(true), folderId: z.nullable(id), previousFolderId: z.nullable(id) }),
  z.strictObject({ sessionId: id, ok: z.literal(false), error: id }),
]));
export type SessionSectionSetSessionResultV1 = z.infer<typeof SessionSectionSetSessionResultV1Schema>;
export const SessionSectionSetResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ results: z.array(SessionSectionSetSessionResultV1Schema) }),
  z.strictObject({ entityKind: z.literal('workflow'), entityId: id, folderId: z.nullable(id), previousFolderId: z.nullable(id) }),
]));
export const SessionFolderActionProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(SessionSectionV1Schema, { sectionId: true }).shape,
  folderId: id,
}));
export const SessionSectionsListResultV1Schema = lazyZodSchema(() => z.strictObject({ folders: z.array(SessionFolderActionProjectionV1Schema) }));
export const SessionSectionResultV1Schema = lazyZodSchema(() => z.strictObject({ folder: SessionFolderActionProjectionV1Schema }));
export const SessionSectionsReorderResultV1Schema = lazyZodSchema(() => z.strictObject({ folderId: id, sortKey: SessionSectionV1Schema.shape.sortKey }));
export const SessionSectionsDeleteResultV1Schema = lazyZodSchema(() => z.strictObject({ folderId: id, removed: z.boolean(), affectedAssignmentCount: z.number().check(z.int(), z.nonnegative()) }));
export const SessionSectionsArchiveResultV1Schema = lazyZodSchema(() => z.strictObject({
  archivedSessionIds: z.array(id), failures: z.array(z.strictObject({ sessionId: id, code: z.string() })), unknownSessionIds: z.array(id),
}));

export type SessionSectionFolderV1 = Omit<SessionOrganizationFolder, 'displayState'> & Readonly<{ displayState: SessionOrganizationOpenedDisplayStateV1 }>;
export type SessionSectionActionIdV1 = 'session.folders.list' | 'session.folders.create' | 'session.folders.update'
  | 'session.folders.reorder' | 'session.folders.delete' | 'session.folders.archive' | 'session.folder.set';
/** The folder Actions that decide by Project, and so may read which Project a checkout belongs to now. */
export function decidesSessionSectionProjectV1(actionId: string): boolean {
  return actionId === 'session.folders.create' || actionId === 'session.folders.reorder'
    || actionId === 'session.folders.update' || actionId === 'session.folder.set';
}

export function isSessionSectionActionIdV1(actionId: string): actionId is SessionSectionActionIdV1 {
  return actionId === 'session.folder.set' || actionId === 'session.folders.list' || actionId === 'session.folders.create'
    || actionId === 'session.folders.update' || actionId === 'session.folders.reorder' || actionId === 'session.folders.delete' || actionId === 'session.folders.archive';
}

/** Only the ordinary archive and its incumbent active-Session Stop may derive from Archive all. */
export function isSessionSectionArchiveEffectV1(rootActionId: string, effectActionId: string): boolean {
  return rootActionId === 'session.folders.archive' && (effectActionId === 'session.archive' || isSessionStopChildEffectV1(rootActionId, effectActionId));
}

/** Signed transport grammar, not a second semantic input parser or a resource grant. */
export function readSessionSectionActionHttpPurposeV1(actionId: SessionSectionActionIdV1, request: Readonly<{
  method: string; path: string; body?: unknown; routeInput?: unknown; sessionRouteSessionId?: string;
}>): Readonly<{ sessionIds: readonly string[] }> | null {
  const method = request.method.toUpperCase();
  const matchesRoute = (input: unknown) => request.routeInput === undefined || pluginJsonValuesEqual(request.routeInput, input);
  const url = new URL(request.path, 'http://home.invalid');
  if (request.path !== `${url.pathname}${url.search}` || url.hash) return null;
  if (method === 'GET' && url.pathname === '/v2/session-organization' && request.body === undefined) {
    const query = Object.fromEntries(url.searchParams);
    if (Object.keys(query).length !== [...url.searchParams].length
      || Object.keys(query).some(key => !Object.hasOwn(SessionOrganizationSnapshotRequestSchema.shape, key))
      || !matchesRoute(query) || request.sessionRouteSessionId !== undefined) return null;
    const parsed = SessionOrganizationSnapshotRequestSchema.safeParse(sessionOrganizationSnapshotRequestFromQueryV1(query));
    if (!parsed.success) return null;
    const value = parsed.data;
    if (value.entityKind === 'workflow' || value.includeTags || value.includeLabels || value.includeAllFolderAssignments || value.includeAllTagAssignments
      || value.includeAttentionStandings || value.includeAttentionReminderTimes || value.tagIds.length || value.orderScopes.length) return null;
    const assignment = actionId === 'session.folder.set';
    const archiveAssignments = actionId === 'session.folders.archive' && value.folderIds.length > 0;
    if (actionId === 'session.folders.delete' || (!assignment && value.includeFolders !== !archiveAssignments)
      || (assignment ? value.assignmentSessionIds.length === 0 : value.assignmentSessionIds.length !== 0)
      || (!archiveAssignments && value.folderIds.length !== 0)) return null;
    return { sessionIds: value.assignmentSessionIds };
  }
  if (method === 'POST' && request.path === '/v2/session-organization/folders'
    && ['session.folders.create', 'session.folders.update', 'session.folders.reorder'].includes(actionId)) {
    const schema = actionId === 'session.folders.reorder' ? SessionOrganizationFolderWriteRequestSchema
      : CreateOrUpdateSessionOrganizationFolderRequestSchema;
    const parsed = schema.safeParse(request.body);
    return parsed.success && matchesRoute(request.body) && request.sessionRouteSessionId === undefined ? { sessionIds: [] } : null;
  }
  if (actionId === 'session.folders.delete' && method === 'DELETE') {
    const parsed = DeleteSessionOrganizationFolderRequestSchema.safeParse(request.body);
    return parsed.success && request.path === `/v2/session-organization/folders/${encodeURIComponent(parsed.data.folderId)}`
      && matchesRoute(parsed.data)
      && request.sessionRouteSessionId === undefined ? { sessionIds: [] } : null;
  }
  if (actionId === 'session.folder.set' && method === 'POST' && request.path === SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1) {
    const parsed = SessionOrganizationBatchRequestV1Schema.safeParse(request.body);
    if (!parsed.success || parsed.data.op.kind !== 'folder') return null;
    const { sessionIds, op } = parsed.data;
    if (op.request.entityKind === 'workflow') {
      return sessionIds.length === 1 && request.sessionRouteSessionId === undefined && matchesRoute({ sessionIds, op })
        ? { sessionIds: [] } : null;
    }
    // The Home binds the route Session to the batch's first id; the proof binds the exact id set.
    if (request.sessionRouteSessionId !== undefined && request.sessionRouteSessionId !== sessionIds[0]) return null;
    return matchesRoute({ sessionIds, op }) ? { sessionIds } : null;
  }
  return null;
}

/** Hosts retain Account custody, encryption, persistence and ordinary archive admission. */
export type SessionSectionActionPortV1 = Readonly<{
  assertCurrent(): void | Promise<void>;
  allocateFolderId(): string;
  /** Named assignment reads are complete: unknown projection coverage must use the exact query. */
  readSnapshot(request: Partial<SessionOrganizationSnapshotRequest>): Promise<Readonly<{
    folders: readonly SessionSectionFolderV1[]; folderAssignments: readonly SessionFolderAssignment[];
  }> | ActionExecuteFailure>;
  upsertFolder(request: SessionOrganizationFolderWriteRequest): Promise<SessionSectionFolderV1 | ActionExecuteFailure>;
  deleteFolder(request: DeleteSessionOrganizationFolderRequest): Promise<DeleteSessionOrganizationFolderResponse | ActionExecuteFailure>;
  readWorkspaceRefs?(): Promise<readonly WorkspaceRefV1[]>;
  workspaceRefResolutionContext?: WorkspaceRefResolutionContextV1;
  readSessionProjects?(sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionFolderProjectFactsV1> | ActionExecuteFailure>;
  /** One batch write for every named Session; the response answers each in request order. */
  setAssignments(sessionIds: readonly string[], folderId: string | null): Promise<SessionOrganizationBatchResponseV1 | ActionExecuteFailure>;
  setWorkflowAssignment?(entityId: string, folderId: string | null): Promise<Readonly<{
    entityId: string; folderId: string | null; previousFolderId: string | null;
  }> | ActionExecuteFailure>;
  archiveSession?: (sessionId: string) => Promise<ActionExecuteResult>;
}>;
function projectActionFolder({ sectionId: folderId, parentId, project, displayState, sortKey }: SessionSectionV1) {
  return { folderId, parentId, project, displayState, sortKey };
}
const fail = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
const definitionsRequest = { includeFolders: true, includeTags: false, includeLabels: false } as const;
function compareFolders(a: SessionSectionFolderV1, b: SessionSectionFolderV1): number {
  return compareSessionSectionOrderV1({ sectionId: a.folderId, sortKey: a.sortKey }, { sectionId: b.folderId, sortKey: b.sortKey });
}
function folderRequest(folder: SessionSectionFolderV1, sortKey = folder.sortKey): SessionOrganizationFolderWriteRequest {
  return { folderId: folder.folderId, folderKey: folder.folderKey, parentFolderId: folder.parentFolderId,
    parentFolderKey: folder.parentFolderKey, sortKey, display: folder.display };
}

function siblingFolders(
  folders: readonly SessionSectionFolderV1[],
  tree: ReadonlyMap<string, SessionSectionV1>,
  parentId: string | null,
  project: SessionSectionV1['project'],
  siblingIdentity: ReturnType<typeof createSessionFolderSiblingIdentityV1>,
): SessionSectionFolderV1[] {
  const home = project?.serverId ?? null;
  const identity = siblingIdentity(home, parentId, project);
  return folders.filter(folder => {
    const section = tree.get(folder.folderId)!;
    return siblingIdentity(home, section.parentId, section.project) === identity;
  });
}

function nextFolderSortKey(folders: readonly SessionSectionFolderV1[]): string {
  return resolveSessionSectionCreatePlacementV1(folders.map(folder => ({ sectionId: folder.folderId, sortKey: folder.sortKey }))).sortKey;
}

/**
 * The one Folder eligibility decision for filing existing Sessions and for a
 * Session's birth placement. Session facts are read only for a Project Folder,
 * and the Account's checkouts only when a stamp alone would refuse: a Session keeps
 * the stamp of the checkout it began in after that checkout joins another Project.
 */
export async function admitSessionFolderPlacementV1(
  folders: readonly SessionSectionFolderV1[],
  folderId: string,
  readSessions: () => Promise<readonly SessionFolderProjectFactsV1[] | ActionExecuteFailure>,
  checkouts: Pick<SessionSectionActionPortV1, 'readWorkspaceRefs' | 'workspaceRefResolutionContext'>,
): Promise<ActionExecuteFailure | null> {
  const folder = projectSessionOrganizationFolderTreeV1(folders).get(folderId);
  if (!folder) return fail('folder_not_found');
  if (folder.projectLockedReason) return fail(folder.projectLockedReason);
  const { project } = folder;
  if (!project) return null;
  const sessions = await readSessions();
  if ('ok' in sessions) return sessions;
  const unmatched = sessions.filter(session => !sessionFolderProjectAcceptsSessionV1(project, session));
  if (!unmatched.length) return null;
  const identity = createSessionFolderWorkspaceIdentityV1(await checkouts.readWorkspaceRefs?.(), checkouts.workspaceRefResolutionContext);
  return unmatched.every(({ serverId = null, projectKey, workspace }) => {
    const scope = projectKey ?? workspace;
    return scope && identity(serverId, scope).key === identity(serverId, project).key;
  }) ? null : fail('folder_project_mismatch');
}

/** One semantic owner for UI, CLI and plugin callers; physical DTO names stay at this seam. */
export async function executeSessionSectionActionV1(actionId: SessionSectionActionIdV1, input: unknown, port: SessionSectionActionPortV1): Promise<unknown> {
  await port.assertCurrent();
  if (actionId === 'session.folders.delete') {
    const { folderId } = SessionSectionRefV1Schema.parse(input);
    const result = await port.deleteFolder({ folderId: folderId, assignmentBehavior: 'moveAssignmentsToParent' });
    if ('ok' in result) return result;
    return { folderId, removed: result.deletedFolderIds.includes(folderId), affectedAssignmentCount: result.affectedAssignmentCount };
  }
  if (actionId === 'session.folder.set') {
    const parsed = SessionSectionSetInputV1Schema.parse(input);
    if ('entityKind' in parsed) {
      if (!port.setWorkflowAssignment) return fail('unsupported_action');
      const result = await port.setWorkflowAssignment(parsed.entityId, parsed.folderId);
      if ('ok' in result) return result;
      if (result.entityId !== parsed.entityId || result.folderId !== parsed.folderId) return fail('outcome_unknown');
      return { entityKind: parsed.entityKind, entityId: result.entityId, folderId: result.folderId,
        previousFolderId: result.previousFolderId };
    }
    const { sessionIds, folderId } = parsed;
    const previous = new Map<string, string>();
    for (let start = 0; start < sessionIds.length; start += SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) {
      const destination = start === 0 ? folderId : null;
      const snapshot = await port.readSnapshot({ ...definitionsRequest, includeFolders: destination !== null,
        assignmentSessionIds: sessionIds.slice(start, start + SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) });
      if ('ok' in snapshot) return snapshot;
      if (destination !== null) {
        const refusal = await admitSessionFolderPlacementV1(snapshot.folders, destination, async () => {
          if (!port.readSessionProjects) return fail('unsupported_action');
          const projects = await port.readSessionProjects(sessionIds);
          return 'ok' in projects ? projects : sessionIds.map(sessionId => projects.get(sessionId) ?? {});
        }, port);
        if (refusal) return refusal;
      }
      for (const row of snapshot.folderAssignments) previous.set(row.sessionId, row.folderId);
    }
    // This is the admitted snapshot's captured inverse, not a transactional rollback.
    // Disclose it only after the same Session/destination acknowledges the commit.
    await port.assertCurrent();
    const written = await port.setAssignments(sessionIds, folderId);
    if ('ok' in written) return written;
    const response = readSessionOrganizationBatchResponseV1(sessionIds, written);
    if (!response) return fail('outcome_unknown');
    return { results: response.results.map(entry => {
      if (!entry.ok) return { sessionId: entry.sessionId, ok: false as const, error: entry.error };
      const result = SetSessionFolderAssignmentResponseSchema.safeParse(entry.result);
      return result.success && result.data.sessionId === entry.sessionId && result.data.folderId === folderId
        ? { sessionId: entry.sessionId, ok: true as const, folderId, previousFolderId: previous.get(entry.sessionId) ?? null }
        : { sessionId: entry.sessionId, ok: false as const, error: 'outcome_unknown' };
    }) };
  }
  if (actionId === 'session.folders.archive') {
    const { folderId } = SessionSectionRefV1Schema.parse(input);
    if (!port.archiveSession) return fail('unsupported_action');
    const snapshot = await port.readSnapshot(definitionsRequest);
    if ('ok' in snapshot) return snapshot;
    if (!snapshot.folders.some(row => row.folderId === folderId && row.archivedAt === null)) return fail('folder_not_found');
    const folderIds = collectSessionOrganizationFolderSubtreeIds(snapshot.folders, folderId);
    const assignments = await port.readSnapshot({ ...definitionsRequest, includeFolders: false, folderIds: [...folderIds] });
    if ('ok' in assignments) return assignments;
    const archivedSessionIds: string[] = [], unknownSessionIds: string[] = [], failures: { sessionId: string; code: string }[] = [];
    const sessionIds = [...new Set(assignments.folderAssignments.filter(row => folderIds.has(row.folderId)).map(row => row.sessionId))];
    if (!sessionIds.length) return { archivedSessionIds, failures, unknownSessionIds };
    const archiveSession = port.archiveSession;
    try {
      // The captured subtree is one admission batch. Each child Action remains
      // its own execution owner once that currentness check succeeds.
      await port.assertCurrent();
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : projectUnexpectedActionFailureV1(false).errorCode;
      if (isActionOutcomeUnknownErrorCodeV1(code)) unknownSessionIds.push(...sessionIds);
      else failures.push(...sessionIds.map(sessionId => ({ sessionId, code })));
      return { archivedSessionIds, failures, unknownSessionIds };
    }
    const outcomes = await Promise.all(sessionIds.map(async sessionId => {
      try {
        return { sessionId, execution: await archiveSession(sessionId) } as const;
      } catch (error) {
        return { sessionId, error } as const;
      }
    }));
    for (const outcome of outcomes) {
      const { sessionId } = outcome;
      if ('error' in outcome) {
        const code = outcome.error && typeof outcome.error === 'object' && 'code' in outcome.error && typeof outcome.error.code === 'string'
          ? outcome.error.code : projectUnexpectedActionFailureV1(null).errorCode;
        if (isActionOutcomeUnknownErrorCodeV1(code)) unknownSessionIds.push(sessionId);
        else failures.push({ sessionId, code });
        continue;
      }
      const { execution } = outcome;
      const failure = readActionFailureEnvelope(execution);
      if (failure) {
        if (isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) unknownSessionIds.push(sessionId);
        else failures.push({ sessionId, code: failure.errorCode });
        continue;
      }
      const result = execution.ok ? SessionArchiveActionResultV1Schema.safeParse(execution.result) : null;
      if (result?.success && result.data.sessionId === sessionId) archivedSessionIds.push(sessionId);
      else if (execution.ok && typeof execution.result === 'object' && execution.result !== null
        && 'kind' in execution.result && execution.result.kind === 'approval_request_created') failures.push({ sessionId, code: 'approval_pending' });
      else unknownSessionIds.push(sessionId);
    }
    return { archivedSessionIds, failures, unknownSessionIds };
  }
  const createFolderId = actionId === 'session.folders.create' ? port.allocateFolderId() : null;
  const readSiblingIdentity = async (project: SessionSectionV1['project']) => createSessionFolderSiblingIdentityV1(
    project && project.t !== 'managedSessions' ? await port.readWorkspaceRefs?.() : undefined,
    port.workspaceRefResolutionContext,
  );
  const snapshot = await port.readSnapshot(definitionsRequest);
  if ('ok' in snapshot) return snapshot;
  const folders = snapshot.folders.filter(row => row.archivedAt === null).slice().sort(compareFolders);
  const tree = projectSessionOrganizationFolderTreeV1(folders);
  if (actionId === 'session.folders.list') {
    await port.assertCurrent();
    return { folders: [...tree.values()].sort(compareSessionSectionOrderV1).map(projectActionFolder) };
  }
  if (actionId === 'session.folders.update') {
    const request = SessionSectionsUpdateInputV1Schema.parse(input);
    const folder = folders.find(row => row.folderId === request.folderId);
    if (!folder) return fail('folder_not_found');
    const section = tree.get(folder.folderId)!;
    if (section.displayState.status === 'locked') return fail(section.displayState.reason);
    const parentId = request.parentId === undefined ? section.parentId : request.parentId;
    const parent = parentId === null ? null : folders.find(row => row.folderId === parentId);
    if (parentId !== null && !parent) return fail('invalid-parent-folder');
    const moving = parentId !== section.parentId;
    const parentScope = parent && tree.get(parent.folderId);
    if (moving && parentScope?.projectLockedReason) return fail(parentScope.projectLockedReason);
    const siblingIdentity = moving ? await readSiblingIdentity(section.project) : null;
    if (siblingIdentity && parentScope) {
      const home = section.project?.serverId ?? parentScope.project?.serverId ?? null;
      if (siblingIdentity(home, null, parentScope.project) !== siblingIdentity(home, null, section.project)) return fail('folder_project_mismatch');
    }
    const value = folder.displayState.status === 'available' ? folder.displayState.value : null;
    const display = { ...(value && typeof value === 'object' && !Array.isArray(value) ? value : {}),
      name: request.name ?? section.displayState.value.name,
      icon: request.icon === undefined ? section.displayState.value.icon : request.icon,
      ...(moving && section.project ? { workspace: section.project } : {}) };
    const sortKey = siblingIdentity ? nextFolderSortKey(siblingFolders(folders, tree, parentId, section.project, siblingIdentity)) : folder.sortKey;
    await port.assertCurrent();
    const result = await port.upsertFolder({ ...folderRequest(folder, sortKey),
      parentFolderId: parentId, parentFolderKey: parent?.folderKey ?? null, display: { t: 'plain', v: display } });
    return 'ok' in result ? result : { folder: projectActionFolder({ ...projectSessionSectionV1(result), project: section.project }) };
  }
  // Retained null/padded/duplicate keys are repaired only on an explicit order mutation.
  if (actionId === 'session.folders.create') {
    const request = SessionSectionsCreateInputV1Schema.parse(input);
    const existing = folders.find(folder => folder.folderId === createFolderId);
    if (existing) return { folder: projectActionFolder(tree.get(existing.folderId)!) };
    const parent = request.parentId ? folders.find(row => row.folderId === request.parentId) : null;
    if (request.parentId && !parent) return fail('invalid-parent-folder');
    const parentScope = parent && tree.get(parent.folderId);
    if (parentScope?.projectLockedReason) return fail(parentScope.projectLockedReason);
    const project = parentScope ? parentScope.project : request.project ?? null;
    const siblingIdentity = await readSiblingIdentity(parent ? null : project);
    const sortKey = nextFolderSortKey(siblingFolders(folders, tree, request.parentId ?? null, project, siblingIdentity));
    const folderId = createFolderId!;
    await port.assertCurrent();
    const result = await port.upsertFolder({ folderId, folderKey: folderId, parentFolderId: parent?.folderId ?? null,
      parentFolderKey: parent?.folderKey ?? null, sortKey,
      display: { t: 'plain', v: { name: request.name, icon: request.icon ?? null, ...(project ? { workspace: project } : {}) } } });
    return 'ok' in result ? result : { folder: projectActionFolder(projectSessionSectionV1(result)) };
  }
  const request = SessionSectionsReorderInputV1Schema.parse(input);
  const folder = folders.find(row => row.folderId === request.folderId);
  if (!folder) return fail('folder_not_found');
  const section = tree.get(folder.folderId)!;
  const siblingIdentity = await readSiblingIdentity(section.parentId === null ? section.project : null);
  if (section.displayState.status === 'locked') return fail(section.displayState.reason);
  // A locked root's Project is unknown. A known parent still establishes sibling identity.
  const ordered = siblingFolders(folders, tree, section.parentId, section.project, siblingIdentity)
    .filter(row => section.parentId !== null || !tree.get(row.folderId)?.projectLockedReason);
  if (request.beforeFolderId !== null && !ordered.some(row => row.folderId === request.beforeFolderId)) return fail('folder_not_found');
  if (request.beforeFolderId === request.folderId) return { folderId: folder.folderId, sortKey: folder.sortKey };
  const siblings = ordered.filter(row => row.folderId !== request.folderId);
  const beforeIndex = request.beforeFolderId === null ? siblings.length : siblings.findIndex(row => row.folderId === request.beforeFolderId);
  let sortKey: string;
  let sortKeyRepairs: SessionOrganizationFolderWriteRequest['sortKeyRepairs'];
  try {
    let previous: string | null = null;
    for (const sibling of siblings) {
      if (sibling.sortKey === null || previous === sibling.sortKey) throw new Error('unarranged');
      generateKeyBetween(sibling.sortKey, null);
      previous = sibling.sortKey;
    }
    sortKey = generateKeyBetween(siblings[beforeIndex - 1]?.sortKey ?? null, siblings[beforeIndex]?.sortKey ?? null);
  } catch {
    // A repair sends only a sibling's key: its stored display, readable or not, is never re-sent.
    siblings.splice(beforeIndex, 0, folder);
    const keys = generateNKeysBetween(null, null, siblings.length);
    sortKey = keys[beforeIndex]!;
    sortKeyRepairs = siblings.flatMap(({ folderId, sortKey: currentKey }, index) =>
      folderId === folder.folderId || currentKey === keys[index] ? [] : [{ folderId, sortKey: keys[index]! }],
    );
  }
  await port.assertCurrent();
  const result = await port.upsertFolder({
    ...folderRequest(folder, sortKey),
    parentFolderId: section.parentId,
    parentFolderKey: section.parentId === null ? null : folder.parentFolderKey,
    ...(sortKeyRepairs?.length ? { sortKeyRepairs } : {}),
  });
  return 'ok' in result ? result : { folderId: result.folderId, sortKey: result.sortKey };
}
