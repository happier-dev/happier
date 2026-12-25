import { prepareWorkspaceSyncRequestV1, type PreparedWorkspaceSyncRequestV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { randomUUID } from '@/platform/randomUUID';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';

/** This device holds the person's keys, so it opens and writes their rows for a Sync on another person's computer. */
export async function prepareWorkspaceSyncRequestOnDevice(input: Readonly<{
    account: Parameters<typeof createUiProjectAccountRowsClient>[0];
    actionId: string; actionInput: unknown; requestId: string; signal?: AbortSignal;
}>): Promise<PreparedWorkspaceSyncRequestV1> {
    input.signal?.throwIfAborted();
    const rows = createUiProjectAccountRowsClient(input.account);
    return await prepareWorkspaceSyncRequestV1({ actionId: input.actionId, actionInput: input.actionInput, requestId: input.requestId, device: {
        createId: randomUUID, nowMs: Date.now,
        read: () => rows.read(input.signal),
        // A started change finishes even when the screen stops waiting, so the Account and the computer agree.
        write: change => rows.mutateSnapshot(change),
    } });
}
