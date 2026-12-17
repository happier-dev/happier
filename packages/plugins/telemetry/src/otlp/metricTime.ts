const NANOSECONDS_PER_MILLISECOND = 1_000_000;

function nanosecondsToMilliseconds(nanoseconds: bigint): number {
    return Number(nanoseconds) / NANOSECONDS_PER_MILLISECOND;
}

/** Retained SQLite metric rows and their analyzer share this millisecond projection. */
export function metricTimestampMs(nanoseconds: string): number {
    return nanosecondsToMilliseconds(BigInt(nanoseconds));
}

/** Project request bounds into the same representation as the retained metric index. */
export function metricWindowBoundMs(milliseconds: number): number {
    return (milliseconds * NANOSECONDS_PER_MILLISECOND) / NANOSECONDS_PER_MILLISECOND;
}

/** Subtract before projecting so equal exposure does not depend on the epoch. */
export function metricDurationMs(since: string, until: string): number {
    return nanosecondsToMilliseconds(BigInt(until) - BigInt(since));
}
