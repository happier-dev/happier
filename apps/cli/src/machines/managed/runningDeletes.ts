import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

/** Deletes this process carries out right now for somebody, by machine. Joined work only, never a record of what is wanted. */
const running = new Map<string, Promise<unknown>>();
const keyOf = (homeId: string, managedId: string) => JSON.stringify([homeId, managedId]);

export function trackManagedDelete<T>(homeId: string, managedId: string, execute: () => Promise<T>): Promise<T> {
    const key = keyOf(homeId, managedId);
    const result = execute();
    const ended = Promise.allSettled([running.get(key), result]);
    running.set(key, ended);
    void ended.then(() => { if (running.get(key) === ended) running.delete(key); });
    return result;
}

/** Resolves when they have all ended, however they ended. */
export function readRunningManagedDelete(homeId: string, managedId: string): Promise<unknown> | undefined {
    return running.get(keyOf(homeId, managedId));
}

export type ManagedDeleteStop = Readonly<{
    /** A Stop ends preparation waits while the Home settlement can still run. */
    waitSignal: AbortSignal;
    /** Somebody stopped this Delete, and the Home doesn't know it yet. */
    pending(): boolean;
    /** The Home has answered the submit. From here a Stop reaches the work at once. */
    submitted(): void;
}>;

/**
 * The managing computer finishes a recorded Delete that nobody submitted, so a Stop before that must reach the Home first.
 * It is held back until the submit is answered, and then ends there as refused. Any other end, like the daemon's, passes at once.
 */
export function holdManagedDeleteStop<T extends Readonly<{ signal?: AbortSignal; context?: ActionExecutorContext }>>(options: T): T & Readonly<{ deleteStop?: ManagedDeleteStop }> {
    const { signal, context } = options;
    if (!signal || !context?.operationCancellation) return options;
    const held = new AbortController();
    let stopped = false;
    let submitted = false;
    const pass = () => { if (signal.aborted && (submitted || !stopped)) held.abort(signal.reason); };
    context.operationCancellation.onRequest(() => { stopped = true; });
    // The request to stop is announced before or right after the signal, in the same turn.
    const onAbort = () => queueMicrotask(pass);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    return { ...options, signal: held.signal, context: { ...context, signal: held.signal },
        deleteStop: { waitSignal: signal, pending: () => stopped && signal.aborted && !submitted, submitted: () => { submitted = true; pass(); } } };
}
