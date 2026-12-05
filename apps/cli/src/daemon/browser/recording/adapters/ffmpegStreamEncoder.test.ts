import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type {
  BrowserRecordingMachineLiveStreamCaptureSourceV1,
  BrowserRecordingSessionV1,
} from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

// The fake binary identity only stands in for child-process feature probing.
// Real playback cases below still launch and decode with the managed FFmpeg.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { basename } = await import('node:path');
  const { promisify } = await import('node:util');
  return { ...actual, execFile: Object.assign((...args: Parameters<typeof actual.execFile>) => {
    if (basename(args[0]) === 'fixture-ffmpeg') {
      args[3]?.(null, ' V..... libx264 H.264 encoder\n', '');
      return undefined;
    }
    return actual.execFile(...args);
  }, { [promisify.custom]: promisify(actual.execFile) }) };
});

async function createProbeFixture(directory: string): Promise<string> {
  const binary = join(directory, 'fixture-ffmpeg');
  await writeFile(binary, 'executable identity');
  return binary;
}

import type { MachineLiveStreamRegisteredCaptureSource } from '../../../peer/mediation/stream/captureRegistry';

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

const captureSource: BrowserRecordingMachineLiveStreamCaptureSourceV1 = {
  kind: 'machineLiveStream',
  streamFamily: 'simulator.preview',
  sourceId: 'source_1',
};

const registeredSource = {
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
    start: vi.fn(),
  },
} satisfies MachineLiveStreamRegisteredCaptureSource;

class FakeFfmpegProcess extends EventEmitter {
  readonly chunks: Buffer[] = [];
  readonly kill = vi.fn(() => true);
  readonly stdin: Writable;

  constructor(
    private readonly outputPath: string,
    private readonly closeCode: number,
    private readonly writeReturns: boolean = true,
  ) {
    super();
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        this.chunks.push(Buffer.from(chunk));
        callback();
      },
      final: (callback) => {
        void (async () => {
          await mkdir(dirname(this.outputPath), { recursive: true });
          await writeFile(this.outputPath, Buffer.concat(this.chunks));
          callback();
          queueMicrotask(() => {
            this.emit('close', this.closeCode, null);
          });
        })().catch((error) => {
          callback(error instanceof Error ? error : new Error(String(error)));
        });
      },
    });
    const originalWrite = this.stdin.write.bind(this.stdin);
    this.stdin.write = ((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
      originalWrite(chunk, encodingOrCallback as BufferEncoding, callback);
      return this.writeReturns;
    }) as Writable['write'];
    queueMicrotask(() => this.emit('spawn'));
  }
}

function outputPathFromArgs(args: readonly string[]): string {
  return args[args.length - 1] ?? '';
}

