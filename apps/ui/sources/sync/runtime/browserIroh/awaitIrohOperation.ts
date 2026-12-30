export function irohAbortReason(signal: AbortSignal): unknown {
    if (signal.reason !== undefined) return signal.reason;
    const fallback = new Error('The browser Iroh request was aborted');
    fallback.name = 'AbortError';
    return fallback;
}

/** Register a cancellation listener only while this operation is pending. */
export async function awaitIrohOperation<T>(signal: AbortSignal, operation: Promise<T>): Promise<T> {
    let rejectAbort!: (reason: unknown) => void;
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
    const onAbort = () => rejectAbort(irohAbortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    try {
        return await Promise.race([aborted, operation]);
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}
