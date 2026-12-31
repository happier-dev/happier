import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type {
  BrowserEvidenceSessionMediaReferenceV1,
  BrowserRecordingCapabilities,
} from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

const recordingCapabilities = {
  enabled: true,
  attachmentsEnabled: true,
  available: true,
  supportedCaptureKinds: ['streamFrameCapture'],
  supportedMimeTypes: ['video/webm'],
  supportedAdapterKinds: ['simulatorPreview'],
  maxFps: 12,
  audioSupported: false,
  cursorOverlaySupported: true,
  actionTimelineChaptersSupported: true,
  supportedRetentionClasses: ['preSend', 'attached'],
  disabledReasons: [],
  policyDeniedReasons: [],
} satisfies BrowserRecordingCapabilities;

const mediaRef = {
  refKind: 'sessionMedia',
  mediaId: 'media_recording_1',
  mediaKind: 'video',
  mimeType: 'video/webm',
  sizeBytes: 800_000,
} satisfies BrowserEvidenceSessionMediaReferenceV1;

const recordingArtifactSource = {
  kind: 'local-file',
  path: '/tmp/happier-browser-recording.webm',
  mimeType: 'video/webm',
  fileNameHint: 'recording.webm',
} as const;

function createStartInput(viewId = 'view_1') {
  return {
    browserSessionId: 'browser_session_1',
    viewId,
    profileId: 'profile_1',
    targetKind: 'simulatorPreview' as const,
    adapterKind: 'simulatorPreview' as const,
    renderEngineKind: 'streamedSurface' as const,
    captureKind: 'streamFrameCapture' as const,
    fidelity: 'streamFrame' as const,
    navigationGeneration: 7,
    mimeType: 'video/webm',
    retentionClass: 'preSend' as const,
    captureSource: {
      kind: 'machineLiveStream' as const,
      streamFamily: 'simulator.preview',
      sourceId: 'source_1',
    },
  };
}

