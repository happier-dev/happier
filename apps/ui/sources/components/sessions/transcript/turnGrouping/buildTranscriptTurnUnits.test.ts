import { describe, expect, it } from 'vitest';

import type { AgentTextMessage, Message, ToolCallMessage, UserTextMessage } from "@happier-dev/session-core/messages";
import type { ChatListItem } from '@/components/sessions/chatListItems';

import { buildTranscriptTurnsCached } from './buildTranscriptTurns';
import type { TranscriptTurnUnitListItem, TranscriptTurnUnitSourceItem } from './buildTranscriptTurnUnits';
import { buildTranscriptTurnUnits } from './buildTranscriptTurnUnits';
import { projectTranscriptPlanSteps, toolMessageAwaitsApproval } from '../planSteps/transcriptPlanSteps';
import { resolveTranscriptViewportAnchorIndex } from '../viewport/entryRestore/transcriptViewportAnchorResolution';

function userMessage(id: string, createdAt: number, seq?: number): UserTextMessage {
    return {
        kind: 'user-text',
        id,
        localId: null,
        createdAt,
        ...(seq != null ? { seq } : {}),
        text: `user:${id}`,
    };
}

function agentMessage(id: string, createdAt: number, seq?: number): AgentTextMessage {
    return {
        kind: 'agent-text',
        id,
        localId: null,
        createdAt,
        ...(seq != null ? { seq } : {}),
        text: `agent:${id}`,
    };
}

function toolMessage(id: string, createdAt: number, seq?: number): ToolCallMessage {
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt,
        ...(seq != null ? { seq } : {}),
        tool: {
            id: `call:${id}`,
            name: 'tool',
            state: 'completed',
            input: {},
            createdAt,
            startedAt: createdAt,
            completedAt: createdAt + 1,
            description: null,
            result: {},
        },
        children: [],
    };
}

function indexMessages(messages: readonly Message[]): Record<string, Message> {
    return Object.fromEntries(messages.map((m) => [m.id, m]));
}

function lookupIn(messagesById: Readonly<Record<string, Message>>): (messageId: string) => Message | null {
    return (messageId) => messagesById[messageId] ?? null;
}

function turnItem(turn: Readonly<{
    id: string;
    userMessageId: string | null;
    content: ReadonlyArray<
        | { kind: 'message'; messageId: string }
        | { kind: 'tool_calls'; id: string; toolMessageIds: string[] }
    >;
}>): TranscriptTurnUnitSourceItem {
    return {
        kind: 'turn',
        id: turn.id,
        turn: {
            id: turn.id,
            userMessageId: turn.userMessageId,
            content: turn.content.map((content) => content.kind === 'tool_calls' ? { ...content } : content),
        },
    };
}

function expandedAlways(): boolean {
    return true;
}

function collapsedAlways(): boolean {
    return false;
}

