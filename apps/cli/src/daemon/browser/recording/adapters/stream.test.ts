import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BrowserRecordingSessionV1, MachineLiveStreamFrameV1 } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createSurfaceInputControl } from '../../../surfaces/inputControl';

function frame(sequence: number, bytes: Buffer, timestampMs = 1_000): MachineLiveStreamFrameV1 {
  return {
    v: 1,
    streamId: 'recording_1',
    sequence,
    timestampMs,
    payloadKind: sequence === 1 ? 'image_keyframe' : 'image_delta',
    payloadEncoding: 'binary_base64',
    payloadBase64: bytes.toString('base64'),
    payloadSizeBytes: bytes.byteLength,
  };
}

function createRecording(): BrowserRecordingSessionV1 {
  return {
    v: 1,
    recordingId: 'recording_1',
    browserSessionId: 'browser_session_1',
    viewId: 'view_1',
    profileId: 'profile_1',
    targetKind: 'localServicePreview',
    adapterKind: 'localPreview',
    renderEngineKind: 'streamedSurface',
    captureKind: 'streamFrameCapture',
    fidelity: 'streamFrame',
    startedAtMs: 1_000,
    status: 'recording',
    navigationGenerationStart: 3,
    durationMs: 0,
    byteSize: 0,
    frameCount: 0,
    fps: 12,
    mimeType: 'video/webm',
    retentionClass: 'preSend',
    redactionLevel: 'metadataOnly',
    policyState: 'allowed',
    actionChapters: [],
    relatedReferences: [],
  };
}

