import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';

import { createActionExecutor, FeaturesResponseSchema, type ActionExecuteResult, type ActionExecutorDeps, type ActionId } from '@happier-dev/protocol';
import { DaemonBrowserRecordingStartResultV1Schema, DaemonBrowserRecordingStopResultV1Schema } from '@happier-dev/protocol/browser/recording/v1';
import { resolveBrowserRecordingCaptureProfile } from '@happier-dev/protocol/browser/recording/captureProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as persistence from '@/persistence';
import { createDeferred } from '@/testkit/async/deferred';

import { createDaemonControlApp } from '../../controlServer';
import { createSurfaceInputControl } from '../../surfaces/inputControl';
import { createDaemonRuntimeActionExecutor } from '../../runtimeActionExecutor';
import { createCliBrowserRuntimeActionExecutor } from '../actions/controlTransport';
import { createBrowserCdpScreencastProducer } from '../capture/cdpScreencast';
import type { BrowserSidecarCdpEventSubscriber } from '../sidecar/controlAdapter';
import { createBrowserRecordingCdpScreencastTransport } from './adapters/cdpScreencastTransport';
import { createFfmpegBrowserRecordingStreamFrameEncoderFactory } from '../../recording/ffmpegStreamEncoder';
import { createBrowserRecordingDaemonRuntime } from './runtime';
import { resolveBrowserRecordingStartContext } from './startContext';
import { resolveFfmpegStaticBinaryPath } from '../../runtime/ffmpegStatic';

import { mp4HeaderFixture, writeH264EncoderProbeFixture } from '@/daemon/recording/h264Encoder.testkit';

vi.mock('node:child_process', async importOriginal => {
  const { stubH264EncoderProbe } = await import('@/daemon/recording/h264Encoder.testkit');
  return stubH264EncoderProbe(await importOriginal<typeof import('node:child_process')>());
});

const runFfmpeg = promisify(execFile);

const fixtureSource = new URL('../../../../../ui/sources/dev/testkit/fixtures/actionExecutorBoundary.ts', import.meta.url).href;
const { createActionExecutorBoundaryFixture }: {
    createActionExecutorBoundaryFixture(overrides: Partial<ActionExecutorDeps>): ActionExecutorDeps;
} = await import(fixtureSource);
const { parseSessionMediaMessageMeta } = await import(new URL(
    '../../../../../ui/sources/sync/domains/session/media/sessionMediaMessageMeta.ts', import.meta.url,
).href);

afterEach(() => { vi.restoreAllMocks(); });

