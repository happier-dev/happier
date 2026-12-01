import { isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';

/** Observation time shared by account detail, Credentials and pool freshness. */
export function presentConnectedServiceQuotaFreshness(
    snapshot: Readonly<{ state?: string; fetchedAt: number | null; observedAtMs?: number; staleAfterMs?: number }> | null | undefined,
    now: number,
): Readonly<{ fetchedAt: number | null; staleSince: number | null }> {
    // No-sample quota projections retain zero for the wire timestamp; it is not an observation.
    const fetchedAt = snapshot?.state === 'not_loaded' || !snapshot?.fetchedAt ? null : snapshot.fetchedAt;
    const observedAtMs = fetchedAt === null ? null : snapshot?.observedAtMs ?? fetchedAt;
    return {
        fetchedAt,
        staleSince: observedAtMs !== null && snapshot?.staleAfterMs !== undefined
            && !isConnectedServiceQuotaObservationFresh({ observedAtMs, maxAgeMs: snapshot.staleAfterMs, nowMs: now })
            ? observedAtMs : null,
    };
}
