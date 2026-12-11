import { openAccountKvJsonRow } from '@happier-dev/protocol/crypto/accountKvCipher';
import { readMachineOutcomeSummaries, type MachineResourceOutcomeV1 } from '@happier-dev/protocol/machines/resources/machineOutcomeSummaryV1';
import { kvGet, kvList } from '@/sync/api/account/apiKv';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerFetch } from '@/sync/http/client';
import { createUiAccountKvCipherForStorageContext } from '@/sync/ops/account/accountKvJsonTransport';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

// The Account KV list endpoint admits up to 1000 rows per page.
const KV_PAGE_SIZE = 1000;

export async function readMachineResourcesOutcomes(
  account: LazyActionAccountContext,
  serverId: string,
  keys: readonly string[] | undefined,
  signal?: AbortSignal,
): Promise<{ status: 'ready'; outcomes: MachineResourceOutcomeV1[] } | { status: 'unavailable' }> {
  if (!areServerProfileIdentifiersEquivalent(serverId, account.serverId)) return { status: 'unavailable' };
  return withActionAccountRequestSignal(account, signal, async ownedSignal => {
    const { credentials } = account;
    const { accountMode, encryption } = await account.resolveAccountEncryption(ownedSignal);
    const requireCurrent = () => {
      account.assertCurrent();
      ownedSignal?.throwIfAborted();
    };
    const request: ServerFetch = (path, init, options) => account.request(path, { ...init, signal: ownedSignal }, options);
    const requestOptions = { request, retry: 'none' as const };
    const cipher = createUiAccountKvCipherForStorageContext(credentials, { mode: accountMode, encryption });
    const open = (row: Readonly<{ value: string | null; version: number }>) =>
      openAccountKvJsonRow({ row, cipher, requireCurrent });
    const outcomes = await readMachineOutcomeSummaries({
      async read(key) {
        const row = await kvGet(credentials, key, requestOptions);
        return row ? open(row) : { value: null, version: -1 };
      },
      async list(prefix) {
        const rows: { key: string; value: unknown; version: number }[] = [];
        let afterKey: string | undefined;
        for (;;) {
          const { items } = await kvList(credentials, { ...requestOptions, prefix, afterKey, limit: KV_PAGE_SIZE });
          const openedItems = await Promise.all(items.map(open));
          for (let i = 0; i < items.length; i += 1) {
            const opened = openedItems[i]!;
            if (!opened.tombstone) rows.push({ key: items[i]!.key, ...opened });
          }
          if (items.length < KV_PAGE_SIZE) return rows;
          afterKey = items[items.length - 1]!.key;
        }
      },
    }, keys);
    requireCurrent();
    return { status: 'ready', outcomes: outcomes.filter(outcome =>
      areServerProfileIdentifiersEquivalent(outcome.serverId, account.serverId)) };
  });
}
