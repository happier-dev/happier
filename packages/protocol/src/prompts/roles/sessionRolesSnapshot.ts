import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '../../artifacts/artifactRevisionV1.js';
import { areSameAuthoredCrewRowsV1, CrewRowV1Schema, findCrewRosterIssuesV1, readAuthoredCrewRowV1, type CrewRowV1 } from '../../sessions/crews/crewArtifactV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { migrateRetainedSessionWorkContextV1 } from '../../sessions/context/sessionContextV1.js';
import { RoleInstructionsOverrideV1Schema, ResolvedRolesSnapshotV1Schema, type ResolvedRolesSnapshotV1 } from './rolesV1.js';

export const SessionRoleIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1)));
const CrewIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('crew'),
  crewId: SessionRoleIdV1Schema,
  crewName: SessionRoleIdV1Schema,
  revision: ArtifactRevisionV1Schema,
}));
const SessionCrewSourceV1Schema = lazyZodSchema(() => z.union([
  CrewIdentityV1Schema,
  z.strictObject({
    kind: z.literal('session_edit'),
    sessionId: SessionRoleIdV1Schema,
    crew: z.optional(CrewIdentityV1Schema),
  }),
  z.strictObject({
    kind: z.enum(['project_personal', 'project', 'member', 'group', 'team', 'home', 'account']),
    name: z.optional(SessionRoleIdV1Schema),
  }),
]));
export type SessionCrewSourceV1 = z.infer<typeof SessionCrewSourceV1Schema>;

export const SessionCrewRowV1Schema = lazyZodSchema(() => z.safeExtend(CrewRowV1Schema, {
  /** Role display name captured at admission, when the row has no explicit label. */
  title: z.optional(SessionRoleIdV1Schema),
}));
export type SessionCrewRowV1 = z.infer<typeof SessionCrewRowV1Schema>;

const SessionCrewRosterV1Schema = lazyZodSchema(() => z.strictObject({
  source: SessionCrewSourceV1Schema,
  rows: z.array(SessionCrewRowV1Schema).check(z.superRefine((rows, context) => {
    for (const issue of findCrewRosterIssuesV1(rows)) context.addIssue({ code: 'custom', ...issue });
  })),
  branchRowId: z.optional(SessionRoleIdV1Schema),
  editedRowIds: z.optional(z.array(SessionRoleIdV1Schema)),
}));
export type SessionCrewRosterV1 = z.infer<typeof SessionCrewRosterV1Schema>;

export const StartedCrewRowV1Schema = lazyZodSchema(() => z.strictObject({
  rowId: SessionRoleIdV1Schema,
  title: SessionRoleIdV1Schema,
  job: z.string(),
  /** Present when this row was selected directly from a saved Crew. */
  crewName: z.optional(SessionRoleIdV1Schema),
  instructions: z.optional(z.string()),
}));
export type StartedCrewRowV1 = z.infer<typeof StartedCrewRowV1Schema>;

export const SessionRolesV1Schema = lazyZodSchema(() => z.strictObject({
  roleId: z.optional(SessionRoleIdV1Schema),
  answersWorkerQuestions: z.optional(z.boolean()),
  inheritedFrom: z.optional(z.string().check(z.minLength(1))),
  overrides: z.record(z.string().check(z.minLength(1)), RoleInstructionsOverrideV1Schema),
  sessionRoles: ResolvedRolesSnapshotV1Schema,
  notes: z.string(),
  crew: z.optional(SessionCrewRosterV1Schema),
  startedCrewRow: z.optional(StartedCrewRowV1Schema),
}));
export type SessionRolesV1 = z.infer<typeof SessionRolesV1Schema>;
export const SessionRoleConfigurationV1Schema = lazyZodSchema(() => z.omit(SessionRolesV1Schema, { roleId: true, crew: true, startedCrewRow: true }));
/** Persistence restore only; configuration requests and writes use the canonical schema. */
export const StoredSessionRoleConfigurationV1Schema = createStoredReadSchema(SessionRoleConfigurationV1Schema);
export type SessionRoleConfigurationV1 = z.infer<typeof SessionRoleConfigurationV1Schema>;
export const SessionRolesConfigurationSetRpcV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.minLength(1)), configuration: SessionRoleConfigurationV1Schema,
}));