// Only process creation and the CDP/network transports are replaced. The real Writable
// applies backpressure; the real recording owners persist and read the resulting file.
async function setup(options: { startupFrame?: boolean; missingEncoder?: boolean; encoderFails?: boolean; encoderAbrupt?: boolean;
    encoderAvailable?: () => boolean; realEncoder?: boolean; capableEncoder?: string; encodedBytes?: number;
    nativeViewCapture?: boolean; beforeCaptureStop?: () => Promise<void>; beforeCommitAttachment?: () => Promise<void> } = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'happier-managed-recording-'));
    const binary = options.realEncoder || options.missingEncoder ? null
        : options.capableEncoder ?? await writeH264EncoderProbeFixture(directory);
    const attachments: Record<string, unknown>[] = [];
    let now = 1_000;
    const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
    const commands: string[] = [];
    const control = createSurfaceInputControl();
    const resolveInputControl = () => control;
    const encoded: Buffer[] = [];
    let sequence = 0;
    const frame = (bytes = Buffer.alloc(256 * 1024, 1)) => {
        for (const listener of listeners) listener({ method: 'Page.screencastFrame', sessionId: 'cdp',
            params: { sessionId: ++sequence, data: bytes.toString('base64') } });
    };
    const contextCapture = {
        resolvePageHandle: () => ({ targetId: 'target', sessionId: 'cdp' }),
        subscribeCdpEvents: (listener: BrowserSidecarCdpEventSubscriber) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        transport: { dispatchPageCommand: async (command: { method: string }) => {
            commands.push(command.method);
            if (command.method === 'Page.stopScreencast') await options.beforeCaptureStop?.();
            if (command.method === 'Page.startScreencast' && options.startupFrame) frame();
            if (command.method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'overlay' };
            if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
            if (command.method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
            return {};
        } },
    };
    const producer = createBrowserCdpScreencastProducer({ nowMs: () => now, contextCapture, resolveInputControl });
    const recording = createBrowserRecordingDaemonRuntime({ workingDirectory: directory, now: () => now,
        resolveInputControl,
        commitAttachment: async ({ meta }) => {
            // The transcript transport serializes metadata before acknowledging custody.
            attachments.push(JSON.parse(JSON.stringify(meta)));
            await options.beforeCommitAttachment?.();
        },
        cdpScreencast: { transport: createBrowserRecordingCdpScreencastTransport({ producer, contextCapture, resolveInputControl }) },
        ...(options.nativeViewCapture ? { nativeViewCapture: {
            // The desktop reverse-IPC boundary is present in the daemon even on a
            // headless host. This test never invokes its unrelated PNG producer.
            captureCommand: async () => ({ ok: false as const, reasonCode: 'captureUnsupported' }),
        } } : {}),
        streamFrameEncoderFactory: createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory: directory,
            ...(options.realEncoder ? {} : {
            resolveFfmpegBinaryPath: async () => options.encoderAvailable?.() === false ? null : binary,
            spawnFfmpeg: (_binary: string, args: readonly string[]) => {
                const child = new EventEmitter();
                const chunks: Buffer[] = [];
                const stdin = new Writable({ highWaterMark: 16 * 1024,
                    // Stand in for compression, not raw MJPEG concatenation; retain
                    // only a frame signature while the real pipe applies pressure.
                    write: (chunk, _encoding, callback) => { chunks.push(Buffer.from(chunk.subarray(0, 4))); setImmediate(callback); },
                    final: callback => { void (async () => {
                        const bytes = options.encodedBytes === undefined
                            ? Buffer.concat([mp4HeaderFixture, ...chunks])
                            : Buffer.concat([mp4HeaderFixture, Buffer.alloc(options.encodedBytes - mp4HeaderFixture.length, 1)]);
                        encoded.push(bytes);
                        await writeFile(args.at(-1)!, bytes);
                        callback();
                        child.emit('close', options.encoderAbrupt ? null : options.encoderFails ? 1 : 0, options.encoderAbrupt ? 'SIGKILL' : null);
                    })().catch(callback); },
                });
                queueMicrotask(() => child.emit('spawn'));
                return Object.assign(child, { stdin, kill: () => { child.emit('close', null, 'SIGKILL'); return true; } });
            },
            }),
        }),
        resolveStartContext: resolveBrowserRecordingStartContext({ hasLiveStreamCaptureRegistry: false,
            hasNativeViewCapture: options.nativeViewCapture === true, hasCdpScreencast: true }),
    });
    const runtimeActionExecute = createDaemonRuntimeActionExecutor({ env: { NODE_ENV: 'test' },
        resolveRouteOwners: () => ({ browserRecording: recording.routes, attachBrowserRecordingToComposer: recording.attachToComposer }),
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            attachments: { enabled: true, uploads: { enabled: true } },
            browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, context: { enabled: true }, recording: { enabled: true,
                attachments: { enabled: true } } },
        } }) }),
    });
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine',
        stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'success', sessionId: 'session' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'fixture-control', runtimeActionExecute });
    // Use the actual loopback HTTP boundary: daemon control can use bundled Undici
    // independently of global fetch. Recording assertions and routing stay unchanged.
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    vi.spyOn(persistence, 'readDaemonState').mockResolvedValue({ pid: 123, httpPort: Number(new URL(address).port),
        controlToken: 'fixture-control', startedAt: 1, startedWithCliVersion: '0.3.0' });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        runtimeActionExecute: createCliBrowserRuntimeActionExecutor({ sessionId: 'session' }),
    }));
    const execute = (id: ActionId, input: unknown, sessionId = 'session') => executor.execute(id, input, {
        surface: 'agent', defaultSessionId: sessionId, bypassApprovals: true,
    });
    const readAttachedMedia = async (mediaId: string) => {
        const media = attachments.flatMap(meta => parseSessionMediaMessageMeta(meta.happier)?.inlineMedia ?? [])
            .find(item => item.id === mediaId);
        if (!media || media.mediaKind !== 'video') throw new Error('Attached recording video is unavailable.');
        return readFile(join(directory, media.path));
    };
    const closePage = () => producer.closeView({ browserSessionId: 'session', viewId: 'view' }).catch(() => undefined);
    return { execute, frame, closePage, commands, directory, encoded, control, attachments, readAttachedMedia, setNow: (value: number) => { now = value; },
        dispose: async () => { await recording.stop(); await producer.dispose(); await app.close(); await rm(directory, { recursive: true, force: true }); } };
}

