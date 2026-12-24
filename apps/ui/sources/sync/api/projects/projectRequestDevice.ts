import type { ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { saveProjectRequestRowsV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';

type Account = Parameters<typeof createUiProjectAccountRowsClient>[0];

/** This device holds the person's keys, so it opens their rows for work on another person's computer. */
export async function readProjectRequestRowsOnDevice(account: Account, machineId: string, signal?: AbortSignal) {
    return selectProjectRequestRowsV1(await createUiProjectAccountRowsClient(account).read(signal), machineId);
}

/** A started save finishes even when the screen stops waiting: the folder already exists on that computer. */
export async function saveProjectRequestRowsOnDevice(account: Account, machineId: string, actionId: string, result: ActionExecuteResult) {
    const rows = createUiProjectAccountRowsClient(account);
    return await saveProjectRequestRowsV1(result, { actionId, machineId,
        write: change => rows.mutateSnapshot(change),
        list: async project => { await rows.mutateOrganization({ ...project, mutate: value => ({ ...value, hidden: false }) }); } });
}
