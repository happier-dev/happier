import { admitItemRecipientsV1, buildItemSharesKvKeyV1, createItemShareStoreV1, type ItemRecipientAdmissionV1,
  type ItemShareKindV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { ItemShareRecordHost } from '@happier-dev/protocol/actions/executor/itemShares';
import type { ShareRecordTransportV1 } from '@happier-dev/protocol/teams/shareRecordStoreV1';
import { createCliAccountKvJsonTransport, resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';

type Home = Readonly<{ credentials: StoredCredentials; serverBaseUrl: string; signal?: AbortSignal }>;

/**
 * One of this Account's own share records. The admitted Account mode decides whether one is
 * needed; its owner admits Plain only while this computer holds no active Account keys.
 */
export async function openShareRecordForRead(input: Home, key: string,
): Promise<Readonly<{ mode: 'plain' } | { mode: 'e2ee'; transport: ShareRecordTransportV1 }>> {
  const { credentials } = input;
  const authorization = { Authorization: `Bearer ${credentials.token}` };
  const storage = await resolveCliAccountContentStorageContext({ credentials,
    serverBaseUrl: input.serverBaseUrl, authorizationHeaders: authorization, usage: 'identity', signal: input.signal });
  if (storage.mode === 'plain') return { mode: 'plain' };
  return { mode: 'e2ee', transport: createCliAccountKvJsonTransport({ credentials, key, serverBaseUrl: input.serverBaseUrl,
    signal: input.signal, readStorage: storage, resolveAuthorizationHeaders: () => authorization }) };
}

/** The record for a share pressed on this computer. `needs_key`: this computer can't read it or can't save it. */
export async function openShareRecordForPress(input: Home & Readonly<{
  resolveAuthorizationHeaders?: Parameters<typeof createCliAccountKvJsonTransport>[0]['resolveAuthorizationHeaders'];
}>, key: string): Promise<Readonly<{ mode: 'plain' | 'needs_key' }> | Readonly<{ mode: 'e2ee'; transport: ShareRecordTransportV1 }>> {
  const { credentials, serverBaseUrl, signal } = input;
  // The key history of this computer's own Account opens only to its ordinary sign-in, never to an Action's proof.
  const authorization = { Authorization: `Bearer ${credentials.token}` };
  let storage: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>;
  try {
    storage = await resolveCliAccountContentStorageContext({ credentials, serverBaseUrl, signal, authorizationHeaders: authorization });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'account_storage_currentness_unavailable') return { mode: 'needs_key' };
    throw error;
  }
  if (storage.mode === 'plain') return { mode: 'plain' };
  // This computer's stored key opens the record but can't seal the Account's current writes.
  if (storage.admittedWritePolicy.writeRule === 'current' && !('contentRoot' in storage.material && storage.material.contentRoot)) return { mode: 'needs_key' };
  return { mode: 'e2ee', transport: createCliAccountKvJsonTransport({ credentials, key, serverBaseUrl, signal, readStorage: storage,
    resolveAuthorizationHeaders: input.resolveAuthorizationHeaders ?? (() => authorization) }) };
}

export async function openItemShareRecordForPress(input: Parameters<typeof openShareRecordForPress>[0], itemKind: ItemShareKindV1): Promise<ItemShareRecordHost> {
  const record = await openShareRecordForPress(input, buildItemSharesKvKeyV1(itemKind));
  return record.mode === 'e2ee' ? { mode: 'e2ee', accountId: readAccountIdFromToken(input.credentials.token), store: createItemShareStoreV1(itemKind, record.transport) } : record;
}

/** Whom the person chose for their items of one kind. Null when this computer can't read it. */
export async function readItemShares(input: Home, itemKind: ItemShareKindV1): Promise<ItemSharesV1 | null> {
  return await openShareRecordForRead(input, buildItemSharesKvKeyV1(itemKind))
    .then(async record => record.mode === 'e2ee' ? await createItemShareStoreV1(itemKind, record.transport).read() : null)
    .catch(() => null);
}

/** One read for a whole delivery pass. Null when this computer can't read the record; an Account without one names nobody. */
export async function readItemShareAdmissionsIfReadable(input: Home, itemKind: ItemShareKindV1): Promise<((id: string) => ItemRecipientAdmissionV1) | null> {
  try {
    const record = await openShareRecordForRead(input, buildItemSharesKvKeyV1(itemKind));
    const document = record.mode === 'e2ee' ? await createItemShareStoreV1(itemKind, record.transport).read() : null;
    return id => admitItemRecipientsV1(document, id);
  } catch { return null; }
}

/** The same read where a record this computer can't read simply admits nobody, so another device delivers. */
export async function readItemShareAdmissions(input: Home, itemKind: ItemShareKindV1): Promise<(id: string) => ItemRecipientAdmissionV1> {
  return await readItemShareAdmissionsIfReadable(input, itemKind) ?? (() => () => false);
}

/** Changes this Account's own record. A Plain Account keeps none. */
export async function editItemShares(input: Home, itemKind: ItemShareKindV1, change: (document: ItemSharesV1) => ItemSharesV1): Promise<void> {
  const record = await openShareRecordForRead(input, buildItemSharesKvKeyV1(itemKind));
  if (record.mode === 'e2ee') await createItemShareStoreV1(itemKind, record.transport).edit(change);
}
