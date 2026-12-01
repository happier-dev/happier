export type ResourceSnapshot<T> = Readonly<{ status: 'loading' | 'ready' | 'failed'; data?: T; error?: unknown }>;
/** One demanded resource. Hiding/revealing its consumer does not change its answer. */
export function createResource<T>(load: (signal: AbortSignal) => Promise<T>, equivalent?: (previous: T, next: T) => boolean) {
    let state: ResourceSnapshot<T> = { status: 'loading' };
    // Keep the current request through settlement so a reveal reuses its answer.
    let request: Promise<void> | undefined;
    let cancellation: AbortController | undefined;
    let disposed = false;
    const readers = new Set<() => void>();
    const observers = new Set<() => void>();
    const publish = (next: ResourceSnapshot<T>) => {
        state = next;
        for (const listener of readers) listener();
        for (const listener of observers) listener();
    };
    function publishReady(data: T) {
        if (equivalent && state.status === 'ready' && state.data !== undefined && equivalent(state.data, data)) return;
        publish({ status: 'ready', data });
    }
    function demand(): Promise<void> {
        if (disposed) return Promise.resolve();
        if (request) return request;
        const controller = new AbortController();
        cancellation = controller;
        const next = Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return load(controller.signal);
        }).then(data => {
            if (request === next) publishReady(data);
        }, error => {
            if (request === next) publish({ status: 'failed', ...(state.data === undefined ? {} : { data: state.data }), error });
        }).finally(() => {
            if (cancellation === controller) cancellation = undefined;
        });
        request = next;
        return next;
    }
    function cancel() {
        if (!cancellation) return;
        cancellation.abort();
        cancellation = undefined;
        request = undefined;
    }
    return {
        cancel,
        get: () => state,
        subscribe(listener: () => void, demandOnInvalidation = true) {
            const listeners = demandOnInvalidation ? readers : observers;
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        demand,
        accept(data: T) {
            if (disposed) return;
            request = Promise.resolve();
            publishReady(data);
        },
        dispose() { if (disposed) return; disposed = true; cancel(); request = undefined; publish({ status: 'loading' }); readers.clear(); observers.clear(); },
        invalidate() { if (disposed) return; cancel(); request = undefined; if (readers.size) void demand(); },
    };
}
export type WorkbenchResource<T> = ReturnType<typeof createResource<T>>;
