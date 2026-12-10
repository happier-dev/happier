import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import type { Session } from '@/sync/domains/state/storageTypes';
import { createSessionApplyCoalescer, type SessionApplyCoalescerSession } from './sessionApplyCoalescer';
import { createSessionMessageApplyCoalescer } from './sessionMessageApplyCoalescer';
import { createSocketApplyFrameScheduler, type SocketApplyFrameScheduleOptions } from './socketApplyFrame';

function buildTextMessage(id: string, seq: number): NormalizedMessage {
    return {
        role: 'agent',
        content: [{ type: 'text', text: id, uuid: id, parentUUID: null }],
        id,
        seq,
        localId: null,
        createdAt: 1_000 + seq,
        isSidechain: false,
    };
}

function buildSessionRow(sessionId: string, seq: number): SessionApplyCoalescerSession {
    return {
        id: sessionId,
        seq,
        createdAt: seq,
        updatedAt: seq,
        active: true,
        activeAt: seq,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    } satisfies Session;
}

function createControlledFramePump(options?: Readonly<{
    painting?: boolean;
    isInputPending?: () => boolean;
    maxBackgroundDeferralFrames?: number;
}>) {
    const callbacks: Array<() => void> = [];
    const scheduler = createSocketApplyFrameScheduler({
        requestFrame: () => (callback) => { callbacks.push(callback); },
        isPainting: () => options?.painting ?? true,
        ...(options?.isInputPending ? { isInputPending: options.isInputPending } : {}),
        ...(options?.maxBackgroundDeferralFrames !== undefined
            ? { maxBackgroundDeferralFrames: options.maxBackgroundDeferralFrames }
            : {}),
    });
    return {
        scheduler,
        pendingFrames: () => callbacks.length,
        frame: () => {
            for (const callback of callbacks.splice(0)) callback();
        },
    };
}

