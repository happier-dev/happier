/**
 * IPC boundary for the FORKED voice-inference worker (Lane L7.T7).
 *
 * The daemon and a forked child process exchange length-prefixed JSON frames over a
 * byte stream (the child's stdio). This module owns the wire contract: the frame
 * shapes plus an incremental, binary-safe codec. It deliberately knows nothing about
 * child processes or the engine — it is pure so the protocol can be unit-tested without
 * spawning anything.
 *
 * Wire format: each frame is a 4-byte big-endian unsigned length prefix followed by
 * exactly that many bytes of payload. This survives partial reads and never relies
 * on a delimiter appearing inside arbitrary payloads. The payload is UTF-8 JSON, except
 * for `stt_stream_append` and synthesis results, whose audio travels as raw bytes: a 0x00 marker (JSON never starts
 * with it), a 4-byte big-endian JSON header length, the JSON header, then the raw audio bytes.
 * The frame ceiling covers the whole payload in both forms.
 *
 * Request/response is correlated by `id` and every request receives exactly one terminal
 * `result` or `error` frame. Streaming STT uses its explicit start/append/finish requests.
 */

import { DaemonVoiceInferenceAudioOutputSchema, DaemonVoiceInferenceModelRuntimeStateSchema, DaemonVoiceInferenceNormalizationDecisionSchema, DaemonVoiceInferenceSttStreamEventSchema, DaemonVoiceInferenceSttStreamPcmFormatSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { VoiceModelPackRuntimeV1Schema } from '@happier-dev/protocol/modelPacks/contributionV1';
import { VoiceModelPackSupportArtifactV1Schema } from '@happier-dev/protocol/modelPacks/artifactRolesV1';
import type { DaemonVoiceInferenceAudioOutput, DaemonVoiceInferenceModelRuntimeState, DaemonVoiceInferenceNormalizationDecision, DaemonVoiceInferenceSttStreamEvent, DaemonVoiceInferenceSttStreamPcmFormat, ModelPackManifest, VoiceModelPackRuntimeV1, VoiceModelPackSupportArtifactV1 } from '@happier-dev/protocol';
import { z } from 'zod/mini';
import { ActionFailureCauseV1Schema, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

export const VOICE_INFERENCE_WORKER_IPC_VERSION = 1 as const;

type VoiceInferenceWorkerPackContract = Readonly<{
  runtimeDescriptor?: VoiceModelPackRuntimeV1 | null;
  supportArtifacts?: readonly VoiceModelPackSupportArtifactV1[];
}>;

/** Daemon → child. Each method of the engine boundary maps to one request kind. */
export type VoiceInferenceWorkerRequestFrame =
  | Readonly<{ kind: 'run'; id: string; task: 'background-removal'; packId: string; inputPath: string; outputPath: string }>
  | (Readonly<{
      kind: 'warm'; id: string; packId: string; packDir: string; manifest: ModelPackManifest;
    }> & VoiceInferenceWorkerPackContract)
  | (Readonly<{
      kind: 'prime'; id: string; packId: string; packDir: string; manifest: ModelPackManifest;
    }> & VoiceInferenceWorkerPackContract)
  | (Readonly<{
      kind: 'release'; id: string; packId: string; packDir: string; manifest: ModelPackManifest;
    }> & VoiceInferenceWorkerPackContract)
  | (Readonly<{
      kind: 'synthesize';
      id: string;
      requestId: string;
      text: string;
      packId: string;
      packDir: string;
      manifest: ModelPackManifest;
      voiceId: string | null;
      speed: number | null;
      output: DaemonVoiceInferenceAudioOutput;
    }> & VoiceInferenceWorkerPackContract)
  | (Readonly<{
      kind: 'transcribe';
      id: string;
      requestId: string;
      filePath: string;
      inputMimeType: string;
      packId: string;
      packDir: string;
      manifest: ModelPackManifest;
      language: string | null;
      normalization: DaemonVoiceInferenceNormalizationDecision;
    }> & VoiceInferenceWorkerPackContract)
  | (Readonly<{
      kind: 'stt_stream_start';
      id: string;
      requestId: string;
      packId: string;
      packDir: string;
      manifest: ModelPackManifest;
      language: string | null;
      format: DaemonVoiceInferenceSttStreamPcmFormat;
    }> & VoiceInferenceWorkerPackContract)
  | Readonly<{
      kind: 'stt_stream_append';
      id: string;
      sessionId: string;
      seq: number;
      pcm16Bytes: Uint8Array;
    }>
  | Readonly<{
      kind: 'stt_stream_finish';
      id: string;
      sessionId: string;
      finalSeq: number;
    }>
  | Readonly<{
      kind: 'stt_stream_cancel';
      id: string;
      sessionId: string;
    }>
  /** Cooperative cancellation: maps the daemon-side D12 AbortSignal to a child-side abort. */
  | Readonly<{ kind: 'abort'; id: string; targetId: string }>;

export type VoiceInferenceWorkerRequestKind = VoiceInferenceWorkerRequestFrame['kind'];

/** Child → daemon. Terminal results and readiness telemetry. */
export type VoiceInferenceWorkerResponseFrame =
  | Readonly<{ kind: 'result'; id: string; result: VoiceInferenceWorkerResultPayload }>
  | Readonly<{
      kind: 'error';
      id: string;
      /** Mirrors the daemon-side voice-inference error `code` so the proxy can rethrow cleanly. */
      code: string;
      message: string;
      failureCause?: ActionFailureCauseV1;
    }>
  /** Unsolicited readiness snapshot the child pushes on engine state transitions. */
  | Readonly<{
      kind: 'snapshot';
      packId: string;
      runtimeState: DaemonVoiceInferenceModelRuntimeState;
    }>;

export type VoiceInferenceWorkerResultPayload =
  | Readonly<{ kind: 'run' }>
  | Readonly<{ kind: 'warm' }>
  | Readonly<{ kind: 'prime' }>
  | Readonly<{ kind: 'release' }>
  | Readonly<{
      kind: 'synthesize';
      output: DaemonVoiceInferenceAudioOutput;
      bytes: Uint8Array;
      name: string | null;
    }>
  | Readonly<{ kind: 'transcribe'; text: string; language: string | null }>
  | Readonly<{ kind: 'stt_stream_start'; sessionId: string }>
  | Readonly<{ kind: 'stt_stream_append'; events: readonly DaemonVoiceInferenceSttStreamEvent[] }>
  | Readonly<{
      kind: 'stt_stream_finish';
      text: string;
      language: string | null;
      events: readonly DaemonVoiceInferenceSttStreamEvent[];
    }>
  | Readonly<{ kind: 'stt_stream_cancel' }>;

export type VoiceInferenceWorkerFrame =
  | VoiceInferenceWorkerRequestFrame
  | VoiceInferenceWorkerResponseFrame;

const LENGTH_PREFIX_BYTES = 4;
/** First payload byte of a frame carrying a raw binary tail; a JSON payload starts with `{`. */
const BINARY_TAIL_MARKER = 0x00;
const BINARY_TAIL_HEADER_BYTES = 1 + 4;

/**
 * Conservative fallback per-frame ceiling (M2). The real ceiling is the centralized
 * `resolveVoiceInferenceWorkerMaxFrameBytes()` knob, injected by the client/runner; this
 * fallback only applies when no bound is passed (e.g. a low-level unit test). It is far
 * below the historical 64 MiB so a single TTS frame cannot balloon daemon
 * memory. Direct TTS with a larger terminal result is rejected by the child with the typed
 * `output_too_large` contract; this IPC has no chunk producer.
 */
const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024;

export function encodeVoiceInferenceWorkerFrame(
  frame: VoiceInferenceWorkerFrame,
  maxFrameBytes: number = DEFAULT_MAX_FRAME_BYTES,
): Buffer {
  const synthesis = frame.kind === 'result' && frame.result.kind === 'synthesize' ? frame.result : null;
  const tail = frame.kind === 'stt_stream_append' ? frame.pcm16Bytes : synthesis?.bytes ?? null;
  const header = frame.kind === 'stt_stream_append'
    ? { kind: 'stt_stream_append', id: frame.id, sessionId: frame.sessionId, seq: frame.seq }
    : synthesis ? { ...frame, result: { ...synthesis, bytes: undefined } } : frame;
  const jsonText = JSON.stringify(header);
  const jsonBytes = Buffer.byteLength(jsonText, 'utf8');
  const payloadBytes = tail ? BINARY_TAIL_HEADER_BYTES + jsonBytes + tail.byteLength : jsonBytes;
  if (payloadBytes > maxFrameBytes) {
    throw new Error('voice_inference_worker_frame_too_large');
  }
  const out = Buffer.allocUnsafe(LENGTH_PREFIX_BYTES + payloadBytes);
  out.writeUInt32BE(payloadBytes, 0);
  if (!tail) {
    out.write(jsonText, LENGTH_PREFIX_BYTES, jsonBytes, 'utf8');
    return out;
  }
  out.writeUInt8(BINARY_TAIL_MARKER, LENGTH_PREFIX_BYTES);
  out.writeUInt32BE(jsonBytes, LENGTH_PREFIX_BYTES + 1);
  const jsonOffset = LENGTH_PREFIX_BYTES + BINARY_TAIL_HEADER_BYTES;
  out.write(jsonText, jsonOffset, jsonBytes, 'utf8');
  out.set(tail, jsonOffset + jsonBytes);
  return out;
}

/**
 * Incremental decoder. Feed arbitrary byte chunks; receive whole frames as they
 * complete. Robust to a frame split across many chunks and to many frames in one chunk.
 *
 * `maxFrameBytes` caps the declared length of any single frame: a hostile or buggy peer
 * cannot make the decoder allocate or buffer more than this per in-flight frame (M2). The
 * client/runner inject the centralized config bound; the default is a conservative fallback.
 */
export function createVoiceInferenceWorkerFrameDecoder(
  maxFrameBytes: number = DEFAULT_MAX_FRAME_BYTES,
): Readonly<{
  push: (chunk: Buffer) => VoiceInferenceWorkerFrame[];
}> {
  let chunks: Buffer[] = [];
  let bufferedBytes = 0;

  return {
    push(chunk: Buffer): VoiceInferenceWorkerFrame[] {
      if (chunk.byteLength > 0) {
        chunks.push(chunk);
        bufferedBytes += chunk.byteLength;
      }
      const frames: VoiceInferenceWorkerFrame[] = [];
      while (bufferedBytes >= LENGTH_PREFIX_BYTES) {
        // At most four chunks are visited, even when the prefix itself is fragmented.
        const first = chunks[0];
        let frameLength: number;
        if (first.byteLength >= LENGTH_PREFIX_BYTES) {
          frameLength = first.readUInt32BE(0);
        } else {
          const prefix = Buffer.allocUnsafe(LENGTH_PREFIX_BYTES);
          let copied = 0;
          for (const part of chunks) {
            copied += part.copy(prefix, copied, 0, LENGTH_PREFIX_BYTES - copied);
            if (copied === LENGTH_PREFIX_BYTES) break;
          }
          frameLength = prefix.readUInt32BE(0);
        }
        if (frameLength > maxFrameBytes) {
          throw new Error('voice_inference_worker_frame_too_large');
        }
        const totalLength = LENGTH_PREFIX_BYTES + frameLength;
        if (bufferedBytes < totalLength) break;
        const buffer = chunks.length === 1 ? first : Buffer.concat(chunks, bufferedBytes);
        const payload = buffer.subarray(LENGTH_PREFIX_BYTES, totalLength);
        bufferedBytes -= totalLength;
        chunks = bufferedBytes > 0 ? [buffer.subarray(totalLength)] : [];
        if (payload[0] === BINARY_TAIL_MARKER) {
          // Raw-tail frame: a header length that overruns the payload is corrupt and terminates the channel.
          const jsonLength = payload.byteLength >= BINARY_TAIL_HEADER_BYTES ? payload.readUInt32BE(1) : -1;
          if (jsonLength < 0 || BINARY_TAIL_HEADER_BYTES + jsonLength > payload.byteLength) {
            throw new Error('voice_inference_worker_frame_malformed');
          }
          const header = JSON.parse(payload.subarray(BINARY_TAIL_HEADER_BYTES, BINARY_TAIL_HEADER_BYTES + jsonLength).toString('utf8')) as VoiceInferenceWorkerFrame;
          const bytes = payload.subarray(BINARY_TAIL_HEADER_BYTES + jsonLength);
          if (header.kind === 'stt_stream_append') {
            frames.push({ ...header, pcm16Bytes: bytes });
          } else if (header.kind === 'result' && header.result?.kind === 'synthesize') {
            frames.push({ ...header, result: { ...header.result, bytes } });
          } else {
            throw new Error('voice_inference_worker_frame_malformed');
          }
          continue;
        }
        const json = payload.toString('utf8');
        // A non-JSON payload throws here (SyntaxError). Like an oversized prefix, the daemon-side
        // client routes that throw through channel termination (M2) — it never silently advances
        // past corrupt bytes. Frame-shape validation is layered on top via
        // `parseVoiceInferenceWorkerResponseFrame` at the client chokepoint (L4).
        frames.push(JSON.parse(json) as VoiceInferenceWorkerFrame);
      }
      return frames;
    },
  };
}

/**
 * Schema validation for inbound child→daemon frames (L4). The forked child is the UNtrusted peer
 * on this wire: a corrupt or hostile native engine can emit a well-framed, valid-JSON frame whose
 * SHAPE is wrong — e.g. a terminal synthesize result with an invalid audio-output descriptor.
 * The daemon-side client validates every decoded frame against this response-frame contract at a
 * single chokepoint and terminates the channel on any mismatch, pairing with the M2 decode-error
 * termination so malformed input can never reach the request handlers. Reuses the protocol's
 * canonical audio-output and runtime-state schemas rather than re-describing them here.
 */
const VoiceInferenceWorkerResultPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('run') }),
  z.object({ kind: z.literal('warm') }),
  z.object({ kind: z.literal('prime') }),
  z.object({ kind: z.literal('release') }),
  z.object({
    kind: z.literal('synthesize'),
    output: DaemonVoiceInferenceAudioOutputSchema,
    bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array),
    name: z.nullable(z.string()),
  }),
  z.object({
    kind: z.literal('transcribe'),
    text: z.string(),
    language: z.nullable(z.string()),
  }),
  z.object({
    kind: z.literal('stt_stream_start'),
    sessionId: z.string().check(z.minLength(1)),
  }),
  z.object({
    kind: z.literal('stt_stream_append'),
    events: z.array(DaemonVoiceInferenceSttStreamEventSchema),
  }),
  z.object({
    kind: z.literal('stt_stream_finish'),
    text: z.string(),
    language: z.nullable(z.string()),
    events: z.array(DaemonVoiceInferenceSttStreamEventSchema),
  }),
  z.object({
    kind: z.literal('stt_stream_cancel'),
  }),
]);

const VoiceInferenceWorkerResponseFrameSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('result'), id: z.string(), result: VoiceInferenceWorkerResultPayloadSchema }),
  z.object({ kind: z.literal('error'), id: z.string(), code: z.string(), message: z.string(), failureCause: z.optional(ActionFailureCauseV1Schema) }),
  z.object({
    kind: z.literal('snapshot'),
    packId: z.string(),
    runtimeState: DaemonVoiceInferenceModelRuntimeStateSchema,
  }),
]);

/**
 * Validate a decoded inbound frame against the child→daemon response-frame contract. Throws a
 * `ZodError` when the frame is malformed; the client treats that exactly like a framing error and
 * terminates the channel so the supervisor respawns a clean child.
 */
export function parseVoiceInferenceWorkerResponseFrame(value: unknown): VoiceInferenceWorkerResponseFrame {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const raw = value as Record<string, unknown>;
    if (raw.kind === 'result') {
      const id = raw.id;
      const result = raw.result;
      if (typeof id === 'string' && typeof result === 'object' && result !== null && !Array.isArray(result)) {
        const payload = result as Record<string, unknown>;
        if (payload.kind === 'stt_stream_append') {
          const events = payload.events;
          if (Array.isArray(events) && events.length === 0) {
            return { kind: 'result', id, result: { kind: 'stt_stream_append', events: [] } };
          }
        }
      }
    }
  }
  return VoiceInferenceWorkerResponseFrameSchema.parse(value);
}

