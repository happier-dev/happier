/** @vitest-environment jsdom */
import { afterEach, expect, it } from 'vitest';

import { createMonacoTabRelease } from './monacoTabRelease';

// The editor DOM: Monaco's own keybindings listen below the capture node, as they do in the real surface.
function mountEditor(widgetOpen = () => false) {
    const node = document.createElement('div');
    const textarea = document.createElement('textarea');
    node.appendChild(textarea);
    document.body.appendChild(node);
    const indents: string[] = [];
    textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Tab') { event.preventDefault(); indents.push(event.shiftKey ? 'outdent' : 'indent'); }
    });
    const release = createMonacoTabRelease(widgetOpen);
    const capture = (event: KeyboardEvent) => { release.onKeyDown(event); };
    node.addEventListener('keydown', capture, true);
    const dispose = () => node.removeEventListener('keydown', capture, true);
    const press = (key: string, init: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        textarea.dispatchEvent(event);
        return event;
    };
    return { node, textarea, indents, press, dispose };
}

afterEach(() => { document.body.innerHTML = ''; });

it('keeps Tab indenting while editing and lets the next Tab leave the field after Escape', () => {
    const editor = mountEditor();
    editor.press('Tab');
    expect(editor.indents).toEqual(['indent']);

    editor.press('Escape');
    const leaving = editor.press('Tab');
    expect(editor.indents).toEqual(['indent']);
    // Not cancelled, so the browser moves focus to the next control.
    expect(leaving.defaultPrevented).toBe(false);

    // Back in the field, Tab indents again.
    editor.press('Tab');
    expect(editor.indents).toEqual(['indent', 'indent']);
    editor.dispose();
});

it('releases Shift+Tab too, and any typed key cancels the release', () => {
    const editor = mountEditor();
    editor.press('Escape');
    editor.press('Shift', { shiftKey: true });
    editor.press('Tab', { shiftKey: true });
    expect(editor.indents).toEqual([]);

    editor.press('Escape');
    editor.press('a');
    editor.press('Tab');
    expect(editor.indents).toEqual(['indent']);
    editor.dispose();
});

it('leaves Escape to an open suggestion or find widget without releasing Tab', () => {
    const editor = mountEditor(() => true);
    editor.press('Escape');
    editor.press('Tab');
    expect(editor.indents).toEqual(['indent']);
    editor.dispose();
});
