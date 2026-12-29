/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { XtermTerminalHandle } from './XtermTerminalView.web';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fitSpy = vi.fn();
const terminalInstances: MockTerminal[] = [];

class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    element: HTMLElement | null = null;
    textarea: HTMLTextAreaElement | null = null;
    disposed = false;
    cursorMoved: (() => void) | null = null;
    scrolled: (() => void) | null = null;
    writeParsed: (() => void) | null = null;
    printedRows: Record<number, string> = {};
    buffer = {
        active: {
            cursorY: 0,
            baseY: 0,
            viewportY: 0,
            length: 24,
            type: 'normal',
            getLine: (row: number) => ({ translateToString: () => this.printedRows[row] ?? '' }),
        },
        onBufferChange: () => ({ dispose: vi.fn() }),
    };
    parser = {
        registerCsiHandler: vi.fn(() => ({ dispose: vi.fn() })),
        registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })),
        registerDcsHandler: vi.fn(() => ({ dispose: vi.fn() })),
    };
    _core = {
        viewport: { syncScrollArea: () => {} },
        _renderService: { _renderer: { value: {} } },
    };

    constructor(options: Record<string, unknown> = {}) {
        this.options = options;
        terminalInstances.push(this);
    }

    loadAddon = vi.fn();
    open = vi.fn((container: HTMLElement) => {
        this.element = container;
        const screen = document.createElement('div');
        screen.className = 'xterm-screen';
        container.appendChild(screen);
        this.textarea = document.createElement('textarea');
        container.appendChild(this.textarea);
    });
    focus = vi.fn();
    blur = vi.fn();
    clear = vi.fn();
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => '');
    getSelectionPosition = vi.fn(() => undefined);
    attachCustomKeyEventHandler = vi.fn();
    write = vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
    });
    dispose = vi.fn(() => {
        this.disposed = true;
    });
    onData = () => ({ dispose: vi.fn() });
    onBell = () => ({ dispose: vi.fn() });
    onCursorMove = (cb: () => void) => { this.cursorMoved = cb; return { dispose: vi.fn() }; };
    onScroll = (cb: () => void) => { this.scrolled = cb; return { dispose: vi.fn() }; };
    onResize = () => ({ dispose: vi.fn() });
    onSelectionChange = () => ({ dispose: vi.fn() });
    onWriteParsed = (cb: () => void) => { this.writeParsed = cb; return { dispose: vi.fn() }; };
}

vi.mock('@xterm/xterm', () => ({
    Terminal: class {
        constructor(options: Record<string, unknown> = {}) {
            return new MockTerminal(options);
        }
    },
}));

vi.mock('@xterm/addon-fit', () => ({
    FitAddon: class {
        fit = fitSpy;
        dispose() {}
    },
}));

vi.mock('@xterm/addon-web-links', () => ({
    WebLinksAddon: class {
        dispose() {}
    },
}));

vi.mock('@xterm/addon-webgl', () => ({
    WebglAddon: class {
        onContextLoss() { return { dispose() {} }; }
        dispose() {}
    },
}));

vi.mock('@xterm/addon-search', () => ({
    SearchAddon: class {
        activate() {}
        onDidChangeResults() { return { dispose() {} }; }
        findNext() { return false; }
        findPrevious() { return false; }
        clearDecorations() {}
        dispose() {}
    },
}));

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                surface: { base: '#000000', selected: '#333333' },
                text: { primary: '#ffffff' },
            },
        },
    });
});

const { XtermTerminalView } = await import('./XtermTerminalView.web');

describe('XtermTerminalView.web burst layout & preview cost contracts', () => {
    let originalGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;
    let rectCalls = 0;

    beforeEach(() => {
        fitSpy.mockReset();
        terminalInstances.length = 0;
        rectCalls = 0;
        originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        HTMLElement.prototype.getBoundingClientRect = vi.fn(() => {
            rectCalls += 1;
            return {
                x: 0,
                y: 0,
                top: 0,
                left: 0,
                bottom: 320,
                right: 480,
                width: 480,
                height: 320,
                toJSON: () => ({}),
            };
        }) as typeof HTMLElement.prototype.getBoundingClientRect;
    });

    afterEach(() => {
        HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
        vi.restoreAllMocks();
    });

    it('avoids repeated getBoundingClientRect reflows across 200 writeParsed/cursorMove/scroll events and defers preview decoding to frame flush', async () => {
        const rafQueue: FrameRequestCallback[] = [];
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

        const onCursorRowChange = vi.fn();
        const onContentHeightChange = vi.fn();
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const ref = React.createRef<XtermTerminalHandle>();

        await act(async () => {
            root.render(
                <XtermTerminalView
                    ref={ref}
                    testID="burst-xterm"
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                    onCursorRowChange={onCursorRowChange}
                    onContentHeightChange={onContentHeightChange}
                />,
            );
        });

        while (rafQueue.length > 0) rafQueue.shift()?.(0);
        const term = terminalInstances[0]!;
        rectCalls = 0;

        // Simulate 200 rapid writeParsed + cursorMove + scroll ticks without any resize.
        for (let i = 0; i < 200; i += 1) {
            term.buffer.active.cursorY = i % 24;
            term.writeParsed?.();
            term.cursorMoved?.();
            term.scrolled?.();
        }

        // Before: 200 * (1 + 2 + 2) = 1,000 synchronous getBoundingClientRect() reflows!
        // After: cached screen geometry means <= 2 layout reads total when no resize occurred.
        expect(rectCalls).toBeLessThanOrEqual(2);
        expect(onCursorRowChange).toHaveBeenCalled();
        expect(onContentHeightChange).toHaveBeenCalled();

        // Simulate a 200-chunk binary burst (~160 KB) in one animation frame: preview decoding must defer to rAF flush
        // and only decode the tail window, not all 200 chunks synchronously.
        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
        const encoder = new TextEncoder();
        let byteOffset = 0;
        for (let i = 0; i < 200; i += 1) {
            const bytes = encoder.encode(`chunk-${i}: ${'x'.repeat(700)}\r\n`);
            ref.current!.writeBytes({
                terminalId: 'burst-web',
                seq: i + 1,
                byteOffset,
                writeGeneration: 1,
                bytes,
            });
            byteOffset += bytes.byteLength;
        }
        // Before rAF flush: 0 TextDecoder.decode calls during enqueue!
        expect(decodeSpy).toHaveBeenCalledTimes(0);

        while (rafQueue.length > 0) rafQueue.shift()?.(16);
        // After rAF flush: only the trailing <= 16 KB chunks needed for the 4 KB preview are decoded (<< 200).
        expect(decodeSpy.mock.calls.length).toBeLessThanOrEqual(10);
        const previewAttr = host.querySelector('[data-testid="burst-xterm"]')?.getAttribute('data-happier-terminal-text') ?? '';
        expect(previewAttr).toContain('chunk-199:');
        expect(previewAttr.length).toBeLessThanOrEqual(4096);

        await act(async () => {
            root.unmount();
            await new Promise((resolve) => setTimeout(resolve, 70));
        });
        host.remove();
    });
});
