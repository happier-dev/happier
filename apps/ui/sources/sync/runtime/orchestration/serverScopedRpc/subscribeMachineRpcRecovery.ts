import { apiSocket, type SyncSocketState } from '@/sync/api/session/apiSocket';
import { subscribeMachineRequestRecovery } from '@/sync/domains/machines/reachability/machineReachability';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

type RpcRecoveryTarget = Readonly<{
    serverId?: string | null;
    expectedAccountId?: string | null;
}>;

function matchesHome(input: RpcRecoveryTarget, serverId: string): boolean {
    return areServerProfileIdentifiersEquivalent(input.serverId ?? getActiveServerSnapshot().serverId, serverId);
}

function matchesAccount(input: RpcRecoveryTarget, accountId: string): boolean {
    return !input.expectedAccountId || input.expectedAccountId === accountId;
}

function subscribeHomeRpcRecovery(
    input: RpcRecoveryTarget,
    recover: () => void,
    session?: Readonly<{ sessionId: string; lifetime: ServerAccountScopeLifetime }>,
): () => void {
    const readFocusedScope = () => session
        ? apiSocket.getSessionRequestScope(session.sessionId)
        : apiSocket.getMachineRequestScope();
    const isCurrent = () => session?.lifetime.isCurrent() !== false;
    let subscribed = true;
    let previousStatus: SyncSocketState['connectionStatus'] | null = null;
    const detachFocused = apiSocket.onStatusChange(status => {
        const previous = previousStatus;
        previousStatus = status;
        // The subscription immediately reports current state. New demand owns its
        // initial read; only a later observed connection transition is recovery.
        if (status !== 'connected' || previous === null || previous === 'connected') return;
        // The connection owner clears failed reachability after publishing status.
        void Promise.resolve().then(() => {
            if (!subscribed || !isCurrent()) return;
            const scope = readFocusedScope();
            if (scope && matchesHome(input, scope.serverId) && matchesAccount(input, scope.accountId)) recover();
        });
    });
    const detachConcurrent = subscribeHomeAccountChange(event => {
        if (event.source !== 'connected' || !isCurrent() || !matchesHome(input, event.serverId)) return;
        if (session && event.socketAccountId !== session.lifetime.scope.accountId) return;
        const focusedScope = readFocusedScope();
        // The focused socket transition already owns the wake for this connection.
        if (previousStatus === 'connected' && focusedScope
            && areServerProfileIdentifiersEquivalent(focusedScope.serverId, event.serverId)
            && matchesAccount(input, focusedScope.accountId)) return;
        recover();
    }, session ? { serverIds: [session.lifetime.scope.serverId], reconnect: { readNotCurrent: isCurrent } } : undefined);
    return () => { subscribed = false; detachFocused(); detachConcurrent(); };
}

/** Connection recovery for a Session read bound to the exact Home/Account that issued it. */
export function subscribeSessionRpcRecovery(
    session: Readonly<{ sessionId: string; lifetime: ServerAccountScopeLifetime }>,
    recover: () => void,
): () => void {
    return subscribeHomeRpcRecovery({
        serverId: session.lifetime.scope.serverId,
        expectedAccountId: session.lifetime.scope.accountId,
    }, recover, session);
}

/** Existing authenticated Home/Machine reconnect wakes, held only while the caller has demand. */
export function subscribeMachineRpcRecovery(input: RpcRecoveryTarget & Readonly<{
    machineId: string;
}>, recover: (revalidate?: boolean) => void): () => void {
    const detachHome = subscribeHomeRpcRecovery(input, () => recover(true));
    const detachMachine = subscribeMachineRequestRecovery((scope, machineId) => {
        if (machineId === input.machineId && matchesHome(input, scope.serverId) && matchesAccount(input, scope.accountId)) recover();
    });
    return () => { detachHome(); detachMachine(); };
}
