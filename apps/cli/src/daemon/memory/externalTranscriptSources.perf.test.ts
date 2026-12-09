import { describe, expect, it, vi } from 'vitest';
import type { MemoryExternalTranscriptSourceV1 } from '@happier-dev/protocol/memory/memorySearch';

import { createMemoryExternalTranscriptTraversal } from './externalTranscriptSources';
import { externalMemoryStorageId, type MemoryExternalSourceReader } from './externalTranscriptIndex';

const DUMMY_READER = {} as MemoryExternalSourceReader['reader'];

function makeCandidate(
    agentId: string,
    sourceKey: string,
    nativeSessionId: string,
    onReadNativeSessionId?: () => void,
) {
    const source: MemoryExternalTranscriptSourceV1 = onReadNativeSessionId
        ? {
            type: 'external_transcript',
            agentId,
            sourceKey,
            get nativeSessionId() {
                onReadNativeSessionId();
                return nativeSessionId;
            },
        }
        : {
            type: 'external_transcript',
            agentId,
            sourceKey,
            nativeSessionId,
        };
    return {
        source,
        native: {
            agentId,
            sourceKey,
            source: {},
            reader: DUMMY_READER,
        } as MemoryExternalSourceReader,
    };
}

/** Exact reference oracle of the original traversal selection + rotation semantics. */
function createOracleTraversal() {
    type Entry = {
        candidate: ReturnType<typeof makeCandidate>;
        state?: 'current' | 'more' | 'removed' | 'error' | 'invalidated';
        refresh: boolean;
    };
    const candidates = new Map<string, Entry>();
    let preferRefresh = true;
    let preferUnstarted = false;

    return {
        replace(next: readonly ReturnType<typeof makeCandidate>[], refreshIds?: ReadonlySet<string>) {
            const discovered: [string, Entry][] = [];
            const retainedIds = new Set(next.map((c) => externalMemoryStorageId(c.source)));
            for (const id of candidates.keys()) if (!retainedIds.has(id)) candidates.delete(id);
            for (const candidate of next) {
                const id = externalMemoryStorageId(candidate.source);
                const existing = candidates.get(id);
                if (existing) {
                    existing.candidate = candidate;
                    if (refreshIds?.has(id)) existing.refresh = true;
                } else {
                    const entry: Entry = { candidate, refresh: refreshIds?.has(id) ?? false };
                    if (entry.refresh) discovered.push([id, entry]);
                    else candidates.set(id, entry);
                }
            }
            if (discovered.length) {
                const retained = [...candidates];
                candidates.clear();
                for (const [id, entry] of [...discovered, ...retained]) candidates.set(id, entry);
            }
        },
        noteSyncResult(source: MemoryExternalTranscriptSourceV1, state: 'current' | 'more' | 'removed' | 'error') {
            const entry = candidates.get(externalMemoryStorageId(source));
            if (entry) {
                entry.state = state;
                if (state !== 'more') entry.refresh = false;
            }
        },
        changed(agentId: string, sourceKey: string, nativeSessionIds?: readonly string[]) {
            for (const entry of candidates.values()) {
                const source = entry.candidate.source;
                if (
                    source.agentId === agentId
                    && source.sourceKey === sourceKey
                    && (nativeSessionIds ? nativeSessionIds.includes(source.nativeSessionId) : entry.state === 'current')
                ) {
                    entry.refresh = true;
                }
            }
        },
        sourceIds: () => [...candidates.keys()],
        take(count: number) {
            const result: ReturnType<typeof makeCandidate>[] = [];
            const selected = new Set<string>();
            for (let i = 0; i < Math.min(count, candidates.size); i++) {
                let first: [string, Entry] | undefined;
                let refresh: [string, Entry] | undefined;
                let unstartedRefresh: [string, Entry] | undefined;
                let backfill: [string, Entry] | undefined;
                let continuation: [string, Entry] | undefined;
                let unstarted: [string, Entry] | undefined;
                for (const pair of candidates) {
                    if (selected.has(pair[0])) continue;
                    first ??= pair;
                    if (pair[1].refresh) {
                        if (pair[1].state === undefined || pair[1].state === 'invalidated') unstartedRefresh ??= pair;
                        else refresh ??= pair;
                    }
                    if (pair[1].state !== 'current') backfill ??= pair;
                    if (pair[1].state === undefined || pair[1].state === 'invalidated') unstarted ??= pair;
                    if (pair[1].state === 'more' && !pair[1].refresh) continuation ??= pair;
                    if (refresh && continuation) break;
                }
                const history = continuation ?? backfill;
                const initial = unstartedRefresh ?? unstarted;
                const requested = preferUnstarted ? initial ?? refresh : refresh ?? initial;
                const next = preferRefresh ? requested ?? history ?? first : history ?? requested ?? first;
                if (!next) break;
                if (next === requested && refresh && initial) preferUnstarted = !preferUnstarted;
                const [id, entry] = next;
                selected.add(id);
                candidates.delete(id);
                candidates.set(id, entry);
                result.push(entry.candidate);
                preferRefresh = !preferRefresh;
            }
            return result;
        },
    };
}

