/**
 * Why a Session's own subagents can no longer be at work: they live inside its process.
 * `cancelled`: the Session ended. `unknown`: it is out of reach. Runs and helper Sessions have records of their own.
 */
export type SessionOwnWorkEnd = Readonly<{
    status: 'cancelled' | 'unknown';
    /** Only for a Session that runs outside Happier: work seen after this instant shows that it still runs. */
    unlessObservedAfterMs?: number;
}>;

/** The status open work of the Session's own process has now, or `null` when it keeps the one it reported. */
export function readEndedOwnWorkStatus(
    end: SessionOwnWorkEnd | null | undefined,
    observedAtMs: number | null | undefined,
): SessionOwnWorkEnd['status'] | null {
    if (!end) return null;
    return end.unlessObservedAfterMs !== undefined && observedAtMs != null && observedAtMs > end.unlessObservedAfterMs
        ? null : end.status;
}
