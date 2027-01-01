import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { Terminal } from '@xterm/xterm';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const postMessageSpy = vi.fn();
const requestFocusSpy = vi.fn();
let lastWebViewProps: any = null;
let webViewRenderCount = 0;

function requireWebViewSurfaceHandle(ref: React.RefObject<XtermWebViewSurfaceHandle | null>): XtermWebViewSurfaceHandle {
    if (!ref.current) {
        throw new Error('xterm WebView surface handle missing');
    }
    return ref.current;
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                            View: 'View',
                        }
    );
});

vi.mock('react-native-webview', () => ({
    WebView: React.forwardRef((props: any, ref: any) => {
        webViewRenderCount += 1;
        lastWebViewProps = props;
        if (ref) {
            ref.current = {
                postMessage: postMessageSpy,
                requestFocus: requestFocusSpy,
            };
        }
        return React.createElement('WebView', props, props.children);
    }),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            dark: true,
        },
    });
});

const runtimeAsset = vi.hoisted(() => ({ reads: 0, failCount: 0 }));
vi.mock('./xtermWebViewAssets.generated', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    requireXtermWebViewBundleAsset: () => 'xterm-native-test-asset',
}));
vi.mock('expo-asset', () => ({
    Asset: {
        fromModule: (asset: string) => ({
            localUri: `file:///app/assets/${asset}`,
            downloadAsync: async () => {
                runtimeAsset.reads += 1;
                if (runtimeAsset.failCount > 0) {
                    runtimeAsset.failCount -= 1;
                    throw new Error('xterm asset unavailable');
                }
            },
        }),
    },
}));

import { encodeChunkedEnvelope } from '@/components/ui/webview/bridge/chunkedBridge';
import { createTerminalStreamRuntime } from '@/sync/domains/terminal/stream/runtime';

import { XtermWebViewSurface } from './XtermWebViewSurface.native';
import type { XtermWebViewSurfaceHandle } from './XtermWebViewSurface.native';
import {
    clearLoadedXtermWebViewRuntime,
    loadXtermWebViewRuntime,
} from './xtermWebViewRuntime';
import { renderScreen } from '@/dev/testkit';


function emitEnvelope(envelope: any) {
    if (!lastWebViewProps?.onMessage) throw new Error('WebView onMessage missing');
    lastWebViewProps.onMessage({ nativeEvent: { data: JSON.stringify(envelope) } });
}

type NativeWebViewBootFailureHandler = 'onError' | 'onContentProcessDidTerminate' | 'onRenderProcessGone';

function emitNativeWebViewBootFailure(
    handlerName: NativeWebViewBootFailureHandler,
    webViewProps = lastWebViewProps,
) {
    const handler = webViewProps?.[handlerName];
    if (typeof handler !== 'function') throw new Error(`WebView ${handlerName} missing`);
    handler({ nativeEvent: {} });
}

function findPostedEnvelopeByType(type: string): any {
    for (const call of postMessageSpy.mock.calls) {
        const raw = call?.[0];
        if (typeof raw !== 'string') continue;
        try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.type === type) return parsed;
        } catch {
            // ignore
        }
    }
    return null;
}

function findPostedEnvelopePayloadByType(type: string): any {
    return findPostedEnvelopeByType(type)?.payload ?? null;
}

function writeBytesInput(input: Readonly<{
    terminalId: string;
    seq: number;
    byteOffset: number;
    bytes: Uint8Array;
    writeGeneration: number;
}>): Parameters<XtermWebViewSurfaceHandle['writeBytes']>[0] {
    return input as Parameters<XtermWebViewSurfaceHandle['writeBytes']>[0];
}

const nativeWebViewBootFailureCases = [
    { handlerName: 'onError', code: 'terminal_webview_load_error' },
    { handlerName: 'onContentProcessDidTerminate', code: 'terminal_webview_process_terminated' },
    { handlerName: 'onRenderProcessGone', code: 'terminal_webview_process_terminated' },
] as const satisfies readonly Readonly<{
    handlerName: NativeWebViewBootFailureHandler;
    code: string;
}>[];

