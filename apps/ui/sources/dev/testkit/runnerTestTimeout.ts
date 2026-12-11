/**
 * The runner's own per-case deadline, read from the worker that runs the case. Waits inherit this budget instead of
 * carrying a second, shorter copy of the number.
 */
export function resolveRunnerTestTimeoutMs(): number {
    // Vitest keeps the resolved project config on the worker that runs the
    // case, and bounds the case with `config.testTimeout` from it. Reading the
    // same field is what makes this an inherited deadline instead of a second
    // copy of the number.
    const configured = (globalThis as {
        __vitest_worker__?: { config?: { testTimeout?: unknown } };
    }).__vitest_worker__?.config?.testTimeout;
    if (typeof configured !== 'number' || !Number.isFinite(configured) || configured <= 0) {
        // Failing here is deliberate: a local default would reintroduce exactly
        // the second, shorter deadline this helper exists to remove.
        throw new Error('the runner exposed no test timeout to inherit');
    }
    return configured;
}
