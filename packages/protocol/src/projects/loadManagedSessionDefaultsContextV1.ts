import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ProjectSourceIdentityV1Schema, type ProjectSourceIdentityV1 } from './sources/projectSourceIdentityV1.js';
import { ProjectCrewAttachmentV1Schema, ProjectSourceGrantV1Schema, type ProjectSourceV1 } from './sources/projectSourceV1.js';
import { ProjectSessionDefaultsContextSelectionV1Schema, type ProjectSessionDefaultsContextSelectionV1 } from './projectSessionDefaultsSelectionV1.js';
export { ProjectSessionDefaultsContextSelectionV1Schema, type ProjectSessionDefaultsContextSelectionV1 } from './projectSessionDefaultsSelectionV1.js';
import { ProjectSessionDefaultsLeafV1Schema } from './projectSessionDefaultsStorageV1.js';
import { ManagedSessionDefaultsContextV1Schema, buildManagedSessionDefaultsContext, resolveManagedSessionDefaultsTeamId,
  type ManagedSessionDefaultsContext, type ManagedSessionDefaultsV1, type ManagedDefaultsV1, type ManagedSessionDefaultsReadFailuresV1 } from '../teams/managedDefaults.js';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, parseActionExecuteFailure, type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import { resolveSessionProjectKeyV1 } from '../workspaces/workspaceRefResolutionV1.js';
import { resolveSessionProjectContextSourceV1 } from './projectListProjectionV1.js';
import { projectStoredAccountLeveledSettingsV1 } from '../teams/leveledSettingsV1.js';
import type { KeptWorkflowSavedSettingsV1 } from '../workflows/armedWorkflowCopyV1.js';

export { ProjectSessionDefaultsGetInputV1Schema, type ProjectSessionDefaultsGetInputV1 } from './projectSessionDefaultsSelectionV1.js';

export const ProjectSessionDefaultsRowV1Schema: typeof ProjectSessionDefaultsLeafV1Schema = lazyZodSchema(() => ProjectSessionDefaultsLeafV1Schema);
export type ProjectSessionDefaultsRowV1 = z.infer<typeof ProjectSessionDefaultsRowV1Schema>;
export const ProjectSessionDefaultsGetOutputV1Schema = lazyZodSchema(() => z.strictObject({
  context: ManagedSessionDefaultsContextV1Schema,
  personalDefaultsRow: z.nullable(ProjectSessionDefaultsRowV1Schema),
  sourceDefaultsRow: z.nullable(ProjectSessionDefaultsRowV1Schema),
  source: z.nullable(ProjectSourceIdentityV1Schema),
  crewAttachments: z.optional(z.array(ProjectCrewAttachmentV1Schema)),
  /** Whom the Source is shared with beside its owner; absent when nobody. */
  sourceAudience: z.optional(z.array(ProjectSourceGrantV1Schema)),
  canManageSource: z.boolean(),
  repairRequired: z.boolean(),
  unavailableDefaults: z.optional(z.array(ActionExecuteFailureSchema)),
  teamName: z.optional(z.string()),
}));
export type ProjectSessionDefaultsGetOutputV1 = Omit<z.infer<typeof ProjectSessionDefaultsGetOutputV1Schema>, 'unavailableDefaults'> & Readonly<{
  unavailableDefaults?: readonly ActionExecuteFailure[];
}>;

type TeamRead = Readonly<{ id: string; name?: string; policy: Readonly<{
  managedDefaults?: ManagedDefaultsV1 | null; homeDefaults?: ManagedSessionDefaultsV1 | null;
  managedDefaultsStatus?: 'available' | 'repair_required';
}>; managedDefaultsGroupIds?: readonly string[] }>;
type SourceRead = Readonly<{ ok: true; source: ProjectSourceIdentityV1 & Partial<Pick<ProjectSourceV1, 'attachments' | 'audience'>>;
  canManage: boolean; canManageSessionDefaults?: boolean;
  sessionDefaults?: ProjectSessionDefaultsRowV1 }>
  | Readonly<{ ok: false; error: string }>;
