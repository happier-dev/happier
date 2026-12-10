import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counters = vi.hoisted(() => ({
    tauriWindowImported: 0,
    tauriNotificationImported: 0,
    tauriCoreImportAttempts: 0,
    failNextTauriCoreImport: false,
    canonicalBase64DecodeCalls: 0,
    canonicalBase64EncodeCalls: 0,
    audioFrameListener: null as ((event: Record<string, unknown>) => void) | null,
}));

vi.mock('@tauri-apps/api/window', () => {
    counters.tauriWindowImported += 1;
    return {
        getCurrentWindow: () => ({ label: 'main' }),
    };
});

vi.mock('@tauri-apps/plugin-notification', () => {
    counters.tauriNotificationImported += 1;
    return {
        isPermissionGranted: vi.fn(async () => true),
        requestPermission: vi.fn(async () => 'granted'),
        sendNotification: vi.fn(),
    };
});

vi.mock('@tauri-apps/api/core', () => {
    counters.tauriCoreImportAttempts += 1;
    if (counters.failNextTauriCoreImport) {
        counters.failNextTauriCoreImport = false;
        throw new Error('transient_tauri_core_import_failure');
    }
    return {
        invoke: vi.fn(async () => null),
    };
});

vi.mock('@happier-dev/audio-stream-native', () => ({
    getSharedVoicePcmCapture: () => ({
        acquire: async (opts: { onFrame: (event: Record<string, unknown>) => Promise<void> }) => {
            counters.audioFrameListener = (ev) => { void opts.onFrame(ev); };
            return {
                release: async () => {},
                finish: async () => {},
                waitForDrain: async () => {},
            };
        },
        releaseUnusedCapture: async () => {},
    }),
}));

vi.mock('@/encryption/base64', async (original) => {
    const actual = await original<typeof import('@/encryption/base64')>();
    return {
        ...actual,
        decodeBase64: (...args: Parameters<typeof actual.decodeBase64>) => {
            counters.canonicalBase64DecodeCalls += 1;
            return actual.decodeBase64(...args);
        },
        encodeBase64: (...args: Parameters<typeof actual.encodeBase64>) => {
            counters.canonicalBase64EncodeCalls += 1;
            return actual.encodeBase64(...args);
        },
    };
});

import { createVoiceRuntimeLevelStore } from '@/voice/runtime/levels/voiceRuntimeLevelStore';
import { createTauriPluginUiPersistentArtifactStore } from '@/sync/domains/plugins/ui/artifactByteCache.tauri';
import { createDesktopBrowserAnnotationCaptureProvider } from '@/sync/domains/browser/context/desktopAnnotationProvider';
import { captureDesktopBrowserSnapshot } from '@/sync/domains/browser/adapters/desktopWebViewBridge';
import { DaemonVoiceInferenceClient } from './DaemonVoiceInferenceClient';
import { createDaemonSpeechPcmCapture } from './DaemonSpeechPcmCapture.native';

const globals = globalThis as unknown as Record<string, unknown>;

