import { admitItemRecipientsV1, buildItemSharesKvKeyV1, createItemShareStoreV1, type ItemRecipientAdmissionV1,
  type ItemShareKindV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { ShareRecordTransportV1 } from '@happier-dev/protocol/teams/shareRecordStoreV1';
import { createCliAccountKvJsonTransport, resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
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

/** One read for a whole delivery pass. A record this computer can't read admits nobody, so another device delivers. */
export async function readItemShareAdmissions(input: Home, itemKind: ItemShareKindV1): Promise<(id: string) => ItemRecipientAdmissionV1> {
  const document = await openShareRecordForRead(input, buildItemSharesKvKeyV1(itemKind))
    .then(async record => record.mode === 'e2ee' ? await createItemShareStoreV1(itemKind, record.transport).read() : null)
    .catch(() => null);
  return id => admitItemRecipientsV1(document, id);
}

/** Changes this Account's own record. A Plain Account keeps none. */
export async function editItemShares(input: Home, itemKind: ItemShareKindV1, change: (document: ItemSharesV1) => ItemSharesV1): Promise<void> {
  const record = await openShareRecordForRead(input, buildItemSharesKvKeyV1(itemKind));
  if (record.mode === 'e2ee') await createItemShareStoreV1(itemKind, record.transport).edit(change);
}
