import type { ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { addProjectSetupConsentsV1, openProjectRequestSetupsV1, prepareStartProjectV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1, type PreparedStartProjectV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { createProjectSetupTrustClient } from '@/workspaces/projectSetup/projectSetupTrust';
import { createProjectAccountSnapshotMutation, mutateProjectAccountOrganization, readProjectAccountRows } from '@/workspaces/projectAccountRows';

type Device = Readonly<{ credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string; signal?: AbortSignal }>;

/** This computer holds the person's keys, so it opens their rows for work on another person's computer. */
async function readRows({ credentials, serverId, serverHttpBaseUrl, machineId, signal }: Device, actionId: string) {
  const rows = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRows({ credentials, serverId,
    ...(signal ? { signal } : {}), selection: { kinds: ['workspace-ref', 'project-organization'] } }));
  return await addProjectSetupConsentsV1(actionId, selectProjectRequestRowsV1(rows, machineId), () => createProjectSetupTrustClient({ credentials,
    serverHttpBaseUrl, ...(signal ? { signal } : {}) }).list());
}
const readArtifactOf = ({ credentials, serverHttpBaseUrl, signal }: Device) => (artifactId: string) => runWithServerHttpBaseUrl(serverHttpBaseUrl,
  () => createCredentialedAccountArtifactStore(credentials).read(artifactId, { ...(signal ? { signal } : {}) }));

export async function readProjectRequestRowsOnDevice(device: Device, actionId: string) {
  return await openProjectRequestSetupsV1(actionId, await readRows(device, actionId), readArtifactOf(device), device.signal);
}

/** The person's own Project in the folder where their Session on another person's computer starts. */
export async function readStartProjectOnDevice(device: Device, directory: string,
  readSavedSecrets: Parameters<typeof prepareStartProjectV1>[0]['readSavedSecrets']): Promise<PreparedStartProjectV1> {
  return await prepareStartProjectV1({ rows: await readRows(device, 'session.spawn_new'), directory, machineId: device.machineId, readSavedSecrets,
    readArtifact: readArtifactOf(device), signal: device.signal });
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
