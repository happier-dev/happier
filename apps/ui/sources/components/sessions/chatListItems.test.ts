import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { describe, expect, it } from 'vitest';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import type { AgentTextMessage, Message, ToolCall } from "@happier-dev/session-core/messages";
import { buildTurnChangeSetDiffInput } from '../../../../cli/src/agent/tools/diff/buildTurnChangeSetDiffInput';
import { buildChatListItems, buildChatListItemsCached } from './chatListItems';

function buildPending(params: {
    id: string;
    localId: string | null;
    createdAt: number;
    text?: string;
    source?: PendingMessage['source'];
    pendingDeliveryStatus?: PendingMessage['pendingDeliveryStatus'];
}): PendingMessage {
    return {
        id: params.id,
        localId: params.localId,
        createdAt: params.createdAt,
        updatedAt: params.createdAt,
        ...(params.source ? { source: params.source } : {}),
        ...(params.pendingDeliveryStatus ? { pendingDeliveryStatus: params.pendingDeliveryStatus } : {}),
        text: params.text ?? params.id,
        rawRecord: {},
    };
}

function buildToolCallMessage(params: {
    id: string;
    localId: string | null;
    createdAt: number;
    state?: 'running' | 'completed' | 'error';
    name?: string;
    input?: Record<string, unknown>;
    requestKind?: 'permission' | 'user_action';
}): Message {
    const state = params.state ?? 'completed';
    const tool: ToolCall = {
        name: params.name ?? 'read',
        state,
        input: params.input ?? {},
        createdAt: params.createdAt,
        startedAt: params.createdAt,
        completedAt: state === 'running' ? null : params.createdAt + 1,
        description: null,
        result: {},
        permission: params.requestKind
            ? {
                id: `perm:${params.id}`,
                status: state === 'running' ? 'pending' : 'approved',
                kind: params.requestKind,
            }
            : undefined,
    };
    return {
        kind: 'tool-call',
        id: params.id,
        localId: params.localId,
        createdAt: params.createdAt,
        tool,
        children: [],
    };
}

