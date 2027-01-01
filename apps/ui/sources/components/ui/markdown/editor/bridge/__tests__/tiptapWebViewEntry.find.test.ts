/** @vitest-environment jsdom */
import type { Editor } from '@tiptap/core';
import { describe, expect, it, vi } from 'vitest';
import {
    evaluateMarkdownRichEligibility,
    RICH_MARKDOWN_HTML_ROUND_TRIP_MAX_BYTES,
    RICH_MARKDOWN_MAX_BYTES,
} from '../../core/eligibility/markdownRichEligibility';
import { tiptapWebViewApi } from '../tiptapWebViewEntry';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readCodeMirrorFindStatus } from '../../../../code/editor/bridge/codeEditorFindBridge';

const TIPTAP_WEBVIEW_BUNDLE_JS = readFileSync(resolve(__dirname, '../tiptapWebViewBundle.generated.bundle'), 'utf8');

new Function(TIPTAP_WEBVIEW_BUNDLE_JS)();
const generatedApi = globalThis.HAPPIER_TIPTAP_WEBVIEW!;
describe.each([{ name: 'source', api: tiptapWebViewApi }, { name: 'generated bundle', api: generatedApi }])('rich WebView document and Find contract ($name)', ({ api }) => {
    it('delegates keyboard history and preserves exact replacement source bytes across a flush', () => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.createElement('div');
        document.body.appendChild(root);
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0, sharedHistory: true } });
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: '# Draft\n' } });
            const input = root.querySelector('.ProseMirror')!;
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
            expect(messages.filter(message => message.type === 'history.command').at(-1)?.payload).toEqual({ command: 'undo' });
            const systemUndo = new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true });
            input.dispatchEvent(systemUndo);
            expect(systemUndo.defaultPrevented).toBe(true);
            expect(messages.filter(message => message.type === 'history.command')).toHaveLength(2);
            input.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }));
            expect(messages.filter(message => message.type === 'history.command')).toHaveLength(2);
            const doc = '# Exact\r\n\r\n- one\r\n';
            runtime.onEnvelope({ v: 1, type: 'text.command', payload: { command: { replaceDocument: doc, history: 'undo' } } });
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'undo-flush' } });
            expect(messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload).toEqual({ requestId: 'undo-flush', doc });
            expect(messages.filter(message => message.type === 'docChanged')).toHaveLength(0);
        } finally { runtime.destroy(); root.remove(); }
    });

    it.each([
        '| Fruit | Count |\n| --- | --- |\n| Pear | 2 |',
        '![Pear](fruit.png)',
    ])('preserves %s after changing an unrelated paragraph', async (block) => {
        const doc = 'Try apples.\n\n' + block;
        const expected = 'Try plums.\n\n' + block;
        if (!evaluateMarkdownRichEligibility(doc, {
            language: 'markdown',
            maxBytes: RICH_MARKDOWN_MAX_BYTES,
            htmlRoundTripMaxBytes: RICH_MARKDOWN_HTML_ROUND_TRIP_MAX_BYTES,
        }).eligible) {
            const raw = document.createElement('textarea');
            raw.value = doc;
            raw.setRangeText('plums', 4, 10);
            expect(raw.value).toBe(expected);
            return;
        }
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.createElement('div');
        document.body.appendChild(root);
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc } });
            root.querySelector('.ProseMirror p')!.firstChild!.nodeValue = 'Try plums.';
            await vi.waitFor(() => expect(messages.filter(message => message.type === 'docChanged').at(-1)?.payload)
                .toMatchObject({ doc: expect.stringContaining('Try plums.') }));
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'save' } });
            expect(messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload).toEqual({ requestId: 'save', doc: expected });
        } finally { runtime.destroy(); root.remove(); }
    });

    it('conditionally replaces at the engine after typing interleaves with the caller snapshot', () => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.createElement('div');
        document.body.appendChild(root);
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: 'seed' } });
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'caller' } });
            runtime.onEnvelope({ v: 1, type: 'text.command', payload: { command: { replaceDocument: 'seed typed' } } });
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'stale-edit', replacement: { expectedText: 'seed', replacement: 'agent' } } });
            expect(messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload).toEqual({
                requestId: 'stale-edit', doc: 'seed typed', replacement: { ok: false, code: 'version_mismatch' },
            });
            expect(root.querySelector('.ProseMirror')?.textContent).toBe('seed typed');
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'accepted-edit', replacement: { expectedText: 'seed typed', replacement: 'agent' } } });
            expect(messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload).toEqual({
                requestId: 'accepted-edit', doc: 'agent', replacement: { ok: true, before: 'seed typed', after: 'agent' },
            });
        } finally { runtime.destroy(); root.remove(); }
    });

    it('returns the original source on flush before edits', () => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.createElement('div');
        document.body.appendChild(root);
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        try {
            const doc = '# Guide\n\n- one\n- two\n';
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc } });
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'flush' } });
            expect(messages.find(message => message.type === 'docSnapshot')?.payload).toEqual({ requestId: 'flush', doc });
            runtime.onEnvelope({ v: 1, type: 'setDoc', payload: { doc: `${doc}\n` } });
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'reseed' } });
            expect(messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload).toEqual({ requestId: 'reseed', doc: `${doc}\n` });
        } finally { runtime.destroy(); root.remove(); }
    });

    it('updates matches in the edited document and reveals them on navigation', async () => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.body.appendChild(document.createElement('div'));
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        const scroll = vi.fn();
        const previous = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
        Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: 'Pear orchard\n\nMarket stall' } });
            const request = { query: 'pear', options: { matchCase: false, regex: false } };
            runtime.onEnvelope({ v: 1, type: 'find.set', payload: request });
            expect(scroll).toHaveBeenCalledTimes(1);
            scroll.mockClear();

            root.querySelectorAll('.ProseMirror p')[1]!.firstChild!.nodeValue = 'Market stall with pears';
            await vi.waitFor(() => {
                const status = readCodeMirrorFindStatus(messages.filter(message => message.type === 'find.status').at(-1)?.payload, request);
                expect(status).toMatchObject({ total: 2, current: 1 });
            });
            expect(root.querySelectorAll('[data-rich-find="match"]')).toHaveLength(1);
            expect(scroll).not.toHaveBeenCalled();

            runtime.onEnvelope({ v: 1, type: 'find.step', payload: { direction: 1 } });
            expect(root.querySelector('[data-rich-find="current"]')?.closest('p')?.textContent).toBe('Market stall with pears');
            expect(scroll).toHaveBeenCalledTimes(1);
            runtime.onEnvelope({ v: 1, type: 'find.step', payload: { direction: -1 } });
            expect(root.querySelector('[data-rich-find="current"]')?.closest('p')?.textContent).toBe('Pear orchard');
            expect(scroll).toHaveBeenCalledTimes(2);
        } finally {
            if (previous) Object.defineProperty(Element.prototype, 'scrollIntoView', previous);
            else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
            runtime.destroy();
            root.remove();
        }
    });

    it('reveals the selected occurrence on the first Find update', () => {
        const root = document.body.appendChild(document.createElement('div'));
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: 'Try **again** soon.\r\n\r\n## Try again later.\r\n' } });
            const request = { query: 'Try again', options: { matchCase: false, regex: false } };
            runtime.onEnvelope({ v: 1, type: 'find.set', payload: { ...request, match: { current: 2, total: 2 } } });
            const status = readCodeMirrorFindStatus(messages.filter(message => message.type === 'find.status').at(-1)?.payload, request);
            expect(status).toMatchObject({ current: 2, total: 2 });
            expect(root.querySelector('h2 [data-rich-find="current"]')?.textContent).toBe('Try again');
        } finally { runtime.destroy(); root.remove(); }
    });

    it('sets the selected list inside a quote to paragraphs through the bridge', () => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.body.appendChild(document.createElement('div'));
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: '> - Water\n> - Food' } });
            const element = root.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!;
            const editor = element.editor;
            const [first, last] = element.querySelectorAll('blockquote li p');
            editor.commands.setTextSelection({
                from: editor.view.posAtDOM(first!, 0),
                to: editor.view.posAtDOM(last!, last!.childNodes.length),
            });

            runtime.onEnvelope({ v: 1, type: 'command', payload: { name: 'clearBlock', args: {} } });
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'save' } });
            expect(messages.filter(message => message.type === 'docSnapshot').at(-1)?.payload)
                .toEqual({ requestId: 'save', doc: expect.stringMatching(/^Water\n\nFood\n*$/) });
        } finally {
            runtime.destroy();
            root.remove();
        }
    });

    it('keeps a line break between words within the same paragraph when finding text', () => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.body.appendChild(document.createElement('div'));
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        const find = (query: string) => {
            const request = { query, options: { matchCase: false, regex: false } };
            runtime.onEnvelope({ v: 1, type: 'find.set', payload: request });
            return readCodeMirrorFindStatus(messages.filter(message => message.type === 'find.status').at(-1)?.payload, request);
        };
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: 'coral  \nreef' } });
            expect(root.querySelector('.ProseMirror p br')).not.toBeNull();
            expect(find('coralreef')).toMatchObject({ total: 0 });
            for (const word of ['coral', 'reef']) {
                expect(find(word)).toMatchObject({ current: 1, total: 1 });
                expect(root.querySelector('[data-rich-find="current"]')?.textContent).toBe(word);
            }
        } finally {
            runtime.destroy();
            root.remove();
        }
    });

    it('searches through the runtime bridge with host-readable counts and no doc change', () => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.createElement('div');
        document.body.appendChild(root);
        const runtime = api.createRuntime({ root, postEnvelope: message => messages.push(message), config: { readOnly: false, changeDebounceMs: 0 } });
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: '# Retry\n\nRetry **now**. Retry now.' } });
            const request = { query: 'Retry now', options: { matchCase: false, regex: false } };
            runtime.onEnvelope({ v: 1, type: 'find.set', payload: request });
            const status = () => readCodeMirrorFindStatus(messages.filter(message => message.type === 'find.status').at(-1)?.payload, request);
            expect(status()).toEqual({ kind: 'results', total: 2, current: 1, coverage: 'complete' });
            runtime.onEnvelope({ v: 1, type: 'find.step', payload: { direction: 1 } });
            expect(status()).toMatchObject({ current: 2 });
            expect(Array.from(root.querySelectorAll('[data-rich-find]')).map(node => node.textContent).join('')).toBe('Retry nowRetry now');
            runtime.onEnvelope({ v: 1, type: 'find.close', payload: {} });
            expect(root.querySelectorAll('[data-rich-find]')).toHaveLength(0);
            expect(messages.filter(message => message.type === 'docChanged')).toHaveLength(0);
        } finally { runtime.destroy(); root.remove(); }
    });
});


