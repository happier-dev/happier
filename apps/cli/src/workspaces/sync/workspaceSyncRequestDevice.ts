import { randomUUID } from 'node:crypto';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { prepareWorkspaceSyncRequestV1, WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1, WORKSPACE_SYNC_CLIENT_REQUIRED_MESSAGE_V1,
  type PreparedWorkspaceSyncRequestV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { createProjectAccountSnapshotMutation, readProjectAccountRows } from '@/workspaces/projectAccountRows';

/** This installation holds the person's keys, so it opens and writes their rows for a Sync on another person's computer. */
export async function prepareWorkspaceSyncRequestOnDevice(input: Readonly<{
  credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string;
  actionId: string; actionInput: unknown; requestId: string; signal?: AbortSignal;
}>): Promise<PreparedWorkspaceSyncRequestV1> {
  // An Agent or a Workflow on another person's computer runs without them.
  if (readAccountE2eeCustody(input.credentials) !== 'active') {
    throw createActionExecuteFailureError({ ok: false, errorCode: WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1,
      error: WORKSPACE_SYNC_CLIENT_REQUIRED_MESSAGE_V1, effectAttempted: false });
  }
  input.signal?.throwIfAborted();
  const account = { credentials: input.credentials, serverId: input.serverId };
  const atHome = <T>(run: () => Promise<T>) => runWithServerHttpBaseUrl(input.serverHttpBaseUrl, run);
  const mutate = createProjectAccountSnapshotMutation(account);
  return await prepareWorkspaceSyncRequestV1({ actionId: input.actionId, actionInput: input.actionInput, requestId: input.requestId, device: {
    createId: randomUUID, nowMs: Date.now,
    read: () => atHome(() => readProjectAccountRows({ ...account, ...(input.signal ? { signal: input.signal } : {}),
      selection: { kinds: ['workspace-ref', 'relationship-graph'] } })),
    // A started change finishes even when the caller stops waiting, so the Account and the computer agree.
    write: change => atHome(async () => {
      for (;;) {
        const result = await mutate(change);
        if (result.status === 'applied' || result.status === 'unchanged') return;
        if (result.status !== 'conflict') {
          throw Object.assign(new Error('The Sync link could not be saved to the Account'), { code: 'workspace_sync_settings_unavailable' });
        }
      }
    }),
  } });
}
