/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { XtermTerminalHandle } from './XtermTerminalView.web';
import './XtermTerminalView.web';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
            cursorY: 0, baseY: 0, viewportY: 0, length: 24, type: 'normal',
            getLine: () => ({ translateToString: () => '' }),
        },
        onBufferChange: () => ({ dispose: () => {} }),
    };
    parser = {
        registerCsiHandler: () => ({ dispose: () => {} }),
        registerOscHandler: () => ({ dispose: () => {} }),
        registerDcsHandler: () => ({ dispose: () => {} }),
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
    dispose = vi.fn(() => { this.disposed = true; });
    onData = vi.fn(() => ({ dispose: () => {} }));
    onBell = () => ({ dispose: vi.fn() });
    onCursorMove = vi.fn(() => ({ dispose: () => {} }));
    onScroll = vi.fn(() => ({ dispose: () => {} }));
    onResize = vi.fn(() => ({ dispose: () => {} }));
    onSelectionChange = vi.fn(() => ({ dispose: () => {} }));
    onWriteParsed = vi.fn(() => ({ dispose: () => {} }));
}

vi.mock('@xterm/xterm', () => ({
    Terminal: class {
        constructor(options: Record<string, unknown> = {}) {
            return new MockTerminal(options);
        }
    },
}));

vi.mock('@xterm/addon-fit', () => ({
    FitAddon: class { fit = vi.fn(); },
}));

vi.mock('@xterm/addon-web-links', () => ({
    WebLinksAddon: class {},
}));

