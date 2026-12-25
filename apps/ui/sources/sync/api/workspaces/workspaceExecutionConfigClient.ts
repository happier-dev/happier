import { createWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createWorkspaceExecutionConfigApiV1 } from '@/sync/api/workspaces/workspaceExecutionConfig';
import { AccountStorageCurrentnessUnavailableError, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export type WorkspaceExecutionConfigAccount = Pick<LazyActionAccountContext, 'serverId' | 'credentials' | 'request' | 'assertCurrent' | 'resolveAccountEncryption' | 'accountLifetime'>;

/** The person's saved places for their Project work, opened with this device's keys. A status says why they can't be opened. */
export async function openWorkspaceExecutionConfigClient(account: WorkspaceExecutionConfigAccount, usage: 'identity' | 'fresh-authority', signal?: AbortSignal) {
    let admitted: Awaited<ReturnType<typeof resolveAccountScopedStorageContext>>;
    try {
        const { encryption, identity } = await account.resolveAccountEncryption(signal);
        admitted = await resolveAccountScopedStorageContext(account.credentials, { encryption, usage,
            request: account.request, serverId: account.serverId, signal,
            ...(usage === 'identity' && identity ? { readIdentity: async () => identity } : {}) });
        account.assertCurrent();
    } catch (error) {
        return { status: account.accountLifetime.isCurrent() && error instanceof AccountStorageCurrentnessUnavailableError
            && error.reason === 'encryption-material-unavailable' ? 'locked' as const : 'unavailable' as const };
    }
    return createWorkspaceExecutionConfigClientV1({
        ...admitted, randomBytes: getRandomBytes, signal,
        isCurrent: () => account.accountLifetime.isCurrent(),
        transport: createWorkspaceExecutionConfigApiV1({ request: account.request }),
    });
}