describe('buildChatListItems', () => {
    it.each(['full', 'cached'] as const)('gives one row to words that Voice heard and sent, or read out from the answer above, through %s', (path) => {
        const voice: Message['meta'] = { happier: { kind: 'conversation_turn.v1', payload: { v: 1, deviceDisplayName: 'Chrome' },
            conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } };
        const messages = ([
            ['user-text', 'heard', 'Please discard my changes', voice],
            ['user-text', 'sent', 'Please discard my changes.'],
            ['agent-text', 'told', "I've sent that to the session.", voice],
            ['agent-text', 'answer', 'The ledger total is 42.'],
            ['agent-text', 'read-out', 'The ledger total is 42.', voice],
            ['user-text', 'heard-again', 'Please discard my changes.', voice],
            ['agent-text', 'asked', 'Really?', voice],
            ['user-text', 'heard-yes', 'Yes, all of them.', voice],
            ['user-text', 'sent-in-other-words', 'Discard every change.'],
            ['agent-text', 'answer-2', 'Done.'],
            ['agent-text', 'summed-up', 'All your changes are gone.', voice],
        ] as const).map(([kind, id, text, meta], index): Message => {
            const spoken = { id, localId: null, createdAt: index, seq: index, text, ...(meta ? { meta } : {}) };
            return kind === 'user-text' ? { kind, ...spoken } : { kind, ...spoken };
        });
        const opts = { messageIdsOldestFirst: messages.map(({ id }) => id), pendingMessages: [],
            messagesById: Object.fromEntries(messages.map(message => [message.id, message])) };
        const items = path === 'full' ? buildChatListItems(opts) : buildChatListItemsCached({ ...opts,
            cache: buildChatListItemsCached({ ...opts, messageIdsOldestFirst: ['heard'], cache: null }).cache }).items;
        expect(items.map(item => 'messageId' in item ? item.messageId : item.kind)).toEqual([
            'sent', 'told', 'answer', 'heard-again', 'asked', 'heard-yes', 'sent-in-other-words', 'answer-2', 'summed-up']);
    });

    it.each(['full', 'cached-rebuild', 'cached-append'] as const)(
        'docks blocked retry custody with the queue in one tail section after its failure through %s',
        (path) => {
            const messages: Message[] = [
                { kind: 'user-text', id: 'previous-user', localId: null, createdAt: 1, seq: 1, text: 'Previous question' },
                { kind: 'agent-text', id: 'previous-answer', localId: null, createdAt: 2, seq: 2, text: 'Previous answer' },
                { kind: 'user-text', id: 'failed-user', localId: 'retry-local', createdAt: 3, seq: 3, text: 'Please continue' },
                { kind: 'agent-text', id: 'failure', localId: null, createdAt: 4, seq: 4, text: 'Agent could not start' },
            ];
            const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
            const blocked = buildPending({ id: 'retry-row', localId: 'retry-local', createdAt: 3, text: 'Please continue', source: 'server_pending', pendingDeliveryStatus: 'blocked' });
            const queued = buildPending({ id: 'next-row', localId: 'next-local', createdAt: 5, source: 'server_pending', pendingDeliveryStatus: 'server_queued' });
            const initial = buildChatListItemsCached({ cache: null, messageIdsOldestFirst: messages.slice(0, 3).map((message) => message.id), messagesById, pendingMessages: [{ ...blocked, pendingDeliveryStatus: 'server_delivering' }] });
            const input = { messageIdsOldestFirst: messages.map((message) => message.id), messagesById, pendingMessages: [blocked, queued] };
            const items = path === 'full' ? buildChatListItems(input) : buildChatListItemsCached({ ...input, cache: path === 'cached-append' ? initial.cache : null }).items;

            expect(items.map((item) => item.kind === 'message' ? item.messageId : item.kind)).toEqual([
                'previous-user', 'previous-answer', 'failure', 'pending-queue',
            ]);
            const queue = items[3];
            expect(queue?.kind === 'pending-queue' && queue.pendingMessages).toEqual([blocked, queued]);
            expect(queue?.kind === 'pending-queue' && queue.pendingQueueContexts?.get(undefined)?.messages).toEqual([blocked, queued]);
            expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
            if (path === 'cached-append') expect(items[0]).toBe(initial.items[0]);
        },
    );

    it('does not show a pending tool answer delivery as a chat message', () => {
        const reply = buildPending({ id: 'p-reply', localId: 'reply-1', createdAt: 2, text: 'encoded answer' });
        reply.rawRecord = {
            role: 'user',
            content: { type: 'text', text: 'encoded answer' },
            meta: { happier: { kind: 'tool-answer-delivery.v1', payload: { toolCallId: 'question-1' } } },
        };

        const items = buildChatListItems({
            messageIdsOldestFirst: ['m1'],
            messagesById: { m1: { kind: 'user-text', id: 'm1', localId: null, createdAt: 1, text: 'real user text' } },
            pendingMessages: [reply],
        });

        expect(items.map((item) => item.kind)).toEqual(['message']);
    });

    it('keeps blocked and failed tool answer deliveries visible for recovery', () => {
        const replies = ['blocked', 'failed'].map((state, index) => {
            const reply = buildPending({ id: `reply-${index}`, localId: `reply-${index}`, createdAt: index + 2 });
            reply.rawRecord = {
                role: 'user',
                content: { type: 'text', text: 'encoded answer' },
                meta: { happier: { kind: 'tool-answer-delivery.v1', payload: { toolCallId: 'question-1' } } },
            };
            if (state === 'blocked') reply.pendingDeliveryStatus = 'blocked';
            else reply.sendState = 'failed';
            return reply;
        });
        const items = buildChatListItems({
            messageIdsOldestFirst: [],
            messagesById: {},
            pendingMessages: replies,
        });
        expect(items.map((item) => item.kind)).toEqual(['pending-queue']);
    });

    it('keeps discarded tool answer deliveries visible for recovery', () => {
        const reply = buildPending({ id: 'reply-discarded', localId: 'reply-discarded', createdAt: 2 });
        reply.rawRecord = {
            role: 'user',
            content: { type: 'text', text: 'encoded answer' },
            meta: { happier: { kind: 'tool-answer-delivery.v1', payload: { toolCallId: 'question-1' } } },
        };
        const items = buildChatListItems({
            messageIdsOldestFirst: [],
            messagesById: {},
            pendingMessages: [],
            discardedMessages: [{ ...reply, discardedAt: 3, discardedReason: 'manual' }],
        });
        expect(items.map((item) => item.kind)).toEqual(['pending-queue']);
    });

    it('can omit committed transcript message items (turns mode) while still including pending messages', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm1', localId: 'u1', createdAt: 1, text: 'user' },
            { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'agent' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const messageIdsOldestFirst = messages.map((m) => m.id);
        const pending: PendingMessage[] = [
            buildPending({ id: 'p1', localId: 'p1', createdAt: 10, text: 'pending 1' }),
        ];

        const items = buildChatListItems({
            messageIdsOldestFirst,
            messagesById,
            pendingMessages: pending,
            includeCommittedMessages: false,
        });

        expect(items.map((item) => item.kind)).toEqual(['pending-queue']);
    });


    it('appends pending user-action requests as transcript rows when no transcript tool call exists', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm1', localId: 'u1', createdAt: 1, text: 'user' },
            { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'agent' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const items = buildChatListItems({
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
            pendingUserActionRequests: [
                {
                    id: 'resume_choice',
                    tool: 'AskUserQuestion',
                    kind: 'user_action',
                    arguments: { question: 'How should Claude resume this session?' },
                    createdAt: 3,
                },
            ],
        });

        expect(items.map((item) => item.kind)).toEqual(['message', 'message', 'pending-user-action']);
        expect(items[2]).toEqual(expect.objectContaining({
            id: 'pending-user-action:resume_choice',
            kind: 'pending-user-action',
            createdAt: 3,
        }));
    });

    it('does not duplicate a pending user-action request that already has a transcript tool row', () => {
        const messages: Message[] = [
            buildToolCallMessage({
                id: 'ask',
                localId: null,
                createdAt: 3,
                state: 'running',
                name: 'AskUserQuestion',
                requestKind: 'user_action',
            }),
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const items = buildChatListItems({
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
            pendingUserActionRequests: [
                {
                    id: 'perm:ask',
                    tool: 'AskUserQuestion',
                    kind: 'user_action',
                    arguments: { question: 'Continue?' },
                    createdAt: 3,
                },
            ],
        });

        expect(items.map((item) => item.kind)).toEqual(['message']);
    });

    it('reuses cached committed transcript items when only pending user-action requests are appended', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm1', localId: 'u1', createdAt: 1, text: 'user' },
            { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'agent' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const base = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
        });

        const next = buildChatListItemsCached({
            cache: base.cache,
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
            pendingUserActionRequests: [
                {
                    id: 'resume_choice',
                    tool: 'AskUserQuestion',
                    kind: 'user_action',
                    arguments: { question: 'How should Claude resume this session?' },
                    createdAt: 3,
                },
            ],
        });

        expect(next.items.map((item) => item.kind)).toEqual(['message', 'message', 'pending-user-action']);
        expect(next.items[0]).toBe(base.items[0]);
        expect(next.items[1]).toBe(base.items[1]);
    });

    it('appends pending messages after transcript messages', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm1', localId: 'u1', createdAt: 1, text: 'user' },
            { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'agent' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const messageIdsOldestFirst = messages.map((m) => m.id);
        const pending: PendingMessage[] = [
            buildPending({ id: 'p1', localId: 'p1', createdAt: 10, text: 'pending 1' }),
            buildPending({ id: 'p2', localId: 'p2', createdAt: 11, text: 'pending 2' }),
        ];

        const items = buildChatListItems({ messageIdsOldestFirst, messagesById, pendingMessages: pending });

        expect(items.map((item) => item.kind)).toEqual(['message', 'message', 'pending-queue']);
        expect(items[0]?.kind === 'message' && items[0].messageId).toBe('m1');
        expect(items[0]?.kind === 'message' && items[0].id).toBe('msg:m1');
        expect(items[1]?.kind === 'message' && items[1].messageId).toBe('m2');
        expect(items[1]?.kind === 'message' && items[1].id).toBe('msg:m2');
        expect(items[2]?.kind === 'pending-queue' && items[2].pendingMessages.map((p) => p.localId)).toEqual(['p1', 'p2']);
    });

    it('drops pending messages that are already materialized in transcript user/tool messages', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm-user', localId: 'p1', createdAt: 20, text: 'materialized user' },
            buildToolCallMessage({ id: 'm-tool', localId: 'p2', createdAt: 21 }),
            { kind: 'agent-event', localId: null, id: 'm-event', createdAt: 22, event: { type: 'message', message: 'event' } },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const messageIdsOldestFirst = messages.map((m) => m.id);
        const pending: PendingMessage[] = [
            buildPending({ id: 'p1-a', localId: 'p1', createdAt: 10 }),
            buildPending({ id: 'p2-a', localId: 'p2', createdAt: 11 }),
            buildPending({ id: 'p3-a', localId: 'p3', createdAt: 12 }),
        ];

        const items = buildChatListItems({ messageIdsOldestFirst, messagesById, pendingMessages: pending });
        const ids = items.flatMap((item) => {
            switch (item.kind) {
                case 'pending-queue':
                    return item.pendingMessages.map((p) => p.localId);
                case 'pending-user-action':
                    return item.request.id;
                case 'message':
                    return item.messageId;
                case 'fork-divider':
                    return item.id;
                case 'tool-calls-group':
                    return item.toolMessageIds;
                case 'external-session-operation':
                    return item.id;
                case 'transcript-marker':
                case 'plugin-transcript-activity':
                    return item.id;
                default: {
                    const _exhaustive: never = item;
                    return _exhaustive;
                }
            }
        });
        expect(ids).toEqual(['m-user', 'm-tool', 'm-event', 'p3']);
    });

    it('hides started compaction event rows after a terminal event with the same lifecycle id is present', () => {
        const messages: Message[] = [
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-started',
                createdAt: 20,
                event: {
                    type: 'context-compaction',
                    phase: 'started',
                    lifecycleId: 'compact_1',
                    provider: 'codex',
                },
            },
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-other-started',
                createdAt: 21,
                event: {
                    type: 'message',
                    message: 'Preparing workspace',
                    lifecycleId: 'workspace_1',
                },
            },
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-completed',
                createdAt: 22,
                event: {
                    type: 'context-compaction',
                    phase: 'completed',
                    lifecycleId: 'compact_1',
                    provider: 'codex',
                },
            },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const items = buildChatListItems({
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
        });

        expect(items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual([
            'm-other-started',
            'm-compact-completed',
        ]);
    });

    it('keeps compaction lifecycle rows independent when lifecycle ids differ', () => {
        const messages: Message[] = [
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-started',
                createdAt: 20,
                event: {
                    type: 'context-compaction',
                    phase: 'started',
                    lifecycleId: 'compact-start',
                    provider: 'claude',
                },
            },
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-completed',
                createdAt: 22,
                event: {
                    type: 'context-compaction',
                    phase: 'completed',
                    lifecycleId: 'compact-complete',
                    provider: 'claude',
                },
            },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const items = buildChatListItems({
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
        });

        expect(items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual([
            'm-compact-started',
            'm-compact-completed',
        ]);
    });

    it('keeps compaction lifecycle rows without lifecycle ids independent', () => {
        const messages: Message[] = [
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-started',
                createdAt: 20,
                event: {
                    type: 'context-compaction',
                    phase: 'started',
                    provider: 'claude',
                },
            },
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-completed',
                createdAt: 22,
                event: {
                    type: 'context-compaction',
                    phase: 'completed',
                    provider: 'claude',
                },
            },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const items = buildChatListItems({
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
        });

        expect(items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual([
            'm-compact-started',
            'm-compact-completed',
        ]);
    });

    it('renders only the latest compaction row for a lifecycle id', () => {
        const messages: Message[] = [
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-started',
                createdAt: 20,
                event: {
                    type: 'context-compaction',
                    phase: 'started',
                    lifecycleId: 'compact_1',
                    provider: 'claude',
                },
            },
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-progress',
                createdAt: 21,
                event: {
                    type: 'context-compaction',
                    phase: 'progress',
                    lifecycleId: 'compact_1',
                    provider: 'claude',
                },
            },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const items = buildChatListItems({
            messageIdsOldestFirst: messages.map((m) => m.id),
            messagesById,
            pendingMessages: [],
        });

        expect(items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual([
            'm-compact-progress',
        ]);
    });

    it('keeps pending messages without localId in the pending queue item', () => {
        const pending: PendingMessage[] = [
            buildPending({ id: 'p-null', localId: null, createdAt: 1 }),
            buildPending({ id: 'p-empty', localId: '', createdAt: 2 }),
        ];

        const items = buildChatListItems({ messageIdsOldestFirst: [], messagesById: {}, pendingMessages: pending });
        const pendingQueue = items.find((item) => item.kind === 'pending-queue');
        expect(pendingQueue?.kind).toBe('pending-queue');
        expect(pendingQueue?.kind === 'pending-queue' && pendingQueue.pendingMessages.map((p) => p.localId)).toEqual([null, '']);
    });
});

