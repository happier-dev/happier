import { describe, expect, it } from 'vitest';

import { DEFAULT_TERMINAL_INTERACTION_POLICY } from './model';
import { resolveTerminalPasteAction } from './paste';

describe('terminal paste policy', () => {
    it('marks paste input as bracketed without pre-encoding terminal escape sequences', () => {
        const action = resolveTerminalPasteAction('hello', {
            ...DEFAULT_TERMINAL_INTERACTION_POLICY,
            bracketedPaste: 'force-wrap',
        });

        expect(action).toEqual({
            kind: 'send',
            input: 'hello',
            bracketed: true,
        });
    });

    it('sends a large paste whole', () => {
        const text = 'x'.repeat(100_000);

        expect(resolveTerminalPasteAction(text)).toEqual({ kind: 'send', input: text, bracketed: true });
    });
});
