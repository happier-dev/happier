/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { observeMonacoOverlayWidgets } from './monacoOverlayWidgets';

afterEach(() => {
    document.body.innerHTML = '';
});

/** Monaco's editor DOM: overlay widgets are direct children of `.overlayWidgets`. */
function mountEditor() {
    const editor = document.createElement('div');
    editor.innerHTML = '<div class="overflow-guard"><div class="overlayWidgets"><div class="find-widget"><input class="input"></div></div></div>';
    document.body.append(editor);
    const find = editor.querySelector<HTMLElement>('.find-widget')!;
    return { editor, find, input: find.querySelector<HTMLElement>('.input')! };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('observeMonacoOverlayWidgets', () => {
    it('notifies when a widget opens, closes or settles, not for changes inside it', async () => {
        const { editor, find, input } = mountEditor();
        const notify = vi.fn();
        const observer = observeMonacoOverlayWidgets(editor, notify);

        input.classList.add('synthetic-focus');
        input.setAttribute('aria-label', 'Find');
        await settle();
        expect(notify).not.toHaveBeenCalled();

        find.classList.add('visible');
        await settle();
        expect(notify).toHaveBeenCalledTimes(1);

        input.dispatchEvent(new Event('transitionend', { bubbles: true }));
        expect(notify).toHaveBeenCalledTimes(1);
        find.dispatchEvent(new Event('transitionend', { bubbles: true }));
        expect(notify).toHaveBeenCalledTimes(2);

        find.parentElement!.append(document.createElement('div'));
        await settle();
        expect(notify).toHaveBeenCalledTimes(3);

        observer.dispose();
        find.classList.remove('visible');
        find.dispatchEvent(new Event('transitionend', { bubbles: true }));
        await settle();
        expect(notify).toHaveBeenCalledTimes(3);
    });
});