describe('Rich WebView fenced examples', () => {
    it.each([
        { info: 'markdown', example: '```sh\nprintf ready\n```' },
        { info: 'markdown example=`foo`', example: '```js\nconsole.log(1);\n```\n\n~~~~~\nExample output' },
    ])('can reopen saved prose around a tilde-fenced example with $info', async ({ info, example }) => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.createElement('div');
        document.body.appendChild(root);
        const runtime = generatedApi.createRuntime({
            root,
            postEnvelope: (message) => messages.push(message),
            config: { readOnly: false, changeDebounceMs: 0 },
        });
        try {
            const doc = `Introduction\n\n~~~~~~${info}\n${example}\n~~~~~~\n\nOutro`;
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc } });
            root.querySelector('.ProseMirror p')!.firstChild!.nodeValue = 'Revised introduction';
            await vi.waitFor(() => expect(messages.find((message) => message.type === 'docChanged')?.payload)
                .toMatchObject({ doc: expect.stringContaining('Revised introduction') }));
            runtime.onEnvelope({ v: 1, type: 'requestDoc', payload: { requestId: 'save' } });
            const saved = messages.find((message) => message.type === 'docSnapshot')?.payload;
            expect(saved).toMatchObject({ requestId: 'save', doc: expect.any(String) });

            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: 'An unrelated document' } });
            runtime.onEnvelope({ v: 1, type: 'init', payload: saved });
            expect(Array.from(root.querySelectorAll('pre code')).map((block) => block.textContent)).toEqual([example]);
            expect(Array.from(root.querySelectorAll('p')).map((paragraph) => paragraph.textContent)).toContain('Outro');
        } finally {
            runtime.destroy();
            root.remove();
        }
    });
});

