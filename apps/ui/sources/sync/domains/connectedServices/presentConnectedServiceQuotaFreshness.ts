import {
    isConnectedServiceQuotaObservationFresh,
    resolveConnectedServiceQuotaFreshUntilMs,
} from '@happier-dev/protocol/connect/quotaObservationTime';

type QuotaFreshnessSnapshot = Readonly<{
    state?: string;
    fetchedAt: number | null;
    evidence?: Readonly<{ observedAtMs?: number }>;
    observedAtMs?: number;
    staleAfterMs?: number;
}> | null | undefined;

export function readConnectedServiceQuotaObservation(snapshot: QuotaFreshnessSnapshot) {
    // No-sample quota projections retain zero for the wire timestamp.
    const fetchedAt = snapshot?.state === 'not_loaded' || !snapshot?.fetchedAt ? null : snapshot.fetchedAt;
    const observedAtMs = fetchedAt === null ? null : snapshot?.evidence?.observedAtMs ?? snapshot?.observedAtMs ?? fetchedAt;
    return { fetchedAt, observedAtMs };
}

export function quotaPresentationDeadlineMs(snapshot: QuotaFreshnessSnapshot): number | undefined {
    return resolveConnectedServiceQuotaFreshUntilMs(readConnectedServiceQuotaObservation(snapshot).observedAtMs, snapshot?.staleAfterMs) ?? undefined;
}

/** Observation time shared by account detail, Credentials and pool freshness. */
export function presentConnectedServiceQuotaFreshness(
    snapshot: QuotaFreshnessSnapshot,
    now: number,
): Readonly<{ fetchedAt: number | null; staleSince: number | null }> {
    const { fetchedAt, observedAtMs } = readConnectedServiceQuotaObservation(snapshot);
    return {
        fetchedAt,
        staleSince: observedAtMs !== null && snapshot?.staleAfterMs !== undefined
            && !isConnectedServiceQuotaObservationFresh({ observedAtMs, maxAgeMs: snapshot.staleAfterMs, nowMs: now })
            ? observedAtMs : null,
    };
}
