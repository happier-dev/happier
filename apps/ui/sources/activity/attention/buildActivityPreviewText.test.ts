import { describe, expect, it } from 'vitest';

import type { Message } from "@happier-dev/session-core/messages";

import { buildActivityPreviewText } from './buildActivityPreviewText';
import { readRecentActivityMessages } from './readRecentActivityMessages';

describe('buildActivityPreviewText', () => {
    it('excludes thinking in both event previews and reverse transcript reads', () => {
        const reply: Message = { kind: 'agent-text', id: 'reply', localId: null, createdAt: 1, text: '  A\nreply ' };
        const thinking: Message = { kind: 'agent-text', id: 'thinking', localId: null, createdAt: 2, text: 'Private reasoning', isThinking: true };
        expect(buildActivityPreviewText({ messages: [thinking] })).toBeNull();
        expect(readRecentActivityMessages({ messageIdsOldestFirst: ['thinking'], messagesById: { thinking } }, false, undefined)).toEqual([]);
        expect(buildActivityPreviewText({ messages: [thinking, reply] })).toBe('A reply');
        expect(readRecentActivityMessages({ messageIdsOldestFirst: ['reply', 'thinking'], messagesById: { reply, thinking } }, false, undefined)).toEqual([{ id: 'reply', role: 'agent', text: 'A reply' }]);
    });
    it('keeps the newest conversational excerpts in order', () => {
        const messages: Message[] = [
            { kind: 'agent-text', id: 'older', localId: null, createdAt: 1, text: 'Older reply' },
            { kind: 'user-text', id: 'prompt', localId: null, createdAt: 2, text: 'The prompt' },
            { kind: 'agent-text', id: 'reply', localId: null, createdAt: 3, text: 'The reply' },
            { kind: 'user-text', id: 'followup', localId: null, createdAt: 4, text: 'Follow up' },
            { kind: 'agent-text', id: 'thinking', localId: null, createdAt: 5, text: 'Private reasoning', isThinking: true },
        ];
        const transcript = {
            messageIdsOldestFirst: messages.map(message => message.id),
            messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
        };
        expect(readRecentActivityMessages(transcript, false, undefined)).toEqual([
            { id: 'older', role: 'agent', text: 'Older reply' },
            { id: 'prompt', role: 'user', text: 'The prompt' },
            { id: 'reply', role: 'agent', text: 'The reply' },
            { id: 'followup', role: 'user', text: 'Follow up' },
        ]);
    });

    it('reads a message as it was shown, not as the Agent received it', () => {
        const answer: Message = { kind: 'user-text', id: 'answer', localId: null, createdAt: 1,
            text: '{"requestId":"request-1","answers":{"plan":["fix"]}}', displayText: 'How should I go on?\nFix total() too' };
        expect(readRecentActivityMessages({ messageIdsOldestFirst: ['answer'], messagesById: { answer } }, false, undefined))
            .toEqual([{ id: 'answer', role: 'user', text: 'How should I go on? Fix total() too' }]);
    });

    it('keeps enough recent turns to read a conversation in a tall island, newest last', () => {
        const messages: Message[] = Array.from({ length: 30 }, (_, index) => ({
            kind: index % 2 === 0 ? 'user-text' as const : 'agent-text' as const, id: `m${index}`, localId: null, createdAt: index, text: `Turn ${index}`,
        }));
        const transcript = {
            messageIdsOldestFirst: messages.map(message => message.id),
            messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
        };
        const read = readRecentActivityMessages(transcript, false, undefined);
        expect(read.length).toBe(20);
        expect(read.at(-1)?.id).toBe('m29');
        expect(read[0]?.id).toBe('m10');
    });

    it('returns the latest assistant text preview trimmed to a single normalized line', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'm1',
                localId: null,
                createdAt: 1,
                text: 'First answer',
            },
            {
                kind: 'agent-text',
                id: 'm2',
                localId: null,
                createdAt: 2,
                text: '  Latest\n\nanswer  ',
            },
        ];

        expect(buildActivityPreviewText({ messages })).toBe('Latest answer');
    });

    it('previews Markdown replies as plain text', () => {
        const reply: Message = { kind: 'agent-text', id: 'md', localId: null, createdAt: 1,
            text: '1. **Give it bright light.**\n2. Water it `weekly`.\n\n```text\nwater_on = Sunday\n```' };
        const preview = buildActivityPreviewText({ messages: [reply] });
        expect(preview).toBe('Give it bright light. Water it weekly. water_on = Sunday');
        expect(readRecentActivityMessages({ messageIdsOldestFirst: ['md'], messagesById: { md: reply } }, false, undefined)).toEqual([{ id: 'md', role: 'agent', text: preview }]);
    });

    it('returns null when there is no assistant text message', () => {
        const messages: Message[] = [
            {
                kind: 'user-text',
                id: 'm1',
                localId: null,
                createdAt: 1,
                text: 'Hello',
            },
        ];

        expect(buildActivityPreviewText({ messages })).toBeNull();
    });
});

describe('the answer of a Workflow step that returned files', () => {
    const report = JSON.stringify({ summary: 'The **stock list** is ready.', deliverables: Array.from({ length: 24 }, (_, index) => (
        { kind: 'workspace_file', sessionId: 'step', path: `shelf-${index}.html`, title: `Shelf ${index}` })) });
    const answer = (text: string): Message => ({ kind: 'agent-text', id: 'answer', localId: null, createdAt: 1, text });
    it.each([['as it is', report], ['in a code fence', `\`\`\`json\n${report}\n\`\`\``]])('previews its summary, written %s', (_, text) => {
        expect(buildActivityPreviewText({ messages: [answer(text)] })).toBe('The stock list is ready.');
        expect(readRecentActivityMessages({ messageIdsOldestFirst: ['answer'], messagesById: { answer: answer(text) } }, false, undefined))
            .toMatchObject([{ text: 'The stock list is ready.' }]);
    });
    it.each(['{"summary":"ready"}', '{"summary":"ready","deliverables":[{"kind":"parcel"}]}', `Here: ${report}`])('leaves other text alone: %s', text => {
        expect(buildActivityPreviewText({ messages: [answer(text)] })).toContain('"summary"');
    });
});
