export function isForkRequestCancellation(signal: AbortSignal | undefined, error: unknown): boolean {
    return signal?.aborted === true && error === signal.reason;
}