/**
 * Schema validation for inbound daemon→child REQUEST frames (M2/LB-M2). Symmetric to the
 * response-frame contract above: the child is fed length-prefixed JSON from the daemon's stdio and
 * must NOT trust the decoded shape. A corrupt or hostile parent (or a protocol-version skew) can
 * emit well-framed, valid-JSON frames whose shape is wrong — e.g. a `transcribe` missing its
 * manifest, or a `synthesize` with a non-string `text` — which would otherwise be cast straight
 * into the engine boundary. The child runner validates every decoded frame against this contract at
 * its single inbound chokepoint and rejects mismatches instead of dispatching them.
 *
 * The engine-critical scalar fields (`output`, `normalization`) reuse the protocol's canonical
 * schemas. The `manifest` is validated only as a structural object here, NOT re-validated against
 * the strict published `ModelPackManifestSchema`: the daemon is the manifest's author (it builds it
 * from already-validated catalog data), so deep manifest re-validation belongs at the manifest's own
 * ingestion boundary, not on every IPC frame — and the symmetric response-frame contract likewise
 * does not deep-validate manifests. This guards the wire SHAPE without coupling the IPC contract to
 * the manifest's published schema.
 */
const ManifestObjectSchema: z.ZodMiniType<ModelPackManifest> = z.looseObject({}) as unknown as z.ZodMiniType<ModelPackManifest>;

