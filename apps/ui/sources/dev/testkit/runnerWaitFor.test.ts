import { describe, expect, it, vi } from 'vitest';

describe('vi.waitFor under the runner budget', () => {
    it('lets a bare wait outlast the library default while the case is still within its test timeout', async () => {
        let ready = false;
        setTimeout(() => { ready = true; }, 1_500);
        await vi.waitFor(() => { expect(ready).toBe(true); });
    });

    it('keeps an explicit per-call timeout', async () => {
        const started = Date.now();
        await expect(vi.waitFor(() => { throw new Error('never settles'); }, { timeout: 100 })).rejects.toThrow('never settles');
        expect(Date.now() - started).toBeLessThan(1_000);
    });
});
