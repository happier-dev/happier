import {
  createWebPcmCapture,
  type WebPcmCapture,
  type WebPcmCaptureError,
} from '@/voice/runtime/input/WebPcmCapture.web';
import {
  decodePcm16LeBase64,
  encodePcm16LeBytesBase64,
} from './Pcm16LeBase64';
import type {
  VoicePlaybackInterruptionMode,
  VoicePlaybackInterruptionResolution,
} from '@/voice/runtime/playback/VoicePlaybackController';
import type {
  VoiceOutputFocusApplication,
  VoiceOutputFocusState,
  VoiceOutputDrainResult,
  VoiceOutputPlayback,
} from '@happier-dev/plugin-sdk/voice/client';
import { VOICE_RUNTIME_CONFIG_DEFAULTS } from '@/voice/runtime/voiceRuntimeConfigDefaults';

type CanonicalMicPort = Readonly<{
  reportsTrackEnd?: boolean;
  ensureActive?(): Promise<void>;
  isMuted?(): boolean;
  getStream(): MediaStream | null;
  getAudioContext?(): AudioContext | null;
  ensurePlaybackContext?(): AudioContext | null;
}>;

type OutputScheduler = Readonly<{
  enqueue(samples: Int16Array): boolean;
  beginCandidate(): VoicePlaybackInterruptionMode;
  resolveCandidate(resolution: VoicePlaybackInterruptionResolution): void;
  setOutputFocusState(state: VoiceOutputFocusState): VoiceOutputFocusApplication;
  clear(): void;
  stop(): void;
  waitForDrain(signal: AbortSignal): Promise<VoiceOutputDrainResult>;
  captureOutputPlayback(): VoiceOutputPlayback;
  playbackCursorMs(): number;
  outputLevel(): number;
}>;

type CreateOutputScheduler = (input: Readonly<{
  context: AudioContext;
  sampleRate: number;
}>) => OutputScheduler;

export { decodePcm16LeBase64, encodePcm16LeBase64 } from './Pcm16LeBase64';

