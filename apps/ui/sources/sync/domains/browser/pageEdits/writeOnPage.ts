import { isSensitiveElement } from '@happier-dev/protocol/browser/context/sensitiveFieldRule';

import { isPageEditTextElement } from '../../../../../../../packages/visitor-script/src/pageEditDom';
import type { PageEditorPreviewReply } from './preview';
import type { PageEditorPoint } from './types';

const unavailable = { kind: 'unavailable' } as const;

export function createPageWriting(document: Document, pauseObservation: () => () => void) {
    type Writing = {
        selectionId: string;
        element: HTMLElement;
        result: Promise<PageEditorPreviewReply>;
        finish: (save: boolean) => void;
    };
    let active: Writing | null = null;

    function start(selectionId: string, candidate: Element, point: PageEditorPoint): PageEditorPreviewReply {
        if (active) return unavailable;
        if (!isPageEditTextElement(document, candidate) || isSensitiveElement(candidate)
            || candidate.childElementCount || !candidate.textContent?.trim()) return { kind: 'differentPart' };
        const element = candidate;

        const previous = Array.from(element.childNodes);
        const editable = element.getAttribute('contenteditable');
        const text = element.textContent;
        const window = document.defaultView!;
        const events = new window.AbortController();
        const { signal } = events;
        const resumeObservation = pauseObservation();
        let resolve!: (reply: PageEditorPreviewReply) => void;
        const result = new Promise<PageEditorPreviewReply>(settle => { resolve = settle; });
        function finish(save: boolean) {
            if (signal.aborted) return;
            events.abort();
            const next = element.textContent ?? '';
            element.replaceChildren(...previous);
            if (editable === null) element.removeAttribute('contenteditable');
            else element.setAttribute('contenteditable', editable);
            if (document.activeElement === element) element.blur();
            resolve(save && next !== text ? { kind: 'written', text: next } : { kind: 'applied' });
            resumeObservation();
        }
        active = { selectionId, element, result, finish };

        element.replaceChildren(document.createTextNode(text));
        element.setAttribute('contenteditable', 'plaintext-only');
        element.addEventListener('keydown', event => {
            if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            finish(event.key === 'Enter');
        }, { capture: true, signal });
        element.addEventListener('paste', event => {
            event.preventDefault();
            event.stopImmediatePropagation();
            const selection = window.getSelection();
            const pasted = event.clipboardData?.getData('text/plain');
            if (!selection?.rangeCount || !pasted) return;
            const range = selection.getRangeAt(0);
            if (!element.contains(range.commonAncestorContainer)) return;
            range.deleteContents();
            const words = document.createTextNode(pasted);
            range.insertNode(words);
            selection.collapse(words, words.length);
        }, { capture: true, signal });
        element.addEventListener('blur', () => finish(true), { signal });
        window.addEventListener('pagehide', () => finish(false), { signal });

        element.focus({ preventScroll: true });
        const caret = document.caretRangeFromPoint?.(point.x, point.y);
        const selection = window.getSelection();
        if (caret && element.contains(caret.startContainer)) {
            selection?.collapse(caret.startContainer, caret.startOffset);
        } else {
            const last = element.firstChild!;
            selection?.collapse(last, text.length);
        }
        return { kind: 'writing' };
    }

    return {
        start,
        active: () => active !== null,
        async wait(selectionId: string): Promise<PageEditorPreviewReply> {
            const writing = active;
            if (writing?.selectionId !== selectionId) return unavailable;
            const result = await writing.result;
            if (active === writing) active = null;
            return result;
        },
        press(selectionId: string, element: Element | null) {
            if (active?.selectionId === selectionId && !active.element.contains(element)) active.finish(true);
        },
        cancel() {
            const writing = active;
            active = null;
            writing?.finish(false);
        },
    };
}
