type AudioProcessEventLike = Readonly<{
  inputBuffer: Readonly<{
    sampleRate: number;
    numberOfChannels: number;
    getChannelData(channel: number): Float32Array;
  }>;
  outputBuffer?: Readonly<{
    numberOfChannels: number;
    getChannelData(channel: number): Float32Array;
  }>;
}>;

type ScriptProcessorNodeLike = Readonly<{
  connect(destination: unknown): void;
  disconnect(): void;
}> & {
  onaudioprocess: ((event: AudioProcessEventLike) => void) | null;
};

type AudioWorkletPortLike = {
  close?(): void;
  onmessage: ((event: Readonly<{ data: unknown }>) => void) | null;
};

type AudioWorkletNodeLike = Readonly<{
  connect(destination: unknown): void;
  disconnect(): void;
  port: AudioWorkletPortLike;
}>;

type AudioWorkletNodeConstructorLike = new (
  context: unknown,
  name: string,
  options?: AudioWorkletNodeOptions,
) => AudioWorkletNodeLike;

type MediaStreamAudioSourceNodeLike = Readonly<{
  connect(destination: unknown): void;
  disconnect(): void;
}>;

type AudioContextLike = Readonly<{
  destination: unknown;
  sampleRate: number;
  currentTime?: number;
  state?: AudioContextState | string;
  resume?(): Promise<void>;
  audioWorklet?: Readonly<{ addModule(moduleUrl: string): Promise<void> }>;
  createMediaStreamSource(stream: MediaStream): MediaStreamAudioSourceNodeLike;
  createScriptProcessor?(
    bufferSize: number,
    inputChannels: number,
    outputChannels: number,
  ): ScriptProcessorNodeLike;
}>;

type DocumentLike = Readonly<{
  visibilityState?: string;
  addEventListener?(eventName: 'visibilitychange', listener: () => void): void;
  removeEventListener?(eventName: 'visibilitychange', listener: () => void): void;
}>;

type UrlLike = Readonly<{
  createObjectURL?(blob: Blob): string;
  revokeObjectURL?(url: string): void;
}>;

type AudioTrackLike = Readonly<{
  addEventListener?(eventName: 'ended', listener: () => void): void;
  removeEventListener?(eventName: 'ended', listener: () => void): void;
}>;

export type WebPcmCaptureError =
  | 'audio_user_gesture_required'
  | 'pcm_capture_backpressure'
  | 'pcm_capture_chunk_failed'
  | 'pcm_capture_device_lost'
  | 'pcm_capture_invalid_chunk'
  | 'pcm_capture_media_source_failed'
  | 'pcm_capture_mic_acquisition_failed'
  | 'pcm_capture_mic_state_unavailable'
  | 'pcm_capture_resume_failed'
  | 'pcm_capture_unavailable';

export type WebPcmCaptureChunk = Readonly<{
  bytes: Uint8Array;
  level: number;
}>;

export type WebPcmCaptureOptions = Readonly<{
  mic: Readonly<{
    reportsTrackEnd?: boolean;
    ensureActive?(): Promise<void>;
    isMuted?(): boolean;
    getStream(): MediaStream | null;
    getAudioContext?(): AudioContext | null;
  }>;
  format: Readonly<{
    sampleRate: number;
    channels: 1;
    encoding: 'pcm16le';
  }>;
  chunkMs: number;
  fallback: 'allow_script_processor' | 'disabled';
  onChunk(chunk: WebPcmCaptureChunk): Promise<void> | void;
  onError?(error: WebPcmCaptureError, cause?: unknown): void;
  onFallbackActivated?(kind: 'script_processor'): void;
  signal?: AbortSignal | null;
  processorBufferSize?: number;
  maxQueuedChunks?: number;
  /** Live listeners only: leave out audio that a stalled page could not take for longer than this. */
  maxChunkAgeMs?: number;
}>;

export type WebPcmCapture = Readonly<{
  start(): Promise<void>;
  finish(): Promise<void>;
  stop(): Promise<void>;
  waitForDrain(): Promise<void>;
  isActive(): boolean;
  level(): number;
}>;

const DEFAULT_PROCESSOR_BUFFER_SIZE = 4096;
const DEFAULT_MAX_QUEUED_CHUNKS = 8;
const WORKLET_PROCESSOR_NAME = 'happier-web-pcm-capture';
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x0102]).buffer)[0] === 0x02;
const workletRegistrations = new WeakMap<AudioContextLike, Promise<void>>();

