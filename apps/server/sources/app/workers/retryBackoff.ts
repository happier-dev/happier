/**
 * Equal-jitter exponential retry backoff. Later attempt windows never start
 * below an earlier window's cap until saturated at `maxCapMs`.
 */
export function resolveEqualJitterRetryDelayMs(params: Readonly<{
    attempt: number;
    baseCapMs: number;
    maxCapMs: number;
    random?: () => number;
}>): number {
    if (!Number.isSafeInteger(params.attempt) || params.attempt < 1) {
        throw new TypeError("Retry attempt must be a positive safe integer");
    }
    if (!Number.isFinite(params.baseCapMs) || params.baseCapMs <= 0) {
        throw new TypeError("Retry baseCapMs must be a positive finite number");
    }
    if (!Number.isFinite(params.maxCapMs) || params.maxCapMs < params.baseCapMs) {
        throw new TypeError("Retry maxCapMs must be finite and >= baseCapMs");
    }
    const random = (params.random ?? Math.random)();
    if (!Number.isFinite(random) || random < 0 || random >= 1) {
        throw new TypeError("Retry randomness must be in [0, 1)");
    }
    const capMs = Math.min(
        params.maxCapMs,
        params.baseCapMs * (2 ** (params.attempt - 1)),
    );
    const floorMs = Math.ceil(capMs / 2);
    return floorMs + Math.floor(random * (capMs - floorMs + 1));
}
