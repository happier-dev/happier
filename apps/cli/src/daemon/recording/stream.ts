import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { MACHINE_LIVE_STREAM_BASELINE_CODEC_V1 } from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';
import type { BrowserRecordingMachineLiveStreamCaptureSourceV1, BrowserRecordingOutcomeReasonV1, MachineLiveStreamCaptureSourceV1, MachineLiveStreamFrameV1, MachineLiveStreamReceiptV1, MachineLiveStreamStartRequestV1 } from '@happier-dev/protocol';

import type {
  BrowserRecordingCaptureAdapter,
  BrowserRecordingCapturedArtifact,
  BrowserRecordingDaemonUnavailableReason,
  RecordingSession,
} from './service';
import type { MachineLiveStreamCaptureSession } from '../peer/mediation/stream/captureAdapter';
import type {
  MachineLiveStreamCaptureRegistry,
  MachineLiveStreamRegisteredCaptureSource,
} from '../peer/mediation/stream/captureRegistry';
import { startMachineLiveStreamFramePump } from '../peer/mediation/stream/framePump';
import { recordingEncoderFailure } from './encoderFailure';

export type BrowserRecordingStreamFrameEncoderFrame = Readonly<{
  sequence: number;
  timestampMs: number;
  payloadKind: Extract<MachineLiveStreamFrameV1['payloadKind'], 'image_delta' | 'image_keyframe'>;
  payload: Buffer;
}>;

export type BrowserRecordingStreamFrameEncoderOutput = Readonly<{
  source: BrowserRecordingCapturedArtifact['source'];
  byteSize: number;
  cleanup?: () => Promise<void>;
}>;

export type BrowserRecordingStreamFrameEncoder = Readonly<{
  /** false skips an incoming frame while the OS pipe is draining; no caller queues it. */
  appendFrame(input: BrowserRecordingStreamFrameEncoderFrame): false | void;
  finish(input: Readonly<{
    recording: RecordingSession;
    frameCount: number;
    durationMs: number;
  }>): Promise<BrowserRecordingStreamFrameEncoderOutput>;
  discard(input: Readonly<{
    recording: RecordingSession;
    reason: BrowserRecordingOutcomeReasonV1;
  }>): Promise<void>;
}>;

type BrowserRecordingStreamRegisteredCaptureSource = MachineLiveStreamRegisteredCaptureSource & Readonly<{
  capabilities: MachineLiveStreamCaptureSourceV1;
}>;

function hasRecordingFrameCodec(
  source: MachineLiveStreamRegisteredCaptureSource,
): source is BrowserRecordingStreamRegisteredCaptureSource {
  return source.capabilities?.supportedCodecs.some(codec => codec === MACHINE_LIVE_STREAM_BASELINE_CODEC_V1 || codec === 'image.frame.v1') === true;
}

export type BrowserRecordingStreamFrameEncoderFactory = ((
  input: Readonly<{
    recording: RecordingSession;
    // The PMS capture-source descriptors are only meaningful to the live-stream producer; the
    // ffmpeg encoder ignores them. They are optional so the same canonical encoder factory can be
    // reused by frame producers that have no machine-live-stream source (e.g. the CDP screencast
    // producer feeds JPEG frames straight from Chromium).
    captureSource?: BrowserRecordingMachineLiveStreamCaptureSourceV1;
    registeredSource?: BrowserRecordingStreamRegisteredCaptureSource;
    outputMimeType: 'video/webm' | 'video/mp4';
  }>,
) => Promise<BrowserRecordingStreamFrameEncoder>) & Readonly<{
  resolveOutputMimeType?: () => Promise<'video/mp4' | 'video/webm' | null>;
}>;

export type BrowserRecordingStreamFrameCaptureAdapterOptions<R extends RecordingSession = RecordingSession> = Readonly<{
  captureRegistry: MachineLiveStreamCaptureRegistry;
  encoderFactory: BrowserRecordingStreamFrameEncoderFactory;
  sourceMachineId?: string;
  targetMachineId?: string;
  nowMs?: () => number;
  emitReceipt?: (receipt: MachineLiveStreamReceiptV1) => void;
  resolveInputControl?: (recording: R) => import('../surfaces/inputControl').SurfaceInputControl | undefined;
}>;

type ActiveStreamRecording<R extends RecordingSession> = Readonly<{
  recording: R;
  encoder: BrowserRecordingStreamFrameEncoder;
  captureSession: MachineLiveStreamCaptureSession;
  frameCount: () => number;
  fatalError: () => unknown;
}>;