export type ManagedSessionDefaultsContextLoaderV1 = Readonly<{
  /** The already-authorized Account's checkout census. */
  readWorkspaceRefs?(serverId: string): Promise<readonly WorkspaceRefV1[]>;
  /** Absent when the invocation has no requester-private Account custody. */
  readPersonalDefaults?(project: NonNullable<ProjectSessionDefaultsContextSelectionV1['projectRef']>): Promise<ProjectSessionDefaultsRowV1 | null>;
  readSource(source: NonNullable<ProjectSessionDefaultsContextSelectionV1['sourceRef']>): Promise<SourceRead | z.infer<typeof ActionExecuteFailureSchema>>;
  readTeam?(teamId: string): Promise<TeamRead | z.infer<typeof ActionExecuteFailureSchema>>;
  readHome?(): Promise<Readonly<{ homeDefaults: ManagedSessionDefaultsV1 | null }>>;
}>;

export const SCOPED_RUN_DEFAULTS_UNAVAILABLE = Object.freeze({
  ok: false as const, effectAttempted: false as const,
  errorCode: 'project_requester_credentials_unavailable',
  error: 'Project defaults requester is unavailable',
});

/** Scoped detached starts require the requester's original defaults read to settle. */
export async function loadScopedRunManagedDefaultsV1(input: Readonly<{
  projectContext: unknown;
  memberDefaults: ManagedSessionDefaultsV1;
  creationMachineApprovalProfileId?: string | null;
}>, deps: ManagedSessionDefaultsContextLoaderV1): Promise<ManagedSessionDefaultsContext> {
  const selection = ProjectSessionDefaultsContextSelectionV1Schema.parse(input.projectContext ?? {});
  if (!deps.readTeam || !deps.readHome || selection?.projectRef && !deps.readPersonalDefaults) {
    throw createActionExecuteFailureError(SCOPED_RUN_DEFAULTS_UNAVAILABLE);
  }
  const loaded = await loadManagedSessionDefaultsContextV1({
    ...selection, memberDefaults: input.memberDefaults, creationMachineApprovalProfileId: input.creationMachineApprovalProfileId,
  }, deps);
  return loaded.context;
}

/** Unattended starts select the same Project and Source that own defaults for this checkout. */
export async function loadWorkspaceManagedSessionDefaultsContextV1(input: Readonly<{
  serverId: string; machineId: string; checkoutRootPath: string; workspaceRefId?: string; projectKey?: string | null;
  primaryTeamId?: string | null;
  sharedTeamIds?: readonly string[];
  policyDefaults?: ManagedSessionDefaultsContext['policyDefaults'];
}>, deps: ManagedSessionDefaultsContextLoaderV1): Promise<ManagedSessionDefaultsContext> {
  const selection = await resolveWorkspaceManagedSessionDefaultsSelection(input, deps);
  const { context } = await loadManagedSessionDefaultsContextV1({
    ...selection,
    primaryTeamId: input.primaryTeamId, sharedTeamIds: input.sharedTeamIds,
    policyDefaults: input.policyDefaults,
  }, deps);
  return context;
}

type WorkspaceDefaultsSelectionInput = Readonly<{
  serverId: string; machineId: string; checkoutRootPath: string; workspaceRefId?: string; projectKey?: string | null;
}>;

async function resolveWorkspaceManagedSessionDefaultsSelection(input: WorkspaceDefaultsSelectionInput,
  deps: ManagedSessionDefaultsContextLoaderV1): Promise<ProjectSessionDefaultsContextSelectionV1> {
  const workspaceRefs = await deps.readWorkspaceRefs?.(input.serverId);
  const resolution = resolveSessionProjectKeyV1({ machineId: input.machineId, path: input.checkoutRootPath,
    workspaceId: input.workspaceRefId }, input.serverId, workspaceRefs, { projectKey: input.projectKey });
  const source = resolveSessionProjectContextSourceV1({ resolution, workspaceRefs: workspaceRefs ?? [] });
  return {
    projectRef: resolution.kind === 'resolved' ? resolution.projectKey : undefined,
    sourceRef: source.kind === 'source' ? { serverId: input.serverId, sourceId: source.sourceId } : undefined,
  };
}

