import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import {
    computeVisibleSessionListProjection,
    keepVisibleSessionListProjectionForRowChanges,
    type ComputeVisibleSessionListIndexParams,
} from './computeVisibleSessionListIndex';
import type { SessionListRenderableSession } from './sessionListRenderable';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('computeVisibleSessionListIndex: O(changed) row-only fast path cost contract', () => {
    function measureRowChangeTicks(sessionCount: number, iterations: number) {
        const nowMs = 1_000_000;
        const source: SessionListIndexItem[] = [
            { type: 'header', title: 'Repo', groupKey: 'proj-1', workspaceKey: 'proj-1', serverId: 'home', headerKind: 'project' },
        ];
        const rows = new Map<string, SessionListRenderableSession>();
        for (let i = 0; i < sessionCount; i += 1) {
            const id = `sess-${i}`;
            source.push({
                type: 'session',
                sessionId: id,
                serverId: 'home',
                groupKey: 'proj-1',
                groupKind: 'project',
            });
            rows.set(
                id,
                createSessionListRenderableSessionFixture({
                    id,
                    serverId: 'home',
                    active: true,
                    activeAt: nowMs - i * 1000,
                    updatedAt: nowMs - i * 1000,
                    createdAt: nowMs - 10_000_000 - i * 1000,
                }),
            );
        }

        const baseParams: ComputeVisibleSessionListIndexParams = {
            source,
            nowMs,
            hideInactiveSessions: false,
            pinnedSessionKeysV1: [],
            sessionListGroupOrderV1: {},
            sessionListAttentionPlacementV1: 'inPlace',
            presentation: { enabled: false, presentation: 'grouped' },
            resolveSessionRow: (_serverId, id) => rows.get(id) ?? null,
        };

        const initial = computeVisibleSessionListProjection(baseParams);
        expect(initial.items).not.toBeNull();
        expect(initial.membership.sessions.size).toBe(sessionCount);

        let previous = initial;
        const currentRows = new Map(rows);

        // Warm one update so any one-time index built per `source` array is amortized before measuring ticks.
        {
            const targetId = 'sess-0';
            const priorRow = currentRows.get(targetId)!;
            const updated: SessionListRenderableSession = { ...priorRow, seq: 100 };
            currentRows.set(targetId, updated);
            const kept = keepVisibleSessionListProjectionForRowChanges({
                params: { ...baseParams, resolveSessionRow: (_serverId, id) => currentRows.get(id) ?? null },
                previous,
                changedSessionIds: new Set([targetId]),
                resolvePreviousSessionRow: (_serverId, id) => (id === targetId ? priorRow : currentRows.get(id) ?? null),
            });
            expect(kept).not.toBeNull();
            previous = kept!;
        }

        const updates = Array.from({ length: iterations }, (_, idx) => {
            const targetId = `sess-${idx + 1}`;
            const priorRow = currentRows.get(targetId)!;
            const updated: SessionListRenderableSession = { ...priorRow, seq: 101 + idx };
            return { targetId, priorRow, updated, key: JSON.stringify(['home', targetId]) };
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const mapSetSpy = vi.spyOn(Map.prototype, 'set');
        const results: Array<ReturnType<typeof keepVisibleSessionListProjectionForRowChanges>> = [];

        for (let tick = 0; tick < iterations; tick += 1) {
            const { targetId, priorRow, updated } = updates[tick]!;
            currentRows.set(targetId, updated);
            const kept = keepVisibleSessionListProjectionForRowChanges({
                params: { ...baseParams, resolveSessionRow: (_serverId, id) => currentRows.get(id) ?? null },
                previous,
                changedSessionIds: new Set([targetId]),
                resolvePreviousSessionRow: (_serverId, id) => (id === targetId ? priorRow : currentRows.get(id) ?? null),
            });
            results.push(kept);
            previous = kept!;
        }

        const stringifyCalls = stringifySpy.mock.calls.length;
        const mapSetCalls = mapSetSpy.mock.calls.length;
        stringifySpy.mockRestore();
        mapSetSpy.mockRestore();

        return { baseParams, currentRows, initial, previous, results, updates, stringifyCalls, mapSetCalls };
    }

    it('keeps work O(changed) instead of O(N) across repeated 1-row updates on a 2,000-session list', () => {
        const iterations = 25;
        const small = measureRowChangeTicks(200, iterations);
        const large = measureRowChangeTicks(2_000, iterations);

        // Before optimization: 25 ticks * 2,000 sessions = >50,800 JSON.stringify and >52,000 Map.set calls
        // scaling linearly with N (10x more work at N=2,000 than N=200).
        // After optimization: strictly O(changed) per tick — identical work at N=200 and N=2,000.
        expect(large.stringifyCalls).toBeLessThan(1_500);
        expect(large.stringifyCalls).toBe(small.stringifyCalls);
        expect(large.mapSetCalls).toBeLessThan(3_000);
        expect(large.mapSetCalls).toBe(small.mapSetCalls);

        for (let tick = 0; tick < iterations; tick += 1) {
            const kept = large.results[tick]!;
            expect(kept).not.toBeNull();
            expect(kept!.items).toBe(large.initial.items);
            expect(kept!.membership.sessions.size).toBe(2_000);
            expect(kept!.membership.sessions.get(large.updates[tick]!.key)?.row).toBe(large.updates[tick]!.updated);
        }

        // Verify unchanged entries preserve identity and full iteration parity holds.
        const untouchedKey = JSON.stringify(['home', 'sess-1999']);
        expect(large.previous.membership.sessions.get(untouchedKey)).toBe(large.initial.membership.sessions.get(untouchedKey));
        expect(Array.from(large.previous.membership.sessions.entries())).toHaveLength(2_000);
        expect(large.previous.membership.sessions.has(untouchedKey)).toBe(true);

        // Verify a genuine structural change (attention / active flip) still invalidates and returns null.
        const structuralTarget = 'sess-5';
        const structuralPrior = large.currentRows.get(structuralTarget)!;
        large.currentRows.set(structuralTarget, { ...structuralPrior, active: false });
        const invalidated = keepVisibleSessionListProjectionForRowChanges({
            params: { ...large.baseParams, resolveSessionRow: (_serverId, id) => large.currentRows.get(id) ?? null },
            previous: large.previous,
            changedSessionIds: new Set([structuralTarget]),
            resolvePreviousSessionRow: (_serverId, id) => (id === structuralTarget ? structuralPrior : large.currentRows.get(id) ?? null),
        });
        expect(invalidated).toBeNull();
    });
});