function createDefaultOutputScheduler(input: Parameters<CreateOutputScheduler>[0]): OutputScheduler {
  type ScheduledSource = Readonly<{
    source: AudioBufferSourceNode;
    samples: Int16Array;
    startAt: number;
  }>;
  const sources = new Set<ScheduledSource>();
  const retained: Int16Array[] = [];
  let nextStart = input.context.currentTime;
  let playedSeconds = 0;
  let level = 0;
  let stopped = false;
  let interruptionCandidateActive = false;
  let outputFocusState: VoiceOutputFocusState = 'active';
  let outputClearEpoch = 0;
  const gainNode = typeof input.context.createGain === 'function' ? input.context.createGain() : null;
  if (gainNode) gainNode.connect(input.context.destination);
  const setGain = (value: number): boolean => {
    if (!gainNode) return false;
    const normalized = Math.max(0, Math.min(1, value));
    if (typeof gainNode.gain.setTargetAtTime === 'function') {
      gainNode.gain.setTargetAtTime(normalized, input.context.currentTime, 0.015);
    } else {
      gainNode.gain.value = normalized;
    }
    return true;
  };
  const applyOutputFocus = (): VoiceOutputFocusApplication => {
    if (!gainNode) return outputFocusState === 'active' ? 'applied' : 'unsupported';
    const gain = outputFocusState === 'suspended'
      ? 0
      : outputFocusState === 'ducked'
        ? VOICE_RUNTIME_CONFIG_DEFAULTS.turnTaking.interruption.duckGain
        : 1;
    return setGain(gain) ? 'applied' : 'unsupported';
  };
  const drainWaiters = new Set<(result: VoiceOutputDrainResult) => void>();
  const settleDrain = () => {
    if (sources.size > 0 || retained.length > 0) return;
    for (const resolve of drainWaiters) resolve('completed');
    drainWaiters.clear();
  };
  const stopScheduled = (retainTail: boolean): void => {
    const now = input.context.currentTime;
    for (const scheduled of sources) {
      const elapsedSamples = Math.max(0, Math.min(
        scheduled.samples.length,
        Math.floor((now - scheduled.startAt) * input.sampleRate),
      ));
      playedSeconds += elapsedSamples / input.sampleRate;
      if (retainTail && elapsedSamples < scheduled.samples.length) {
        retained.push(scheduled.samples.subarray(elapsedSamples));
      }
      scheduled.source.onended = null;
      try { scheduled.source.stop(); } catch {}
      try { scheduled.source.disconnect(); } catch {}
    }
    sources.clear();
    nextStart = now;
    level = 0;
  };
  const clear = (): void => {
    outputClearEpoch += 1;
    for (const resolve of drainWaiters) resolve('cancelled');
    drainWaiters.clear();
    stopScheduled(false);
    retained.length = 0;
    interruptionCandidateActive = false;
    applyOutputFocus();
    settleDrain();
  };
  const schedule = (samples: Int16Array): boolean => {
    if (stopped || samples.length === 0) return false;
    const duration = samples.length / input.sampleRate;
    const buffer = input.context.createBuffer(1, samples.length, input.sampleRate);
    const channel = buffer.getChannelData(0);
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const raw = samples[index]!;
      const sample = raw / (raw < 0 ? 32768 : 32767);
      channel[index] = sample;
      sum += sample * sample;
    }
    level = Math.min(1, Math.sqrt(sum / Math.max(1, samples.length)));
    const source = input.context.createBufferSource();
    source.buffer = buffer;
    source.connect(gainNode ?? input.context.destination);
    const startAt = Math.max(input.context.currentTime, nextStart);
    nextStart = startAt + duration;
    const scheduled: ScheduledSource = { source, samples, startAt };
    sources.add(scheduled);
    source.onended = () => {
      if (!sources.delete(scheduled)) return;
      playedSeconds += duration;
      if (sources.size === 0) level = 0;
      try { source.disconnect(); } catch {}
      settleDrain();
    };
    source.start(startAt);
    return true;
  };
  const scheduler: OutputScheduler = Object.freeze({
    enqueue(samples: Int16Array): boolean {
      if (stopped || samples.length === 0) return false;
      if (interruptionCandidateActive) {
        retained.push(samples);
        return true;
      }
      return schedule(samples);
    },
    beginCandidate(): VoicePlaybackInterruptionMode {
      if (stopped) return 'unsupported';
      if (interruptionCandidateActive) return 'retained';
      // Keep views of the accepted PCM in playback order while the existing
      // interruption coordinator decides whether to discard or resume it.
      interruptionCandidateActive = true;
      stopScheduled(true);
      settleDrain();
      return 'retained';
    },
    resolveCandidate(resolution): void {
      if (!interruptionCandidateActive) return;
      if (resolution === 'confirmed') {
        clear();
        return;
      }
      interruptionCandidateActive = false;
      for (const samples of retained) schedule(samples);
      retained.length = 0;
      settleDrain();
    },
    setOutputFocusState(state: VoiceOutputFocusState): VoiceOutputFocusApplication {
      if (state === 'suspended') outputClearEpoch += 1;
      outputFocusState = state;
      return applyOutputFocus();
    },
    clear,
    stop() {
      if (stopped) return;
      stopped = true;
      clear();
      try { gainNode?.disconnect(); } catch {}
    },
    async waitForDrain(signal: AbortSignal): Promise<VoiceOutputDrainResult> {
      if (signal.aborted || stopped) return 'cancelled';
      if (sources.size === 0 && retained.length === 0) return 'completed';
      return await new Promise<VoiceOutputDrainResult>((resolve) => {
        const done = (result: VoiceOutputDrainResult) => { signal.removeEventListener('abort', aborted); drainWaiters.delete(done); resolve(result); };
        const aborted = () => done('cancelled');
        drainWaiters.add(done);
        signal.addEventListener('abort', aborted, { once: true });
      });
    },
    captureOutputPlayback(): VoiceOutputPlayback {
      const epoch = outputClearEpoch;
      const audible = outputFocusState !== 'suspended';
      return { waitForDrain: async signal => {
        if (!audible || epoch !== outputClearEpoch) return 'cancelled';
        const result = await scheduler.waitForDrain(signal);
        return epoch === outputClearEpoch ? result : 'cancelled';
      } };
    },
    playbackCursorMs: () => {
      const now = input.context.currentTime;
      let activeSeconds = 0;
      for (const scheduled of sources) {
        activeSeconds += Math.max(0, Math.min(
          scheduled.samples.length / input.sampleRate,
          now - scheduled.startAt,
        ));
      }
      return Math.round((playedSeconds + activeSeconds) * 1_000);
    },
    outputLevel: () => interruptionCandidateActive || outputFocusState === 'suspended' ? 0 : level,
  });
  return scheduler;
}

