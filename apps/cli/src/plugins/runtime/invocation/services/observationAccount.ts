import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { canUseLocalRuntimeAccount, readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readPluginInvocationRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { StoredCredentials } from '@/persistence';

import type { PluginInvocationServicesSeed } from './types';

export type ReadLocalPluginObservationAccount = () => Promise<Readonly<{
    credentials: StoredCredentials;
    serverUrl: string;
    serverId: string;
}> | null>;

export async function resolvePluginObservationAccount(
    seed: Pick<PluginInvocationServicesSeed, 'admittedRequesterAccountId' | 'approvalContext' | 'externalActionContext' | 'requesterAccount'>,
    readLocal?: ReadLocalPluginObservationAccount,
) {
    const source = seed.approvalContext;
    const { authorization, carried, bootstrap } = readPluginInvocationRequester(
        source, seed.externalActionContext?.externalActionExecutionAuthorization,
    );
    const requesterId = seed.admittedRequesterAccountId ?? readAdmittedActionRequesterAccountId(source, authorization);
    const requester = carried ?? (authorization ? undefined : bootstrap ?? seed.requesterAccount);
    if (requester) {
        const accountId = readAccountIdFromToken(requester.credentials.token);
        if (!accountId || accountId !== requesterId || !await requester.isCurrent()) return null;
        return {
            kind: 'requester' as const,
            credentials: requester.credentials,
            serverUrl: requester.serverHttpBaseUrl,
            serverId: seed.externalActionContext?.serverId ?? source?.serverId,
            accountId,
        };
    }

    if (seed.externalActionContext || seed.admittedRequesterAccountId === null) return null;
    const local = await readLocal?.();
    if (!local) return null;
    const accountId = readAccountIdFromToken(local.credentials.token);
    if ((requesterId !== undefined && requesterId !== accountId)
        || !await canUseLocalRuntimeAccount(source, accountId, local.serverId)) return null;
    return { kind: 'local' as const, ...local, accountId };
}
