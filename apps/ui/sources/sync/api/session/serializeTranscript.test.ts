import { expect, it } from 'vitest';
import { buildAgentEventLocalId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';

import { serializeTranscript } from './serializeTranscript';

it.each(['happier', 'happierMedia'])('exports stored image references under %s', (key) => {
    const image = { role: 'input', category: 'attachment', mediaKind: 'image', mimeType: 'image/png', origin: { source: 'user-upload' } };
    const message: Message = {
        kind: 'agent-text', id: 'message', localId: null, createdAt: 1, text: 'Two pictures.',
        meta: { [key]: { kind: 'session_media.v1', payload: {
            media: [{ ...image, id: 'kept', name: 'kept.png', path: '.happier/uploads/kept.png', sizeBytes: 1 }],
            failures: [{ ...image, index: 1, code: 'invalid_source_file', name: 'gone.png' }],
        } } },
    };

    const markdown = serializeTranscript([message], 'markdown');
    expect(markdown).toContain('- "kept.png" (".happier/uploads/kept.png")');
    expect(markdown).toMatch(/- "gone\.png"$/m);
    const [record] = JSON.parse(serializeTranscript([message], 'json'));
    expect(record.attachments).toEqual([
        { name: 'kept.png', path: '.happier/uploads/kept.png' },
        { name: 'gone.png' },
    ]);
});

it('omits Allowed Actions from chat normalization and from both export formats', () => {
    const event = { type: 'allowed-action', v: 1, actionId: 'session.edit', title: 'Private edit', settledAtMs: 1, outcome: 'done' } as const;
    const localId = buildAgentEventLocalId('allowed-action', ['a']);
    const raw = { role: 'agent', content: { type: 'event', id: 'a', data: event } };
    expect(normalizeRawMessage('a', localId, 1, raw)).toBeNull();
    const action = { kind: 'agent-event', id: 'a', localId, createdAt: 1, event } satisfies Message;
    const answer = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 2, text: 'Kept answer.' } satisfies Message;
    expect(serializeTranscript([action, answer], 'json')).toBe(serializeTranscript([answer], 'json'));
    expect(serializeTranscript([action, answer], 'markdown')).toBe(serializeTranscript([answer], 'markdown'));
});

it('skips withdrawn replies at the top level and in subagent output', () => {
    const answer = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 1, text: 'Final answer.' } satisfies Message;
    const withdrawn = { ...answer, id: 'abandoned', text: '', meta: { runtimeEventKind: 'transcript-message-retracted' } };
    const subagent = {
        kind: 'tool-call', id: 'subagent', localId: null, createdAt: 2,
        tool: { name: 'Task', input: {}, state: 'completed', createdAt: 2, startedAt: 2, completedAt: 3, description: null },
        children: [withdrawn, { ...answer, id: 'child-answer', text: 'Child answer.' }],
    } satisfies Message;
    const messages = [withdrawn, answer, subagent];
    const records = JSON.parse(serializeTranscript(messages, 'json'));
    expect(records.map((record: { id: string }) => record.id)).toEqual(['answer', 'subagent']);
    expect(records[1].children.map((record: { id: string }) => record.id)).toEqual(['child-answer']);
    const markdown = serializeTranscript(messages, 'markdown');
    expect(markdown.match(/^## Assistant$/gm)).toHaveLength(1);
    expect(markdown).toContain('Final answer.');
    expect(markdown).toContain('Child answer.');
    expect(markdown).not.toContain('abandoned');
});

it('reads as words in a Markdown export and stays as it was written in a JSON export, when a Workflow step returned files', () => {
    const text = JSON.stringify({ summary: 'The stock list is ready.', nextStep: 'Order more tea.',
        deliverables: [{ kind: 'workspace_file', sessionId: 'step', path: 'stock-list.html', title: 'Stock list' }] });
    const answer = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 1, text } satisfies Message;
    expect(serializeTranscript([answer], 'markdown')).toBe('## Assistant\n\nThe stock list is ready.\n\nOrder more tea.\n\nStock list\n');
    expect(JSON.parse(serializeTranscript([answer], 'json'))[0].text).toBe(text);
    const plain = { ...answer, text: '{"summary":"ready"}' };
    expect(serializeTranscript([plain], 'markdown')).toContain(plain.text);
});
