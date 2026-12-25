import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';

import {
    BrowserIrohHomeTunnelWebSocket,
} from './homeTunnelWebSocket';
import {
    WEB_SOCKET_OPCODE,
    WebSocketFrameDecoder,
    encodeMaskedClientFrame,
} from './webSocketFrames';
import { computeWebSocketAccept } from './webSocketHandshake';
import { buildXtermWebViewHtml } from '@/components/terminal/xterm/webview/xtermWebViewHtml';
import { createBrowserLiveStreamWebCodecsAdapter } from '@/sync/domains/machines/peer/mediation/stream/webCodecs';
import {
    applyLocalServiceInventorySnapshot,
    createLocalServiceInventoryState,
    selectLocalServiceInventoryPresentationRows,
    type LocalServiceInventorySnapshot,
} from '@/sync/domains/local/services/inventory/store';

function encodeUnmaskedServerFrame(opcode: number, payload: Uint8Array): Uint8Array {
    const len = payload.length;
    const headerLen = len < 126 ? 2 : 4;
    const out = new Uint8Array(headerLen + len);
    out[0] = 0x80 | opcode;
    if (len < 126) {
        out[1] = len;
    } else {
        out[1] = 126;
        out[2] = (len >>> 8) & 0xff;
        out[3] = len & 0xff;
    }
    out.set(payload, headerLen);
    return out;
}

