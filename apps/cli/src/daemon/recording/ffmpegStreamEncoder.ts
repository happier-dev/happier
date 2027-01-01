import { execFile, spawn as spawnProcess, type SpawnOptions } from 'node:child_process';
import { resolveCliHomeStoragePaths } from '@/configuration/homeStoragePaths';
import { observeProcessLaunch } from '@/processes/launchNotification';
import { withProcessOwnerEnvironment } from '@/processes/ownerTag';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { logger } from '@/ui/logger';
import { projectActionFailureCauseV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

import { resolveFfmpegStaticBinaryPath } from '@/daemon/runtime/ffmpegStatic';
import { createAvccFfmpegInput } from './avccFfmpegInput';
import { RecordingEncoderUnavailableError } from './encoderFailure';

import type {
  BrowserRecordingStreamFrameEncoder,
  BrowserRecordingStreamFrameEncoderFactory,
  BrowserRecordingStreamFrameEncoderOutput,
} from './stream';

export type BrowserRecordingFfmpegProcess = Readonly<{
  stdin: Writable;
  stderr?: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  once(event: 'spawn', listener: () => void): unknown;
}>;

export type BrowserRecordingFfmpegSpawn = (
  binaryPath: string,
  args: readonly string[],
  options: SpawnOptions,
) => BrowserRecordingFfmpegProcess;

export type FfmpegBrowserRecordingStreamFrameEncoderFactoryOptions = Readonly<{
  workingDirectory: string;
  outputDirectory?: string;
  resolveFfmpegBinaryPath?: () => Promise<string | null>;
  spawnFfmpeg?: BrowserRecordingFfmpegSpawn;
  randomId?: () => string;
}>;

const ENCODER_FAILED_MESSAGE = 'Browser recording ffmpeg encoder failed.';

function defaultSpawnFfmpeg(
  binaryPath: string,
  args: readonly string[],
  options: SpawnOptions,
): BrowserRecordingFfmpegProcess {
  const child = spawnProcess(binaryPath, [...args], options);
  observeProcessLaunch(child);
  return child as BrowserRecordingFfmpegProcess;
}

/** What every recorded video is stored as. The encoder produces nothing else. */
export const RECORDING_VIDEO_MIME_TYPE = 'video/mp4';

export type RecordingOutputFormat = Readonly<{
  encoder: (typeof H264_ENCODERS)[number] | 'copy';
  mimeType: typeof RECORDING_VIDEO_MIME_TYPE;
  container: 'mp4';
}>;

// yuv420p needs even dimensions. Leave out an odd last row or column: padding it draws a black line along the picture.
const RECORDING_FRAME_FILTER = 'crop=floor(iw/2)*2:floor(ih/2)*2:0:0';

// These encoders accept software yuv420p frames without a separate device/filter graph.
// Hardware availability is established by the executable, never by the host OS name.
const H264_ENCODERS = ['libx264', 'libopenh264', 'h264_videotoolbox', 'h264_mf', 'h264_nvenc', 'h264_amf'] as const;
const COPY_H264: RecordingOutputFormat = { encoder: 'copy', mimeType: RECORDING_VIDEO_MIME_TYPE, container: 'mp4' };
const formatsByExecutable = new Map<string, { identity: string; format: Promise<RecordingOutputFormat> }>();

/** The resolver revalidates the managed path; replacement changes its filesystem identity. */
export async function resolveRecordingOutputFormat(binaryPath: string): Promise<RecordingOutputFormat> {
  let identity: string;
  try {
    const info = await stat(binaryPath, { bigint: true });
    identity = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
  } catch {
    throw new RecordingEncoderUnavailableError();
  }
  const cached = formatsByExecutable.get(binaryPath);
  if (cached?.identity === identity) return cached.format;
  const format = (async (): Promise<RecordingOutputFormat> => {
    const listing = await new Promise<string>(resolve => {
      execFile(binaryPath, ['-hide_banner', '-encoders'], { windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout));
    });
    const encoders = new Set([...listing.matchAll(/^\s*V[.A-Z]{5}\s+(\S+)\s/gmu)].map(match => match[1]));
    for (const encoder of H264_ENCODERS) {
      if (!encoders.has(encoder)) continue;
      const candidate: RecordingOutputFormat = { encoder, mimeType: RECORDING_VIDEO_MIME_TYPE, container: 'mp4' };
      // Listing proves compilation, not runtime usability (including software
      // libraries). Exercise odd-sized RGB frames through the same frame filter
      // and actual muxer once per identity.
      const usable = await new Promise<boolean>(resolve => {
        execFile(binaryPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=1281x721,format=rgb24',
          '-frames:v', '1', ...buildFfmpegOutputArgs(candidate), 'pipe:1'],
        { windowsHide: true }, error => resolve(!error));
      });
      if (usable) return candidate;
    }
    throw new RecordingEncoderUnavailableError();
  })();
  formatsByExecutable.set(binaryPath, { identity, format });
  return format;
}