function normalizePositiveInteger(value: number | null | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.trunc(value));
}

function normalizeLevel(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : 0;
}

function zeroOutputBuffer(event: AudioProcessEventLike): void {
  const output = event.outputBuffer;
  if (!output) return;
  for (let channel = 0; channel < output.numberOfChannels; channel += 1) {
    output.getChannelData(channel).fill(0);
  }
}

function mixToMono(
  inputBuffer: AudioProcessEventLike['inputBuffer'],
  scratch: Float32Array,
): Readonly<{ samples: Float32Array; scratch: Float32Array }> {
  const channelCount = Math.max(1, Math.trunc(inputBuffer.numberOfChannels || 1));
  const reference = inputBuffer.getChannelData(0);
  if (channelCount === 1) return { samples: reference, scratch };
  const mixed = scratch.length === reference.length ? scratch : new Float32Array(reference.length);
  mixed.fill(0);
  const invChannels = 1 / channelCount;
  const length = mixed.length;
  for (let channel = 0; channel < channelCount; channel += 1) {
    const channelData = inputBuffer.getChannelData(channel);
    for (let index = 0; index < length; index += 1) {
      mixed[index] += (channelData[index] ?? 0) * invChannels;
    }
  }
  return { samples: mixed, scratch: mixed };
}

function calculateLevel(samples: Float32Array): number {
  const length = samples.length;
  if (length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < length; index += 1) {
    const sample = samples[index]!;
    sum += sample * sample;
  }
  return normalizeLevel(Math.sqrt(sum / length));
}

function createStreamingLinearResampler(targetRate: number): Readonly<{
  push(samples: Float32Array, sourceRate: number): Float32Array;
  reset(): void;
}> {
  let pending = new Float32Array(0);
  let pendingLength = 0;
  let output = new Float32Array(0);
  let position = 0;
  let currentSourceRate: number | null = null;
  const reset = (): void => {
    pendingLength = 0;
    position = 0;
    currentSourceRate = null;
  };
  return Object.freeze({
    push(samples, sourceRate) {
      if (samples.length === 0 || !Number.isFinite(sourceRate) || sourceRate <= 0) {
        return output.subarray(0, 0);
      }
      if (currentSourceRate !== null && currentSourceRate !== sourceRate) reset();
      currentSourceRate = sourceRate;
      if (sourceRate === targetRate && pendingLength === 0) return samples;
      const required = pendingLength + samples.length;
      if (pending.length < required) {
        const grown = new Float32Array(required);
        grown.set(pending.subarray(0, pendingLength));
        pending = grown;
      }
      pending.set(samples, pendingLength);
      pendingLength = required;
      const ratio = sourceRate / targetRate;
      const capacity = Math.max(0, Math.ceil((pendingLength - 1 - position) / ratio));
      if (output.length < capacity) output = new Float32Array(capacity);
      let written = 0;
      while (position + 1 < pendingLength) {
        const leftIndex = Math.floor(position);
        const fraction = position - leftIndex;
        const left = pending[leftIndex]!;
        const right = pending[leftIndex + 1]!;
        output[written++] = left + (right - left) * fraction;
        position += ratio;
      }
      const removable = Math.min(Math.floor(position), Math.max(0, pendingLength - 1));
      pending.copyWithin(0, removable, pendingLength);
      pendingLength -= removable;
      position -= removable;
      // The capture owner consumes this reusable view before the next push.
      return output.subarray(0, written);
    },
    reset,
  });
}

