import { describe, expect, it, vi } from 'vitest';
import { createRunnerWaitFor, resolveBareWaitMs } from './runnerWaitFor';

describe('vi.waitFor under the runner budget', () => {
    it('lets a bare wait outlast the library default while the case is still within its test timeout', async () => {
        let ready = false;
        setTimeout(() => { ready = true; }, 1_500);
        await vi.waitFor(() => { expect(ready).toBe(true); });
    });

    it('ends a bare wait long before its case, and never after it', () => {
        expect(resolveBareWaitMs(60_000)).toBe(10_000);
        expect(resolveBareWaitMs(120_000)).toBe(20_000);
        expect(resolveBareWaitMs(5_000)).toBe(5_000);
    });

    it('keeps an explicit per-call timeout', async () => {
        const started = Date.now();
        await expect(vi.waitFor(() => { throw new Error('never settles'); }, { timeout: 100 })).rejects.toThrow('never settles');
        expect(Date.now() - started).toBeLessThan(1_000);
    });

    it.each(['sync', 'async'] as const)('names the %s assertion that never held when the case itself times out', async kind => {
        const caseEnd = new AbortController();
        const timedOut = new Error('Test timed out');
        const waitFor = createRunnerWaitFor(vi.waitFor.bind(vi), () => 200, () => caseEnd.signal);
        const wait = waitFor(() => {
            if (kind === 'async') return Promise.reject(new Error('the row never appeared'));
            throw new Error('the row never appeared');
        }).catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 20));
        caseEnd.abort(timedOut);
        expect(timedOut.cause).toMatchObject({ message: 'the row never appeared' });
        await wait;
    });

    it('leaves a later timeout alone once the wait has settled', async () => {
        const caseEnd = new AbortController();
        const timedOut = new Error('Test timed out');
        let attempts = 0;
        await createRunnerWaitFor(vi.waitFor.bind(vi), () => 1_000, () => caseEnd.signal)(() => {
            attempts += 1;
            if (attempts < 2) throw new Error('not yet');
        });
        caseEnd.abort(timedOut);
        expect(timedOut.cause).toBeUndefined();
    });
});