describe('Hidden tool calls', () => {
    it('keeps actionable requests and reveals grouped steps for only the selected turn', () => {
        const approval = toolMessage('approval', 3, 3);
        approval.tool.permission = { id: 'permission-1', status: 'pending' };
        const messages = [
            userMessage('first', 1, 1),
            toolMessage('read', 2, 2),
            approval,
            agentMessage('answer', 4, 4),
            userMessage('second', 5, 5),
            toolMessage('search', 6, 6),
        ];
        const messagesById = indexMessages(messages);
        const { turns } = buildTranscriptTurnsCached({
            cache: null,
            messageIdsOldestFirst: messages.map(({ id }) => id),
            messagesById,
            groupToolCalls: true,
            toolCallsGroupStrategy: 'consecutive_tools',
        });
        const input = {
            items: turns.map((turn) => ({ kind: 'turn' as const, id: turn.id, turn })),
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 0,
            toolCalls: 'hidden' as const,
        };
        expect(buildTranscriptTurnUnits(input).map(({ id }) => id)).toEqual([
            'msg:first', 'msg:approval', 'msg:answer', 'msg:second',
        ]);
        const disclosedInput = {
            ...input,
            shownToolStepsTurnIds: new Set([turns[0]!.id]),
        };
        const disclosed = buildTranscriptTurnUnits(disclosedInput);
        expect(disclosed.filter((row) => row.kind === 'tool-group-header').map((row) => row.toolMessageIds))
            .toEqual([['read']]);
        expect(disclosed.some(({ id }) => id === 'msg:approval')).toBe(true);
    });

    it("offers a turn's hidden steps on its last answer, and on the person's message only without an answer", () => {
        const messages: Message[] = [
            userMessage('question', 1, 1),
            toolMessage('read', 2, 2),
            agentMessage('answer', 3, 3),
            toolMessage('search', 4, 4),
            { ...agentMessage('thought', 5, 5), isThinking: true },
        ];
        const messagesById: Record<string, Message> = {};
        let cache: Parameters<typeof buildTranscriptTurnsCached>[0]['cache'] = null;
        const ids: string[] = [];
        // One message arrives at a time, as in a running turn, against the same retained turns.
        const offeredAfter = (message: Message) => {
            messagesById[message.id] = message;
            ids.push(message.id);
            cache = buildTranscriptTurnsCached({ cache, messageIdsOldestFirst: [...ids], messagesById: { ...messagesById },
                groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools' });
            return buildTranscriptTurnUnits({
                items: cache.turns.map((turn) => ({ kind: 'turn' as const, id: turn.id, turn })),
                getMessageById: lookupIn(messagesById), isGroupExpanded: collapsedAlways, collapsedPreviewCount: 0, toolCalls: 'hidden',
            }).flatMap((row) => row.kind === 'message' && row.toolStepsTurnId ? [row.messageId] : []);
        };
        expect(messages.map(offeredAfter)).toEqual([[], ['question'], ['answer'], ['answer'], ['answer']]);
        expect(offeredAfter(agentMessage('conclusion', 6, 6))).toEqual(['conclusion']);
    });
});

describe('buildTranscriptTurnUnits', () => {
    it('keeps a workflow invocation and its reply together for row-local quiet-turn disclosure', () => {
        const user = { ...userMessage('habit', 1, 1), meta: { happierProvenanceV1: {
            v: 2, kind: 'workflow_invocation', runId: 'daily', invocationRecordId: 'summary',
        } } } satisfies Message;
        const messagesById = indexMessages([user, toolMessage('habit-tool', 2, 2), agentMessage('reply', 3, 3)]);
        const item = turnItem({ id: 'turn:habit', userMessageId: 'habit', content: [
            { kind: 'tool_calls', id: 'habit-tools', toolMessageIds: ['habit-tool'] },
            { kind: 'message', messageId: 'reply' },
        ] });
        const result = buildTranscriptTurnUnits({ items: [item], getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways, collapsedPreviewCount: 2, quietWorkflowTurnIds: new Set(['turn:habit']) });
        expect(result).toEqual([item]);
        expect(resolveTranscriptViewportAnchorIndex({ items: result,
            anchor: { itemId: 'msg:reply', messageId: 'reply', seq: 3 } })).toBe(0);
        expect(resolveTranscriptViewportAnchorIndex({ items: result,
            anchor: { itemId: 'msg:habit-tool', messageId: 'habit-tool', seq: 2 } })).toBe(0);

        const hidden = buildTranscriptTurnUnits({
            items: [item], getMessageById: lookupIn(messagesById), isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 0, quietWorkflowTurnIds: new Set(['turn:habit']), toolCalls: 'hidden',
        });
        if (item.kind !== 'turn') throw new Error('Expected a transcript turn');
        expect(hidden).toEqual([{
            ...item, turn: { ...item.turn, content: [{ kind: 'message', messageId: 'reply' }] },
            toolStepsMessageId: 'reply',
        }]);
    });

    it('keeps pending user actions outside folded turns in chronological order', () => {
        const messagesById = indexMessages([userMessage('habit', 100), agentMessage('reply', 200), userMessage('next', 300)]);
        const request = (id: string, createdAt: number): ChatListItem => ({ kind: 'pending-user-action', id,
            request: { id, tool: 'AskUserQuestion', kind: 'user_action', arguments: { question: 'Continue?' }, createdAt }, createdAt });
        const result = buildTranscriptTurnUnits({ items: [
            turnItem({ id: 'turn:habit', userMessageId: 'habit', content: [{ kind: 'message', messageId: 'reply' }] }),
            { kind: 'message', id: 'msg:next', messageId: 'next', createdAt: 300, seq: null }, request('early', 50), request('during', 150),
        ], getMessageById: lookupIn(messagesById), isGroupExpanded: expandedAlways, collapsedPreviewCount: 0,
            quietWorkflowTurnIds: new Set(['turn:habit']) });
        expect(result.map((item) => item.id)).toEqual(['early', 'turn:habit', 'during', 'msg:next']);
    });

    it('preserves tool row identities when filling a history gap splits their group', () => {
        const chronological: Message[] = [toolMessage('old-question', 1), agentMessage('gap-text', 2), toolMessage('recent-1', 3), toolMessage('recent-2', 4)];
        const messagesById = indexMessages(chronological);
        const build = (cache: Parameters<typeof buildTranscriptTurnsCached>[0]['cache'], ids: string[]) => buildTranscriptTurnsCached({
            cache, messageIdsOldestFirst: ids, messagesById,
            groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools',
        });
        const before = build(null, ['old-question', 'recent-1', 'recent-2']);
        const after = build(before, chronological.map((message) => message.id));
        const units = (turns: typeof before.turns) => buildTranscriptTurnUnits({
            items: turns.map((turn) => ({ kind: 'turn' as const, id: turn.id, turn })),
            getMessageById: lookupIn(messagesById), isGroupExpanded: expandedAlways, collapsedPreviewCount: 2,
        });
        const beforeTools = units(before.turns).filter((item) => item.kind === 'tool-group-tool');
        const afterTools = units(after.turns).filter((item) => item.kind === 'tool-group-tool');
        expect(afterTools.map((item) => item.id)).toEqual(beforeTools.map((item) => item.id));
        expect(new Set(units(after.turns).map((item) => item.id)).size).toBe(units(after.turns).length);
        const afterRows = units(after.turns);
        const restoredIndex = resolveTranscriptViewportAnchorIndex({
            anchor: { itemId: 'toolCalls:turn:old-question:old-question#tool:recent-2', messageId: 'recent-2', seq: null },
            items: afterRows,
        });
        expect(restoredIndex).not.toBeNull();
        expect(restoredIndex === null ? null : afterRows[restoredIndex]).toMatchObject({ kind: 'tool-group-tool', toolMessageId: 'recent-2' });
    });

    it('passes non-turn, non-group items through unchanged by reference', () => {
        const forkDivider: ChatListItem = {
            kind: 'fork-divider',
            id: 'fork:p:c',
            parentSessionId: 'p',
            childSessionId: 'c',
            parentCutoffSeqInclusive: 7,
        };
        const pendingQueue: ChatListItem = {
            kind: 'pending-queue',
            id: 'pending-queue',
            pendingMessages: [],
            discardedMessages: [],
        };
        const messageItem: ChatListItem = {
            kind: 'message',
            id: 'msg:m1',
            messageId: 'm1',
            createdAt: 5,
            seq: 3,
        };

        const result = buildTranscriptTurnUnits({
            items: [forkDivider, messageItem, pendingQueue],
            getMessageById: () => null,
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        expect(result).toHaveLength(3);
        expect(result[0]).toBe(forkDivider);
        expect(result[1]).toBe(messageItem);
        expect(result[2]).toBe(pendingQueue);
    });

    it('decomposes a mixed turn into user message, agent message, and group units in order', () => {
        const messagesById = indexMessages([
            userMessage('u1', 1, 10),
            agentMessage('a1', 2, 11),
            toolMessage('t1', 3, 12),
            toolMessage('t2', 4, 13),
        ]);

        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:u1',
                userMessageId: 'u1',
                content: [
                    { kind: 'message', messageId: 'a1' },
                    { kind: 'tool_calls', id: 'toolCalls:turn:u1:t1', toolMessageIds: ['t1', 't2'] },
                ],
            })],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        expect(result.map((item) => item.kind)).toEqual([
            'message',
            'message',
            'tool-group-header',
            'tool-group-tool',
            'tool-group-tool',
            'tool-group-footer',
        ]);
        expect(result.map((item) => item.id)).toEqual([
            'msg:u1',
            'msg:a1',
            'toolCalls:turn:u1:t1#header',
            'msg:t1',
            'msg:t2',
            'toolCalls:turn:u1:t1#footer',
        ]);
    });

    it('places a synthetic user-action row inside its chronological turn position', () => {
        const messagesById = indexMessages([
            userMessage('u1', 100, 10),
            agentMessage('intent', 200, 11),
            toolMessage('use-tool', 300, 12),
            agentMessage('final', 500, 13),
        ]);
        const pendingUserAction: ChatListItem = {
            kind: 'pending-user-action',
            id: 'pending-user-action:request-1',
            request: {
                id: 'request-1',
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: { question: 'Continue?' },
                createdAt: 400,
            },
            createdAt: 400,
        };

        const result = buildTranscriptTurnUnits({
            items: [
                turnItem({
                    id: 'turn:u1',
                    userMessageId: 'u1',
                    content: [
                        { kind: 'message', messageId: 'intent' },
                        { kind: 'tool_calls', id: 'toolCalls:turn:u1:use-tool', toolMessageIds: ['use-tool'] },
                        { kind: 'message', messageId: 'final' },
                    ],
                }),
                pendingUserAction,
            ],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 0,
        });

        expect(result.map((item) => item.id)).toEqual([
            'msg:u1',
            'msg:intent',
            'toolCalls:turn:u1:use-tool#header',
            'msg:use-tool',
            'toolCalls:turn:u1:use-tool#footer',
            'pending-user-action:request-1',
            'msg:final',
        ]);
    });

    it('places a synthetic user-action row between later tool units in one group', () => {
        const messagesById = indexMessages([
            userMessage('u1', 100, 10),
            toolMessage('first-tool', 200, 11),
            toolMessage('second-tool', 400, 12),
            agentMessage('final', 500, 13),
        ]);
        const pendingUserAction: ChatListItem = {
            kind: 'pending-user-action',
            id: 'pending-user-action:request-1',
            request: {
                id: 'request-1',
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: { question: 'Continue?' },
                createdAt: 300,
            },
            createdAt: 300,
        };

        const result = buildTranscriptTurnUnits({
            items: [
                turnItem({
                    id: 'turn:u1',
                    userMessageId: 'u1',
                    content: [
                        {
                            kind: 'tool_calls',
                            id: 'toolCalls:turn:u1:first-tool',
                            toolMessageIds: ['first-tool', 'second-tool'],
                        },
                        { kind: 'message', messageId: 'final' },
                    ],
                }),
                pendingUserAction,
            ],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 0,
        });

        expect(result.map((item) => item.id)).toEqual([
            'msg:u1',
            'toolCalls:turn:u1:first-tool#header',
            'msg:first-tool',
            'pending-user-action:request-1',
            'msg:second-tool',
            'toolCalls:turn:u1:first-tool#footer',
            'msg:final',
        ]);
    });

    it('builds message items exactly like the splitter: msg ids, createdAt/seq normalization, 0/null fallbacks', () => {
        const messagesById = indexMessages([
            userMessage('u1', 9, 4.9),
            agentMessage('a1', 12),
        ]);

        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:u1',
                userMessageId: 'u1',
                content: [
                    { kind: 'message', messageId: 'a1' },
                    { kind: 'message', messageId: 'missing' },
                ],
            })],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 0,
        });

        expect(result).toEqual([
            { kind: 'message', id: 'msg:u1', messageId: 'u1', createdAt: 9, seq: 4 },
            { kind: 'message', id: 'msg:a1', messageId: 'a1', createdAt: 12, seq: null },
            { kind: 'message', id: 'msg:missing', messageId: 'missing', createdAt: 0, seq: null },
        ]);
    });

    it('applies fork metadata to message items via metadataByMessageId', () => {
        const messagesById = indexMessages([userMessage('u1', 1, 1)]);

        const result = buildTranscriptTurnUnits({
            items: [turnItem({ id: 'turn:u1', userMessageId: 'u1', content: [] })],
            getMessageById: lookupIn(messagesById),
            metadataByMessageId: {
                u1: { originSessionId: 'parent-session', isReadOnlyContext: true },
            },
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 0,
        });

        expect(result).toEqual([
            {
                kind: 'message',
                id: 'msg:u1',
                messageId: 'u1',
                createdAt: 1,
                seq: 1,
                originSessionId: 'parent-session',
                isReadOnlyContext: true,
            },
        ]);
    });

    it('emits header, all tool units in order, and footer for an expanded group', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 3, 30),
            toolMessage('t2', 4, 31.7),
            toolMessage('t3', 5),
        ]);
        const groupId = 'toolCalls:turn:x:t1';

        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: groupId, toolMessageIds: ['t1', 't2', 't3'] }],
            })],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 1,
        });

        expect(result).toEqual([
            {
                kind: 'tool-group-header',
                id: `${groupId}#header`,
                groupId,
                toolMessageIds: ['t1', 't2', 't3'],
                expanded: true,
                hiddenCount: 0,
                createdAt: 3,
            },
            {
                kind: 'tool-group-tool',
                id: `msg:t1`,
                groupId,
                toolMessageId: 't1',
                toolMessageIds: ['t1', 't2', 't3'],
                expanded: true,
                createdAt: 3,
                seq: 30,
            },
            {
                kind: 'tool-group-tool',
                id: `msg:t2`,
                groupId,
                toolMessageId: 't2',
                toolMessageIds: ['t1', 't2', 't3'],
                expanded: true,
                createdAt: 4,
                seq: 31,
            },
            {
                kind: 'tool-group-tool',
                id: `msg:t3`,
                groupId,
                toolMessageId: 't3',
                toolMessageIds: ['t1', 't2', 't3'],
                expanded: true,
                createdAt: 5,
                seq: null,
            },
            {
                kind: 'tool-group-footer',
                hasVisibleTools: true,
                id: `${groupId}#footer`,
                groupId,
                toolMessageIds: ['t1', 't2', 't3'],
                expanded: true,
                createdAt: 3,
            },
        ]);
    });

    it('emits the last-K preview tail before the hidden remainder reveal for a collapsed group', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 1, 1),
            toolMessage('t2', 2, 2),
            toolMessage('t3', 3, 3),
            toolMessage('t4', 4, 4),
        ]);
        const groupId = 'toolCalls:turn:x:t1';

        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: groupId, toolMessageIds: ['t1', 't2', 't3', 't4'] }],
            })],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 2,
        });

        expect(result.map((item) => item.id)).toEqual([
            `${groupId}#header`,
            `msg:t3`,
            `msg:t4`,
            `${groupId}#expand`,
            `${groupId}#footer`,
        ]);
        expect(result[0]).toMatchObject({ kind: 'tool-group-header', expanded: false, hiddenCount: 2 });
        expect(result[3]).toMatchObject({
            kind: 'tool-group-expand',
            groupId,
            toolMessageIds: ['t1', 't2', 't3', 't4'],
            hiddenCount: 2,
            createdAt: 1,
        });
        expect(result[1]).toMatchObject({ kind: 'tool-group-tool', toolMessageId: 't3', expanded: false, createdAt: 3, seq: 3 });
        expect(result[2]).toMatchObject({ kind: 'tool-group-tool', toolMessageId: 't4', expanded: false, createdAt: 4, seq: 4 });
        expect(result[4]).toMatchObject({ kind: 'tool-group-footer', expanded: false, hasVisibleTools: true });
    });

    it('closes a header-only collapsed group with a bodiless footer when collapsedPreviewCount <= 0 and truncates fractional counts', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 1, 1),
            toolMessage('t2', 2, 2),
            toolMessage('t3', 3, 3),
        ]);
        const groupId = 'toolCalls:turn:x:t1';
        const items = [turnItem({
            id: 'turn:x',
            userMessageId: null,
            content: [{ kind: 'tool_calls', id: groupId, toolMessageIds: ['t1', 't2', 't3'] }],
        })];

        const noTail = buildTranscriptTurnUnits({
            items,
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 0,
        });
        // The footer owns the card's bottom cap and the gap to the next message (owner 11-11, item 10).
        expect(noTail.map((item) => item.kind)).toEqual(['tool-group-header', 'tool-group-footer']);
        expect(noTail[0]).toMatchObject({ hiddenCount: 3 });
        expect(noTail[1]).toMatchObject({ id: `${groupId}#footer`, hasVisibleTools: false });

        const negative = buildTranscriptTurnUnits({
            items,
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: -4,
        });
        expect(negative.map((item) => item.kind)).toEqual(['tool-group-header', 'tool-group-footer']);

        const fractional = buildTranscriptTurnUnits({
            items,
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 1.9,
        });
        expect(fractional.flatMap((item) => item.kind === 'tool-group-tool' ? [item.toolMessageId] : [])).toEqual(['t3']);
        expect(fractional[0]).toMatchObject({ hiddenCount: 2 });
    });

    it('emits all tools as tail with no expand unit when collapsedPreviewCount exceeds the group size', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 1, 1),
            toolMessage('t2', 2, 2),
        ]);
        const groupId = 'toolCalls:turn:x:t1';

        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: groupId, toolMessageIds: ['t1', 't2'] }],
            })],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 5,
        });

        expect(result.map((item) => item.id)).toEqual([
            `${groupId}#header`,
            `msg:t1`,
            `msg:t2`,
            `${groupId}#footer`,
        ]);
        expect(result[0]).toMatchObject({ kind: 'tool-group-header', expanded: false, hiddenCount: 0 });
        expect(result.some((item) => item.kind === 'tool-group-expand')).toBe(false);
    });

    it('emits nothing for a group with empty toolMessageIds', () => {
        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: 'toolCalls:turn:x:', toolMessageIds: [] }],
            })],
            getMessageById: () => null,
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        expect(result).toEqual([]);
    });

    it('keeps two tool_calls contents in one turn as two separate header..footer spans (R5)', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 1, 1),
            agentMessage('a1', 2, 2),
            toolMessage('t2', 3, 3),
        ]);

        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [
                    { kind: 'tool_calls', id: 'toolCalls:turn:x:t1', toolMessageIds: ['t1'] },
                    { kind: 'message', messageId: 'a1' },
                    { kind: 'tool_calls', id: 'toolCalls:turn:x:t2', toolMessageIds: ['t2'] },
                ],
            })],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        expect(result.map((item) => item.id)).toEqual([
            'toolCalls:turn:x:t1#header',
            'msg:t1',
            'toolCalls:turn:x:t1#footer',
            'msg:a1',
            'toolCalls:turn:x:t2#header',
            'msg:t2',
            'toolCalls:turn:x:t2#footer',
        ]);
    });

    it('decomposes a linear tool-calls-group item and carries its fork metadata onto all units', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 1, 1),
            toolMessage('t2', 2, 2),
        ]);
        const groupItem: ChatListItem = {
            kind: 'tool-calls-group',
            id: 'toolCalls:linear:t1',
            toolMessageIds: ['t1', 't2'],
            createdAt: 1,
            originSessionId: 'origin-session',
            isReadOnlyContext: true,
        };

        const result = buildTranscriptTurnUnits({
            items: [groupItem],
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        expect(result.map((item) => item.kind)).toEqual([
            'tool-group-header',
            'tool-group-tool',
            'tool-group-tool',
            'tool-group-footer',
        ]);
        for (const unit of result) {
            expect(unit).toMatchObject({
                groupId: 'toolCalls:linear:t1',
                originSessionId: 'origin-session',
                isReadOnlyContext: true,
            });
        }
    });

    it('prefers per-message metadata for linear-group tool units, falling back to the group item metadata', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 1, 1),
            toolMessage('t2', 2, 2),
        ]);
        const groupItem: ChatListItem = {
            kind: 'tool-calls-group',
            id: 'toolCalls:linear:t1',
            toolMessageIds: ['t1', 't2'],
            createdAt: 1,
            originSessionId: 'group-origin',
            isReadOnlyContext: false,
        };

        const result = buildTranscriptTurnUnits({
            items: [groupItem],
            getMessageById: lookupIn(messagesById),
            metadataByMessageId: {
                t1: { originSessionId: 'per-message-origin', isReadOnlyContext: true },
            },
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        const toolUnits = result.filter((item) => item.kind === 'tool-group-tool');
        expect(toolUnits[0]).toMatchObject({
            toolMessageId: 't1',
            originSessionId: 'per-message-origin',
            isReadOnlyContext: true,
        });
        expect(toolUnits[1]).toMatchObject({
            toolMessageId: 't2',
            originSessionId: 'group-origin',
            isReadOnlyContext: false,
        });
        expect(result[0]).toMatchObject({ kind: 'tool-group-header', originSessionId: 'group-origin', isReadOnlyContext: false });
    });

    it('derives turn-group header/expand/footer metadata from the FIRST tool message and tool units from their own message', () => {
        const messagesById = indexMessages([
            toolMessage('t1', 1, 1),
            toolMessage('t2', 2, 2),
            toolMessage('t3', 3, 3),
        ]);
        const groupId = 'toolCalls:turn:x:t1';

        const result = buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: groupId, toolMessageIds: ['t1', 't2', 't3'] }],
            })],
            getMessageById: lookupIn(messagesById),
            metadataByMessageId: {
                t1: { originSessionId: 'first-tool-origin', isReadOnlyContext: true },
                t3: { originSessionId: 'third-tool-origin', isReadOnlyContext: false },
            },
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 1,
        });

        expect(result.map((item) => item.kind)).toEqual([
            'tool-group-header',
            'tool-group-tool',
            'tool-group-expand',
            'tool-group-footer',
        ]);
        expect(result[0]).toMatchObject({ originSessionId: 'first-tool-origin', isReadOnlyContext: true });
        expect(result[2]).toMatchObject({ originSessionId: 'first-tool-origin', isReadOnlyContext: true });
        // Tail tool t3 uses its OWN metadata.
        expect(result[1]).toMatchObject({ toolMessageId: 't3', originSessionId: 'third-tool-origin', isReadOnlyContext: false });
        expect(result[3]).toMatchObject({ originSessionId: 'first-tool-origin', isReadOnlyContext: true });
    });

    it('keeps all previously-emitted unit ids unchanged when a tool is appended to an expanded group (streaming growth)', () => {
        const grow = (toolIds: string[]): TranscriptTurnUnitListItem[] => buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: 'toolCalls:turn:x:t1', toolMessageIds: toolIds }],
            })],
            getMessageById: lookupIn(indexMessages(toolIds.map((id, index) => toolMessage(id, index + 1, index + 1)))),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        const before = grow(['t1', 't2']);
        const after = grow(['t1', 't2', 't3']);

        const beforeIds = before.map((item) => item.id);
        const afterIds = after.map((item) => item.id);
        // Every previously-emitted id survives.
        for (const id of beforeIds) {
            expect(afterIds).toContain(id);
        }
        // The single new row is the new tool, inserted before the footer.
        expect(afterIds).toEqual([
            'toolCalls:turn:x:t1#header',
            'msg:t1',
            'msg:t2',
            'msg:t3',
            'toolCalls:turn:x:t1#footer',
        ]);
    });

    it('slides the preview tail on collapsed append: surviving tail ids and the expand id stay identical, only hiddenCount changes', () => {
        const grow = (toolIds: string[]): TranscriptTurnUnitListItem[] => buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: 'toolCalls:turn:x:t1', toolMessageIds: toolIds }],
            })],
            getMessageById: lookupIn(indexMessages(toolIds.map((id, index) => toolMessage(id, index + 1, index + 1)))),
            isGroupExpanded: collapsedAlways,
            collapsedPreviewCount: 2,
        });

        const before = grow(['t1', 't2', 't3', 't4']);
        const after = grow(['t1', 't2', 't3', 't4', 't5']);

        expect(before.map((item) => item.id)).toEqual([
            'toolCalls:turn:x:t1#header',
            'msg:t3',
            'msg:t4',
            'toolCalls:turn:x:t1#expand',
            'toolCalls:turn:x:t1#footer',
        ]);
        expect(after.map((item) => item.id)).toEqual([
            'toolCalls:turn:x:t1#header',
            'msg:t4',
            'msg:t5',
            'toolCalls:turn:x:t1#expand',
            'toolCalls:turn:x:t1#footer',
        ]);
        // The surviving tail row keeps the exact same id in both builds.
        expect(before.map((item) => item.id)).toContain('msg:t4');
        expect(after.map((item) => item.id)).toContain('msg:t4');
        const expandBefore = before.find((item) => item.kind === 'tool-group-expand');
        const expandAfter = after.find((item) => item.kind === 'tool-group-expand');
        expect(expandBefore?.id).toBe(expandAfter?.id);
        expect(expandBefore).toMatchObject({ hiddenCount: 2 });
        expect(expandAfter).toMatchObject({ hiddenCount: 3 });
    });

    it('keeps the id of a tool row that exists in both collapsed and expanded states across a toggle', () => {
        const build = (expanded: boolean): TranscriptTurnUnitListItem[] => buildTranscriptTurnUnits({
            items: [turnItem({
                id: 'turn:x',
                userMessageId: null,
                content: [{ kind: 'tool_calls', id: 'toolCalls:turn:x:t1', toolMessageIds: ['t1', 't2', 't3'] }],
            })],
            getMessageById: lookupIn(indexMessages([
                toolMessage('t1', 1, 1),
                toolMessage('t2', 2, 2),
                toolMessage('t3', 3, 3),
            ])),
            isGroupExpanded: () => expanded,
            collapsedPreviewCount: 1,
        });

        const collapsed = build(false);
        const expanded = build(true);

        const collapsedToolIds = collapsed.flatMap((item) => item.kind === 'tool-group-tool' ? [item.id] : []);
        const expandedToolIds = expanded.flatMap((item) => item.kind === 'tool-group-tool' ? [item.id] : []);
        expect(collapsedToolIds).toEqual(['msg:t3']);
        // The collapsed preview-tail row has the SAME id as its expanded body row.
        expect(expandedToolIds).toContain(collapsedToolIds[0]!);
    });

    it('keeps pre-existing tool unit ids identical across a prepend that extends a group upward (sticky group ids)', () => {
        const chronological: Message[] = [
            userMessage('u1', 1),
            agentMessage('a1', 2),
            toolMessage('t1', 3),
            toolMessage('t2', 4),
            toolMessage('t3', 5),
            userMessage('u3', 6),
        ];
        const messagesById = indexMessages(chronological);

        const windowCache = buildTranscriptTurnsCached({
            cache: null,
            messageIdsOldestFirst: ['t2', 't3', 'u3'],
            messagesById,
            groupToolCalls: true,
            toolCallsGroupStrategy: 'consecutive_tools',
        });
        const prependedCache = buildTranscriptTurnsCached({
            cache: windowCache,
            messageIdsOldestFirst: ['u1', 'a1', 't1', 't2', 't3', 'u3'],
            messagesById,
            groupToolCalls: true,
            toolCallsGroupStrategy: 'consecutive_tools',
        });

        const toSourceItems = (turns: typeof windowCache.turns): TranscriptTurnUnitSourceItem[] =>
            turns.map((turn) => ({ kind: 'turn', id: turn.id, turn }));

        const buildUnits = (turns: typeof windowCache.turns): TranscriptTurnUnitListItem[] => buildTranscriptTurnUnits({
            items: toSourceItems(turns),
            getMessageById: lookupIn(messagesById),
            isGroupExpanded: expandedAlways,
            collapsedPreviewCount: 2,
        });

        const beforeUnits = buildUnits(windowCache.turns);
        const afterUnits = buildUnits(prependedCache.turns);

        const beforeIds = beforeUnits.map((item) => item.id);
        const afterIds = afterUnits.map((item) => item.id);

        // Every pre-existing unit id survives the prepend merge unchanged.
        for (const id of beforeIds) {
            expect(afterIds).toContain(id);
        }
        // The merged group kept the sticky id, so t2/t3 rows kept their exact keys...
        expect(afterIds).toContain('msg:t2');
        expect(afterIds).toContain('msg:t3');
        // ...and the prepended tool appears as a NEW row above t2 under the same group id.
        const t1Index = afterIds.indexOf('msg:t1');
        const t2Index = afterIds.indexOf('msg:t2');
        expect(t1Index).toBeGreaterThanOrEqual(0);
        expect(beforeIds).not.toContain('msg:t1');
        expect(t1Index).toBeLessThan(t2Index);
    });
});

