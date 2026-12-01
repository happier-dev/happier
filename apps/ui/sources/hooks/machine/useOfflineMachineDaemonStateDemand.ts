import { useEffect } from 'react';

import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { sync } from '@/sync/sync';
import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';

/** Fleet presentation only. Exact readers use the selected Machine inventory path. */
export function useOfflineMachineDaemonStateDemand(
    homes: string | null | undefined | readonly string[],
): void {
    const bindings = useServerCredentialAccountScopeBindings(typeof homes === 'string' || homes == null ? [homes] : homes);
    useEffect(() => {
        if (bindings.size === 0) return;
        const releases: Array<() => void> = [];
        const acquire = () => {
            for (const binding of bindings.values()) releases.push(sync.retainOfflineMachineDaemonState(binding));
        };
        let cancel: () => void;
        if (typeof globalThis.requestIdleCallback === 'function' && typeof globalThis.cancelIdleCallback === 'function') {
            const handle = globalThis.requestIdleCallback(acquire);
            cancel = () => globalThis.cancelIdleCallback(handle);
        } else if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
            let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(acquire); });
            cancel = () => cancelAnimationFrame(frame);
        } else {
            cancel = runAfterInteractionsWithFallback(acquire);
        }
        return () => {
            cancel();
            for (const release of releases) release();
        };
    }, [bindings]);
}
