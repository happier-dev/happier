import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const caffeinate = vi.hoisted(() => {
    const state = { running: false };
    return {
        state,
        start: vi.fn(() => {
            state.running = true;
            return true;
        }),
        stop: vi.fn(async () => {
            state.running = false;
        }),
        isRunning: vi.fn(() => state.running),
    };
});

vi.mock('@/configuration', () => ({
    configuration: { disableCaffeinate: false },
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('./caffeinate', () => ({
    startCaffeinate: caffeinate.start,
    stopCaffeinate: caffeinate.stop,
    isCaffeinateRunning: caffeinate.isRunning,
}));

const START_MS = 1_000_000;

async function loadOwner() {
    return import('./sleepInhibition');
}

describe('sleep inhibition owner', () => {
    const originalPlatform = process.platform;

    beforeEach(() => {
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        vi.useFakeTimers();
        vi.setSystemTime(START_MS);
        caffeinate.state.running = false;
        caffeinate.start.mockClear();
        caffeinate.stop.mockClear();
        caffeinate.isRunning.mockClear();
    });

    afterEach(async () => {
        const owner = await loadOwner();
        await owner.stopSleepInhibition();
        owner.resetSleepInhibitionForTests();
        vi.useRealTimers();
        Object.defineProperty(process, 'platform', { value: originalPlatform });
    });

    it('starts the platform inhibitor without an expiry until the user bounds it', async () => {
        const owner = await loadOwner();
        const status = owner.startSleepInhibition();

        expect(status).toMatchObject({
            v: 1,
            active: true,
            provider: 'caffeinate',
            startedAtMs: START_MS,
            expiresAtMs: null,
        });
    });

    it('clears the guarantee while keeping the inhibitor active when the extended window expires', async () => {
        const owner = await loadOwner();
        owner.startSleepInhibition();

        const extended = await owner.extendSleepInhibition(60);
        expect(extended.expiresAtMs).toBe(START_MS + 60 * 60_000);

        await vi.advanceTimersByTimeAsync(60 * 60_000 - 1);
        expect(owner.getSleepInhibitionStatus().active).toBe(true);
        expect(caffeinate.stop).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(owner.getSleepInhibitionStatus()).toMatchObject({
            active: true,
            provider: 'caffeinate',
            startedAtMs: START_MS,
            expiresAtMs: null,
        });
        expect(caffeinate.stop).not.toHaveBeenCalled();
    });

    it('accumulates extensions from the current window instead of replacing it', async () => {
        const owner = await loadOwner();
        owner.startSleepInhibition();

        await owner.extendSleepInhibition(60);
        const extended = await owner.extendSleepInhibition(30);

        expect(extended.expiresAtMs).toBe(START_MS + 90 * 60_000);
        await vi.advanceTimersByTimeAsync(89 * 60_000);
        expect(owner.getSleepInhibitionStatus().active).toBe(true);
    });

    it('starts an inhibitor for an extension even when no base inhibition was active', async () => {
        const owner = await loadOwner();

        const extended = await owner.extendSleepInhibition(5);
        expect(extended).toMatchObject({
            active: true,
            provider: 'caffeinate',
            expiresAtMs: START_MS + 5 * 60_000,
        });
        expect(caffeinate.start).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(owner.getSleepInhibitionStatus()).toMatchObject({
            active: true,
            provider: 'caffeinate',
            expiresAtMs: null,
        });
        expect(caffeinate.stop).not.toHaveBeenCalled();
    });

    it('cancels the pending expiry when the daemon stops', async () => {
        const owner = await loadOwner();
        owner.startSleepInhibition();
        await owner.extendSleepInhibition(5);

        await owner.stopSleepInhibition();
        await vi.advanceTimersByTimeAsync(10 * 60_000);

        expect(caffeinate.stop).toHaveBeenCalledTimes(1);
        expect(owner.getSleepInhibitionStatus().active).toBe(false);
    });

    it('can re-arm a new guarantee after the previous window elapsed', async () => {
        const owner = await loadOwner();
        await owner.extendSleepInhibition(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(owner.getSleepInhibitionStatus()).toMatchObject({
            active: true,
            expiresAtMs: null,
        });

        const rearmed = await owner.extendSleepInhibition(1);
        expect(rearmed).toMatchObject({
            active: true,
            expiresAtMs: START_MS + 2 * 60_000,
        });
        expect(caffeinate.start).toHaveBeenCalledTimes(1);
    });

    it('keeps a window longer than the Node timer ceiling instead of expiring early', async () => {
        const owner = await loadOwner();
        for (let index = 0; index < 60; index += 1) {
            await owner.extendSleepInhibition(720);
        }
        // 60 × 12h = 30 days, beyond setTimeout's signed 32-bit delay ceiling.
        await vi.advanceTimersByTimeAsync(2_147_000_001);
        expect(owner.getSleepInhibitionStatus().active).toBe(true);
        expect(caffeinate.stop).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(445_000_000);
        expect(owner.getSleepInhibitionStatus()).toMatchObject({
            active: true,
            expiresAtMs: null,
        });
        expect(caffeinate.stop).not.toHaveBeenCalled();
    });
});
