import { describe, expect, it } from 'vitest';
import { mapWithConcurrency } from './mapWithConcurrency';

describe('mapWithConcurrency', () => {
    it('stops dispatching new work and drains in-flight sibling workers before rethrowing the first error', async () => {
        const started: number[] = [];
        let siblingSettled = false;

        await expect(
            mapWithConcurrency([0, 1, 2, 3, 4], 2, async item => {
                started.push(item);
                if (item === 0) {
                    await new Promise<void>(resolve => setTimeout(resolve, 10));
                    throw new Error('boom-0');
                }
                if (item === 1) {
                    await new Promise<void>(resolve => setTimeout(resolve, 40));
                    siblingSettled = true;
                    return 'ok-1';
                }
                return `ok-${item}`;
            }),
        ).rejects.toThrow('boom-0');

        expect(siblingSettled).toBe(true);
        expect(started).toEqual([0, 1]);
    });

    it('stops dispatching new work and drains in-flight workers when aborted', async () => {
        const controller = new AbortController();
        const started: number[] = [];
        let inFlightFinished = false;

        await expect(
            mapWithConcurrency(
                [0, 1, 2, 3],
                2,
                async item => {
                    started.push(item);
                    if (item === 0) {
                        await new Promise<void>(resolve => setTimeout(resolve, 10));
                        controller.abort(new Error('cancelled'));
                        return item;
                    }
                    await new Promise<void>(resolve => setTimeout(resolve, 35));
                    if (item === 1) inFlightFinished = true;
                    return item;
                },
                { signal: controller.signal },
            ),
        ).rejects.toThrow('cancelled');

        expect(inFlightFinished).toBe(true);
        expect(started).toEqual([0, 1]);
    });

    it('rejects immediately without starting work when signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort(new Error('already-aborted'));
        const started: number[] = [];

        await expect(
            mapWithConcurrency([0, 1], 2, async item => {
                started.push(item);
                return item;
            }, { signal: controller.signal }),
        ).rejects.toThrow('already-aborted');

        expect(started).toEqual([]);
    });
});
