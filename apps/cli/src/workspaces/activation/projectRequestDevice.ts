import type { ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { addProjectExecutionSettingsV1, hasAgreedWorkflowFilesV1, addProjectSetupConsentsV1, addWorkflowFileConsentV1, hasStartProjectContentV1, openProjectRequestSetupsV1, prepareStartProjectV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1, type PreparedStartProjectV1, type ProjectRequestV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { PROJECT_WORKFLOW_TRUST_PURPOSE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountServerWorkspaceWorkerPreferenceClient } from '@/api/workspaces/workspaceWorkerPreferences';
import type { StoredCredentials } from '@/persistence';
import { createProjectSetupTrustClient } from '@/workspaces/projectSetup/projectSetupTrust';
import { createProjectAccountSnapshotMutation, mutateProjectAccountOrganization, readProjectAccountRows } from '@/workspaces/projectAccountRows';

type Device = Readonly<{ credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string; signal?: AbortSignal }>;

/** This computer holds the person's keys, so it opens their rows for work on another person's computer. */
async function readSelectedRows({ credentials, serverId, serverHttpBaseUrl, machineId, signal }: Device, checkoutIds?: readonly string[]) {
  const rows = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRows({ credentials, serverId,
    ...(signal ? { signal } : {}), selection: { kinds: checkoutIds ? ['workspace-ref'] : ['workspace-ref', 'project-organization'] } }));
  return selectProjectRequestRowsV1(rows, machineId, checkoutIds);
}

async function readRows(device: Device, actionId: string) {
  return await addProjectSetupConsentsV1(actionId, await readSelectedRows(device), () => trustOf(device).list());
}

export async function readStartProjectContentOnDevice(device: Device, directory: string) {
  return hasStartProjectContentV1(await readSelectedRows(device), device.machineId, directory);
}
const trustOf = ({ credentials, serverHttpBaseUrl, signal }: Pick<Device, 'credentials' | 'serverHttpBaseUrl' | 'signal'>) =>
  createProjectSetupTrustClient({ credentials, serverHttpBaseUrl, ...(signal ? { signal } : {}) });
const readArtifactOf = ({ credentials, serverHttpBaseUrl, signal }: Device) => (artifactId: string) => runWithServerHttpBaseUrl(serverHttpBaseUrl,
  () => createCredentialedAccountArtifactStore(credentials).read(artifactId, { ...(signal ? { signal } : {}) }));

const readExecutionSettings = ({ credentials, serverHttpBaseUrl, signal }: Device): Parameters<typeof addProjectExecutionSettingsV1>[2] => {
  let config: ReturnType<typeof createAccountServerWorkspaceWorkerPreferenceClient> | undefined;
  return async folder => {
    const client = await (config ??= createAccountServerWorkspaceWorkerPreferenceClient({ token: credentials.token, credentials, serverHttpBaseUrl,
      ...(signal ? { signal } : {}), encryptionModeUsage: 'identity', context: {}, actionId: 'projects.service.placement.get',
      resolveRequestHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }) }));
    return client ? await client.getSettings(folder) : { status: 'unavailable' };
  };
};

export async function readProjectRequestRowsOnDevice(device: Device, request: ProjectRequestV1, checkoutIds?: readonly string[]) {
  if (checkoutIds) return await readSelectedRows(device, checkoutIds);
  const rows = await addWorkflowFileConsentV1(request, await readRows(device, request.actionId),
    async project => (await trustOf(device).readWorkflowTrust(project)).digestsByPath);
  const placed = await addProjectExecutionSettingsV1(request, rows, readExecutionSettings(device));
  return await openProjectRequestSetupsV1(request.actionId, placed, readArtifactOf(device), device.signal);
}

/** Opens the initiating person's consent for this exact review in their Project. */
export async function openWorkflowFileConsentOnDevice(device: Device, workspaceRefId: string, files: Readonly<Record<string, string>>) {
  const folder = (await readSelectedRows(device, [workspaceRefId])).workspaceRefs[0];
  if (!folder) return null;
  const { serverId, projectKey } = projectWorkspaceRefV1(folder);
  const client = trustOf(device);
  const snapshot = await client.readWorkflowTrust({ serverId, projectId: projectKey });
  return { agreed: hasAgreedWorkflowFilesV1(snapshot.digestsByPath, files),
    remember: () => client.approveReviewedEffect({ purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1, snapshot,
      reviewedDigestsByPath: files, authority: 'present_user' }) };
}

/** The person's own Project in the folder where their Session on another person's computer starts. */
export async function readStartProjectOnDevice(device: Device, directory: string,
  readSavedSecrets: Parameters<typeof prepareStartProjectV1>[0]['readSavedSecrets']): Promise<PreparedStartProjectV1> {
  const prepared = await prepareStartProjectV1({ rows: await readRows(device, 'session.spawn_new'), directory, machineId: device.machineId, readSavedSecrets,
    readArtifact: readArtifactOf(device), signal: device.signal });
  const rows = await addProjectExecutionSettingsV1({ actionId: 'localServices.launcher.start', input: {} },
    prepared.project.rows, readExecutionSettings(device)).catch(() => prepared.project.rows);
  device.signal?.throwIfAborted();
  return { ...prepared, project: { ...prepared.project, rows } };
}

/** A started save finishes even when the caller stops waiting: the folder already exists on that computer. */
export async function saveProjectRequestRowsOnDevice(result: ActionExecuteResult, actionId: string, { credentials, serverId, serverHttpBaseUrl, machineId }: Device) {
  const atHome = <T>(run: () => Promise<T>) => runWithServerHttpBaseUrl(serverHttpBaseUrl, run);
  const mutate = createProjectAccountSnapshotMutation({ credentials, serverId });
  return await saveProjectRequestRowsV1(result, { actionId, machineId,
    write: change => atHome(async () => {
      for (;;) {
        const { status } = await mutate(change);
        if (status === 'applied' || status === 'unchanged') return;
        if (status !== 'conflict') throw new Error(`Project rows: ${status}`);
      }
    }),
    list: project => atHome(async () => { await mutateProjectAccountOrganization({ credentials, ...project,
      mutate: value => value.hidden === false ? value : { ...value, hidden: false } }); }) });
}
