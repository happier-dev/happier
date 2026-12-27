import { openDiscussionArtifactWrappedKeyV1, openDiscussionTaskWrappedKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import type { DiscussionSummaryV1 } from '@happier-dev/protocol/discussions/models';
import type { DiscussionCreateRequestV1 } from '@happier-dev/protocol/discussions/api';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { createCliTaskResourceClient } from '@/api/client/taskResourceTransport';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { decodeBase64, decryptWithDataKeyResult } from '@/api/encryption';
import { openResourceDataKey, ResourceDataKeyUnavailableError, type ResourceDataKey, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import type { StoredCredentials } from '@/persistence';

type DiscussionKeyCredentials = Parameters<typeof openResourceDataKey>[0]['credentials'];

export async function openCliDiscussionTaskKey(credentials: DiscussionKeyCredentials, wrappedDiscussionKey: string,
  encryptedTaskKey: string, history?: ResourceDataKeyHistory): Promise<ResourceDataKey> {
  const task = await openResourceDataKey({ credentials, mode: 'e2ee', dataEncryptionKey: encryptedTaskKey, purpose: 'task', history });
  if (task.mode !== 'e2ee') throw new ResourceDataKeyUnavailableError();
  return openWrappedKey(openDiscussionTaskWrappedKeyV1, wrappedDiscussionKey, task.dataKey, task.historical);
}

async function openWrappedKey(openWrapped: typeof openDiscussionTaskWrappedKeyV1, wrappedDiscussionKey: string, wrappingKey: Uint8Array,
  historical?: true): Promise<ResourceDataKey> {
  try {
    const dataKey = await openWrapped(wrappedDiscussionKey, wrappingKey, async (ciphertext, key) => {
      const result = decryptWithDataKeyResult(decodeBase64(ciphertext), key);
      return result.status === 'authenticated' ? result.value : null;
    });
    if (!dataKey) throw new ResourceDataKeyUnavailableError();
    return { mode: 'e2ee', dataKey, dataEncryptionKey: wrappedDiscussionKey, ...(historical ? { historical } : {}) };
  } finally { wrappingKey.fill(0); }
}

export async function openCliDiscussionKey(credentials: DiscussionKeyCredentials,
  row: Pick<DiscussionSummaryV1, 'id' | 'encryptionMode' | 'dataEncryptionKey' | 'taskKey' | 'artifactKey'>, history?: ResourceDataKeyHistory): Promise<ResourceDataKey> {
  if (row.taskKey) {
    if (row.encryptionMode !== 'e2ee' || row.dataEncryptionKey !== null) throw new ResourceDataKeyUnavailableError();
    return openCliDiscussionTaskKey(credentials, row.taskKey.wrappedDiscussionKey, row.taskKey.encryptedTaskKey, history);
  }
  // The caller's own envelope comes first. Without one, whoever opens the commented item opens its comments with that key.
  if (row.artifactKey && row.encryptionMode === 'e2ee' && row.dataEncryptionKey === null) {
    const { wrappedDiscussionKey, encryptedArtifactKey } = row.artifactKey;
    const artifact = await openResourceDataKey({ credentials, mode: 'e2ee', dataEncryptionKey: encryptedArtifactKey, purpose: 'artifact', history });
    if (artifact.mode !== 'e2ee') throw new ResourceDataKeyUnavailableError();
    return openWrappedKey((wrapped, key, open) => openDiscussionArtifactWrappedKeyV1(row.id, wrapped, key, open),
      wrappedDiscussionKey, artifact.dataKey, artifact.historical);
  }
  return openResourceDataKey({ credentials, mode: row.encryptionMode, dataEncryptionKey: row.dataEncryptionKey, purpose: 'discussion', history });
}

/** The admitted Session publisher verifies the supplied ciphertext before relaying it. */
export async function openCliDiscussionCreationKey({ credentials, serverUrl, request, signal }: Readonly<{
  credentials: StoredCredentials; serverUrl: string; request: DiscussionCreateRequestV1; signal?: AbortSignal;
}>): Promise<ResourceDataKey> {
  const { anchor, taskKey, dataEncryptionKey } = request;
  if (!taskKey) return openResourceDataKey({ credentials, mode: request.titleContent.t === 'plain' ? 'plain' : 'e2ee',
    dataEncryptionKey: dataEncryptionKey ?? null, purpose: 'discussion' });
  if (anchor?.kind !== 'task' || !isInternalTaskReferenceV1(anchor.entry)) throw new ResourceDataKeyUnavailableError();
  const accountId = readAccountIdFromToken(credentials.token);
  const ownerAccountId = accountId && internalTaskOwnerAccountIdV1(anchor.entry, accountId);
  if (!accountId || !ownerAccountId) throw new ResourceDataKeyUnavailableError();
  if (taskKey.promotion) {
    return openCliDiscussionTaskKey(credentials, taskKey.wrappedDiscussionKey, taskKey.promotion.ownerKeyEnvelope.encryptedDataKey);
  }
  const client = createCliTaskResourceClient({ credentials, accountId, serverBaseUrl: serverUrl, signal,
    requireCurrent: () => signal?.throwIfAborted(), resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }) });
  const task = await client.read({ ownerAccountId, taskId: anchor.entry.entryId });
  if (!task.dataKey) throw new ResourceDataKeyUnavailableError();
  return openWrappedKey(openDiscussionTaskWrappedKeyV1, taskKey.wrappedDiscussionKey, task.dataKey);
}