describe('browser recording stream-frame adapter', () => {
  it.each(['producer', 'encoder', 'both'] as const)('keeps the original %s drain failure and suppresses late frames while held', async (failure) => {
    const [{ createMachineLiveStreamCaptureRegistry }, { createBrowserRecordingStreamFrameCaptureAdapter }] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const control = createSurfaceInputControl();
    const encodedFrames: Buffer[] = [];
    let offerFrame: (value: MachineLiveStreamFrameV1) => void = () => { throw new Error('capture not started'); };
    const registry = createMachineLiveStreamCaptureRegistry();
    registry.register({
      sourceId: 'source_1',
      streamFamily: 'simulator.preview',
      capabilities: { v: 1, sourceId: 'source_1', sourceKind: 'simulator', supportedCodecs: ['image.mjpeg'], maxFramesPerSecond: 30, inputMode: 'none', sidebands: [], health: { status: 'available' } },
      adapter: {
        async start(input) {
          offerFrame = input.offerFrame;
          return { ok: true, session: { async stop() { if (failure !== 'encoder') throw new Error('source shutdown failed'); } } };
        },
      },
    });
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
      captureRegistry: registry,
      resolveInputControl: () => control,
      encoderFactory: async () => ({
        appendFrame: ({ payload }) => { encodedFrames.push(payload); },
        finish: async () => { throw new Error('unused'); },
        discard: async () => { if (failure !== 'producer') throw new Error('encoder shutdown failed'); },
      }),
      nowMs: () => 1_500,
    });
    const recording = createRecording();
    expect(await adapter.start({ recording, captureSource: { kind: 'machineLiveStream', sourceId: 'source_1', streamFamily: 'simulator.preview', targetMachineId: 'machine_1' } })).toMatchObject({ status: 'started' });
    offerFrame(frame(1, Buffer.from('safe-frame')));
    await control.beginConfidentialityHold();
    await expect(adapter.discard({ recordingId: recording.recordingId, recording, reason: 'policy_revoked' }))
      .rejects.toThrow(failure === 'encoder' ? 'encoder shutdown failed' : 'source shutdown failed');
    offerFrame(frame(2, Buffer.from('D26-stream-fixture-secret')));

    expect(Buffer.concat(encodedFrames).toString()).toBe('safe-frame');
  });

  it.each([
    { viewerStart: 1, sourceEnds: true },
    { viewerStart: 1, sourceEnds: false },
    { viewerStart: 500_000, sourceEnds: true },
    { viewerStart: 500_000, sourceEnds: false },
  ])('encodes daemon capture time with viewer clock $viewerStart and source stop $sourceEnds', async ({ viewerStart, sourceEnds }) => {
    const { createBrowserRecordingDaemonService } = await import('../service');
    const { createMachineLiveStreamCaptureRegistry } = await import('../../../peer/mediation/stream/captureRegistry');
    const { createBrowserRecordingStreamFrameCaptureAdapter } = await import('../../../recording/stream');
    const registry = createMachineLiveStreamCaptureRegistry();
    let nowMs = 1_000;
    registry.register({
      sourceId: 'source_1',
      streamFamily: 'simulator.preview',
      capabilities: { v: 1, sourceId: 'source_1', sourceKind: 'simulator', supportedCodecs: ['image.mjpeg'],
        maxFramesPerSecond: 30, inputMode: 'none', sidebands: [], health: { status: 'available' } },
      adapter: {
        async start(input) {
          input.offerFrame(frame(1, Buffer.from('initial-frame'), 1_000));
          return { ok: true, session: { stop: async () => {} } };
        },
      },
    });
    const output = { kind: 'local-file', path: '/tmp/clip.webm', mimeType: 'video/webm', fileNameHint: 'clip.webm' } as const;
    const finish = vi.fn(async () => ({ source: output, byteSize: 13 }));
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter<BrowserRecordingSessionV1>({
      captureRegistry: registry,
      nowMs: () => nowMs,
      encoderFactory: async () => ({ appendFrame: () => {}, finish, discard: async () => {} }),
    });
    const service = createBrowserRecordingDaemonService({
      now: () => nowMs,
      captureAdapters: [adapter],
      mediaWriter: {
        persistRecording: async () => ({ refKind: 'sessionMedia', mediaKind: 'video', mediaId: 'clip', mimeType: 'video/webm', sizeBytes: 13 }),
        discardRecording: async () => {},
      },
    });
    const started = await service.startRecording({
      ...createRecording(),
      targetKind: 'simulatorPreview',
      adapterKind: 'simulatorPreview',
      browserRecordingEnabled: true,
      recordingCapabilities: {
        enabled: true, available: true, attachmentsEnabled: true, supportedCaptureKinds: ['streamFrameCapture'],
        supportedAdapterKinds: ['simulatorPreview'], supportedMimeTypes: ['video/webm'], maxFps: 12,
        audioSupported: false, cursorOverlaySupported: false, actionTimelineChaptersSupported: false,
        supportedRetentionClasses: ['preSend'], disabledReasons: [], policyDeniedReasons: [],
      },
      startedAtMs: viewerStart,
      navigationGeneration: 3,
      captureSource: { kind: 'machineLiveStream', streamFamily: 'simulator.preview', sourceId: 'source_1' },
    });
    expect(started).toMatchObject({ status: 'started' });
    nowMs = 3_000;
    if (sourceEnds) await service.endRecordingWithSource('recording_1');
    else await service.stopRecording({ recordingId: 'recording_1' });

    expect(service.getRecordingStatus('recording_1')).toMatchObject({
      status: 'finalized', startedAtMs: 1_000, stoppedAtMs: 3_000, durationMs: 2_000,
      outcomeReason: sourceEnds ? 'session_closed' : 'user_stopped',
    });
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ durationMs: 2_000, frameCount: 1 }));
  });

  it.each([3_000, 168_000])(
    'stores stream evidence until Stop at %s', async stoppedAtMs => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-stream-recording-'));

    try {
      await mkdir(workingDirectory, { recursive: true });
      const outputPath = join(workingDirectory, 'recording.webm');
      const encodedFrames: Buffer[] = [];
      const stopSource = vi.fn(async () => {});
      const registry = createMachineLiveStreamCaptureRegistry();
      registry.register({
        sourceId: 'source_1',
        streamFamily: 'simulator.preview',
        capabilities: {
          v: 1,
          sourceId: 'source_1',
          sourceKind: 'simulator',
          supportedCodecs: ['image.mjpeg'],
          maxFramesPerSecond: 30,
          inputMode: 'none',
          sidebands: [],
          health: { status: 'available' },
        },
        adapter: {
          start: vi.fn(async (input) => {
            input.offerFrame(frame(1, Buffer.from('first-frame'), 1_000));
            input.offerFrame(frame(2, Buffer.from('second-frame'), 1_500));
            return { ok: true as const, session: { stop: stopSource } };
          }),
        },
      });

      let nowMs = 3_000;
      const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
        captureRegistry: registry,
        encoderFactory: async () => ({
          appendFrame: (input) => {
            encodedFrames.push(input.payload);
          },
          finish: async () => {
            const output = Buffer.concat(encodedFrames);
            await writeFile(outputPath, output);
            return {
              source: {
                kind: 'local-file' as const,
                path: outputPath,
                mimeType: 'video/webm',
                fileNameHint: 'recording.webm',
              },
              byteSize: output.byteLength,
            };
          },
          discard: vi.fn(async () => {}),
        }),
        nowMs: () => nowMs,
      });

      const recording = createRecording();
      const start = await adapter.start({
        recording,
        captureSource: {
          kind: 'machineLiveStream',
          streamFamily: 'simulator.preview',
          sourceId: 'source_1',
        },
      });

      expect(start).toEqual({ status: 'started' });
      nowMs = stoppedAtMs;

      const artifact = await adapter.stop({
        recordingId: 'recording_1',
        recording,
      });

      expect(stopSource).toHaveBeenCalledTimes(1);
      expect(artifact).toMatchObject({
        durationMs: stoppedAtMs - 1_000,
        byteSize: 'first-framesecond-frame'.length,
        frameCount: 2,
        fps: 2 / ((stoppedAtMs - 1_000) / 1000),
        mimeType: 'video/webm',
        source: {
          kind: 'local-file',
          path: outputPath,
          mimeType: 'video/webm',
        },
      });
      await expect(readFile(outputPath)).resolves.toEqual(Buffer.from('first-framesecond-frame'));
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  it('fails closed and discards encoder state when the requested stream source is unavailable', async () => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const discard = vi.fn(async () => {});
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
      captureRegistry: createMachineLiveStreamCaptureRegistry(),
      encoderFactory: async () => ({
        appendFrame: vi.fn(),
        finish: vi.fn(async () => {
          throw new Error('unexpected finish');
        }),
        discard,
      }),
      nowMs: () => 3_000,
    });

    const start = await adapter.start({
      recording: createRecording(),
      captureSource: {
        kind: 'machineLiveStream',
        streamFamily: 'missing',
      },
    });

    expect(start).toMatchObject({
      status: 'unavailable',
      reason: { code: 'browser_recording_capture_unavailable' },
    });
    expect(discard).not.toHaveBeenCalled();
  });

  it('rejects capture sources whose source id belongs to a different stream family', async () => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const registry = createMachineLiveStreamCaptureRegistry();
    const sourceStart = vi.fn(async () => ({ ok: true as const, session: { stop: vi.fn(async () => {}) } }));
    registry.register({
      sourceId: 'source_1',
      streamFamily: 'simulator.preview',
      capabilities: {
        v: 1,
        sourceId: 'source_1',
        sourceKind: 'simulator',
        supportedCodecs: ['image.mjpeg'],
        maxFramesPerSecond: 30,
        inputMode: 'none',
        sidebands: [],
        health: { status: 'available' },
      },
      adapter: { start: sourceStart },
    });
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
      captureRegistry: registry,
      encoderFactory: async () => ({
        appendFrame: vi.fn(),
        finish: vi.fn(async () => {
          throw new Error('unexpected finish');
        }),
        discard: vi.fn(async () => {}),
      }),
      nowMs: () => 3_000,
    });

    const start = await adapter.start({
      recording: createRecording(),
      captureSource: {
        kind: 'machineLiveStream',
        streamFamily: 'other.preview',
        sourceId: 'source_1',
      },
    });

    expect(start).toMatchObject({
      status: 'unavailable',
      reason: { code: 'browser_recording_capture_unavailable' },
    });
    expect(sourceStart).not.toHaveBeenCalled();
  });

  it('discards encoder state when the source adapter throws during start', async () => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const registry = createMachineLiveStreamCaptureRegistry();
    registry.register({
      sourceId: 'source_1',
      streamFamily: 'simulator.preview',
      capabilities: {
        v: 1,
        sourceId: 'source_1',
        sourceKind: 'simulator',
        supportedCodecs: ['image.mjpeg'],
        maxFramesPerSecond: 30,
        inputMode: 'none',
        sidebands: [],
        health: { status: 'available' },
      },
      adapter: {
        start: vi.fn(async () => {
          throw new Error('source start failed');
        }),
      },
    });
    const encoderDiscard = vi.fn(async () => {});
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
      captureRegistry: registry,
      encoderFactory: async () => ({
        appendFrame: vi.fn(),
        finish: vi.fn(async () => {
          throw new Error('unexpected finish');
        }),
        discard: encoderDiscard,
      }),
      nowMs: () => 3_000,
    });

    const start = await adapter.start({
      recording: createRecording(),
      captureSource: {
        kind: 'machineLiveStream',
        streamFamily: 'simulator.preview',
        sourceId: 'source_1',
      },
    });

    expect(start).toMatchObject({
      status: 'unavailable',
      reason: { code: 'browser_recording_capture_failed' },
    });
    expect(encoderDiscard).toHaveBeenCalledWith(expect.objectContaining({
      recording: expect.objectContaining({ recordingId: 'recording_1' }),
      reason: 'capture_failed',
    }));
  });

  it('discards encoder state when active source stop fails', async () => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const registry = createMachineLiveStreamCaptureRegistry();
    registry.register({
      sourceId: 'source_1',
      streamFamily: 'simulator.preview',
      capabilities: {
        v: 1,
        sourceId: 'source_1',
        sourceKind: 'simulator',
        supportedCodecs: ['image.mjpeg'],
        maxFramesPerSecond: 30,
        inputMode: 'none',
        sidebands: [],
        health: { status: 'available' },
      },
      adapter: {
        start: vi.fn(async (input) => {
          input.offerFrame(frame(1, Buffer.from('frame'), 1_000));
          return {
            ok: true as const,
            session: {
              stop: vi.fn(async () => {
                throw new Error('source stop failed');
              }),
            },
          };
        }),
      },
    });
    const encoderDiscard = vi.fn(async () => {});
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
      captureRegistry: registry,
      encoderFactory: async () => ({
        appendFrame: vi.fn(),
        finish: vi.fn(async () => {
          throw new Error('unexpected finish');
        }),
        discard: encoderDiscard,
      }),
      nowMs: () => 3_000,
    });

    const started = await adapter.start({
      recording: createRecording(),
      captureSource: {
        kind: 'machineLiveStream',
        streamFamily: 'simulator.preview',
      },
    });
    expect(started.status).toBe('started');

    await expect(adapter.stop({
      recordingId: 'recording_1',
      recording: createRecording(),
    })).rejects.toThrow('source stop failed');
    expect(encoderDiscard).toHaveBeenCalledWith(expect.objectContaining({
      recording: expect.objectContaining({ recordingId: 'recording_1' }),
      reason: 'capture_failed',
    }));
  });

  it('says when its stream ends by itself and still finishes the frames it has', async () => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const registry = createMachineLiveStreamCaptureRegistry();
    let endStream = () => {};
    registry.register({
      sourceId: 'source_1',
      streamFamily: 'simulator.preview',
      capabilities: { v: 1, sourceId: 'source_1', sourceKind: 'simulator', supportedCodecs: ['image.mjpeg'],
        maxFramesPerSecond: 30, inputMode: 'none', sidebands: [], health: { status: 'available' } },
      adapter: {
        start: async (input) => {
          input.offerFrame(frame(1, Buffer.from('frame'), 1_000));
          endStream = () => input.emitReceipt({ v: 1, id: 'peer.stream.paused', streamId: input.streamId,
            routeKind: 'loopback_direct', flowKind: 'live_stream', reasonCode: 'source_unavailable',
            terminal: true, terminalOutcome: 'error' });
          return { ok: true as const, session: { stop: async () => { throw new Error('helper is gone'); } } };
        },
      },
    });
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
      captureRegistry: registry,
      encoderFactory: async () => ({ appendFrame: () => undefined, discard: async () => {},
        finish: async () => ({ source: { kind: 'local-file', path: '/clip.mp4' }, byteSize: 5 }) }),
      nowMs: () => 3_000,
    });
    const onEnded = vi.fn();
    expect(await adapter.start({ recording: createRecording(), onEnded,
      captureSource: { kind: 'machineLiveStream', streamFamily: 'simulator.preview' } })).toEqual({ status: 'started' });
    expect(onEnded).not.toHaveBeenCalled();
    endStream();
    expect(onEnded).toHaveBeenCalledOnce();
    expect(await adapter.stop({ recordingId: 'recording_1', recording: createRecording() })).toMatchObject({ frameCount: 1 });
  });

  it('discards encoder state when active encoder finish fails after frames were accepted', async () => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const registry = createMachineLiveStreamCaptureRegistry();
    registry.register({
      sourceId: 'source_1',
      streamFamily: 'simulator.preview',
      capabilities: {
        v: 1,
        sourceId: 'source_1',
        sourceKind: 'simulator',
        supportedCodecs: ['image.mjpeg'],
        maxFramesPerSecond: 30,
        inputMode: 'none',
        sidebands: [],
        health: { status: 'available' },
      },
      adapter: {
        start: vi.fn(async (input) => {
          input.offerFrame(frame(1, Buffer.from('frame'), 1_000));
          return { ok: true as const, session: { stop: vi.fn(async () => {}) } };
        }),
      },
    });
    const encoderDiscard = vi.fn(async () => { throw new Error('cleanup failed'); });
    const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
      captureRegistry: registry,
      encoderFactory: async () => ({
        appendFrame: vi.fn(),
        finish: vi.fn(async () => {
          throw new Error('encoder finish failed');
        }),
        discard: encoderDiscard,
      }),
      nowMs: () => 3_000,
    });

    const started = await adapter.start({
      recording: createRecording(),
      captureSource: {
        kind: 'machineLiveStream',
        streamFamily: 'simulator.preview',
      },
    });
    expect(started.status).toBe('started');

    await expect(adapter.stop({
      recordingId: 'recording_1',
      recording: createRecording(),
    })).rejects.toThrow('encoder finish failed');
    expect(encoderDiscard).toHaveBeenCalledWith(expect.objectContaining({
      recording: expect.objectContaining({ recordingId: 'recording_1' }),
      reason: 'capture_failed',
    }));
  });

  it('deletes unfinished output on discard', async () => {
    const [
      { createMachineLiveStreamCaptureRegistry },
      { createBrowserRecordingStreamFrameCaptureAdapter },
    ] = await Promise.all([
      import('../../../peer/mediation/stream/captureRegistry'),
      import('../../../recording/stream'),
    ]);
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-stream-recording-discard-'));

    try {
      const outputPath = join(workingDirectory, 'recording.webm');
      const registry = createMachineLiveStreamCaptureRegistry();
      registry.register({
        sourceId: 'source_1',
        streamFamily: 'simulator.preview',
        capabilities: {
          v: 1,
          sourceId: 'source_1',
          sourceKind: 'simulator',
          supportedCodecs: ['image.mjpeg'],
          maxFramesPerSecond: 30,
          inputMode: 'none',
          sidebands: [],
          health: { status: 'available' },
        },
        adapter: {
          start: vi.fn(async (input) => {
            input.offerFrame(frame(1, Buffer.from('frame'), 1_000));
            return { ok: true as const, session: { stop: vi.fn(async () => {}) } };
          }),
        },
      });
      const encoderDiscard = vi.fn(async () => {
        await rm(outputPath, { force: true });
      });
      const adapter = createBrowserRecordingStreamFrameCaptureAdapter({
        captureRegistry: registry,
        encoderFactory: async () => ({
          appendFrame: (input) => {
            writeFileSync(outputPath, input.payload);
          },
          finish: vi.fn(async () => {
            throw new Error('unexpected finish');
          }),
          discard: encoderDiscard,
        }),
        nowMs: () => 3_000,
      });

      const started = await adapter.start({
        recording: createRecording(),
        captureSource: {
          kind: 'machineLiveStream',
          streamFamily: 'simulator.preview',
        },
      });

      expect(started.status).toBe('started');
      await expect(stat(outputPath)).resolves.toMatchObject({ size: 5 });

      await adapter.discard({
        recordingId: 'recording_1',
        recording: createRecording(),
        reason: 'user_canceled',
      });

      expect(encoderDiscard).toHaveBeenCalledTimes(1);
      await expect(stat(outputPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
