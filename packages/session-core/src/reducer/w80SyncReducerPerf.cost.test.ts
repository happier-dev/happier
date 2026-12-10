import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionContextUsageSnapshotV1Schema } from '@happier-dev/protocol/usage/contextUsage';
import type { NormalizedMessage } from '../raw/index.js';
import type { AgentState } from '../state/index.js';
import { createReducer, reducer } from './reducer.js';

afterEach(() => {
    vi.restoreAllMocks();
});

function createStreamingAgentChunk(params: Readonly<{
    id: string;
    localId: string;
    seq: number;
    text: string;
    updatedAtMs: number;
    sidechainId?: string;
    withUsage?: boolean;
}>): NormalizedMessage {
    return {
        id: params.id,
        seq: params.seq,
        localId: params.localId,
        createdAt: params.seq * 10,
        role: 'agent',
        isSidechain: Boolean(params.sidechainId),
        ...(params.sidechainId ? { sidechainId: params.sidechainId } : {}),
        content: [{ type: 'text', text: params.text, uuid: params.id, parentUUID: null }],
        ...(params.withUsage
            ? {
                usage: {
                    input_tokens: 1200 + params.seq,
                    output_tokens: 80 + params.seq,
                    cache_creation_input_tokens: 0,
                    cache_read_input_tokens: 400,
                },
            }
            : {}),
        meta: {
            happierStreamSegmentV1: {
                v: 1,
                segmentKind: 'assistant',
                segmentLocalId: params.localId,
                segmentState: 'streaming',
                startedAtMs: 1,
                updatedAtMs: params.updatedAtMs,
            },
        },
    };
}

