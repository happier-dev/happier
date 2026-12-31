import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

/** Listen before reading a managed row so its publication can wake that same continuation. */
export async function watchManagedMachineChanges<T>(scope: Readonly<{
    serverId: string;
    managedId: string;
    signal?: AbortSignal;
}>, follow: (nextChange: () => Promise<void>, wake: () => void) => Promise<T>): Promise<T> {
    let changed = () => {};
    const wake = () => changed();
    const unsubscribe = subscribeHomeAccountChange(event => {
        if (event.managedMachineChangedIds ? event.managedMachineChangedIds.includes(scope.managedId)
            : event.managedMachineInventoryAffect !== false) wake();
    }, { serverIds: [scope.serverId] });
    scope.signal?.addEventListener('abort', wake, { once: true });
    try {
        scope.signal?.throwIfAborted();
        return await follow(() => new Promise<void>(resolve => { changed = resolve; }), wake);
    } finally {
        scope.signal?.removeEventListener('abort', wake);
        unsubscribe();
    }
}