export function projectSessionRoleConfigurationV1(snapshot: SessionRolesV1): SessionRoleConfigurationV1 {
  const { roleId: _roleId, crew: _crew, startedCrewRow: _startedCrewRow, ...configuration } = snapshot;
  return configuration;
}

export function readSessionCrewRowTitleV1(row: SessionCrewRowV1): string {
  return row.label ?? row.title ?? row.roleId ?? row.rowId;
}

/** A Full guest Session can start its retained assignments as attached Runs. */
export function resolveSessionCrewRowStartKindV1(
  row: Pick<SessionCrewRowV1, 'as'>, retainedSessionOnly?: true,
): SessionCrewRowV1['as'] {
  return retainedSessionOnly ? 'subagent' : row.as;
}

/** Visible routes are the lead's direct rows and the direct rows along this branch. */
export function selectSessionCrewRowsV1(snapshot: Pick<SessionRolesV1, 'crew'> | undefined | null): readonly SessionCrewRowV1[] {
  const crew = snapshot?.crew;
  if (!crew) return [];
  if (!crew.branchRowId) return crew.rows.filter(row => row.parentRowId === undefined);
  const parents = new Map(crew.rows.map(row => [row.rowId, row.parentRowId]));
  const branch = new Set<string>();
  for (let id: string | undefined = crew.branchRowId; id !== undefined; id = parents.get(id)) branch.add(id);
  return crew.rows.filter(row => row.parentRowId === undefined || branch.has(row.parentRowId));
}

/** A child can keep its parent's admitted default roster when its launch stays in the same scope. */
export function inheritSessionCrewV1(
  snapshot: Pick<SessionRolesV1, 'crew'> | undefined | null,
  input: Readonly<{ fromSessionId: string; rowId?: string; inheritDefaultList?: boolean }>,
): SessionCrewRosterV1 | undefined {
  const crew = snapshot?.crew;
  if (!crew || (crew.source.kind !== 'crew' && crew.source.kind !== 'session_edit' && !input.inheritDefaultList)) {
    return undefined;
  }
  const branchRowId = input.rowId ?? crew.branchRowId;
  const source = crew.source.kind === 'session_edit' ? { ...crew.source, sessionId: input.fromSessionId } : crew.source;
  return { source, rows: crew.rows, ...(branchRowId === undefined ? {} : { branchRowId }) };
}

function readRawSessionRolesV1(metadata: unknown): unknown {
  if (!metadata || typeof metadata !== 'object' || !('work' in metadata)) return undefined;
  const work = metadata.work;
  return work && typeof work === 'object' && 'sessionRolesV1' in work ? work.sessionRolesV1 : undefined;
}

export function hasStoredSessionRolesV1(metadata: unknown): boolean {
  return readRawSessionRolesV1(metadata) !== undefined;
}