describe('W82 U2 — Leading-edge + trailing-window coalescing & input-priority pacing cost contracts', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('U2.1: flushes idle first token synchronously with 0 window delay and coalesces rapid burst deltas into 1 trailing batch', () => {
        const applied: string[][] = [];
        const pump = createControlledFramePump();
        const coalescer = createSessionMessageApplyCoalescer({
            getConfig: () => ({ enabled: true, windowMs: 50, maxBatchSize: 200 }),
            applyBatch: (_sessionId, messages) => {
                applied.push(messages.map((m) => m.id));
            },
            frame: pump.scheduler,
        });

        // Token #1 on an idle session flushes synchronously (0 ms delay, 0 idle timers).
        coalescer.enqueue('s-active', [buildTextMessage('t1', 1)]);
        expect(applied).toEqual([['t1']]);
        expect(pump.pendingFrames()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);

        // Rapid subsequent deltas inside the 50 ms burst window coalesce into one trailing batch.
        for (let i = 2; i <= 10; i += 1) {
            vi.advanceTimersByTime(4);
            coalescer.enqueue('s-active', [buildTextMessage(`t${i}`, i)]);
        }
        expect(applied).toEqual([['t1']]);

        // Advance to end of the 50 ms window and pump the frame.
        vi.advanceTimersByTime(20);
        pump.frame();

        expect(applied).toEqual([
            ['t1'],
            ['t2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'],
        ]);

        // After an idle gap >= windowMs, the next turn first token again flushes immediately.
        vi.advanceTimersByTime(60);
        coalescer.enqueue('s-active', [buildTextMessage('t11', 11)]);
        expect(applied).toEqual([
            ['t1'],
            ['t2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'],
            ['t11'],
        ]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('U2.1b: respects stale shouldContinue guard on leading-edge enqueue without arming a burst window', () => {
        const applied: string[][] = [];
        const pump = createControlledFramePump();
        const coalescer = createSessionMessageApplyCoalescer({
            getConfig: () => ({ enabled: true, windowMs: 50, maxBatchSize: 200 }),
            applyBatch: (_sessionId, messages) => {
                applied.push(messages.map((m) => m.id));
            },
            frame: pump.scheduler,
        });

        coalescer.enqueue('s1', [buildTextMessage('stale', 1)], { shouldContinue: () => false });
        expect(applied).toEqual([]);

        // A valid message immediately after a rejected stale guard still gets leading-edge flush.
        coalescer.enqueue('s1', [buildTextMessage('live', 2)], { shouldContinue: () => true });
        expect(applied).toEqual([['live']]);
    });

    it('U2.2a: yields background session flushes when isInputPending() is true while keeping active session responsive', () => {
        let inputPending = true;
        const pump = createControlledFramePump({
            isInputPending: () => inputPending,
            maxBackgroundDeferralFrames: 4,
        });
        const ran: string[] = [];
        const scheduleWithPriority = (task: () => void, windowMs: number, options?: SocketApplyFrameScheduleOptions) =>
            pump.scheduler.schedule(task, windowMs, options);

        scheduleWithPriority(() => ran.push('bg-1'), 16, { priority: 'background' });
        scheduleWithPriority(() => ran.push('bg-2'), 16, { priority: 'background' });
        scheduleWithPriority(() => ran.push('active'), 16, { priority: 'active' });
        scheduleWithPriority(() => ran.push('bg-3'), 16, { priority: 'background' });

        // Frame 1 under input pressure: active session runs immediately; background sessions yield.
        pump.frame();
        expect(ran).toEqual(['active']);
        expect(pump.pendingFrames()).toBe(1);

        // Frame 2 once input clears: all deferred background sessions flush in exact FIFO order.
        inputPending = false;
        pump.frame();
        expect(ran).toEqual(['active', 'bg-1', 'bg-2', 'bg-3']);
        expect(pump.pendingFrames()).toBe(0);
    });

    it('U2.2b: bounds deferral under continuous input and paces at most 1 overdue background flush per frame', () => {
        const pump = createControlledFramePump({
            isInputPending: () => true,
            maxBackgroundDeferralFrames: 4,
        });
        const ranPerFrame: string[][] = [];

        for (let i = 1; i <= 5; i += 1) {
            pump.scheduler.schedule(() => {
                ranPerFrame[ranPerFrame.length - 1]!.push(`bg-${i}`);
            }, 16, { priority: 'background' });
        }

        for (let frameIndex = 0; frameIndex < 9; frameIndex += 1) {
            ranPerFrame.push([]);
            pump.frame();
        }

        // First 4 frames yield completely; frames 5..9 pace 1 background stream per frame (0 starvation, 0 burst dump).
        expect(ranPerFrame.slice(0, 4)).toEqual([[], [], [], []]);
        expect(ranPerFrame.slice(4, 9)).toEqual([['bg-1'], ['bg-2'], ['bg-3'], ['bg-4'], ['bg-5']]);
        expect(pump.pendingFrames()).toBe(0);
    });

    it('U2.2c: preempts remaining background tasks mid-frame when isInputPending() flips true and supports flushNow()', () => {
        let inputPending = false;
        const pump = createControlledFramePump({
            isInputPending: () => inputPending,
            maxBackgroundDeferralFrames: 4,
        });
        const ran: string[] = [];

        pump.scheduler.schedule(() => {
            ran.push('bg-1');
            inputPending = true;
        }, 16, { priority: 'background' });
        pump.scheduler.schedule(() => ran.push('bg-2'), 16, { priority: 'background' });
        pump.scheduler.schedule(() => ran.push('bg-3'), 16, { priority: 'background' });

        pump.frame();
        expect(ran).toEqual(['bg-1']);
        expect(pump.pendingFrames()).toBe(1);

        // flushNow() always drains immediately even while inputPending is true.
        pump.scheduler.flushNow();
        expect(ran).toEqual(['bg-1', 'bg-2', 'bg-3']);
    });

    it('U2.2d: yields background session flushes on noteUserInputActivity() with 0 timers and routes hidden sessions as background', () => {
        const pump = createControlledFramePump({ isInputPending: () => false });
        const appliedMessages: Array<{ sessionId: string; ids: string[] }> = [];
        const appliedSessions: string[][] = [];

        const msgCoalescer = createSessionMessageApplyCoalescer({
            getConfig: () => ({ enabled: true, windowMs: 16, maxBatchSize: 200 }),
            applyBatch: (sessionId, messages) => {
                appliedMessages.push({ sessionId, ids: messages.map((m) => m.id) });
            },
            frame: pump.scheduler,
            isSessionActive: (sessionId) => sessionId === 's-viewed',
        });
        const sessionCoalescer = createSessionApplyCoalescer({
            getConfig: () => ({ enabled: true, windowMs: 16, maxBatchSize: 200 }),
            applyBatch: (sessions) => {
                appliedSessions.push(sessions.map((s) => s.id));
            },
            frame: pump.scheduler,
            isSessionActive: (sessionId) => sessionId === 's-viewed',
        });

        // Background sessions queue at background priority instead of stealing synchronous CPU.
        msgCoalescer.enqueue('s-bg-1', [buildTextMessage('b1', 1)]);
        sessionCoalescer.enqueue([buildSessionRow('s-bg-2', 1)]);
        expect(appliedMessages).toEqual([]);
        expect(appliedSessions).toEqual([]);

        // Active viewed session gets immediate leading-edge flush, then trailing burst at active priority.
        msgCoalescer.enqueue('s-viewed', [buildTextMessage('a1', 1)]);
        msgCoalescer.enqueue('s-viewed', [buildTextMessage('a2', 2)]);
        expect(appliedMessages).toEqual([{ sessionId: 's-viewed', ids: ['a1'] }]);

        // Keystroke marks one paint frame of input activity with 0 timers.
        pump.scheduler.noteUserInputActivity?.();
        expect(vi.getTimerCount()).toBe(0);

        // Frame 1: active viewed session flushes immediately while background streams yield.
        pump.frame();
        expect(appliedMessages).toEqual([
            { sessionId: 's-viewed', ids: ['a1'] },
            { sessionId: 's-viewed', ids: ['a2'] },
        ]);
        expect(appliedSessions).toEqual([]);
        expect(pump.pendingFrames()).toBe(1);

        // Frame 2: background streams flush cleanly once typing frame clears.
        pump.frame();
        expect(appliedMessages).toEqual([
            { sessionId: 's-viewed', ids: ['a1'] },
            { sessionId: 's-viewed', ids: ['a2'] },
            { sessionId: 's-bg-1', ids: ['b1'] },
        ]);
        expect(appliedSessions).toEqual([['s-bg-2']]);
        expect(pump.pendingFrames()).toBe(0);
    });
});
