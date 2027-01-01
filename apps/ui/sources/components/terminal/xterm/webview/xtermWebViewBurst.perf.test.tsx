import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { Terminal } from '@xterm/xterm';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { buildXtermWebViewHtml } from './xtermWebViewHtml';
import { estimateUtf8ByteLength } from '../bytes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const postMessageSpy = vi.fn();
let lastWebViewProps: { onMessage?: (event: { nativeEvent: { data: string } }) => void } | null = null;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View' });
});

vi.mock('react-native-webview', () => ({
    WebView: React.forwardRef((props: Record<string, unknown>, ref: React.ForwardedRef<unknown>) => {
        lastWebViewProps = props as { onMessage?: (event: { nativeEvent: { data: string } }) => void };
        if (ref && typeof ref === 'object') {
            (ref as React.MutableRefObject<unknown>).current = {
                postMessage: postMessageSpy,
                requestFocus: vi.fn(),
            };
        }
        return React.createElement('WebView', props);
    }),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({ theme: { dark: true } });
});

vi.mock('./xtermWebViewAssets.generated', () => ({
    XTERM_WEBVIEW_CSS: '',
    requireXtermWebViewBundleAsset: () => 'xterm-burst-test-asset',
}));
vi.mock('expo-asset', () => ({
    Asset: {
        fromModule: (asset: string) => ({
            localUri: `file:///app/assets/${asset}`,
            downloadAsync: async () => {},
        }),
    },
}));

const { XtermWebViewSurface } = await import('./XtermWebViewSurface.native');
const { loadXtermWebViewRuntime } = await import('./xtermWebViewRuntime');
import type { XtermWebViewSurfaceHandle } from './XtermWebViewSurface.native';

const { File: ExpoFile } = await import('expo-file-system');
const burstRuntimeFile = new ExpoFile('file:///app/assets/xterm-burst-test-asset');
if (!burstRuntimeFile.exists) {
    await burstRuntimeFile.write(new TextEncoder().encode('/* offline xterm burst bundle */'));
}
await loadXtermWebViewRuntime();

afterEach(() => {
    standardCleanup();
    postMessageSpy.mockReset();
    lastWebViewProps = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

async function bootGuestWithDeferredWrites() {
    const html = buildXtermWebViewHtml({
        theme: { backgroundColor: '#000', textColor: '#fff', cursorColor: '#fff', selectionBackgroundColor: '#222', isDark: true },
        fontSizePx: 14,
        lineHeightPx: 18,
        maxChunkBytes: 64_000,
        allowCdnFallback: false,
    });
    const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error('WebView module script missing');

    const messages: Array<{ v: number; type: string; payload: Record<string, unknown> }> = [];
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const writes: Array<string | Uint8Array> = [];
    const pendingCallbacks: Array<() => void> = [];
    let rafCount = 0;
    const rafCallbacks: Array<() => void> = [];
    let terminal: Terminal | null = null;

    class DeferredParserTerminal extends Terminal {
        constructor(options: ConstructorParameters<typeof Terminal>[0]) {
            super(options);
            terminal = this;
        }
        open() {}
        focus() {}
        write(data: string | Uint8Array, callback?: () => void) {
            writes.push(data);
            super.write(data, () => {
                if (callback) pendingCallbacks.push(callback);
            });
        }
    }

    runInNewContext(script, {
        HAPPIER_XTERM_WEBVIEW: {
            Terminal: DeferredParserTerminal,
            FitAddon: class { activate() {} fit() {} dispose() {} },
        },
        window: {
            ReactNativeWebView: { postMessage: (raw: string) => messages.push(JSON.parse(raw)) },
            addEventListener: (name: string, fn: (event: unknown) => void) => {
                windowListeners.set(name, [...(windowListeners.get(name) ?? []), fn]);
            },
        },
        document: {
            getElementById: () => ({ addEventListener: () => {}, getBoundingClientRect: () => ({ width: 800, height: 600 }) }),
            addEventListener: () => {},
        },
        TextEncoder,
        TextDecoder,
        Uint8Array,
        atob,
        btoa,
        setTimeout: () => 1,
        clearTimeout: () => {},
        requestAnimationFrame: (cb: () => void) => {
            rafCount += 1;
            rafCallbacks.push(cb);
            return rafCount;
        },
        cancelAnimationFrame: () => {},
    });

    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    if (!terminal) throw new Error('Guest terminal did not boot');

    const send = (type: string, payload: unknown) => {
        for (const fn of windowListeners.get('message') ?? []) {
            fn({ data: JSON.stringify({ v: 1, type, payload }) });
        }
    };
    const drainAll = async () => {
        for (let guard = 0; guard < 20; guard += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
            const cbs = pendingCallbacks.splice(0);
            for (const cb of cbs) cb();
            const rafs = rafCallbacks.splice(0);
            for (const raf of rafs) raf();
            if (pendingCallbacks.length === 0 && rafCallbacks.length === 0) {
                await new Promise((resolve) => setTimeout(resolve, 10));
                if (pendingCallbacks.length === 0 && rafCallbacks.length === 0) break;
            }
        }
    };

    return {
        terminal: terminal as Terminal,
        writes,
        messages,
        send,
        drainAll,
        getRafCount: () => rafCount,
    };
}

describe('terminal xterm burst & WebView bridge cost contracts', () => {
    it('coalesces a 500-chunk text burst inside xterm WebView into <= 2 term.write calls with 0 rAF stalls', async () => {
        const guest = await bootGuestWithDeferredWrites();
        try {
            const burstSize = 500;
            for (let i = 0; i < burstSize; i += 1) {
                guest.send('write', { data: `line-${i}\r\n` });
            }
            await guest.drainAll();

            // Before: 500 term.write calls + 499 requestAnimationFrame stalls (~8.3s)!
            // After: first chunk starts immediately, remaining 499 coalesce into 1 write call with 0 rAF stalls.
            expect(guest.writes.length).toBeLessThanOrEqual(2);
            expect(guest.getRafCount()).toBe(0);

            // Verify final output actually landed in xterm's buffer.
            const buf = guest.terminal.buffer.active;
            let foundLast = false;
            for (let row = Math.max(0, buf.length - 5); row < buf.length; row += 1) {
                if (buf.getLine(row)?.translateToString(true).includes(`line-${burstSize - 1}`)) {
                    foundLast = true;
                }
            }
            expect(foundLast).toBe(true);
        } finally {
            guest.terminal.dispose();
        }
    });

    it('coalesces 200 writeBytes chunks inside xterm WebView into <= 2 term.write calls while emitting all 200 writeComplete ACKs in FIFO order', async () => {
        const guest = await bootGuestWithDeferredWrites();
        try {
            const encoder = new TextEncoder();
            const chunkCount = 200;
            let offset = 0;
            for (let i = 0; i < chunkCount; i += 1) {
                const text = `row-${i}\r\n`;
                const bytes = encoder.encode(text);
                const dataBase64 = Buffer.from(bytes).toString('base64');
                guest.send('writeBytes', {
                    terminalId: 'burst-term',
                    seq: i + 1,
                    byteOffset: offset,
                    byteLength: bytes.byteLength,
                    writeGeneration: 1,
                    dataBase64,
                });
                offset += bytes.byteLength;
            }
            await guest.drainAll();

            expect(guest.writes.length).toBeLessThanOrEqual(2);
            expect(guest.getRafCount()).toBe(0);

            const acks = guest.messages.filter((m) => m.type === 'writeComplete');
            expect(acks).toHaveLength(chunkCount);
            expect(acks[0]!.payload.seq).toBe(1);
            expect(acks[chunkCount - 1]!.payload.seq).toBe(chunkCount);
            expect(acks[chunkCount - 1]!.payload.ackedByteOffset).toBe(offset);
        } finally {
            guest.terminal.dispose();
        }
    });

    it('coalesces 200 rapid live write() calls on XtermWebViewSurface into <= 2 WebView.postMessage calls per animation frame', async () => {
        const rafQueue: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const ref = React.createRef<XtermWebViewSurfaceHandle>();
        const screen = await renderScreen(
            <XtermWebViewSurface
                ref={ref}
                fontSize={13}
                lineHeightPx={18}
                onInput={() => {}}
                onResize={() => {}}
                onReady={() => {}}
            />,
        );

        lastWebViewProps?.onMessage?.({ nativeEvent: { data: JSON.stringify({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } }) } });
        postMessageSpy.mockClear();

        for (let i = 0; i < 200; i += 1) {
            expect(ref.current!.write(`burst-${i}\n`)).toBe(true);
        }

        // Flush the single animation frame.
        while (rafQueue.length > 0) rafQueue.shift()?.(16);

        const writeMessages = postMessageSpy.mock.calls
            .map(([raw]) => JSON.parse(raw as string))
            .filter((msg) => msg.type === 'write');

        // Leading-edge chunk 0 sends immediately (0ms interactive latency); chunks 1..199 coalesce into 1 frame message.
        expect(writeMessages.length).toBeLessThanOrEqual(2);
        const combined = writeMessages.map((msg) => msg.payload.data).join('');
        expect(combined).toContain('burst-0\n');
        expect(combined).toContain('burst-199\n');

        await screen.unmount();
    });

    it('computes UTF-8 byte lengths with zero TextEncoder.encode allocations across ASCII, multibyte, and emoji strings', () => {
        const encoder = new TextEncoder();
        const samples = [
            '',
            'plain ascii line with numbers 1234567890\r\n',
            'café naïve résumé — Ω ≈ π',
            '日本語テキストと한국어',
            'rocket 🚀 family 👨‍👩‍👧‍👦 flag 🇨🇭',
            'unpaired high \uD83D and low \uDC00 surrogates',
        ];
        const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
        try {
            for (const sample of samples) {
                const actual = estimateUtf8ByteLength(sample);
                encodeSpy.mockClear();
                const expected = encoder.encode(sample).byteLength;
                expect(actual).toBe(expected);
            }
            // Reset and measure strictly estimateUtf8ByteLength calls.
            encodeSpy.mockClear();
            for (const sample of samples) {
                estimateUtf8ByteLength(sample);
            }
            expect(encodeSpy).toHaveBeenCalledTimes(0);
        } finally {
            encodeSpy.mockRestore();
        }
    });
});
