import { afterEach, expect, it, vi } from 'vitest';
import { createManagedNativeObservationWait } from './nativeObservationWait.js';

afterEach(() => vi.useRealTimers());

it('observes quick startups and caps subsequent native polling at one minute', async () => {
    vi.useFakeTimers();
    const wait = createManagedNativeObservationWait();
    for (const delay of [250, 500, 1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
        const observed = vi.fn();
        const result = wait().then(observed);
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(observed).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(observed).toHaveBeenCalledExactlyOnceWith(true);
        await result;
    }
});

it('cancels the current wait immediately, without advancing the observation clock', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const wait = createManagedNativeObservationWait(controller.signal);
    const result = wait();
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'cancelled' });
    expect(vi.getTimerCount()).toBe(0);
});
