import { describe, expect, it, vi } from 'vitest';
import { createSessionListPresentationSource } from './sessionListRenderableSessionProjection';
import { readSessionListRowWorkStatus } from './sessionListAttentionPlacement';
import type { SessionListRenderableSession } from './sessionListRenderable';
import * as sessionWorkStatusFacts from '@/components/work/status/sessionWorkStatusFacts';

function makeRenderableSession(overrides: Partial<SessionListRenderableSession> = {}): SessionListRenderableSession {
    return {
        id: 'session-1',
        serverId: 'server-a',
        seq: 10,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_050_000,
        active: false,
        activeAt: 1_700_000_050_000,
        thinking: false,
        thinkingAt: 0,
        presence: 1_700_000_050_000,
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: {
            path: '/workspace/app',
            host: 'devbox',
            name: 'Idle session',
        },
        ...overrides,
    };
}

describe('session list presentation source & row work status cache cost contracts', () => {
    it('reuses the default presentation source for an immutable renderable row', () => {
        const row = makeRenderableSession();
        const first = createSessionListPresentationSource(row);
        const second = createSessionListPresentationSource(row);
        expect(second).toBe(first);
    });

    it('reuses cached work status across clock advances within a row freshness window and recomputes on expiry', () => {
        const factsSpy = vi.spyOn(sessionWorkStatusFacts, 'readSessionWorkStatusFacts');
        try {
            // Settled offline session whose activeAt is already far in the past (no freshness expiry).
            const idleRow = makeRenderableSession({
                active: false,
                activeAt: 1_700_000_000_000,
                presence: 1_700_000_000_000,
            });
            const t0 = 1_700_010_000_000;
            const first = readSessionListRowWorkStatus(idleRow, t0);
            const second = readSessionListRowWorkStatus(idleRow, t0 + 60_000);
            const third = readSessionListRowWorkStatus(idleRow, t0 + 180_000);

            expect(second).toBe(first);
            expect(third).toBe(first);
            expect(factsSpy).toHaveBeenCalledTimes(1);

            // Live thinking session with a real freshness window: cached before expiry, recomputed at expiry.
            const thinkingAt = 1_700_010_000_000;
            const liveRow = makeRenderableSession({
                id: 'session-live',
                active: true,
                presence: 'online',
                thinking: true,
                thinkingAt,
                activeAt: thinkingAt,
            });
            factsSpy.mockClear();
            const liveFirst = readSessionListRowWorkStatus(liveRow, thinkingAt + 1_000);
            const liveMid = readSessionListRowWorkStatus(liveRow, thinkingAt + 5_000);
            expect(liveMid).toBe(liveFirst);
            expect(factsSpy).toHaveBeenCalledTimes(1);

            // After the thinking staleness budget elapses, status must recompute.
            const liveExpired = readSessionListRowWorkStatus(liveRow, thinkingAt + 3_600_000);
            expect(factsSpy).toHaveBeenCalledTimes(2);
            expect(liveExpired).not.toBe(liveFirst);
        } finally {
            factsSpy.mockRestore();
        }
    });
});