export function readSessionRolesV1(metadata: unknown): SessionRolesV1 | null {
  const stored = readRawSessionRolesV1(metadata);
  if (stored === undefined) return null;
  const parsed = createStoredReadSchema(SessionRolesV1Schema).safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/** Old and new sessions default on; malformed retained settings never grant answer authority. */
export function readSessionAnswersWorkerQuestionsV1(metadata: unknown): boolean {
  const snapshot = readSessionRolesV1(metadata);
  return snapshot ? snapshot.answersWorkerQuestions ?? true : readRawSessionRolesV1(metadata) === undefined;
}

/** No fallback to legacy work.roleId: the session roles owner is authoritative. */
export function readSessionRoleIdV1(metadata: unknown): string | null {
  return readSessionRolesV1(metadata)?.roleId ?? null;
}

/** Field-scoped replay preserves newer notes, overrides and the complete spawn snapshot. */
export function writeSessionRoleIdV1ToMetadata<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  roleId: string | null,
): TMetadata {
  if (roleId !== null) SessionRoleIdV1Schema.parse(roleId);
  const work = metadata.work;
  const currentWork = migrateRetainedSessionWorkContextV1(work);
  const existing = 'sessionRolesV1' in currentWork ? currentWork.sessionRolesV1 : undefined;
  // Malformed owner data must not be silently replaced with an empty snapshot.
  const current: SessionRolesV1 = existing === undefined
    ? { overrides: {}, sessionRoles: {}, notes: '' }
    : createStoredReadSchema(SessionRolesV1Schema).parse(existing);
  const { roleId: _previousRoleId, ...rest } = current;
  return {
    ...metadata,
    work: { ...currentWork, sessionRolesV1: SessionRolesV1Schema.parse({ ...rest, ...(roleId === null ? {} : { roleId }) }) },
  };
}

/** Role copies preserve the recipient's question preference unless explicitly edited. */
export function writeSessionRoleConfigurationV1ToMetadata<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  configuration: SessionRoleConfigurationV1,
): TMetadata {
  const parsed = SessionRoleConfigurationV1Schema.parse(configuration);
  const work = metadata.work;
  const currentWork = migrateRetainedSessionWorkContextV1(work);
  const current = 'sessionRolesV1' in currentWork
    ? createStoredReadSchema(SessionRolesV1Schema).parse(currentWork.sessionRolesV1) : undefined;
  const roleId = current?.roleId;
  const crew = current?.crew;
  const startedCrewRow = current?.startedCrewRow;
  const answersWorkerQuestions = parsed.answersWorkerQuestions ?? current?.answersWorkerQuestions;
  return { ...metadata, work: { ...currentWork, sessionRolesV1: { ...parsed,
    ...(crew ? { crew } : {}), ...(startedCrewRow ? { startedCrewRow } : {}),
    ...(answersWorkerQuestions === undefined ? {} : { answersWorkerQuestions }), ...(roleId ? { roleId } : {}) } } };
}

export function snapshotSessionRolesAtSpawnV1(input: Readonly<{
  leadSessionId?: string;
  roleId?: string;
  roles: ResolvedRolesSnapshotV1;
  notes?: string;
  crew?: SessionCrewRosterV1;
  startedCrewRow?: StartedCrewRowV1;
}>): SessionRolesV1 {
  return SessionRolesV1Schema.parse({
    ...(input.leadSessionId ? { inheritedFrom: input.leadSessionId } : {}),
    ...(input.roleId ? { roleId: input.roleId } : {}),
    overrides: {},
    sessionRoles: input.roles,
    notes: input.notes ?? '',
    ...(input.crew ? { crew: input.crew } : {}),
    ...(input.startedCrewRow ? { startedCrewRow: input.startedCrewRow } : {}),
  });
}

