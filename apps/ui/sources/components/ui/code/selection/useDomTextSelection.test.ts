// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web', select: (options: Record<string, unknown>) => options.web ?? options.default } });
});

const { readCodeLineFromDomNode, readMarkdownSourceLines, readDomCodeSelectionRange, useDomTextSelection } = await import('./useDomTextSelection');

describe('read-body selection lines', () => {
    it.each(['code', 'markdown'])('reads a whole %s block whose exclusive end is outside the reader', async (mode) => {
        const host = document.createElement('div');
        host.innerHTML = '<div><div id="reader-f:1" data-markdown-source-start="1" data-markdown-source-end="1"><span>alpha own sync139</span></div></div><p>foreign text</p>';
        document.body.append(host);
        const root = host.firstElementChild!;
        const text = root.querySelector('span')!.firstChild!;
        const range = document.createRange(); range.setStart(text, 0); range.setEnd(host.lastElementChild!, 0);
        const bounds = { left: 20, top: 200, width: 160, height: 20 };
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => bounds });
        Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [bounds] });
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
        const hook = await renderHook(() => useDomTextSelection({ rootRef: { current: root }, active: true,
            resolveLines: ({ startNode, endNode }) => mode === 'markdown'
                ? readMarkdownSourceLines(startNode, endNode)
                : (() => { const startLine = readCodeLineFromDomNode(startNode), endLine = readCodeLineFromDomNode(endNode);
                    return startLine && endLine ? { startLine, endLine } : null; })() }));
        try {
            expect(hook.getCurrent().getSelection()).toMatchObject({ startLine: 1, endLine: 1, text: 'alpha own sync139' });
            range.setEnd(host.lastElementChild!.firstChild!, 7);
            expect(hook.getCurrent().getSelection()).toBeNull();
        } finally { await hook.unmount(); selection.removeAllRanges(); host.remove(); }
    });
    it.each([
        { startLine: 3, text: 'Repeated paragraph', html: 'Repeated paragraph' },
        { startLine: 5, text: 'a bold word', html: 'a <strong>bold</strong> word' },
    ])('reads the rendered Markdown block at source line $startLine', async ({ startLine, text, html }) => {
        const root = document.createElement('div');
        root.innerHTML = '<p data-markdown-source-start="1" data-markdown-source-end="1">Repeated paragraph</p>'
            + `<p data-markdown-source-start="${startLine}" data-markdown-source-end="${startLine}">${html}</p>`;
        document.body.append(root);
        const range = document.createRange();
        range.selectNodeContents(root.lastElementChild!);
        const bounds = { left: 20, top: 200, width: 160, height: 20 };
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => bounds });
        Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [bounds] });
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const hook = await renderHook(() => useDomTextSelection({ rootRef: { current: root }, active: true,
            resolveLines: ({ startNode, endNode }) => readMarkdownSourceLines(startNode, endNode) }));
        try {
            expect(hook.getCurrent().getSelection()).toMatchObject({ startLine, endLine: startLine, sourceLinesMapped: true, text });
            root.lastElementChild!.removeAttribute('data-markdown-source-start');
            expect(hook.getCurrent().getSelection()).toMatchObject({ text });
            expect(hook.getCurrent().getSelection()?.sourceLinesMapped).toBeUndefined();
        } finally { await hook.unmount(); selection.removeAllRanges(); root.remove(); }
    });

    it('reads UTF-16 selection endpoints across syntax spans and refuses removed or foreign text', () => {
        const root = document.createElement('div');
        root.innerHTML = '<div data-code-line-kind="file" data-code-line-new="7"><span data-code-text="f:7"><span>😀 </span><span>target</span></span></div>';
        document.body.append(root);
        const text = root.querySelector('[data-code-text]')!.lastChild!.firstChild!;
        const range = document.createRange(); range.setStart(text, 1); range.setEnd(text, 5);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
        expect(readDomCodeSelectionRange(root)).toEqual({ start: { line: 6, character: 4 }, end: { line: 6, character: 8 } });
        expect(readDomCodeSelectionRange(document.createElement('div'))).toBeNull();
        root.firstElementChild!.removeAttribute('data-code-line-new');
        root.firstElementChild!.setAttribute('data-code-line-old', '7');
        expect(readDomCodeSelectionRange(root)).toBeNull();
        selection.removeAllRanges(); root.remove();
    });
    it.each(['document', 'shadow'])('keeps the exclusive format endpoint at column zero in the %s', (surface) => {
        const root = document.createElement('div');
        const host = document.createElement('diffs-container');
        const body = surface === 'shadow' ? host.attachShadow({ mode: 'open' }) : root;
        if (surface === 'shadow') root.append(host);
        body.innerHTML = '<div data-code-line-kind="file" data-code-line-new="7"><span>7</span><span data-code-text>alpha</span></div>'
            + '<div data-code-line-kind="file" data-code-line-new="8"><span>8</span><span data-code-text>beta</span></div>';
        document.body.append(root);
        const [start, end] = Array.from(body.querySelectorAll('[data-code-text]'), (node) => node.firstChild!);
        const range = document.createRange();
        const selection = window.getSelection()!;
        if (surface === 'shadow') {
            range.selectNode(host);
            Object.defineProperty(selection, 'getComposedRanges', {
                configurable: true,
                value: () => [{ startContainer: start, startOffset: 2, endContainer: end, endOffset: 0, collapsed: false }],
            });
        } else {
            range.setStart(start!, 2);
            range.setEnd(end!, 0);
        }
        selection.removeAllRanges();
        selection.addRange(range);
        try {
            expect(readDomCodeSelectionRange(root)).toEqual({ start: { line: 6, character: 2 }, end: { line: 7, character: 0 } });
        } finally {
            if (surface === 'shadow') Reflect.deleteProperty(selection, 'getComposedRanges');
            selection.removeAllRanges();
            root.remove();
        }
    });
    it('reads a text node\'s file line from its rendered code row', () => {
        const row = { id: ':r5:-f:23', parentElement: null, nodeType: 1 };
        const span = { id: '', parentElement: row, nodeType: 1 };
        const text = { parentElement: span, nodeType: 3 };
        expect(readCodeLineFromDomNode(text)).toBe(23);
        expect(readCodeLineFromDomNode({ parentElement: { id: 'pane', parentElement: null, nodeType: 1 }, nodeType: 3 })).toBeNull();
    });

});
