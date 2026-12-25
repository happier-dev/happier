import type { prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';

import { listQualifiedConnectedAccountsV4 } from '@/sync/api/account/apiQualifiedConnectedAccountsV4';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** What a start on somebody else's computer needs to know about the accounts this person picked for it. */
export function createPickedAccountStartReads(account: LazyActionAccountContext, startMachineId: string, signal?: AbortSignal) {
    const options = { request: account.request, signal, retry: 'none' as const };
    return {
        readConnectedAccountModels: async (ref, connectedServices) => {
            const [{ describeProviderModels }, { resolvePickedAccountModelsMachineId }] = await Promise.all([
                import('@/providers/actions/client'), import('@/providers/actions/pickedAccountModelsMachine')]);
            return await describeProviderModels({ serverId: account.serverId, agentTargetKey: ref.agentTargetKey, mode: 'picker', connectedServices,
                machineId: resolvePickedAccountModelsMachineId(account.serverId, startMachineId, account.accountLifetime.scope) });
        },
        readConnectedAccountKind: async ({ service, accountId }) => {
            const { accounts } = await listQualifiedConnectedAccountsV4(account.credentials, { service, ...options });
            const found = accounts.find(({ ref }) => ref.accountId === accountId);
            return found && (found.kind ?? null);
        },
    } satisfies Partial<Parameters<typeof prepareRestrictedSessionStartV1>[0]>;
}