const VoiceInferenceWorkerPackContractSchemaShape = {
  runtimeDescriptor: z.optional(z.nullable(VoiceModelPackRuntimeV1Schema)),
  supportArtifacts: z.optional(z.array(VoiceModelPackSupportArtifactV1Schema).check(z.maxLength(32))),
} as const;

const VoiceInferenceWorkerRequestFrameSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('run'), id: z.string(), task: z.literal('background-removal'),
    packId: z.string(), inputPath: z.string(), outputPath: z.string(),
  }),
  z.object({
    kind: z.literal('warm'),
    id: z.string(),
    packId: z.string(),
    packDir: z.string(),
    manifest: ManifestObjectSchema,
    ...VoiceInferenceWorkerPackContractSchemaShape,
  }),
  z.object({
    kind: z.literal('prime'),
    id: z.string(),
    packId: z.string(),
    packDir: z.string(),
    manifest: ManifestObjectSchema,
    ...VoiceInferenceWorkerPackContractSchemaShape,
  }),
  z.object({
    kind: z.literal('release'),
    id: z.string(),
    packId: z.string(),
    packDir: z.string(),
    manifest: ManifestObjectSchema,
    ...VoiceInferenceWorkerPackContractSchemaShape,
  }),
  z.object({
    kind: z.literal('synthesize'),
    id: z.string(),
    requestId: z.string(),
    text: z.string(),
    packId: z.string(),
    packDir: z.string(),
    manifest: ManifestObjectSchema,
    voiceId: z.nullable(z.string()),
    speed: z.nullable(z.number()),
    output: DaemonVoiceInferenceAudioOutputSchema,
    ...VoiceInferenceWorkerPackContractSchemaShape,
  }),
  z.object({
    kind: z.literal('transcribe'),
    id: z.string(),
    requestId: z.string(),
    filePath: z.string(),
    inputMimeType: z.string(),
    packId: z.string(),
    packDir: z.string(),
    manifest: ManifestObjectSchema,
    language: z.nullable(z.string()),
    normalization: DaemonVoiceInferenceNormalizationDecisionSchema,
    ...VoiceInferenceWorkerPackContractSchemaShape,
  }),
  z.object({
    kind: z.literal('stt_stream_start'),
    id: z.string(),
    requestId: z.string(),
    packId: z.string(),
    packDir: z.string(),
    manifest: ManifestObjectSchema,
    language: z.nullable(z.string()),
    format: DaemonVoiceInferenceSttStreamPcmFormatSchema,
    ...VoiceInferenceWorkerPackContractSchemaShape,
  }),
  z.object({
    kind: z.literal('stt_stream_append'),
    id: z.string(),
    sessionId: z.string().check(z.minLength(1)),
    seq: z.number().check(z.int(), z.nonnegative()),
    pcm16Bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength > 0),
  }),
  z.object({
    kind: z.literal('stt_stream_finish'),
    id: z.string(),
    sessionId: z.string().check(z.minLength(1)),
    finalSeq: z.number().check(z.int(), z.nonnegative()),
  }),
  z.object({
    kind: z.literal('stt_stream_cancel'),
    id: z.string(),
    sessionId: z.string().check(z.minLength(1)),
  }),
  z.object({ kind: z.literal('abort'), id: z.string(), targetId: z.string() }),
]);

/**
 * Validate a decoded inbound frame against the daemon→child request-frame contract. Throws a
 * `ZodError` when the frame is malformed; the child runner rejects the frame (via its `onError`
 * hook) rather than casting it into the engine boundary.
 */
export function parseVoiceInferenceWorkerRequestFrame(value: unknown): VoiceInferenceWorkerRequestFrame {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const raw = value as Record<string, unknown>;
    if (raw.kind === 'stt_stream_append') {
      const { id, sessionId, seq, pcm16Bytes } = raw;
      if (
        typeof id === 'string'
        && typeof sessionId === 'string'
        && sessionId.length > 0
        && typeof seq === 'number'
        && Number.isSafeInteger(seq)
        && seq >= 0
        && pcm16Bytes instanceof Uint8Array
        && pcm16Bytes.byteLength > 0
      ) {
        return { kind: 'stt_stream_append', id, sessionId, seq, pcm16Bytes };
      }
    }
  }
  return VoiceInferenceWorkerRequestFrameSchema.parse(value);
}
