import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

import { DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT, DaemonVoiceInferenceSttAppendDiagnosticSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { MACHINE_STREAM_KEY_BYTES_V1, createMachineStreamKeyAadV1, createMachineStreamKeyNonceV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/payloadV1';
import { createSpeechTranscriptionApplicationAuthorityDigestV1 } from '@happier-dev/protocol/machines/peer/mediation/voiceMediaV1';
import { encodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import type { DaemonVoiceInferenceError, DaemonVoiceInferenceSttStreamCancelRequest, DaemonVoiceInferenceSttStreamCancelResponse, DaemonVoiceInferenceSttStreamChunkRequest, DaemonVoiceInferenceSttStreamChunkResponse, DaemonVoiceInferenceSttStreamEvent, DaemonVoiceInferenceSttStreamFinishRequest, DaemonVoiceInferenceSttStreamFinishResponse, DaemonVoiceInferenceSttStreamStartRequest, DaemonVoiceInferenceSttStreamStartResponse, VoiceSpeechDiagnosticsCaptureContextV1, VoiceMediaApplicationAuthorityV1 } from '@happier-dev/protocol';

import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { toVoiceInferenceError } from '@/api/machine/voiceInferenceRpcResponses';
import { resolveVoiceInferencePaths } from '@/daemon/voiceInference/voiceInferencePaths';
import type { VoiceInferenceWorkerStreamingTranscriptionSession } from '@/daemon/voiceInference/voiceInferenceWorker.execution';
import type { VoiceDiagnosticsController } from '@/daemon/voiceDiagnostics/controller';
import { recordVoiceEndpointDecision } from '@/daemon/voiceDiagnostics/voiceLatencyTrace';
import { openAes256GcmBytes, sealAes256GcmBytes } from '@happier-dev/transfers/node';

const textEncoder = new TextEncoder();

/** Issued only inside an E2EE Machine RPC start response; plain Accounts have none. */
type StreamKeySession = {
  key: Uint8Array;
  aad: Uint8Array;
  /** Strictly contiguous per stream, so no key/nonce pair seals twice. */
  lastSequence: number;
};

type CompatibilityChunk = Readonly<{
  pcm: Buffer;
  result: Promise<DaemonVoiceInferenceSttStreamChunkResponse>;
  resolve: (response: DaemonVoiceInferenceSttStreamChunkResponse) => void;
}>;

type BaseStreamSession = {
  readonly requestId: string;
  readonly applicationAuthorityDigest: string;
  streamId: string;
  generation: number;
  packId: string | null;
  language: string | null;
  ackSeq: number;
  admittedSeq: number;
  totalBytes: number;
  admittedTotalBytes: number;
  pendingFrames: number;
  pendingBytes: number;
  compatibilityChunks: Map<number, CompatibilityChunk>;
  state: 'open' | 'finishing' | 'closed';
  recognizerEndpointObserved: boolean;
  tail: Promise<void>;
  abortController: AbortController;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  lastActivityAtMs: number;
  diagnostics: VoiceSpeechDiagnosticsCaptureContextV1 | null;
  diagnosticWavFilePath: string | null;
  diagnosticWavHandle: FileHandle | null;
  diagnosticWavWrittenBytes: number;
  diagnosticCapturePromise: Promise<void> | null;
  streamKey: StreamKeySession | null;
};

type UploadBridgeStreamSession = BaseStreamSession & {
  readonly mode: 'upload_bridge';
  readonly wavFilePath: string;
  wavHandle: FileHandle | null;
};

type RuntimeStreamSession = BaseStreamSession & Readonly<{
  mode: 'runtime';
  runtimeSession: VoiceInferenceWorkerStreamingTranscriptionSession;
}>;

type StreamSession = UploadBridgeStreamSession | RuntimeStreamSession;

export type VoiceInferenceSpeechStreamWorker = Readonly<{
  transcribeAudio: (input: Readonly<{
    requestId: string;
    uploadId: string;
    filePath: string;
    inputMimeType: string;
    packId: string | null;
    language: string | null;
    normalization: {
      inputTransport: 'upload_transfer';
      strategy: 'ui_pretranscoded_pcm16_fallback';
      systemFfmpegAllowed: false;
    };
    signal?: AbortSignal | null;
    onTranscribed?: () => Promise<void>;
  }>) => Promise<Readonly<{
    requestId: string;
    text: string;
    language: string | null;
    modelPackId: string | null;
  }>>;
  createStreamingTranscriptionSession?: (input: Readonly<{
    requestId: string;
    packId: string | null;
    language: string | null;
    format: typeof DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT;
    signal?: AbortSignal | null;
  }>) => Promise<VoiceInferenceWorkerStreamingTranscriptionSession>;
}>;

export type VoiceInferenceSpeechStreamManager = Readonly<{
  start: (
    input: DaemonVoiceInferenceSttStreamStartRequest,
    signal?: AbortSignal,
    options?: Readonly<{ issueStreamKey?: boolean }>,
  ) => Promise<DaemonVoiceInferenceSttStreamStartResponse>;
  appendCompatibilityChunk: (
    input: DaemonVoiceInferenceSttStreamChunkRequest,
    e2eeContentOpened?: boolean,
  ) => Promise<DaemonVoiceInferenceSttStreamChunkResponse>;
  appendPcm16Bytes: (input: Readonly<{
    streamId: string;
    generation: number;
    seq: number;
    pcm16Bytes: Uint8Array;
    e2eeContentOpened?: boolean;
    voiceMediaApplicationAuthority?: VoiceMediaApplicationAuthorityV1;
  }>) => Promise<DaemonVoiceInferenceSttStreamChunkResponse>;
  /** One tunnel data payload: sealed bytes for a keyed stream, raw PCM otherwise. */
  appendTunnelFrame: (input: Readonly<{
    streamId: string;
    generation: number;
    seq: number;
    payloadBytes: Uint8Array;
    voiceMediaApplicationAuthority: VoiceMediaApplicationAuthorityV1;
  }>) => Promise<DaemonVoiceInferenceSttStreamChunkResponse | Uint8Array>;
  finish: (input: DaemonVoiceInferenceSttStreamFinishRequest) => Promise<DaemonVoiceInferenceSttStreamFinishResponse>;
  cancel: (input: DaemonVoiceInferenceSttStreamCancelRequest) => Promise<DaemonVoiceInferenceSttStreamCancelResponse>;
  cancelForTransportLoss: (input: Readonly<{
    voiceMediaApplicationAuthority: VoiceMediaApplicationAuthorityV1;
  }> & (
    | DaemonVoiceInferenceSttStreamCancelRequest
    | Readonly<{ streamId?: never; generation?: never }>
  )) => Promise<DaemonVoiceInferenceSttStreamCancelResponse>;
  dispose: () => Promise<void>;
}>;

export type CreateVoiceInferenceSpeechStreamManagerOptions = Readonly<{
  voiceInferenceWorker: VoiceInferenceSpeechStreamWorker;
  voiceDiagnostics?: Pick<VoiceDiagnosticsController, 'captureFile'>;
  streamRoot?: string;
  sessionTtlMs?: number;
  maxAdmittedFrames?: number;
  maxAdmittedBytes?: number;
}>;

function errorResponse(error: unknown, retryable?: boolean): DaemonVoiceInferenceError {
  return {
    ...toVoiceInferenceError(error),
    ...(typeof retryable === 'boolean' ? { retryable } : {}),
  };
}

function streamError(
  errorCode: 'stream_not_found' | 'invalid_stream_state' | 'stream_capacity_exceeded',
  error: string,
): DaemonVoiceInferenceError {
  return {
    ok: false,
    errorCode,
    error,
    retryable: errorCode !== 'stream_not_found',
  };
}

function encodeWavHeader(dataBytes: number): Buffer {
  const header = Buffer.alloc(44);
  const sampleRate = DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT.sampleRateHz;
  const channels = DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT.channelCount;
  const bitsPerSample = DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT.bitsPerSample;
  const blockAlign = channels * bitsPerSample / 8;
  const byteRate = sampleRate * blockAlign;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

function decodePcm16Base64(value: string): Buffer | null {
  // Fast path: standard canonical padded base64 (avoids trim/regex/padEnd allocations per chunk).
  const directLength = readCanonicalPaddedBase64DecodedLength(value);
  if (directLength !== null) {
    if (directLength === 0 || (directLength & 1) !== 0) return null;
    return Buffer.from(value, 'base64');
  }
  // Compatibility ingress accepts whitespace, omitted, or extra trailing padding.
  const trimmed = value.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 61) end -= 1;
  const unpadded = end === trimmed.length ? trimmed : trimmed.slice(0, end);
  const padded = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, '=');
  const decodedLength = readCanonicalPaddedBase64DecodedLength(padded);
  if (decodedLength === null || decodedLength === 0 || (decodedLength & 1) !== 0) {
    return null;
  }
  return Buffer.from(padded, 'base64');
}

function normalizePcm16Bytes(bytes: Uint8Array): Buffer | null {
  if (bytes.byteLength === 0 || bytes.byteLength % 2 !== 0) {
    return null;
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let mismatch = 0;
  for (let index = 0; index < left.byteLength; index += 1) mismatch |= left[index]! ^ right[index]!;
  return mismatch === 0;
}

async function writeFullBuffer(handle: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let offset = 0;
  while (offset < buffer.byteLength) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.byteLength - offset, position + offset);
    if (bytesWritten <= 0) {
      throw new Error('voice_inference_stream_wav_write_incomplete');
    }
    offset += bytesWritten;
  }
}

async function openPcm16WavFile(filePath: string): Promise<FileHandle> {
  const handle = await open(filePath, 'wx+', 0o600);
  try {
    await writeFullBuffer(handle, encodeWavHeader(0), 0);
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(filePath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function finalizePcm16WavHandle(
  existingHandle: FileHandle | null,
  filePath: string,
  dataBytes: number,
): Promise<void> {
  const handle = existingHandle ?? await open(filePath, 'r+');
  try {
    const header = encodeWavHeader(dataBytes);
    await writeFullBuffer(handle, header, 0);
  } finally {
    await handle.close();
  }
}

async function cleanupSessionFiles(session: StreamSession): Promise<void> {
  if (session.diagnosticCapturePromise) return;
  const filePaths = session.mode === 'upload_bridge'
    ? [session.wavFilePath]
    : session.diagnosticWavFilePath ? [session.diagnosticWavFilePath] : [];
  await Promise.all(filePaths.map(async (filePath) => {
    await rm(filePath, { force: true }).catch(() => undefined);
  }));
}

export function createVoiceInferenceSpeechStreamManager(
  options: CreateVoiceInferenceSpeechStreamManagerOptions,
): VoiceInferenceSpeechStreamManager {
  const streamRoot = options.streamRoot ?? join(resolveVoiceInferencePaths().tempDir, 'streams');
  const sessions = new Map<string, StreamSession>();
  const sessionTtlMs = typeof options.sessionTtlMs === 'number' && Number.isFinite(options.sessionTtlMs)
    ? Math.max(1_000, Math.trunc(options.sessionTtlMs))
    : Number.isFinite(configuration.filesTransferSessionTtlMs)
      ? Math.max(1_000, Math.trunc(configuration.filesTransferSessionTtlMs))
      : 60_000;
  const maxAdmittedFrames = Math.max(1, Math.trunc(options.maxAdmittedFrames ?? 64));
  const maxAdmittedBytes = Math.max(2, Math.trunc(options.maxAdmittedBytes ?? 2 * 1024 * 1024));
  const activeApplicationAttemptIds = new Set<string>();
  const hasPendingCredit = (session: StreamSession, pcmBytes: number) =>
    session.pendingFrames < maxAdmittedFrames && session.pendingBytes + pcmBytes <= maxAdmittedBytes;
  let disposePromise: Promise<void> | null = null;
  let disposed = false;
  const pendingStarts = new Map<string, Pick<BaseStreamSession,
    'requestId' | 'streamId' | 'generation' | 'abortController' | 'streamKey'
  >>();

  function getSession(streamId: string, generation?: number): StreamSession | null {
    const session = sessions.get(streamId) ?? null;
    if (!session || (typeof generation === 'number' && session.generation !== generation)) {
      return null;
    }
    return session;
  }

  function clearExpiry(session: StreamSession): void {
    if (!session.expiryTimer) {
      return;
    }
    clearTimeout(session.expiryTimer);
    session.expiryTimer = null;
  }

  function hasState(session: StreamSession, state: StreamSession['state']): boolean {
    return session.state === state;
  }

  async function closeSession(
    session: StreamSession,
    closeOptions?: Readonly<{ cancelWorker?: boolean }>,
  ): Promise<void> {
    clearExpiry(session);
    session.state = 'closed';
    sessions.delete(session.streamId);
    // Admission ends with the stream, not with asynchronous native/file cleanup.
    // A successor may already be listening when that cleanup finally settles.
    activeApplicationAttemptIds.delete(session.requestId);
    session.abortController.abort();
    for (const chunk of session.compatibilityChunks.values()) {
      chunk.resolve(streamError('invalid_stream_state', 'daemon_voice_inference_stream_not_open'));
      session.pendingFrames -= 1;
      session.pendingBytes -= chunk.pcm.byteLength;
    }
    session.compatibilityChunks.clear();
    await session.tail.catch(() => undefined);
    session.streamKey?.key.fill(0);
    if (session.mode === 'upload_bridge' && session.wavHandle) {
      const handle = session.wavHandle;
      session.wavHandle = null;
      await handle.close().catch(() => undefined);
    }
    if (session.diagnosticWavHandle) {
      const handle = session.diagnosticWavHandle;
      session.diagnosticWavHandle = null;
      await handle.close().catch(() => undefined);
    }
    if (session.mode === 'runtime') {
      if (closeOptions?.cancelWorker === true) {
        await session.runtimeSession.cancel().catch(() => undefined);
      }
      await session.runtimeSession.close().catch(() => undefined);
    }
    // Both modes already cancel through the stream's linked abort signal.
    // Request-id cancellation here can pre-cancel the next utterance on the
    // same admitted call, either after runtime close or before batch recognition.
    await cleanupSessionFiles(session);
  }

  function captureCompletedStream(session: StreamSession, filePath: string): void {
    if (!session.diagnostics || session.diagnostics.captureAllowed !== true || !options.voiceDiagnostics) return;
    session.diagnosticCapturePromise = Promise.resolve()
      .then(async () => await options.voiceDiagnostics!.captureFile({
        direction: 'stt_input',
        format: 'wav',
        filePath,
        durationMs: session.diagnostics!.durationMs,
        sessionId: session.diagnostics!.sessionId,
        authorizationId: session.diagnostics!.authorizationId,
        providerId: 'local_neural',
        attemptId: session.requestId,
      }))
      .then(() => undefined, () => undefined)
      .finally(async () => {
        await rm(filePath, { force: true }).catch(() => undefined);
      });
  }

  async function appendRuntimeDiagnosticPcm(session: RuntimeStreamSession, pcm: Buffer): Promise<void> {
    const filePath = session.diagnosticWavFilePath;
    const handle = session.diagnosticWavHandle;
    if (!filePath || !handle) return;
    try {
      await writeFullBuffer(handle, pcm, 44 + session.diagnosticWavWrittenBytes);
      session.diagnosticWavWrittenBytes += pcm.byteLength;
    } catch {
      // Diagnostics must never make otherwise healthy STT delivery fail. Stop retaining this
      // capture and remove the incomplete daemon-owned staging file.
      session.diagnosticWavFilePath = null;
      session.diagnosticWavHandle = null;
      await handle.close().catch(() => undefined);
      await rm(filePath, { force: true }).catch(() => undefined);
    }
  }

  async function finalizeRuntimeDiagnosticCapture(session: RuntimeStreamSession): Promise<void> {
    const filePath = session.diagnosticWavFilePath;
    if (!filePath) return;
    const handle = session.diagnosticWavHandle;
    session.diagnosticWavHandle = null;
    try {
      await finalizePcm16WavHandle(handle, filePath, session.diagnosticWavWrittenBytes);
      captureCompletedStream(session, filePath);
    } catch {
      // Keep the transcription result independent from best-effort diagnostic persistence.
      session.diagnosticWavFilePath = null;
      await rm(filePath, { force: true }).catch(() => undefined);
    }
  }

  function armExpiryTimer(session: StreamSession, delayMs: number): void {
    clearExpiry(session);
    session.expiryTimer = setTimeout(() => {
      session.expiryTimer = null;
      if (session.state !== 'open') return;
      const elapsedMs = Date.now() - session.lastActivityAtMs;
      if (elapsedMs < sessionTtlMs) {
        armExpiryTimer(session, Math.max(1, sessionTtlMs - elapsedMs));
        return;
      }
      logger.warnLocalFile('[VoiceInference] Streaming STT idle expiry', {
        streamId: session.streamId,
        ackSeq: session.ackSeq,
        admittedSeq: session.admittedSeq,
        pendingFrames: session.pendingFrames,
      });
      void closeSession(session, { cancelWorker: true });
    }, delayMs);
  }

  function scheduleExpiry(session: StreamSession): void {
    session.lastActivityAtMs = Date.now();
    // Keep one timer per TTL window instead of clearing and re-arming setTimeout on every 20ms PCM chunk.
    if (session.expiryTimer !== null) return;
    armExpiryTimer(session, sessionTtlMs);
  }

  const manager: VoiceInferenceSpeechStreamManager = {
    start: async (input, signal, startOptions) => {
      let startAbortController: AbortController | null = null;
      let unlinkRequestAbort = () => {};
      let reservedApplicationAttempt = false;
      let publishedSession = false;
      let session: StreamSession | null = null;
      try {
        if (disposed || signal?.aborted) {
          throw Object.assign(new Error('voice_inference_stream_manager_disposed'), { code: 'cancelled' });
        }
        const streamId = `stream-${randomUUID()}`;
        const mode = input.streamingMode;
        if (!mode) {
          throw Object.assign(new Error('voice_inference_streaming_mode_required'), { code: 'invalid_stream_state' });
        }
        if (activeApplicationAttemptIds.has(input.requestId)) {
          throw Object.assign(
            new Error('voice_inference_stream_application_attempt_already_active'),
            { code: 'invalid_stream_state' },
          );
        }
        activeApplicationAttemptIds.add(input.requestId);
        reservedApplicationAttempt = true;
        const diagnostics = input.diagnostics?.captureAllowed === true ? input.diagnostics : null;
        const abortController = new AbortController();
        if (signal) {
          const abortStart = () => abortController.abort();
          signal.addEventListener('abort', abortStart, { once: true });
          unlinkRequestAbort = () => signal.removeEventListener('abort', abortStart);
          if (signal.aborted) abortStart();
        }
        const streamKey: StreamKeySession | null = startOptions?.issueStreamKey === true
          ? {
              key: new Uint8Array(randomBytes(MACHINE_STREAM_KEY_BYTES_V1)),
              aad: createMachineStreamKeyAadV1({ streamId, generation: 0 }),
              lastSequence: -1,
            }
          : null;
        startAbortController = abortController;
        pendingStarts.set(input.requestId, {
          requestId: input.requestId, streamId, generation: 0, abortController, streamKey,
        });
        const applicationAuthorityDigest = createSpeechTranscriptionApplicationAuthorityDigestV1(input.requestId);
        if (mode === 'runtime') {
          if (typeof options.voiceInferenceWorker.createStreamingTranscriptionSession !== 'function') {
            throw Object.assign(new Error('voice_inference_streaming_stt_unavailable'), { code: 'runtime_unavailable' });
          }
          const runtimeSession = await options.voiceInferenceWorker.createStreamingTranscriptionSession({
            requestId: input.requestId,
            packId: input.packId,
            language: input.language,
            format: input.format,
            signal: abortController.signal,
          });
          const diagnosticWavFilePath = diagnostics && options.voiceDiagnostics
            ? join(streamRoot, `${streamId}.diagnostic.wav`)
            : null;
          session = {
            mode: 'runtime',
            requestId: input.requestId,
            applicationAuthorityDigest,
            streamId,
            generation: 0,
            packId: input.packId,
            language: input.language,
            runtimeSession,
            ackSeq: -1,
            admittedSeq: -1,
            totalBytes: 0,
            admittedTotalBytes: 0,
            pendingFrames: 0,
            pendingBytes: 0,
            compatibilityChunks: new Map(),
            state: 'open',
            recognizerEndpointObserved: false,
            tail: Promise.resolve(),
            abortController,
            expiryTimer: null,
            lastActivityAtMs: Date.now(),
            diagnostics,
            diagnosticWavFilePath,
            diagnosticWavHandle: null,
            diagnosticWavWrittenBytes: 0,
            diagnosticCapturePromise: null,
            streamKey,
          };
          if (diagnosticWavFilePath) {
            try {
              await mkdir(streamRoot, { recursive: true });
              session.diagnosticWavHandle = await openPcm16WavFile(diagnosticWavFilePath);
            } catch {
              // Optional recording may be unavailable while native transcription remains usable.
              session.diagnosticWavFilePath = null;
            }
          }
        } else {
          await mkdir(streamRoot, { recursive: true });
          const wavFilePath = join(streamRoot, `${streamId}.wav`);
          const wavHandle = await openPcm16WavFile(wavFilePath);
          session = {
            mode: 'upload_bridge',
            requestId: input.requestId,
            applicationAuthorityDigest,
            streamId,
            generation: 0,
            packId: input.packId,
            language: input.language,
            wavFilePath,
            wavHandle,
            ackSeq: -1,
            admittedSeq: -1,
            totalBytes: 0,
            admittedTotalBytes: 0,
            pendingFrames: 0,
            pendingBytes: 0,
            compatibilityChunks: new Map(),
            state: 'open',
            recognizerEndpointObserved: false,
            tail: Promise.resolve(),
            abortController,
            expiryTimer: null,
            lastActivityAtMs: Date.now(),
            diagnostics,
            diagnosticWavFilePath: null,
            diagnosticWavHandle: null,
            diagnosticWavWrittenBytes: 0,
            diagnosticCapturePromise: null,
            streamKey,
          };
        }
        const createdSession = session;
        if (!createdSession) {
          throw new Error('voice_inference_stream_session_missing');
        }
        if (disposed || abortController.signal.aborted) {
          await closeSession(createdSession, { cancelWorker: true });
          throw Object.assign(new Error('voice_inference_stream_start_cancelled'), { code: 'cancelled' });
        }
        sessions.set(streamId, createdSession);
        publishedSession = true;
        scheduleExpiry(createdSession);
        return {
          ok: true,
          requestId: input.requestId,
          streamId,
          generation: createdSession.generation,
          ackSeq: createdSession.ackSeq,
          format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
          ...(streamKey ? { streamKeyBase64Url: encodeBase64(streamKey.key, 'base64url') } : {}),
        };
      } catch (error) {
        if (session && session.state !== 'closed') {
          await closeSession(session, { cancelWorker: true });
        }
        return errorResponse(error);
      } finally {
        // Request cancellation owns preparation only. Published streams retain
        // their established explicit/transport-loss cancellation lifecycle.
        unlinkRequestAbort();
        if (reservedApplicationAttempt && !publishedSession) {
          activeApplicationAttemptIds.delete(input.requestId);
        }
        if (startAbortController && pendingStarts.get(input.requestId)?.abortController === startAbortController) {
          pendingStarts.delete(input.requestId);
        }
      }
    },
    appendTunnelFrame: async (input) => {
      const session = getSession(input.streamId, input.generation);
      const streamKey = session?.streamKey ?? null;
      if (!session || !streamKey) {
        // Plain Account: the tunnel payload is the PCM itself, as on every route.
        return await manager.appendPcm16Bytes({
          streamId: input.streamId, generation: input.generation, seq: input.seq,
          pcm16Bytes: input.payloadBytes, voiceMediaApplicationAuthority: input.voiceMediaApplicationAuthority,
        });
      }
      if (session.state !== 'open') {
        throw Object.assign(new Error('daemon_voice_inference_stream_not_open'), { code: 'invalid_stream_state' });
      }
      // Each sequence opens and seals once; a replay or gap never reaches the cipher.
      if (input.seq !== streamKey.lastSequence + 1) {
        throw Object.assign(new Error('daemon_voice_inference_stream_key_sequence_mismatch'), { code: 'invalid_stream_state' });
      }
      let plaintext: Uint8Array;
      try {
        plaintext = openAes256GcmBytes({
          key: streamKey.key,
          nonce: createMachineStreamKeyNonceV1('client_to_daemon', input.seq),
          aad: streamKey.aad,
          ciphertext: input.payloadBytes,
        });
      } catch {
        throw Object.assign(new Error('daemon_voice_inference_stream_key_authentication_failed'), { code: 'invalid_stream_state' });
      }
      streamKey.lastSequence = input.seq;
      // Native append/finalization can retire the stream and wipe its key before
      // returning a typed failure. Retain only this admitted response's key until
      // it is sealed, so cleanup cannot turn that failure into corrupt ciphertext.
      const responseKey = new Uint8Array(streamKey.key);
      const processingStartedAt = process.env.HAPPIER_WEB_LATENCY_TRACE === '1' ? performance.now() : null;
      let response: DaemonVoiceInferenceSttStreamChunkResponse | undefined;
      try {
        response = await manager.appendPcm16Bytes({
          streamId: session.streamId,
          generation: session.generation,
          seq: input.seq,
          pcm16Bytes: plaintext,
          e2eeContentOpened: true,
          voiceMediaApplicationAuthority: input.voiceMediaApplicationAuthority,
        });
        return sealAes256GcmBytes({
          key: responseKey,
          nonce: createMachineStreamKeyNonceV1('daemon_to_client', input.seq),
          aad: streamKey.aad,
          plaintext: textEncoder.encode(JSON.stringify(response)),
        });
      } finally {
        responseKey.fill(0);
        if (processingStartedAt !== null) {
          try { logger.debug('[VoiceInference] Keyed stream frame settled', {
            streamId: session.streamId, sequence: input.seq,
            elapsedMs: performance.now() - processingStartedAt, ok: response?.ok === true,
          }); } catch { /* Diagnostic only. */ }
        }
      }
    },
    appendCompatibilityChunk: async (input, e2eeContentOpened) => {
      const pcm = decodePcm16Base64(input.pcm16Base64);
      if (!pcm) {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_invalid_pcm');
      }
      const session = getSession(input.streamId, input.generation);
      if (!session || session.state !== 'open' || (session.streamKey && !e2eeContentOpened) || input.seq <= session.admittedSeq) {
        return await manager.appendPcm16Bytes({ ...input, pcm16Bytes: pcm, e2eeContentOpened });
      }
      const pending = session.compatibilityChunks.get(input.seq);
      if (pending) {
        return sameBytes(pending.pcm, pcm)
          ? await pending.result
          : streamError('invalid_stream_state', 'daemon_voice_inference_stream_invalid_pcm');
      }
      // Live capture uses pending credit, not the file-transfer upload limit.
      if (!hasPendingCredit(session, pcm.byteLength)) {
        return streamError('stream_capacity_exceeded', 'daemon_voice_inference_stream_capacity_exceeded');
      }
      let resolve!: CompatibilityChunk['resolve'];
      const result = new Promise<DaemonVoiceInferenceSttStreamChunkResponse>(done => { resolve = done; });
      session.compatibilityChunks.set(input.seq, { pcm, result, resolve });
      session.pendingFrames += 1;
      session.pendingBytes += pcm.byteLength;
      // Independent RPC admission can finish in a different order at either
      // Home or daemon. Reorder only this compatibility ingress, under the
      // stream's existing credit/expiry/cleanup owner, before contiguous admission.
      // Every RPC queued for a keyed stream has already opened its E2EE content.
      let next: CompatibilityChunk | undefined;
      while (session.state === 'open' && (next = session.compatibilityChunks.get(session.admittedSeq + 1))) {
        const chunk = next;
        const seq = session.admittedSeq + 1;
        session.compatibilityChunks.delete(seq);
        session.pendingFrames -= 1;
        session.pendingBytes -= next.pcm.byteLength;
        void manager.appendPcm16Bytes({
          streamId: input.streamId, generation: input.generation, seq, pcm16Bytes: chunk.pcm, e2eeContentOpened,
        })
          .then(chunk.resolve, error => chunk.resolve(errorResponse(error)));
      }
      return await result;
    },
    appendPcm16Bytes: async (input) => {
      const session = getSession(input.streamId, input.generation);
      if (!session) {
        return streamError('stream_not_found', 'daemon_voice_inference_stream_not_found');
      }
      if (session.state !== 'open') {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_not_open');
      }
      if (
        input.voiceMediaApplicationAuthority
        && (
          input.voiceMediaApplicationAuthority.applicationKind !== 'speech_transcription'
          || input.voiceMediaApplicationAuthority.applicationAttemptId !== session.requestId
          || input.voiceMediaApplicationAuthority.applicationAuthorityDigest
            !== session.applicationAuthorityDigest
        )
      ) {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_application_authority_mismatch');
      }
      if (session.streamKey && input.e2eeContentOpened !== true) {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_encryption_required');
      }
      if (input.seq <= session.ackSeq) {
        return {
          ok: true,
          streamId: session.streamId,
          generation: session.generation,
          ackSeq: session.ackSeq,
          events: [],
        };
      }
      if (input.seq !== session.admittedSeq + 1) {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_noncontiguous_seq');
      }
      const pcm = normalizePcm16Bytes(input.pcm16Bytes);
      if (!pcm) {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_invalid_pcm');
      }
      if (!hasPendingCredit(session, pcm.byteLength)) {
        return streamError('stream_capacity_exceeded', 'daemon_voice_inference_stream_capacity_exceeded');
      }
      session.admittedSeq = input.seq;
      session.admittedTotalBytes += pcm.byteLength;
      session.pendingFrames += 1;
      session.pendingBytes += pcm.byteLength;
      const nextTotalBytes = session.admittedTotalBytes;
      let events: DaemonVoiceInferenceSttStreamEvent[] = [];
      session.tail = session.tail.then(async () => {
        if (session.mode === 'runtime') {
          const appended = await session.runtimeSession.appendPcm16({
            seq: input.seq,
            pcm16Bytes: pcm,
            signal: session.abortController.signal,
          });
          events = [...appended.events];
          if (events.some(event => event.type === 'endpoint' && event.transcript)) session.recognizerEndpointObserved = true;
          await appendRuntimeDiagnosticPcm(session, pcm);
        } else {
          if (!session.wavHandle) {
            throw new Error('voice_inference_stream_wav_handle_closed');
          }
          await writeFullBuffer(session.wavHandle, pcm, 44 + session.totalBytes);
        }
        session.ackSeq = input.seq;
        session.totalBytes = nextTotalBytes;
      }).finally(() => {
        session.pendingFrames = Math.max(0, session.pendingFrames - 1);
        session.pendingBytes = Math.max(0, session.pendingBytes - pcm.byteLength);
      });
      try {
        await session.tail;
        if (session.state !== 'open') {
          return streamError('invalid_stream_state', 'daemon_voice_inference_stream_not_open');
        }
        scheduleExpiry(session);
        return {
          ok: true,
          streamId: session.streamId,
          generation: session.generation,
          ackSeq: session.ackSeq,
          events,
        };
      } catch (error) {
        const response = errorResponse(error);
        if (session.mode === 'runtime') {
          const failureCause = response.failureCause;
          const code = DaemonVoiceInferenceSttAppendDiagnosticSchema.shape.code.safeParse(
            failureCause && 'nativeErrorCode' in failureCause
              ? failureCause.nativeErrorCode ?? failureCause.errorCode : failureCause?.errorCode,
          );
          const exceptionClass = DaemonVoiceInferenceSttAppendDiagnosticSchema.shape.exceptionClass.safeParse(
            failureCause?.errorClass === 'Error' && error instanceof Error
              ? error.name : failureCause?.errorClass,
          );
          response.diagnostic = {
            operation: 'appendPcm16',
            streamId: session.streamId,
            exceptionClass: exceptionClass.success ? exceptionClass.data : error instanceof Error ? 'Error' : 'Unknown',
            code: code.success ? code.data : null,
          };
          logger.warnLocalFile('[VoiceInference] Native streaming STT append failed', {
            diagnostic: response.diagnostic, failureCause: response.failureCause,
          });
        }
        if (!hasState(session, 'closed')) {
          await closeSession(session, { cancelWorker: true });
        }
        return response;
      }
    },
    finish: async (input) => {
      const session = getSession(input.streamId, input.generation);
      if (!session) {
        return streamError('stream_not_found', 'daemon_voice_inference_stream_not_found');
      }
      if (session.state !== 'open') {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_not_open');
      }
      if (!(input.finalSeq === session.admittedSeq || (session.admittedSeq === -1 && input.finalSeq === 0))) {
        return streamError('invalid_stream_state', 'daemon_voice_inference_stream_final_seq_unacked');
      }
      session.state = 'finishing';
      clearExpiry(session);
      try {
        await session.tail;
        if (!hasState(session, 'finishing')) {
          return streamError('invalid_stream_state', 'daemon_voice_inference_stream_not_open');
        }
        if (!(input.finalSeq === session.ackSeq || (session.ackSeq === -1 && input.finalSeq === 0))) {
          return streamError('invalid_stream_state', 'daemon_voice_inference_stream_final_seq_unacked');
        }
        // This is the daemon's accepted input-finish boundary, before final decoding.
        const inputFinishedAt = { monotonicMs: performance.now(), timeOriginMs: performance.timeOrigin };
        const includeFinishEndpoint = (events: DaemonVoiceInferenceSttStreamEvent[]) => {
          if (session.recognizerEndpointObserved || events.some(event => event.type === 'endpoint' && event.transcript)) return events;
          const endpointDecision = recordVoiceEndpointDecision({ requestId: session.requestId, streamId: session.streamId,
            sequence: input.finalSeq, endpointRule: 'input_finished_by_client' }, inputFinishedAt);
          return events.map(event => event.type === 'final' ? { ...event, endpointDecision } : event);
        };
        if (session.mode === 'runtime') {
          const finished = await session.runtimeSession.finish({
            finalSeq: input.finalSeq,
            signal: session.abortController.signal,
          });
          if (!hasState(session, 'finishing')) {
            return streamError('invalid_stream_state', 'daemon_voice_inference_stream_not_open');
          }
          const modelPackId = session.runtimeSession.modelPackId ?? session.packId;
          const events: DaemonVoiceInferenceSttStreamEvent[] = finished.events.length > 0
            ? [...finished.events]
            : [{
                type: 'final' as const,
                seq: Math.max(0, session.ackSeq),
                text: finished.text,
                language: finished.language,
                modelPackId,
              }];
          await finalizeRuntimeDiagnosticCapture(session);
          await closeSession(session);
          return {
            ok: true,
            streamId: session.streamId,
            generation: session.generation,
            ackSeq: session.ackSeq,
            finalText: finished.text,
            language: finished.language,
            modelPackId,
            events: includeFinishEndpoint(events),
          };
        }
        const wavHandle = session.wavHandle;
        session.wavHandle = null;
        await finalizePcm16WavHandle(wavHandle, session.wavFilePath, session.totalBytes);
        const transcribed = await options.voiceInferenceWorker.transcribeAudio({
          requestId: session.requestId,
          uploadId: session.streamId,
          filePath: session.wavFilePath,
          inputMimeType: 'audio/wav',
          packId: session.packId,
          language: session.language,
          normalization: {
            inputTransport: 'upload_transfer',
            strategy: 'ui_pretranscoded_pcm16_fallback',
            systemFfmpegAllowed: false,
          },
          signal: session.abortController.signal,
          onTranscribed: async () => {
            if (!hasState(session, 'finishing')) return;
            captureCompletedStream(session, session.wavFilePath);
            await session.diagnosticCapturePromise;
          },
        });
        if (!hasState(session, 'finishing')) {
          return streamError('invalid_stream_state', 'daemon_voice_inference_stream_not_open');
        }
        await closeSession(session);
        return {
          ok: true,
          streamId: session.streamId,
          generation: session.generation,
          ackSeq: session.ackSeq,
          finalText: transcribed.text,
          language: transcribed.language,
          modelPackId: transcribed.modelPackId,
          events: includeFinishEndpoint([{
            type: 'final',
            seq: Math.max(0, session.ackSeq),
            text: transcribed.text,
            language: transcribed.language,
            modelPackId: transcribed.modelPackId,
          }]),
        };
      } catch (error) {
        if (!hasState(session, 'closed')) {
          await closeSession(session);
        }
        return errorResponse(error);
      }
    },
    cancel: async (input) => {
      const session = getSession(input.streamId, input.generation);
      if (!session) {
        return streamError('stream_not_found', 'daemon_voice_inference_stream_not_found');
      }
      await closeSession(session, { cancelWorker: true });
      return {
        ok: true,
        streamId: session.streamId,
        generation: session.generation,
      };
    },
    cancelForTransportLoss: async (input) => {
      const authoritySession = [...sessions.values()].find(
        (candidate) =>
          candidate.requestId
            === input.voiceMediaApplicationAuthority.applicationAttemptId,
      ) ?? null;
      const session = authoritySession ?? (
        typeof input.streamId === 'string'
        && typeof input.generation === 'number'
          ? getSession(input.streamId, input.generation)
          : pendingStarts.get(input.voiceMediaApplicationAuthority.applicationAttemptId) ?? null
      );
      if (!session) {
        return streamError('stream_not_found', 'daemon_voice_inference_stream_not_found');
      }
      if (
        input.voiceMediaApplicationAuthority.applicationKind !== 'speech_transcription'
        || input.voiceMediaApplicationAuthority.applicationAttemptId !== session.requestId
        || input.voiceMediaApplicationAuthority.applicationAuthorityDigest
          !== createSpeechTranscriptionApplicationAuthorityDigestV1(session.requestId)
      ) {
        return streamError(
          'invalid_stream_state',
          'daemon_voice_inference_stream_application_authority_mismatch',
        );
      }
      if (((candidate): candidate is StreamSession => 'state' in candidate)(session)) {
        await closeSession(session, { cancelWorker: true });
      } else {
        // The tunnel already owns the exact application authority before native
        // creation settles. Retire that pending start too, so a late native result
        // cannot publish an orphan after its client has gone away.
        session.abortController.abort();
      }
      return {
        ok: true,
        streamId: session.streamId,
        generation: session.generation,
      };
    },
    dispose: async () => {
      if (disposePromise) {
        return await disposePromise;
      }
      disposePromise = (async () => {
        disposed = true;
        for (const pending of pendingStarts.values()) {
          pending.abortController.abort();
        }
        await Promise.all([...sessions.values()].map(async (session) => {
          await closeSession(session, { cancelWorker: true });
        }));
      })();
      return await disposePromise;
    },
  };
  return manager;
}