function buildFfmpegOutputArgs(format: RecordingOutputFormat): readonly string[] {
  return [
    '-an',
    ...(format.encoder === 'copy' ? [] : ['-vf', RECORDING_FRAME_FILTER, '-pix_fmt', 'yuv420p']),
    '-c:v',
    format.encoder,
    // Write initialization metadata before the first fragment, once the muxer
    // knows the initial decode offset. This keeps reordered frames on the
    // capture clock used by recording chapters.
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof+delay_moov',
    '-f',
    format.container,
  ];
}

function buildFfmpegArgs(input: Readonly<{
  fps: number;
  outputPath: string;
  inputFormat: 'mjpeg' | 'image2pipe' | 'flv';
  format: RecordingOutputFormat;
}>): readonly string[] {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-f', input.inputFormat,
    ...(input.inputFormat === 'flv' ? [] : ['-r', String(input.fps)]),
    '-i', 'pipe:0', ...buildFfmpegOutputArgs(input.format), input.outputPath];
}

function killFfmpeg(child: BrowserRecordingFfmpegProcess): void {
  try {
    child.kill('SIGKILL');
  } catch {
    child.kill();
  }
}

type EncoderProcessOutcome = {
  format: RecordingOutputFormat;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stderrClass: 'unclassified' | 'encoder_unavailable' | 'encoder_initialization_failed' | 'invalid_input' | 'output_write_failed' | 'no_frames_captured';
};

class RecordingEncoderError extends Error {
  constructor(readonly outcome: EncoderProcessOutcome, cause?: unknown) {
    super(ENCODER_FAILED_MESSAGE, { cause });
  }

  get failureCause() {
    return readActionFailureCauseV1({ ...projectActionFailureCauseV1(
      this.cause instanceof Error ? this.cause : createGenericFailure(this.cause), 'recording.encoder'),
      nativeErrorCode: this.outcome.signal ? `signal_${this.outcome.signal.toLowerCase()}`
        : this.outcome.exitCode !== null ? `exit_${this.outcome.exitCode}` : 'process_error',
      nativeErrorReason: this.outcome.stderrClass });
  }
}

function createGenericFailure(cause?: unknown): Error {
  return new Error(ENCODER_FAILED_MESSAGE, { cause });
}

type FfmpegEncoderState = {
  failure: Error | null;
  finished: boolean;
  discarded: boolean;
};

type RecordingPicture = { index: number; payload: Buffer };

class FfmpegBrowserRecordingStreamFrameEncoder implements BrowserRecordingStreamFrameEncoder {
  private readonly state: FfmpegEncoderState = {
    failure: null,
    finished: false,
    discarded: false,
  };
  private readonly closePromise: Promise<void>;
  private childPhase: 'running' | 'stopping' | 'closed' = 'running';
  private discardPromise: Promise<void> | null = null;
  private writtenFrames = 0;
  private lastFrame: RecordingPicture | null = null;
  private readonly waitingFrames: (RecordingPicture & { followsAdjacentCapture: boolean })[] = [];
  readonly ready: Promise<void>;
  private readonly outcome: EncoderProcessOutcome;
  private readonly avccInput: ReturnType<typeof createAvccFfmpegInput> | undefined;

