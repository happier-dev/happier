import type { KeyboardCommandId } from './types';
import type { KeyboardShortcutHandlers } from './runtime';

type BrowserCommandId = Extract<KeyboardCommandId, `browser.${string}`>;
type HandlerEntry = [id: string, handler: KeyboardShortcutHandlers[KeyboardCommandId]];

function isBrowserEntry(entry: HandlerEntry): entry is [id: BrowserCommandId, handler: KeyboardShortcutHandlers[BrowserCommandId]] {
    return entry[0].startsWith('browser.');
}

/** The host commands an embedded renderer may forward before handling its own keys. */
export function selectEmbeddedKeyboardHandlers(handlers: KeyboardShortcutHandlers, surface: 'find' | 'editor' | 'browser' = 'find'): KeyboardShortcutHandlers {
    if (surface === 'browser') return Object.fromEntries(Object.entries(handlers).filter(isBrowserEntry));
    const find: KeyboardShortcutHandlers = {
        'find.open': handlers['find.open'],
        'find.next': handlers['find.next'],
        'find.previous': handlers['find.previous'],
    };
    return surface === 'editor' ? {
        ...find,
        'files.editor.save': handlers['files.editor.save'],
        'editor.selection.ask': handlers['editor.selection.ask'],
        'code.rename': handlers['code.rename'],
        'code.goToDefinition': handlers['code.goToDefinition'],
        'code.findReferences': handlers['code.findReferences'],
        'code.peekReferences': handlers['code.peekReferences'],
        'code.goToTypeDefinition': handlers['code.goToTypeDefinition'],
        'code.goToImplementation': handlers['code.goToImplementation'],
        'files.editor.change.next': handlers['files.editor.change.next'],
        'files.editor.change.previous': handlers['files.editor.change.previous'],
        'database.console.run': handlers['database.console.run'],
    } : find;
}
