import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    SessionPermissionApprovalReviewerClaimV1Schema,
    SessionPermissionDecisionActorV1Schema,
    SessionQuestionHandlerV1Schema,
} from '@happier-dev/protocol/sessions/permissions/v1';
import { ResolvedMcpToolIdentityV1Schema } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { MessageActionReferenceV1Schema } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { FollowDeliveryProjectionV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowDeliveryProjectionV1';
import type { NormalizedMessage } from '../raw/index.js';
import type { AgentState } from '../state/index.js';
import { createReducer, reducer, type ReducerMessage } from './reducer.js';
import { resolveSidechainToolMessage } from './phases/toolResults.js';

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
}>): NormalizedMessage {
    return {
        id: params.id,
        seq: params.seq,
        localId: params.localId,
        createdAt: params.seq,
        role: 'agent',
        isSidechain: Boolean(params.sidechainId),
        ...(params.sidechainId ? { sidechainId: params.sidechainId } : {}),
        content: [{ type: 'text', text: params.text, uuid: params.id, parentUUID: null }],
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

describe('reducer hot-loop cost contracts', () => {
    it('resolves sidechain tool messages in O(1) instead of scanning every sidechain array', () => {
        const state = createReducer();
        const taskToolId = 'task-root-1';
        const messages: NormalizedMessage[] = [
            {
                id: 'msg-task',
                seq: 1,
                localId: null,
                createdAt: 1,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: taskToolId,
                    name: 'Task',
                    input: { prompt: 'Run subagent work' },
                    description: null,
                    uuid: 'u-task',
                    parentUUID: null,
                }],
            },
        ];

        const toolCount = 100;
        for (let i = 0; i < toolCount; i += 1) {
            const seq = i + 2;
            messages.push({
                id: `sc-tool-${i}`,
                seq,
                localId: null,
                createdAt: seq,
                role: 'agent',
                isSidechain: true,
                sidechainId: taskToolId,
                content: [{
                    type: 'tool-call',
                    id: `sc-call-${i}`,
                    name: 'Bash',
                    input: { command: `echo ${i}` },
                    description: null,
                    uuid: `sc-u-${i}`,
                    parentUUID: null,
                }],
            });
        }

        reducer(state, messages, null);

        // Wrap the stored sidechain array in a read-counting Proxy to detect O(N) scans.
        const rawChain = state.sidechains.get(taskToolId)!;
        expect(rawChain).toHaveLength(toolCount);
        let sidechainElementReads = 0;
        const proxiedChain = new Proxy(rawChain, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                    sidechainElementReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });
        state.sidechains.set(taskToolId, proxiedChain);

        // Resolve all 100 sidechain tool calls both unscoped and explicitly scoped.
        for (let i = 0; i < toolCount; i += 1) {
            const unscoped = resolveSidechainToolMessage(state, `sc-call-${i}`);
            expect(unscoped?.sidechainId).toBe(taskToolId);
            const scoped = resolveSidechainToolMessage(state, `sc-call-${i}`, taskToolId);
            expect(scoped?.messageId).toBe(unscoped?.messageId);
        }

        // O(1) indexed lookup must not scan the sidechain array linearly (was 2 * 100 * 100 = 20,000 reads).
        expect(sidechainElementReads).toBe(0);
    });

    it('avoids redundant Zod safeParse and JSON.stringify calls on settled completedRequests across repeated ticks', () => {
        const state = createReducer();
        const count = 100;
        const toolCalls: NormalizedMessage[] = [];
        const completedRequests: NonNullable<AgentState['completedRequests']> = {};

        for (let i = 0; i < count; i += 1) {
            const id = `perm-${i}`;
            toolCalls.push({
                id: `msg-${i}`,
                seq: i + 1,
                localId: null,
                createdAt: 100 + i,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id,
                    name: 'Bash',
                    input: { command: `ls ${i}` },
                    description: null,
                    uuid: `u-${i}`,
                    parentUUID: null,
                }],
            });
            completedRequests[id] = {
                tool: 'Bash',
                arguments: { command: `ls ${i}` },
                createdAt: 100 + i,
                completedAt: 200 + i,
                status: 'approved',
                decision: 'approved',
            };
        }

        const agentState: AgentState = { requests: {}, completedRequests };
        // Initial settle pass
        reducer(state, toolCalls, agentState);
        reducer(state, [], agentState);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const actorParseSpy = vi.spyOn(SessionPermissionDecisionActorV1Schema, 'safeParse');
        const answeredParseSpy = vi.spyOn(SessionQuestionHandlerV1Schema, 'safeParse');
        const mcpParseSpy = vi.spyOn(ResolvedMcpToolIdentityV1Schema, 'safeParse');
        const claimParseSpy = vi.spyOn(SessionPermissionApprovalReviewerClaimV1Schema, 'safeParse');

        for (let tick = 0; tick < 50; tick += 1) {
            const result = reducer(state, [], agentState);
            expect(result.messages).toHaveLength(0);
        }

        const totalZodParses =
            actorParseSpy.mock.calls.length
            + answeredParseSpy.mock.calls.length
            + mcpParseSpy.mock.calls.length
            + claimParseSpy.mock.calls.length;

        expect(totalZodParses).toBe(0);
        expect(stringifySpy.mock.calls.length).toBe(0);
    });

    it('does not re-project unchanged sidechain children during streaming chunks', () => {
        const state = createReducer();
        const taskToolId = 'task-stream-1';
        const childCount = 100;
        const initialMessages: NormalizedMessage[] = [
            {
                id: 'msg-parent-task',
                seq: 1,
                localId: null,
                createdAt: 1,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: taskToolId,
                    name: 'Task',
                    input: { prompt: 'Stream in sidechain' },
                    description: null,
                    uuid: 'u-parent',
                    parentUUID: null,
                }],
            },
        ];

        for (let i = 0; i < childCount; i += 1) {
            const seq = i + 2;
            initialMessages.push({
                id: `sc-child-${i}`,
                seq,
                localId: null,
                createdAt: seq,
                role: 'agent',
                isSidechain: true,
                sidechainId: taskToolId,
                content: [{ type: 'text', text: `child text ${i}`, uuid: `u-c-${i}`, parentUUID: null }],
            });
        }
        // Add the active streaming child at the end
        initialMessages.push(createStreamingAgentChunk({
            id: 'sc-stream-msg',
            localId: 'sc-stream-seg',
            seq: childCount + 2,
            text: 'hello',
            updatedAtMs: 1,
            sidechainId: taskToolId,
        }));

        const firstResult = reducer(state, initialMessages, null);
        expect(firstResult.messages).toHaveLength(1);
        expect(firstResult.messages[0]?.kind).toBe('tool-call');
        const initialParent = firstResult.messages[0]!;
        if (initialParent.kind !== 'tool-call') throw new Error('expected tool-call');
        expect(initialParent.children).toHaveLength(childCount + 1);

        // Wrap the first 100 unchanged children in read-counting Proxies.
        const chain = state.sidechains.get(taskToolId)!;
        let unchangedChildReads = 0;
        let counting = false;
        for (let i = 0; i < childCount; i += 1) {
            const row = chain[i]!;
            const proxied = new Proxy(row, {
                get(target, prop, receiver) {
                    // Only count projection-relevant reads beyond reading `.id` to check membership.
                    if (counting && prop !== 'id') {
                        unchangedChildReads += 1;
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
            chain[i] = proxied;
            state.messages.set(row.id, proxied);
        }

        // One warm tick populates the WeakMap cache for the proxied rows, then measure 50 streaming chunks.
        const warmResult = reducer(state, [createStreamingAgentChunk({
            id: 'sc-stream-msg',
            localId: 'sc-stream-seg',
            seq: childCount + 2,
            text: 'hello 2',
            updatedAtMs: 2,
            sidechainId: taskToolId,
        })], null);
        const warmParent = warmResult.messages[0]!;
        if (warmParent.kind !== 'tool-call') throw new Error('expected tool-call');
        const firstChildBefore = warmParent.children[0];
        let latestParent = warmParent;

        counting = true;
        for (let tick = 3; tick <= 52; tick += 1) {
            const result = reducer(state, [createStreamingAgentChunk({
                id: 'sc-stream-msg',
                localId: 'sc-stream-seg',
                seq: childCount + 2,
                text: `hello ${tick}`,
                updatedAtMs: tick,
                sidechainId: taskToolId,
            })], null);
            expect(result.messages).toHaveLength(1);
            const parent = result.messages[0]!;
            if (parent.kind !== 'tool-call') throw new Error('expected tool-call');
            latestParent = parent;
        }

        expect(latestParent.children[0]).toBe(firstChildBefore);
        const lastChild = latestParent.children[childCount];
        expect(lastChild?.kind === 'agent-text' ? lastChild.text : null).toBe('hello 52');
        // Unchanged children must be reused from the published snapshot without re-reading/re-projecting them.
        expect(unchangedChildReads).toBe(0);
    });

    it('avoids Zod safeParse overhead in transcript metadata reconciliation when optional fields are absent', () => {
        const state = createReducer();
        const followParseSpy = vi.spyOn(FollowDeliveryProjectionV1Schema, 'safeParse');
        const actionRefParseSpy = vi.spyOn(MessageActionReferenceV1Schema, 'safeParse');

        for (let i = 1; i <= 200; i += 1) {
            reducer(state, [createStreamingAgentChunk({
                id: 'stream-1',
                localId: 'seg-1',
                seq: 1,
                text: `token-${i}`,
                updatedAtMs: i,
            })], null);
        }

        expect(followParseSpy).toHaveBeenCalledTimes(0);
        expect(actionRefParseSpy).toHaveBeenCalledTimes(0);
    });
});