/**
 * After a stall the page gets everything the audio thread recorded at once. The Voice service ends a call that sends
 * more than about four seconds of audio in one burst, so half of that is sent and older speech is left out.
 */
const MAX_INPUT_AGE_MS = 2_000;

export function createWebSocketPcmMedia(input: Readonly<{
  mic: CanonicalMicPort;
  input: Readonly<{ sampleRate: number; chunkMs: number }>;
  output: Readonly<{ sampleRate: number }>;
  onInputChunk(base64Pcm16Le: string): void;
  onInputError?(error: WebPcmCaptureError): void;
  onInputReady?(): void;
  onOutputLevel?(level: number): void;
  createCapture?: typeof createWebPcmCapture;
  createOutputScheduler?: CreateOutputScheduler;
}>) {
  const createCapture = input.createCapture ?? createWebPcmCapture;
  const createOutputScheduler = input.createOutputScheduler ?? createDefaultOutputScheduler;
  let capture: WebPcmCapture | null = null;
  let mediaSignal: AbortSignal | null = null;
  let captureStart: Promise<void> | null = null;
  let playback: OutputScheduler | null = null;
  let stopped = false;
  let stopPromise: Promise<void> | null = null;
  let latestInputLevel = 0;
  let terminalError: Error | null = null;
  let outputFocusState: VoiceOutputFocusState = 'active';
  const terminalListeners = new Set<(error: Error) => void>();
  const publishOutputLevel = (level: number): void => {
    try {
      input.onOutputLevel?.(Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0)));
    } catch {
      // Meter observers are diagnostics/UI only and cannot retain media.
    }
  };

  /**
   * The browser sibling of the native PCM terminal contract. A capture fault
   * stops both media halves, so the connection must learn the session is dead:
   * without this the transport stays nominally open while the microphone and
   * the assistant's voice are both gone. The failure is latched so a subscriber
   * attached after the fault is told immediately rather than waiting forever.
   */
  const failTerminal = (error: Error): void => {
    if (terminalError || stopped) return;
    terminalError = error;
    for (const listener of terminalListeners) {
      try {
        listener(error);
      } catch {
        // One observer cannot prevent connection teardown or other observers.
      }
    }
    void stopMedia();
  };

  const stopMedia = async (): Promise<void> => {
    if (stopPromise) return stopPromise;
    if (stopped) return;
    stopped = true;
    const currentCapture = capture;
    const currentPlayback = playback;
    capture = null;
    mediaSignal = null;
    captureStart = null;
    playback = null;
    latestInputLevel = 0;
    stopPromise = (async () => {
      // Playback is released before capture shutdown is awaited (the same order the
      // native transport uses): a capture stop that rejects or never settles must
      // not leave the assistant still audible after Stop.
      currentPlayback?.stop();
      publishOutputLevel(0);
      await currentCapture?.stop();
    })().finally(() => {
      stopPromise = null;
    });
    await stopPromise;
  };

  const startCapture = async (signal: AbortSignal): Promise<void> => {
    let captureFailure: Error | null = null;
    const startingCapture = createCapture({
      mic: {
        reportsTrackEnd: input.mic.reportsTrackEnd,
        ensureActive: input.mic.ensureActive ?? (async () => {}),
        isMuted: input.mic.isMuted ?? (() => false),
        getStream: input.mic.getStream,
        getAudioContext: input.mic.getAudioContext,
      },
      format: { sampleRate: input.input.sampleRate, channels: 1, encoding: 'pcm16le' },
      chunkMs: input.input.chunkMs,
      maxChunkAgeMs: MAX_INPUT_AGE_MS,
      fallback: 'allow_script_processor',
      signal,
      onError(error) {
        if (capture !== startingCapture) return;
        const failure = Object.assign(new Error(error), { code: error });
        captureFailure = failure;
        try {
          input.onInputError?.(error);
        } catch {
          // Diagnostic observers must not retain capture or playback resources.
        } finally {
          failTerminal(failure);
        }
      },
      onChunk({ bytes, level }) {
        if (stopped || capture !== startingCapture) return;
        latestInputLevel = Math.max(0, Math.min(1, level));
        input.onInputChunk(encodePcm16LeBytesBase64(bytes));
      },
    });
    capture = startingCapture;
    try {
      await startingCapture.start();
      // Capture reports startup faults through onError, whose terminal cleanup
      // retires capture before start settles. Preserve that typed failure.
      if (captureFailure) throw captureFailure;
      if (signal.aborted || stopped || capture !== startingCapture) {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      }
      if (!startingCapture.isActive()) {
        throw Object.assign(new Error('pcm_media_unavailable'), { code: 'pcm_media_unavailable' });
      }
      input.onInputReady?.();
    } catch (error) {
      if (capture === startingCapture) await stopMedia();
      else if (stopPromise) await stopPromise;
      throw error;
    }
  };

  const startInput = async (): Promise<void> => {
    const signal = mediaSignal;
    if (!signal || signal.aborted) return;
    captureStart ??= startCapture(signal);
    await captureStart;
  };

  const pcm = Object.freeze({
    async start(signal: AbortSignal): Promise<void> {
      if (stopPromise) await stopPromise;
      if (capture || playback) throw new Error('pcm_media_already_started');
      if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const context = input.mic.ensurePlaybackContext?.() ?? input.mic.getAudioContext?.() ?? null;
      if (!context) throw Object.assign(new Error('pcm_media_unavailable'), { code: 'pcm_media_unavailable' });
      stopped = false;
      terminalError = null;
      playback = createOutputScheduler({ context, ...input.output });
      if (playback.setOutputFocusState(outputFocusState) === 'unsupported') {
        throw Object.assign(new Error('pcm_output_focus_unsupported'), {
          code: 'pcm_output_focus_unsupported',
        });
      }
      mediaSignal = signal;
      if (input.mic.isMuted?.() !== true) await startInput();
    },
    async stop(): Promise<void> {
      await stopMedia();
    },
    subscribeTerminal(listener: (error: Error) => void): Readonly<{ remove: () => void }> {
      terminalListeners.add(listener);
      if (terminalError) listener(terminalError);
      return Object.freeze({ remove: () => terminalListeners.delete(listener) });
    },
    playbackCursorMs: (): number => playback?.playbackCursorMs() ?? 0,
    beginOutputInterruptionCandidate: (): VoicePlaybackInterruptionMode => {
      const mode = playback?.beginCandidate() ?? 'unsupported';
      publishOutputLevel(playback?.outputLevel() ?? 0);
      return mode;
    },
    resolveOutputInterruptionCandidate(resolution: VoicePlaybackInterruptionResolution): void {
      playback?.resolveCandidate(resolution);
      publishOutputLevel(playback?.outputLevel() ?? 0);
    },
    setOutputFocusState(state: VoiceOutputFocusState): VoiceOutputFocusApplication {
      outputFocusState = state;
      if (terminalError) return 'unsupported';
      return playback?.setOutputFocusState(state) ?? 'applied';
    },
  });

  return Object.freeze({
    pcm,
    startInput,
    enqueueOutput(base64Pcm16Le: string): boolean {
      const samples = decodePcm16LeBase64(base64Pcm16Le);
      if (!playback) return false;
      const accepted = playback.enqueue(samples);
      if (accepted) publishOutputLevel(playback.outputLevel());
      return accepted;
    },
    clearOutput() {
      playback?.clear();
      publishOutputLevel(0);
    },
    beginOutputInterruptionCandidate: pcm.beginOutputInterruptionCandidate,
    resolveOutputInterruptionCandidate: pcm.resolveOutputInterruptionCandidate,
    async waitForOutputDrain(signal: AbortSignal) { return await playback?.waitForDrain(signal) ?? 'cancelled'; },
    captureOutputPlayback(): VoiceOutputPlayback {
      return playback?.captureOutputPlayback() ?? { waitForDrain: async () => 'cancelled' };
    },
    playbackCursorMs: () => playback?.playbackCursorMs() ?? 0,
    inputLevel: () => capture?.level() ?? latestInputLevel,
    outputLevel: () => playback?.outputLevel() ?? 0,
  });
}
