import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import { subscribeMachineUpdates } from '@/sync/store/domains/machines';

export function captureMachineWatchAccount(serverId: string): ServerAccountScopeLifetime | null {
    const active = captureActiveServerAccountScopeLifetime();
    return active && selectActiveServerAccountScopeForServer(active.scope, serverId)
        ? active : readCurrentServerCredentialAccountScopeLifetime(serverId);
}

/** Says when a watch that ended with its connection or daemon can be opened again. */
export function subscribeMachineWatchRecovery(input: Readonly<{
    machineId: string;
    serverId: string;
    account: ServerAccountScopeLifetime | null;
    installationId?: string;
    hasReadyWatch(): boolean;
}>, recover: () => void): () => void {
    const readPublished = () => {
        const row = resolveServerScopedMachine(storage.getState(), input.serverId, input.machineId);
        return row?.daemonState?.status === 'running'
            && (input.installationId === undefined || row.installationId === input.installationId)
            ? `${row.daemonState.runtimeId}:${row.daemonStateVersion}` : undefined;
    };
    let published = readPublished();
    const stopReconnect = subscribeMachineRpcRecovery({ machineId: input.machineId, serverId: input.serverId,
        expectedAccountId: input.account?.scope.accountId }, () => { recover(); });
    // Presence can reconnect before the daemon registers its RPCs, so the watch opened on that edge can be refused.
    // The state a daemon publishes once it is ready opens it again; after a restart of the Home alone its runtime stays the same.
    const stopReady = subscribeMachineUpdates((serverId, machineIds) => {
        if (!machineIds.includes(input.machineId) || !areServerProfileIdentifiersEquivalent(input.serverId, serverId)
            || input.account?.isCurrent() === false) return;
        const next = readPublished();
        if (!next || next === published) return;
        published = next;
        if (!input.hasReadyWatch()) recover();
    });
    return () => { stopReconnect(); stopReady(); };
}
