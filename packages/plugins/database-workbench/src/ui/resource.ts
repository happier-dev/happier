export type ResourceSnapshot<T> = Readonly<{ status: 'loading' | 'ready' | 'failed'; data?: T; error?: unknown }>;
/** One demanded resource. Hiding/revealing its consumer does not change its answer. */
export function createResource<T>(load: (signal: AbortSignal) => Promise<T>, equivalent?: (previous: T, next: T) => boolean, beforeRefresh?: () => void) {
    let state: ResourceSnapshot<T> = { status: 'loading' };
    // Keep the current request through settlement so a reveal reuses its answer.
    let request: Promise<void> | undefined;
    let pending: { controller: AbortController; borrowed: boolean } | undefined;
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
    function demand({ borrow = true }: Readonly<{ borrow?: boolean }> = {}): Promise<void> {
        // Imperative callers may still need a pending answer after the last mounted reader leaves.
        if (disposed) return Promise.resolve();
        if (request) {
            if (pending && borrow) pending.borrowed = true;
            return request;
        }
        const controller = new AbortController();
        pending = { controller, borrowed: borrow };
        const next = Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return load(controller.signal);
        }).then(data => {
            if (pending?.controller === controller) pending = undefined;
            if (request === next) publishReady(data);
        }, error => {
            if (pending?.controller === controller) pending = undefined;
            if (request === next) publish({ status: 'failed', ...(state.data === undefined ? {} : { data: state.data }), error });
        });
        request = next;
        return next;
    }
    function cancel() {
        const cancelled = pending;
        if (!cancelled) return;
        pending = undefined;
        request = undefined;
        cancelled.controller.abort();
    }
    function releaseReader(reader: () => void) {
        readers.delete(reader);
        if (readers.size === 0 && pending && !pending.borrowed) cancel();
    }
    function invalidate(clearFailure = false) {
        if (disposed) return;
        cancel();
        request = undefined;
        if (clearFailure && state.status === 'failed') {
            publish({ status: 'loading', ...(state.data === undefined ? {} : { data: state.data }) });
        }
        if (readers.size) return demand({ borrow: false });
    }
    function refresh() {
        if (disposed) return;
        beforeRefresh?.();
        return invalidate();
    }
    return {
        cancel,
        get: () => state,
        subscribe(listener: () => void, demandOnInvalidation = true) {
            if (demandOnInvalidation) {
                readers.add(listener);
                return () => releaseReader(listener);
            }
            observers.add(listener);
            return () => { observers.delete(listener); };
        },
        demand,
        /** Reuses an answer or a running request, and asks again after a failure. */
        demandAnswer(): Promise<void> {
            if (state.status === 'failed' && !pending) request = undefined;
            return demand();
        },
        holdForWrite() {
            if (state.data === undefined) return;
            const previousRequest = request;
            // Review replaces the Browse pane while Apply is running. Keep its existing push demand open.
            const reader = () => {};
            readers.add(reader);
            return (committed: boolean) => {
                if (!committed) {
                    releaseReader(reader);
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
                            // Keep visible rows while Browse demands the committed result before the push.
                            cancel();
                            request = undefined;
                        } else if (state.status === 'failed' && state.data !== undefined) {
                            publish({ status: 'failed', error: state.error });
                        }
                    } finally {
                        releaseReader(reader);
                    }
                });
            };
        },
        accept(data: T) {
            if (disposed) return;
            cancel();
            request = Promise.resolve();
            publishReady(data);
        },
        dispose() { if (disposed) return; disposed = true; cancel(); request = undefined; publish({ status: 'loading' }); readers.clear(); observers.clear(); },
        invalidate,
        refresh,
        retryFailed() { if (state.status === 'failed') refresh(); },
    };
}
export type WorkbenchResource<T> = ReturnType<typeof createResource<T>>;