describe('Rich WebView slash keys', () => {
    it.each(['Escape', 'Enter', 'Tab'])('returns Enter to the editor after %s before the host replies', (lastMenuKey) => {
        const messages: Array<{ type: string; payload?: unknown }> = [];
        const root = document.createElement('div');
        document.body.appendChild(root);
        // jsdom provides the selection and key events but no caret geometry.
        const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
        const rangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
        const rect = new DOMRect(0, 0, 1, 16);
        Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect] });
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => rect });
        const runtime = generatedApi.createRuntime({
            root,
            postEnvelope: (message) => messages.push(message),
            config: { readOnly: false, changeDebounceMs: 0 },
        });
        const press = (key: string) => {
            const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            root.querySelector('.ProseMirror')!.dispatchEvent(event);
            return event.defaultPrevented;
        };
        try {
            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: '/zzzzzz' } });
            expect(messages.filter((message) => message.type === 'menuTriggerChanged').at(-1)?.payload)
                .toMatchObject({ query: 'zzzzzz' });
            for (const key of ['ArrowDown', 'ArrowUp', 'Escape', 'Tab']) expect(press(key)).toBe(false);
            press('Enter');
            expect(root.querySelectorAll('.ProseMirror p')).toHaveLength(2);
            expect(messages.filter((message) => message.type === 'menuTriggerKeyDown')).toEqual([]);

            runtime.onEnvelope({ v: 1, type: 'init', payload: { doc: '/h1' } });
            runtime.onEnvelope({ v: 1, type: 'menu.actionable', payload: { triggerKey: '1:8:zzzzzz' } });
            expect(press('ArrowDown')).toBe(false);
            runtime.onEnvelope({ v: 1, type: 'menu.actionable', payload: { triggerKey: '1:4:h1' } });
            expect(press('ArrowDown')).toBe(true);
            expect(press(lastMenuKey)).toBe(true);

            // Deliver the host's dismissal only after the next key reaches the editor.
            press('Enter');
            expect(Array.from(root.querySelectorAll('.ProseMirror p')).map((paragraph) => paragraph.textContent))
                .toEqual(['/h1', '']);
            expect(messages.filter((message) => message.type === 'menuTriggerKeyDown').map((message) => message.payload))
                .toMatchObject([{ key: 'ArrowDown' }, { key: lastMenuKey }]);
            runtime.onEnvelope({ v: 1, type: 'menu.actionable', payload: { triggerKey: null } });
        } finally {
            runtime.destroy();
            root.remove();
            if (rangeRects) Object.defineProperty(Range.prototype, 'getClientRects', rangeRects);
            else Reflect.deleteProperty(Range.prototype, 'getClientRects');
            if (rangeBounds) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeBounds);
            else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
        }
    });
});