/** Open the selected folder's private Project row with the requester's existing defaults loader. */
export async function readWorkspaceProjectLocalCheckoutV1(
  input: WorkspaceDefaultsSelectionInput,
  deps: ManagedSessionDefaultsContextLoaderV1 | undefined,
): Promise<NonNullable<ProjectSessionDefaultsRowV1['defaults']>['preferredLocalCheckout'] | null> {
  if (!deps?.readWorkspaceRefs || !deps.readPersonalDefaults) return null;
  try {
    const { projectRef } = await resolveWorkspaceManagedSessionDefaultsSelection(input, deps);
    return projectRef ? (await deps.readPersonalDefaults(projectRef))?.defaults?.preferredLocalCheckout : undefined;
  } catch {
    return null;
  }
}

/** A Save captures private choices and identifies the opened checkout’s Source, when there is one. */
export async function readKeptWorkflowSavedSettingsV1(workspace: WorkspaceDefaultsSelectionInput | undefined,
  deps: ManagedSessionDefaultsContextLoaderV1, rawSettings: Parameters<typeof projectStoredAccountLeveledSettingsV1>[0],
): Promise<KeptWorkflowSavedSettingsV1> {
  const selection = workspace ? await resolveWorkspaceManagedSessionDefaultsSelection(workspace, deps) : {};
  const { source, personalDefaultsRow, unavailableDefaults } = await loadManagedSessionDefaultsContextV1(selection, {
    readSource: deps.readSource, readPersonalDefaults: deps.readPersonalDefaults,
  });
  const failure = unavailableDefaults?.[0];
  if (failure) throw createActionExecuteFailureError(failure);
  const sourceAddress = !source ? {} : source.owner.kind === 'team'
    ? { sharedProjectId: source.id } : { accountProjectSourceId: source.id };
  const member = projectStoredAccountLeveledSettingsV1(rawSettings);
  const { coordinationWorkAtOnce: _workCapacity, ...project } = personalDefaultsRow?.defaults?.settings ?? {};
  return { savedAt: Date.now(), ...sourceAddress,
    privateSettings: { ...(member ? { member } : {}), ...(Object.keys(project).length ? { project } : {}) } };
}

/** One demanded read per selected record. Adapters own transport/admission;
 * the shared builder owns Team selection and every defaults layer. */