describe('buildChatListItemsCached', () => {
    it('ends a cached tool group when a Thinking row starts a fork', () => {
        const messages: Message[] = [
            buildToolCallMessage({ id: 'parent-tool', localId: null, createdAt: 1 }),
            { kind: 'agent-text', id: 'thinking', localId: null, createdAt: 2, text: 'thinking', isThinking: true },
            buildToolCallMessage({ id: 'child-tool', localId: null, createdAt: 3 }),
        ];
        const opts = {
            messagesById: Object.fromEntries(messages.map((message) => [message.id, message])),
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
            forkBoundaryBeforeMessageIds: new Set(['thinking']),
            forkBoundarySignature: 'thinking',
        };
        const before = buildChatListItemsCached({ ...opts, cache: null, messageIdsOldestFirst: ['parent-tool'] });
        const after = buildChatListItemsCached({
            ...opts, cache: before.cache, messageIdsOldestFirst: ['parent-tool', 'thinking', 'child-tool'],
        });
        const cold = buildChatListItemsCached({
            ...opts, cache: null, messageIdsOldestFirst: ['parent-tool', 'thinking', 'child-tool'],
        });

        expect(after.items.map((item) => item.kind === 'tool-calls-group' ? item.toolMessageIds : item.id))
            .toEqual([['parent-tool'], 'msg:thinking', ['child-tool']]);
        expect(after.items).toEqual(cold.items);
    });

    it('reuses cached rows on text deltas and regroups when Thinking becomes an assistant reply', () => {
        const thinking = { kind: 'agent-text', id: 'thinking', localId: null, createdAt: 3, text: 'thinking', isThinking: true } as const;
        const messages: Message[] = [
            { kind: 'user-text', id: 'prompt', localId: null, createdAt: 1, text: 'prompt' },
            buildToolCallMessage({ id: 'first', localId: null, createdAt: 2 }),
            thinking,
            buildToolCallMessage({ id: 'second', localId: null, createdAt: 4 }),
        ];
        const opts = { pendingMessages: [], groupConsecutiveToolCalls: true };
        const ids = messages.map((message) => message.id);
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        const prefix = buildChatListItemsCached({ ...opts, messagesById, messageIdsOldestFirst: ids.slice(0, 3), cache: null });
        const appended = buildChatListItemsCached({ ...opts, messagesById, messageIdsOldestFirst: ids, cache: prefix.cache });
        const cold = buildChatListItems({ ...opts, messagesById, messageIdsOldestFirst: ids });
        expect(appended.items).toEqual(cold);
        expect(appended.items[0]).toBe(prefix.items[0]);
        expect(appended.items[2]).toBe(prefix.items[2]);
        expect(appended.items[1]).toMatchObject({ kind: 'tool-calls-group', toolMessageIds: ['first', 'second'] });

        const streamed = buildChatListItemsCached({
            ...opts, messageIdsOldestFirst: ids, cache: appended.cache,
            messagesById: { ...messagesById, thinking: { ...thinking, text: 'more thinking' } },
        });
        expect(streamed.items).toBe(appended.items);
        const changed = buildChatListItemsCached({
            ...opts, messageIdsOldestFirst: ids, cache: streamed.cache,
            messagesById: { ...messagesById, thinking: { ...thinking, isThinking: false } },
        });
        expect(changed.items.filter((item) => item.kind === 'tool-calls-group').map((item) => item.toolMessageIds))
            .toEqual([['first'], ['second']]);
    });

    it('starts a new tool-call group before a fork boundary message', () => {
        const messages: Message[] = [
            buildToolCallMessage({ id: 'parent-tool', localId: null, createdAt: 1 }),
            buildToolCallMessage({ id: 'child-tool', localId: null, createdAt: 2 }),
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const buildWithForkBoundaries = buildChatListItemsCached as (
            opts: Parameters<typeof buildChatListItemsCached>[0] & {
                forkBoundaryBeforeMessageIds?: ReadonlySet<string>;
                forkBoundarySignature?: string;
            }
        ) => ReturnType<typeof buildChatListItemsCached>;

        const result = buildWithForkBoundaries({
            cache: null,
            messageIdsOldestFirst: ['parent-tool', 'child-tool'],
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
            forkBoundaryBeforeMessageIds: new Set(['child-tool']),
            forkBoundarySignature: 'child-tool',
        });

        expect(result.items.map((item) => item.kind)).toEqual(['tool-calls-group', 'tool-calls-group']);
        expect(result.items[0]?.kind === 'tool-calls-group' && result.items[0].toolMessageIds).toEqual(['parent-tool']);
        expect(result.items[1]?.kind === 'tool-calls-group' && result.items[1].toolMessageIds).toEqual(['child-tool']);
    });

    it('annotates grouped tool calls with homogeneous fork origin metadata', () => {
        const messages: Message[] = [
            buildToolCallMessage({ id: 'parent-tool-1', localId: null, createdAt: 1 }),
            buildToolCallMessage({ id: 'parent-tool-2', localId: null, createdAt: 2 }),
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const buildWithForkMetadata = buildChatListItemsCached as (
            opts: Parameters<typeof buildChatListItemsCached>[0] & {
                forkMetadataByMessageId?: Readonly<Record<string, { originSessionId: string; isReadOnlyContext: boolean }>>;
            }
        ) => ReturnType<typeof buildChatListItemsCached>;

        const result = buildWithForkMetadata({
            cache: null,
            messageIdsOldestFirst: ['parent-tool-1', 'parent-tool-2'],
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
            forkMetadataByMessageId: {
                'parent-tool-1': { originSessionId: 'parent', isReadOnlyContext: true },
                'parent-tool-2': { originSessionId: 'parent', isReadOnlyContext: true },
            },
        });

        expect(result.items[0]).toMatchObject({
            kind: 'tool-calls-group',
            originSessionId: 'parent',
            isReadOnlyContext: true,
        });
    });

    it('starts a new appended tool-call group before a fork boundary message', () => {
        const messages: Message[] = [
            buildToolCallMessage({ id: 'parent-tool', localId: null, createdAt: 1 }),
            buildToolCallMessage({ id: 'child-tool', localId: null, createdAt: 2 }),
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const buildWithForkBoundaries = buildChatListItemsCached as (
            opts: Parameters<typeof buildChatListItemsCached>[0] & {
                forkBoundaryBeforeMessageIds?: ReadonlySet<string>;
                forkBoundarySignature?: string;
            }
        ) => ReturnType<typeof buildChatListItemsCached>;

        const before = buildWithForkBoundaries({
            cache: null,
            messageIdsOldestFirst: ['parent-tool'],
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
            forkBoundaryBeforeMessageIds: new Set(['child-tool']),
            forkBoundarySignature: 'child-tool',
        });

        const after = buildWithForkBoundaries({
            cache: before.cache,
            messageIdsOldestFirst: ['parent-tool', 'child-tool'],
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
            forkBoundaryBeforeMessageIds: new Set(['child-tool']),
            forkBoundarySignature: 'child-tool',
        });

        expect(after.items.map((item) => item.kind)).toEqual(['tool-calls-group', 'tool-calls-group']);
        expect(after.items[0]).toBe(before.items[0]);
        expect(after.items[1]?.kind === 'tool-calls-group' && after.items[1].toolMessageIds).toEqual(['child-tool']);
    });

    it('reuses the item array when only an existing message body streams', () => {
        const agentMessage: AgentTextMessage = { kind: 'agent-text', id: 'm-2', localId: null, createdAt: 2, text: 'hello' };
        const initialMessagesById: Record<string, Message> = {
            'm-1': { kind: 'user-text', id: 'm-1', localId: 'u1', createdAt: 1, text: 'user' },
            'm-2': agentMessage,
        };

        const before = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['m-1', 'm-2'],
            messagesById: initialMessagesById,
            pendingMessages: [],
        });
        const after = buildChatListItemsCached({
            cache: before.cache,
            messageIdsOldestFirst: ['m-1', 'm-2'],
            messagesById: {
                ...initialMessagesById,
                'm-2': { ...agentMessage, text: 'hello streaming update' },
            },
            pendingMessages: [],
        });

        expect(after.items).toBe(before.items);
    });

    it('rebuilds cached items when an existing message changes structure in the same source map', () => {
        const messagesById: Record<string, Message> = {
            'm-1': { kind: 'user-text', id: 'm-1', localId: 'u1', createdAt: 1, text: 'user' },
            'm-2': { kind: 'agent-text', id: 'm-2', localId: null, createdAt: 2, text: 'agent' },
        };
        const messageIdsOldestFirst = ['m-1', 'm-2'];
        const before = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst,
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });

        messagesById['m-2'] = buildToolCallMessage({ id: 'm-2', localId: null, createdAt: 2 });
        const after = buildChatListItemsCached({
            cache: before.cache,
            messageIdsOldestFirst,
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });

        expect(after.items).not.toBe(before.items);
        expect(after.items[1]?.kind).toBe('tool-calls-group');
    });

    it('reuses committed message item objects on append-only id growth', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm1', localId: 'u1', createdAt: 1, text: 'user' },
            { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'agent' },
            { kind: 'agent-text', id: 'm3', localId: null, createdAt: 3, text: 'agent 2' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const r1 = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['m1', 'm2'],
            messagesById,
            pendingMessages: [],
        });

        const r2 = buildChatListItemsCached({
            cache: r1.cache,
            messageIdsOldestFirst: ['m1', 'm2', 'm3'],
            messagesById,
            pendingMessages: [],
        });

        expect(r1.items[0]?.kind).toBe('message');
        expect(r1.items[1]?.kind).toBe('message');
        expect(r2.items[0]?.kind).toBe('message');
        expect(r2.items[1]?.kind).toBe('message');
        expect(r2.items[2]?.kind).toBe('message');

        // Object identity stability is the entire point of caching.
        expect(r2.items[0]).toBe(r1.items[0]);
        expect(r2.items[1]).toBe(r1.items[1]);
    });

    it('hides cached started compaction event rows after appending a terminal event with the same lifecycle id', () => {
        const messages: Message[] = [
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-started',
                createdAt: 20,
                event: {
                    type: 'context-compaction',
                    phase: 'started',
                    lifecycleId: 'compact_1',
                    provider: 'codex',
                },
            },
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-completed',
                createdAt: 22,
                event: {
                    type: 'context-compaction',
                    phase: 'completed',
                    lifecycleId: 'compact_1',
                    provider: 'codex',
                },
            },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const before = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['m-compact-started'],
            messagesById,
            pendingMessages: [],
        });
        const after = buildChatListItemsCached({
            cache: before.cache,
            messageIdsOldestFirst: ['m-compact-started', 'm-compact-completed'],
            messagesById,
            pendingMessages: [],
        });

        expect(before.items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual(['m-compact-started']);
        expect(after.items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual(['m-compact-completed']);
    });

    it('keeps cached compaction lifecycle rows independent when lifecycle ids differ', () => {
        const messages: Message[] = [
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-started',
                createdAt: 20,
                event: {
                    type: 'context-compaction',
                    phase: 'started',
                    lifecycleId: 'compact-start',
                    provider: 'claude',
                },
            },
            {
                kind: 'agent-event',
                localId: null,
                id: 'm-compact-completed',
                createdAt: 22,
                event: {
                    type: 'context-compaction',
                    phase: 'completed',
                    lifecycleId: 'compact-complete',
                    provider: 'claude',
                },
            },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const before = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['m-compact-started'],
            messagesById,
            pendingMessages: [],
        });
        const after = buildChatListItemsCached({
            cache: before.cache,
            messageIdsOldestFirst: ['m-compact-started', 'm-compact-completed'],
            messagesById,
            pendingMessages: [],
        });

        expect(before.items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual(['m-compact-started']);
        expect(after.items.flatMap((item) => item.kind === 'message' ? item.messageId : [])).toEqual([
            'm-compact-started',
            'm-compact-completed',
        ]);
    });

    it('groups consecutive tool-call messages into a tool-calls-group item when enabled', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text: 'user' },
            buildToolCallMessage({ id: 't1', localId: null, createdAt: 2 }),
            buildToolCallMessage({ id: 't2', localId: null, createdAt: 3 }),
            { kind: 'agent-text', id: 'a1', localId: null, createdAt: 4, text: 'agent' },
            buildToolCallMessage({ id: 't3', localId: null, createdAt: 5 }),
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const r1 = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['u1', 't1', 't2', 'a1', 't3'],
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });

        expect(r1.items.map((item) => item.kind)).toEqual(['message', 'tool-calls-group', 'message', 'tool-calls-group']);
        expect(r1.items[0]?.kind === 'message' && r1.items[0].messageId).toBe('u1');
        expect(r1.items[1]?.kind === 'tool-calls-group' && r1.items[1].toolMessageIds).toEqual(['t1', 't2']);
        expect(r1.items[2]?.kind === 'message' && r1.items[2].messageId).toBe('a1');
        expect(r1.items[3]?.kind === 'tool-calls-group' && r1.items[3].toolMessageIds).toEqual(['t3']);
    });

    it('does not group pending user-action tool-call messages when grouping is enabled', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text: 'user' },
            buildToolCallMessage({ id: 't1', localId: null, createdAt: 2 }),
            buildToolCallMessage({ id: 'ask', localId: null, createdAt: 3, state: 'running', requestKind: 'user_action' }),
            buildToolCallMessage({ id: 't2', localId: null, createdAt: 4 }),
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const r1 = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['u1', 't1', 'ask', 't2'],
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });

        expect(r1.items.map((item) => item.kind)).toEqual(['message', 'tool-calls-group', 'message', 'tool-calls-group']);
        expect(r1.items[1]?.kind === 'tool-calls-group' && r1.items[1].toolMessageIds).toEqual(['t1']);
        expect(r1.items[2]?.kind === 'message' && r1.items[2].messageId).toBe('ask');
        expect(r1.items[3]?.kind === 'tool-calls-group' && r1.items[3].toolMessageIds).toEqual(['t2']);
    });

    it('keeps canonical turn-diff recap tools outside consecutive tool-call groups', () => {
        const messages: Message[] = [
            buildToolCallMessage({ id: 't1', localId: null, createdAt: 1 }),
            buildToolCallMessage({
                id: 'diff-1',
                localId: null,
                createdAt: 2,
                name: 'Diff',
                input: buildTurnChangeSetDiffInput({
                    source: { protocol: 'native', agent: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex },
                    rawToolName: 'CodexDiff',
                    turnChangeSet: {
                        turnId: 'turn-1',
                        sessionId: 'session-1',
                        provider: 'codex',
                        status: 'completed',
                        derivedAt: 2,
                        seqRange: { startSeqInclusive: 1, endSeqInclusive: 2 },
                        files: [{
                            filePath: 'apps/ui/a.ts',
                            changeKind: 'modified',
                            provider: 'codex',
                            source: 'canonical_diff_tool',
                            confidence: 'exact',
                            oldText: 'old\n',
                            newText: 'new\n',
                        }],
                    },
                }),
            }),
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const r1 = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['t1', 'diff-1'],
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });

        expect(r1.items.map((item) => item.kind)).toEqual(['tool-calls-group', 'message']);
        expect(r1.items[0]?.kind === 'tool-calls-group' && r1.items[0].toolMessageIds).toEqual(['t1']);
        expect(r1.items[1]?.kind === 'message' && r1.items[1].messageId).toBe('diff-1');
    });

    it('still drops pending messages that are materialized in committed messages after append', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm-user', localId: 'p1', createdAt: 20, text: 'materialized user' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));

        const pending: PendingMessage[] = [
            buildPending({ id: 'p1-a', localId: 'p1', createdAt: 10 }),
            buildPending({ id: 'p2-a', localId: 'p2', createdAt: 11 }),
        ];

        const r1 = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ['m-user'],
            messagesById,
            pendingMessages: pending,
        });

        const ids1 = r1.items.flatMap((item) => {
            switch (item.kind) {
                case 'pending-queue':
                    return item.pendingMessages.map((p) => p.localId);
                case 'pending-user-action':
                    return item.request.id;
                case 'message':
                    return item.messageId;
                case 'fork-divider':
                    return item.id;
                case 'tool-calls-group':
                    return item.toolMessageIds;
                case 'external-session-operation':
                    return item.id;
                case 'transcript-marker':
                case 'plugin-transcript-activity':
                    return item.id;
                default: {
                    const _exhaustive: never = item;
                    return _exhaustive;
                }
            }
        });
        expect(ids1).toEqual(['m-user', 'p2']);

        // Append a new committed message with localId 'p2' and confirm the pending item disappears.
        const m2: Message = { kind: 'user-text', id: 'm2', localId: 'p2', createdAt: 21, text: 'materialized 2' };
        const nextMessagesById = { ...messagesById, [m2.id]: m2 };

        const r2 = buildChatListItemsCached({
            cache: r1.cache,
            messageIdsOldestFirst: ['m-user', 'm2'],
            messagesById: nextMessagesById,
            pendingMessages: pending,
        });

        const ids2 = r2.items.flatMap((item) => {
            switch (item.kind) {
                case 'pending-queue':
                    return item.pendingMessages.map((p) => p.localId);
                case 'pending-user-action':
                    return item.request.id;
                case 'message':
                    return item.messageId;
                case 'fork-divider':
                    return item.id;
                case 'tool-calls-group':
                    return item.toolMessageIds;
                case 'external-session-operation':
                    return item.id;
                case 'transcript-marker':
                case 'plugin-transcript-activity':
                    return item.id;
                default: {
                    const _exhaustive: never = item;
                    return _exhaustive;
                }
            }
        });
        expect(ids2).toEqual(['m-user', 'm2']);
    });

    it('keeps a delivering message in its sent slot, before the reply, while the next message stays queued', () => {
        // The server keeps custody of a delivering row after it commits the user message, and the
        // agent replies before the row retires: the reply must follow the message it answers.
        const messages: Message[] = [
            { kind: 'user-text', id: 'm-user', localId: 'p1', createdAt: 20, text: 'materialized user' },
            { kind: 'agent-text', id: 'm-reply', localId: null, createdAt: 30, text: 'reply' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const pending: PendingMessage[] = [
            buildPending({ id: 'p1-server', localId: 'p1', createdAt: 10, source: 'server_pending', pendingDeliveryStatus: 'server_delivering' }),
            buildPending({ id: 'p1-local', localId: 'p1', createdAt: 11, source: 'local_outbound' }),
            buildPending({ id: 'p2-server', localId: 'p2', createdAt: 25, source: 'server_pending', pendingDeliveryStatus: 'server_queued' }),
        ];

        const items = buildChatListItems({
            messageIdsOldestFirst: ['m-user', 'm-reply'],
            messagesById,
            pendingMessages: pending,
        });

        expect(items.map((item) => item.kind === 'message' ? item.messageId : item.kind)).toEqual(['m-user', 'm-reply', 'pending-queue']);
        expect(items[2]?.kind === 'pending-queue' && items[2].pendingMessages.map((message) => message.id))
            .toEqual(['p2-server']);
    });

    it('keeps a blocked server pending row authoritative over its provisional committed transcript row', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm-user', localId: 'p1', createdAt: 20, text: 'materialized user' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const items = buildChatListItems({
            messageIdsOldestFirst: ['m-user'],
            messagesById,
            pendingMessages: [buildPending({ id: 'p1-server', localId: 'p1', createdAt: 10, source: 'server_pending', pendingDeliveryStatus: 'blocked' })],
        });

        expect(items.map((item) => item.kind)).toEqual(['pending-queue']);
    });

    it('keeps discarded server pending rows authoritative over their provisional committed transcript row', () => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'm-user', localId: 'p1', createdAt: 20, text: 'materialized user' },
        ];
        const messagesById = Object.fromEntries(messages.map((m) => [m.id, m]));
        const discarded = [{
            ...buildPending({
                id: 'p1-server',
                localId: 'p1',
                createdAt: 10,
                source: 'server_pending',
            }),
            discardedAt: 30,
            discardedReason: 'manual' as const,
        }];

        const items = buildChatListItems({
            messageIdsOldestFirst: ['m-user'],
            messagesById,
            pendingMessages: [],
            discardedMessages: discarded,
        });

        expect(items.map((item) => item.kind)).toEqual(['pending-queue']);
        expect(items[0]?.kind === 'pending-queue' && items[0].discardedMessages.map((message) => message.id))
            .toEqual(['p1-server']);
    });
});

