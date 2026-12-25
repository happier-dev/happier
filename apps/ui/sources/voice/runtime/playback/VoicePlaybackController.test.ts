import { describe, expect, it, vi } from 'vitest';

import { createVoicePlaybackController } from './VoicePlaybackController';

describe('VoicePlaybackController', () => {
    it('fills a silence: first after 1.5 s, then slowly on, and ends with it', async () => {
        vi.useFakeTimers();
        const controller = createVoicePlaybackController();
        const stopped = vi.fn();
        // The only substitute is physical audio playback and its completion.
        const play = vi.fn(async (register: typeof controller.registerStopper) => {
            const release = register(() => { stopped(); release(); });
        });
        try {
            void controller.setWaitingCue(null, play);
            expect(vi.getTimerCount()).toBe(0);
            void controller.setWaitingCue(Date.now(), play);
            await vi.advanceTimersByTimeAsync(1_400);
            void controller.setWaitingCue(null, play);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(play).not.toHaveBeenCalled();

            // Voice took a second to begin its work; the silence began when the person stopped.
            const since = Date.now() - 1_000;
            void controller.setWaitingCue(since, play);
            await vi.advanceTimersByTimeAsync(500);
            expect(play).toHaveBeenCalledTimes(1);
            // The same silence goes on across a short change of what Voice does.
            for (let i = 0; i < 5; i++) {
                void controller.setWaitingCue(null, play);
                void controller.setWaitingCue(since, play);
            }
            await vi.advanceTimersByTimeAsync(3_000);
            expect(play).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(9_000);
            expect(play).toHaveBeenCalledTimes(4);

            void controller.setWaitingCue(null, play);
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(play).toHaveBeenCalledTimes(4);
        } finally {
            controller.interrupt();
            vi.useRealTimers();
        }
    });

    it('stops a waiting sound that still plays when the silence ends', async () => {
        const controller = createVoicePlaybackController();
        const stopped = vi.fn();
        const play = vi.fn(async (register: typeof controller.registerStopper) =>
            await new Promise<void>(done => { register(() => { stopped(); done(); }); }));
        const cue = controller.setWaitingCue(Date.now() - 60_000, play);
        await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
        await controller.setWaitingCue(null, play);
        await cue;
        expect(stopped).toHaveBeenCalledTimes(1);
    });

    it('increments the playback epoch even when no stopper is registered', () => {
        const controller = createVoicePlaybackController();

        const before = controller.captureEpoch();
        controller.interrupt();

        expect(controller.captureEpoch()).toBe(before + 1);
    });

    it('immediately stops late-registered playback when an interrupt is already pending', () => {
        const controller = createVoicePlaybackController();
        const stopper = vi.fn();

        controller.interrupt();
        const clearStopper = controller.registerStopper(stopper);

        expect(stopper).toHaveBeenCalledTimes(1);

        clearStopper();
        controller.interrupt();

        expect(stopper).toHaveBeenCalledTimes(1);
    });

    it('allows a current attempt while rejecting an older attempt after an interrupt', () => {
        const controller = createVoicePlaybackController();
        const staleStopper = vi.fn();
        const currentStopper = vi.fn();
        const staleAttempt = controller.registerStopper.captureAttempt?.() ?? controller.registerStopper;

        controller.interrupt();
        const currentAttempt = controller.registerStopper.captureAttempt?.() ?? controller.registerStopper;
        currentAttempt(currentStopper);
        staleAttempt(staleStopper);

        expect(currentStopper).not.toHaveBeenCalled();
        expect(staleStopper).toHaveBeenCalledTimes(1);
    });

    it('retains playback during a provisional interruption and resumes only on a false alarm', () => {
        const controller = createVoicePlaybackController();
        const stop = vi.fn();
        const beginCandidate = vi.fn(() => 'retained' as const);
        const resolveCandidate = vi.fn();
        const epoch = controller.captureEpoch();
        controller.registerTarget({ stop, beginCandidate, resolveCandidate });

        expect(controller.beginInterruptionCandidate()).toBe('retained');
        expect(controller.beginInterruptionCandidate()).toBe('retained');
        controller.resolveInterruptionCandidate('false_alarm');

        expect(beginCandidate).toHaveBeenCalledTimes(1);
        expect(resolveCandidate).toHaveBeenCalledWith('false_alarm');
        expect(stop).not.toHaveBeenCalled();
        expect(controller.captureEpoch()).toBe(epoch);
    });

    it('makes confirmed interruption destructive and never resumes the destroyed target', () => {
        const controller = createVoicePlaybackController();
        const stop = vi.fn();
        const resolveCandidate = vi.fn();
        controller.registerTarget({
            stop,
            beginCandidate: () => 'ducked',
            resolveCandidate,
        });
        const epoch = controller.captureEpoch();

        expect(controller.beginInterruptionCandidate()).toBe('ducked');
        controller.resolveInterruptionCandidate('confirmed');
        controller.resolveInterruptionCandidate('false_alarm');

        expect(resolveCandidate).toHaveBeenCalledTimes(1);
        expect(resolveCandidate).toHaveBeenCalledWith('confirmed');
        expect(stop).toHaveBeenCalledTimes(1);
        expect(controller.captureEpoch()).toBe(epoch + 1);
    });

    it('does not let stale target cleanup unregister a newer playback target', () => {
        const controller = createVoicePlaybackController();
        const firstStop = vi.fn();
        const secondStop = vi.fn();
        const clearFirst = controller.registerTarget({ stop: firstStop });
        controller.registerTarget({ stop: secondStop });

        clearFirst();
        controller.interrupt();

        expect(firstStop).toHaveBeenCalledTimes(1);
        expect(secondStop).toHaveBeenCalledTimes(1);
    });

    it('stops the prior active target before a replacement becomes authoritative', () => {
        const controller = createVoicePlaybackController();
        const order: string[] = [];

        controller.registerTarget({ stop: () => order.push('first:stopped') });
        controller.registerTarget({ stop: () => order.push('second:stopped') });

        expect(order).toEqual(['first:stopped']);
        controller.interrupt();
        expect(order).toEqual(['first:stopped', 'second:stopped']);
    });
});