describe('browser recording ffmpeg stream encoder', () => {
  it.for([[16, 16, 16, 16], [1280, 577, 1280, 577], [1279, 576, 1279, 576], [1279, 577, 1279, 577],
    [1281, 577, 800, 601], [800, 601, 1281, 577]])('encodes playable changing frames at %i×%i resized to %i×%i', async ([width, height, nextWidth, nextHeight], { skip }) => {
    const { resolveFfmpegStaticBinaryPath } = await import('../../../runtime/ffmpegStatic');
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../../recording/ffmpegStreamEncoder');
    const binary = await resolveFfmpegStaticBinaryPath();
    // Source-only developer/test installs may omit this optional runtime payload.
    // This case certifies real playback only where the installed encoder is available.
    if (!binary) return skip(true, 'installed ffmpeg-static payload unavailable; playback not verified');
    const run = promisify(execFile);
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-real-encoder-'));
    try {
      const frame = async (color: string, frameWidth: number, frameHeight: number) => (await run(binary, ['-f', 'lavfi', '-i', `color=c=${color}:s=${frameWidth}x${frameHeight},format=rgb24`,
        '-frames:v', '1', '-pix_fmt', 'yuvj444p', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'], { encoding: 'buffer' })).stdout;
      const factory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory });
      const encoder = await factory({ recording: createRecording(), captureSource, registeredSource, outputMimeType: 'video/webm' });
      encoder.appendFrame({ sequence: 1, timestampMs: 1_000, payloadKind: 'image_keyframe', payload: await frame('red', width, height) });
      encoder.appendFrame({ sequence: 2, timestampMs: 1_500, payloadKind: 'image_keyframe', payload: await frame('blue', nextWidth, nextHeight) });
      const output = await encoder.finish({ recording: createRecording(), frameCount: 2, durationMs: 1_000 });
      try {
        if (output.source.kind !== 'local-file') throw new Error('expected recorded video file');
        expect(output.source.mimeType).toBe('video/mp4');
        const inspection = await run(binary, ['-hide_banner', '-i', output.source.path, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-']);
        expect(inspection.stderr).toMatch(/Input #0, mov,mp4,/u);
        expect(inspection.stderr).toMatch(/Video: h264\b/u);
        const picture = (await run(binary, ['-hide_banner', '-loglevel', 'error', '-i', output.source.path, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'ppm', 'pipe:1'],
          { encoding: 'buffer', maxBuffer: (width + 1) * (height + 1) * 3 + 1024 })).stdout;
        expect(picture.subarray(0, 40).toString('ascii').split('\n').slice(0, 3)).toEqual([
          'P6', `${width + width % 2} ${height + height % 2}`, '255',
        ]);
        const decoded = (await run(binary, ['-hide_banner', '-loglevel', 'error', '-i', output.source.path, '-vf', 'scale=16:16', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
          { encoding: 'buffer' })).stdout;
        const frameBytes = 16 * 16 * 3;
        expect(decoded.length).toBe(12 * frameBytes);
        expect(decoded[0]).toBeGreaterThan(decoded[2]);
        const last = decoded.length - frameBytes;
        expect(decoded[last + 2]).toBeGreaterThan(decoded[last]);
      } finally { await output.cleanup?.(); }
    } finally { await rm(workingDirectory, { recursive: true, force: true }); }
  });

  it('writes machine-live-stream MJPEG frames to a local H.264 MP4 artifact through bundled ffmpeg', async () => {
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../../recording/ffmpegStreamEncoder');
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-ffmpeg-encoder-'));
    const spawned: FakeFfmpegProcess[] = [];
    const spawnFfmpeg = vi.fn((binaryPath: string, args: readonly string[]) => {
      const child = new FakeFfmpegProcess(outputPathFromArgs(args), 0);
      spawned.push(child);
      return child;
    });

    try {
      const factory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({
        workingDirectory,
        resolveFfmpegBinaryPath: async () => createProbeFixture(workingDirectory),
        spawnFfmpeg,
        randomId: () => 'uuid_1',
      });

      const encoder = await factory({
        recording: createRecording(),
        captureSource,
        registeredSource,
        outputMimeType: 'video/webm',
      });
      encoder.appendFrame({
        sequence: 1,
        timestampMs: 1_000,
        payloadKind: 'image_keyframe',
        payload: Buffer.from('first-frame'),
      });
      encoder.appendFrame({
        sequence: 2,
        timestampMs: 1_500,
        payloadKind: 'image_delta',
        payload: Buffer.from('second-frame'),
      });

      const output = await encoder.finish({
        recording: createRecording(),
        frameCount: 2,
        durationMs: 2_000,
      });

      expect(spawnFfmpeg).toHaveBeenCalledWith(
        join(workingDirectory, 'fixture-ffmpeg'),
        expect.arrayContaining(['-f', 'mjpeg', '-i', 'pipe:0', 'libx264', 'mp4']),
        expect.objectContaining({ stdio: ['pipe', 'ignore', 'pipe'] }),
      );
      const expectedFrames = Buffer.concat([
        ...Array.from({ length: 6 }, () => Buffer.from('first-frame')),
        ...Array.from({ length: 18 }, () => Buffer.from('second-frame')),
      ]);
      expect(output).toMatchObject({
        byteSize: expectedFrames.length,
        source: {
          kind: 'local-file',
          mimeType: 'video/mp4',
          fileNameHint: expect.stringMatching(/\.mp4$/),
        },
      });
      expect(output.source.kind).toBe('local-file');
      if (output.source.kind !== 'local-file') return;
      expect(output.source.path).toContain(join(workingDirectory, '.happier', 'tmp', 'browser-recordings'));
      expect(JSON.stringify(output)).not.toContain(Buffer.from('first-frame').toString('base64'));
      await expect(readFile(output.source.path)).resolves.toEqual(expectedFrames);
      await output.cleanup?.();
      await expect(stat(output.source.path)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.kill).not.toHaveBeenCalled();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  it('fails closed when bundled ffmpeg is unavailable', async () => {
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../../recording/ffmpegStreamEncoder');
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-ffmpeg-encoder-missing-'));

    try {
      const factory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({
        workingDirectory,
        resolveFfmpegBinaryPath: async () => null,
        spawnFfmpeg: vi.fn(),
      });

      await expect(factory({
        recording: createRecording(),
        captureSource,
        registeredSource,
        outputMimeType: 'video/webm',
      })).rejects.toMatchObject({ code: 'encoder_unavailable' });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  it('does not admit an encoder whose process cannot spawn', async () => {
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../../recording/ffmpegStreamEncoder');
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-ffmpeg-spawn-fail-'));
    try {
      const factory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory,
        resolveFfmpegBinaryPath: async () => createProbeFixture(workingDirectory),
        spawnFfmpeg: () => {
          const child = new EventEmitter();
          queueMicrotask(() => {
            child.emit('error', new Error('spawn ENOENT'));
            child.emit('close', -2, null);
          });
          return Object.assign(child, { stdin: new Writable({ write: (_chunk, _encoding, done) => done() }), kill: () => false });
        },
      });
      await expect(factory({ recording: createRecording(), outputMimeType: 'video/webm' }))
        .rejects.toThrow('Browser recording ffmpeg encoder failed.');
    } finally { await rm(workingDirectory, { recursive: true, force: true }); }
  });

  it('removes partial output and surfaces a generic error when ffmpeg fails', async () => {
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../../recording/ffmpegStreamEncoder');
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-ffmpeg-encoder-fail-'));
    const spawnFfmpeg = vi.fn((_binaryPath: string, args: readonly string[]) => new FakeFfmpegProcess(outputPathFromArgs(args), 1));

    try {
      const factory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({
        workingDirectory,
        resolveFfmpegBinaryPath: async () => createProbeFixture(workingDirectory),
        spawnFfmpeg,
        randomId: () => 'uuid_2',
      });
      const encoder = await factory({
        recording: createRecording(),
        captureSource,
        registeredSource,
        outputMimeType: 'video/webm',
      });
      encoder.appendFrame({
        sequence: 1,
        timestampMs: 1_000,
        payloadKind: 'image_keyframe',
        payload: Buffer.from('frame'),
      });

      await expect(encoder.finish({
        recording: createRecording(),
        frameCount: 1,
        durationMs: 1_000,
      })).rejects.toThrow('Browser recording ffmpeg encoder failed.');
      const outputPath = outputPathFromArgs(spawnFfmpeg.mock.calls[0]?.[1] ?? []);
      expect(outputPath).not.toBe('');
      await expect(stat(outputPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  it('stores a frame accepted by stdin when its write signals backpressure', async () => {
    const { createFfmpegBrowserRecordingStreamFrameEncoderFactory } = await import('../../../recording/ffmpegStreamEncoder');
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-browser-ffmpeg-encoder-backpressure-'));
    const spawned: FakeFfmpegProcess[] = [];
    const spawnFfmpeg = vi.fn((_binaryPath: string, args: readonly string[]) => {
      const child = new FakeFfmpegProcess(outputPathFromArgs(args), 0, false);
      spawned.push(child);
      return child;
    });

    try {
      const factory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({
        workingDirectory,
        resolveFfmpegBinaryPath: async () => createProbeFixture(workingDirectory),
        spawnFfmpeg,
      });
      const encoder = await factory({
        recording: createRecording(),
        captureSource,
        registeredSource,
        outputMimeType: 'video/webm',
      });

      expect(() => encoder.appendFrame({
        sequence: 1,
        timestampMs: 1_000,
        payloadKind: 'image_keyframe',
        payload: Buffer.from('frame'),
      })).not.toThrow();
      const output = await encoder.finish({ recording: createRecording(), frameCount: 1, durationMs: 1_000 });
      expect(output.byteSize).toBe(12 * Buffer.byteLength('frame'));
      expect(spawned[0]?.kill).not.toHaveBeenCalled();
      await output.cleanup?.();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
