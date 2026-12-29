import { afterEach, expect, it, vi } from 'vitest';

import { readSessionTranscriptTurnActivity } from './sessionTurnActivity.js';
import { waitForIdleObservation, waitForSessionIdle, type IdleSocketObserver } from './waitForSessionIdle.js';

afterEach(() => {
    vi.useRealTimers();
});

it.each([
    ['lookup', false, 1],
    ['lookup', false, 2],
    ['push', false, 1],
    ['reconnect', false, 1],
    ['lookup', true, 1],
] as const)('settles on %s with a blocked input (known no effect: %s; queue size: %i)', async (arrival, noEffect, pendingCount) => {
    vi.useFakeTimers();
    const sessionId = 'waiting-session';
    const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
    let blocked = arrival === 'lookup';
    const readActivitySnapshot = () => ({
        pendingCount,
        pendingBlockedCount: blocked ? 1 : 0,
        pendingBlockedNoEffectCount: blocked && noEffect ? 1 : 0,
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
        latestTurnStatus: 'completed' as const,
    });
    const readProjection = () => {
        const { pendingCount, pendingBlockedCount, latestTurnStatus } = readActivitySnapshot();
        return { pendingCount, pendingBlockedCount, latestTurnStatus };
    };
    const readTurnActivity = () => readSessionTranscriptTurnActivity({
        readPage: async () => ({ messages: [], activity: readActivitySnapshot() }),
        openRow: (row) => row.content,
        assertReadActive: () => {},
        maxPageSize: 20,
    });
    const settled = vi.fn();
    const result = waitForSessionIdle({
        timeoutMs: 1_000,
        readTarget: async () => ({
            ok: true, sessionId, projection: readProjection(), readTurnActivity,
            waitForObservation: options => waitForIdleObservation({
                ...options, confirmMs: 0,
                initialAgentState: { requests: {} },
                observe: handlers => {
                    subscribed.resolve(handlers);
                    return { dispose: async () => {} };
                },
                readSnapshot: async () => ({ projection: readProjection(), agentState: { requests: {} } }),
                openAgentState: JSON.parse,
                openMessage: () => null,
            }),
        }),
    }).then(value => {
        settled(value);
        return value;
    });

    if (arrival !== 'lookup') {
        const socket = await subscribed.promise;
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).not.toHaveBeenCalled();
        blocked = true;
        if (arrival === 'push') {
            await socket.onUpdate({
                id: 'blocked', seq: 1, createdAt: 1,
                body: { t: 'pending-changed', sid: sessionId, pendingVersion: 1, pendingCount, pendingBlockedCount: 1 },
            });
        } else {
            socket.onConnected();
        }
    }

    await vi.advanceTimersByTimeAsync(0);
    // Let an incorrect wait settle under fake time before the assertions report it.
    const settledBeforeDeadline = settled.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toEqual(noEffect
        ? expect.objectContaining({ ok: true, idle: true })
        : { ok: false, code: 'delivery_blocked' });
    expect(settledBeforeDeadline).toBe(1);
});