function unavailable(
  code: BrowserRecordingDaemonUnavailableReason['code'],
  message: string,
): BrowserRecordingDaemonUnavailableReason {
  return { code, message };
}

function resolveCaptureSource(
  value: unknown,
): BrowserRecordingMachineLiveStreamCaptureSourceV1 | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<BrowserRecordingMachineLiveStreamCaptureSourceV1>;
  return candidate.kind === 'machineLiveStream' ? candidate as BrowserRecordingMachineLiveStreamCaptureSourceV1 : null;
}

function buildStartRequest(input: Readonly<{
  recording: RecordingSession;
  captureSource: BrowserRecordingMachineLiveStreamCaptureSourceV1;
  sourceMachineId: string;
  targetMachineId: string;
}>): MachineLiveStreamStartRequestV1 {
  const maxFramesPerSecond = Math.max(1, Math.floor(input.recording.fps));
  return {
    v: 1,
    streamId: input.recording.recordingId,
    streamFamily: input.captureSource.streamFamily,
    routeKind: 'loopback_direct',
    sourceMachineId: input.captureSource.sourceMachineId ?? input.sourceMachineId,
    targetMachineId: input.captureSource.targetMachineId ?? input.targetMachineId,
    maxFramesPerSecond,
  };
}

function calculateFps(frameCount: number, durationMs: number): number {
  if (durationMs <= 0) return frameCount > 0 ? frameCount : 0;
  return frameCount / (durationMs / 1000);
}

async function stopCaptureSession(captureSession: MachineLiveStreamCaptureSession): Promise<void> {
  await captureSession.stop();
}

