import { describe, expect, it } from 'vitest';

import {
    buildCodeMirrorWebViewHtml,
    type CodeMirrorWebViewTheme,
} from '@/components/ui/code/editor/bridge/codemirrorWebViewHtml';
import { buildTiptapWebViewHtml } from '@/components/ui/markdown/editor/bridge/tiptapWebViewHtml';

type BridgeRuntimeHarness = Readonly<{
    sendEnvelope: (envelope: unknown) => void;
    decodeIncomingMessage: (raw: string) => unknown;
    posted: string[];
    counts: {
        textEncoderConstructs: number;
        textDecoderConstructs: number;
        btoaCalls: number;
        atobCalls: number;
        jsonStringifyCalls: number;
    };
}>;

function extractInlineBridgeHarness(html: string): BridgeRuntimeHarness {
    const startIdx = html.indexOf('function postRaw(');
    const endIdx = html.indexOf('function decodeIncomingMessage(');
    expect(startIdx).toBeGreaterThan(0);
    expect(endIdx).toBeGreaterThan(startIdx);
    const tail = html.slice(endIdx);
    const nextFuncOffset = tail.search(/\n\s{6}(?:function |const (?!pendingByMessageId)|let |window\.)/);
    expect(nextFuncOffset).toBeGreaterThan(0);
    const bridgeSource = html.slice(startIdx, endIdx + nextFuncOffset);

    const maxChunkMatch = /const MAX_CHUNK_BYTES = (\d+);/.exec(html);
    expect(maxChunkMatch).not.toBeNull();
    const maxChunkBytes = Number(maxChunkMatch![1]);

    const posted: string[] = [];
    const counts = {
        textEncoderConstructs: 0,
        textDecoderConstructs: 0,
        btoaCalls: 0,
        atobCalls: 0,
        jsonStringifyCalls: 0,
    };

    const RealTextEncoder = globalThis.TextEncoder;
    const RealTextDecoder = globalThis.TextDecoder;
    const InstrumentedTextEncoder = function (this: unknown) {
        counts.textEncoderConstructs += 1;
        return new RealTextEncoder();
    } as unknown as typeof TextEncoder;
    const InstrumentedTextDecoder = function (this: unknown, label?: string, options?: TextDecoderOptions) {
        counts.textDecoderConstructs += 1;
        return new RealTextDecoder(label, options);
    } as unknown as typeof TextDecoder;
    const instrumentedBtoa = (input: string) => {
        counts.btoaCalls += 1;
        return globalThis.btoa(input);
    };
    const instrumentedAtob = (input: string) => {
        counts.atobCalls += 1;
        return globalThis.atob(input);
    };
    const instrumentedJson = {
        parse: JSON.parse,
        stringify: ((...args: Parameters<typeof JSON.stringify>) => {
            counts.jsonStringifyCalls += 1;
            return JSON.stringify(...args);
        }) as typeof JSON.stringify,
    };
    const fakeWindow = {
        ReactNativeWebView: {
            postMessage: (value: string) => {
                posted.push(value);
            },
        },
    };

    const factory = new Function(
        'MAX_CHUNK_BYTES',
        'window',
        'TextEncoder',
        'TextDecoder',
        'btoa',
        'atob',
        'JSON',
        `${bridgeSource}\nreturn { sendEnvelope, decodeIncomingMessage };`,
    );
    const runtime = factory(
        maxChunkBytes,
        fakeWindow,
        InstrumentedTextEncoder,
        InstrumentedTextDecoder,
        instrumentedBtoa,
        instrumentedAtob,
        instrumentedJson,
    ) as {
        sendEnvelope: (envelope: unknown) => void;
        decodeIncomingMessage: (raw: string) => unknown;
    };

    return {
        sendEnvelope: runtime.sendEnvelope,
        decodeIncomingMessage: runtime.decodeIncomingMessage,
        posted,
        counts,
    };
}

const minimalCodeMirrorTheme: CodeMirrorWebViewTheme = {
    backgroundColor: '#000',
    widgetBackgroundColor: '#000',
    stickyBackgroundColor: '#000',
    textColor: '#fff',
    dividerColor: '#333',
    lineNumberColor: '#777',
    activeLineColor: '#111',
    selectionColor: '#0a84ff44',
    isDark: true,
    changeAddedColor: '#32d74b',
    changeDeletedColor: '#8e8e93',
    syntax: {
        defaultColor: '#fff',
        keywordColor: '#5ac8fa',
        stringColor: '#32d74b',
        commentColor: '#8e8e93',
        numberColor: '#bf5af2',
        functionColor: '#ffd60a',
    },
};