describe('W30-L UI Iroh WebSocket, Xterm WebView, WebCodecs & Local Services store cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('U1: BrowserIrohHomeTunnelWebSocket + WebSocketFrameDecoder avoid per-frame TextDecoder/TextEncoder/DataView and header buffer allocations', async () => {
        // Test WebSocketFrameDecoder + encodeMaskedClientFrame directly first.
        let dataViewConstructs = 0;
        const OrigDataView = globalThis.DataView;
        const TrackedDataView = new Proxy(OrigDataView, {
            construct(target, args, newTarget) {
                dataViewConstructs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        vi.stubGlobal('DataView', TrackedDataView);

        const mask = new Uint8Array([1, 2, 3, 4]);
        const smallPayload = new TextEncoder().encode('hello-iroh-frame');
        const mediumPayload = new Uint8Array(512).fill(65);
        for (let i = 0; i < 50; i += 1) {
            const f1 = encodeMaskedClientFrame(WEB_SOCKET_OPCODE.text, smallPayload, mask);
            const f2 = encodeMaskedClientFrame(WEB_SOCKET_OPCODE.binary, mediumPayload, mask);
            expect(f1.byteLength).toBe(2 + 4 + smallPayload.byteLength);
            expect(f2.byteLength).toBe(4 + 4 + mediumPayload.byteLength);
        }
        // Cost contract: zero DataView allocations for frames < 64KB.
        expect(dataViewConstructs).toBe(0);

        // Verify ByteQueue.discard + single-chunk take allocate zero Uint8Arrays when decoding frames.
        const serverBatchParts = Array.from({ length: 50 }, (_, i) =>
            encodeUnmaskedServerFrame(WEB_SOCKET_OPCODE.text, new TextEncoder().encode(`msg-${i}`)),
        );
        const totalBatchLen = serverBatchParts.reduce((sum, p) => sum + p.byteLength, 0);
        const batch = new Uint8Array(totalBatchLen);
        let offset = 0;
        for (const p of serverBatchParts) {
            batch.set(p, offset);
            offset += p.byteLength;
        }

        let uint8Allocations = 0;
        const OrigUint8Array = globalThis.Uint8Array;
        const TrackedUint8Array = new Proxy(OrigUint8Array, {
            construct(target, args, newTarget) {
                uint8Allocations += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        vi.stubGlobal('Uint8Array', TrackedUint8Array);
        const decoder = new WebSocketFrameDecoder();
        const decodedFrames = decoder.push(batch);
        vi.stubGlobal('Uint8Array', OrigUint8Array);

        expect(decodedFrames).toHaveLength(50);
        expect(uint8Allocations).toBe(0);

        // Now test BrowserIrohHomeTunnelWebSocket bidirectional text frames: zero TextDecoder/TextEncoder allocations.
        let decoderConstructs = 0;
        let encoderConstructs = 0;
        const OrigTextDecoder = globalThis.TextDecoder;
        const OrigTextEncoder = globalThis.TextEncoder;
        vi.stubGlobal('TextDecoder', new Proxy(OrigTextDecoder, {
            construct(target, args, newTarget) {
                decoderConstructs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        }));
        vi.stubGlobal('TextEncoder', new Proxy(OrigTextEncoder, {
            construct(target, args, newTarget) {
                encoderConstructs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        }));

        const inboundQueue: Array<{ bytes: Uint8Array; done: boolean }> = [];
        let readWaiter: ((res: { bytes: Uint8Array; done: boolean }) => void) | null = null;
        const pushInbound = (bytes: Uint8Array, done = false) => {
            if (readWaiter) {
                const resolve = readWaiter;
                readWaiter = null;
                resolve({ bytes, done });
            } else {
                inboundQueue.push({ bytes, done });
            }
        };
        const written: Uint8Array[] = [];
        let upgradeHandled = false;
        const ws = new BrowserIrohHomeTunnelWebSocket({
            url: 'ws://home.local/v1/updates/',
            endpointId: 'ep_w30l_1',
            randomBytes: (len) => new OrigUint8Array(len).fill(9),
            openStream: async () => ({
                streamId: 'stream-w30l',
                remoteEndpointId: 'ep_w30l_1',
                observedPath: 'unknown',
                write: async (chunk: Uint8Array) => {
                    written.push(chunk);
                    if (!upgradeHandled) {
                        upgradeHandled = true;
                        const text = new OrigTextDecoder().decode(chunk);
                        const keyMatch = /Sec-WebSocket-Key: ([^\r\n]+)/i.exec(text);
                        const accept = await computeWebSocketAccept(keyMatch![1]!);
                        pushInbound(new OrigTextEncoder().encode(
                            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
                        ));
                    }
                },
                read: async () => {
                    const next = inboundQueue.shift();
                    if (next) return next;
                    return await new Promise((resolve) => {
                        readWaiter = resolve;
                    });
                },
                finishWrite: async () => {},
                cancel: async () => {},
                close: async () => {},
            }),
        });

        await new Promise<void>((resolve) => {
            ws.onopen = () => resolve();
        });

        const received: unknown[] = [];
        ws.onmessage = (event) => received.push(event.data);

        // Reset counters after handshake so we measure steady-state per-frame traffic.
        decoderConstructs = 0;
        encoderConstructs = 0;

        for (let i = 0; i < 40; i += 1) {
            ws.send(`client-msg-${i}`);
            pushInbound(encodeUnmaskedServerFrame(
                WEB_SOCKET_OPCODE.text,
                new OrigTextEncoder().encode(`server-msg-${i}`),
            ));
        }
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(received).toHaveLength(40);
        expect(received[0]).toBe('server-msg-0');
        expect(received[39]).toBe('server-msg-39');
        expect(decoderConstructs).toBe(0);
        expect(encoderConstructs).toBe(0);
        ws.close();
    });

    it('U2: xtermWebViewHtml sendEnvelope fast-paths small bridge envelopes without TextEncoder/btoa or double JSON.stringify', () => {
        const html = buildXtermWebViewHtml({
            theme: {
                backgroundColor: '#000',
                textColor: '#fff',
                cursorColor: '#fff',
                selectionBackgroundColor: '#222',
                isDark: true,
            },
            fontSizePx: 14,
            lineHeightPx: 18,
            maxChunkBytes: 64_000,
            allowCdnFallback: false,
        });
        const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
        expect(script).toBeTruthy();

        // Extract up through sendEnvelope so we can exercise it directly in an isolated VM context.
        const helperEnd = script!.indexOf('function isBenignDisposedXtermRenderError');
        expect(helperEnd).toBeGreaterThan(0);
        const snippet = `${script!.slice(0, helperEnd)}\nglobalThis.__sendEnvelope = sendEnvelope;\n`;

        const posted: string[] = [];
        let btoaCalls = 0;
        let textEncoderConstructs = 0;
        let stringifyCalls = 0;
        const OrigTextEncoder = globalThis.TextEncoder;
        const sandbox = {
            window: {
                ReactNativeWebView: {
                    postMessage: (raw: string) => posted.push(raw),
                },
            },
            btoa: (input: string) => {
                btoaCalls += 1;
                return Buffer.from(input, 'binary').toString('base64');
            },
            atob: (input: string) => Buffer.from(input, 'base64').toString('binary'),
            TextEncoder: class TrackedEncoder {
                private readonly inner = new OrigTextEncoder();
                constructor() {
                    textEncoderConstructs += 1;
                }
                encode(text: string) {
                    return this.inner.encode(text);
                }
            },
            TextDecoder: globalThis.TextDecoder,
            Uint8Array: globalThis.Uint8Array,
            JSON: {
                parse: JSON.parse,
                stringify: (value: unknown) => {
                    stringifyCalls += 1;
                    return JSON.stringify(value);
                },
            },
        };
        runInNewContext(snippet, sandbox);
        const sendEnvelope = (sandbox as unknown as { __sendEnvelope: (env: unknown) => void }).__sendEnvelope;

        // Reset after module initialization (hoisted codec is allowed at most once on boot).
        textEncoderConstructs = 0;
        btoaCalls = 0;
        stringifyCalls = 0;

        for (let i = 0; i < 50; i += 1) {
            sendEnvelope({ v: 1, type: 'writeComplete', payload: { seq: i, ackedByteOffset: i * 128 } });
        }

        // Cost contract: zero btoa, zero per-message TextEncoder, and exactly 1 JSON.stringify per envelope (was 100).
        expect(btoaCalls).toBe(0);
        expect(textEncoderConstructs).toBe(0);
        expect(stringifyCalls).toBe(50);
        expect(posted).toHaveLength(50);
        expect(JSON.parse(posted[49]!)).toEqual({
            v: 1,
            type: 'writeComplete',
            payload: { seq: 49, ackedByteOffset: 49 * 128 },
        });

        // Real-behavior control: oversized envelope STILL chunks via base64 chunk frames.
        posted.length = 0;
        sendEnvelope({ v: 1, type: 'selection', payload: { text: 'x'.repeat(80_000) } });
        expect(posted.length).toBeGreaterThan(1);
        expect(JSON.parse(posted[0]!).type).toBe('chunk');
    });

    it('U3: WebCodecs adapter avoids resetting canvas.width/height and re-querying getContext on same-resolution frames', async () => {
        let outputCb: ((frame: { displayWidth: number; displayHeight: number; close: () => void }) => void) | null = null;
        class FakeVideoDecoder {
            constructor(init: { output: (frame: any) => void }) {
                outputCb = init.output;
            }
            configure() {}
            decode() {}
            close() {}
        }
        class FakeEncodedVideoChunk {
            constructor(_init: unknown) {}
        }

        let widthSets = 0;
        let heightSets = 0;
        let widthVal = 0;
        let heightVal = 0;
        let getContextCalls = 0;
        const drawImage = vi.fn();
        const fakeContext = { drawImage } as unknown as CanvasRenderingContext2D;
        const canvas = {
            get width() { return widthVal; },
            set width(v: number) { widthSets += 1; widthVal = v; },
            get height() { return heightVal; },
            set height(v: number) { heightSets += 1; heightVal = v; },
            getContext: () => {
                getContextCalls += 1;
                return fakeContext;
            },
        };

        const adapter = createBrowserLiveStreamWebCodecsAdapter({
            scope: { VideoDecoder: FakeVideoDecoder, EncodedVideoChunk: FakeEncodedVideoChunk },
            getCanvas: () => canvas,
        });
        await adapter.configure({ description: new Uint8Array([1, 0x64, 0, 0x28]) });

        const closeFrame = vi.fn();
        for (let i = 0; i < 60; i += 1) {
            const p = adapter.decode({ type: i === 0 ? 'keyframe' : 'delta', payload: new Uint8Array([0x65, i]) });
            outputCb!({ displayWidth: 1280, displayHeight: 720, close: closeFrame });
            await p;
        }
        // Resize control: resolution change MUST update canvas dimensions.
        const resizePromise = adapter.decode({ type: 'keyframe', payload: new Uint8Array([0x65, 99]) });
        outputCb!({ displayWidth: 1920, displayHeight: 1080, close: closeFrame });
        await resizePromise;

        expect(widthSets).toBe(2);
        expect(heightSets).toBe(2);
        expect(getContextCalls).toBe(1);
        expect(drawImage).toHaveBeenCalledTimes(61);
        expect(closeFrame).toHaveBeenCalledTimes(61);
        expect(canvas.width).toBe(1920);
        expect(canvas.height).toBe(1080);
    });

    it('U4: applyLocalServiceInventorySnapshot eliminates JSON.stringify on steady-state scan ticks while preserving presentation row identities', () => {
        const makeSnapshot = (tick: number, changedIndex = -1): LocalServiceInventorySnapshot => ({
            v: 1,
            machineId: 'machine_1',
            generatedAt: 10_000 + tick * 1_000,
            refreshState: 'idle',
            diagnostics: [],
            entries: Array.from({ length: 50 }, (_, i) => ({
                id: `svc_${i}`,
                machineId: 'machine_1',
                address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
                endpoint: {
                    scheme: 'http',
                    host: '127.0.0.1',
                    port: 3000 + i,
                    probeState: 'ready',
                    probedAt: 10_000 + tick * 1_000,
                },
                port: 3000 + i,
                protocol: 'tcp',
                detectedAt: 1_000,
                lastSeenAt: 10_000 + tick * 1_000,
                state: i === changedIndex ? 'stale' : 'listening',
                source: 'detected',
                labels: ['web'],
                confidence: 'high',
                processOwnershipConfidence: 'high',
                workspaceAssociationConfidence: 'high',
                diagnostics: [],
                presentation: { displayName: `App ${i}`, addressLabel: `localhost:${3000 + i}` },
            })),
        });

        let state = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(), makeSnapshot(0));
        const initialPresentation = selectLocalServiceInventoryPresentationRows(state);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let tick = 1; tick <= 10; tick += 1) {
            state = applyLocalServiceInventorySnapshot(state, makeSnapshot(tick));
        }

        // Cost contract: zero JSON.stringify across 10 ticks x 50 services (was ~2,020).
        expect(stringifySpy).toHaveBeenCalledTimes(0);
        // Real-behavior control: presentation array identity stays identical when only lastSeenAt/probedAt advance.
        expect(selectLocalServiceInventoryPresentationRows(state)).toBe(initialPresentation);

        // Real-change control: changing one row's state updates only that row's presentation identity.
        const changedState = applyLocalServiceInventorySnapshot(state, makeSnapshot(11, 7));
        const nextPresentation = selectLocalServiceInventoryPresentationRows(changedState);
        expect(nextPresentation).not.toBe(initialPresentation);
        expect(nextPresentation[0]).toBe(initialPresentation[0]);
        expect(nextPresentation[7]).not.toBe(initialPresentation[7]);
        expect(nextPresentation[7]?.state).toBe('stale');
    });
});
