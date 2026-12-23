import { describe, expect, it } from 'vitest';

import { SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } from '@/sync/domains/session/attention/runtimePresentation';
import { sessionRuntimeObservations } from '@/sync/domains/session/sessionRuntimeObservation';

import {
    isSessionListRuntimePriorityRow,
    resolveSessionListRuntimePriorityRowNextChangeAtMs,
} from './sessionListRuntimePriorityRows';

describe('isSessionListRuntimePriorityRow', () => {
    it('reuses an immutable priority result through the real wake deadline and rechecks after a clock rewind', () => {
        let runtimeReads = 0;
        const nowMs = 1_000_000;
        const deadline = nowMs + 5_000;
        const row = {
            active: false,
            presence: 'online',
            thinking: false,
            runtimeActivityScheduledWake: { pendingUntil: deadline },
            get latestTurnStatus() {
                runtimeReads += 1;
                return 'completed';
            },
        };

        expect(isSessionListRuntimePriorityRow(row, nowMs)).toBe(true);
        expect(resolveSessionListRuntimePriorityRowNextChangeAtMs(row, nowMs)).toBe(deadline);
        const initialReads = runtimeReads;

        expect(isSessionListRuntimePriorityRow(row, nowMs + 1)).toBe(true);
        expect(runtimeReads).toBe(initialReads);

        expect(isSessionListRuntimePriorityRow(row, deadline)).toBe(false);
        expect(resolveSessionListRuntimePriorityRowNextChangeAtMs(row, deadline)).toBeNull();
        expect(isSessionListRuntimePriorityRow(row, nowMs)).toBe(true);
        expect(resolveSessionListRuntimePriorityRowNextChangeAtMs(row, nowMs)).toBe(deadline);
    });

    it('prioritizes canonical background activity without sourceClass or timestamp freshness inference', () => {
        const nowMs = 1_000_000;
        const row = {
            id: 'stale-runtime',
            active: false,
            presence: 'online',
            thinking: false,
            latestTurnStatus: 'completed' as const,
            latestTurnStatusObservedAt: nowMs - 10_000,
            runtimeActivityState: 'active' as const,
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: nowMs - 300_000,
            runtimeActivityRevision: nowMs - 1,
        };

        expect(isSessionListRuntimePriorityRow(row, nowMs)).toBe(true);
    });

    it.each([
        ['offline', { presence: 123_456 }],
        ['archived', { archivedAt: 123_456 }],
    ])('does not prioritize %s background activity', (_label, overrides) => {
        const row = {
            active: false,
            presence: 'online',
            thinking: false,
            latestTurnStatus: 'completed' as const,
            runtimeActivityState: 'active' as const,
            runtimeActivityActiveCount: 1,
            runtimeActivityRevision: 1,
            ...overrides,
        };

        expect(isSessionListRuntimePriorityRow(row, 1_000_000)).toBe(false);
    });

    it('retains independently reported background work after a pending wake expires', () => {
        const nowMs = 1_000_000;
        const row = {
            active: false,
            presence: 'online',
            latestTurnStatus: 'completed',
            runtimeActivityState: 'active' as const,
            runtimeActivityActiveCount: 1,
            runtimeActivityScheduledWake: { pendingUntil: nowMs + 5_000 },
        };
        expect(resolveSessionListRuntimePriorityRowNextChangeAtMs(row, nowMs)).toBeNull();
        expect(isSessionListRuntimePriorityRow(row, nowMs + 5_000)).toBe(true);
    });

    it('releases priority when a newer thinking observation expires before the list row catches up', () => {
        const nowMs = 1_000_000;
        const address = { serverId: 'server-a', sessionId: 'observed-working' };
        const row = {
            id: address.sessionId,
            serverId: address.serverId,
            active: false,
            activeAt: nowMs - 1_000,
            presence: nowMs - 1_000,
            thinking: false,
        };
        sessionRuntimeObservations.observe(address, { active: true, activeAt: nowMs, presence: 'online', thinking: true });
        try {
            expect(isSessionListRuntimePriorityRow(row, nowMs)).toBe(true);
            const deadline = nowMs + SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS;
            expect(resolveSessionListRuntimePriorityRowNextChangeAtMs(row, nowMs)).toBe(deadline);
            expect(isSessionListRuntimePriorityRow(row, deadline)).toBe(false);
        } finally {
            sessionRuntimeObservations.forget(address);
        }
    });
});
