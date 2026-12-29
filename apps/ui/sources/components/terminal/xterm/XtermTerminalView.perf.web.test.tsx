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
const webglState = vi.hoisted(() => ({
    created: 0,
    disposed: 0,
    active: 0,
    contextLossCallbacks: [] as Array<() => void>,
    instances: [] as Array<{ disposed: boolean; dispose: () => void; triggerContextLoss: () => void }>,
}));

const terminalInstances: MockTerminal[] = [];
let deferWriteCallbacks = false;
const pendingWriteCallbacks: Array<() => void> = [];

class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    element: HTMLElement | null = null;
    textarea: HTMLTextAreaElement | null = null;
    disposed = false;
    buffer = {
        active: {
            cursorY: 0,
            baseY: 0,
            viewportY: 0,
            length: 24,
            type: 'normal',
            getLine: () => ({ translateToString: () => '' }),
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
    addons: Array<{ dispose?: () => void }> = [];

    constructor(options: Record<string, unknown> = {}) {
        this.options = options;
        terminalInstances.push(this);
    }

    loadAddon = vi.fn((addon: { dispose?: () => void }) => {
        this.addons.push(addon);
    });
    open = vi.fn((container: HTMLElement) => {
        this.element = container;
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
        if (!callback) return;
        if (deferWriteCallbacks) {
            pendingWriteCallbacks.push(callback);
            return;
        }
        callback();
    });
    dispose = vi.fn(() => {
        this.disposed = true;
        for (const addon of this.addons) addon.dispose?.();
    });
    onData = () => ({ dispose: vi.fn() });
    onBell = () => ({ dispose: vi.fn() });
    onCursorMove = () => ({ dispose: vi.fn() });
    onScroll = () => ({ dispose: vi.fn() });
    onResize = () => ({ dispose: vi.fn() });
    onSelectionChange = () => ({ dispose: vi.fn() });
    onWriteParsed = () => ({ dispose: vi.fn() });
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
        disposed = false;
        private listeners: Array<() => void> = [];
        constructor() {
            webglState.created += 1;
            webglState.active += 1;
            webglState.instances.push(this);
        }
        onContextLoss(cb: () => void) {
            this.listeners.push(cb);
            webglState.contextLossCallbacks.push(cb);
            return {
                dispose: () => {
                    this.listeners = this.listeners.filter((fn) => fn !== cb);
                },
            };
        }
        triggerContextLoss() {
            for (const cb of [...this.listeners]) cb();
        }
        dispose = vi.fn(() => {
            if (this.disposed) return;
            this.disposed = true;
            webglState.disposed += 1;
            webglState.active -= 1;
        });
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

// Preload the module graph during collection, outside test timeouts.
const { XtermTerminalView } = await import('./XtermTerminalView.web');

describe('XtermTerminalView.web performance & WebGL lifecycle', () => {
    let originalGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;

    beforeEach(() => {
        fitSpy.mockReset();
        webglState.created = 0;
        webglState.disposed = 0;
        webglState.active = 0;
        webglState.contextLossCallbacks.length = 0;
        webglState.instances.length = 0;
        terminalInstances.length = 0;
        pendingWriteCallbacks.length = 0;
        deferWriteCallbacks = false;

        originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        HTMLElement.prototype.getBoundingClientRect = vi.fn(() => ({
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            bottom: 320,
            right: 480,
            width: 480,
            height: 320,
            toJSON: () => ({}),
        })) as typeof HTMLElement.prototype.getBoundingClientRect;
    });

    afterEach(() => {
        HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
        vi.restoreAllMocks();
    });

    it('releases GPU WebGL contexts when retained terminals detach and restores on re-attach (12 dormant -> 0 active)', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const resources: Array<ReturnType<NonNullable<XtermTerminalHandle['captureResource']>>> = [];

        for (let i = 0; i < 12; i += 1) {
            const host = document.createElement('div');
            document.body.appendChild(host);
            const root = createRoot(host);
            const ref = React.createRef<XtermTerminalHandle>();
            await act(async () => {
                root.render(
                    <XtermTerminalView
                        ref={ref}
                        fontSize={14}
                        onInput={() => {}}
                        onResize={() => {}}
                        onReady={() => {}}
                    />,
                );
            });
            resources.push(ref.current!.captureResource!());
            await act(async () => {
                root.unmount();
            });
            host.remove();
        }

        // All 12 retained terminals are dormant: 0 GPU WebGL contexts may remain held.
        expect(webglState.active).toBe(0);

        // Re-attaching one retained terminal restores exactly 1 active WebGL context.
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await act(async () => {
            root.render(
                <XtermTerminalView
                    retainedResource={resources[0]}
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                />,
            );
        });
        expect(webglState.active).toBe(1);

        await act(async () => {
            root.unmount();
        });
        host.remove();
        expect(webglState.active).toBe(0);

        for (const resource of resources) resource.dispose();
        await new Promise((resolve) => setTimeout(resolve, 70));
    });

    it('disposes the WebGL addon immediately when the browser fires onContextLoss', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);

        await act(async () => {
            root.render(
                <XtermTerminalView
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                />,
            );
        });

        expect(webglState.active).toBe(1);
        expect(webglState.instances).toHaveLength(1);

        webglState.instances[0]!.triggerContextLoss();
        expect(webglState.instances[0]!.disposed).toBe(true);
        expect(webglState.active).toBe(0);

        await act(async () => {
            root.unmount();
            await new Promise((resolve) => setTimeout(resolve, 70));
        });
        host.remove();
    });

    it('does not run a redundant second fitAddon.fit() on initial mount when appearance props have not changed', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);

        await act(async () => {
            root.render(
                <XtermTerminalView
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                />,
            );
        });

        // One ready fit on initial mount (not a second duplicate fit from the appearance effect).
        expect(fitSpy).toHaveBeenCalledTimes(1);

        await act(async () => {
            root.unmount();
            await new Promise((resolve) => setTimeout(resolve, 70));
        });
        host.remove();
    });

    it('coalesces 100 rapid output chunks buffered in a single animation frame into 1 terminal.write call', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const rafCallbacks: FrameRequestCallback[] = [];
        const cancelRaf = vi.fn();
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        });
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(cancelRaf);

        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const ref = React.createRef<XtermTerminalHandle>();

        await act(async () => {
            root.render(
                <XtermTerminalView
                    ref={ref}
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                />,
            );
        });

        // Drain mount RAF.
        while (rafCallbacks.length > 0) rafCallbacks.shift()?.(0);
        terminalInstances[0]!.write.mockClear();

        for (let i = 0; i < 100; i += 1) {
            ref.current!.write(`line-${i}\n`);
        }

        // Flush the single scheduled animation frame.
        while (rafCallbacks.length > 0) rafCallbacks.shift()?.(16);

        expect(terminalInstances[0]!.write).toHaveBeenCalledTimes(1);
        const [writtenPayload] = terminalInstances[0]!.write.mock.calls[0]!;
        expect(writtenPayload).toContain('line-0\n');
        expect(writtenPayload).toContain('line-99\n');

        // Also verify detaching a retained terminal cancels any pending write RAF.
        const resource = ref.current!.captureResource!();
        ref.current!.write('after-capture\n');
        expect(rafCallbacks.length).toBeGreaterThan(0);
        cancelRaf.mockClear();

        await act(async () => {
            root.unmount();
        });
        expect(cancelRaf).toHaveBeenCalled();

        resource.dispose();
        host.remove();
        await new Promise((resolve) => setTimeout(resolve, 70));
    });
});