describe('W70-MOBILE-NATIVE-P10 — Voice Audio & Tauri Desktop IPC Cost Contracts', () => {
    beforeEach(() => {
        counters.tauriCoreImportAttempts = 0;
        counters.failNextTauriCoreImport = false;
        counters.canonicalBase64DecodeCalls = 0;
        counters.canonicalBase64EncodeCalls = 0;
        counters.audioFrameListener = null;
        delete globals.__TAURI_INTERNALS__;
        delete globals.__TAURI__;
        delete globals.window;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        delete globals.__TAURI_INTERNALS__;
        delete globals.__TAURI__;
        delete globals.window;
    });

    it('C8: DaemonVoiceInferenceClient & DaemonSpeechPcmCapture.native route base64 through canonical @/encryption/base64 without atob or trim churn', async () => {
        const audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02, 0x03, 0x04]);
        const audioBase64 = Buffer.from(audioBytes).toString('base64');
        let segIdx = 0;
        const client = new DaemonVoiceInferenceClient({
            isRuntimeFeatureEnabled: async () => true,
            resolveVoiceHomeDaemonMachineId: () => 'machine-1',
            resolveDiagnosticsCaptureContext: () => undefined,
            machineRpcWithServerScope: (async (req: Readonly<{ method: string; payload: unknown }>) => {
                if (String(req.method).includes('tts.stream.start')) {
                    return {
                        ok: true,
                        requestId: (req.payload as { requestId: string }).requestId,
                        streamId: 's1',
                        generation: 1,
                        segmentCount: 3,
                        output: { codec: 'wav', mimeType: 'audio/wav' },
                    };
                }
                if (segIdx < 3) {
                    const idx = segIdx++;
                    return {
                        ok: true,
                        streamId: 's1',
                        generation: 1,
                        event: {
                            type: 'segment',
                            streamId: 's1',
                            generation: 1,
                            segmentId: `seg-${idx}`,
                            segmentIndex: idx,
                            segmentCount: 3,
                            text: 'hello',
                            textRange: { start: 0, end: 5 },
                            textHash: `h${idx}`,
                            audio: { contentBase64: audioBase64, sizeBytes: audioBytes.byteLength },
                            output: { codec: 'wav', mimeType: 'audio/wav' },
                            isLastSegment: idx === 2,
                        },
                    };
                }
                return { ok: true, streamId: 's1', generation: 1, event: { type: 'done', streamId: 's1', generation: 1 } };
            }) as never,
        });

        const atobSpy = vi.spyOn(globalThis, 'atob');
        const session = await client.startSegmentedTts({
            text: 'hello',
            packId: null,
            voiceId: null,
            speed: null,
            output: { codec: 'wav', mimeType: 'audio/wav' },
        });
        for (let i = 0; i < 3; i += 1) {
            const ev = await session.next();
            expect(ev.type).toBe('segment');
            if (ev.type === 'segment') {
                expect(ev.bytes).toEqual(audioBytes);
            }
        }
        expect(counters.canonicalBase64DecodeCalls).toBe(3);
        expect(atobSpy).toHaveBeenCalledTimes(0);

        // DaemonSpeechPcmCapture.native: canonical @/encryption/base64 + 0 String.prototype.trim on clean frames
        const receivedPcm: Uint8Array[] = [];
        const capture = createDaemonSpeechPcmCapture({
            micSession: {
                ensureActive: async () => {},
                isMuted: () => false,
            } as never,
            onAudioStarted: () => {},
            onChunk: async (bytes) => { receivedPcm.push(bytes); },
        });
        await capture.start();
        const trimSpy = vi.spyOn(String.prototype, 'trim');
        counters.audioFrameListener?.({
            streamId: 's',
            pcm16leBase64: 'AAABAA==',
            sampleRate: 16_000,
            channels: 1,
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(receivedPcm).toEqual([new Uint8Array([0, 0, 1, 0])]);
        expect(counters.canonicalBase64DecodeCalls).toBe(4);
        expect(trimSpy).toHaveBeenCalledTimes(0);
        await capture.stop();
    });

    it('C9: voiceRuntimeLevelStore avoids per-sample channel-snapshot freeze allocations when idle or unobserved', () => {
        const store = createVoiceRuntimeLevelStore({ staleAfterMs: 5000 });
        const writer = store.open({ channel: 'input', sourceId: 'mic-1' });

        const freezeSpy = vi.spyOn(Object, 'freeze');
        for (let i = 0; i < 100; i += 1) {
            writer.write(0.001);
        }
        expect(freezeSpy).toHaveBeenCalledTimes(0);

        for (let i = 1; i <= 50; i += 1) {
            writer.write(0.1 + (i % 5) * 0.15);
        }
        expect(freezeSpy.mock.calls.length).toBeLessThanOrEqual(50);

        const received: Array<{ level: number; sourceActive: boolean }> = [];
        const unsub = store.subscribe('input', (s) => received.push(s));
        writer.write(0.95);
        expect(received).toHaveLength(1);
        expect(received[0]!.level).toBeGreaterThan(0.5);
        expect(received[0]!.sourceActive).toBe(true);
        unsub();
        writer.close();
    });

    it('C10: personalHomeBootstrapHost & tauriNotificationPlugin perform 0 eager @tauri-apps/* module imports on load', async () => {
        vi.resetModules();
        const winBefore = counters.tauriWindowImported;
        const notifBefore = counters.tauriNotificationImported;
        const bootstrapHost = await import('@/utils/platform/personalHomeBootstrapHost');
        expect(counters.tauriWindowImported - winBefore).toBe(0);

        globals.__TAURI_INTERNALS__ = {
            invoke: vi.fn(),
            metadata: { currentWindow: { label: 'main' } },
        };
        expect(bootstrapHost.isPersonalHomeBootstrapRuntimeHost()).toBe(true);
        globals.__TAURI_INTERNALS__ = {
            invoke: vi.fn(),
            metadata: { currentWindow: { label: 'activity_overlay' } },
        };
        expect(bootstrapHost.isPersonalHomeBootstrapRuntimeHost()).toBe(false);
        expect(counters.tauriWindowImported - winBefore).toBe(0);

        const notif = await import('@/activity/notifications/channels/tauriNotificationPlugin');
        expect(counters.tauriNotificationImported - notifBefore).toBe(0);
        expect(await notif.isPermissionGranted()).toBe(true);
        expect(counters.tauriNotificationImported - notifBefore).toBe(1);
    });

    it('C11: artifactByteCache.tauri reads/writes binary IPC frames with 0 DataView allocations and recovers from transient core import rejection', async () => {
        const entryBytes = new TextEncoder().encode('<html>ok</html>');
        const identity = {
            accountScope: { serverId: 'srv-1', accountId: 'acc-1' },
            artifactDigest: `sha256:${'b'.repeat(64)}` as const,
        };
        let storedReadFrame: Uint8Array | null = null;
        globals.__TAURI_INTERNALS__ = { invoke: vi.fn() };
        const store = createTauriPluginUiPersistentArtifactStore({
            invoke: (async (command: string, args?: unknown) => {
                if (command === 'desktop_hosted_artifact_cache_write') {
                    const frame = args as Uint8Array;
                    const headLen = (frame[0]! | (frame[1]! << 8) | (frame[2]! << 16) | (frame[3]! << 24)) >>> 0;
                    const head = JSON.parse(new TextDecoder().decode(frame.subarray(4, 4 + headLen))) as {
                        identityKeyHash: string;
                        entryRelativePath: string;
                        files: unknown[];
                    };
                    const readHeadBytes = new TextEncoder().encode(JSON.stringify({
                        identityKeyHash: head.identityKeyHash,
                        entryRelativePath: head.entryRelativePath,
                        files: head.files,
                    }));
                    const body = frame.subarray(4 + headLen);
                    const readFrame = new Uint8Array(4 + readHeadBytes.byteLength + body.byteLength);
                    readFrame[0] = readHeadBytes.byteLength & 0xff;
                    readFrame[1] = (readHeadBytes.byteLength >>> 8) & 0xff;
                    readFrame[2] = (readHeadBytes.byteLength >>> 16) & 0xff;
                    readFrame[3] = (readHeadBytes.byteLength >>> 24) & 0xff;
                    readFrame.set(readHeadBytes, 4);
                    readFrame.set(body, 4 + readHeadBytes.byteLength);
                    storedReadFrame = readFrame;
                    return 'persisted';
                }
                if (command === 'desktop_hosted_artifact_cache_read') {
                    return storedReadFrame;
                }
                return null;
            }) as never,
        });

        const OriginalDataView = globalThis.DataView;
        let dataViewAllocs = 0;
        globalThis.DataView = new Proxy(OriginalDataView, {
            construct(target, args, newTarget) {
                dataViewAllocs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        try {
            const record = {
                persistentIdentity: identity,
                bytes: entryBytes,
                entryRelativePath: 'index.html',
                files: [{
                    relativePath: 'index.html',
                    digest: `sha256:${'c'.repeat(64)}` as const,
                    byteSize: entryBytes.byteLength,
                    bytes: entryBytes,
                }],
            };
            for (let i = 0; i < 5; i += 1) {
                const writeRes = await store.write(record);
                expect(writeRes).toBe('persisted');
                const readRes = await store.read(identity);
                expect(readRes?.bytes).toEqual(entryBytes);
            }
            expect(dataViewAllocs).toBe(0);
        } finally {
            globalThis.DataView = OriginalDataView;
        }

        // Dynamic import rejection must not permanently wedge loadingInvoke
        vi.resetModules();
        counters.failNextTauriCoreImport = true;
        const { createTauriPluginUiPersistentArtifactStore: freshFactory } = await import('@/sync/domains/plugins/ui/artifactByteCache.tauri');
        const lazyStore = freshFactory();
        expect(await lazyStore.read(identity)).toBeNull();
        expect(await lazyStore.read(identity)).toBeNull();
        expect(counters.tauriCoreImportAttempts).toBe(2);
    });

    it('C12: desktopWebViewBridge & desktopAnnotationProvider decode snapshots with 0 DataView allocs, single-pass array fallback, and canonical base64', async () => {
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const head = {
            ok: true,
            availability: {
                available: true,
                platform: 'macos',
                primitive: 'macosNsViewWebKit',
                renderEngine: 'desktopWebView',
                producer: 'tauriWryNativeChildView',
                privilegedIpc: false,
                disabledReasons: [],
                supports: {
                    navigation: true,
                    goBackForward: true,
                    reload: true,
                    stop: true,
                    pageInfoDiagnostics: true,
                    nativeDevtools: false,
                    capture: true,
                    recording: false,
                    automation: false,
                },
            },
            snapshot: {
                browserSessionId: 'bs-1',
                viewId: 'v-1',
                navigationGeneration: 1,
                captureRequestId: 'req-1',
                capturedAtMs: 1234,
                mimeType: 'image/png',
                width: 800,
                height: 600,
                scaleFactor: 2,
                sizeBytes: pngBytes.byteLength,
            },
        };
        const headBytes = new TextEncoder().encode(JSON.stringify(head));
        const frame = new Uint8Array(4 + headBytes.byteLength + pngBytes.byteLength);
        frame[0] = headBytes.byteLength & 0xff;
        frame[1] = (headBytes.byteLength >>> 8) & 0xff;
        frame[2] = (headBytes.byteLength >>> 16) & 0xff;
        frame[3] = (headBytes.byteLength >>> 24) & 0xff;
        frame.set(headBytes, 4);
        frame.set(pngBytes, 4 + headBytes.byteLength);
        const numberArrayFrame = Array.from(frame);

        let returnAsArray = false;
        globals.__TAURI_INTERNALS__ = {
            invoke: async () => (returnAsArray ? numberArrayFrame : frame.buffer),
        };

        const OriginalDataView = globalThis.DataView;
        let dataViewAllocs = 0;
        globalThis.DataView = new Proxy(OriginalDataView, {
            construct(target, args, newTarget) {
                dataViewAllocs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        let arrayFrameEveryCalls = 0;
        const origEvery = Array.prototype.every;
        const everySpy = vi.spyOn(Array.prototype, 'every').mockImplementation(function (this: unknown[], cb, thisArg) {
            if (this === numberArrayFrame) arrayFrameEveryCalls += 1;
            return origEvery.call(this, cb, thisArg);
        });
        try {
            const res1 = await captureDesktopBrowserSnapshot({
                browserSessionId: 'bs-1',
                viewId: 'v-1',
                navigationGeneration: 1,
                captureRequestId: 'req-1',
            });
            expect(res1.ok).toBe(true);
            expect(res1.snapshot?.bytes).toEqual(pngBytes);

            returnAsArray = true;
            const res2 = await captureDesktopBrowserSnapshot({
                browserSessionId: 'bs-1',
                viewId: 'v-1',
                navigationGeneration: 1,
                captureRequestId: 'req-1',
            });
            expect(res2.ok).toBe(true);
            expect(res2.snapshot?.bytes).toEqual(pngBytes);

            expect(dataViewAllocs).toBe(0);
            expect(arrayFrameEveryCalls).toBe(0);
        } finally {
            globalThis.DataView = OriginalDataView;
        }

        const atobSpy = vi.spyOn(globalThis, 'atob');
        const provider = createDesktopBrowserAnnotationCaptureProvider({
            available: true,
            captureSnapshot: async () => ({
                ok: true,
                availability: head.availability as never,
                snapshot: {
                    ...head.snapshot,
                    mimeType: 'image/png',
                    bytesBase64: Buffer.from(pngBytes).toString('base64'),
                },
            }),
        });
        const captured = await provider.captureViewport!({
            browserSessionId: 'bs-1',
            viewId: 'v-1',
            navigationGeneration: 1,
            capturedAtMs: 1234,
            adapterKind: 'externalUrl',
            browserTarget: { kind: 'externalUrl', url: 'https://example.test', targetId: 't-1' },
            currentUrl: 'https://example.test',
            title: 'Example',
            securityOrigin: 'https://example.test',
        });
        expect(captured.status).toBe('captured');
        expect(counters.canonicalBase64DecodeCalls).toBe(1);
        expect(atobSpy).toHaveBeenCalledTimes(0);
    });
});