describe('externalTranscriptSources traversal performance cost contracts', () => {
    it('changed() with nativeSessionIds resolves candidates in O(M) direct lookups instead of O(N*M) full scan', () => {
        const TOTAL = 1_500;
        const CHANGED = 40;
        let nativeSessionIdReads = 0;
        const traversal = createMemoryExternalTranscriptTraversal();
        const items = Array.from({ length: TOTAL }, (_, index) =>
            makeCandidate('agent-a', 'src-1', `session-${index}`, () => {
                nativeSessionIdReads += 1;
            }),
        );
        traversal.replace(items);
        for (const item of items) {
            traversal.noteSyncResult(item.source, 'current');
        }
        // Reset counter after setup.
        nativeSessionIdReads = 0;

        const changedIds = Array.from({ length: CHANGED }, (_, i) => `session-${i * 37}`);
        traversal.changed('agent-a', 'src-1', changedIds);

        // Cost contract: direct O(M) key lookup never scans all N=1,500 entries.
        expect(nativeSessionIdReads).toBeLessThanOrEqual(CHANGED);

        // Behavioral contract: all CHANGED entries are marked refresh and surfaced first by take().
        const taken = traversal.take(CHANGED);
        expect(taken.map((item) => item.source.nativeSessionId).sort()).toEqual([...changedIds].sort());
    });

    it('take(count) runs in O(N + count) single-pass instead of O(count * N) rescans with exact oracle parity', () => {
        const TOTAL = 600;
        const TAKE_COUNT = 250;
        const traversal = createMemoryExternalTranscriptTraversal();
        const oracle = createOracleTraversal();

        const items = Array.from({ length: TOTAL }, (_, index) =>
            makeCandidate('agent-a', 'src-1', `session-${index}`),
        );
        const initialRefresh = new Set(
            items.filter((_, idx) => idx % 17 === 0).map((item) => externalMemoryStorageId(item.source)),
        );
        traversal.replace(items, initialRefresh);
        oracle.replace(items, initialRefresh);

        // Mix all states across the corpus to exercise every priority bucket & rotation path.
        for (let i = 0; i < TOTAL; i++) {
            const source = items[i]!.source;
            if (i % 5 === 0) {
                traversal.noteSyncResult(source, 'current');
                oracle.noteSyncResult(source, 'current');
            } else if (i % 5 === 1) {
                traversal.noteSyncResult(source, 'more');
                oracle.noteSyncResult(source, 'more');
            } else if (i % 5 === 2) {
                traversal.noteSyncResult(source, 'error');
                oracle.noteSyncResult(source, 'error');
            }
            // i % 5 === 3 or 4 stay unstarted (undefined)
        }
        const changedIds = Array.from({ length: 60 }, (_, i) => `session-${i * 9}`);
        traversal.changed('agent-a', 'src-1', changedIds);
        oracle.changed('agent-a', 'src-1', changedIds);

        const iteratorSpy = vi.spyOn(Map.prototype, Symbol.iterator);
        try {
            const firstBatch = traversal.take(TAKE_COUNT);
            const mapIteratorCalls = iteratorSpy.mock.calls.length;

            // Cost contract: O(N + count) scans the candidate map ONCE per take(), never TAKE_COUNT times.
            expect(mapIteratorCalls).toBeLessThanOrEqual(2);

            const oracleFirst = oracle.take(TAKE_COUNT);
            expect(firstBatch.map((c) => c.source.nativeSessionId)).toEqual(
                oracleFirst.map((c) => c.source.nativeSessionId),
            );
            expect([...traversal.sourceIds()]).toEqual(oracle.sourceIds());

            // Second consecutive take() verifies preferRefresh/preferUnstarted state & rotation parity.
            const secondBatch = traversal.take(150);
            const oracleSecond = oracle.take(150);
            expect(secondBatch.map((c) => c.source.nativeSessionId)).toEqual(
                oracleSecond.map((c) => c.source.nativeSessionId),
            );
            expect([...traversal.sourceIds()]).toEqual(oracle.sourceIds());
        } finally {
            iteratorSpy.mockRestore();
        }
    });
});