describe('repeated runtime failure rows (QA-SESSION-1109 D6)', () => {
    const failure = (id: string, seq: number, text = 'codex turn failed: Provider session failed', code = 'agent_session_error'): Message => ({
        kind: 'agent-text', id, localId: `${id}:runtime_issue`, createdAt: seq, seq, text, isThinking: false,
        meta: { source: 'runtime', runtimeIssueCode: code, runtimeIssueSource: 'agent_session_error' },
    } as AgentTextMessage);
    const visibleIds = (items: ReturnType<typeof buildChatListItems>) => items.flatMap((item) => item.kind === 'message' ? item.messageId : []);

    it.each(['full', 'cached', 'cached-append'] as const)('shows one row, the latest, for a run of identical failures (%s)', (path) => {
        const messages: Message[] = [
            { kind: 'user-text', id: 'ask', localId: null, createdAt: 1, seq: 1, text: 'hi' },
            ...Array.from({ length: 11 }, (_, index) => failure(`f${index + 1}`, index + 2)),
        ];
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        const ids = messages.map((message) => message.id);
        const input = { messageIdsOldestFirst: ids, messagesById, pendingMessages: [] };
        const initial = buildChatListItemsCached({ ...input, cache: null, messageIdsOldestFirst: ids.slice(0, 6) });
        const items = path === 'full' ? buildChatListItems(input)
            : buildChatListItemsCached({ ...input, cache: path === 'cached-append' ? initial.cache : null }).items;
        expect(visibleIds(items)).toEqual(['ask', 'f11']);
    });

    it('keeps failures that differ or are separated by another visible row', () => {
        const messages: Message[] = [
            failure('a1', 1), failure('a2', 2),
            { kind: 'user-text', id: 'ask', localId: null, createdAt: 3, seq: 3, text: 'retry' },
            failure('a3', 4), failure('b1', 5, 'codex turn failed: Provider stream failed', 'stream_error'),
        ];
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        expect(visibleIds(buildChatListItems({ messageIdsOldestFirst: messages.map((m) => m.id), messagesById, pendingMessages: [] })))
            .toEqual(['a2', 'ask', 'a3', 'b1']);
    });
});