describe('W80 sync reducer & transcript ingestion cost contracts', () => {
    it('1A: skips SessionContextUsageSnapshotV1Schema.safeParse when usage carries no contextSnapshot', () => {
        const state = createReducer();
        const parseSpy = vi.spyOn(SessionContextUsageSnapshotV1Schema, 'safeParse');
        const messages: NormalizedMessage[] = [];
        for (let i = 1; i <= 200; i += 1) {
            messages.push({
                id: `msg-${i}`,
                seq: i,
                localId: null,
                createdAt: i * 10,
                role: 'agent',
                isSidechain: false,
                content: [{ type: 'text', text: `turn ${i}`, uuid: `u-${i}`, parentUUID: null }],
                usage: {
                    input_tokens: 500 + i,
                    output_tokens: 50,
                    cache_creation_input_tokens: 0,
                    cache_read_input_tokens: 100,
                },
            });
        }

        const result = reducer(state, messages, null);
        expect(result.messages).toHaveLength(200);
        expect(result.usage?.inputTokens).toBe(700);
        expect(parseSpy).toHaveBeenCalledTimes(0);

        // Positive control: a valid provider contextSnapshot IS still parsed and applied.
        const withSnapshot: NormalizedMessage = {
            id: 'msg-201',
            seq: 201,
            localId: null,
            createdAt: 2010,
            role: 'agent',
            isSidechain: false,
            content: [{ type: 'text', text: 'snap', uuid: 'u-201', parentUUID: null }],
            usage: {
                input_tokens: 900,
                output_tokens: 60,
                contextSnapshot: {
                    v: 1,
                    modelId: 'claude-sonnet-4-5',
                    usedTokens: 15000,
                    windowTokens: 200000,
                    totalProcessedTokens: null,
                    baselineTokens: null,
                    isAutoCompactEnabled: true,
                    categories: null,
                    observedAtMs: 2010,
                    source: 'provider_live',
                },
            } as any,
        };
        const snapRes = reducer(state, [withSnapshot], null);
        expect(snapRes.usage?.contextSize).toBe(15000);
        expect(parseSpy).toHaveBeenCalledTimes(1);
    });

    it('1B: avoids sorting already-ordered incoming transcript batches while still sorting out-of-order batches', () => {
        const state = createReducer();
        const ordered: NormalizedMessage[] = [];
        for (let i = 1; i <= 500; i += 1) {
            ordered.push({
                id: `ord-${i}`,
                seq: i,
                localId: null,
                createdAt: i * 10,
                role: 'agent',
                isSidechain: false,
                content: [{ type: 'text', text: `msg ${i}`, uuid: `u-ord-${i}`, parentUUID: null }],
            });
        }

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const res = reducer(state, ordered, null);
        expect(res.messages).toHaveLength(500);
        expect(sortSpy).toHaveBeenCalledTimes(0);

        // Positive control: out-of-order batch still sorts chronologically.
        const state2 = createReducer();
        const outOfOrder: NormalizedMessage[] = [
            { id: 'b', seq: 2, localId: null, createdAt: 20, role: 'agent', isSidechain: false, content: [{ type: 'text', text: 'second', uuid: 'u-b', parentUUID: null }] },
            { id: 'a', seq: 1, localId: null, createdAt: 10, role: 'agent', isSidechain: false, content: [{ type: 'text', text: 'first', uuid: 'u-a', parentUUID: null }] },
        ];
        const res2 = reducer(state2, outOfOrder, null);
        expect(res2.messages.map((m) => m.realID)).toEqual(['a', 'b']);
    });

    it('1C: skips reconcileTranscriptMetadata index lookups on batches without metadata update fields', () => {
        const state = createReducer();
        // Seed transcript index once.
        reducer(state, [{
            id: 'seed',
            seq: 1,
            localId: null,
            createdAt: 10,
            role: 'user',
            isSidechain: false,
            content: { type: 'text', text: 'hello' },
        }], null);

        const index = state.transcriptMetadataIndex!;
        let byIdGetCalls = 0;
        const origGet = index.byId.get.bind(index.byId);
        vi.spyOn(index.byId, 'get').mockImplementation((key: string) => {
            byIdGetCalls += 1;
            return origGet(key);
        });

        const batch: NormalizedMessage[] = [];
        for (let i = 2; i <= 301; i += 1) {
            batch.push({
                id: `m-${i}`,
                seq: i,
                localId: null,
                createdAt: i * 10,
                role: 'user',
                isSidechain: false,
                content: { type: 'text', text: `user ${i}` },
            });
        }
        const res = reducer(state, batch, null);
        expect(res.messages).toHaveLength(300);
        // 300 inserts into index.byId (1 per new row), 0 extra reconcileTranscriptMetadata lookups (was 600).
        expect(byIdGetCalls).toBe(300);
        // Re-applying same 300 ordinary messages -> 0 index.byId lookups (was 300).
        byIdGetCalls = 0;
        reducer(state, batch, null);
        expect(byIdGetCalls).toBe(0);
    });

    it('2: skips rescanning settled completedRequests on repeated streaming ticks with unchanged agentState', () => {
        const state = createReducer();
        const count = 300;
        const toolCalls: NormalizedMessage[] = [];
        const rawCompleted: NonNullable<AgentState['completedRequests']> = {};

        for (let i = 0; i < count; i += 1) {
            const id = `perm-${i}`;
            toolCalls.push({
                id: `msg-t-${i}`,
                seq: i + 1,
                localId: null,
                createdAt: 100 + i,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id,
                    name: 'Bash',
                    input: { command: `echo ${i}` },
                    description: null,
                    uuid: `ut-${i}`,
                    parentUUID: null,
                }],
            });
            rawCompleted[id] = {
                tool: 'Bash',
                arguments: { command: `echo ${i}` },
                createdAt: 100 + i,
                completedAt: 200 + i,
                status: 'approved',
                decision: 'approved',
            };
        }

        let completedReads = 0;
        let counting = false;
        const proxiedCompleted = new Proxy(rawCompleted, {
            get(target, prop, receiver) {
                if (counting && typeof prop === 'string') completedReads += 1;
                return Reflect.get(target, prop, receiver);
            },
            ownKeys(target) {
                if (counting) completedReads += 1;
                return Reflect.ownKeys(target);
            },
        });

        const agentState: AgentState = { requests: {}, completedRequests: proxiedCompleted };
        // Initial settle passes
        reducer(state, toolCalls, agentState);
        reducer(state, [], agentState);

        counting = true;
        for (let tick = 1; tick <= 60; tick += 1) {
            const res = reducer(state, [createStreamingAgentChunk({
                id: 'stream-main',
                localId: 'seg-main',
                seq: count + 1,
                text: `chunk-${tick}`,
                updatedAtMs: tick,
            })], agentState);
            expect(res.messages).toHaveLength(1);
        }
        expect(completedReads).toBe(0);

        // Positive control: a new completedRequests object with a newly completed request IS applied.
        const updatedAgentState: AgentState = {
            requests: {},
            completedRequests: {
                ...rawCompleted,
                'perm-new': {
                    tool: 'Read',
                    arguments: { file_path: '/a' },
                    createdAt: 500,
                    completedAt: 510,
                    status: 'denied',
                    reason: 'user_denied',
                },
            },
        };
        const updated = reducer(state, [], updatedAgentState);
        expect(updated.messages.some((m) => m.kind === 'tool-call' && m.tool.id === 'perm-new' && m.tool.state === 'error')).toBe(true);
    });

    it('3: does not re-walk unchanged nested sidechain sub-Task children on sibling streaming chunks', () => {
        const state = createReducer();
        const outerTaskId = 'outer-task-1';
        const innerTaskId = 'inner-task-1';
        const nestedCount = 100;

        const initialMessages: NormalizedMessage[] = [
            {
                id: 'msg-outer',
                seq: 1,
                localId: null,
                createdAt: 1,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: outerTaskId,
                    name: 'Task',
                    input: { prompt: 'Outer task' },
                    description: null,
                    uuid: 'u-outer',
                    parentUUID: null,
                }],
            },
            {
                id: 'msg-inner',
                seq: 2,
                localId: null,
                createdAt: 2,
                role: 'agent',
                isSidechain: true,
                sidechainId: outerTaskId,
                content: [{
                    type: 'tool-call',
                    id: innerTaskId,
                    name: 'Task',
                    input: { prompt: 'Inner nested task' },
                    description: null,
                    uuid: 'u-inner',
                    parentUUID: null,
                }],
            },
        ];

        for (let i = 0; i < nestedCount; i += 1) {
            const seq = i + 3;
            initialMessages.push({
                id: `grandchild-${i}`,
                seq,
                localId: null,
                createdAt: seq,
                role: 'agent',
                isSidechain: true,
                sidechainId: innerTaskId,
                content: [{ type: 'text', text: `nested text ${i}`, uuid: `u-gc-${i}`, parentUUID: null }],
            });
        }

        initialMessages.push(createStreamingAgentChunk({
            id: 'outer-sibling-stream',
            localId: 'outer-sibling-seg',
            seq: nestedCount + 3,
            text: 'start',
            updatedAtMs: 1,
            sidechainId: outerTaskId,
        }));

        const first = reducer(state, initialMessages, null);
        expect(first.messages).toHaveLength(1);

        // Wrap inner sidechain array in a read-counting Proxy to detect O(K) re-walks of unchanged nested subagents.
        const innerChain = state.sidechains.get(innerTaskId)!;
        expect(innerChain).toHaveLength(nestedCount);
        let innerChainReads = 0;
        let counting = false;
        const proxiedInnerChain = new Proxy(innerChain, {
            get(target, prop, receiver) {
                if (counting && typeof prop === 'string' && /^\d+$/.test(prop)) {
                    innerChainReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });
        state.sidechains.set(innerTaskId, proxiedInnerChain);

        // Warm one tick, then count 50 streaming chunks on the outer sibling.
        reducer(state, [createStreamingAgentChunk({
            id: 'outer-sibling-stream',
            localId: 'outer-sibling-seg',
            seq: nestedCount + 3,
            text: 'warm',
            updatedAtMs: 2,
            sidechainId: outerTaskId,
        })], null);

        counting = true;
        let latestOuter: any = null;
        for (let tick = 3; tick <= 52; tick += 1) {
            const res = reducer(state, [createStreamingAgentChunk({
                id: 'outer-sibling-stream',
                localId: 'outer-sibling-seg',
                seq: nestedCount + 3,
                text: `tick-${tick}`,
                updatedAtMs: tick,
                sidechainId: outerTaskId,
            })], null);
            expect(res.messages).toHaveLength(1);
            latestOuter = res.messages[0];
        }
        expect(innerChainReads).toBe(0);
        expect(latestOuter.children[0].children).toHaveLength(nestedCount);

        // Positive control: a genuine new grandchild inside innerTaskId DOES propagate to outerTaskId.
        counting = false;
        const gcUpdate = reducer(state, [{
            id: 'grandchild-new',
            seq: nestedCount + 4,
            localId: null,
            createdAt: nestedCount + 4,
            role: 'agent',
            isSidechain: true,
            sidechainId: innerTaskId,
            content: [{ type: 'text', text: 'nested update', uuid: 'u-gc-new', parentUUID: null }],
        }], null);
        expect(gcUpdate.messages).toHaveLength(1);
        const updatedOuter = gcUpdate.messages[0] as any;
        expect(updatedOuter.children[0].children).toHaveLength(nestedCount + 1);
    });
});
