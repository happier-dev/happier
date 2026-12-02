import { describe, expect, it, vi } from 'vitest';
import { DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';

import { getDefaultKeybinding, readActionControlKeyboardCommandId } from './commands';
import { selectEmbeddedKeyboardHandlers } from './embeddedKeyboard';

describe('Database Console run shortcut', () => {
    it('is a curated Mod+Enter default that works while the caret is in the editor', () => {
        expect(getDefaultKeybinding('database.console.run')).toMatchObject({
            binding: 'Mod+Enter', allowInEditable: true, nativeConsumable: true,
        });
    });

    it('is the shortcut of the Run statement Action control only', () => {
        expect(readActionControlKeyboardCommandId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)).toBe('database.console.run');
        expect(readActionControlKeyboardCommandId(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1)).toBeUndefined();
    });

    it('is forwarded by the code editor surface so a focused editor can run the statement', () => {
        const run = vi.fn();
        expect(selectEmbeddedKeyboardHandlers({ 'database.console.run': run }, 'editor')['database.console.run']).toBe(run);
        expect(selectEmbeddedKeyboardHandlers({ 'database.console.run': run }, 'find')['database.console.run']).toBeUndefined();
    });
});