  constructor(
    private readonly child: BrowserRecordingFfmpegProcess,
    private readonly outputPath: string,
    private readonly fileNameHint: string,
    private readonly startedAtMs: number,
    private readonly fps: number,
    private readonly format: RecordingOutputFormat,
    onFailure?: (error: Error) => void,
  ) {
    this.avccInput = format.encoder === 'copy' ? createAvccFfmpegInput(child.stdin) : undefined;
    this.outcome = { format, exitCode: null, signal: null, stderrClass: 'unclassified' };
    if (child.stderr) {
      const lines = createInterface({ input: child.stderr });
      lines.on('line', line => {
        // Empty-input teardown diagnostics must not replace the known capture cause.
        if (this.outcome.stderrClass === 'no_frames_captured') return;
        // Match known ffmpeg diagnostics, retaining only the closed class, never the line.
        if (/Unknown encoder/i.test(line)) this.outcome.stderrClass = 'encoder_unavailable';
        else if (/Error (?:while opening encoder|initializing output stream)|Cannot load lib|No capable devices found/i.test(line)) this.outcome.stderrClass = 'encoder_initialization_failed';
        else if (/Invalid data found when processing input|Could not find codec parameters|Error while decoding/i.test(line)) this.outcome.stderrClass = 'invalid_input';
        else if (/No space left on device|Error writing trailer|Error submitting a packet to the muxer/i.test(line)) this.outcome.stderrClass = 'output_write_failed';
      });
      child.once('close', () => lines.close());
    }
    this.ready = new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', error => reject(this.fail(error)));
    });
    this.closePromise = new Promise<void>(resolve => {
      child.once('close', (code, signal) => {
        this.outcome.exitCode = code;
        this.outcome.signal = signal;
        this.childPhase = 'closed';
        const unexpected = !this.state.finished && !this.state.discarded;
        if ((unexpected || code !== 0 || signal) && !this.state.discarded) this.fail();
        if (this.state.failure) logger.warn('[recording] encoder failed', this.outcome);
        resolve();
        if (unexpected && this.state.failure) onFailure?.(this.state.failure);
      });
    });
    child.once('error', error => { this.fail(error); this.stopChild(); });
    child.stdin.on('error', error => { this.fail(error); this.stopChild(); });
    if (!this.avccInput) {
      child.stdin.on('drain', () => {
        if (this.state.finished || this.childPhase !== 'running') return;
        try {
          this.flushWaitingFrames();
        } catch (error) {
          this.fail(error);
          this.stopChild();
        }
      });
    }
  }

  appendFrame(input: Parameters<BrowserRecordingStreamFrameEncoder['appendFrame']>[0]): false | void {
    if (this.state.discarded) {
      throw new Error('Browser recording ffmpeg encoder has been discarded.');
    }
    if (this.state.finished) {
      throw new Error('Browser recording ffmpeg encoder has already finished.');
    }
    if (this.state.failure) {
      throw this.state.failure;
    }

    try {
      if (this.avccInput) return this.avccInput.appendFrame(input);
      // JPEG has no timestamps. Sample its fixed-rate slots on the capture clock,
      // keeping the last picture across gaps. A page sends nothing more once it stands still,
      // and the encoder can need seconds for the slots of a pause. Keep the latest paint
      // in a slot and preserve the start of each still stretch when coalescing motion.
      this.flushWaitingFrames();
      const index = Math.max(0, Math.floor((input.timestampMs - this.startedAtMs) * this.fps / 1_000));
      const picture = { index, payload: input.payload };
      if (index < this.writtenFrames) {
        // This slot already has an earlier picture. The next slots hold the newer one.
        this.lastFrame = picture;
        return false;
      }
      const newest = this.waitingFrames.at(-1);
      const previous = newest ?? this.lastFrame;
      // Keep capture adjacency when coalescing removes earlier pictures from the queue.
      const followsAdjacentCapture = previous !== null && index <= previous.index + 1;
      const sameSlot = newest !== undefined && index === newest.index;
      const replaces = sameSlot || (followsAdjacentCapture && newest?.followsAdjacentCapture === true);
      if (replaces) this.waitingFrames.pop();
      this.waitingFrames.push({
        ...picture,
        followsAdjacentCapture: sameSlot ? newest.followsAdjacentCapture : followsAdjacentCapture,
      });
      this.flushWaitingFrames();
      if (replaces) return false;
    } catch (error) {
      const failure = this.fail(error);
      this.stopChild();
      throw failure;
    }
  }

  async finish(input: Parameters<BrowserRecordingStreamFrameEncoder['finish']>[0]): Promise<BrowserRecordingStreamFrameEncoderOutput> {
    if (this.state.discarded) {
      throw new Error('Browser recording ffmpeg encoder has been discarded.');
    }
    if (this.state.finished) {
      throw new Error('Browser recording ffmpeg encoder has already finished.');
    }
    this.state.finished = true;
    try {
      if (input.frameCount <= 0) {
        if (!this.state.failure) this.outcome.stderrClass = 'no_frames_captured';
        throw this.fail();
      }
      const targetFrames = this.avccInput ? 0 : Math.max(1, Math.ceil(input.durationMs * this.fps / 1_000));
      while (this.waitingFrames.length || this.writtenFrames < targetFrames) {
        if (this.state.failure || this.child.stdin.destroyed) throw this.fail();
        if (this.child.stdin.writableNeedDrain) {
          const closed = await Promise.race([
            once(this.child.stdin, 'drain').then(() => false),
            this.closePromise.then(() => true),
          ]);
          // A losing close callback still runs after drain. Only the active wait
          // may classify an early close as failure; normal exit must stay successful.
          if (closed) throw this.fail();
        }
        this.flushWaitingFrames();
        if (!this.waitingFrames.length && this.writtenFrames < targetFrames) {
          if (!this.lastFrame) throw createGenericFailure();
          if (!this.child.stdin.writableNeedDrain) this.writeFrame(this.lastFrame.payload);
        }
      }
      this.child.stdin.end();
      await this.closePromise;
      if (this.state.failure) {
        throw this.state.failure;
      }
      const outputStat = await stat(this.outputPath);
      if (!outputStat.isFile() || outputStat.size <= 0) {
        throw createGenericFailure();
      }
      return {
        source: {
          kind: 'local-file',
          path: this.outputPath,
          mimeType: this.format.mimeType,
          fileNameHint: this.fileNameHint,
        },
        byteSize: outputStat.size,
        playbackClock: this.avccInput?.playbackClock(),
        cleanup: async () => {
          await this.removeOutput();
        },
      };
    } catch (error) {
      const failure = this.fail(error);
      // Cleanup failure must not replace the encoder's original failure.
      await this.discard({ recording: input.recording, reason: 'capture_failed' }).catch(() => undefined);
      throw failure;
    } finally {
      this.lastFrame = null;
      this.waitingFrames.length = 0;
    }
  }

  discard(_input: Parameters<BrowserRecordingStreamFrameEncoder['discard']>[0]): Promise<void> {
    if (this.discardPromise) return this.discardPromise;
    this.state.discarded = true;
    this.lastFrame = null;
    this.waitingFrames.length = 0;
    this.discardPromise = (async () => {
      this.stopChild();
      await this.closePromise;
      await this.removeOutput();
    })();
    return this.discardPromise;
  }

  private stopChild(): void {
    if (this.childPhase !== 'running') return;
    this.childPhase = 'stopping';
    killFfmpeg(this.child);
    this.child.stdin.destroy();
  }

  private fail(cause?: unknown): Error {
    if (!this.state.failure) {
      this.state.failure = new RecordingEncoderError(this.outcome, cause);
    }
    return this.state.failure;
  }

  private writeFrame(payload: Buffer): void {
    // write(false) still accepted this slot. The next slot waits for drain.
    this.child.stdin.write(payload);
    this.writtenFrames += 1;
  }

  private flushWaitingFrames(): void {
    while (!this.child.stdin.writableNeedDrain) {
      const frame = this.waitingFrames[0];
      if (!frame) return;
      if (this.writtenFrames < frame.index) {
        this.writeFrame(this.lastFrame?.payload ?? frame.payload);
        continue;
      }
      this.waitingFrames.shift();
      if (this.writtenFrames === frame.index) this.writeFrame(frame.payload);
      this.lastFrame = frame;
    }
  }

  private async removeOutput(): Promise<void> {
    await rm(this.outputPath, { force: true });
  }
}

