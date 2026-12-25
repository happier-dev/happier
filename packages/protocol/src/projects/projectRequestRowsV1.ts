import { ACTION_INVOKE_ACTION_ID_V1, isWorkflowProjectTrustReadActionIdV1 } from '../actions/actionIds.js';
import { ActionInvokeInputSchema } from '../actions/actionInvokeInput.js';
import { readDatabaseActionMachineAdmissionV1 } from '../actions/databaseActionMetadata.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { isMachineTerminalOpenOrRestartActionIdV1 } from '../actions/specs/machineTerminalActionIdsV1.js';
import { isProjectFiniteActionIdV1, isProjectWorkspaceSyncOpenActionV1 } from '../actions/projectActionIdsV1.js';
import { PROJECT_DEFINITION_ACTION_IDS } from '../actions/projectDefinitionActionIdsV1.js';
import { PROJECT_WORKER_COPY_RETIRE_ACTION_ID_V1 } from '../actions/specs/projectWorkersActionIdsV1.js';
import type { ActionExecuteResult } from '../actions/executor/types.js';
import { enrichWorkspaceRefV1, projectWorkspaceRefV1, resolveWorkspaceProjectKeyV1, resolveWorkspaceRefV1, workspaceAddressFromRefV2 } from '../workspaces/workspaceRefResolutionV1.js';
import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '../workspaces/workspaceSyncTopology.js';
import { OpenProjectResultV1Schema, type OpenProjectResultV1 } from './openProjectV1.js';
import { ProjectAccountWorkspaceRefV1Schema, type ProjectAccountOrganizationV1, type ProjectAccountRowKeyV1, type ProjectAccountWorkspaceRefV1, type ProjectRequestRowsV1, type StartProjectV1 } from './projectAccountRowsV1.js';
import type { ProjectAccountSnapshotV1 } from './projectAccountSnapshotV1.js';
import { parseSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { PROJECT_SETUP_REVIEW_UNAVAILABLE_V1, readAcceptedProjectSetupV1, type ProjectSetupArtifactV1 } from './projectSetupV1.js';

/**
 * Another person's computer can't open an encrypted person's Project rows. Their own device sends the
 * folders they have on that computer, with those Projects' saved setup, inside the sealed request. It saves what an Open changed.
 */
export function readsProjectRequestRowsV1(actionId: string, input: unknown): boolean {
  if (actionId === ACTION_INVOKE_ACTION_ID_V1) {
    // Databases are those of the person's own Projects there.
    const invoked = ActionInvokeInputSchema.safeParse(input);
    return invoked.success && readDatabaseActionMachineAdmissionV1(formatQualifiedPluginActionId(invoked.data.action)) === 'use';
  }
  return isProjectWorkspaceSyncOpenActionV1(actionId) || actionId === 'machines.terminal.list'
    || actionId === 'localServices.launcher.start' || actionId === 'execution.run.start'
    || isWorkflowProjectTrustReadActionIdV1(actionId) || isMachineTerminalOpenOrRestartActionIdV1(actionId)
    || PROJECT_DEFINITION_ACTION_IDS.some(id => id === actionId) || isProjectFiniteActionIdV1(actionId)
    || actionId === PROJECT_WORKER_COPY_RETIRE_ACTION_ID_V1;
}

/** Only this computer's folders, without the names the person gave them, and what a start in those Projects uses. */
export function selectProjectRequestRowsV1(rows: Readonly<{
  workspaceRefs: readonly WorkspaceRefV1[];
  organizations: readonly Readonly<{ key: Extract<ProjectAccountRowKeyV1, { kind: 'project-organization' }>; value: ProjectAccountOrganizationV1 }>[];
}>, machineId: string): ProjectRequestRowsV1 {
  const here = rows.workspaceRefs.filter(ref => resolveWorkspaceSyncExecutionMachineIdV1(ref) === machineId);
  const setups = rows.organizations.flatMap(({ key, value: { setupSelection, setupContent, environmentBindings } }) =>
    (setupSelection || setupContent || environmentBindings) && here.map(projectWorkspaceRefV1).some(project =>
      project.serverId === key.serverId && project.projectKey === key.projectKey) ? [{ key, value: {
        ...(setupSelection ? { setupSelection } : {}), ...(setupContent ? { setupContent } : {}),
        ...(environmentBindings ? { environmentBindings } : {}) } }] : []);
  return { workspaceRefs: here.map(({ lastOpenedAtMs: _recency, label: _label, ...ref }) => ProjectAccountWorkspaceRefV1Schema.parse(ref)),
    ...(setups.length ? { setups } : {}) };
}

/** Adds which setup steps the person agreed to, as their own device saved it. Without it that computer asks them. */
export async function addProjectSetupConsentsV1(actionId: string, rows: ProjectRequestRowsV1,
  readConsents: () => Promise<readonly Readonly<{ project: Readonly<{ projectId: string }>; value: Readonly<{ reviewedEffectDigest: string }> }>[]>): Promise<ProjectRequestRowsV1> {
  // Terminals and databases are only listed: that starts nothing.
  if (rows.workspaceRefs.length === 0 || actionId === 'machines.terminal.list' || actionId === ACTION_INVOKE_ACTION_ID_V1) return rows;
  const consents = await readConsents().catch(() => []);
  const setups = [...rows.setups ?? []];
  for (const { serverId, projectKey } of rows.workspaceRefs.map(projectWorkspaceRefV1)) {
    // Both are of one Home, whatever name each has for it.
    const trustedSetup = consents.find(({ project }) => project.projectId === projectKey)?.value.reviewedEffectDigest;
    if (!trustedSetup) continue;
    const saved = setups.findIndex(({ key }) => key.serverId === serverId && key.projectKey === projectKey);
    if (saved === -1) setups.push({ key: { kind: 'project-organization', serverId, projectKey }, value: { trustedSetup } });
    else setups[saved] = { ...setups[saved]!, value: { ...setups[saved]!.value, trustedSetup } };
  }
  return { ...rows, ...(setups.length ? { setups } : {}) };
}

type SetupPorts = Readonly<{ readArtifact(artifactId: string): Promise<ProjectSetupArtifactV1 | null>; signal?: AbortSignal | undefined }>;
type RequestSetup = NonNullable<ProjectRequestRowsV1['setups']>[number];

async function openSetup(setup: RequestSetup, ports: SetupPorts): Promise<RequestSetup> {
  if (!setup.value.setupContent) return setup;
  const read = await readAcceptedProjectSetupV1({ ...setup.value, ...ports });
  if (read.kind !== 'ready') return setup;
  const { kind: _kind, ...openedSetup } = read;
  return { ...setup, value: { ...setup.value, openedSetup } };
}

/** Adds the setup the person saved for each Project, which only their own device can open. One it can't read stays closed, and that computer says so. */
export async function openProjectRequestSetupsV1(actionId: string, rows: ProjectRequestRowsV1, readArtifact: SetupPorts['readArtifact'],
  signal?: AbortSignal): Promise<ProjectRequestRowsV1> {
  // A list of terminals starts nothing.
  if (!rows.setups || actionId === 'machines.terminal.list') return rows;
  return { ...rows, setups: await Promise.all(rows.setups.map(setup => openSetup(setup, { readArtifact, signal }))) };
}

export type PreparedStartProjectV1 = Readonly<{
  /** For the Session's `startProject` grant. Without `rows.setups` the person saved nothing for it, and only the repository's own setup applies. */
  project: StartProjectV1;
  /** The variables whose saved secret doesn't come along: it can't be read now, or it may not go to that computer. */
  missingSecrets: readonly Readonly<{ name: string; reason: 'unavailable' | 'not_shareable' | 'belongs_to_somebody_else' }>[];
}>;

/** What a Session in this folder gets of its person's own Project there, read by their device: the opened setup and the values of the secrets it names. */
export async function prepareStartProjectV1(input: SetupPorts & Readonly<{
  /** The person's folders on that computer. */
  rows: ProjectRequestRowsV1;
  directory: string;
  machineId: string;
  /** `sendable`: `maySendSavedSecretToComputerV1`. */
  readSavedSecrets(refs: readonly string[]): Promise<ReadonlyMap<string, Readonly<{ value: string; sendable: boolean }>>>;
}>): Promise<PreparedStartProjectV1> {
  const { rows, machineId, directory: rootPath } = input;
  // All of these rows are of one Home, whatever name each has for it.
  const folder = resolveWorkspaceRefV1(rows.workspaceRefs, { serverId: 'home', machineId, rootPath }, { normalizeServerId: () => 'home' });
  if (folder.kind !== 'resolved') return { project: { rows: { workspaceRefs: [] } }, missingSecrets: [] };
  const project = projectWorkspaceRefV1(folder.ref);
  const saved = rows.setups?.find(({ key }) => key.serverId === project.serverId && key.projectKey === project.projectKey);
  if (!saved) return { project: { rows: { workspaceRefs: [folder.ref] } }, missingSecrets: [] };
  const { key, value: { environmentBindings, ...value } } = await openSetup(saved, input);
  if (value.setupSelection && !value.setupContent || value.setupContent && !value.openedSetup) {
    throw Object.assign(new Error('The Project setup is unavailable'), { code: PROJECT_SETUP_REVIEW_UNAVAILABLE_V1 });
  }
  // The names of the secrets stay on this device: that computer gets the values by variable.
  const bindings = Object.entries(environmentBindings?.bindings ?? {});
  const shareable = (ref: string) => parseSavedSecretRefV1(ref).kind === 'shared_resource';
  const refs = new Set(bindings.map(([, { ref }]) => ref).filter(shareable));
  const read = refs.size > 0 ? await input.readSavedSecrets([...refs]) : new Map<string, never>();
  const secrets: Record<string, string> = {};
  const missingSecrets: PreparedStartProjectV1['missingSecrets'][number][] = [];
  for (const [name, { ref }] of bindings) {
    const secret = read.get(ref);
    if (secret?.sendable) secrets[name] = secret.value;
    else missingSecrets.push({ name, reason: secret ? 'belongs_to_somebody_else' : shareable(ref) ? 'unavailable' : 'not_shareable' });
  }
  return { project: { rows: { workspaceRefs: [folder.ref], setups: [{ key, value }] }, ...(Object.keys(secrets).length > 0 ? { secrets } : {}) },
    missingSecrets };
}

type Opened = Extract<OpenProjectResultV1, { kind: 'opened' }>;

/** An Open that ran at once, or the one an approval ran. */
function readOpened(result: unknown): Opened | null {
  const execution = typeof result === 'object' && result !== null && 'execution' in result ? result.execution : null;
  const candidate = typeof execution === 'object' && execution !== null && 'result' in execution ? execution.result : result;
  if (typeof candidate !== 'object' || candidate === null || !('accountRows' in candidate)) return null;
  const parsed = OpenProjectResultV1Schema.safeParse(candidate);
  return parsed.success && parsed.data.kind === 'opened' ? parsed.data : null;
}

/** Adds the opened folders to the person's own rows. What they saved meanwhile stays. */
export function applyProjectRequestRowsV1(snapshot: ProjectAccountSnapshotV1, rows: readonly ProjectAccountWorkspaceRefV1[]): ProjectAccountSnapshotV1 {
  let refs = snapshot.workspaceRefs;
  for (const row of rows) {
    const { workspaceId: _id, ...location } = workspaceAddressFromRefV2(row);
    const saved = resolveWorkspaceRefV1(refs, location);
    const facts = { ...(row.repositoryIdentity ? { repositoryIdentity: row.repositoryIdentity } : {}),
      ...('source' in row && row.source ? { source: row.source } : {}) };
    if (saved.kind === 'resolved') refs = refs.map(ref => ref === saved.ref ? enrichWorkspaceRefV1(ref, facts, refs) : ref);
    // The computer knows only its own folders. Another one of the same repository can already have its Project.
    else if (saved.kind === 'missing' && !refs.some(ref => ref.serverId === row.serverId && ref.id === row.id)) refs = [...refs, { ...row,
      projectKey: row.projectKey && row.projectKey !== row.id ? row.projectKey
        : resolveWorkspaceProjectKeyV1(refs, { serverId: row.serverId, id: row.id, ...facts }) }];
  }
  return { ...snapshot, workspaceRefs: refs };
}

/** The device's half after the call: it saves the folders of an Open in the person's own Account. */
export async function saveProjectRequestRowsV1(result: ActionExecuteResult, input: Readonly<{
  /** What the person asked for: the approved Action when the call answers an approval. Only an Open adds folders. */
  actionId: string;
  machineId: string;
  write(change: (snapshot: ProjectAccountSnapshotV1) => ProjectAccountSnapshotV1): Promise<void>;
  list(project: Readonly<{ serverId: string; projectKey: string }>): Promise<void>;
}>): Promise<ActionExecuteResult> {
  const opened = result.ok && isProjectWorkspaceSyncOpenActionV1(input.actionId) ? readOpened(result.result) : null;
  if (!opened?.accountRows) return result;
  // That computer can name only its own folders.
  const rows = opened.accountRows.filter(row => resolveWorkspaceSyncExecutionMachineIdV1(row) === input.machineId);
  let project!: Readonly<{ serverId: string; projectKey: string }>;
  try {
    await input.write(snapshot => {
      const next = applyProjectRequestRowsV1(snapshot, rows);
      const ref = resolveWorkspaceRefV1(next.workspaceRefs, opened.workspace);
      if (ref.kind !== 'resolved') throw new Error('The opened folder was saved under another identity');
      project = { serverId: ref.ref.serverId, projectKey: ref.ref.projectKey ?? ref.ref.id };
      return next;
    });
  } catch {
    return { ok: false, errorCode: 'project_account_rows_unavailable', effectAttempted: true,
      error: 'The folder is ready on that computer, but your Projects could not be saved. Open it again.' };
  }
  await input.list(project).catch(() => undefined);
  return result;
}
