import { expect, it } from 'vitest';
import { ViewDemandSync } from './viewDemandSync';

it('does zero hidden reads, shares acquisition, and reacquires current data after the last reader leaves', async () => {
    let source = 1;
    let value = 0;
    let reads = 0;
    const queue = new ViewDemandSync(async () => { reads++; value = source; });
    try {
        for (let index = 0; index < 20; index++) queue.invalidateCoalesced();
        await queue.awaitQueue();
        expect(reads).toBe(0);
        const releases = Array.from({ length: 20 }, () => queue.acquire());
        await queue.awaitQueue();
        expect({ reads, value }).toEqual({ reads: 1, value: 1 });
        source = 2;
        queue.invalidate();
        await queue.awaitQueue();
        expect({ reads, value }).toEqual({ reads: 2, value: 2 });
        for (const release of releases) release();
        source = 3;
        queue.invalidate();
        await queue.awaitQueue();
        expect(reads).toBe(2);
        const release = queue.acquire();
        await queue.awaitQueue();
        expect({ reads, value }).toEqual({ reads: 3, value: 3 });
        release();
    } finally { queue.stop(); }
});

it('initializes an explicit operation on demand and releases its demand after a visible failure', async () => {
    let reads = 0;
    const error = new Error('SDK unavailable');
    const queue = new ViewDemandSync(async () => { if (++reads === 1) throw error; }, { shouldRetry: () => false });
    try {
        await expect(queue.read()).rejects.toBe(error);
        queue.invalidate();
        await queue.awaitQueue();
        expect(reads).toBe(1);
        await queue.read();
        expect(reads).toBe(2);
        expect(queue.hasDemand()).toBe(false);
    } finally { queue.stop(); }
});
