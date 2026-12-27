import { AccountModeDowngradeUnverifiedError, admitOwnItemPlainMode } from '@happier-dev/sync-client/account/accountModeAdmission';
import { createTaskResourceClientV1, TaskResourceClientErrorV1, type TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { log } from '@/log';
import { readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { createUiTaskResourceCrypto, type TaskResourceEncryption } from '@/sync/encryption/taskResourceCrypto';
import { createServerFetchForActiveServer, type ServerFetch } from '@/sync/http/client';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { resolveTodoAccountStorageContext } from './todoOps';
import { readItemShareAdmissions } from '@/sync/ops/teams/shareRecordTransport';
import { createUiAccountKvCipherForStorageContext } from '@/sync/ops/account/accountKvJsonTransport';

export function createUiTaskResourceOptions(args: Readonly<{
  credentials: AuthCredentials; accountId: string; serverId: string; request: ServerFetch; requireCurrent: () => void; signal?: AbortSignal;
  resolveEncryption?: () => Promise<TaskResourceEncryption | null>;
}>): TaskResourceClientOptionsV1 {
  const crypto = createUiTaskResourceCrypto(args.resolveEncryption ?? getSyncSingleton()?.encryption ?? null,
    { serverId: args.serverId, accountId: args.accountId });
  // Hosts construct this adapter for one captured Action/refresh, sharing its identity read across rows.
  let identityAdmission: ReturnType<typeof resolveTodoAccountStorageContext> | undefined;
  const accountCipher = async (usage: 'identity' | 'fresh-authority') => {
    args.requireCurrent();
    const readContext = async () => {
      const encryption = await args.resolveEncryption?.();
      args.requireCurrent();
      return await resolveTodoAccountStorageContext(args.credentials, { request: args.request, usage,
        serverId: args.serverId, signal: args.signal, ...(args.resolveEncryption ? { encryption: encryption ?? null } : {}) });
    };
    const context = await (usage === 'identity' ? identityAdmission ??= readContext() : readContext());
    args.requireCurrent();
    if (context.mode !== 'e2ee') throw new TaskResourceClientErrorV1('task_encryption_mode_mismatch');
    return context;
  };
  return {
    accountId: args.accountId, requireCurrent: args.requireCurrent, signal: args.signal,
    admitPlainItem: own => {
      try { admitOwnItemPlainMode({ own, custody: readAccountE2eeCustody(args.credentials) }); }
      catch (error) {
        if (error instanceof AccountModeDowngradeUnverifiedError) throw new TaskResourceClientErrorV1(error.code);
        throw error;
      }
    },
    readHomeId: () => resolvePortableServerIdentityForRoutingId(args.serverId),
    crypto: { ...crypto,
      openAccount: async ciphertext => {
        const cipher = createUiAccountKvCipherForStorageContext(args.credentials, await accountCipher('identity'));
        args.requireCurrent();
        return await cipher.open(ciphertext);
      },
      sealAccount: async value => {
        const context = await accountCipher('fresh-authority');
        const writePolicy = admitAccountWritePolicy({ mode: context.mode, accountScopedWriteV2At: context.accountScopedWriteV2At ?? null });
        if (writePolicy.writeRule === 'predecessor') {
          if (context.rotatedAccountMaterial) throw new TaskResourceClientErrorV1('resource_encryption_material_unavailable');
          return await crypto.sealAccount(value);
        }
        const cipher = createUiAccountKvCipherForStorageContext(args.credentials, context);
        args.requireCurrent();
        return await cipher.sealEncrypted(value);
      },
    },
    request: async ({ method, path, body }) => {
      args.requireCurrent();
      const response = await args.request(path, { method, headers: { Authorization: `Bearer ${args.credentials.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(args.signal ? { signal: args.signal } : {}) }, { retry: 'none' });
      const value: unknown = await response.json();
      args.requireCurrent();
      return { status: response.status, body: value };
    },
  };
}
export function createUiTaskResourceClient(args: Parameters<typeof createUiTaskResourceOptions>[0]) {
  return createTaskResourceClientV1(createUiTaskResourceOptions(args));
}

/**
 * The owner's later-member Task key repair on the membership-change wake: the shared owed loop over the
 * Task owed census. A Home without Task resources has nothing to repair; every other failure reaches the
 * wake's own error path.
 */
export async function prepareOwedTaskKeys(args: Readonly<{
  credentials: AuthCredentials; accountId: string; serverId: string; isCurrent: () => boolean;
}>): Promise<void> {
  const request = createServerFetchForActiveServer(undefined, { credentials: args.credentials, isCurrent: args.isCurrent });
  const requireCurrent = () => { if (!args.isCurrent()) throw new TaskResourceClientErrorV1('account_currentness_unavailable', 'failed'); };
  try {
    await createUiTaskResourceClient({ credentials: args.credentials, accountId: args.accountId, serverId: args.serverId,
      request, requireCurrent }).prepareOwed(() => readItemShareAdmissions({ serverId: args.serverId, accountId: args.accountId }, 'task'), () => {
        if (args.isCurrent()) log.log('Task owner key refresh deferred');
      });
  } catch (error) {
    if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error;
  }
}
