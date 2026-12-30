import { describe, expect, it } from 'vitest';

import { normalizeRawMessage } from './normalize.js';

// 0.2 CLIs relay the rows Claude writes for a `!` shell command verbatim.
function normalize(text: string, sentFrom = 'cli', agentId = 'claude') {
    return normalizeRawMessage('row', 'row', 1, {
        role: 'user', content: { type: 'text', text }, meta: { sentFrom, source: sentFrom === 'cli' ? 'cli' : 'ui' },
    }, { seq: 1, messageRole: 'user', agentId });
}

describe('normalizeRawMessage (0.2 Claude shell rows)', () => {
    it('shows the command as the user typed it', () => {
        expect(normalize('<bash-input> cd app && ls</bash-input>')).toMatchObject({ role: 'user', content: { type: 'text', text: '! cd app && ls' } });
    });

    it('shows output as an agent code block', () => {
        expect(normalize('<bash-stdout>a &amp;&amp; b\n</bash-stdout><bash-stderr>warning\n</bash-stderr>')).toMatchObject({
            role: 'agent', content: [{ type: 'text', text: '```\na && b\nwarning\n```' }],
        });
    });

    it('formats large output with very many backtick runs', () => {
        const output = '`a'.repeat(200_000);
        expect(normalize(`<bash-stdout>${output}</bash-stdout>`)).toMatchObject({
            role: 'agent', content: [{ type: 'text', text: `\`\`\`\n${output}\n\`\`\`` }],
        });
    });

    it.each(['<bash-input>ls</bash-input>', '<bash-stdout>hello</bash-stdout>'])('preserves %s relayed by a different provider', (text) => {
        expect(normalize(text, 'cli', 'codex')).toMatchObject({ role: 'user', content: { type: 'text', text } });
    });

    it('preserves both literal streams and separates them in the display', () => {
        expect(normalize('<bash-stdout><literal></bash-stdout><bash-stderr>&lt;</bash-stderr>')).toMatchObject({
            role: 'agent', content: [{ type: 'text', text: '```\n<literal>\n&lt;\n```' }],
        });
    });

    it('drops empty output', () => {
        expect(normalize('<bash-stdout></bash-stdout><bash-stderr></bash-stderr>')).toBeNull();
    });

    it.each([
        '<bash-stdout>pasted</bash-stdout> why does this fail?',
        '<bash-stdout>first</bash-stdout> or <bash-stdout>second</bash-stdout>',
        '<bash-stdout>a</bash-stdout><bash-stderr>b</bash-stderr> or <bash-stderr>c</bash-stderr>',
        '<bash-input>ls</bash-input> or <bash-input>pwd</bash-input>',
    ])('leaves prose that mentions the markup untouched: %s', (text) => {
        expect(normalize(text)).toMatchObject({ role: 'user', content: { type: 'text', text } });
    });

    it.each(['<bash-input>ls</bash-input>', '<bash-stdout>hi</bash-stdout>'])('keeps %s as typed when it was sent from the app', (text) => {
        expect(normalize(text, 'android')).toMatchObject({ role: 'user', content: { type: 'text', text } });
    });
});