function floatToInt16(value: number): number {
  const clamped = Math.max(-1, Math.min(1, value));
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

function encodePcm16Le(samples: Int16Array, sampleBytes?: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  if (IS_LITTLE_ENDIAN) {
    bytes.set(sampleBytes ?? new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
    return bytes;
  }
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    view.setInt16(index * 2, samples[index] ?? 0, true);
  }
  return bytes;
}

function isAudioContextSuspended(context: AudioContextLike): boolean {
  const state = String(context.state ?? '');
  return state === 'suspended' || state === 'interrupted';
}

async function resumeAudioContextIfNeeded(context: AudioContextLike): Promise<void> {
  if (!isAudioContextSuspended(context) || typeof context.resume !== 'function') return;
  await context.resume();
}

function getDocumentLike(): DocumentLike | null {
  return (globalThis as typeof globalThis & { document?: DocumentLike }).document ?? null;
}

function getUrlLike(): UrlLike | null {
  return (globalThis as typeof globalThis & { URL?: UrlLike }).URL ?? null;
}

function getAudioWorkletNodeConstructor(): AudioWorkletNodeConstructorLike | null {
  const constructor = (globalThis as typeof globalThis & {
    AudioWorkletNode?: AudioWorkletNodeConstructorLike;
  }).AudioWorkletNode;
  return typeof constructor === 'function' ? constructor : null;
}

function readBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function readWorkletChunk(data: unknown, expectedBytes: number): WebPcmCaptureChunk | null {
  if (!data || typeof data !== 'object') return null;
  const payload = data as Readonly<{ type?: unknown; bytes?: unknown; level?: unknown }>;
  if (payload.type !== 'pcm16le') return null;
  const bytes = readBytes(payload.bytes);
  if (!bytes || bytes.byteLength !== expectedBytes || bytes.byteLength % 2 !== 0) return null;
  return { bytes, level: normalizeLevel(payload.level) };
}

function buildAudioWorkletSource(): string {
  return `
const createResampler = ${createStreamingLinearResampler.toString()};
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x0102]).buffer)[0] === 0x02;
class HappierWebPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { targetSampleRate, targetSamplesPerChunk } = options.processorOptions;
    this.chunkSize = targetSamplesPerChunk;
    this.resampler = createResampler(targetSampleRate);
    if (IS_LITTLE_ENDIAN) {
      this.pendingSamples = new Int16Array(this.chunkSize);
      this.pending = null;
      this.pendingView = null;
    } else {
      this.pendingSamples = null;
      this.pending = new Uint8Array(this.chunkSize * 2);
      this.pendingView = new DataView(this.pending.buffer);
    }
    this.written = 0;
    this.mono = new Float32Array(0);
  }

  mixToMono(channels) {
    const channelCount = channels.length;
    if (channelCount === 1) return channels[0];
    const length = channels[0].length;
    if (this.mono.length !== length) this.mono = new Float32Array(length);
    this.mono.fill(0);
    const invChannels = 1 / channelCount;
    for (let c = 0; c < channelCount; c++) {
      const channel = channels[c];
      for (let index = 0; index < length; index++) this.mono[index] += (channel[index] || 0) * invChannels;
    }
    return this.mono;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (output) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
    }
    const channels = inputs[0];
    if (!channels || !channels[0] || channels[0].length === 0) return true;
    const mono = this.mixToMono(channels);
    const monoLen = mono.length;
    let sum = 0;
    for (let i = 0; i < monoLen; i++) {
      const sample = mono[i];
      sum += sample * sample;
    }
    const level = Math.max(0, Math.min(1, Math.sqrt(sum / monoLen)));
    const resampled = this.resampler.push(mono, sampleRate);
    const resampledLen = resampled.length;
    for (let i = 0; i < resampledLen; i++) {
      const sample = resampled[i];
      const value = Math.max(-1, Math.min(1, sample));
      const int16 = value < 0 ? Math.round(value * 32768) : Math.round(value * 32767);
      if (this.pendingSamples) {
        this.pendingSamples[this.written++] = int16;
      } else {
        this.pendingView.setInt16(this.written++ * 2, int16, true);
      }
      if (this.written === this.chunkSize) {
        const buffer = this.pendingSamples ? this.pendingSamples.buffer : this.pending.buffer;
        this.port.postMessage({ type: 'pcm16le', bytes: buffer, level, capturedAt: currentTime }, [buffer]);
        // Transferred storage belongs to the receiver; only the next output chunk allocates.
        if (this.pendingSamples) {
          this.pendingSamples = new Int16Array(this.chunkSize);
        } else {
          this.pending = new Uint8Array(this.chunkSize * 2);
          this.pendingView = new DataView(this.pending.buffer);
        }
        this.written = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', HappierWebPcmCaptureProcessor);
`;
}

export function createWebPcmCapture(options: WebPcmCaptureOptions): WebPcmCapture {
  const targetSampleRate = normalizePositiveInteger(options.format.sampleRate, 16_000);
  const targetSamplesPerChunk = Math.max(
    1,
    Math.round(targetSampleRate * normalizePositiveInteger(options.chunkMs, 20) / 1_000),
  );
  const processorBufferSize = normalizePositiveInteger(
    options.processorBufferSize,
    DEFAULT_PROCESSOR_BUFFER_SIZE,
  );
  const maxQueuedChunks = normalizePositiveInteger(
    options.maxQueuedChunks,
    DEFAULT_MAX_QUEUED_CHUNKS,
  );

  let active = false;
  let failure: WebPcmCaptureError | null = null;
  let lifecycleVersion = 0;
  let deliveryVersion = 0;
  let startPromise: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let cancelFinish: ((error: Error) => void) | null = null;
  let sourceNode: MediaStreamAudioSourceNodeLike | null = null;
  let processorNode: ScriptProcessorNodeLike | null = null;
  let workletNode: AudioWorkletNodeLike | null = null;
  const pendingSamples = new Int16Array(targetSamplesPerChunk);
  const pendingSampleBytes = new Uint8Array(pendingSamples.buffer, pendingSamples.byteOffset, pendingSamples.byteLength);
  let pendingSampleCount = 0;
  let monoScratch: Float32Array = new Float32Array(0);
  const resampler = createStreamingLinearResampler(targetSampleRate);
  let queuedChunks = 0;
  let latestLevel = 0;
  const pendingQueue: WebPcmCaptureChunk[] = [];
  let queueHead = 0;
  let drainPromise: Promise<void> | null = null;
  let unlinkAbort = (): void => {};
  let unlinkVisibility = (): void => {};
  let unlinkDeviceLoss = (): void => {};

  const cleanup = (releaseAbort = true): void => {
    active = false;
    pendingSampleCount = 0;
    resampler.reset();
    latestLevel = 0;
    if (releaseAbort) {
      unlinkAbort();
      unlinkAbort = () => {};
    }
    unlinkVisibility();
    unlinkVisibility = () => {};
    unlinkDeviceLoss();
    unlinkDeviceLoss = () => {};
    if (workletNode) {
      workletNode.port.onmessage = null;
      try { workletNode.port.close?.(); } catch {}
      try { workletNode.disconnect(); } catch {}
      workletNode = null;
    }
    if (processorNode) {
      processorNode.onaudioprocess = null;
      try { processorNode.disconnect(); } catch {}
      processorNode = null;
    }
    if (sourceNode) {
      try { sourceNode.disconnect(); } catch {}
      sourceNode = null;
    }
  };

  const stop = async (): Promise<void> => {
    lifecycleVersion += 1;
    deliveryVersion += 1;
    // Ownership moves here, so an outstanding start is abandoned rather than
    // joined: `performStart` bails and cleans up at its next version check, and
    // a startup step the browser never settles (an unanswered permission
    // prompt, a suspended context) can no longer pin Stop. Dropping the handle
    // also stops a later `start()` from re-binding to that abandoned attempt.
    startPromise = null;
    cancelFinish?.(failure
      ? Object.assign(new Error(failure), { code: failure })
      : Object.assign(new Error('PCM capture was cancelled'), { name: 'AbortError' }));
    cancelFinish = null;
    stopPromise = null;
    cleanup();
    pendingQueue.length = 0;
    queueHead = 0;
    drainPromise = null;
    queuedChunks = 0;
  };

  const finish = async (): Promise<void> => {
    if (stopPromise) return stopPromise;
    // Detach new browser admission without invalidating already admitted chunks.
    lifecycleVersion += 1;
    startPromise = null;
    cleanup(false);
    const releaseAbort = unlinkAbort;
    const cancellation = new Promise<never>((_resolve, reject) => { cancelFinish = reject; });
    const finishing = Promise.race([
      (drainPromise ?? Promise.resolve()).then(() => {
        if (failure) throw Object.assign(new Error(failure), { code: failure });
      }),
      cancellation,
    ]).finally(() => {
      releaseAbort();
      if (unlinkAbort === releaseAbort) unlinkAbort = () => {};
      if (stopPromise === finishing) {
        stopPromise = null;
        cancelFinish = null;
      }
    });
    stopPromise = finishing;
    return finishing;
  };

  const fail = (reason: WebPcmCaptureError, cause?: unknown): void => {
    if (failure) return;
    failure = reason;
    try {
      if (cause === undefined) options.onError?.(reason);
      else options.onError?.(reason, cause);
    } catch {
      // Error observers must not prevent deterministic capture teardown.
    } finally {
      void stop();
    }
  };

  const runDrainLoop = async (version: number): Promise<void> => {
    try {
      while (queueHead < pendingQueue.length && version === deliveryVersion) {
        const chunk = pendingQueue[queueHead]!;
        pendingQueue[queueHead] = undefined as unknown as WebPcmCaptureChunk;
        queueHead += 1;
        if (queueHead >= pendingQueue.length) {
          pendingQueue.length = 0;
          queueHead = 0;
        }
        try {
          await options.onChunk(chunk);
        } catch {
          if (version === deliveryVersion) fail('pcm_capture_chunk_failed');
        } finally {
          if (version === deliveryVersion) queuedChunks = Math.max(0, queuedChunks - 1);
        }
      }
    } finally {
      if (version === deliveryVersion) {
        drainPromise = null;
      }
    }
  };

  const enqueueChunk = (chunk: WebPcmCaptureChunk): void => {
    if (!active || options.mic.isMuted?.() === true) return;
    latestLevel = normalizeLevel(chunk.level);
    if (queuedChunks >= maxQueuedChunks) {
      fail('pcm_capture_backpressure');
      return;
    }
    queuedChunks += 1;
    pendingQueue.push(chunk);
    if (!drainPromise) {
      drainPromise = runDrainLoop(deliveryVersion);
    }
  };

  const handleAudioProcess = (event: AudioProcessEventLike): void => {
    zeroOutputBuffer(event);
    if (!active || options.mic.isMuted?.() === true) return;
    const mixed = mixToMono(event.inputBuffer, monoScratch);
    monoScratch = mixed.scratch;
    const mono = mixed.samples;
    const level = calculateLevel(mono);
    const resampled = resampler.push(mono, event.inputBuffer.sampleRate);
    const resampledLength = resampled.length;
    for (let index = 0; index < resampledLength; index += 1) {
      pendingSamples[pendingSampleCount++] = floatToInt16(resampled[index]!);
      if (pendingSampleCount === targetSamplesPerChunk) {
        pendingSampleCount = 0;
        enqueueChunk({ bytes: encodePcm16Le(pendingSamples, pendingSampleBytes), level });
        if (!active) break;
      }
    }
  };

  const attachVisibilityResume = (context: AudioContextLike): void => {
    const documentLike = getDocumentLike();
    if (typeof documentLike?.addEventListener !== 'function'
      || typeof documentLike.removeEventListener !== 'function') return;
    const onVisibilityChange = (): void => {
      if (active && documentLike.visibilityState === 'visible') {
        void resumeAudioContextIfNeeded(context).catch(() => {
          fail('pcm_capture_resume_failed');
        });
      }
    };
    documentLike.addEventListener('visibilitychange', onVisibilityChange);
    unlinkVisibility = () => documentLike.removeEventListener?.('visibilitychange', onVisibilityChange);
  };

  const attachDeviceLoss = (stream: MediaStream): void => {
    if (options.mic.reportsTrackEnd) return;
    const tracks = typeof stream.getAudioTracks === 'function'
      ? stream.getAudioTracks() as readonly AudioTrackLike[]
      : [];
    const onEnded = (): void => fail('pcm_capture_device_lost');
    for (const track of tracks) track.addEventListener?.('ended', onEnded);
    unlinkDeviceLoss = () => {
      for (const track of tracks) track.removeEventListener?.('ended', onEnded);
    };
  };

  const tryStartWorklet = async (
    context: AudioContextLike,
    version: number,
  ): Promise<boolean> => {
    const audioWorklet = context.audioWorklet;
    const WorkletNode = getAudioWorkletNodeConstructor();
    const urlLike = getUrlLike();
    if (typeof audioWorklet?.addModule !== 'function'
      || !WorkletNode
      || typeof Blob !== 'function'
      || typeof urlLike?.createObjectURL !== 'function') return false;

    try {
      let registration = workletRegistrations.get(context);
      if (!registration) {
        const moduleUrl = urlLike.createObjectURL(new Blob([buildAudioWorkletSource()], { type: 'application/javascript' }));
        registration = audioWorklet.addModule(moduleUrl).finally(() => {
          try { urlLike.revokeObjectURL?.(moduleUrl); } catch {}
        });
        workletRegistrations.set(context, registration);
        void registration.catch(() => { workletRegistrations.delete(context); });
      }
      await registration;
      if (version !== lifecycleVersion || options.signal?.aborted) return true;
      workletNode = new WorkletNode(context, WORKLET_PROCESSOR_NAME, {
        processorOptions: { targetSampleRate, targetSamplesPerChunk },
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      workletNode.port.onmessage = (event) => {
        if (!active || options.mic.isMuted?.() === true) return;
        const capturedAt = (event.data as Readonly<{ capturedAt?: unknown }> | null)?.capturedAt;
        if (options.maxChunkAgeMs !== undefined && typeof capturedAt === 'number' && context.currentTime !== undefined
          && (context.currentTime - capturedAt) * 1_000 > options.maxChunkAgeMs) return;
        const chunk = readWorkletChunk(event.data, targetSamplesPerChunk * 2);
        if (!chunk) {
          fail('pcm_capture_invalid_chunk');
          return;
        }
        enqueueChunk(chunk);
      };
      sourceNode?.connect(workletNode);
      workletNode.connect(context.destination);
      return true;
    } catch {
      if (version !== lifecycleVersion || options.signal?.aborted) return true;
      if (workletNode) {
        workletNode.port.onmessage = null;
        try { workletNode.disconnect(); } catch {}
        workletNode = null;
      }
      return false;
    }
  };

  const startFallback = (context: AudioContextLike): boolean => {
    if (options.fallback !== 'allow_script_processor'
      || typeof context.createScriptProcessor !== 'function') return false;
    processorNode = context.createScriptProcessor(processorBufferSize, 1, 1);
    try { options.onFallbackActivated?.('script_processor'); } catch {}
    processorNode.onaudioprocess = handleAudioProcess;
    sourceNode?.connect(processorNode);
    processorNode.connect(context.destination);
    return true;
  };

  const performStart = async (version: number): Promise<void> => {
    failure = null;
    queuedChunks = 0;
    pendingSampleCount = 0;
    pendingQueue.length = 0;
    queueHead = 0;
    drainPromise = null;
    if (options.signal?.aborted || version !== lifecycleVersion) return;

    if (options.signal) {
      const onAbort = (): void => { void stop(); };
      options.signal.addEventListener('abort', onAbort, { once: true });
      unlinkAbort = () => options.signal?.removeEventListener('abort', onAbort);
    }

    try {
      await options.mic.ensureActive?.();
    } catch (error) {
      fail('pcm_capture_mic_acquisition_failed', error);
      return;
    }
    if (options.signal?.aborted || version !== lifecycleVersion) {
      cleanup();
      return;
    }
    const stream = options.mic.getStream();
    const context = options.mic.getAudioContext?.() as AudioContextLike | null | undefined;
    if (!stream || !context) {
      fail('pcm_capture_mic_state_unavailable');
      return;
    }
    // Autoplay-blocked resume promises stay pending until a person interacts.
    // Keep a fresh programmatic Start retryable instead of holding Connecting.
    if (context.state === 'suspended' && typeof navigator !== 'undefined'
      && navigator.userActivation?.hasBeenActive === false) {
      fail('audio_user_gesture_required');
      return;
    }
    try {
      await resumeAudioContextIfNeeded(context);
    } catch {
      fail('pcm_capture_resume_failed');
      return;
    }
    if (options.signal?.aborted || version !== lifecycleVersion) {
      cleanup();
      return;
    }

    attachVisibilityResume(context);
    attachDeviceLoss(stream);
    try {
      sourceNode = context.createMediaStreamSource(stream);
    } catch {
      fail('pcm_capture_media_source_failed');
      return;
    }
    const workletStarted = await tryStartWorklet(context, version);
    if (options.signal?.aborted || version !== lifecycleVersion) {
      cleanup();
      return;
    }
    if (!workletStarted) {
      try {
        if (!startFallback(context)) {
          fail('pcm_capture_unavailable');
          return;
        }
      } catch {
        fail('pcm_capture_unavailable');
        return;
      }
    }
    active = true;
  };

  const start = async (): Promise<void> => {
    if (stopPromise) await stopPromise;
    if (active) return;
    if (startPromise) return startPromise;
    const version = ++lifecycleVersion;
    const attempt = performStart(version).finally(() => {
      // Only the attempt that still owns the handle may clear it; a stop (or a
      // newer start) has already taken ownership otherwise.
      if (startPromise === attempt) startPromise = null;
    });
    startPromise = attempt;
    return attempt;
  };

  return Object.freeze({
    start,
    finish,
    stop,
    waitForDrain: async () => { await (drainPromise ?? Promise.resolve()); },
    isActive: () => active,
    level: () => latestLevel,
  });
}
