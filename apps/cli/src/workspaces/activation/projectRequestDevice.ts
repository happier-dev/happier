import type { ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { saveProjectRequestRowsV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { createProjectAccountSnapshotMutation, mutateProjectAccountOrganization, readProjectAccountRows } from '@/workspaces/projectAccountRows';

type Device = Readonly<{ credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string; signal?: AbortSignal }>;

/** This computer holds the person's keys, so it opens their rows for work on another person's computer. */
export async function readProjectRequestRowsOnDevice({ credentials, serverId, serverHttpBaseUrl, machineId, signal }: Device) {
  const rows = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRows({ credentials, serverId,
    ...(signal ? { signal } : {}), selection: { kinds: ['workspace-ref', 'project-organization'] } }));
  return selectProjectRequestRowsV1(rows, machineId);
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
