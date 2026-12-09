import { describe, expect, it, vi } from 'vitest';
import { createTracer, traceMessages } from './reducer/reducerTracer.js';
import { bufferOrphanToolResult, drainOrphanToolResults, type OrphanToolResultBucket } from './reducer/helpers/orphanToolResults.js';
import { reconcileSessionMessagePinRouteIds, type PersistedSessionMessagePinV1, type SessionMessagePinRouteHydrationFact } from './pins/sessionMessagePins.js';
import { listPendingRequests, type PendingRequestFacts } from './pending/listPendingRequests.js';
import type { NormalizedMessage } from './raw/index.js';
import type { Message } from './messages/messageTypes.js';

function makeOrphanSidechainMessage(index: number, parentUuid: string): NormalizedMessage {
    return {
        id: `msg-${index}`,
        localId: null,
        createdAt: 1_000 + index,
        role: 'agent',
        isSidechain: true,
        content: [{
            type: 'text',
            text: `orphan-${index}`,
            uuid: `uuid-${index}`,
            parentUUID: parentUuid,
        }],
    };
}

describe('session-core shared multiplier cost contracts', () => {
    it('reducerTracer prunes overflowed orphan buckets in O(1) without O(K log K) re-sorting per arrival', () => {
        const state = createTracer();
        let mapIterationSteps = 0;
        const origIterator = state.orphanMessages[Symbol.iterator].bind(state.orphanMessages);
        const origEntries = state.orphanMessages.entries.bind(state.orphanMessages);
        const origValues = state.orphanMessages.values.bind(state.orphanMessages);
        state.orphanMessages[Symbol.iterator] = function* () {
            for (const entry of origIterator()) {
                mapIterationSteps += 1;
                yield entry;
            }
        };
        state.orphanMessages.entries = function* () {
            for (const entry of origEntries()) {
                mapIterationSteps += 1;
                yield entry;
            }
        };
        state.orphanMessages.values = function* () {
            for (const value of origValues()) {
                mapIterationSteps += 1;
                yield value;
            }
        };

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        let now = 10_000;
        const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => {
            now += 1;
            return now;
        });

        let sortCalls = 0;
        try {
            const batch: NormalizedMessage[] = [];
            for (let i = 0; i < 650; i += 1) {
                batch.push(makeOrphanSidechainMessage(i, `missing-parent-${i}`));
            }
            traceMessages(state, batch);
            sortCalls = sortSpy.mock.calls.length;
        } finally {
            nowSpy.mockRestore();
            sortSpy.mockRestore();
        }

        // Behavioral: global cap of 500 orphans holds, oldest evicted, newest retained.
        let totalBuffered = 0;
        for (const bucket of state.orphanMessages.values()) totalBuffered += bucket.messages.length;
        expect(totalBuffered).toBe(500);
        expect(state.orphanMessages.has('missing-parent-0')).toBe(false);
        expect(state.orphanMessages.has('missing-parent-649')).toBe(true);

        // Cost contract: zero sorts on monotonic timestamps and O(N) total map steps instead of >400,000.
        expect(sortCalls).toBe(0);
        expect(mapIterationSteps).toBeLessThan(2_500);
    });

    it('orphanToolResults buffers overflowed tool results in O(1) without full-map re-sorts or linear key scans', () => {
        const orphanToolResults = new Map<string, OrphanToolResultBucket>();
        let mapIterationSteps = 0;
        const origIterator = orphanToolResults[Symbol.iterator].bind(orphanToolResults);
        const origEntries = orphanToolResults.entries.bind(orphanToolResults);
        const origValues = orphanToolResults.values.bind(orphanToolResults);
        orphanToolResults[Symbol.iterator] = function* () {
            for (const entry of origIterator()) {
                mapIterationSteps += 1;
                yield entry;
            }
        };
        orphanToolResults.entries = function* () {
            for (const entry of origEntries()) {
                mapIterationSteps += 1;
                yield entry;
            }
        };
        orphanToolResults.values = function* () {
            for (const value of origValues()) {
                mapIterationSteps += 1;
                yield value;
            }
        };

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const findIndexSpy = vi.spyOn(Array.prototype, 'findIndex');
        const state = { orphanToolResults };

        let sortCalls = 0;
        let findIndexCalls = 0;
        try {
            for (let i = 0; i < 1_250; i += 1) {
                bufferOrphanToolResult({
                    state,
                    toolUseId: `tool-${i}`,
                    now: 100_000 + i,
                    result: {
                        key: `res-${i}`,
                        createdAt: 100_000 + i,
                        toolResult: {
                            tool_use_id: `tool-${i}`,
                            content: `out-${i}`,
                            is_error: false,
                        },
                    },
                });
            }
            // Same-bucket burst: 80 distinct keys + 1 duplicate key update
            for (let j = 0; j < 80; j += 1) {
                bufferOrphanToolResult({
                    state,
                    toolUseId: 'hot-tool',
                    now: 200_000 + j,
                    result: {
                        key: `hot-key-${j}`,
                        createdAt: 200_000 + j,
                        toolResult: {
                            tool_use_id: 'hot-tool',
                            content: `chunk-${j}`,
                            is_error: false,
                        },
                    },
                });
            }
            sortCalls = sortSpy.mock.calls.length;
            findIndexCalls = findIndexSpy.mock.calls.length;
        } finally {
            sortSpy.mockRestore();
            findIndexSpy.mockRestore();
        }

        // Behavioral: global cap of 1,000 holds, oldest evicted, hot-tool retained and drains in order.
        let total = 0;
        for (const bucket of state.orphanToolResults.values()) total += bucket.results.length;
        expect(total).toBeLessThanOrEqual(1_000);
        expect(state.orphanToolResults.has('tool-0')).toBe(false);
        const drained = drainOrphanToolResults({ state, toolUseId: 'hot-tool' });
        expect(drained).toHaveLength(80);
        expect(drained?.[0]?.key).toBe('hot-key-0');
        expect(drained?.[79]?.key).toBe('hot-key-79');

        // Cost contract: zero sorts during buffering, zero linear findIndex scans, O(N) map visits.
        expect(sortCalls).toBe(0);
        expect(findIndexCalls).toBe(0);
        expect(mapIterationSteps).toBeLessThan(3_000);
    });

    it('reconcileSessionMessagePinRouteIds indexes hydration facts and sorts once instead of O(P*F + P^2 log P)', () => {
        const pins: PersistedSessionMessagePinV1[] = [];
        for (let i = 0; i < 80; i += 1) {
            pins.push({
                version: 1,
                sessionId: 'session-1',
                seq: i * 10 + 1,
                transcriptBlockIndex: 0,
                routeMessageId: `local:temp-${i}`,
                role: 'assistant',
                pinnedAtMs: 1_000 + i,
                label: null,
            });
        }

        let factRouteReads = 0;
        const hydrationFacts: SessionMessagePinRouteHydrationFact[] = [];
        for (let f = 0; f < 1_500; f += 1) {
            const isMatch = f < 80;
            const seq = isMatch ? f * 10 + 2 : 100_000 + f;
            const routeMessageId = isMatch ? `server:msg-${f}` : `server:other-${f}`;
            const previousRouteMessageIds = isMatch ? [`local:temp-${f}`] : undefined;
            const fact = {
                seq,
                transcriptBlockIndex: 0,
                role: 'assistant' as const,
                previousRouteMessageIds,
                get routeMessageId() {
                    factRouteReads += 1;
                    return routeMessageId;
                },
            };
            hydrationFacts.push(fact);
        }

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        let result: readonly PersistedSessionMessagePinV1[];
        let sortCalls = 0;
        try {
            result = reconcileSessionMessagePinRouteIds(pins, hydrationFacts);
            sortCalls = sortSpy.mock.calls.length;
        } finally {
            sortSpy.mockRestore();
        }

        expect(result).toHaveLength(80);
        expect(result[0]?.routeMessageId).toBe('server:msg-0');
        expect(result[0]?.seq).toBe(2);
        expect(result[79]?.routeMessageId).toBe('server:msg-79');
        expect(result[79]?.seq).toBe(792);

        // Cost contract: single sort (down from 80) and O(F + matches) fact reads (down from 120,000+).
        expect(sortCalls).toBe(1);
        expect(factRouteReads).toBeLessThan(4_000);
    });

    it('listPendingRequests indexes transcript requests instead of O(A*T) JSON.stringify comparisons', () => {
        const count = 80;
        const agentRequests: Record<string, {
            tool: string;
            arguments: Record<string, unknown>;
            createdAt: number;
            kind: 'permission';
        }> = {};
        const messages: Message[] = [];

        for (let i = 0; i < count; i += 1) {
            agentRequests[`agent-req-${i}`] = {
                tool: 'Bash',
                arguments: { command: `echo agent-${i}`, nested: { idx: i } },
                createdAt: 10_000 + i,
                kind: 'permission',
            };
            messages.push({
                kind: 'tool-call',
                id: `tx-msg-${i}`,
                localId: null,
                createdAt: 20_000 + i,
                children: [],
                tool: {
                    id: `tx-req-${i}`,
                    name: 'Bash',
                    state: 'running',
                    input: i === 42
                        ? { command: 'echo agent-42', nested: { idx: 42 } }
                        : { command: `echo tx-${i}`, nested: { idx: i + 1000 } },
                    createdAt: 20_000 + i,
                    startedAt: null,
                    completedAt: null,
                    description: null,
                    permission: {
                        id: `tx-req-${i}`,
                        status: 'pending',
                        kind: 'permission',
                    },
                },
            });
        }

        const facts: PendingRequestFacts = {
            sessionId: 'session-1',
            active: true,
            agentState: { requests: agentRequests },
            actionConfirmations: null,
            presentationCompletedRequests: null,
            projected: null,
        };

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let pending;
        let stringifyCalls = 0;
        try {
            pending = listPendingRequests(facts, messages);
            stringifyCalls = stringifySpy.mock.calls.length;
        } finally {
            stringifySpy.mockRestore();
        }

        // Behavioral: 80 transcript + 80 agentState - 1 equivalent pair (#42 merged) = 159 unique requests.
        expect(pending).toHaveLength(159);
        expect(pending.some((req) => req.id === 'tx-req-42')).toBe(true);
        expect(pending.some((req) => req.id === 'agent-req-42')).toBe(false);

        // Cost contract: O(A + T) JSON.stringify calls (<= 200) instead of O(A * T) (~12,800).
        expect(stringifyCalls).toBeLessThanOrEqual(200);
    });
});
