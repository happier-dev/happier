import {
  getSharedVoicePcmCapture,
  type AudioStreamFrameEvent,
  type VoicePcmCapture,
  type VoicePcmCaptureLease,
} from '@happier-dev/audio-stream-native';
import { decodeBase64 } from '@/encryption/base64';
import { VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT } from '@happier-dev/protocol/voice/runtimeConfig';

import { classifyVoiceMachineError, createVoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import { readSafeVoiceRuntimeFailureCode, recordVoiceRuntimeFailure } from '@/voice/runtime/voiceRuntimeFailureCode';
import { resolveVoicePcmCaptureAudioSession } from '@/voice/runtime/nativePcmAudioSession';
import type { MicSession } from '@/voice/runtime/mic/MicSession';

export type DaemonSpeechPcmCaptureOptions = Readonly<{
  micSession: MicSession;
  capturePurpose?: 'dictation' | 'conversation';
  sampleRate?: number;
  onAudioStarted: () => void;
  onChunk: (pcm16Bytes: Uint8Array) => Promise<void>;
  onError?: (error: ReturnType<typeof createVoiceMachineError>) => void;
  signal?: AbortSignal | null;
  maxQueuedChunks?: number;
}>;

export type DaemonSpeechPcmCapture = Readonly<{
  start: () => Promise<void>;
  stop: () => Promise<void>;
  finish: () => Promise<void>;
  waitForDrain: () => Promise<void>;
  isActive: () => boolean;
}>;

const FRAME_MS = 20;
const DEFAULT_MAX_QUEUED_CHUNKS = 8;
const TARGET_SAMPLE_RATE = VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT.sampleRateHz;
const TARGET_CHANNELS = VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT.channelCount;

function normalizePositiveInteger(value: number | null | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.trunc(value));
}

function decodePcm16Base64(value: unknown): Uint8Array | null {
  if (typeof value !== 'string') return null;
  const rawLength = value.length;
  if (rawLength === 0) return null;
  const normalized = value.charCodeAt(0) <= 32 || value.charCodeAt(rawLength - 1) <= 32
    ? value.trim()
    : value;
  // Native capture produces base64; its decoder owns alphabet handling.
  if (normalized.length === 0 || normalized.length % 4 !== 0) return null;
  const padding = normalized.endsWith('==') ? 2 : normalized.endsWith('=') ? 1 : 0;
  const byteLength = normalized.length / 4 * 3 - padding;
  if (byteLength <= 0 || byteLength % 2 !== 0) return null;
  try {
    const decoded = decodeBase64(normalized, 'base64');
    return decoded.byteLength === byteLength && decoded.byteLength % 2 === 0 ? decoded : null;
  } catch {
    return null;
  }
}

export function createDaemonSpeechPcmCapture(options: DaemonSpeechPcmCaptureOptions): DaemonSpeechPcmCapture {
  const sampleRate = options.sampleRate ?? TARGET_SAMPLE_RATE;
  const maxQueuedChunks = normalizePositiveInteger(options.maxQueuedChunks, DEFAULT_MAX_QUEUED_CHUNKS);
  let active = false;
  let audioStarted = false;
  let capture: VoicePcmCapture | null = null;
  let lease: VoicePcmCaptureLease | null = null;
  let pendingLease: Promise<VoicePcmCaptureLease> | null = null;
  let stopPromise: Promise<void> | null = null;
  let finishPromise: Promise<void> | null = null;
  let unlinkAbort = (): void => {};

  const reportError = (reason: string): void => {
    options.onError?.(createVoiceMachineError({ kind: 'provider_error', reason }));
  };

  const stop = async (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      active = false;
      unlinkAbort();
      unlinkAbort = (): void => {};
      const currentLease = lease ?? await pendingLease?.catch(() => null);
      if (currentLease) await currentLease.release();
      else await capture?.releaseUnusedCapture();
      if (lease === currentLease) lease = null;
    })().finally(() => {
      stopPromise = null;
    });
    return stopPromise;
  };

  const finish = (): Promise<void> => {
    if (finishPromise) return finishPromise;
    const currentLease = lease;
    if (!currentLease) return Promise.resolve();
    finishPromise = (async () => {
      try {
        await currentLease.finish();
        if (lease === currentLease) lease = null;
      } finally {
        active = false;
        unlinkAbort();
        unlinkAbort = (): void => {};
      }
    })().finally(() => { finishPromise = null; });
    return finishPromise;
  };

  const reportStopFailure = (error: unknown): void => {
    const failure = classifyVoiceMachineError(error, { kind: 'provider_error' });
    recordVoiceRuntimeFailure('daemon_streaming_stt', 'provider_error', failure.kind,
      readSafeVoiceRuntimeFailureCode(error) ?? failure.kind);
    options.onError?.(failure);
  };

  const failAndStop = (reason: string): void => {
    if (!active) return;
    reportError(reason);
    void stop().catch(reportStopFailure);
  };

  const handleFrame = async (event: AudioStreamFrameEvent): Promise<void> => {
    if (!active || event.sampleRate !== sampleRate || event.channels !== TARGET_CHANNELS) return;
    const pcm16Bytes = decodePcm16Base64(event.pcm16leBase64);
    if (!pcm16Bytes) return;
    if (!audioStarted) {
      audioStarted = true;
      options.onAudioStarted();
    }
    await options.onChunk(pcm16Bytes);
  };

  const start = async (): Promise<void> => {
    if (active || lease || options.signal?.aborted) return;
    capture = getSharedVoicePcmCapture();
    if (!capture) {
      reportError('daemon_streaming_stt_pcm_capture_unavailable');
      return;
    }
    if (options.signal) {
      const abort = (): void => { void stop().catch(reportStopFailure); };
      options.signal.addEventListener('abort', abort, { once: true });
      unlinkAbort = () => options.signal?.removeEventListener('abort', abort);
    }

    try {
      await options.micSession.ensureActive();
      if (options.signal?.aborted) {
        await stop();
        return;
      }
      active = true;
      const acquiring = capture.acquire({
        ownerId: 'daemon-streaming-stt',
        format: { sampleRate, channels: TARGET_CHANNELS, frameMs: FRAME_MS },
        audioSession: resolveVoicePcmCaptureAudioSession(options.capturePurpose ?? 'dictation'),
        maxQueuedFrames: maxQueuedChunks,
        shouldDeliver: () => active && !options.micSession.isMuted(),
        onFrame: handleFrame,
        onDroppedFrames: () => failAndStop('daemon_streaming_stt_pcm_backpressure'),
        onError: () => failAndStop('daemon_streaming_stt_pcm_chunk_failed'),
      });
      pendingLease = acquiring;
      try {
        lease = await acquiring;
      } finally {
        if (pendingLease === acquiring) pendingLease = null;
      }
      if (options.signal?.aborted) await stop();
    } catch {
      active = false;
      reportError('daemon_streaming_stt_pcm_capture_start_failed');
      await stop();
    }
  };

  return {
    start,
    stop,
    finish,
    waitForDrain: async () => {
      await lease?.waitForDrain();
    },
    isActive: () => active,
  };
}