describe('browser recording daemon routes', () => {
  it('keeps the Run capture in the Recorder for the admitted requester until consumed', async () => {
    const { createBrowserRecordingDaemonService } = await import('./service');
    const { createBrowserRecordingRoutes } = await import('./routes');
    const directory = await mkdtemp(join(tmpdir(), 'happier-workflow-film-'));
    const path = join(directory, 'film.webm');
    const bytes = Buffer.from('real recorder output');
    const service = createBrowserRecordingDaemonService({
      captureAdapters: [{
        captureKind: 'streamFrameCapture',
        start: async () => ({ status: 'started' }),
        async stop() {
          await writeFile(path, bytes);
          return { durationMs: 1000, byteSize: bytes.length, frameCount: 12, fps: 12, mimeType: 'video/webm',
            source: { ...recordingArtifactSource, path }, cleanup: async () => { await rm(path); } };
        },
        discard: async () => {},
      }],
      mediaWriter: { persistRecording: async () => { throw new Error('Unexpected Session media save'); }, discardRecording: async () => {} },
    });
    try {
      const routes = createBrowserRecordingRoutes({ service, resolveStartContext: () => ({ browserRecordingEnabled: true, recordingCapabilities }) });
      const handle = await routes.beginRunFilm!(createStartInput(), 'admitted-requester');
      const film = await handle.finish();
      expect(film).toMatchObject({ kind: 'captured', mime: 'video/webm' });
      if (film.kind !== 'captured') throw new Error('Recording unavailable');
      expect(service.readRetainedCaptureForRequester(film.recordingId, 'installed-account')).toBeNull();
      expect(await readFile(film.path)).toEqual(bytes);
      await film.discard();
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('logs the encoder refusal while a Run film remains unavailable to the App', async () => {
    const { Logger, bindProcessLogger } = await import('@/ui/logger');
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../recording/ffmpegStreamEncoder');
    const { createBrowserRecordingCdpScreencastCaptureAdapter } = await import('./adapters/cdpScreencast');
    const { createBrowserRecordingDaemonService } = await import('./service');
    const { resolveBrowserRecordingStartContext } = await import('./startContext');
    const { createBrowserRecordingRoutes } = await import('./routes');
    const directory = await mkdtemp(join(tmpdir(), 'happier-workflow-film-diagnostics-'));
    const logFilePath = join(directory, 'daemon.log');
    const scopedLogger = new Logger({ logFilePath, pruneCurrentProcessLogs: false, allowDangerousRemoteLogging: false });
    const restoreLogger = bindProcessLogger(scopedLogger);
    const service = createBrowserRecordingDaemonService({
      captureAdapters: [createBrowserRecordingCdpScreencastCaptureAdapter({
        encoderFactory: createFfmpegBrowserRecordingStreamFrameEncoderFactory({
          workingDirectory: directory,
          resolveFfmpegBinaryPath: async () => null,
        }),
        transport: { start: async () => { throw new Error('CDP cannot start before encoder acquisition'); } },
      })],
      mediaWriter: { persistRecording: async () => { throw new Error('Unexpected Session media save'); }, discardRecording: async () => {} },
    });
    try {
      const routes = createBrowserRecordingRoutes({
        service,
        resolveStartContext: resolveBrowserRecordingStartContext({
          hasCdpScreencast: true, hasLiveStreamCaptureRegistry: false, hasNativeViewCapture: false,
        }),
      });
      const handle = await routes.beginRunFilm!({
        browserSessionId: 'workflow-browser',
        viewId: 'test-view',
        targetKind: 'externalUrl',
        adapterKind: 'chromiumSidecar',
        renderEngineKind: 'streamedSurface',
        captureKind: 'cdpScreencast',
        fidelity: 'cdp',
        navigationGeneration: 1,
        mimeType: 'video/mp4',
        retentionClass: 'preSend',
      }, 'admitted-requester');
      await expect(handle.finish()).resolves.toEqual({ kind: 'unavailable', reason: 'capture_unavailable' });
      scopedLogger.flushSync();
      const log = await readFile(logFilePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      expect(log).toContain('encoder_unavailable');
    } finally {
      restoreLogger();
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('discards an active Run film by stopping capture and canceling its encoder', async () => {
    const { createMachineLiveStreamCaptureRegistry } = await import('../../peer/mediation/stream/captureRegistry');
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../recording/ffmpegStreamEncoder');
    const { createBrowserRecordingStreamFrameCaptureAdapter } = await import('../../recording/stream');
    const { createBrowserRecordingDaemonService } = await import('./service');
    const { createBrowserRecordingRoutes } = await import('./routes');
    const directory = await mkdtemp(join(tmpdir(), 'happier-workflow-film-discard-'));
    const start = { ...createStartInput(), recordingId: 'run_captured_film' };
    const { sourceId, streamFamily } = start.captureSource;
    const stopCapture = vi.fn(async () => {});
    const registry = createMachineLiveStreamCaptureRegistry();
    registry.register({
      sourceId,
      streamFamily,
      capabilities: { v: 1, sourceId, sourceKind: 'simulator', supportedCodecs: ['h264.avcc'],
        maxFramesPerSecond: 12, inputMode: 'none', sidebands: [], health: { status: 'available' } },
      adapter: { start: async () => ({ ok: true, session: { stop: stopCapture } }) },
    });
    let path: string | undefined;
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      kill: vi.fn(() => {
        queueMicrotask(() => child.emit('close', null, 'SIGKILL'));
        return true;
      }),
    });
    const encoderFactory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({
      workingDirectory: directory,
      resolveFfmpegBinaryPath: async () => 'fixture-ffmpeg',
      spawnFfmpeg: (_binary, args) => {
        path = args.at(-1)!;
        writeFileSync(path, 'partial output from encoder process');
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
    });
    const service = createBrowserRecordingDaemonService({
      captureAdapters: [createBrowserRecordingStreamFrameCaptureAdapter({ captureRegistry: registry, encoderFactory })],
      mediaWriter: { persistRecording: async () => { throw new Error('Unexpected Session media save'); }, discardRecording: async () => {} },
    });
    try {
      const routes = createBrowserRecordingRoutes({ service, resolveStartContext: () => ({ browserRecordingEnabled: true, recordingCapabilities }) });
      const handle = await routes.beginRunFilm!(start, 'admitted-requester');
      if (!path) throw new Error('Expected the encoder to create a partial recording');
      await expect(readFile(path, 'utf8')).resolves.toBe('partial output from encoder process');
      await handle.discard();
      expect(stopCapture).toHaveBeenCalledOnce();
      expect(child.kill).toHaveBeenCalledOnce();
      expect(service.getRecordingStatus(start.recordingId)).toMatchObject({ status: 'discarded', outcomeReason: 'user_discarded' });
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(['capture', 'persistence'] as const)('carries %s failure and invocation identity through the strict Stop reader and replay', async phase => {
    const { createBrowserRecordingDaemonService } = await import('./service');
    const { createBrowserRecordingRoutes } = await import('./routes');
    const { createBrowserRecordingActionRoutes } = await import('./actionRoutes');
    const service = createBrowserRecordingDaemonService({ now: () => 10_000,
      captureAdapters: [{ captureKind: 'streamFrameCapture', start: async () => ({ status: 'started' }),
        stop: async () => {
          if (phase === 'capture') throw Object.assign(new Error('private external detail'), { code: 'EPIPE' });
          return { durationMs: 1_000, byteSize: 800_000, frameCount: 12, fps: 12, mimeType: 'video/webm',
            source: recordingArtifactSource, cleanup: async () => { throw new Error('cleanup failed'); } };
        }, discard: async () => {} }],
      mediaWriter: { persistRecording: async () => { throw Object.assign(new Error('private external detail'), { code: 'EPIPE' }); }, discardRecording: async () => {} },
    });
    const routes = createBrowserRecordingRoutes({ service, resolveStartContext: () => ({ browserRecordingEnabled: true, recordingCapabilities }) });
    const started = await routes.startRecording(createStartInput());
    if (started.status !== 'started') throw new Error('Expected started');
    const actions = createBrowserRecordingActionRoutes({ routes });
    const request = { recordingId: started.recording.recordingId, navigationGenerationEnd: 7 };
    const stopped = await actions.dispatch('browser.recording.stop', request, { actionRequestId: 'actual-stop' });
    expect(stopped).toMatchObject({ status: 'failed', requestId: 'actual-stop',
      failureCause: { phase: phase === 'capture' ? 'recording.capture_stop' : 'recording.media_persistence', errorCode: 'EPIPE' } });
    expect(JSON.stringify(stopped)).not.toContain('private external detail');
    expect(await actions.dispatch('browser.recording.stop', request, { actionRequestId: 'replay-stop' })).toEqual(stopped);
  });

  it('resolves daemon recording context before starting and exposes status/list/stop through protocol-safe envelopes', async () => {
    const { createBrowserRecordingDaemonService } = await import('./service');
    const { createBrowserRecordingRoutes } = await import('./routes');
    const captureAdapter = {
      captureKind: 'streamFrameCapture' as const,
      start: vi.fn(async () => ({ status: 'started' as const })),
      stop: vi.fn(async () => ({
        durationMs: 2_000,
        byteSize: 800_000,
        frameCount: 24,
        fps: 12,
        mimeType: 'video/webm',
        source: recordingArtifactSource,
      })),
      discard: vi.fn(async () => {}),
    };
    const service = createBrowserRecordingDaemonService({
      captureAdapters: [captureAdapter],
      mediaWriter: {
        persistRecording: vi.fn(async () => mediaRef),
        discardRecording: vi.fn(async () => {}),
      },
      now: () => 10_000,
    });
    const resolveStartContext = vi.fn(async () => ({
      browserRecordingEnabled: true,
      recordingCapabilities,
    }));
    const routes = createBrowserRecordingRoutes({
      service,
      resolveStartContext,
      now: () => 20_000,
    });

    const started = await routes.startRecording(createStartInput());

    expect(resolveStartContext).toHaveBeenCalledWith(createStartInput());
    expect(started.status).toBe('started');
    if (started.status !== 'started') return;
    expect(started.recording).toMatchObject({
      browserSessionId: 'browser_session_1',
      viewId: 'view_1',
      status: 'recording',
    });
    expect('mediaRef' in started.recording).toBe(false);

    expect(await routes.getRecordingStatus({ recordingId: started.recording.recordingId })).toMatchObject({
      recordingId: started.recording.recordingId,
      status: 'recording',
    });
    expect(await routes.listRecordingsForView({ browserSessionId: 'browser_session_1', viewId: 'view_1' })).toHaveLength(1);

    const refused = await routes.stopRecording({
      recordingId: started.recording.recordingId,
      expectedView: { browserSessionId: 'other_session', viewId: 'view_1' },
      navigationGenerationEnd: 8,
    });
    expect(refused).toMatchObject({ status: 'unavailable', reason: { code: 'browser_recording_missing' } });

    const stopped = await routes.stopRecording({
      recordingId: started.recording.recordingId,
      expectedView: { browserSessionId: 'browser_session_1', viewId: 'view_1' },
      stoppedAtMs: 12_000,
      navigationGenerationEnd: 8,
      expiresAtMs: 20_000,
    });

    expect(stopped.status).toBe('finalized');
    if (stopped.status !== 'finalized') return;
    expect(stopped.recording).toMatchObject({
      recordingId: started.recording.recordingId,
      status: 'finalized',
      mediaRef: { mediaId: 'media_recording_1' },
    });
  });

  it('fails closed when daemon context disables browser recording before capture starts', async () => {
    const { createBrowserRecordingDaemonService } = await import('./service');
    const { createBrowserRecordingRoutes } = await import('./routes');
    const captureAdapter = {
      captureKind: 'streamFrameCapture' as const,
      start: vi.fn(async () => ({ status: 'started' as const })),
      stop: vi.fn(async () => {
        throw new Error('unexpected stop');
      }),
      discard: vi.fn(async () => {}),
    };
    const routes = createBrowserRecordingRoutes({
      service: createBrowserRecordingDaemonService({
        captureAdapters: [captureAdapter],
        mediaWriter: {
          persistRecording: vi.fn(async () => mediaRef),
          discardRecording: vi.fn(async () => {}),
        },
      }),
      resolveStartContext: vi.fn(async () => ({
        browserRecordingEnabled: false,
        recordingCapabilities,
      })),
    });

    const started = await routes.startRecording(createStartInput('view_disabled'));

    expect(started).toMatchObject({
      status: 'unavailable',
      reason: { code: 'browser_recording_disabled' },
    });
    expect(captureAdapter.start).not.toHaveBeenCalled();
  });

  it('uses daemon time for retention cleanup when callers omit nowMs', async () => {
    const { createBrowserRecordingDaemonService } = await import('./service');
    const { createBrowserRecordingRoutes } = await import('./routes');
    const mediaWriter = {
      persistRecording: vi.fn(async () => mediaRef),
      // The media boundary checks admission immediately before its destructive effect.
      discardRecording: vi.fn(async ({ beforeEffect }: { beforeEffect?: () => Promise<void> }) => {
        await beforeEffect?.();
      }),
    };
    const routes = createBrowserRecordingRoutes({
      service: createBrowserRecordingDaemonService({
        captureAdapters: [{
          captureKind: 'streamFrameCapture' as const,
          start: vi.fn(async () => ({ status: 'started' as const })),
          stop: vi.fn(async () => ({
            durationMs: 2_000,
            byteSize: 800_000,
            frameCount: 24,
            fps: 12,
            mimeType: 'video/webm',
            source: recordingArtifactSource,
          })),
          discard: vi.fn(async () => {}),
        }],
        mediaWriter,
        now: () => 10_000,
      }),
      resolveStartContext: vi.fn(async () => ({
        browserRecordingEnabled: true,
        recordingCapabilities,
      })),
      now: () => 13_001,
    });
    const started = await routes.startRecording(createStartInput('view_expiring'));
    expect(started.status).toBe('started');
    if (started.status !== 'started') return;
    await routes.stopRecording({
      recordingId: started.recording.recordingId,
      stoppedAtMs: 12_000,
      navigationGenerationEnd: 8,
      expiresAtMs: 13_000,
    });

    const denied = new Error('maintenance admission withdrawn');
    await expect(routes.cleanupExpiredRecordings({}, {
      beforeEffect: async () => { throw denied; },
    })).resolves.toEqual({
      discardedRecordingIds: [],
      failedRecordingIds: [started.recording.recordingId],
    });
    expect(await routes.getRecordingStatus({ recordingId: started.recording.recordingId })).toMatchObject({
      status: 'finalized',
    });

    await expect(Reflect.apply(routes.cleanupExpiredRecordings, undefined, [{ beforeEffect: async () => {} }]))
      .rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ code: 'unrecognized_keys', path: [], keys: ['beforeEffect'] })]) });

    const cleanup = await routes.cleanupExpiredRecordings({});

    expect(cleanup).toEqual({
      discardedRecordingIds: [started.recording.recordingId],
      failedRecordingIds: [],
    });
    expect(mediaWriter.discardRecording).toHaveBeenCalledWith(expect.objectContaining({
      recording: expect.objectContaining({ recordingId: started.recording.recordingId }),
      reason: 'retention_limit',
    }));
  });
});
