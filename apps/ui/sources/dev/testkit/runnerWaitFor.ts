import type { vi } from 'vitest';

type WaitFor = typeof vi.waitFor;

/**
 * How long a wait that names no timeout may take: long enough for a slow healthy one, short enough that a failed
 * assertion doesn't cost the whole case. Of 1,336 healthy bare waits in 140 App test files (2026-12-23, a shared
 * worker), the slowest took 3.9 s and six took more than 1 s. The integration lane's longer case budget raises it.
 */
export function resolveBareWaitMs(caseBudgetMs: number): number {
    return Math.min(caseBudgetMs, Math.max(10_000, caseBudgetMs / 6));
}

/**
 * A bare `vi.waitFor` carries the library's own 1 s deadline: a second, shorter cutoff than the case's `testTimeout`.
 * Lazy chunks and Home reads routinely need longer on a loaded runner, so a wait that names no timeout inherits the
 * runner's case budget, as far as `resolveBareWaitMs` allows. An explicit per-call timeout still wins.
 *
 * A wait can also end with its case, and the runner's "Test timed out" would hide the assertion that never held. The
 * case's own abort signal fires with that same error before the runner reports it; the last failure of the wait becomes
 * its cause.
 */
export function createRunnerWaitFor(waitFor: WaitFor, readBudgetMs: () => number, readCaseSignal: () => AbortSignal | undefined): WaitFor {
    return ((callback, options) => {
        let lastFailure: unknown;
        const signal = readCaseSignal();
        const nameTheWait = () => {
            const timeout: unknown = signal?.reason;
            if (timeout instanceof Error && lastFailure !== undefined) timeout.cause ??= lastFailure;
        };
        const recorded = (() => {
            try {
                const result: unknown = callback();
                if (result instanceof Promise) result.catch((error: unknown) => { lastFailure = error; });
                return result;
            } catch (error) {
                lastFailure = error;
                throw error;
            }
        }) as typeof callback;
        signal?.addEventListener('abort', nameTheWait, { once: true });
        return waitFor(recorded, typeof options === 'number' ? options : { timeout: readBudgetMs(), ...options })
            .finally(() => signal?.removeEventListener('abort', nameTheWait));
    }) as WaitFor;
}
