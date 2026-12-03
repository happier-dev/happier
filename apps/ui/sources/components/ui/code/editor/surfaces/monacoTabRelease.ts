const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/**
 * Tab indents inside the code field. Escape (when no suggestion or find widget takes it) releases
 * the field, so the next Tab or Shift+Tab moves focus on instead of indenting — the standard way out
 * of a code editor for keyboard users. The surface feeds it keydowns in capture, before Monaco's
 * keybindings, and resets it when the field loses focus.
 */
export function createMonacoTabRelease(widgetOpen: () => boolean) {
    let released = false;
    return {
        /** True when the event was a releasing Tab: left uncancelled so the browser moves focus. */
        onKeyDown(event: KeyboardEvent): boolean {
            if (event.isComposing) return false;
            if (event.key === 'Escape') { released = !widgetOpen(); return false; }
            if (event.key === 'Tab' && released && !event.ctrlKey && !event.altKey && !event.metaKey) {
                released = false;
                event.stopImmediatePropagation();
                return true;
            }
            if (!MODIFIER_KEYS.has(event.key)) released = false;
            return false;
        },
        reset() { released = false; },
    };
}
