import { collectStorageCategoryPages, type MachineStorageCategoryListResultV1 } from '@happier-dev/protocol/storage/storageV1';
import type { MachineStorageCategoryInput, MachineStorageClients, MachineStorageFailure, MachineStorageResult } from './machineRpc';

export async function readStorageCategoryPages(
    input: Omit<MachineStorageCategoryInput, 'cursor'>,
    client: MachineStorageClients['categoryClient'],
): Promise<MachineStorageResult<MachineStorageCategoryListResultV1>> {
    return collectStorageCategoryPages<MachineStorageFailure>(input.categoryId, async (cursor) => {
        if (input.signal?.aborted) return { ok: false, reason: 'request_failed' };
        const page = await client({ ...input, ...(cursor ? { cursor } : {}) });
        if (input.signal?.aborted) return { ok: false, reason: 'request_failed' };
        return page;
    }, { ok: false, reason: 'invalid_response' });
}
