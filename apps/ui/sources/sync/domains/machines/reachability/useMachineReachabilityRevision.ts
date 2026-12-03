import * as React from 'react';
import { serverAccountScopeListKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import {
    readMachineRequestReachabilityRevision,
    subscribeMachineRequestReachability,
} from './machineReachability';

const subscribeDisabledReachability = () => () => {};
const readDisabledReachabilityRevision = () => 0;

/** Re-render for the displayed Homes' observations; an empty scope set subscribes to nothing. */
export function useMachineReachabilityRevision(enabled = true, scope?: ServerAccountScope | readonly ServerAccountScope[], machineId?: string | null): number {
    const scopes = scope === undefined ? undefined : 'serverId' in scope ? [scope] : scope;
    const scopeKey = scopes === undefined ? undefined : serverAccountScopeListKey(scopes);
    const source = React.useMemo(() => {
        // This subscription cursor advances only for its admitted producer facts.
        let revision = readMachineRequestReachabilityRevision();
        return {
            read: () => revision,
            subscribe: (listener: () => void) => {
                revision = readMachineRequestReachabilityRevision();
                const subscribe = (scope?: ServerAccountScope) => subscribeMachineRequestReachability(() => {
                    revision = readMachineRequestReachabilityRevision();
                    listener();
                }, { scope, machineId });
                const unsubscribe = scopes === undefined ? [subscribe()] : scopes.map(subscribe);
                return () => { for (const stop of unsubscribe) stop(); };
            },
        };
        // The value key retains subscriptions when a caller rebuilds the same Home set.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scopeKey, machineId]);
    return React.useSyncExternalStore(
        enabled ? source.subscribe : subscribeDisabledReachability,
        enabled ? source.read : readDisabledReachabilityRevision,
        enabled ? source.read : readDisabledReachabilityRevision,
    );
}