export function createBrowserRecordingStreamFrameCaptureAdapter<R extends RecordingSession = RecordingSession>(
  options: BrowserRecordingStreamFrameCaptureAdapterOptions<R>,
): BrowserRecordingCaptureAdapter<R> {
  const nowMs = options.nowMs ?? (() => Date.now());
  const activeByRecordingId = new Map<string, ActiveStreamRecording<R>>();

  return {
    captureKind: 'streamFrameCapture',

    async start(input) {
      const control = options.resolveInputControl?.(input.recording);
      if (activeByRecordingId.has(input.recording.recordingId)) {
        return {
          status: 'unavailable',
          reason: unavailable(
            'browser_recording_already_active',
            'Browser stream recording is already active.',
          ),
        };
      }
      if (input.recording.mimeType !== 'video/webm' && input.recording.mimeType !== 'video/mp4') {
        return {
          status: 'unavailable',
          reason: unavailable(
            'browser_recording_mime_unavailable',
            'Machine live-stream recording requires a video output type.',
          ),
        };
      }

      const captureSource = resolveCaptureSource(input.captureSource);
      if (!captureSource) {
        return {
          status: 'unavailable',
          reason: unavailable(
            'browser_recording_capture_unavailable',
            'Machine live-stream capture requires an explicit capture source.',
          ),
        };
      }
      const resolved = options.captureRegistry.resolve({
        sourceId: captureSource.sourceId,
        streamFamily: captureSource.streamFamily,
      });
      if (!resolved.ok) {
        return {
          status: 'unavailable',
          reason: unavailable(
            'browser_recording_capture_unavailable',
            resolved.diagnostic.reasonCode,
          ),
        };
      }
      const capabilities = resolved.source.capabilities;
      if (capabilities && capabilities.health.status !== 'available') {
        return {
          status: 'unavailable',
          reason: unavailable(
            'browser_recording_capture_unavailable',
            capabilities.health.reasonCode ?? 'Machine live-stream source is unavailable.',
          ),
        };
      }
      if (!hasRecordingFrameCodec(resolved.source)) {
        return {
          status: 'unavailable',
          reason: unavailable(
            'browser_recording_capture_unavailable',
            'Machine live-stream recording requires image capture frames.',
          ),
        };
      }

      let encoder: BrowserRecordingStreamFrameEncoder;
      try {
        encoder = await options.encoderFactory({
          recording: input.recording,
          captureSource,
          registeredSource: resolved.source,
          outputMimeType: input.recording.mimeType,
        });
      } catch (error) {
        return {
          status: 'unavailable',
          reason: recordingEncoderFailure(error),
        };
      }

      let frameCount = 0;
      let fatalError: unknown = null;
      const pump = startMachineLiveStreamFramePump({
        streamId: input.recording.recordingId,
        routeKind: 'loopback_direct',
        caps: buildStartRequest({
          recording: input.recording,
          captureSource,
          sourceMachineId: options.sourceMachineId ?? 'local-machine',
          targetMachineId: options.targetMachineId ?? options.sourceMachineId ?? 'local-machine',
        }),
        startedAtMs: input.recording.startedAtMs,
        nowMs,
        emitFrame: (frame) => {
          // The live source may remain admitted for the human viewer. Its recording consumer
          // follows the existing input owner's hold, including late frames during shutdown.
          if (control?.isObservationHeld()) return;
          if (frame.payloadKind === 'metadata') return;
          const payload = Buffer.from(frame.payloadBase64, 'base64');
          try {
            const accepted = encoder.appendFrame({
              sequence: frame.sequence,
              timestampMs: frame.timestampMs,
              payloadKind: frame.payloadKind,
              payload,
            });
            if (accepted !== false) frameCount += 1;
          } catch (error) {
            fatalError = error;
          }
        },
        emitReceipt: (receipt) => {
          options.emitReceipt?.(receipt);
        },
      });
      const startRequest = buildStartRequest({
        recording: input.recording,
        captureSource,
        sourceMachineId: options.sourceMachineId ?? 'local-machine',
        targetMachineId: options.targetMachineId ?? options.sourceMachineId ?? 'local-machine',
      });

      const capture = await resolved.source.adapter.start({
        streamId: input.recording.recordingId,
        streamFamily: captureSource.streamFamily,
        sourceMachineId: startRequest.sourceMachineId,
        targetMachineId: startRequest.targetMachineId,
        caps: startRequest,
        startRequest,
        startedAtMs: input.recording.startedAtMs,
        expiresAtMs: Number.POSITIVE_INFINITY,
        nowMs,
        offerFrame: pump.offerFrame,
        applyControl: pump.applyControl,
        emitReceipt: (receipt) => {
          options.emitReceipt?.(receipt);
        },
      }).catch(async () => {
        await encoder.discard({ recording: input.recording, reason: 'capture_failed' }).catch(() => undefined);
        return null;
      });
      if (!capture) {
        return {
          status: 'unavailable',
          reason: unavailable(
            'browser_recording_capture_failed',
            'Browser recording capture failed to start.',
          ),
        };
      }
      if (!capture.ok) {
        await encoder.discard({ recording: input.recording, reason: 'capture_unavailable' });
        return {
          status: 'unavailable',
          reason: unavailable('browser_recording_capture_unavailable', capture.reasonCode),
        };
      }
      if (fatalError) {
        await stopCaptureSession(capture.session).catch(() => undefined);
        await encoder.discard({ recording: input.recording, reason: 'capture_failed' });
        return {
          status: 'unavailable',
          reason: unavailable('browser_recording_capture_failed', 'Browser recording frame encoding failed.'),
        };
      }

      activeByRecordingId.set(input.recording.recordingId, {
        recording: input.recording,
        encoder,
        captureSession: capture.session,
        frameCount: () => frameCount,
        fatalError: () => fatalError,
      });
      return { status: 'started' };
    },

    async stop(input) {
      const active = activeByRecordingId.get(input.recordingId);
      if (!active) {
        throw new Error('Browser stream recording is not active.');
      }
      try {
        await stopCaptureSession(active.captureSession);
        const fatalError = active.fatalError();
        if (fatalError) throw fatalError;
        const durationMs = Math.max(0, nowMs() - active.recording.startedAtMs);
        const output = await active.encoder.finish({
          recording: active.recording,
          frameCount: active.frameCount(),
          durationMs,
        });
        activeByRecordingId.delete(input.recordingId);
        return {
          durationMs,
          byteSize: output.byteSize,
          frameCount: active.frameCount(),
          fps: Math.min(active.recording.fps, calculateFps(active.frameCount(), durationMs)),
          mimeType: output.source.mimeType ?? active.recording.mimeType,
          source: output.source,
          cleanup: output.cleanup,
        };
      } catch (error) {
        await active.encoder.discard({ recording: active.recording, reason: 'capture_failed' }).catch(cleanupError => {
          logger.warn('[recording] cleanup failed', { failureCause: projectActionFailureCauseV1(cleanupError, 'recording.cleanup') });
        });
        activeByRecordingId.delete(input.recordingId);
        throw active.fatalError() ?? error;
      }
    },

    async discard(input) {
      const active = activeByRecordingId.get(input.recordingId);
      if (!active) return;
      activeByRecordingId.delete(input.recordingId);
      try {
        await stopCaptureSession(active.captureSession);
      } finally {
        await active.encoder.discard({ recording: active.recording, reason: input.reason });
      }
    },
  };
}
