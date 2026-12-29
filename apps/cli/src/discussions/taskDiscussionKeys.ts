import { openDiscussionArtifactWrappedKeyV1, openDiscussionTaskWrappedKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import { artifactDataKeyOpeningBindingV1, artifactDataKeyOpeningPurposesV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { DiscussionSummaryV1 } from '@happier-dev/protocol/discussions/models';
import { DiscussionListResponseV1Schema, DiscussionMessagesResponseV1Schema, type DiscussionCreateRequestV1 } from '@happier-dev/protocol/discussions/api';
import { bindDiscussionActionHttpRequestV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { createCliTaskResourceClient } from '@/api/client/taskResourceTransport';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { decodeBase64, decryptWithDataKeyResult } from '@/api/encryption';
import { openResourceDataKey, ResourceDataKeyUnavailableError, type ResourceDataKey, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { admitOwnItemPlainMode, isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountModeAdmission';
import { isPlainItemCommentDiscussionV1, readDiscussionAnchorArtifactIdV1 } from '@happier-dev/protocol/discussions/artifactCommentRecipientsV1';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';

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
  row: Pick<DiscussionSummaryV1, 'id' | 'encryptionMode' | 'dataEncryptionKey' | 'taskKey' | 'artifactKey'>
    & Partial<Pick<DiscussionSummaryV1, 'anchor'>>,
  history?: ResourceDataKeyHistory, readAnchor?: () => Promise<DiscussionSummaryV1['anchor']>): Promise<ResourceDataKey> {
  if (row.taskKey) {
    if (row.encryptionMode !== 'e2ee' || row.dataEncryptionKey !== null) throw new ResourceDataKeyUnavailableError();
    return openCliDiscussionTaskKey(credentials, row.taskKey.wrappedDiscussionKey, row.taskKey.encryptedTaskKey, history);
  }
  // The caller's own envelope comes first. Without one, whoever opens the commented item opens its comments with that key.
  if (row.artifactKey && row.encryptionMode === 'e2ee' && row.dataEncryptionKey === null) {
    const { wrappedDiscussionKey, encryptedArtifactKey } = row.artifactKey;
    let anchor = row.anchor;
    if (anchor === undefined && readAnchor && readEncryptedDataKeyEnvelopeV1Base64Tag(encryptedArtifactKey) === ENCRYPTED_DATA_KEY_SELF_TAG) {
      anchor = await readAnchor();
    }
    const artifactId = readDiscussionAnchorArtifactIdV1(anchor);
    const bindings = artifactDataKeyOpeningPurposesV1(undefined).flatMap(purpose => purpose === 'library-item'
      ? artifactId === null ? [] : [artifactDataKeyOpeningBindingV1(purpose, artifactId)]
      : [{ purpose }]);
    // The current key answers for every purpose before the recovery history is asked.
    const attempts = [undefined, ...(history ? [history] : [])].flatMap(keys =>
      bindings.map(binding => ({ ...binding, history: keys })));
    for (const attempt of attempts) {
      const artifact = await openResourceDataKey({ credentials, mode: 'e2ee', dataEncryptionKey: encryptedArtifactKey, ...attempt })
        .catch((error: unknown) => {
          if (error instanceof ResourceDataKeyUnavailableError) return null;
          throw error;
        });
      if (artifact?.mode === 'e2ee') return openWrappedKey((wrapped, key, open) => openDiscussionArtifactWrappedKeyV1(row.id, wrapped, key, open),
        wrappedDiscussionKey, artifact.dataKey, artifact.historical);
    }
    throw new ResourceDataKeyUnavailableError();
  }
  return openResourceDataKey({ credentials, mode: row.encryptionMode, dataEncryptionKey: row.dataEncryptionKey, purpose: 'discussion', history });
}

export async function admitCliDiscussionForMutation(params: Readonly<{
  credentials: StoredCredentials;
  row: DiscussionSummaryV1;
  serverUrl: string;
  ownRequester?: boolean;
  signal?: AbortSignal;
  readMessages?: (bound: ReturnType<typeof bindDiscussionActionHttpRequestV1>) => Promise<unknown>;
}>): Promise<void> {
  const { credentials, row, serverUrl, signal } = params;
  if (row.encryptionMode !== 'plain' || row.publicReviewLinkV1) return;
  try {
    admitOwnItemPlainMode({ own: params.ownRequester !== false && row.ownerAccountId === readAccountIdFromToken(credentials.token),
      custody: readAccountE2eeCustody(credentials) });
  } catch (error) {
    if (!isAccountModeDowngradeUnverifiedError(error) || !await isPlainItemCommentDiscussionV1(row, async () => {
      const bound = bindDiscussionActionHttpRequestV1('discussion.read', { discussionId: row.id, throughSeq: 1 });
      const value = params.readMessages ? await params.readMessages(bound) : (await axios.get(
        serverUrl.replace(/\/+$/, '') + bound.path, { signal,
          headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}` } })).data;
      return DiscussionMessagesResponseV1Schema.parse(value).messages[0];
    })) throw error;
  }
}

export async function readCommittedDiscussionCreation(creationLocalId: string,
  request: (bound: ReturnType<typeof bindDiscussionActionHttpRequestV1>) => Promise<unknown>,
): Promise<DiscussionSummaryV1 | null> {
  for (const state of ['active', 'archived'] as const) {
    let cursor: string | undefined;
    do {
      const bound = bindDiscussionActionHttpRequestV1('discussion.list', {
        creationLocalId, state, ...(cursor === undefined ? {} : { cursor }),
      });
      const value = DiscussionListResponseV1Schema.parse(await request(bound));
      const row = value.discussions.find(row => row.creationLocalId === creationLocalId);
      if (row) return row;
      cursor = value.nextCursor ?? undefined;
    } while (cursor !== undefined);
  }
  return null;
}

/** The admitted Session publisher verifies the supplied ciphertext before relaying it. */
export async function openCliDiscussionCreationKey({ credentials, serverUrl, request, signal }: Readonly<{
  credentials: StoredCredentials; serverUrl: string; request: DiscussionCreateRequestV1; signal?: AbortSignal;
}>): Promise<ResourceDataKey> {
  const { anchor, taskKey, dataEncryptionKey } = request;
  if (!taskKey && !dataEncryptionKey && request.titleContent.t === 'encrypted') {
    // A replay of an already committed create omits creation-only key fields.
    // Read the original creator's envelope locally; the request stays intact.
    const accountId = readAccountIdFromToken(credentials.token);
    if (!accountId) throw new ResourceDataKeyUnavailableError();
    const id = deriveDiscussionIdV1({ createdByAccountId: accountId, creationLocalId: request.creationLocalId, anchor });
    const row = await readCommittedDiscussionCreation(request.creationLocalId, async ({ path }) => {
      const response = await axios.get(serverUrl.replace(/\/+$/, '') + path, { signal,
        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}` } });
      return response.data;
    });
    if (!row?.keyReadiness || row.id !== id || row.encryptionMode !== 'e2ee') throw new ResourceDataKeyUnavailableError();
    return openCliDiscussionKey(credentials, row);
  }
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