vi.mock('@xterm/addon-webgl', () => ({
    WebglAddon: class {
        onContextLoss = () => ({ dispose: () => {} });
        dispose = vi.fn();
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

vi.mock('./ensureXtermStylesheet.web', () => ({
    ensureXtermStylesheet: () => {},
}));

async function forceGc(): Promise<void> {
    const gcFn = (globalThis as typeof globalThis & { gc?: () => void }).gc;
    if (typeof gcFn !== 'function') return;
    for (let i = 0; i < 6; i += 1) {
        gcFn();
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

describe('XtermTerminalView.web detach closure-ref release', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        terminalInstances.length = 0;
        pendingWriteCallbacks.length = 0;
        deferWriteCallbacks = false;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        container.remove();
    });

    it('clears onFindEngineRef, onWriteRejectedRef, and onWriteCompleteRef on detach so unmounted callbacks are never invoked again', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const ref = React.createRef<XtermTerminalHandle>();
        const onFindEngine = vi.fn();
        const onWriteComplete = vi.fn();
        const onWriteRejected = vi.fn();

        await act(async () => {
            root.render(
                <XtermTerminalView
                    ref={ref}
                    fontSize={14}
                    maxPendingWriteBytes={16}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                    onFindEngine={onFindEngine}
                    onWriteComplete={onWriteComplete}
                    onWriteRejected={onWriteRejected}
                />,
            );
        });

        const resource = ref.current?.captureResource?.();
        expect(resource).toBeDefined();
        if (!resource) return;

        // Unmount triggers detach(): onFindEngine(null) fires once.
        await act(async () => { root.render(null); });
        expect(onFindEngine).toHaveBeenCalledTimes(2); // initial find + detach null
        expect(onFindEngine).toHaveBeenLastCalledWith(null);

        // Late writes or rejects on the dormant resource must not invoke unmounted host callbacks.
        const runtimeHandle = (resource as unknown as { runtime: { handle: XtermTerminalHandle } }).runtime.handle;
        deferWriteCallbacks = true;
        runtimeHandle.writeBytes({
            terminalId: 't1',
            seq: 1,
            byteOffset: 0,
            writeGeneration: 1,
            bytes: new Uint8Array(64), // exceeds maxPendingWriteBytes=16 -> rejected
        });
        expect(onWriteRejected).not.toHaveBeenCalled();

        runtimeHandle.writeBytes({
            terminalId: 't1',
            seq: 2,
            byteOffset: 0,
            writeGeneration: 1,
            bytes: new Uint8Array(4),
        });
        for (const cb of pendingWriteCallbacks.splice(0)) cb();
        expect(onWriteComplete).not.toHaveBeenCalled();

        // Disposing the dormant resource later must NOT call the unmounted host onFindEngine(null) again.
        resource.dispose();
        expect(onFindEngine).toHaveBeenCalledTimes(2);
    });

    it('still delivers in-flight write completion after detach and then clears onWriteCompleteRef once settled', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const ref = React.createRef<XtermTerminalHandle>();
        const onWriteComplete = vi.fn();

        await act(async () => {
            root.render(
                <XtermTerminalView
                    ref={ref}
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                    onWriteComplete={onWriteComplete}
                />,
            );
        });

        deferWriteCallbacks = true;
        ref.current?.writeBytes({
            terminalId: 't-inflight',
            seq: 1,
            byteOffset: 0,
            writeGeneration: 1,
            bytes: new Uint8Array([0x61, 0x62]),
        });
        const resource = ref.current?.captureResource?.();
        expect(resource).toBeDefined();
        if (!resource) return;

        // Unmount while the write is still in flight.
        await act(async () => { root.render(null); });
        expect(onWriteComplete).not.toHaveBeenCalled();

        // Completing the in-flight write delivers once to the previous host and then releases the ref.
        for (const cb of pendingWriteCallbacks.splice(0)) cb();
        expect(onWriteComplete).toHaveBeenCalledTimes(1);

        // Any subsequent write while dormant must not call the old host callback.
        const runtimeHandle = (resource as unknown as { runtime: { handle: XtermTerminalHandle } }).runtime.handle;
        deferWriteCallbacks = false;
        runtimeHandle.writeBytes({
            terminalId: 't-inflight',
            seq: 2,
            byteOffset: 2,
            writeGeneration: 1,
            bytes: new Uint8Array([0x63]),
        });
        expect(onWriteComplete).toHaveBeenCalledTimes(1);

        resource.dispose();
    });

    it('releases Mount 1 and Mount 2 closure refs so unmounted callbacks become GC-collectible after detach', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const hasGc = typeof (globalThis as typeof globalThis & { gc?: () => void }).gc === 'function';

        const makeTrackedHandlers = () => {
            const payload = new Uint8Array(256 * 1024);
            const onFindEngine = () => { void payload.byteLength; };
            const onWriteComplete = () => { void payload.byteLength; };
            const onWriteRejected = () => { void payload.byteLength; };
            const onInput = () => { void payload.byteLength; };
            return {
                handlers: { onFindEngine, onWriteComplete, onWriteRejected, onInput },
                refs: {
                    payload: new WeakRef(payload),
                    onFindEngine: new WeakRef(onFindEngine),
                    onWriteComplete: new WeakRef(onWriteComplete),
                    onWriteRejected: new WeakRef(onWriteRejected),
                    onInput: new WeakRef(onInput),
                },
            };
        };

        let resource: ReturnType<NonNullable<XtermTerminalHandle['captureResource']>> | undefined;
        let mount1Refs!: ReturnType<typeof makeTrackedHandlers>['refs'];
        let mount2Refs!: ReturnType<typeof makeTrackedHandlers>['refs'];

        // Mount 1: create terminal, capture resource, unmount host root (detach).
        await (async () => {
            const host = document.createElement('div');
            document.body.appendChild(host);
            const mountRoot = createRoot(host);
            const ref = React.createRef<XtermTerminalHandle>();
            const tracked = makeTrackedHandlers();
            mount1Refs = tracked.refs;
            await act(async () => {
                mountRoot.render(
                    <XtermTerminalView
                        key="m1"
                        ref={ref}
                        fontSize={14}
                        onInput={tracked.handlers.onInput}
                        onResize={() => {}}
                        onReady={() => {}}
                        onFindEngine={tracked.handlers.onFindEngine}
                        onWriteComplete={tracked.handlers.onWriteComplete}
                        onWriteRejected={tracked.handlers.onWriteRejected}
                    />,
                );
            });
            resource = ref.current?.captureResource?.();
            await act(async () => { mountRoot.unmount(); });
            host.remove();
        })();

        expect(resource).toBeDefined();
        if (!resource) return;

        // Mount 2: reattach retained resource with fresh callbacks, then unmount host root (detach).
        await (async () => {
            const host = document.createElement('div');
            document.body.appendChild(host);
            const mountRoot = createRoot(host);
            const ref = React.createRef<XtermTerminalHandle>();
            const tracked = makeTrackedHandlers();
            mount2Refs = tracked.refs;
            await act(async () => {
                mountRoot.render(
                    <XtermTerminalView
                        key="m2"
                        ref={ref}
                        retainedResource={resource}
                        fontSize={14}
                        onInput={tracked.handlers.onInput}
                        onResize={() => {}}
                        onReady={() => {}}
                        onFindEngine={tracked.handlers.onFindEngine}
                        onWriteComplete={tracked.handlers.onWriteComplete}
                        onWriteRejected={tracked.handlers.onWriteRejected}
                    />,
                );
            });
            await act(async () => { mountRoot.unmount(); });
            host.remove();
        })();

        if (hasGc) {
            await forceGc();
            expect(mount1Refs.onFindEngine.deref(), 'Mount 1 onFindEngine leaked').toBeUndefined();
            expect(mount1Refs.onWriteComplete.deref(), 'Mount 1 onWriteComplete leaked').toBeUndefined();
            expect(mount1Refs.onWriteRejected.deref(), 'Mount 1 onWriteRejected leaked').toBeUndefined();
            expect(mount1Refs.onInput.deref(), 'Mount 1 onInput leaked').toBeUndefined();
            expect(mount1Refs.payload.deref(), 'Mount 1 payload closure leaked').toBeUndefined();

            expect(mount2Refs.onFindEngine.deref(), 'Mount 2 onFindEngine leaked').toBeUndefined();
            expect(mount2Refs.onWriteComplete.deref(), 'Mount 2 onWriteComplete leaked').toBeUndefined();
            expect(mount2Refs.onWriteRejected.deref(), 'Mount 2 onWriteRejected leaked').toBeUndefined();
            expect(mount2Refs.onInput.deref(), 'Mount 2 onInput leaked').toBeUndefined();
            expect(mount2Refs.payload.deref(), 'Mount 2 payload closure leaked').toBeUndefined();
        }

        resource.dispose();
    });
});
