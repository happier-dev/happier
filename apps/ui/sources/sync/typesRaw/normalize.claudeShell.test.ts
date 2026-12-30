import { describe, expect, it } from 'vitest';

import { normalizeRawMessage } from './normalize';
import { createReducer, reducer } from '../reducer/reducer';

function project(rows: ReadonlyArray<Readonly<{ id: string; text: string }>>, sentFrom = 'cli', agentId = 'claude') {
    const normalized = rows.flatMap(({ id, text }, index) => {
        const message = normalizeRawMessage(id, id, index + 1, {
            role: 'user',
            content: { type: 'text', text },
            meta: { sentFrom, source: sentFrom === 'cli' ? 'cli' : 'ui' },
        } as never, { seq: index + 1, messageRole: 'user', agentId });
        return message ? [message] : [];
    });
    return reducer(createReducer(), normalized).messages;
}

describe('typesRaw.normalizeRawMessage (Claude ! shell rows)', () => {
    it('shows the command as the user typed it, without decoding shell syntax', () => {
        expect(project([{ id: 'in', text: '<bash-input> cd app && echo "&lt;" > out</bash-input>' }])).toMatchObject([
            { kind: 'user-text', text: '! cd app && echo "&lt;" > out' },
        ]);
    });

    it('shows output as a completed terminal card with separate, unescaped streams', () => {
        const messages = project([{
            id: 'out',
            text: '<bash-stdout>&gt; tsc &amp;&amp; echo &amp;lt;\n</bash-stdout><bash-stderr>warning\n</bash-stderr>',
        }]);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatchObject({
            kind: 'tool-call',
            tool: { name: 'Bash', state: 'completed', result: { stdout: '> tsc && echo &lt;\n', stderr: 'warning\n' } },
        });
    });

    it.each([
        ['<bash-stdout>hi</bash-stdout>', { stdout: 'hi', stderr: '' }],
        ['<bash-stderr>Command failed: exit 1</bash-stderr>', { stdout: '', stderr: 'Command failed: exit 1' }],
    ])('accepts a single-stream row %s', (text, result) => {
        expect(project([{ id: 'out', text }])).toMatchObject([{ kind: 'tool-call', tool: { state: 'completed', result } }]);
    });

    it('keeps outputs of consecutive commands on their own cards', () => {
        const messages = project([
            { id: 'out-1', text: '<bash-stdout>one</bash-stdout><bash-stderr></bash-stderr>' },
            { id: 'out-2', text: '<bash-stdout>two</bash-stdout><bash-stderr></bash-stderr>' },
        ]);
        expect(messages.map((message) => message.kind === 'tool-call' ? message.tool.result.stdout : null).sort())
            .toEqual(['one', 'two']);
    });

    it.each([
        'What does <bash-input>ls</bash-input> mean?',
        '<bash-stdout>pasted</bash-stdout> why does this fail?',
        '<bash-stdout>first</bash-stdout> or <bash-stdout>second</bash-stdout>',
        '<bash-stdout>a</bash-stdout><bash-stderr>b</bash-stderr> or <bash-stderr>c</bash-stderr>',
        '<bash-input>ls</bash-input> or <bash-input>pwd</bash-input>',
    ])('leaves prose that only mentions the markup untouched: %s', (text) => {
        expect(project([{ id: 'prose', text }])).toMatchObject([{ kind: 'user-text', text }]);
    });

    it.each(['<bash-input>ls</bash-input>', '<bash-stdout>hello</bash-stdout>'])('keeps %s as Codex prompt text even when the CLI relays it', (text) => {
        expect(project([{ id: 'typed', text }], 'cli', 'codex')).toMatchObject([{ kind: 'user-text', text }]);
    });

    it('preserves both streams when raw markup proves that Claude recorded literal output', () => {
        expect(project([{ id: 'out', text: '<bash-stdout><literal></bash-stdout><bash-stderr>&lt;</bash-stderr>' }]))
            .toMatchObject([{ kind: 'tool-call', tool: { result: { stdout: '<literal>', stderr: '&lt;' } } }]);
    });

    it.each(['<bash-input>ls</bash-input>', '<bash-stdout>hi</bash-stdout>'])('keeps %s as typed when it was sent from the app', (text) => {
        expect(project([{ id: 'typed', text }], 'android')).toMatchObject([{ kind: 'user-text', text }]);
    });
});
