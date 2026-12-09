import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';

import {
    buildTranscriptNavigationLoadedMessages,
    createTranscriptNavigationLoadedMessagesCache,
    deriveTranscriptNavigationEntriesWithLoadedMessageCache,
} from './navigation/buildTranscriptNavigationLoadedMessages';
import { deriveTranscriptNavigationEntries } from './navigation/deriveTranscriptNavigationEntries';
import { buildTranscriptTurnsCached, type TranscriptTurnsBuildCache } from './turnGrouping/buildTranscriptTurns';
import { buildTranscriptTurnUnits, type TranscriptTurnUnitSourceItem } from './turnGrouping/buildTranscriptTurnUnits';
import {
    filterVisibleTranscriptMessageIds,
    resolveTranscriptRuntimeIssueRepeatCountByMessageId,
} from './events/runtimeIssueRepeatProjection';
import { resolveTranscriptHostWakeCountByMessageId } from './events/transcriptEventEmphasis';
import { buildRollbackActionsInputSignature } from './items/rollbackActionsSignature';
import { selectPendingRequestTranscriptMessagesIncremental } from './items/useTranscriptRootPendingRequests';

function buildHistoricalTranscript(turns: number, toolsPerTurn: number): {
    ids: string[];
    messagesById: Record<string, Message>;
    nextSeq: number;
} {
    const ids: string[] = [];
    const messagesById: Record<string, Message> = {};
    let seq = 1;
    let time = 10_000;

    for (let t = 0; t < turns; t += 1) {
        const userId = `u-${t}`;
        ids.push(userId);
        messagesById[userId] = {
            kind: 'user-text',
            id: userId,
            seq: seq++,
            localId: `local-${userId}`,
            createdAt: time++,
            text: `Prompt ${t}: ${'context '.repeat(40)}`,
        };

        for (let k = 0; k < toolsPerTurn; k += 1) {
            const toolId = `tool-${t}-${k}`;
            ids.push(toolId);
            messagesById[toolId] = {
                kind: 'tool-call',
                id: toolId,
                seq: seq++,
                localId: `local-${toolId}`,
                createdAt: time++,
                tool: {
                    name: 'Read',
                    state: 'completed',
                    input: { path: `src/file_${t}_${k}.ts` },
                    createdAt: time,
                    startedAt: time,
                    completedAt: time + 5,
                    description: `Read file_${t}_${k}.ts`,
                    result: { ok: true },
                },
                children: [],
            };
        }

        const replyId = `a-${t}`;
        ids.push(replyId);
        messagesById[replyId] = {
            kind: 'agent-text',
            id: replyId,
            seq: seq++,
            localId: `local-${replyId}`,
            createdAt: time++,
            text: `Completed turn ${t}.`,
        };
    }

    return { ids, messagesById, nextSeq: seq };
}

function createCountingRecord<T extends Record<string, Message>>(target: T): {
    proxy: T;
    getReads: () => number;
    reset: () => void;
} {
    let reads = 0;
    const proxy = new Proxy(target, {
        get(obj, prop, receiver) {
            if (typeof prop === 'string') reads += 1;
            return Reflect.get(obj, prop, receiver);
        },
    });
    return {
        proxy,
        getReads: () => reads,
        reset: () => {
            reads = 0;
        },
    };
}