export async function loadManagedSessionDefaultsContextV1(input: ProjectSessionDefaultsContextSelectionV1 & Readonly<{
  workspace?: WorkspaceDefaultsSelectionInput;
  primaryTeamId?: string | null; sharedTeamIds?: readonly string[];
  memberDefaults?: ManagedSessionDefaultsV1 | null;
  policyDefaults?: ManagedSessionDefaultsContext['policyDefaults'];
  creationMachineApprovalProfileId?: string | null;
}>, deps: ManagedSessionDefaultsContextLoaderV1): Promise<ProjectSessionDefaultsGetOutputV1> {
  const unavailableDefaults: ActionExecuteFailure[] = [];
  const readFailures: ManagedSessionDefaultsReadFailuresV1 = {};
  async function readOptional<T>(source: keyof ManagedSessionDefaultsReadFailuresV1, read: () => Promise<T>): Promise<T | null> {
    try { return await read(); }
    catch (error) {
      const failure = parseActionExecuteFailure(error) ?? { ok: false, errorCode: 'defaults_unavailable',
        error: 'defaults_unavailable', effectAttempted: false };
      readFailures[source] = ActionExecuteFailureSchema.parse(failure);
      if (source === 'personal-project' || source === 'project') unavailableDefaults.push(failure);
      return null;
    }
  }
  const { projectRef, sourceRef } = input.workspace
    ? await resolveWorkspaceManagedSessionDefaultsSelection(input.workspace, deps) : input;
  const personalDefaults = projectRef && deps.readPersonalDefaults
    ? readOptional('personal-project', () => deps.readPersonalDefaults!(projectRef)) : null;
  const sharedSource = sourceRef ? readOptional('project', async () => {
    const value = await deps.readSource(sourceRef);
    if (!value.ok) {
      const failure = ActionExecuteFailureSchema.safeParse(value);
      throw createActionExecuteFailureError(failure.success ? failure.data
        : { ok: false, errorCode: value.error, error: value.error, effectAttempted: false });
    }
    const { id, revision, name, owner } = value.source;
    const sourceDefaultsRow = value.sessionDefaults ?? null;
    return {
      sourceRead: value,
      source: { id, revision, name, owner },
      sourceDefaultsRow,
      projectSourceDefaults: { sourceId: id, owner, defaults: sourceDefaultsRow?.defaults ?? null },
    };
  }) : null;

  const governance = (async () => {
    const projectSourceDefaults = !input.primaryTeamId && sharedSource ? (await sharedSource)?.projectSourceDefaults : undefined;
    const primaryTeamId = resolveManagedSessionDefaultsTeamId({ primaryTeamId: input.primaryTeamId,
      sharedTeamIds: input.sharedTeamIds, projectSourceDefaults, readFailures });
    const team = primaryTeamId && deps.readTeam ? await readOptional('team', async () => {
      const value = await deps.readTeam!(primaryTeamId);
      if ('ok' in value) throw createActionExecuteFailureError(value);
      return value;
    }) : null;
    const home = !team && deps.readHome ? await readOptional('home', deps.readHome) : null;
    return { primaryTeamId, team, home };
  })();

  const [personalDefaultsRow, shared, { primaryTeamId, team, home }] =
    await Promise.all([personalDefaults, sharedSource, governance]);
  const { sourceRead, source = null, sourceDefaultsRow = null, projectSourceDefaults = null } = shared ?? {};
  // Keep the first Project failure visible to the Save caller.
  if (readFailures.team) unavailableDefaults.push(readFailures.team);
  if (readFailures.home) unavailableDefaults.push(readFailures.home);
  if (!primaryTeamId && readFailures.project && (projectRef || input.sharedTeamIds?.length)) {
    // The failed Source may identify a Team requirement, and no other Team may answer for it.
    readFailures.team = readFailures.project;
  }
  // The selected Team projection supplies both Team defaults and the member's applicable Groups.
  if (readFailures.team) readFailures.group = readFailures.team;
  const context = buildManagedSessionDefaultsContext({ team: team ?? undefined, home: home?.homeDefaults,
    policy: input.policyDefaults, memberDefaults: input.memberDefaults,
    creationMachineApprovalProfileId: input.creationMachineApprovalProfileId,
    personalDefaultsRow: personalDefaultsRow?.defaults ?? null, projectSourceDefaults,
    primaryTeamId });
  const crewAttachments = sourceRead?.source.attachments?.filter(attachment => attachment.purpose === 'crew');
  return { context: unavailableDefaults.length ? { ...context, readFailures } : context, personalDefaultsRow, sourceDefaultsRow, source,
    ...(crewAttachments?.length ? { crewAttachments } : {}),
    ...(sourceRead?.source.audience?.length ? { sourceAudience: sourceRead.source.audience } : {}),
    // The Source owner decides defaults authority once; metadata management never implies it.
    canManageSource: sourceRead?.canManageSessionDefaults === true,
    repairRequired: team?.policy.managedDefaultsStatus === 'repair_required',
    ...(unavailableDefaults.length ? { unavailableDefaults } : {}),
    ...(team?.name ? { teamName: team.name } : {}),
  };
}
