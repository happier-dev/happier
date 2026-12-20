import * as React from 'react';
import { workflowDraftClientRpcMethod } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { currentUiContextCommandClientRpcMethod, currentUiContextReadClientRpcMethod,
    mountedWorkReadClientRpcMethod, sessionUiActionClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';
import { getMountedWorkflowDraftAddresses, subscribeMountedWorkflowDraftOwners } from '@/sync/ops/actions/workflowAuthoringAction';
import { getMountedWorkReadAddresses, subscribeMountedWorkReadOwners } from '@/sync/ops/actions/mountedWorkReadAction';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';

const EMPTY_ADDRESSES = Object.freeze([]);
const readNoAddresses = () => EMPTY_ADDRESSES;
const subscribeToNothing = () => () => {};

/** Address membership only; the mounted registries retain every editor and command. */
export function useMountedClientActionMethods(
    serverId: string | null,
    accountId: string | null,
    purpose: 'window' | 'socket' | 'sideChat' = 'window',
): readonly string[] {
    const sideChat = purpose === 'sideChat';
    const workflowSnapshot = sideChat ? readNoAddresses : getMountedWorkflowDraftAddresses;
    const workSnapshot = sideChat ? readNoAddresses : getMountedWorkReadAddresses;
    const addresses = React.useSyncExternalStore(sideChat ? subscribeToNothing : subscribeMountedWorkflowDraftOwners,
        workflowSnapshot, workflowSnapshot);
    const readAddresses = React.useSyncExternalStore(sideChat ? subscribeToNothing : subscribeMountedWorkReadOwners,
        workSnapshot, workSnapshot);
    const reader = useOptionalCurrentUiContextReader();
    const subscribe = React.useCallback((listener: () => void) => reader?.subscribe(listener) ?? (() => {}), [reader]);
    const readMembership = React.useCallback(() => {
        const snapshot = reader?.readCurrentUiContext();
        if (purpose !== 'window') return snapshot != null;
        return snapshot ? JSON.stringify([Boolean(reader?.readCurrentSessionId?.()),
            snapshot.commands.map(command => command.id).sort()]) : null;
    }, [purpose, reader]);
    const membership = React.useSyncExternalStore(subscribe, readMembership, readMembership);
    const previous = React.useRef<readonly string[]>([]);
    return React.useMemo(() => {
        if (!serverId || !accountId) return EMPTY_ADDRESSES;
        const snapshot = reader?.readCurrentUiContext();
        const sessionId = purpose === 'window' ? reader?.readCurrentSessionId?.() : null;
        const next = [...new Set([
            ...addresses.flatMap(address => address.scope.serverId === serverId && address.scope.accountId === accountId
                ? [workflowDraftClientRpcMethod(address), workflowDraftClientRpcMethod({ scope: address.scope })] : []),
            ...readAddresses.flatMap(address => address.scope.serverId === serverId && address.scope.accountId === accountId
                ? [mountedWorkReadClientRpcMethod(address.actionId, address.sessionId)] : []),
            ...(sessionId ? [sessionUiActionClientRpcMethod()] : []),
            ...(snapshot ? [currentUiContextReadClientRpcMethod(), ...(purpose === 'window'
                ? snapshot.commands.map(command => currentUiContextCommandClientRpcMethod(command.id)) : [])] : []),
        ])].sort();
        if (next.length === previous.current.length && next.every((method, index) => previous.current[index] === method)) return previous.current;
        previous.current = next;
        return next;
    }, [serverId, accountId, addresses, readAddresses, reader, membership, purpose]);
}
