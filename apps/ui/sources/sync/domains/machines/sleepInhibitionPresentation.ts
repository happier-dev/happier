import type { MachineSleepInhibitionProvider, MachineSleepInhibitionStatusV1 } from '@happier-dev/protocol';

/**
 * The daemon owns sleep inhibition and publishes its status on the heartbeat.
 * This projection answers what the UI may show at an instant: once an
 * extension window elapses, the guarantee is gone but inhibition continues
 * while the daemon runs, even when the last heartbeat still carries the past
 * expiry timestamp.
 */
export type SleepInhibitionPhase = 'inactive' | 'indefinite' | 'active' | 'expired';

export type SleepInhibitionPresentation = Readonly<{
    phase: SleepInhibitionPhase;
    /** Whether sleep is still inhibited at the presented instant. */
    active: boolean;
    provider: MachineSleepInhibitionProvider;
    expiresAtMs: number | null;
    /** Present only for an unelapsed explicit window. */
    remainingMs: number | null;
}>;

export function resolveSleepInhibitionPresentation(
    status: MachineSleepInhibitionStatusV1 | null,
    nowMs: number,
): SleepInhibitionPresentation | null {
    if (!status) return null;
    if (!status.active) {
        return {
            phase: 'inactive',
            active: false,
            provider: status.provider,
            expiresAtMs: null,
            remainingMs: null,
        };
    }
    if (status.expiresAtMs === null) {
        return {
            phase: 'indefinite',
            active: true,
            provider: status.provider,
            expiresAtMs: null,
            remainingMs: null,
        };
    }
    const remainingMs = status.expiresAtMs - nowMs;
    if (remainingMs <= 0) {
        return {
            phase: 'expired',
            active: true,
            provider: status.provider,
            expiresAtMs: status.expiresAtMs,
            remainingMs: 0,
        };
    }
    return {
        phase: 'active',
        active: true,
        provider: status.provider,
        expiresAtMs: status.expiresAtMs,
        remainingMs,
    };
}

function telemetryIncludesExtension(
    telemetered: MachineSleepInhibitionStatusV1,
    extension: MachineSleepInhibitionStatusV1,
): boolean {
    if (!extension.active) return telemetered.active === false;
    if (extension.expiresAtMs === null) {
        return telemetered.active && telemetered.expiresAtMs === null;
    }
    return telemetered.active
        && telemetered.expiresAtMs !== null
        && telemetered.expiresAtMs >= extension.expiresAtMs;
}

/**
 * An extension RPC response is fresher than the last heartbeat, but a later
 * heartbeat (or another client's extension) must take over again. Compare the
 * published window instead of wall-clock timestamps, which come from different
 * machines and may be skewed.
 */
export function resolveExtendedSleepInhibitionStatus(params: Readonly<{
    machineId: string;
    telemeteredStatus: MachineSleepInhibitionStatusV1 | null;
    extension: Readonly<{ machineId: string; status: MachineSleepInhibitionStatusV1 }> | null;
}>): MachineSleepInhibitionStatusV1 | null {
    const extension = params.extension;
    if (!extension || extension.machineId !== params.machineId) return params.telemeteredStatus;
    const telemetered = params.telemeteredStatus;
    if (telemetered && telemetryIncludesExtension(telemetered, extension.status)) {
        return telemetered;
    }
    return extension.status;
}
