import { isMachineTerminalOpenOrRestartActionIdV1 } from '../actions/specs/machineTerminalActionIdsV1.js';
import { isProjectWorkspaceSyncOpenActionV1 } from '../actions/projectActionIdsV1.js';
import { PROJECT_DEFINITION_ACTION_IDS } from '../actions/projectDefinitionActionIdsV1.js';
import type { ActionExecuteResult } from '../actions/executor/types.js';
import { enrichWorkspaceRefV1, projectWorkspaceRefV1, resolveWorkspaceProjectKeyV1, resolveWorkspaceRefV1, workspaceAddressFromRefV2 } from '../workspaces/workspaceRefResolutionV1.js';
import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '../workspaces/workspaceSyncTopology.js';
import { OpenProjectResultV1Schema, type OpenProjectResultV1 } from './openProjectV1.js';
import { ProjectAccountWorkspaceRefV1Schema, type ProjectAccountOrganizationV1, type ProjectAccountRowKeyV1, type ProjectAccountWorkspaceRefV1, type ProjectRequestRowsV1 } from './projectAccountRowsV1.js';
import type { ProjectAccountSnapshotV1 } from './projectAccountSnapshotV1.js';

/**
 * Another person's computer can't open an encrypted person's Project rows. Their own device sends the
 * folders they have on that computer, with those Projects' saved setup, inside the sealed request. It saves what an Open changed.
 */
export function readsProjectRequestRowsV1(actionId: string): boolean {
  return isProjectWorkspaceSyncOpenActionV1(actionId) || actionId === 'machines.terminal.list'
    || actionId === 'localServices.launcher.start' || actionId === 'execution.run.start' || isMachineTerminalOpenOrRestartActionIdV1(actionId)
    || PROJECT_DEFINITION_ACTION_IDS.some(id => id === actionId);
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