describe('XtermWebViewSurface (native)', () => {
    beforeEach(async () => {
        runtimeAsset.reads = 0;
        runtimeAsset.failCount = 0;
        const { File } = await import('expo-file-system');
        const runtime = new File('file:///app/assets/xterm-native-test-asset');
        if (!runtime.exists) await runtime.write(new TextEncoder().encode('/* offline xterm bundle */'));
        await loadXtermWebViewRuntime();
    });

    it('keeps the read-only cursor hidden through the real HTML bridge without replacing retained output', async () => {
        postMessageSpy.mockReset();
        const ref = React.createRef<XtermWebViewSurfaceHandle>();
        const render = (readOnly: boolean) => <XtermWebViewSurface ref={ref} readOnly={readOnly} fontSize={14} lineHeightPx={18}
            onInput={() => {}} onResize={() => {}} onReady={() => {}} />;
        const screen = await renderScreen(render(true));
        const html: string = lastWebViewProps.source.html;
        const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
        if (!script) throw new Error('WebView module script missing');
        const listeners = new Map<string, (event: { data: string }) => void>();
        let terminal: Terminal | null = null;
        const parsed: Promise<void>[] = [];
        const cursorColorChanges: Array<Readonly<{ kind: 'set'; color: string }> | Readonly<{ kind: 'reset' }>> = [];
        // Only WebView layout is replaced; xterm's real options and byte parser remain active.
        class ParserTerminal extends Terminal {
            constructor(options: ConstructorParameters<typeof Terminal>[0]) {
                super(options);
                terminal = this;
                // Observe SDK delivery below the host policy without opening a canvas renderer.
                this.parser.registerOscHandler(12, (color) => { cursorColorChanges.push({ kind: 'set', color }); return false; });
                this.parser.registerOscHandler(112, () => { cursorColorChanges.push({ kind: 'reset' }); return false; });
            }
            open() {}
            focus() {}
            write(data: string | Uint8Array, callback?: () => void) {
                parsed.push(new Promise<void>((resolve) => super.write(data, () => { callback?.(); resolve(); })));
            }
        }
        // A program's own cursor overrides the host's option without replacing it, so xterm keeps it as a terminal mode.
        const programCursor = (value: Terminal) => (value as unknown as { _core: { coreService: {
            decPrivateModes: { cursorStyle: string | undefined; cursorBlink: boolean | undefined } } } })._core.coreService.decPrivateModes;
        const send = (raw: string) => {
            const listener = listeners.get('message');
            if (!listener) throw new Error('WebView host message listener missing');
            listener({ data: raw });
        };
        runInNewContext(script, {
            HAPPIER_XTERM_WEBVIEW: { Terminal: ParserTerminal, FitAddon: class { activate() {} fit() {} dispose() {} } },
            window: { ReactNativeWebView: { postMessage: () => {} },
                addEventListener: (name: string, listener: (event: { data: string }) => void) => listeners.set(name, listener) },
            document: { getElementById: () => ({ addEventListener: () => {},
                getBoundingClientRect: () => ({ width: 480, height: 320 }) }), addEventListener: () => {} },
            TextEncoder, TextDecoder, Uint8Array, atob, btoa, setTimeout: () => 1, clearTimeout: () => {},
        });
        await Promise.resolve();
        await Promise.resolve();
        const active = terminal as Terminal | null;
        if (!active) throw new Error('WebView terminal not booted');
        try {
            expect(active.options).toMatchObject({ cursorBlink: false, cursorStyle: 'bar', cursorInactiveStyle: 'none',
                disableStdin: true, theme: { cursor: '#00000000' } });
            postMessageSpy.mockImplementation(send);
            await act(async () => emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } }));
            requireWebViewSurfaceHandle(ref).write('\u001b[2 q\u001b]12;red\u0007\u001b]112;\u0007retained output', { intent: 'replay' });
            await Promise.all(parsed);
            expect(active.options.cursorStyle).toBe('bar');
            expect(programCursor(active).cursorStyle).toBeUndefined();
            expect(cursorColorChanges).toEqual([]);
            send(JSON.stringify({ v: 1, type: 'setTheme', payload: {
                backgroundColor: '#fff', textColor: '#000', cursorColor: '#000', selectionBackgroundColor: '#ddd',
            } }));
            expect(active.options).toMatchObject({ cursorBlink: false, cursorStyle: 'bar', cursorInactiveStyle: 'none',
                theme: { foreground: '#000', cursor: '#00000000' } });
            await screen.update(render(false));
            expect(lastWebViewProps.source.html).toBe(html);
            expect(active.options).toMatchObject({ cursorBlink: true, cursorStyle: 'block', cursorInactiveStyle: 'outline',
                disableStdin: false, theme: { cursor: '#000' } });
            requireWebViewSurfaceHandle(ref).write('\u001b[4 q\u001b]12;green\u0007\u001b]112;\u0007');
            await Promise.all(parsed);
            expect(programCursor(active).cursorStyle).toBe('underline');
            expect(cursorColorChanges).toEqual([{ kind: 'set', color: 'green' }, { kind: 'reset' }]);
            send(JSON.stringify({ v: 1, type: 'setTheme', payload: {
                backgroundColor: '#000', textColor: '#fff', cursorColor: '#fff', selectionBackgroundColor: '#333',
            } }));
            expect(programCursor(active)).toMatchObject({ cursorStyle: 'underline', cursorBlink: false });
            send(JSON.stringify({ v: 1, type: 'setFontSize', payload: { fontSizePx: 16, lineHeight: 1.35 } }));
            expect(programCursor(active).cursorStyle).toBe('underline');
            send(JSON.stringify({ v: 1, type: 'setReadOnly', payload: { readOnly: false } }));
            expect(programCursor(active).cursorStyle).toBe('underline');
            await screen.update(render(true));
            expect(active.options).toMatchObject({ cursorBlink: false, cursorInactiveStyle: 'none', disableStdin: true,
                theme: { cursor: '#00000000' } });
            expect(active.buffer.active.getLine(0)?.translateToString(true)).toBe('retained output');
        } finally {
            postMessageSpy.mockReset();
            active.dispose();
            await screen.unmount();
        }
    });

    it('publishes engine Find results, rejects a stale query reply and retires results on renderer recovery', async () => {
        postMessageSpy.mockClear();
        const ref = React.createRef<XtermWebViewSurfaceHandle>();
        const screen = await renderScreen(<XtermWebViewSurface ref={ref} fontSize={14} lineHeightPx={18}
            onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        await act(async () => { emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } }); });
        const find = requireWebViewSurfaceHandle(ref).find;
        expect(find).toBeDefined();
        if (!find) throw new Error('mounted xterm Find missing');
        await act(async () => { find.open(); find.setQuery('first'); });
        const first = findPostedEnvelopePayloadByType('find.set');
        postMessageSpy.mockClear();
        await act(async () => { find.setQuery('second'); });
        const second = findPostedEnvelopePayloadByType('find.set');
        await act(async () => { emitEnvelope({ v: 1, type: 'find.results', payload: { revision: second.revision,
            status: { kind: 'results', current: 1, total: 2, coverage: 'complete' }, retainedLines: 24 } }); });
        expect(find.status).toMatchObject({ kind: 'results', total: 2 });
        await act(async () => { emitEnvelope({ v: 1, type: 'find.results', payload: { revision: first.revision,
            status: { kind: 'results', current: 1, total: 9, coverage: 'complete' }, retainedLines: 24 } }); });
        expect(find.status).toMatchObject({ kind: 'results', total: 2 });
        await act(async () => { emitNativeWebViewBootFailure('onContentProcessDidTerminate'); });
        expect(find.getSnapshot().open).toBe(false);
        expect(find.status).toEqual({ kind: 'idle' });
        await screen.unmount();
    });
    it('buffers writes until ready and forwards input/resize', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const ref = React.createRef<XtermWebViewSurfaceHandle>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    ref,
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput,
                    onResize,
                    onReady,
                    bridgeMaxChunkBytes: 64_000,
                }));

        const handle = requireWebViewSurfaceHandle(ref);
        expect(typeof handle.write).toBe('function');
        expect(typeof handle.clear).toBe('function');

        // Buffer write before terminal is ready.
        handle.write('hello', { intent: 'replay' });
        expect(findPostedEnvelopeByType('write')).toBeNull();

        // Terminal reports ready; host should flush pending writes.
        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
        expect(onReady).toHaveBeenCalledWith(80, 24);

        expect(findPostedEnvelopeByType('write')).toEqual(
            expect.objectContaining({
                v: 1,
                type: 'write',
                payload: { data: 'hello', intent: 'replay' },
            }),
        );

        emitEnvelope({ v: 1, type: 'resize', payload: { cols: 90, rows: 30 } });
        expect(onResize).toHaveBeenCalledWith(90, 30);

        emitEnvelope({ v: 1, type: 'input', payload: { data: 'ls' } });
        expect(onInput).toHaveBeenCalledWith('ls');
    });

    it('forwards WebView paste envelopes through the shared host paste callback', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onPaste = vi.fn();
        const surfaceProps: React.ComponentProps<typeof XtermWebViewSurface> & Readonly<{
            onPaste: (text: string) => void;
        }> = {
            fontSize: 12,
            lineHeightPx: 18,
            onInput,
            onPaste,
            onResize: vi.fn(),
            onReady: vi.fn(),
            bridgeMaxChunkBytes: 64_000,
        };

        await renderScreen(React.createElement(XtermWebViewSurface, surfaceProps));

        emitEnvelope({
            v: 1,
            type: 'paste',
            payload: { text: 'first line\nsecond line' },
        });

        expect(onPaste).toHaveBeenCalledWith('first line\nsecond line');
        expect(onInput).not.toHaveBeenCalled();
    });

    it('forwards selection, clearing and explicit copy from the WebView', async () => {
        const onSelectionChange = vi.fn();
        const onCopySelection = vi.fn();
        await renderScreen(React.createElement(XtermWebViewSurface, {
            fontSize: 12,
            lineHeightPx: 18,
            onInput: vi.fn(),
            onCopySelection,
            onSelectionChange,
            onResize: vi.fn(),
            onReady: vi.fn(),
        }));

        emitEnvelope({ v: 1, type: 'selection', payload: { text: 'selected output' } });
        emitEnvelope({ v: 1, type: 'selection', payload: { text: null } });
        emitEnvelope({ v: 1, type: 'selection', payload: { text: '' } });
        expect(onSelectionChange.mock.calls).toEqual([['selected output'], ['']]);
        expect(onCopySelection).not.toHaveBeenCalled();

        emitEnvelope({ v: 1, type: 'copySelection', payload: { text: 'selected output' } });
        expect(onCopySelection).toHaveBeenCalledWith('selected output');
    });

    it('opts into native keyboard focus and requests WebView focus for ready and focus transitions', async () => {
        postMessageSpy.mockClear();
        requestFocusSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const ref = React.createRef<XtermWebViewSurfaceHandle>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    ref,
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput: vi.fn(),
                    onResize: vi.fn(),
                    onReady: vi.fn(),
                    bridgeMaxChunkBytes: 64_000,
                }));

        expect(lastWebViewProps?.keyboardDisplayRequiresUserAction).toBe(false);

        requireWebViewSurfaceHandle(ref).focus();
        expect(requestFocusSpy).toHaveBeenCalledTimes(1);
        expect(findPostedEnvelopeByType('focus')).toBeNull();

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
        expect(requestFocusSpy).toHaveBeenCalledTimes(2);
        postMessageSpy.mockClear();
        requestFocusSpy.mockClear();

        requireWebViewSurfaceHandle(ref).focus();
        expect(requestFocusSpy).toHaveBeenCalledTimes(1);
        expect(findPostedEnvelopeByType('focus')).toEqual(
            expect.objectContaining({
                v: 1,
                type: 'focus',
            }),
        );
    });

    it('buffers byte writes until ready and posts base64 byte payloads', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const ref = React.createRef<XtermWebViewSurfaceHandle>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    ref,
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput,
                    onResize,
                    onReady,
                    bridgeMaxChunkBytes: 64_000,
                }));

        const handle = requireWebViewSurfaceHandle(ref);
        expect(typeof handle.writeBytes).toBe('function');

        expect(handle.writeBytes(writeBytesInput({
            terminalId: 'native-terminal',
            seq: 3,
            byteOffset: 9,
            bytes: new Uint8Array([0x00, 0xff, 0x41, 0xc3, 0x28]),
            writeGeneration: 7,
        }))).toEqual({ status: 'queued' });
        expect(findPostedEnvelopeByType('writeBytes')).toBeNull();

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });

        const payload = findPostedEnvelopePayloadByType('writeBytes');
        expect(payload).toEqual(
            expect.objectContaining({
                terminalId: 'native-terminal',
                seq: 3,
                byteOffset: 9,
                byteLength: 5,
                dataBase64: 'AP9Bwyg=',
                writeGeneration: 7,
            }),
        );
    });

    it('measures pending text writes in UTF-8 bytes before accepting them', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const ref = React.createRef<XtermWebViewSurfaceHandle>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
            ref,
            fontSize: 12,
            lineHeightPx: 18,
            onInput: vi.fn(),
            onResize: vi.fn(),
            onReady: vi.fn(),
            bridgeMaxChunkBytes: 64_000,
            maxPendingWriteBytes: 3,
        }));

        const handle = requireWebViewSurfaceHandle(ref);

        expect(handle.write('éé')).toBe(false);
        expect(handle.write('é')).toBe(true);
        expect(handle.write('a')).toBe(true);
        expect(handle.write('b')).toBe(false);

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });

        const writeEnvelopes = postMessageSpy.mock.calls
            .map((call) => {
                try {
                    return JSON.parse(call[0]);
                } catch {
                    return null;
                }
            })
            .filter((message) => message?.type === 'write');

        expect(writeEnvelopes.map((message) => message.payload.data)).toEqual(['é', 'a']);
    });

    for (const failureCase of nativeWebViewBootFailureCases) {
        it(`retries then rejects queued bytes once after ${failureCase.handlerName} without advancing a parser ACK`, async () => {
            postMessageSpy.mockClear();
            lastWebViewProps = null;
            webViewRenderCount = 0;

            const onWriteComplete = vi.fn();
            const onRendererFailure = vi.fn();
            const ref = React.createRef<XtermWebViewSurfaceHandle>();

            await renderScreen(React.createElement(XtermWebViewSurface, {
                ref,
                fontSize: 12,
                lineHeightPx: 18,
                onInput: vi.fn(),
                onResize: vi.fn(),
                onReady: vi.fn(),
                onWriteComplete,
                onRendererFailure,
                bridgeMaxChunkBytes: 64_000,
            }));

            const runtime = createTerminalStreamRuntime({
                terminalId: 'native-pre-boot-failure',
                rendererId: 'xterm-webview',
                renderer: requireWebViewSurfaceHandle(ref),
                surfaceEpoch: 21,
            });
            const applied = runtime.applyFrames([{
                t: 'bytes',
                terminalId: 'native-pre-boot-failure',
                seq: 5,
                byteOffset: 40,
                byteLength: 2,
                bytes: new Uint8Array([0x41, 0x42]),
                source: 'byte-stream',
            }]);

            expect(applied).toMatchObject({
                status: 'active',
                acceptedByteOffset: null,
                rejectedByteOffset: null,
                queuedWrite: {
                    terminalId: 'native-pre-boot-failure',
                    seq: 5,
                    byteOffset: 40,
                    byteLength: 2,
                    ackedByteOffset: 42,
                    writeGeneration: 21,
                },
            });

            const initialWebViewProps = lastWebViewProps;
            const initialRenderCount = webViewRenderCount;
            await act(async () => {
                emitNativeWebViewBootFailure(failureCase.handlerName, initialWebViewProps);
            });

            expect(webViewRenderCount).toBeGreaterThan(initialRenderCount);
            expect(onRendererFailure).not.toHaveBeenCalled();
            expect(onWriteComplete).not.toHaveBeenCalled();

            const recoveredWebViewProps = lastWebViewProps;
            const recoveredRenderCount = webViewRenderCount;
            await act(async () => {
                emitNativeWebViewBootFailure(failureCase.handlerName, initialWebViewProps);
            });

            expect(webViewRenderCount).toBe(recoveredRenderCount);
            expect(onRendererFailure).not.toHaveBeenCalled();

            await act(async () => {
                emitNativeWebViewBootFailure(failureCase.handlerName, recoveredWebViewProps);
            });

            expect(onRendererFailure).toHaveBeenCalledWith({
                type: 'boot-retry-exhausted',
                code: failureCase.code,
                rejectedWrites: [{
                    terminalId: 'native-pre-boot-failure',
                    seq: 5,
                    byteOffset: 40,
                    byteLength: 2,
                    writeGeneration: 21,
                }],
            });
            expect(onRendererFailure).toHaveBeenCalledTimes(1);
            expect(onWriteComplete).not.toHaveBeenCalled();
        });
    }

    it('retries then rejects queued bytes once when a WebView never reports ready without advancing a parser ACK', async () => {
        vi.useFakeTimers();
        try {
            postMessageSpy.mockClear();
            lastWebViewProps = null;
            webViewRenderCount = 0;

            const onWriteComplete = vi.fn();
            const onRendererFailure = vi.fn();
            const ref = React.createRef<XtermWebViewSurfaceHandle>();

            await renderScreen(React.createElement(XtermWebViewSurface, {
                ref,
                fontSize: 12,
                lineHeightPx: 18,
                onInput: vi.fn(),
                onResize: vi.fn(),
                onReady: vi.fn(),
                onWriteComplete,
                onRendererFailure,
                bridgeMaxChunkBytes: 64_000,
            }));

            const runtime = createTerminalStreamRuntime({
                terminalId: 'native-ready-timeout',
                rendererId: 'xterm-webview',
                renderer: requireWebViewSurfaceHandle(ref),
                surfaceEpoch: 31,
            });
            const applied = runtime.applyFrames([{
                t: 'bytes',
                terminalId: 'native-ready-timeout',
                seq: 7,
                byteOffset: 64,
                byteLength: 2,
                bytes: new Uint8Array([0x43, 0x44]),
                source: 'byte-stream',
            }]);

            expect(applied.acceptedByteOffset).toBeNull();
            expect(applied.queuedWrite).toMatchObject({
                terminalId: 'native-ready-timeout',
                seq: 7,
                byteOffset: 64,
                byteLength: 2,
                ackedByteOffset: 66,
                writeGeneration: 31,
            });
            expect(vi.getTimerCount()).toBe(1);

            const initialRenderCount = webViewRenderCount;
            await act(async () => {
                await vi.advanceTimersToNextTimerAsync();
            });

            expect(webViewRenderCount).toBeGreaterThan(initialRenderCount);
            expect(onRendererFailure).not.toHaveBeenCalled();
            expect(onWriteComplete).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(1);

            await act(async () => {
                await vi.advanceTimersToNextTimerAsync();
            });

            expect(onRendererFailure).toHaveBeenCalledWith({
                type: 'boot-retry-exhausted',
                code: 'terminal_webview_ready_timeout',
                rejectedWrites: [{
                    terminalId: 'native-ready-timeout',
                    seq: 7,
                    byteOffset: 64,
                    byteLength: 2,
                    writeGeneration: 31,
                }],
            });
            expect(onRendererFailure).toHaveBeenCalledTimes(1);
            expect(onWriteComplete).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('clears WebView boot readiness timers after recovery, ready, and unmount', async () => {
        vi.useFakeTimers();
        try {
            postMessageSpy.mockClear();
            lastWebViewProps = null;
            webViewRenderCount = 0;

            const onRendererFailure = vi.fn();
            const rendered = await renderScreen(React.createElement(XtermWebViewSurface, {
                fontSize: 12,
                lineHeightPx: 18,
                onInput: vi.fn(),
                onResize: vi.fn(),
                onReady: vi.fn(),
                onRendererFailure,
                bridgeMaxChunkBytes: 64_000,
            }));

            expect(vi.getTimerCount()).toBe(1);

            const initialWebViewProps = lastWebViewProps;
            await act(async () => {
                emitNativeWebViewBootFailure('onError', initialWebViewProps);
            });

            expect(vi.getTimerCount()).toBe(1);

            const recoveredWebViewProps = lastWebViewProps;
            emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
            expect(vi.getTimerCount()).toBe(0);

            await act(async () => {
                rendered.tree.unmount();
            });
            expect(vi.getTimerCount()).toBe(0);

            await act(async () => {
                emitNativeWebViewBootFailure('onError', recoveredWebViewProps);
                emitNativeWebViewBootFailure('onError', recoveredWebViewProps);
            });

            await act(async () => {
                await vi.runAllTimersAsync();
            });
            expect(onRendererFailure).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('reports process loss immediately with the unacknowledged write from a ready page', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onWriteComplete = vi.fn();
        const onRendererFailure = vi.fn();
        const ref = React.createRef<XtermWebViewSurfaceHandle>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
            ref,
            fontSize: 12,
            lineHeightPx: 18,
            onInput: vi.fn(),
            onResize: vi.fn(),
            onReady: vi.fn(),
            onWriteComplete,
            onRendererFailure,
            bridgeMaxChunkBytes: 64_000,
        }));

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
        const runtime = createTerminalStreamRuntime({
            terminalId: 'native-reload',
            rendererId: 'xterm-webview',
            renderer: requireWebViewSurfaceHandle(ref),
            surfaceEpoch: 11,
        });

        const applied = runtime.applyFrames([{
            t: 'bytes',
            terminalId: 'native-reload',
            seq: 8,
            byteOffset: 24,
            byteLength: 2,
            bytes: new Uint8Array([0x41, 0x42]),
            source: 'byte-stream',
        }]);

        expect(applied).toMatchObject({
            status: 'active',
            acceptedByteOffset: null,
            rejectedByteOffset: null,
            queuedWrite: {
                terminalId: 'native-reload',
                seq: 8,
                byteOffset: 24,
                byteLength: 2,
                ackedByteOffset: 26,
                writeGeneration: 11,
            },
        });

        await act(async () => {
            emitNativeWebViewBootFailure('onRenderProcessGone');
        });

        expect(onWriteComplete).not.toHaveBeenCalled();
        expect(onRendererFailure).toHaveBeenCalledWith({
            type: 'ready-page-lost',
            code: 'terminal_webview_process_terminated',
            rejectedWrites: [{
                terminalId: 'native-reload',
                seq: 8,
                byteOffset: 24,
                byteLength: 2,
                writeGeneration: 11,
            }],
        });

        expect(requireWebViewSurfaceHandle(ref).writeBytes(writeBytesInput({
            terminalId: 'native-reload',
            seq: 9,
            byteOffset: 26,
            bytes: new Uint8Array([0x43]),
            writeGeneration: 11,
        }))).toBe(false);

        await act(async () => {
            emitEnvelope({ v: 1, type: 'bootError', payload: { code: 'terminal_boot_failed' } });
        });

        expect(onRendererFailure).toHaveBeenCalledTimes(1);

        emitEnvelope({
            v: 1,
            type: 'writeComplete',
            payload: {
                terminalId: 'native-reload',
                seq: 8,
                byteOffset: 24,
                byteLength: 2,
                ackedByteOffset: 26,
                writeGeneration: 11,
            },
        });

        expect(onWriteComplete).not.toHaveBeenCalled();
    });

    it('forwards only an exact queued WebView parser completion', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const onWriteComplete = vi.fn();
        const ref = React.createRef<XtermWebViewSurfaceHandle>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    ref,
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput,
                    onResize,
                    onReady,
                    onWriteComplete,
                    bridgeMaxChunkBytes: 64_000,
                }));

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
        expect(requireWebViewSurfaceHandle(ref).writeBytes(writeBytesInput({
            terminalId: 'native-terminal',
            seq: 4,
            byteOffset: 20,
            bytes: new Uint8Array([0x41, 0x42, 0x43, 0x44, 0x45, 0x46]),
            writeGeneration: 17,
        }))).toEqual({ status: 'queued' });

        emitEnvelope({
            v: 1,
            type: 'writeComplete',
            payload: {
                terminalId: 'native-terminal',
                seq: 4,
                byteOffset: 20,
                byteLength: 6,
                ackedByteOffset: 26,
                writeGeneration: 18,
            },
        });

        expect(onWriteComplete).not.toHaveBeenCalled();

        emitEnvelope({
            v: 1,
            type: 'writeComplete',
            payload: {
                terminalId: 'native-terminal',
                seq: 4,
                byteOffset: 20,
                byteLength: 6,
                ackedByteOffset: 26,
                writeGeneration: 17,
            },
        });

        expect(onWriteComplete).toHaveBeenCalledWith({
            terminalId: 'native-terminal',
            seq: 4,
            byteOffset: 20,
            byteLength: 6,
            ackedByteOffset: 26,
            writeGeneration: 17,
        });
    });

    it('decodes chunked incoming messages', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput,
                    onResize,
                    onReady,
                    bridgeMaxChunkBytes: 1_000,
                }));

        const chunks = encodeChunkedEnvelope({
            envelope: { v: 1, type: 'input', payload: { data: 'chunked' } },
            maxChunkBytes: 30,
            messageId: 'm-input',
        });

        for (const msg of chunks) {
            emitEnvelope(msg);
        }

        expect(onInput).toHaveBeenCalledWith('chunked');
    });

    it('keeps the ready page and its writes when the font and failure callback change', async () => {
        vi.useFakeTimers();
        try {
            const ref = React.createRef<XtermWebViewSurfaceHandle>();
            const props = { ref, fontSize: 12, lineHeightPx: 18, onInput: vi.fn(), onResize: vi.fn(), onReady: vi.fn() };
            const screen = await renderScreen(<XtermWebViewSurface {...props} onRendererFailure={vi.fn()} />);
            const source = lastWebViewProps.source;
            await act(async () => emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } }));
            const failure = vi.fn();
            postMessageSpy.mockClear();
            await screen.update(<XtermWebViewSurface {...props}
                fontSize={14} lineHeightPx={21} onRendererFailure={failure} />);
            expect(findPostedEnvelopePayloadByType('setFontSize')).toMatchObject({ fontSizePx: 14, lineHeight: 1.5 });
            requireWebViewSurfaceHandle(ref).write('still ready', { intent: 'replay' });
            await act(async () => { await vi.advanceTimersByTimeAsync(10_001); });

            expect(lastWebViewProps.source).toBe(source);
            expect(findPostedEnvelopePayloadByType('write')).toMatchObject({ data: 'still ready' });
            expect(props.onReady).toHaveBeenCalledTimes(1);
            expect(failure).not.toHaveBeenCalled();
            await screen.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('leaves a ready page mounted when only the failure callback changes', async () => {
        vi.useFakeTimers();
        try {
            const ref = React.createRef<XtermWebViewSurfaceHandle>();
            const props = { ref, fontSize: 12, lineHeightPx: 18, onInput: vi.fn(), onResize: vi.fn(), onReady: vi.fn() };
            const screen = await renderScreen(<XtermWebViewSurface {...props} onRendererFailure={vi.fn()} />);
            await act(async () => emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } }));
            const before = lastWebViewProps.source;
            const latestFailure = vi.fn();
            await screen.update(<XtermWebViewSurface {...props} onRendererFailure={latestFailure} />);
            await act(async () => { await vi.advanceTimersByTimeAsync(10_001); });
            postMessageSpy.mockClear();
            requireWebViewSurfaceHandle(ref).write('still ready', { intent: 'replay' });
            expect(findPostedEnvelopePayloadByType('write')).toMatchObject({ data: 'still ready' });
            expect(lastWebViewProps.source).toBe(before);
            expect(props.onReady).toHaveBeenCalledTimes(1);
            expect(latestFailure).not.toHaveBeenCalled();
            await act(async () => emitNativeWebViewBootFailure('onContentProcessDidTerminate'));
            expect(latestFailure).toHaveBeenCalledWith(expect.objectContaining({ type: 'ready-page-lost' }));
            await screen.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('reloads the WebView once when the embedded terminal reports a boot error', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const ref = React.createRef<XtermWebViewSurfaceHandle>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
            ref,
            fontSize: 12,
            lineHeightPx: 18,
            onInput,
            onResize,
            onReady,
            bridgeMaxChunkBytes: 64_000,
        }));

        const initialRenderCount = webViewRenderCount;
        requireWebViewSurfaceHandle(ref).write('queued while booting');
        await act(async () => {
            emitEnvelope({ v: 1, type: 'bootError', payload: { code: 'terminal_boot_failed' } });
        });

        expect(webViewRenderCount).toBeGreaterThan(initialRenderCount);
        expect(onReady).not.toHaveBeenCalled();

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });

        expect(onReady).toHaveBeenCalledWith(80, 24);
        expect(findPostedEnvelopeByType('write')).toEqual(
            expect.objectContaining({
                v: 1,
                type: 'write',
                payload: { data: 'queued while booting' },
            }),
        );
    });

    it('forwards embedded xterm link activations to the host link policy handler', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const onLink = vi.fn();

        await renderScreen(React.createElement(XtermWebViewSurface, {
            fontSize: 12,
            lineHeightPx: 18,
            onInput,
            onResize,
            onReady,
            onLink,
            bridgeMaxChunkBytes: 64_000,
        }));

        emitEnvelope({ v: 1, type: 'link', payload: { url: 'https://example.com/docs' } });

        expect(onLink).toHaveBeenCalledWith('https://example.com/docs');
    });

    it('mounts once on cold runtime load, reloads after shedding, falls back to CDN in dev, and retries/fails closed in prod', async () => {
        clearLoadedXtermWebViewRuntime();
        runtimeAsset.reads = 0;
        runtimeAsset.failCount = 0;
        webViewRenderCount = 0;
        lastWebViewProps = null;

        // Concurrent cold loads share one packaged-asset read.
        const [a, b] = await Promise.all([loadXtermWebViewRuntime(), loadXtermWebViewRuntime()]);
        expect(a).toBe('/* offline xterm bundle */');
        expect(b).toBe(a);
        expect(runtimeAsset.reads).toBe(1);

        // Shedding clears cache and cold mount renders WebView once with offline bundle.
        expect(clearLoadedXtermWebViewRuntime()).toBe(true);
        const coldScreen = await renderScreen(
            <XtermWebViewSurface fontSize={12} lineHeightPx={18} onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} />,
        );
        try {
            await vi.waitFor(() => expect(webViewRenderCount).toBe(1));
            expect(lastWebViewProps?.source?.html).toContain('/* offline xterm bundle */');
            expect(lastWebViewProps?.source?.html).not.toContain('cdn.jsdelivr.net');
            expect(runtimeAsset.reads).toBe(2);
        } finally {
            await coldScreen.unmount();
        }

        // Dev mode (__DEV__ undefined/true): asset read failure falls back to CDN ESM.
        clearLoadedXtermWebViewRuntime();
        runtimeAsset.failCount = 1;
        webViewRenderCount = 0;
        lastWebViewProps = null;
        const devFallbackScreen = await renderScreen(
            <XtermWebViewSurface fontSize={12} lineHeightPx={18} onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} />,
        );
        try {
            await vi.waitFor(() => expect(webViewRenderCount).toBe(1));
            expect(lastWebViewProps?.source?.html).toContain('cdn.jsdelivr.net');
        } finally {
            await devFallbackScreen.unmount();
        }

        // Production mode (__DEV__ === false): transient read failure retries once and recovers offline;
        // repeated read failure exhausts retry and reports renderer failure without mounting a broken WebView.
        const originalDev = (globalThis as { __DEV__?: unknown }).__DEV__;
        (globalThis as { __DEV__?: unknown }).__DEV__ = false;
        try {
            clearLoadedXtermWebViewRuntime();
            runtimeAsset.failCount = 1;
            webViewRenderCount = 0;
            lastWebViewProps = null;
            const onFailureRecovered = vi.fn();
            const prodRecovered = await renderScreen(
                <XtermWebViewSurface fontSize={12} lineHeightPx={18} onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} onRendererFailure={onFailureRecovered} />,
            );
            try {
                await vi.waitFor(() => expect(webViewRenderCount).toBe(1));
                expect(lastWebViewProps?.source?.html).toContain('/* offline xterm bundle */');
                expect(onFailureRecovered).not.toHaveBeenCalled();
            } finally {
                await prodRecovered.unmount();
            }

            clearLoadedXtermWebViewRuntime();
            runtimeAsset.failCount = 5;
            webViewRenderCount = 0;
            lastWebViewProps = null;
            const onFailureExhausted = vi.fn();
            const failedRef = React.createRef<XtermWebViewSurfaceHandle>();
            const prodFailed = await renderScreen(
                <XtermWebViewSurface ref={failedRef} fontSize={12} lineHeightPx={18} bridgeMaxChunkBytes={64_000} onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} onRendererFailure={onFailureExhausted} />,
            );
            try {
                // Queue a byte write before asset read exhausts its retry; rejectedWrites must report it.
                const queued = failedRef.current?.writeBytes(writeBytesInput({
                    terminalId: 'term-asset-fail',
                    seq: 1,
                    byteOffset: 0,
                    bytes: new Uint8Array([65, 66]),
                    writeGeneration: 1,
                }));
                await vi.waitFor(() => expect(onFailureExhausted).toHaveBeenCalledWith(expect.objectContaining({
                    type: 'boot-retry-exhausted',
                    code: 'terminal_webview_load_error',
                })));
                if (queued) {
                    expect(onFailureExhausted.mock.calls[0]?.[0]?.rejectedWrites).toEqual([
                        expect.objectContaining({ terminalId: 'term-asset-fail', seq: 1, byteLength: 2 }),
                    ]);
                }
                expect(webViewRenderCount).toBe(0);

                // Changing bridgeMaxChunkBytes resets failure state and retries runtime loading cleanly.
                runtimeAsset.failCount = 0;
                await prodFailed.update(
                    <XtermWebViewSurface ref={failedRef} fontSize={12} lineHeightPx={18} bridgeMaxChunkBytes={32_000} onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} onRendererFailure={onFailureExhausted} />,
                );
                await vi.waitFor(() => expect(webViewRenderCount).toBe(1));
                expect(lastWebViewProps?.source?.html).toContain('/* offline xterm bundle */');
            } finally {
                await prodFailed.unmount();
            }
        } finally {
            (globalThis as { __DEV__?: unknown }).__DEV__ = originalDev;
        }
    });
});
