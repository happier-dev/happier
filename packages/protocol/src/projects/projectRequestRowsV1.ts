import * as z from '../zodRuntimePolicy.js';
import { ACTION_INVOKE_ACTION_ID_V1, isWorkflowProjectTrustReadActionIdV1 } from '../actions/actionIds.js';
import { ActionInvokeInputSchema } from '../actions/actionInvokeInput.js';
import { readDatabaseActionMachineAdmissionV1 } from '../actions/databaseActionMetadata.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { isMachineTerminalOpenOrRestartActionIdV1 } from '../actions/specs/machineTerminalActionIdsV1.js';
import { isProjectCheckoutRemovalActionIdV1, isProjectFiniteActionIdV1, isProjectWorkspaceSyncOpenActionV1, PROJECT_PREPARE_ACTION_ID_V1 } from '../actions/projectActionIdsV1.js';
import { PROJECT_DEFINITION_ACTION_IDS } from '../actions/projectDefinitionActionIdsV1.js';
import type { ActionExecuteResult } from '../actions/executor/types.js';
import { isFullUseOfficeActionV1 } from '../actions/contributedActionMachineAdmissionV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { DESIGN_BUILD_SAVE_ACTION_REF_V1, DESIGN_REPO_LIST_LOCAL_IDS_V1 } from '../artifacts/artifactDesignBuildActionIdsV1.js';
import { CanvasDesignIdV1Schema } from '../artifacts/artifactCollaborationV1.js';
import { enrichWorkspaceRefV1, projectWorkspaceRefV1, resolveWorkspaceProjectKeyV1, resolveWorkspaceRefV1, workspaceAddressFromRefV2 } from '../workspaces/workspaceRefResolutionV1.js';
import type { ProjectTrustRevocationListRowV1 } from '../workspaces/projectSetup/projectTrustRowV1.js';
import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import { createWorkspaceExecutionConfigClientV1, type WorkspaceExecutionSettingsReadResultV1 } from '../workspaces/workspaceExecutionConfigClientV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '../workspaces/workspaceSyncTopology.js';
import { isDeploymentRolloutActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { OpenProjectResultV1Schema, type OpenProjectResultV1 } from './openProjectV1.js';
import { ProjectAccountWorkspaceRefV1Schema, type ProjectAccountOrganizationV1, type ProjectAccountRowKeyV1, type ProjectAccountWorkspaceRefV1, type ProjectRequestRowsV1, type StartProjectV1 } from './projectAccountRowsV1.js';
import type { ProjectAccountSnapshotV1 } from './projectAccountSnapshotV1.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { WorkflowRepositoryRunReviewV1Schema, type WorkflowRepositoryRunReviewV1 } from '../workflows/actionsV1.js';
import { parseWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import { parseSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { PROJECT_SETUP_REVIEW_UNAVAILABLE_V1, readAcceptedProjectSetupV1, type ProjectSetupArtifactV1 } from './projectSetupV1.js';

type ProjectRequestRowsScopeV1 = Readonly<{ kind: 'projects' } | { kind: 'checkouts'; workspaceIds: readonly string[] }>;

const officeCheckout = z.object({ kind: z.literal('workspaceFile'), machineId: z.string().check(z.minLength(1)), workspaceId: z.string().check(z.minLength(1)) });
const designCheckout = z.object({ machineId: CanvasDesignIdV1Schema, workspaceId: CanvasDesignIdV1Schema });

/** The initiating device sends only the Project data the Action uses, inside the request for the admitted computer. */
export function readProjectRequestRowsScopeV1(actionId: string, input: unknown, machineId: string): ProjectRequestRowsScopeV1 | undefined {
  if (actionId === ACTION_INVOKE_ACTION_ID_V1) {
    const invoked = ActionInvokeInputSchema.safeParse(input);
    if (!invoked.success) return undefined;
    const { action, input: operands } = invoked.data;
    if (readDatabaseActionMachineAdmissionV1(formatQualifiedPluginActionId(action)) === 'use') return { kind: 'projects' };
    if (isFullUseOfficeActionV1(action)) {
      const args = readRecord(operands);
      const checkout = officeCheckout.safeParse(readRecord(args.address).source ?? args.source);
      return checkout.success && checkout.data.machineId === machineId
        ? { kind: 'checkouts', workspaceIds: [checkout.data.workspaceId] } : undefined;
    }
    if (action.pluginId !== DESIGN_BUILD_SAVE_ACTION_REF_V1.pluginId) return undefined;
    const args = readRecord(operands);
    // A transfer already has an admitted checkout. Its chunk and close requests need no rows.
    if (args.assetChunk || args.assetTransferClose) return undefined;
    const { fromProject, onCheckout } = DESIGN_REPO_LIST_LOCAL_IDS_V1;
    const addresses = action.localId === fromProject || action.localId === onCheckout
      ? [args] : [args.ref, args.target].map(readRecord).filter(address => address.kind === 'repo');
    const source = readRecord(args.source);
    if (source.kind === 'repo-folder') addresses.push(source);
    addresses.push(readRecord(readRecord(args.checkout).workspace));
    const workspaceIds = new Set<string>();
    for (const address of addresses) {
      const checkout = designCheckout.safeParse(address);
      if (checkout.success && checkout.data.machineId === machineId) workspaceIds.add(checkout.data.workspaceId);
    }
    return workspaceIds.size ? { kind: 'checkouts', workspaceIds: [...workspaceIds] } : undefined;
  }
  const needsProjects = isProjectWorkspaceSyncOpenActionV1(actionId) || actionId === 'machines.terminal.list'
    || actionId === 'localServices.launcher.start' || actionId === 'localServices.actions.restartManaged' || actionId === 'execution.run.start'
    || isWorkflowProjectTrustReadActionIdV1(actionId) || isMachineTerminalOpenOrRestartActionIdV1(actionId)
    || PROJECT_DEFINITION_ACTION_IDS.some(id => id === actionId) || isProjectFiniteActionIdV1(actionId)
    || isProjectCheckoutRemovalActionIdV1(actionId)
    // These deploy from the person's own checkout there.
    || isDeploymentRolloutActionIdV1(actionId);
  return needsProjects ? { kind: 'projects' } : undefined;
}

/** Only this computer's folders, without the names the person gave them, and what a start in those Projects uses. */
export function selectProjectRequestRowsV1(rows: Readonly<{
  workspaceRefs: readonly WorkspaceRefV1[];
  organizations: readonly Readonly<{ key: Extract<ProjectAccountRowKeyV1, { kind: 'project-organization' }>; value: ProjectAccountOrganizationV1 }>[];
}>, machineId: string, checkoutIds?: readonly string[]): ProjectRequestRowsV1 {
  const here = rows.workspaceRefs.filter(ref => resolveWorkspaceSyncExecutionMachineIdV1(ref) === machineId
    && (checkoutIds === undefined || checkoutIds.includes(ref.id)));
  const workspaceRefs = here.map(({ lastOpenedAtMs: _recency, label: _label, ...ref }) => ProjectAccountWorkspaceRefV1Schema.parse(ref));
  if (checkoutIds !== undefined) return { workspaceRefs };
  const setups = rows.organizations.flatMap(({ key, value: { setupSelection, setupContent, environmentBindings } }) =>
    (setupSelection || setupContent || environmentBindings) && here.map(projectWorkspaceRefV1).some(project =>
      project.serverId === key.serverId && project.projectKey === key.projectKey) ? [{ key, value: {
        ...(setupSelection ? { setupSelection } : {}), ...(setupContent ? { setupContent } : {}),
        ...(environmentBindings ? { environmentBindings } : {}) } }] : []);
  return { workspaceRefs,
    ...(setups.length ? { setups } : {}) };
}

type RequestSetup = NonNullable<ProjectRequestRowsV1['setups']>[number];

function withSetupValue(setups: readonly RequestSetup[], { serverId, projectKey }: Readonly<{ serverId: string; projectKey: string }>,
  value: RequestSetup['value']): RequestSetup[] {
  const saved = setups.findIndex(({ key }) => key.serverId === serverId && key.projectKey === projectKey);
  return saved === -1 ? [...setups, { key: { kind: 'project-organization', serverId, projectKey }, value }]
    : setups.map((setup, index) => index === saved ? { ...setup, value: { ...setup.value, ...value } } : setup);
}

/** What the person asks for: the Action, its input and the folder of theirs it runs in. */
export type ProjectRequestV1 = Readonly<{ actionId: string; input: unknown; workspaceRefId?: string | undefined;
  /** The digests of the Workflow files the person has just agreed to for this start. */
  agreedWorkflowFiles?: Readonly<Record<string, string>> | undefined }>;

/** The Workflow files another computer shows the person before it starts them, each with the digest of the text they see. */
export function readReviewedWorkflowFilesV1(refused: ActionExecuteResult): Readonly<Record<string, string>> | null {
  const details = readRecord(refused.ok ? null : refused.details);
  const files = readRepositoryWorkflowReviewFilesV1(readRecord(details.review).preview);
  return files ? Object.fromEntries(files.map(({ path, yaml }) => [path, computeSha256HexDigest(yaml)])) : null;
}

export function readRepositoryWorkflowReviewFilesV1(preview: unknown): WorkflowRepositoryRunReviewV1['files'] | null {
  const repository = readRecord(readRecord(readRecord(preview).hostReviewedContent).repositoryWorkflowReview);
  return WorkflowRepositoryRunReviewV1Schema.shape.files.safeParse(repository.files).data ?? null;
}

export function hasAgreedWorkflowFilesV1(saved: Readonly<Record<string, string>>, reviewed: Readonly<Record<string, string>>): boolean {
  return Object.entries(reviewed).every(([path, digest]) => saved[path] === digest);
}

/** Adds the person's yes to the Workflow files of this start, or else their saved yes to the one file this request names. Without it that computer asks them. */
export async function addWorkflowFileConsentV1({ actionId, input, workspaceRefId, agreedWorkflowFiles }: ProjectRequestV1, rows: ProjectRequestRowsV1,
  readDigestsByPath: (project: Readonly<{ serverId: string; projectId: string }>) => Promise<Readonly<Record<string, string>>>): Promise<ProjectRequestRowsV1> {
  const folder = isWorkflowProjectTrustReadActionIdV1(actionId) ? rows.workspaceRefs.find(({ id }) => id === workspaceRefId) : undefined;
  const named = z.object({ workflow: z.optional(z.string()), source: z.optional(z.object({ workflow: z.optional(z.string()) })) }).safeParse(input);
  const workflow = named.success ? parseWorkflowDefinitionRefV1(named.data.source?.workflow ?? named.data.workflow) : null;
  if (!folder || workflow?.kind !== 'repo') return rows;
  const project = projectWorkspaceRefV1(folder);
  const digest = agreedWorkflowFiles ? undefined
    : (await readDigestsByPath({ serverId: project.serverId, projectId: project.projectKey }).catch(() => null))?.[workflow.path];
  const trustedWorkflows = agreedWorkflowFiles ?? (digest ? { [workflow.path]: digest } : null);
  return trustedWorkflows ? { ...rows, setups: withSetupValue(rows.setups ?? [], project, { trustedWorkflows }) } : rows;
}

/** Adds which setup steps the person agreed to, as their own device saved it. Without it that computer asks them. */
export async function addProjectSetupConsentsV1(actionId: string, rows: ProjectRequestRowsV1,
  readConsents: () => Promise<readonly ProjectTrustRevocationListRowV1[]>): Promise<ProjectRequestRowsV1> {
  // Terminals and databases are only listed: that starts nothing.
  if (rows.workspaceRefs.length === 0 || actionId === 'machines.terminal.list' || actionId === ACTION_INVOKE_ACTION_ID_V1) return rows;
  const consents = await readConsents().catch(() => []);
  let setups = rows.setups ?? [];
  for (const project of rows.workspaceRefs.map(projectWorkspaceRefV1)) {
    // Both are of one Home, whatever name each has for it.
    const consent = consents.find(item => item.project.projectId === project.projectKey);
    const trustedSetup = consent && 'value' in consent ? consent.value.reviewedEffectDigest : undefined;
    if (trustedSetup) setups = withSetupValue(setups, project, { trustedSetup });
  }
  return { ...rows, ...(setups.length ? { setups } : {}) };
}

/** Adds where the person's Services and scripts run in the folder this request is for. It says nothing about a folder whose saved place can't be read. */
export async function addProjectExecutionSettingsV1({ actionId, input, workspaceRefId }: ProjectRequestV1, rows: ProjectRequestRowsV1,
  readSettings: (input: Readonly<{ workspace: Readonly<{ serverId: string; refId: string }> }>) => Promise<WorkspaceExecutionSettingsReadResultV1>): Promise<ProjectRequestRowsV1> {
  // A terminal that opens with a package script runs that script.
  const runsScript = isMachineTerminalOpenOrRestartActionIdV1(actionId) && readRecord(readRecord(input).launch).kind === 'package_script';
  if (!runsScript && actionId !== 'localServices.launcher.start' && actionId !== 'localServices.actions.restartManaged'
    && (!isProjectFiniteActionIdV1(actionId) || actionId === PROJECT_PREPARE_ACTION_ID_V1)) return rows;
  const named = rows.workspaceRefs.filter(({ id }) => id === workspaceRefId);
  const folders = await Promise.all((named.length ? named : rows.workspaceRefs).map(async ref => {
    return { ref, read: await readSettings({ workspace: { serverId: ref.serverId, refId: ref.id } }) };
  }));
  let setups = rows.setups ?? [];
  for (const { ref, read } of folders) {
    if (read.status !== 'ready') continue;
    const project = projectWorkspaceRefV1(ref);
    const sent = setups.find(({ key }) => key.serverId === project.serverId && key.projectKey === project.projectKey)?.value.executionSettings;
    setups = withSetupValue(setups, project, { executionSettings: { ...sent, [ref.id]: read.settings } });
  }
  return { ...rows, ...(setups.length ? { setups } : {}) };
}

/** The other computer's reader for what `addProjectExecutionSettingsV1` sent. A folder the request says nothing about is unavailable, not unset, so this computer never chooses the place. */
export function createSentWorkspaceExecutionConfigClientV1(rows: ProjectRequestRowsV1, isCurrent: () => boolean | Promise<boolean>) {
  return createWorkspaceExecutionConfigClientV1({ mode: 'plain', material: null, isCurrent, transport: {
    read: async ({ address }) => {
      const settings = rows.setups?.find(({ value }) => value.executionSettings && Object.hasOwn(value.executionSettings, address.refId))?.value.executionSettings?.[address.refId];
      if (settings === undefined) throw new Error('This request brought no settings for that folder');
      return settings ? { status: 'present', revision: 0, content: { t: 'plain', v: settings } } : { status: 'absent' };
    },
    mutate: async () => { throw new Error('Only the person\'s own device saves them'); },
  } });
}

type SetupPorts = Readonly<{ readArtifact(artifactId: string): Promise<ProjectSetupArtifactV1 | null>; signal?: AbortSignal | undefined }>;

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

function readStartProjectFolder(rows: ProjectRequestRowsV1, machineId: string, rootPath: string) {
  // All of these rows are of one Home, whatever name each has for it.
  const folder = resolveWorkspaceRefV1(rows.workspaceRefs, { serverId: 'home', machineId, rootPath }, { normalizeServerId: () => 'home' });
  if (folder.kind !== 'resolved') return undefined;
  const project = projectWorkspaceRefV1(folder.ref);
  const saved = rows.setups?.find(({ key }) => key.serverId === project.serverId && key.projectKey === project.projectKey);
  return { ref: folder.ref, saved };
}

export function hasStartProjectContentV1(rows: ProjectRequestRowsV1, machineId: string, directory: string): boolean {
  const value = readStartProjectFolder(rows, machineId, directory)?.saved?.value;
  return Boolean(value?.setupSelection || value?.setupContent || Object.keys(value?.environmentBindings?.bindings ?? {}).length);
}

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
  const folder = readStartProjectFolder(rows, machineId, rootPath);
  if (!folder?.saved) return { project: { rows: { workspaceRefs: folder ? [folder.ref] : [] } }, missingSecrets: [] };
  const { key, value: { environmentBindings, ...value } } = await openSetup(folder.saved, input);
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
