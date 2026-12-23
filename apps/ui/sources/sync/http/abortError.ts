/**
 * Whether a thrown value is a cancellation: an `AbortError` from fetch, an AbortSignal, or a layer that
 * cancels a superseded read. The one owner every caller uses to tell a cancellation from a failure.
 */
export function isAbortError(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}