const minimalTiptapTheme = {
    isDark: true,
    backgroundColor: '#111111',
    textColor: '#eeeeee',
    secondaryTextColor: '#999999',
    accentColor: '#4488ff',
    dividerColor: '#333333',
    codeBackgroundColor: '#1b1b1b',
    selectionBackgroundColor: '#334455',
    surfaceHighestColor: '#222222',
} as unknown as Parameters<typeof buildTiptapWebViewHtml>[0]['theme'];

describe('W73 Pass #12 — WebView inline bridge HTML cost contracts', () => {
    it('CodeMirror WebView bridge skips TextEncoder/btoa and double JSON.stringify on unchunked envelopes, and reuses UTF-8 codecs on chunked traffic', () => {
        const html = buildCodeMirrorWebViewHtml({
            theme: minimalCodeMirrorTheme,
            wrapLines: true,
            showLineNumbers: true,
            changeDebounceMs: 120,
            maxChunkBytes: 16_000,
        });
        const harness = extractInlineBridgeHarness(html);

        const initialEncoders = harness.counts.textEncoderConstructs;
        const initialDecoders = harness.counts.textDecoderConstructs;
        expect(initialEncoders).toBeLessThanOrEqual(1);
        expect(initialDecoders).toBeLessThanOrEqual(1);

        for (let i = 0; i < 100; i += 1) {
            harness.sendEnvelope({
                v: 1,
                type: 'docChanged',
                payload: { seq: i, text: `line ${i}: const x = ${i * 2};` },
            });
        }

        expect(harness.posted).toHaveLength(100);
        expect(harness.counts.btoaCalls).toBe(0);
        expect(harness.counts.jsonStringifyCalls).toBe(100);
        expect(harness.counts.textEncoderConstructs).toBe(initialEncoders);

        const largeEnvelope = {
            v: 1,
            type: 'docSnapshot',
            payload: { text: 'hello 🚀 world — '.repeat(2_000) },
        };
        for (let r = 0; r < 5; r += 1) {
            harness.posted.length = 0;
            harness.sendEnvelope(largeEnvelope);
            expect(harness.posted.length).toBeGreaterThan(1);
            let decoded: unknown = null;
            for (const raw of harness.posted) {
                decoded = harness.decodeIncomingMessage(raw);
            }
            expect(decoded).toEqual(largeEnvelope);
        }
        expect(harness.counts.textEncoderConstructs).toBeLessThanOrEqual(1);
        expect(harness.counts.textDecoderConstructs).toBeLessThanOrEqual(1);
    });

    it('TipTap WebView bridge skips TextEncoder/btoa on unchunked envelopes and reuses UTF-8 codecs on chunked traffic', () => {
        const html = buildTiptapWebViewHtml({
            theme: minimalTiptapTheme,
            proseInset: { horizontal: 16, vertical: 12 },
            readOnly: false,
            changeDebounceMs: 120,
            maxChunkBytes: 16_000,
        });
        const harness = extractInlineBridgeHarness(html);

        const initialEncoders = harness.counts.textEncoderConstructs;
        const initialDecoders = harness.counts.textDecoderConstructs;
        expect(initialEncoders).toBeLessThanOrEqual(1);
        expect(initialDecoders).toBeLessThanOrEqual(1);

        for (let i = 0; i < 100; i += 1) {
            harness.sendEnvelope({
                v: 1,
                type: 'selectionChanged',
                payload: { from: i, to: i + 4 },
            });
        }

        expect(harness.posted).toHaveLength(100);
        expect(harness.counts.btoaCalls).toBe(0);
        expect(harness.counts.jsonStringifyCalls).toBe(100);
        expect(harness.counts.textEncoderConstructs).toBe(initialEncoders);

        const largeEnvelope = {
            v: 1,
            type: 'docSnapshot',
            payload: { markdown: '# Heading ✨\n\nParagraph text — '.repeat(1_500) },
        };
        for (let r = 0; r < 5; r += 1) {
            harness.posted.length = 0;
            harness.sendEnvelope(largeEnvelope);
            expect(harness.posted.length).toBeGreaterThan(1);
            let decoded: unknown = null;
            for (const raw of harness.posted) {
                decoded = harness.decodeIncomingMessage(raw);
            }
            expect(decoded).toEqual(largeEnvelope);
        }
        expect(harness.counts.textEncoderConstructs).toBeLessThanOrEqual(1);
        expect(harness.counts.textDecoderConstructs).toBeLessThanOrEqual(1);
    });
});