/** Apply one admitted edit to the current roster, including on journal replay. */
export function applySessionCrewRowEditV1<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  sessionId: string,
  edit: Readonly<{ kind: 'upsert'; row: SessionCrewRowV1 } | { kind: 'remove'; rowId: string }>,
): TMetadata | null {
  const work = migrateRetainedSessionWorkContextV1(metadata.work);
  const current = 'sessionRolesV1' in work
    ? createStoredReadSchema(SessionRolesV1Schema).parse(work.sessionRolesV1)
    : { overrides: {}, sessionRoles: {}, notes: '' };
  const existing = current.crew;
  const previous = existing?.rows ?? [];
  const previousSource = existing?.source;
  const originalCrew = previousSource?.kind === 'crew' ? previousSource : previousSource?.kind === 'session_edit' ? previousSource.crew : undefined;
  const editedRowIds = new Set(existing?.editedRowIds);
  let rows: SessionCrewRowV1[];
  if (edit.kind === 'upsert') {
    const rowIndex = previous.findIndex(row => row.rowId === edit.row.rowId);
    const parentRowId = edit.row.parentRowId ?? (rowIndex < 0 ? existing?.branchRowId : previous[rowIndex]?.parentRowId);
    const row = parentRowId === undefined ? edit.row : { ...edit.row, parentRowId };
    rows = [...previous];
    if (rowIndex < 0) rows.push(row);
    else rows[rowIndex] = row;
    editedRowIds.add(edit.row.rowId);
  } else {
    if (!previous.some(row => row.rowId === edit.rowId)) return metadata;
    const removed = new Set([edit.rowId]);
    rows = previous.filter(row => {
      if (row.parentRowId !== undefined && removed.has(row.parentRowId)) removed.add(row.rowId);
      return !removed.has(row.rowId);
    });
    for (const id of removed) editedRowIds.add(id);
  }
  const parsed = SessionCrewRosterV1Schema.safeParse({
    ...existing, rows, editedRowIds: [...editedRowIds],
    source: { kind: 'session_edit', sessionId, ...(originalCrew ? { crew: originalCrew } : {}) },
  });
  if (!parsed.success) return null;
  return { ...metadata, work: { ...work, sessionRolesV1: { ...current, crew: parsed.data } } };
}

/** An Update can acknowledge only this Session's edits of this exact Crew. */
export function hasSessionCrewUpdateSourceV1(metadata: unknown, sessionId: string, crewId: string): boolean {
  const source = readSessionRolesV1(metadata)?.crew?.source;
  return source?.kind === 'session_edit' && source.sessionId === sessionId && source.crew?.crewId === crewId;
}

/** Acknowledge the exact authored rows already saved by the Artifact owner. */
export function acknowledgeSessionCrewUpdateV1<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  input: Readonly<{
    sessionId: string;
    crewId: string;
    revision: ArtifactRevisionV1;
    saved: readonly Readonly<{ rowId: string; row: CrewRowV1 | null }>[];
    savedCrewMembers?: ReadonlyMap<string, CrewRowV1>;
  }>,
): TMetadata {
  const snapshot = readSessionRolesV1(metadata);
  const roster = snapshot?.crew;
  const source = roster?.source;
  if (!snapshot || !roster || source?.kind !== 'session_edit' || source.sessionId !== input.sessionId
    || source.crew?.crewId !== input.crewId) return metadata;

  const previous = source.crew.revision;
  const revision = input.revision;
  if (revision.bodyVersion < previous.bodyVersion || revision.headerVersion < previous.headerVersion) return metadata;

  const editedRowIds = roster.editedRowIds ?? [];
  const savedById = new Map(input.saved.map(saved => [saved.rowId, saved.row]));
  const currentById = new Map(roster.rows.map(row => [row.rowId, row]));
  const unsaved = editedRowIds.filter(rowId => {
    const saved = savedById.get(rowId);
    if (saved === undefined) return true;
    const current = currentById.get(rowId);
    if (saved === null) return current !== undefined;
    if (current === undefined) return true;
    const authored = readAuthoredCrewRowV1(current);
    // Saving a Crew promotes a reviewed row when its parent is gone from that Crew.
    const expected = saved.parentRowId === undefined && authored.parentRowId !== undefined
      && input.savedCrewMembers && !input.savedCrewMembers.has(authored.parentRowId)
      ? { ...saved, parentRowId: authored.parentRowId }
      : saved;
    return !areSameAuthoredCrewRowsV1(authored, expected);
  });
  if (unsaved.length === editedRowIds.length && revision.bodyVersion === previous.bodyVersion
    && revision.headerVersion === previous.headerVersion) return metadata;

  const crew = {
    ...roster,
    editedRowIds: unsaved,
    // With every edit saved the list is that Crew's again, no longer one edited here.
    source: unsaved.length === 0 ? { ...source.crew, revision } : { ...source, crew: { ...source.crew, revision } },
  };
  const work = migrateRetainedSessionWorkContextV1(metadata.work);
  return { ...metadata, work: { ...work, sessionRolesV1: { ...snapshot, crew } } };
}
