import { describe, expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { buildTranscriptTurnsCached } from '../turnGrouping/buildTranscriptTurns';
import { buildTranscriptTurnUnits } from '../turnGrouping/buildTranscriptTurnUnits';
import { projectPendingTranscriptItems } from './projectPendingTranscriptItems';

const blocked: PendingMessage = {
    id: 'retry', localId: 'retry-local', createdAt: 3, updatedAt: 4, text: 'Please continue',
    rawRecord: {}, source: 'server_pending', pendingDeliveryStatus: 'blocked',
};

describe('Pending presentation: one section docked at the tail', () => {
    it.each([false, true])('docks retry custody in the one tail section after its failure and preserves preceding turns (follow-up: %s)', (followUp) => {
        const messages: Message[] = [
            ...(followUp ? [
                { kind: 'user-text' as const, id: 'previous-user', localId: null, createdAt: 1, seq: 1, text: 'Previous question' },
                { kind: 'agent-text' as const, id: 'previous-answer', localId: null, createdAt: 2, seq: 2, text: 'Previous answer' },
            ] : []),
            { kind: 'user-text', id: 'failed-user', localId: 'retry-local', createdAt: 3, seq: 3, text: 'Please continue' },
            { kind: 'agent-text', id: 'failure', localId: null, createdAt: 4, seq: 4, text: 'Agent could not start' },
        ];
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        const input = { messageIdsOldestFirst: messages.map((message) => message.id), messagesById, pendingMessages: [blocked] };
        const cache = buildTranscriptTurnsCached({ ...input, cache: null, groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools' });
        const sourceItems = cache.turns.map((turn) => ({ kind: 'turn' as const, id: turn.id, turn }));
        const items = projectPendingTranscriptItems({ ...input, items: sourceItems });
        expect(items.map((item) => item.kind)).toEqual(followUp ? ['turn', 'turn', 'pending-queue'] : ['turn', 'pending-queue']);
        expect(items.at(-2)).toMatchObject({ kind: 'turn', id: sourceItems.at(-1)?.id, turn: { userMessageId: null, content: [{ kind: 'message', messageId: 'failure' }] } });
        expect(items.at(-1)).toMatchObject({ kind: 'pending-queue', id: 'pending-queue', pendingMessages: [blocked] });
        if (followUp) expect(items[0]).toBe(sourceItems[0]);

        // Both transcript hosts decompose these projected turns through this real builder.
        const rows = buildTranscriptTurnUnits({ items, getMessageById: (id) => messagesById[id] ?? null, collapsedPreviewCount: 0, isGroupExpanded: () => false });
        expect(rows.map((row) => row.kind === 'message' ? row.messageId : row.kind)).toEqual(
            followUp ? ['previous-user', 'previous-answer', 'failure', 'pending-queue'] : ['failure', 'pending-queue'],
        );

        const delivering = projectPendingTranscriptItems({ ...input, items: sourceItems, pendingMessages: [{ ...blocked, pendingDeliveryStatus: 'server_delivering' }] });
        expect(delivering).toEqual(sourceItems);
    });

    it('holds every pending message in one section even when several retries were committed between failures', () => {
        const second: PendingMessage = { ...blocked, id: 'retry-2', localId: 'retry-2-local', createdAt: 7, updatedAt: 8 };
        const queued: PendingMessage = { id: 'next', localId: 'next-local', createdAt: 9, updatedAt: 9, text: 'And then this',
            rawRecord: {}, source: 'server_pending' };
        const messages = [
            { kind: 'user-text', id: 'u1', localId: 'retry-local', createdAt: 3, seq: 1, text: 'Please continue' },
            { kind: 'agent-text', id: 'f1', localId: null, createdAt: 4, seq: 2, text: 'Usage limit reached' },
            { kind: 'user-text', id: 'u2', localId: 'retry-2-local', createdAt: 7, seq: 3, text: 'Please continue' },
            { kind: 'agent-text', id: 'f2', localId: null, createdAt: 8, seq: 4, text: 'Provider session failed' },
        ] satisfies Message[];
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        const items = projectPendingTranscriptItems({
            items: messages.map((message) => ({ kind: 'message' as const, id: `msg:${message.id}`, messageId: message.id, createdAt: message.createdAt, seq: message.seq })),
            messageIdsOldestFirst: messages.map((message) => message.id), messagesById, pendingMessages: [blocked, second, queued],
        });
        expect(items.map((item) => item.kind === 'message' ? item.messageId : item.kind)).toEqual(['f1', 'f2', 'pending-queue']);
        expect(items.at(-1)).toMatchObject({ kind: 'pending-queue', pendingMessages: [blocked, second, queued] });
    });

    it('keeps the answer in Pending while its card is absent, its content is unavailable, or the agent refused it', () => {
        const kept: PendingMessage = { id: 'kept', localId: 'kept', createdAt: 5, updatedAt: 5, text: '', rawRecord: null, source: 'server_pending',
            pendingRequestedAction: { v: 3, kind: 'respond_to_agent' }, pendingNativeAnswer: { id: 'question', approved: false, decision: 'denied' } };
        const { pendingNativeAnswer: _answer, ...unopened } = kept;
        const project = (pendingMessages: PendingMessage[], discardedMessages: Parameters<typeof projectPendingTranscriptItems>[0]['discardedMessages'] = []) =>
            projectPendingTranscriptItems({ items: [], messageIdsOldestFirst: [], messagesById: {}, pendingMessages, discardedMessages });
        expect(project([kept])).toMatchObject([{ kind: 'pending-queue', pendingMessages: [kept] }]);
        expect(project([kept, blocked])).toMatchObject([{ kind: 'pending-queue', pendingMessages: [kept, blocked] }]);
        expect(project([unopened])).toMatchObject([{ kind: 'pending-queue', pendingMessages: [unopened] }]);
        const refused = { ...kept, discardedAt: 6, discardedReason: 'question_answer_mismatch' as const };
        expect(project([], [refused])).toMatchObject([{ kind: 'pending-queue', discardedMessages: [refused] }]);
    });

    it('draws no waiting row for a person who wrote to a helper, only for what the helper reports', () => {
        const update = (id: string, original: object, event: object): PendingMessage => ({ id, localId: id, createdAt: 5, updatedAt: 5, text: 'for the Agent',
            source: 'server_pending', rawRecord: { meta: { happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' } } },
            pendingHostFollowInput: SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake', original: { sourceSessionId: 'page', ...original }, event }) });
        const wrote = update('wrote', { sourceMessage: { localId: 'words', seq: 3 } }, { kind: 'person_wrote' });
        const finished = update('finished', { sourceTurn: { id: 'turn', status: 'completed' } }, { kind: 'finished' });
        const project = (pendingMessages: PendingMessage[]) =>
            projectPendingTranscriptItems({ items: [], messageIdsOldestFirst: [], messagesById: {}, pendingMessages });
        expect(project([wrote])).toEqual([]);
        expect(project([wrote, finished])).toMatchObject([{ kind: 'pending-queue', pendingMessages: [finished] }]);
        const held = { ...wrote, pendingDeliveryStatus: 'blocked' as const };
        expect(project([held])).toMatchObject([{ kind: 'pending-queue', pendingMessages: [held] }]);
    });

    it('docks discarded recovery controls in the tail section without an empty turn or duplicate tail', () => {
        const message: Message = { kind: 'user-text', id: 'user', localId: 'retry-local', createdAt: 3, seq: 1, text: 'Please continue' };
        const discarded = { ...blocked, discardedAt: 5, discardedReason: 'manual' as const };
        const items = projectPendingTranscriptItems({
            items: [{ kind: 'turn', id: 'turn:user', turn: { id: 'turn:user', userMessageId: 'user', content: [] } }],
            messageIdsOldestFirst: ['user'], messagesById: { user: message }, pendingMessages: [], discardedMessages: [discarded],
        });
        expect(items).toMatchObject([{ kind: 'pending-queue', pendingMessages: [], discardedMessages: [discarded] }]);
    });

    it('yields a non-durable discarded twin to its committed message through the canonical crossover', () => {
        const message: Message = { kind: 'user-text', id: 'user', localId: 'retry-local', createdAt: 3, seq: 1, text: 'Please continue' };
        const committed = { kind: 'message' as const, id: 'msg:user', messageId: 'user', createdAt: 3, seq: 1 };
        const items = projectPendingTranscriptItems({ items: [committed], messageIdsOldestFirst: ['user'],
            messagesById: { user: message }, pendingMessages: [],
            discardedMessages: [{ ...blocked, source: 'local_outbound', discardedAt: 5, discardedReason: 'manual' }],
        });
        expect(items).toEqual([committed]);
    });

    it('keeps one place for a question whose row carries no permission, as for somebody the Session is shared with', () => {
        const row: Message = { kind: 'tool-call', id: 'ask', localId: null, createdAt: 3, children: [],
            tool: { id: 'ask-1', name: 'AskUserQuestion', state: 'running', input: {}, createdAt: 3, startedAt: 3, completedAt: null, description: null } };
        const request = (id: string) => ({ id, tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: {}, createdAt: 3 });
        const committed = { kind: 'message' as const, id: 'msg:ask', messageId: 'ask', createdAt: 3, seq: 1 };
        const project = (message: Message, pendingMessages: PendingMessage[] = [],
            discardedMessages: Parameters<typeof projectPendingTranscriptItems>[0]['discardedMessages'] = []) => projectPendingTranscriptItems({
            items: [committed], messageIdsOldestFirst: ['ask'], messagesById: { ask: message }, pendingMessages, discardedMessages,
            pendingUserActionRequests: [request('ask-1'), request('ask-2')],
        });
        expect(project(row).map(item => item.id)).toEqual(['msg:ask', 'pending-user-action:ask-2']);
        const kept: PendingMessage = {
            id: 'kept', localId: 'kept', createdAt: 4, updatedAt: 4, text: '', rawRecord: null, source: 'server_pending',
            pendingRequestedAction: { v: 3, kind: 'respond_to_agent' },
            pendingNativeAnswer: { id: 'ask-1', approved: true, requestCreatedAt: 3 },
        };
        expect(project(row, [kept]).map(item => item.id)).toEqual(['msg:ask', 'pending-user-action:ask-2']);
        // Taking a given question back answers nothing: no row while it waits, and its own row when it came too late.
        const takenBack: PendingMessage = { ...kept, id: 'taken-back', localId: 'taken-back',
            pendingNativeAnswer: { id: 'elsewhere', turnId: 'turn', requestCreatedAt: 3, disposition: 'take_back', handoverLocalId: 'given' } };
        expect(project(row, [takenBack]).map(item => item.id)).toEqual(['msg:ask', 'pending-user-action:ask-2']);
        const late = { ...takenBack, pendingNativeAnswer: { ...takenBack.pendingNativeAnswer!, id: 'ask-1' },
            discardedAt: 6, discardedReason: 'permission_request_not_found' as const };
        expect(project(row, [], [late])).toContainEqual(expect.objectContaining({ kind: 'pending-queue', discardedMessages: [late] }));
        // The computer lost the process that asked: the ended row can't be answered, the waiting request can.
        expect(project({ ...row, tool: { ...row.tool, state: 'error' } }).map(item => item.id))
            .toEqual(['msg:ask', 'pending-user-action:ask-1', 'pending-user-action:ask-2']);
    });
});
