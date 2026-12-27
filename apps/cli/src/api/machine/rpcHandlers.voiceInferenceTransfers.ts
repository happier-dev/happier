import { rm } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

import { DaemonVoiceInferenceSttUploadAbortRequestSchema, DaemonVoiceInferenceSttUploadAbortResponseSchema, DaemonVoiceInferenceSttUploadChunkRequestSchema, DaemonVoiceInferenceSttUploadChunkResponseSchema, DaemonVoiceInferenceSttUploadFinalizeRequestSchema, DaemonVoiceInferenceSttUploadFinalizeResponseSchema, DaemonVoiceInferenceSttUploadInitRequestSchema, DaemonVoiceInferenceSttUploadInitResponseSchema, DaemonVoiceInferenceSttCancelRequestSchema, DaemonVoiceInferenceSttCancelResponseSchema, DaemonVoiceInferenceSttTranscribeRequestSchema, DaemonVoiceInferenceSttTranscribeResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { createTransferSessionLifecycle, TransferSessionStore } from '@happier-dev/transfers/node';
import {
  resolveVoiceInferenceAcceptedInputMimeTypes,
  resolveVoiceInferenceSttMaxUploadBytes,
} from '@/daemon/voiceInference/voiceInferenceWorkerConfig';
import { resolveVoiceInferencePaths } from '@/daemon/voiceInference/voiceInferencePaths';
import {
  isVoiceInferenceWavMimeType,
  normalizeVoiceInferenceInputMimeType,
} from '@/daemon/voiceInference/voiceInferenceWorker.shared';

import type { VoiceInferenceWorkerHandle } from '@/daemon/voiceInference/voiceInferenceWorker';
import { selectMachineVoiceDiagnosticCapture, type VoiceDiagnosticsController } from '@/daemon/voiceDiagnostics/controller';
import type { VoiceSpeechDiagnosticFormatV1 } from '@happier-dev/protocol';
import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';

import { createFinalizedUploadHold } from './finalizedUploadHold';
import {
  parseVoiceInferenceResponse,
  toVoiceInferenceError,
  type VoiceInferenceSchemaParser,
} from './voiceInferenceRpcResponses';

function parseTransferLifecycleResponse<T>(schema: VoiceInferenceSchemaParser<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  return schema.parse({
    success: false,
    error: 'internal_error',
    errorCode: 'internal_error',
  });
}

function resolveDiagnosticFormat(inputMimeType: string): VoiceSpeechDiagnosticFormatV1 | null {
  const normalized = normalizeVoiceInferenceInputMimeType(inputMimeType);
  if (isVoiceInferenceWavMimeType(normalized)) return 'wav';
  if (normalized === 'audio/webm') return 'webm';
  if (normalized === 'audio/ogg' || normalized === 'audio/opus') return 'ogg';
  if (normalized === 'audio/mpeg' || normalized === 'audio/mp3') return 'mpeg';
  if (normalized === 'audio/mp4' || normalized === 'audio/x-m4a' || normalized === 'audio/m4a') return 'mp4';
  if (normalized === 'audio/flac' || normalized === 'audio/x-flac') return 'flac';
  if (normalized === 'audio/pcm' || normalized === 'audio/l16') return 'pcm16';
  return null;
}

export type MachineVoiceInferenceTransferRpcRegistration = Readonly<{
  uploadStore: TransferSessionStore;
  dispose: () => Promise<void>;
}>;

export function registerMachineVoiceInferenceTransferRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  voiceInferenceWorker: VoiceInferenceWorkerHandle;
  voiceDiagnostics?: VoiceDiagnosticsController;
}>): MachineVoiceInferenceTransferRpcRegistration {
  const voiceInferencePaths = resolveVoiceInferencePaths();
  const voiceInferenceTransfersRoot = join(voiceInferencePaths.tempDir, 'transfers');
  const sessionTtlMs = configuration.filesTransferSessionTtlMs;
  const uploadStore = new TransferSessionStore({
    ttlMs: sessionTtlMs,
    tempRoot: voiceInferenceTransfersRoot,
    // Nothing else sweeps this store. A client that vanishes between init and the
    // first chunk would otherwise hold its descriptor and temp file for the whole
    // daemon lifetime, so the store owns its own deadline from session creation and
    // retires the entry, the descriptor and the temp file together.
    expiryTrigger: 'self',
  });
  const uploadLifecycle = createTransferSessionLifecycle({
    store: uploadStore,
    chunkSizeBytes: configuration.filesTransferChunkBytes,
  });
  const finalizedUploads = createFinalizedUploadHold<Readonly<{
    path: string;
    sizeBytes: number;
    sha256: string;
    inputMimeType: string;
  }>>(sessionTtlMs);
  let disposePromise: Promise<void> | null = null;

  function toPublicUploadTempPath(uploadId: string, absoluteUploadPath: string): string {
    // Avoid leaking absolute local machine paths over RPC. Keep a stable, relative hint for debugging.
    const rel = relative(voiceInferencePaths.tempDir, absoluteUploadPath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      return `upload:${uploadId}`;
    }
    return rel;
  }

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceSttUploadInitRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadInitResponseSchema, {
        success: false,
        error: 'invalid_parameters',
        errorCode: 'invalid_parameters',
      });
    }
    const normalizedInputMimeType = normalizeVoiceInferenceInputMimeType(parsed.data.inputMimeType);
    if (!normalizedInputMimeType) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadInitResponseSchema, {
        success: false,
        error: 'invalid_parameters',
        errorCode: 'invalid_parameters',
      });
    }
    if (
      !resolveVoiceInferenceAcceptedInputMimeTypes().includes(normalizedInputMimeType)
      && !isVoiceInferenceWavMimeType(normalizedInputMimeType)
    ) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadInitResponseSchema, {
        success: false,
        error: 'voice_inference_unsupported_daemon_audio_input',
        errorCode: 'invalid_audio_input',
      });
    }
    if (parsed.data.sizeBytes > resolveVoiceInferenceSttMaxUploadBytes()) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadInitResponseSchema, {
        success: false,
        error: 'voice_inference_upload_exceeds_configured_size_limit',
        errorCode: 'invalid_audio_input',
      });
    }

    const session = await uploadLifecycle.openUploadTransferSession({
      target: {
        destPath: 'voice-inference-upload',
        destDisplayPath: 'voice-inference-upload',
        expectedSizeBytes: parsed.data.sizeBytes,
        overwrite: true,
        finalizeUpload: async ({ tempPath, sizeBytes, sha256 }) => ({
          success: true,
          path: tempPath,
          sizeBytes,
          result: {
            path: tempPath,
            sizeBytes,
            sha256,
            inputMimeType: parsed.data.inputMimeType,
          },
        }),
      },
    });
    return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadInitResponseSchema, {
      success: true,
      uploadId: session.uploadId,
      chunkSizeBytes: session.chunkSizeBytes,
    });
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceSttUploadChunkRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadChunkResponseSchema, {
        success: false,
        error: 'invalid_parameters',
        errorCode: 'invalid_parameters',
      });
    }
    return parseTransferLifecycleResponse(
      DaemonVoiceInferenceSttUploadChunkResponseSchema,
      await uploadLifecycle.writeUploadTransferChunk(parsed.data),
    );
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_FINALIZE, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceSttUploadFinalizeRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadFinalizeResponseSchema, {
        success: false,
        error: 'invalid_parameters',
        errorCode: 'invalid_parameters',
      });
    }
    const finalized = await uploadLifecycle.finalizeUploadTransferSession(parsed.data);
    if (!finalized.success) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadFinalizeResponseSchema, {
        success: false,
        error: finalized.error,
      });
    }
    const result = finalized.finalized.result as Readonly<{
      path: string;
      sizeBytes: number;
      sha256: string;
      inputMimeType: string;
    }> | undefined;
    const uploadPath = result?.path ?? finalized.finalized.path;
    finalizedUploads.hold(parsed.data.uploadId, {
      path: uploadPath,
      sizeBytes: result?.sizeBytes ?? finalized.finalized.sizeBytes,
      sha256: result?.sha256 ?? finalized.sha256,
      inputMimeType: result?.inputMimeType ?? 'application/octet-stream',
    });
    return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadFinalizeResponseSchema, {
      success: true,
      uploadId: parsed.data.uploadId,
      path: toPublicUploadTempPath(parsed.data.uploadId, uploadPath),
      sizeBytes: finalized.finalized.sizeBytes,
      sha256: finalized.sha256,
    });
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_ABORT, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceSttUploadAbortRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadAbortResponseSchema, {
        success: false,
        error: 'invalid_parameters',
        errorCode: 'invalid_parameters',
      });
    }
    await uploadLifecycle.abortUploadTransferSession(parsed.data);
    await finalizedUploads.discard(parsed.data.uploadId);
    return parseTransferLifecycleResponse(DaemonVoiceInferenceSttUploadAbortResponseSchema, { success: true });
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE, async (raw: unknown, context) => {
    const parsed = DaemonVoiceInferenceSttTranscribeRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return toVoiceInferenceError(new Error('invalid_parameters'));
    }
    const uploaded = finalizedUploads.take(parsed.data.uploadId);
    if (!uploaded) {
      return toVoiceInferenceError(Object.assign(new Error('voice_inference_upload_missing'), { code: 'invalid_audio_input' }));
    }
    let decodedAudioPath: string | undefined;
    try {
      const diagnostics = selectMachineVoiceDiagnosticCapture(parsed.data.diagnostics, context?.machineAdmission);
      const diagnosticFormat = diagnostics ? resolveDiagnosticFormat(uploaded.inputMimeType) : null;
      const transcribed = await params.voiceInferenceWorker.transcribeAudio({
        requestId: parsed.data.requestId,
        uploadId: parsed.data.uploadId,
        packId: parsed.data.packId,
        language: parsed.data.language,
        normalization: parsed.data.normalization,
        filePath: uploaded.path,
        inputMimeType: uploaded.inputMimeType,
        reserveDecodedAudioPath: () => (decodedAudioPath ??= `${uploaded.path}.decoded.wav`),
        onTranscribed: async () => {
          if (!diagnostics || !diagnosticFormat) return;
          await params.voiceDiagnostics?.captureFile({
            direction: 'stt_input',
            format: diagnosticFormat,
            filePath: uploaded.path,
            durationMs: diagnostics.durationMs,
            sessionId: diagnostics.sessionId,
            authorizationId: diagnostics.authorizationId,
            providerId: parsed.data.packId ?? 'daemon-default',
            attemptId: parsed.data.requestId,
          });
        },
      });
      return parseVoiceInferenceResponse(DaemonVoiceInferenceSttTranscribeResponseSchema, {
        ok: true,
        ...transcribed,
      });
    } catch (error) {
      return toVoiceInferenceError(error);
    } finally {
      await Promise.all([uploaded.path, decodedAudioPath].map(async (path) => {
        if (!path) return;
        await rm(path, { force: true }).catch(() => {
          logger.debug('[voice] Failed to remove consumed transcription audio');
        });
      }));
    }
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_CANCEL, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceSttCancelRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return toVoiceInferenceError(new Error('invalid_parameters'));
    }
    try {
      await params.voiceInferenceWorker.cancelStt(parsed.data.requestId);
      return parseVoiceInferenceResponse(DaemonVoiceInferenceSttCancelResponseSchema, { ok: true });
    } catch (error) {
      return toVoiceInferenceError(error);
    }
  });

  return {
    uploadStore,
    dispose: async () => {
      disposePromise ??= (async () => {
        await finalizedUploads.discardAll();
        await uploadStore.dispose();
      })();
      return await disposePromise;
    },
  };
}
