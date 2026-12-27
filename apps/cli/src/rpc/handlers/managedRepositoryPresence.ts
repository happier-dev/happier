import { posix } from 'node:path';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { isSocketRpcActionApiServerOriginAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import { readScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1, ManagedRepositoryPresenceRequestV1Schema,
    type ManagedRepositoryPresenceResponseV1 } from '@happier-dev/protocol/machines/managed/repositoryPresenceV1';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { resolveScmHostingRepositoryAddress } from '@/scm/hostingProviders/resolveAddress';
import { managedRepositoryDirectoryNameForIdentity } from '@/scm/rpc/repositoryProvisioningDispatch';
import type { createManagedMachineAcquisitionDriver } from '@/machines/managed/acquire';

type OpenTarget = ReturnType<typeof createManagedMachineAcquisitionDriver>['openRepositoryPresenceTarget'];
const unavailable: ManagedRepositoryPresenceResponseV1 = { status: 'unavailable' };

async function originMatchesRepository(
    remote: string,
    repository: Parameters<typeof managedRepositoryDirectoryNameForIdentity>[0],
    signal: AbortSignal,
): Promise<boolean> {
    const url = new URL(remote);
    const deployment = new URL(repository.deployment);
    if (url.protocol !== 'https:' || url.username || url.password || url.origin !== deployment.origin) return false;
    const basePath = deployment.pathname.replace(/\/+$/, '');
    if (basePath && !url.pathname.startsWith(`${basePath}/`)) return false;
    const address = await resolveScmHostingRepositoryAddress({ address: `${url.origin}${url.pathname}`, signal });
    if (!address.success || address.kind !== 'resolved') return false;
    const actual = readScmHostingRepositoryIdentity({ ...address.selector.provider,
        nameWithOwner: address.selector.repository.nameWithOwner });
    return sameScmHostingRepositoryIdentity(actual, repository);
}

/** One read of the already admitted guest cache. No allocation, fetch, or credential opening. */
export function registerManagedRepositoryPresence(rpc: RpcHandlerRegistrar, input: Readonly<{
    machineId: string;
    openTarget: OpenTarget;
}>): void {
    rpc.registerHandler(MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1, async (raw: unknown, context) => {
        if (!context || !isSocketRpcActionApiServerOriginAuthorizationContext(context.authorization)) return unavailable;
        const parsed = ManagedRepositoryPresenceRequestV1Schema.safeParse(raw);
        if (!parsed.success || parsed.data.machineId !== input.machineId || context.signal.aborted) return unavailable;
        const request = parsed.data;
        const lifetime = new AbortController();
        const signal = AbortSignal.any([context.signal, lifetime.signal]);
        try {
            const target = await input.openTarget({ managedId: request.managedId,
                requesterAccountId: request.requesterAccountId, repositoryPresence: true, lifetime: signal });
            const root = target.repositoryCacheRoot;
            if (!root.startsWith('/') || root.includes('\0')) return unavailable;
            const path = posix.join(root, managedRepositoryDirectoryNameForIdentity(request.repository));
            const command = `if [ -d ${safeBashSingleQuote(path)} ]; then git -C ${safeBashSingleQuote(path)} remote get-url origin; else exit 42; fi`;
            const result = await target.exec(command, signal);
            if (result.status === 42) return { status: 'absent' };
            if (result.status !== 0) return unavailable;
            return await originMatchesRepository(result.stdout.trim(), request.repository, signal) ? { status: 'present' } : unavailable;
        } catch { return unavailable; }
        finally { lifetime.abort(); }
    });
}