describe('buildTranscriptTurnUnits plan steps', () => {
    const messages: Message[] = [
        userMessage('u1', 1_000, 1),
        agentMessage('a2', 2_000, 2),
        agentMessage('a3', 3_000, 3),
        toolMessage('t4', 4_000, 4),
        toolMessage('t5', 9_000, 5),
        agentMessage('a6', 12_000, 6),
        agentMessage('a7', 13_000, 7),
    ];
    const messagesById = indexMessages(messages);
    const steps = projectTranscriptPlanSteps({
        v: 1, backendId: 'claude', updatedAt: 1,
        items: [
            { id: 's1', kind: 'todo', origin: 'vendor', status: 'complete', title: 'Reproduce', updatedAt: 1, startedSeq: 2, completedSeq: 4 },
            { id: 's2', kind: 'todo', origin: 'vendor', status: 'active', title: 'Fix', updatedAt: 1, startedSeq: 4 },
            { id: 's3', kind: 'todo', origin: 'vendor', status: 'pending', title: 'Verify', updatedAt: 1 },
        ],
    })!;
    const turns = buildTranscriptTurnsCached({
        cache: null, messageIdsOldestFirst: messages.map((m) => m.id), messagesById,
        groupToolCalls: true, toolCallsGroupStrategy: 'by_plan_step', planSteps: steps,
    }).turns;
    const items: TranscriptTurnUnitSourceItem[] = turns.map((turn) => ({ kind: 'turn', id: turn.id, turn }));
    const build = (runningTurnId: string | null, expandedById: Readonly<Record<string, boolean>>) => buildTranscriptTurnUnits({
        items,
        getMessageById: lookupIn(messagesById),
        isGroupExpanded: () => false,
        collapsedPreviewCount: 3,
        planSteps: {
            steps,
            runningTurnId,
            resolveDisclosure: ({ step }) => ({ expanded: expandedById[step.id] ?? false, foldable: true }),
        },
    });

    it('leads each step with its header row and leaves prose outside the plan as it is', () => {
        const units = build(turns[0]!.id, { s1: false, s2: true });
        expect(units.map((unit) => unit.kind === 'transcript-plan-step' ? `step:${unit.stepId}` : unit.id)).toEqual([
            'msg:u1',
            'msg:a2',
            'step:s1',
            'step:s2',
            'toolCalls:turn:u1:t5#header',
            'msg:t5',
            'toolCalls:turn:u1:t5#footer',
            'msg:a6',
            'msg:a7',
        ]);
        const header = units.find((unit) => unit.kind === 'transcript-plan-step' && unit.stepId === 's2');
        expect(header).toMatchObject({ title: 'Fix', position: 2, total: 3, expanded: true, toolMessageIds: ['t5'] });
    });

    it('keeps standalone approvals in the step header and visible inside a folded step', () => {
        const approval = toolMessage('t5', 9_000, 5);
        approval.tool.state = 'running';
        approval.tool.permission = { id: 'permission-1', status: 'pending' };
        const buildWithTool = (message: ToolCallMessage) => {
            const byId = { ...messagesById, t5: message };
            const { turns } = buildTranscriptTurnsCached({
                cache: null, messageIdsOldestFirst: messages.map(({ id }) => id), messagesById: byId,
                groupToolCalls: true, toolCallsGroupStrategy: 'by_plan_step', planSteps: steps,
            });
            return buildTranscriptTurnUnits({
                items: turns.map(turn => ({ kind: 'turn', id: turn.id, turn })),
                getMessageById: lookupIn(byId),
                isGroupExpanded: () => false, collapsedPreviewCount: 0,
                hasPendingToolApproval: (id, lookup) => {
                    const item = lookup(id);
                    return item?.kind === 'tool-call' && toolMessageAwaitsApproval(item);
                },
                planSteps: {
                    steps, runningTurnId: turns[0]!.id,
                    resolveDisclosure: ({ toolMessageIds }) => ({
                        expanded: toolMessageIds.includes(message.id) && toolMessageAwaitsApproval(message),
                        foldable: true,
                    }),
                },
            });
        };
        const awaiting = buildWithTool(approval);
        expect(awaiting.find(unit => unit.kind === 'transcript-plan-step' && unit.stepId === 's2'))
            .toMatchObject({ expanded: true, toolMessageIds: ['t5'] });
        expect(awaiting).toContainEqual(expect.objectContaining({ kind: 'message', messageId: 't5' }));
        expect(buildWithTool(toolMessage('t5', 9_000, 5))).not.toContainEqual(expect.objectContaining({ messageId: 't5' }));
    });

    it('draws the folded step as its header alone, and shows step durations only while the turn runs', () => {
        const running = build(turns[0]!.id, { s1: true, s2: false });
        expect(running.filter((unit) => unit.kind === 'transcript-plan-step').map((unit) => unit.kind === 'transcript-plan-step' && [unit.stepId, unit.durationMs]))
            .toEqual([['s1', 1_000], ['s2', 4_000]]);
        expect(running.some((unit) => unit.id === 'msg:a6')).toBe(false);
        const settled = build(null, { s1: true, s2: false });
        expect(settled.filter((unit) => unit.kind === 'transcript-plan-step').map((unit) => unit.kind === 'transcript-plan-step' && unit.durationMs))
            .toEqual([null, null]);
    });
});
