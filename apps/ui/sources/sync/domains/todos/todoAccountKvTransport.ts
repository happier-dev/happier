import { TaskResourceClientErrorV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import type { AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { ACCOUNT_KV_BULK_READ_MAX, ACCOUNT_KV_HOME_UPDATE_REQUIRED, kvBulkGet, kvGet, kvList, kvMutate, type KvItem } from '@/sync/api/account/apiKv';
import type { ServerFetch } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import { resolveTodoAccountStorageContext } from './todoOps';
import { openUiAccountKvJsonRow, sealUiAccountKvJsonValue } from '@/sync/ops/account/accountKvJsonTransport';
import { admitTodoStorageValue, toTodoStoredContentUnavailableError } from './todoStoredContent';
import type { TaskResourceEncryption } from '@/sync/encryption/taskResourceCrypto';

/** Reuses Todo's released envelope and authoritative Account-mode admission. */
export function createTodoAccountKvTransport(args: Readonly<{
  credentials: AuthCredentials; request: ServerFetch; requireCurrent: () => void;
  onMutationIssued?: () => void;
  serverId?: string; signal?: AbortSignal; resolveEncryption?: () => Promise<TaskResourceEncryption | null>;
}>): AccountJsonKvCollectionPort {
  const context = async (usage: 'identity' | 'fresh-authority') => {
    args.requireCurrent();
    const encryption = await args.resolveEncryption?.();
    args.requireCurrent();
    const value = await resolveTodoAccountStorageContext(args.credentials, {
      request: args.request, usage, serverId: args.serverId, signal: args.signal,
      ...(args.resolveEncryption ? { encryption: encryption ?? null } : {}),
    });
    args.requireCurrent();
    return value;
  };
  const openRow = async (key: string, row: KvItem | null | undefined, admitted: Awaited<ReturnType<typeof context>>) => {
    if (!row) return { value: null, version: -1 };
    const opened = await openUiAccountKvJsonRow({ credentials: args.credentials, row, context: admitted, requireCurrent: args.requireCurrent });
    return { ...opened, value: opened.tombstone ? null : admitTodoStorageValue(key, opened.value) };
  };
  return {
    read: async key => {
      const admitted = await context('identity');
      const row = await kvGet(args.credentials, key, { request: args.request, retry: 'none' });
      args.requireCurrent();
      return await openRow(key, row, admitted);
    },
    readMany: async keys => {
      const unique = [...new Set(keys)];
      const result = new Map<string, Readonly<{ value: unknown; version: number }>>();
      if (unique.length === 0) return result;
      const admitted = await context('identity');
      for (let offset = 0; offset < unique.length; offset += ACCOUNT_KV_BULK_READ_MAX) {
        const batch = unique.slice(offset, offset + ACCOUNT_KV_BULK_READ_MAX);
        const { values } = await kvBulkGet(args.credentials, batch, { request: args.request, retry: 'none' });
        args.requireCurrent();
        const byKey = new Map(values.map(row => [row.key, row]));
        for (const key of batch) {
          result.set(key, await openRow(key, byKey.get(key), admitted));
        }
      }
      return result;
    },
    list: async prefix => {
      const admitted = await context('identity');
      const rows: { key: string; value: unknown; version: number }[] = [];
      const seen = new Set<string>();
      let afterKey: string | undefined;
      for (;;) {
        const page = await kvList(args.credentials, { prefix, limit: 1000, afterKey, request: args.request, retry: 'none' });
        args.requireCurrent();
        for (const row of page.items) {
          if (!row.key.startsWith(prefix) || seen.has(row.key)) throw new Error('task_content_invalid');
          seen.add(row.key);
          const opened = await openUiAccountKvJsonRow({ credentials: args.credentials, row, context: admitted, requireCurrent: args.requireCurrent });
          if (!opened.tombstone) rows.push({ key: row.key, version: opened.version, value: admitTodoStorageValue(row.key, opened.value) });
        }
        if (page.items.length < 1000) return rows;
        afterKey = page.items[page.items.length - 1]!.key;
      }
    },
    mutate: async mutations => {
      const admitted = await context('fresh-authority');
      const encoded = await Promise.all(mutations.map(async row => {
        try {
          const value = admitTodoStorageValue(row.key, row.value, true);
          return { key: row.key, version: row.version, value: await sealUiAccountKvJsonValue(args.credentials, admitted, value) };
        } catch (error) {
          throw toTodoStoredContentUnavailableError(row.key, error);
        }
      }));
      args.requireCurrent();
      const result = await kvMutate(args.credentials, encoded, {
        request: args.request, retry: 'none', onIssued: args.onMutationIssued,
      }).catch((error: unknown) => {
        if (error instanceof HappyError && error.code === ACCOUNT_KV_HOME_UPDATE_REQUIRED) {
          throw new TaskResourceClientErrorV1(error.code);
        }
        throw error;
      });
      if (result.success) return result;
      args.requireCurrent();
      return { success: false, errors: await Promise.all(result.errors.map(async row => {
        const opened = await openUiAccountKvJsonRow({ credentials: args.credentials, row, context: admitted, requireCurrent: args.requireCurrent });
        return { key: row.key, version: opened.version, value: opened.tombstone ? null : admitTodoStorageValue(row.key, opened.value) };
      })) };
    },
  };
}