export function createFfmpegBrowserRecordingStreamFrameEncoderFactory(
  options: FfmpegBrowserRecordingStreamFrameEncoderFactoryOptions,
): BrowserRecordingStreamFrameEncoderFactory {
  const resolveFfmpegBinaryPath = options.resolveFfmpegBinaryPath ?? resolveFfmpegStaticBinaryPath;
  const spawnFfmpeg = options.spawnFfmpeg ?? defaultSpawnFfmpeg;
  const randomId = options.randomId ?? randomUUID;
  const paths = resolveCliHomeStoragePaths(options.workingDirectory);

  return async ({ recording, codecId, onFailure }) => {
    const outputDirectory = recording.destination?.kind === 'capture'
      ? paths.privateCaptureRecordingsDir
      : options.outputDirectory ?? paths.recordingsDir;
    const ffmpegBinaryPath = await resolveFfmpegBinaryPath();
    if (!ffmpegBinaryPath) {
      throw new RecordingEncoderUnavailableError();
    }
    const format = codecId === 'h264.avcc' ? COPY_H264 : await resolveRecordingOutputFormat(ffmpegBinaryPath);
    await mkdir(outputDirectory, { recursive: true });
    // The existing opaque UUID is a portable filename; recording IDs need no filename cutoff.
    const fileNameHint = `browser-recording-${randomId()}.${format.container}`;
    const outputPath = join(outputDirectory, fileNameHint);
    const fps = Math.max(1, Math.floor(recording.fps));
    const args = buildFfmpegArgs({
      inputFormat: codecId === 'h264.avcc' ? 'flv' : codecId === 'image.frame.v1' ? 'image2pipe' : 'mjpeg',
      fps,
      format,
      outputPath,
    });
    const child = spawnFfmpeg(ffmpegBinaryPath, args, {
      env: withProcessOwnerEnvironment(process.env, { kind: 'happier', component: 'recording_encoder' }),
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });
    const encoder = new FfmpegBrowserRecordingStreamFrameEncoder(
      child,
      outputPath,
      fileNameHint,
      recording.startedAtMs,
      fps,
      format,
      onFailure,
    );
    try {
      await encoder.ready;
    } catch (error) {
      await encoder.discard({ recording, reason: 'capture_failed' }).catch(() => undefined);
      throw error;
    }
    return encoder;
  };
}