const start = { browserSessionId: 'session', viewId: 'view', profileId: 'profile', targetKind: 'externalUrl',
    adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface', captureKind: 'cdpScreencast', fidelity: 'cdp',
    navigationGeneration: 0, mimeType: 'video/mp4', retentionClass: 'preSend', recordingId: 'browser_recording_view_0_1000',
    mediaTarget: { sessionId: 'session', messageLocalId: 'recording' } } as const;

async function startRecording(runtime: Awaited<ReturnType<typeof setup>>) {
    const result = await runtime.execute('browser.recording.start', start);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({ ok: true, result: { status: 'started' } });
    return 'browser_recording_view_0_1000';
}

describe('managed recording Action → private daemon IPC → capture → Session media', () => {
    it.each([false, true])('carries MP4 through Agent Start and settles abrupt=%s before Session-media success', async encoderAbrupt => {
        const binaryDirectory = await mkdtemp(join(tmpdir(), 'happier-h264-capability-'));
        const binary = await writeH264EncoderProbeFixture(binaryDirectory);
        expect(resolveBrowserRecordingStartContext({ hasLiveStreamCaptureRegistry: false, hasNativeViewCapture: false,
            hasCdpScreencast: true })(start).recordingCapabilities.supportedMimeTypes)
            .toEqual(['video/mp4']);
        const runtime = await setup({ capableEncoder: binary, encoderAbrupt });
        try {
            expect(await runtime.execute('browser.recording.start', start)).toMatchObject({ ok: true,
                result: { status: 'started', recording: { mimeType: 'video/mp4' } } });
            runtime.frame();
            runtime.setNow(2_000);
            if (encoderAbrupt) {
                expect(await runtime.execute('browser.recording.stop', { recordingId: start.recordingId, navigationGenerationEnd: 0 }))
                    .toMatchObject({ ok: true, result: { status: 'failed', reason: 'capture_failed' } });
                expect(runtime.attachments).toEqual([]);
                expect(await runtime.execute('browser.recording.status', { recordingId: start.recordingId }))
                    .toMatchObject({ ok: true, result: { status: 'failed', outcomeReason: 'capture_failed' } });
                return;
            }
            expect(await runtime.execute('browser.recording.stop', { recordingId: start.recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                    mimeType: 'video/mp4', mediaRef: { mimeType: 'video/mp4', mediaKind: 'video' },
                } } });
            expect(runtime.attachments.flatMap(meta => parseSessionMediaMessageMeta(meta.happier)?.inlineMedia ?? []))
                .toEqual(expect.arrayContaining([expect.objectContaining({ mimeType: 'video/mp4', mediaKind: 'video' })]));
        } finally { await runtime.dispose(); await rm(binaryDirectory, { recursive: true, force: true }); }
    });

    it('accepts returned recording operands in their Session and explains another Session’s refusal', async () => {
        const runtime = await setup();
        try {
            const { recordingId: _requestedId, ...request } = start;
            const started = await runtime.execute('browser.recording.start', request);
            expect(started).toMatchObject({ ok: true, result: { status: 'started' } });
            if (!started.ok) throw new Error('Start refused');
            const result = DaemonBrowserRecordingStartResultV1Schema.parse(started.result);
            if (result.status !== 'started') throw new Error('Start unavailable');
            const { recordingId } = result.recording;
            runtime.frame();
            for (const [action, input] of [
                ['browser.recording.status', { recordingId }],
                ['browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }],
            ] as const) {
                expect(await runtime.execute(action, input, 'another-session'))
                    .toMatchObject({ ok: false, errorCode: 'permission_denied' });
            }
            expect(await runtime.execute('browser.recording.status', { recordingId }))
                .toMatchObject({ ok: true, result: { recordingId, status: 'recording' } });
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'finalized', recording: { frameCount: 1 } } });
            for (let attempt = 0; attempt < 2; attempt++) {
                const attached = await runtime.execute('browser.recording.attachToComposer', { recordingId, sessionId: 'session' });
                expect(attached, JSON.stringify(attached)).toMatchObject({ ok: true, result: { attachmentId: expect.any(String) } });
            }
            expect(runtime.attachments).toHaveLength(1);
        } finally { await runtime.dispose(); }
    });

    it('keeps the clip and frees the view when the page closes while it records', async () => {
        let pageGone = false;
        const runtime = await setup({ beforeCaptureStop: async () => { if (pageGone) throw new Error('Target closed'); } });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            pageGone = true;
            await runtime.closePage();
            await vi.waitFor(async () => expect(await runtime.execute('browser.recording.status', { recordingId }))
                .toMatchObject({ ok: true, result: { status: 'finalized', outcomeReason: 'session_closed', frameCount: 1 } }));
            expect(runtime.encoded).toHaveLength(1);
            expect(runtime.attachments.flatMap(meta => parseSessionMediaMessageMeta(meta.happier)?.inlineMedia ?? []))
                .toMatchObject([{ mediaKind: 'video', browserRecording: { outcomeReason: 'session_closed' } }]);
            // The person's own Stop, sent a moment too late, gets that same clip.
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'finalized' } });

            pageGone = false;
            expect(await runtime.execute('browser.recording.start', { ...start, recordingId: 'browser_recording_view_0_2000' }))
                .toMatchObject({ ok: true, result: { status: 'started' } });
        } finally { await runtime.dispose(); }
    });

    it('reports a canceled recording as inactive when an agent subsequently stops it', async () => {
        const runtime = await setup();
        try {
            const recordingId = await startRecording(runtime);
            expect(await runtime.execute('browser.recording.cancel', { recordingId, reason: 'user_canceled' }))
                .toMatchObject({ ok: true, result: { status: 'canceled' } });
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_not_active' } } });
        } finally { await runtime.dispose(); }
    });

    it.each(['captureStop', 'transcriptCommit'] as const)('keeps an admitted Stop prefix when private entry begins during %s', async phase => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const boundary = async () => { entered.resolve(); await release.promise; };
        const runtime = await setup(phase === 'captureStop'
            ? { beforeCaptureStop: boundary }
            : { beforeCommitAttachment: boundary });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame(Buffer.alloc(256 * 1024, 1));
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(2_000);
            const stopping = runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            await entered.promise;
            let drained = false;
            const hold = runtime.control.beginConfidentialityHold().then(() => { drained = true; });
            runtime.frame(Buffer.alloc(256 * 1024, 9));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(drained).toBe(false);
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_policy_denied' } } });
            release.resolve();

            const stopped = await stopping;
            await hold;
            const outcomeReason = phase === 'captureStop' ? 'policy_revoked' : 'user_stopped';
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                outcomeReason, frameCount: 1, mediaRef: { mediaKind: 'video' },
            } } });
            expect(parseSessionMediaMessageMeta(runtime.attachments[0]?.happier)?.inlineMedia).toEqual([
                expect.objectContaining({ browserRecording: { outcomeReason } }),
            ]);
            const stored = recordingResult(stopped);
            expect(runtime.encoded[0]?.subarray(mp4HeaderFixture.length)).toEqual(Buffer.alloc(48, 1));
            expect(await runtime.readAttachedMedia(stored.mediaRef.mediaId)).toEqual(runtime.encoded[0]);
            expect(await runtime.execute('browser.recording.start', { ...start, recordingId: 'held_recording' }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_policy_denied' } } });
        } finally { release.resolve(); await runtime.dispose(); }
    });

    it('keeps the public prefix as a successful privacy-stopped recording before confidential delivery', async () => {
        const runtime = await setup();
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame(Buffer.alloc(256 * 1024, 1));
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(2_000);
            const hold = runtime.control.beginConfidentialityHold();
            runtime.frame(Buffer.alloc(256 * 1024, 9));
            await hold;
            runtime.frame(Buffer.alloc(256 * 1024, 9));

            const stopped = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                outcomeReason: 'policy_revoked', frameCount: 1, mediaRef: { mediaKind: 'video' },
            } } });
            const stored = recordingResult(stopped);
            expect(parseSessionMediaMessageMeta(runtime.attachments[0]?.happier)?.inlineMedia).toEqual([
                expect.objectContaining({ browserRecording: { outcomeReason: 'policy_revoked' } }),
            ]);
            expect(runtime.encoded[0]?.subarray(mp4HeaderFixture.length)).toEqual(Buffer.alloc(48, 1));
            expect(await runtime.readAttachedMedia(stored.mediaRef.mediaId)).toEqual(runtime.encoded[0]);
            expect(await runtime.execute('browser.recording.status', { recordingId })).toMatchObject({ ok: true,
                result: { status: 'finalized', outcomeReason: 'policy_revoked', mediaRef: stored.mediaRef } });
            expect(await runtime.execute('browser.recording.start', { ...start, recordingId: 'held_recording' }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_policy_denied' } } });
        } finally { await runtime.dispose(); }
    });

    it('starts a no-cap managed recording using the profile published for its streamed UI view', async () => {
        const featureSource = new URL('../../../../../server/sources/app/features/browserFeature.ts', import.meta.url).href;
        const { resolveBrowserFeature } = await import(featureSource);
        const capabilities = FeaturesResponseSchema.parse(resolveBrowserFeature({})).capabilities.browser.recording;
        const profile = resolveBrowserRecordingCaptureProfile({
            recordingCapabilities: capabilities,
            adapterKind: 'streamedBrowserSurface',
            renderEngineKind: 'streamedSurface',
            captureSourceAvailable: true,
            retentionClass: 'preSend',
        });
        expect(profile).not.toBeNull();
        expect(capabilities).not.toHaveProperty('maxDurationMs');
        expect(capabilities).not.toHaveProperty('maxBytes');
        // The native-capture sibling offers PNG only and must not change what this recording stores.
        const runtime = await setup({ nativeViewCapture: true });
        try {
            const started = await runtime.execute('browser.recording.start', {
                ...start,
                ...profile,
                targetKind: 'streamedBrowser',
                captureSource: { kind: 'machineLiveStream', streamFamily: 'browser.streamed', sourceId: 'fixture-view' },
            });
            expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { status: 'started' } });
            runtime.frame();
            runtime.setNow(33_000);
            expect(await runtime.execute('browser.recording.stop', {
                recordingId: 'browser_recording_view_0_1000', navigationGenerationEnd: 0,
            })).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                durationMs: 32_000, outcomeReason: 'user_stopped', frameCount: 1,
            } } });
        } finally { await runtime.dispose(); }
    });

    it.each(['faster', 'sparser'] as const)('stores a real H.264 MP4 on the capture clock when frames arrive %s than declared FPS', async cadence => {
        const binary = await resolveFfmpegStaticBinaryPath();
        if (!binary) throw new Error('A usable packaged ffmpeg is required for the container timing contract.');
        const { stdout: jpeg } = await runFfmpeg(binary, ['-hide_banner', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'color=c=red:s=16x16', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
        { encoding: 'buffer' });
        const runtime = await setup({ realEncoder: true });
        try {
            const recordingId = await startRecording(runtime);
            const times = cadence === 'faster' ? Array.from({ length: 49 }, (_, index) => index * 1_000 / 24) : [0, 700, 1_500];
            for (const time of times) {
                runtime.setNow(1_000 + time);
                runtime.frame(jpeg);
            }
            runtime.setNow(3_057);
            const stopped = recordingResult(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }));
            const path = join(runtime.directory, 'attached-recording.mp4');
            await writeFile(path, await runtime.readAttachedMedia(stopped.mediaRef.mediaId));
            const { stderr } = await runFfmpeg(binary, ['-hide_banner', '-i', path, '-f', 'null', '-']);
            expect(stderr).toMatch(/Video: h264\b/u);
            const duration = /Duration: (\d+):(\d+):([\d.]+)/u.exec(stderr);
            if (!duration) throw new Error('Stored MP4 did not expose a container duration.');
            const containerMs = (Number(duration[1]) * 3_600 + Number(duration[2]) * 60 + Number(duration[3])) * 1_000;
            expect(stopped.durationMs).toBe(2_057);
            expect(Math.abs(containerMs - stopped.durationMs)).toBeLessThanOrEqual(1_000 / 12);
        } finally { await runtime.dispose(); }
    });

    it('names the missing encoder before capture and observes repair on the next admitted Start', async () => {
        let available = false;
        const runtime = await setup({ encoderAvailable: () => available });
        try {
            expect(await runtime.execute('browser.recording.start', start)).toMatchObject({ ok: true, result: {
                status: 'unavailable', reason: { code: 'encoder_unavailable' },
            } });
            expect(runtime.commands).toEqual([]);
            // Listed like every other capture that could not begin, and never as a running one.
            expect(await runtime.execute('browser.recording.listForView', { browserSessionId: 'session', viewId: 'view' })).toMatchObject({
                ok: true, result: [{ status: 'failed', outcomeReason: 'capture_unavailable', byteSize: 0 }],
            });
            available = true;
            const next = { ...start, recordingId: 'browser_recording_view_0_2000' };
            expect(await runtime.execute('browser.recording.start', next)).toMatchObject({ ok: true, result: { status: 'started' } });
            runtime.frame();
            expect(await runtime.execute('browser.recording.stop', {
                recordingId: next.recordingId, navigationGenerationEnd: 0,
            })).toMatchObject({ ok: true, result: { status: 'finalized' } });
        } finally { await runtime.dispose(); }
    });

    it.each([false, true])('stores an admitted large frame, including during startup=%s, and exposes terminal status/list', async startupFrame => {
        const runtime = await setup({ startupFrame });
        try {
            const recordingId = await startRecording(runtime);
            if (!startupFrame) runtime.frame();
            // A busy pipe is allowed to drain; incoming frames do not create another queue.
            runtime.frame();
            await new Promise<void>(resolve => setImmediate(resolve));
            // Fresh page changes reach the same encoder after the pipe drains.
            runtime.setNow(1_500);
            runtime.frame(Buffer.alloc(256 * 1024, 2));
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(2_000);
            const stopped = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                frameCount: 2, mediaRef: { refKind: 'sessionMedia', mediaKind: 'video' },
            } } });
            const stored = recordingResult(stopped);
            expect(runtime.encoded[0]?.subarray(mp4HeaderFixture.length)).toEqual(Buffer.concat([Buffer.alloc(24, 1), Buffer.alloc(24, 2)]));
            expect(await runtime.readAttachedMedia(stored.mediaRef.mediaId)).toEqual(runtime.encoded[0]);
            expect(await runtime.execute('browser.recording.status', { recordingId })).toMatchObject({ ok: true, result: stored });
            expect(await runtime.execute('browser.recording.listForView', { browserSessionId: 'session', viewId: 'view' })).toMatchObject({ ok: true, result: [stored] });
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 })).toEqual(stopped);
            expect(runtime.commands.filter(command => command === 'Page.startScreencast')).toHaveLength(1);
        } finally { await runtime.dispose(); }
    });

    it('records beyond the old duration and byte defaults when no caps are configured', async () => {
        const runtime = await setup({ encodedBytes: 16_000_001 });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(32_000);
            runtime.frame();
            runtime.setNow(33_000);
            const result = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(result).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                durationMs: 32_000, byteSize: 16_000_001, frameCount: 2,
            } } });
            const stopped = recordingResult(result);
            expect(stopped).toMatchObject({ durationMs: 32_000, byteSize: 16_000_001, frameCount: 2 });
            expect(stopped.outcomeReason).toBe('user_stopped');
            expect(stopped).not.toHaveProperty('maxDurationMs');
            expect(stopped).not.toHaveProperty('maxBytes');
        } finally { await runtime.dispose(); }
    });

    it('keeps recording until a delayed Stop without a cap outcome', async () => {
        const runtime = await setup();
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(168_000);
            runtime.frame();
            const stopped = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                durationMs: 167_000, outcomeReason: 'user_stopped', frameCount: 2, mediaRef: { mediaKind: 'video' },
            } } });
        } finally { await runtime.dispose(); }
    });

    it('refuses start when the capture encoder cannot store a recording', async () => {
        const runtime = await setup({ missingEncoder: true });
        try {
            expect(await runtime.execute('browser.recording.start', start)).toMatchObject({ ok: true, result: {
                status: 'unavailable', reason: { code: 'encoder_unavailable' },
            } });
            expect(runtime.commands).toEqual([]);
        } finally { await runtime.dispose(); }
    });

    it('exposes a capture failure through IPC and retains that terminal cause on retry, status and list', async () => {
        const runtime = await setup({ encoderFails: true });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            runtime.setNow(2_000);
            const input = { recordingId, navigationGenerationEnd: 0 };
            const stopped = await runtime.execute('browser.recording.stop', input);
            expect(stopped).toMatchObject({ ok: true, result: { status: 'failed', reason: 'capture_failed' } });
            expect(await runtime.execute('browser.recording.stop', input)).toEqual(stopped);
            expect(await runtime.execute('browser.recording.status', { recordingId })).toMatchObject({ ok: true, result: {
                status: 'failed', outcomeReason: 'capture_failed',
            } });
            expect(await runtime.execute('browser.recording.listForView', { browserSessionId: 'session', viewId: 'view' })).toMatchObject({ ok: true, result: [{
                status: 'failed', outcomeReason: 'capture_failed',
            }] });
        } finally { await runtime.dispose(); }
    });
});

function recordingResult(result: ActionExecuteResult) {
    if (!result.ok) throw new Error('Expected successful recording Action');
    // The public Action schema is the strict consumer of the actual persisted result.
    const parsed = DaemonBrowserRecordingStopResultV1Schema.parse(result.result);
    if (parsed.status !== 'finalized' || !parsed.recording.mediaRef) throw new Error('Expected stored recording');
    return { ...parsed.recording, mediaRef: parsed.recording.mediaRef };
}