describe('W26-F UI streaming turn reconciliation cost contracts (N=500 historical + 20-tool-call turn)', () => {
    it('incrementally updates navigation entries on 20 tool calls + 20 assistant chunks in O(current turn) instead of O(N log N)', () => {
        const base = buildHistoricalTranscript(25, 18); // 25 * 20 = 500 messages
        let ids = base.ids.slice();
        let messagesById: Record<string, Message> = { ...base.messagesById };
        let seq = base.nextSeq;
        const cache = createTranscriptNavigationLoadedMessagesCache();

        // Add active turn user prompt first and warm cache.
        const activeUserId = 'u-active';
        ids = [...ids, activeUserId];
        messagesById = {
            ...messagesById,
            [activeUserId]: {
                kind: 'user-text',
                id: activeUserId,
                seq: seq++,
                localId: 'local-u-active',
                createdAt: 900_000,
                text: 'Run 20 tools and stream response',
            },
        };
        const warmLoaded = buildTranscriptNavigationLoadedMessages({
            cache,
            sessionId: 'sess-1',
            messageIdsOldestFirst: ids,
            messagesById,
        });
        const warmEntries = deriveTranscriptNavigationEntriesWithLoadedMessageCache({
            cache,
            sessionId: 'sess-1',
            mode: 'all',
            loadedMessages: warmLoaded,
            remoteMessages: [],
            pins: [],
        });
        expect(warmEntries).toHaveLength(26);

        let largeSortElementsSorted = 0;
        const origSort = Array.prototype.sort;
        const sortSpy = vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], compareFn?: any) {
            if (this.length >= 100) {
                largeSortElementsSorted += this.length;
            }
            return origSort.call(this, compareFn);
        });

        let lastEntries = warmEntries;
        try {
            // Stream 20 tool calls (first running, then completed in-place) + 20 assistant messages into turn 26.
            for (let step = 0; step < 40; step += 1) {
                const id = step % 2 === 0 ? `active-tool-${step}` : `active-msg-${step}`;
                const nextMessage: Message = step % 2 === 0
                    ? {
                        kind: 'tool-call',
                        id,
                        seq: seq++,
                        localId: `local-${id}`,
                        createdAt: 900_100 + step,
                        tool: {
                            name: 'Read',
                            state: 'running',
                            input: { path: `src/live_${step}.ts` },
                            createdAt: 900_100 + step,
                            startedAt: 900_100 + step,
                            completedAt: null,
                            description: `Read live_${step}.ts`,
                            result: undefined,
                        },
                        children: [],
                    }
                    : {
                        kind: 'agent-text',
                        id,
                        seq: seq++,
                        localId: `local-${id}`,
                        createdAt: 900_100 + step,
                        text: `Streaming progress step ${step}`,
                    };

                ids = [...ids, id];
                messagesById = { ...messagesById, [id]: nextMessage };

                const loaded = buildTranscriptNavigationLoadedMessages({
                    cache,
                    sessionId: 'sess-1',
                    messageIdsOldestFirst: ids,
                    messagesById,
                });
                const nextEntries = deriveTranscriptNavigationEntriesWithLoadedMessageCache({
                    cache,
                    sessionId: 'sess-1',
                    mode: 'all',
                    loadedMessages: loaded,
                    remoteMessages: [],
                    pins: [],
                });
                // Historical 25 turns keep exact object identity.
                for (let t = 0; t < 25; t += 1) {
                    expect(nextEntries[t]).toBe(warmEntries[t]);
                }
                lastEntries = nextEntries;

                // In-place update on the active tool call (running -> completed): must also stay incremental & exact.
                if (step % 2 === 0) {
                    messagesById = {
                        ...messagesById,
                        [id]: {
                            ...(nextMessage as Extract<Message, { kind: 'tool-call' }>),
                            tool: {
                                ...(nextMessage as Extract<Message, { kind: 'tool-call' }>).tool,
                                state: 'completed',
                                completedAt: 900_101 + step,
                                result: { ok: true },
                            },
                        },
                    };
                    const updatedLoaded = buildTranscriptNavigationLoadedMessages({
                        cache,
                        sessionId: 'sess-1',
                        messageIdsOldestFirst: ids,
                        messagesById,
                    });
                    lastEntries = deriveTranscriptNavigationEntriesWithLoadedMessageCache({
                        cache,
                        sessionId: 'sess-1',
                        mode: 'all',
                        loadedMessages: updatedLoaded,
                        remoteMessages: [],
                        pins: [],
                    });
                    expect(lastEntries[25]?.facts?.running).toBe(false);
                }
            }
        } finally {
            sortSpy.mockRestore();
        }

        // Verify exact semantic equivalence against full uncached derivation.
        const fullLoaded = buildTranscriptNavigationLoadedMessages({
            sessionId: 'sess-1',
            messageIdsOldestFirst: ids,
            messagesById,
        });
        const expectedEntries = deriveTranscriptNavigationEntries({
            sessionId: 'sess-1',
            mode: 'all',
            loadedMessages: fullLoaded,
            remoteMessages: [],
            pins: [],
        });
        expect(lastEntries).toEqual(expectedEntries);

        // Verify an in-place edit on a historical turn STILL falls back and updates accurately (no stale cache).
        const mutatedHistoricalMessagesById: Record<string, Message> = {
            ...messagesById,
            'a-0': {
                ...(messagesById['a-0'] as Extract<Message, { kind: 'agent-text' }>),
                text: 'Edited historical reply 0',
            },
        };
        const afterHistoricalEdit = deriveTranscriptNavigationEntriesWithLoadedMessageCache({
            cache,
            sessionId: 'sess-1',
            mode: 'all',
            loadedMessages: buildTranscriptNavigationLoadedMessages({
                cache,
                sessionId: 'sess-1',
                messageIdsOldestFirst: ids,
                messagesById: mutatedHistoricalMessagesById,
            }),
            remoteMessages: [],
            pins: [],
        });
        expect(afterHistoricalEdit[0]?.responsePreview).toBe('Edited historical reply 0');

        // Cost contract:
        // BEFORE: 60 streaming arrivals (40 appends + 20 in-place completions) * ~520 messages sorted = >30,000 elements sorted via full O(N log N) rebuilds!
        // AFTER: tail-turn incremental derivation sorts ONLY the current turn (<100 items), so 0 full-transcript sorts!
        expect(largeSortElementsSorted).toBe(0);
    });

    it('avoids O(N) rebuilds in pending-request filtering, rollback signature, visibility/wake scans, and turn unit decomposition', () => {
        const base = buildHistoricalTranscript(25, 18); // 500 messages
        let ids = base.ids.slice();
        let messagesById: Record<string, Message> = { ...base.messagesById };
        let seq = base.nextSeq;

        // 1) Rollback actions input signature stays stable across 20 tool-call arrivals (0 invalidations).
        const baseRollbackSig = buildRollbackActionsInputSignature({
            messageIdsOldestFirst: ids,
            messagesById,
        });

        // 2) Incremental pending-request message selector warms once, then inspects only 1 new message per arrival.
        const pendingCache = {
            ids: [] as readonly string[],
            messagesById: null as Readonly<Record<string, Message>> | null,
            permissionMessages: [] as Message[],
        };
        const warmPending = selectPendingRequestTranscriptMessagesIncremental(pendingCache, ids, messagesById);
        expect(warmPending).toHaveLength(0);

        // 3) Warm turn builder & turn-unit builder.
        let turnsCache: TranscriptTurnsBuildCache | null = buildTranscriptTurnsCached({
            cache: null,
            messageIdsOldestFirst: ids,
            messagesById,
            groupToolCalls: true,
            toolCallsGroupStrategy: 'consecutive_tools',
        });
        const initialTurnItems: TranscriptTurnUnitSourceItem[] = turnsCache.turns.map((turn) => ({
            kind: 'turn',
            id: turn.id,
            turn,
        }));
        const warmUnits = buildTranscriptTurnUnits({
            items: initialTurnItems,
            getMessageById: (id) => messagesById[id] ?? null,
            isGroupExpanded: () => false,
            collapsedPreviewCount: 3,
        });

        let pendingReads = 0;
        let turnUnitMessageLookups = 0;
        let hostWakeReads = 0;
        let visibilityCombinedReads = 0;
        let rollbackSigChanges = 0;
        let lastUnits = warmUnits;

        for (let k = 0; k < 20; k += 1) {
            const toolId = `live-tool-${k}`;
            const toolMessage: Message = {
                kind: 'tool-call',
                id: toolId,
                seq: seq++,
                localId: `local-${toolId}`,
                createdAt: 950_000 + k,
                tool: {
                    name: 'Read',
                    state: 'completed',
                    input: { path: `src/step_${k}.ts` },
                    createdAt: 950_000 + k,
                    startedAt: 950_000 + k,
                    completedAt: 950_001 + k,
                    description: `Read step_${k}.ts`,
                    result: { ok: true },
                },
                children: [],
            };
            ids = [...ids, toolId];
            messagesById = { ...messagesById, [toolId]: toolMessage };

            // A) Rollback signature must NOT change on tool-call arrivals.
            const nextRollbackSig = buildRollbackActionsInputSignature({
                messageIdsOldestFirst: ids,
                messagesById,
            });
            if (nextRollbackSig !== baseRollbackSig) rollbackSigChanges += 1;

            // B) Pending-request message selector reads only the 1 new message & keeps array reference!
            const pendingProxy = createCountingRecord(messagesById);
            const nextPending = selectPendingRequestTranscriptMessagesIncremental(pendingCache, ids, pendingProxy.proxy);
            pendingReads += pendingProxy.getReads();
            expect(nextPending).toBe(warmPending);

            // C) Host wake count runs a single pass (not 4 passes!).
            const wakeProxy = createCountingRecord(messagesById);
            const wakeCounts = resolveTranscriptHostWakeCountByMessageId({
                messageIdsOldestFirst: ids,
                messagesById: wakeProxy.proxy,
            });
            hostWakeReads += wakeProxy.getReads();
            expect(wakeCounts).toEqual({});

            // D) Visibility + runtime-issue repeat counts share one cached pass per snapshot!
            const visProxy = createCountingRecord(messagesById);
            const visibleIds = filterVisibleTranscriptMessageIds(ids, visProxy.proxy);
            const repeatCounts = resolveTranscriptRuntimeIssueRepeatCountByMessageId({
                messageIdsOldestFirst: ids,
                messagesById: visProxy.proxy,
            });
            const visibleIdsAgain = filterVisibleTranscriptMessageIds(ids, visProxy.proxy);
            visibilityCombinedReads += visProxy.getReads();
            expect(visibleIds.length).toBe(ids.length);
            expect(visibleIdsAgain).toEqual(visibleIds);
            expect(repeatCounts).toEqual({});

            // E) Turn units reuse unchanged historical turns without re-querying all 500 messages!
            turnsCache = buildTranscriptTurnsCached({
                cache: turnsCache,
                messageIdsOldestFirst: ids,
                messagesById,
                groupToolCalls: true,
                toolCallsGroupStrategy: 'consecutive_tools',
            });
            const turnItems: TranscriptTurnUnitSourceItem[] = turnsCache.turns.map((turn) => ({
                kind: 'turn',
                id: turn.id,
                turn,
            }));
            lastUnits = buildTranscriptTurnUnits({
                items: turnItems,
                getMessageById: (id) => {
                    turnUnitMessageLookups += 1;
                    return messagesById[id] ?? null;
                },
                isGroupExpanded: () => false,
                collapsedPreviewCount: 3,
            });
        }

        // Cost contracts:
        // A) Zero rollback-signature invalidations across 20 tool calls (was 20/20!).
        expect(rollbackSigChanges).toBe(0);
        // B) Pending-request selector inspects <= 20 newly appended messages total (was 20 * 510 = 10,200!).
        expect(pendingReads).toBeLessThanOrEqual(40);
        // C) Host wake count inspects <= 1x per message per arrival (was 4x = 40,800!).
        expect(hostWakeReads).toBeLessThanOrEqual(11_000);
        // D) Combined visibility + repeat count + second visibility call shares 1 pass (<= 1.2x N per arrival instead of 6x N = 61,000!).
        expect(visibilityCombinedReads).toBeLessThanOrEqual(12_000);
        // E) Turn-unit decomposition reads only the 1 changed turn per arrival (<= 800 lookups across 20 arrivals instead of >10,000!).
        expect(turnUnitMessageLookups).toBeLessThanOrEqual(800);
        // Exact historical unit identity preserved on the first historical turn's user message.
        expect(lastUnits[0]).toBe(warmUnits[0]);
    });
});
