import { deriveProviderAccountUsagePace, type ProviderAccountUsagePaceReading, type ProviderAccountUsagePaceV1 } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { resolveConnectedServiceQuotaFreshUntilMs } from '@happier-dev/protocol/connect/quotaObservationTime';

/** Project an already-qualified pace onto the shared meter's remaining axis. */
export function projectQualifiedUsageMeterPace(
    pace: Extract<ProviderAccountUsagePaceV1, { status: 'available' }>,
    observationFreshUntilMs: number | null,
) {
    return {
        evenPaceRemainingFraction: Math.max(0, 1 - pace.evenPaceFraction),
        projectedRemainingFraction: Math.max(0, 1 - pace.projectedResetUtilizationFraction),
        depletesAtMs: pace.depletesAtMs ?? null,
        freshUntilMs: Math.min(observationFreshUntilMs ?? pace.window.resetAtMs, pace.window.resetAtMs),
    };
}

/** Derive pace only for the meters a caller shows, from the observation it already holds. */
export function projectUsageMeterPace(reading: ProviderAccountUsagePaceReading, meterIds: Iterable<string>) {
    const meters = new Map(reading.meters.map(meter => [meter.meterId, meter]));
    const freshUntilMs = resolveConnectedServiceQuotaFreshUntilMs(reading.observedAtMs, reading.staleAfterMs);
    const nowMs = Date.now();
    return new Map(Array.from(meterIds, meterId => {
        const meter = meters.get(meterId);
        const pace = meter && deriveProviderAccountUsagePace({
            snapshot: { ...reading, meters: [meter] }, meterId, nowMs,
        });
        return [meterId, pace?.status === 'available' && freshUntilMs !== null
            ? projectQualifiedUsageMeterPace(pace, freshUntilMs) : undefined] as const;
    }));
}
