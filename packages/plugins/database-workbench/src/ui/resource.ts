export type ResourceSnapshot<T> = Readonly<{ status: 'loading' | 'ready' | 'failed'; data?: T; error?: unknown }>;
/** One demanded resource. Hiding/revealing its consumer does not change its answer. */
export function createResource<T>(load: (signal: AbortSignal) => Promise<T>, equivalent?: (previous: T, next: T) => boolean, beforeRefresh?: () => void) {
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
    function invalidate() {
        if (disposed) return;
        cancel();
        request = undefined;
        if (readers.size) void demand();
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
        holdForWrite() {
            if (state.data === undefined) return;
            const previousRequest = request;
            // Review replaces the Browse pane while Apply is running. Keep its existing push demand open.
            const reader = () => {};
            readers.add(reader);
            return (committed: boolean) => {
                if (!committed) {
                    readers.delete(reader);
                    return;
                }
                return Promise.resolve().then(async () => {
                    let replacement = previousRequest;
                    try {
                        while (request && request !== replacement) {
                            replacement = request;
                            await replacement;
                        }
                        if (replacement === previousRequest) {
                            // Browse must be able to demand the committed rows if it returns before the push.
                            cancel();
                            request = undefined;
                            publish({ status: 'loading' });
                        } else if (state.status === 'failed' && state.data !== undefined) {
                            publish({ status: 'failed', error: state.error });
                        }
                    } finally {
                        readers.delete(reader);
                    }
                });
            };
        },
        accept(data: T) {
            if (disposed) return;
            request = Promise.resolve();
            publishReady(data);
        },
        dispose() { if (disposed) return; disposed = true; cancel(); request = undefined; publish({ status: 'loading' }); readers.clear(); observers.clear(); },
        invalidate,
        refresh() {
            if (disposed) return;
            beforeRefresh?.();
            invalidate();
        },
    };
}
export type WorkbenchResource<T> = ReturnType<typeof createResource<T>>;
