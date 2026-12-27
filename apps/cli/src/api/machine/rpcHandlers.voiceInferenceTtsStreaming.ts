import { DaemonVoiceInferenceTtsStreamAckRequestSchema, DaemonVoiceInferenceTtsStreamCancelRequestSchema, DaemonVoiceInferenceTtsStreamNextRequestSchema, DaemonVoiceInferenceTtsStreamStartRequestSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { writeFile } from 'node:fs/promises';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { join } from 'node:path';

import {
  createVoiceInferenceTtsSegmentManager,
  type VoiceInferenceTtsSegmentWorker,
} from '@/daemon/voiceInference/streaming/tts/voiceInferenceTtsSegmentManager';

import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import { selectMachineVoiceDiagnosticCapture, type VoiceDiagnosticsController } from '@/daemon/voiceDiagnostics/controller';

import { toVoiceInferenceError } from './voiceInferenceRpcResponses';

function invalidParameters() {
  return toVoiceInferenceError(new Error('invalid_parameters'));
}

export type MachineVoiceInferenceTtsStreamingRpcRegistration = Readonly<{
  dispose: () => Promise<void>;
}>;

export function registerMachineVoiceInferenceTtsStreamingRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  voiceInferenceWorker: VoiceInferenceTtsSegmentWorker;
  voiceDiagnostics?: Pick<VoiceDiagnosticsController, 'captureFile'>;
  diagnosticsTempRoot?: string;
  ackTimeoutMs?: number;
}>): MachineVoiceInferenceTtsStreamingRpcRegistration {
  /**
   * Segment audio is staged to a daemon-owned file as it is delivered instead of
   * being held until the utterance terminates. A long reply is many segments, and
   * retaining every one of them kept the whole synthesized utterance resident in
   * the daemon for the entire playback. Staging is never awaited on the delivery
   * path, so playback never waits on diagnostics I/O.
   */
  type TtsDiagnosticContext = Readonly<{
    sessionId: string;
    providerId: string;
    requestId: string;
    authorizationId?: string;
    stagedSegmentNames: Map<string, string>;
  }> & { stagingDir: string | null; staging: Promise<void> };

  const diagnosticContextByStreamId = new Map<string, TtsDiagnosticContext>();

  const discardStaging = async (context: TtsDiagnosticContext): Promise<void> => {
    await context.staging.catch(() => undefined);
    if (context.stagingDir) await removeHappierTempDirAsync(context.stagingDir).catch(() => undefined);
  };

  const captureStaging = async (context: TtsDiagnosticContext): Promise<void> => {
    try {
      await context.staging.catch(() => undefined);
      if (!context.stagingDir) return;
      for (const [segmentId, fileName] of context.stagedSegmentNames) {
        await params.voiceDiagnostics?.captureFile({
          direction: 'tts_output',
          format: 'wav',
          filePath: join(context.stagingDir, fileName),
          durationMs: null,
          sessionId: context.sessionId,
          authorizationId: context.authorizationId,
          providerId: context.providerId,
          attemptId: `${context.requestId}:${segmentId}`,
        }).catch(() => undefined);
      }
    } finally {
      await discardStaging(context);
    }
  };

  /**
   * The segment manager owns the stream's terminal moment — completion, cancel,
   * error delivery, the ack deadline, the abandonment deadline and dispose all
   * converge on it. Staged private audio is retired from that one notification
   * rather than from each RPC handler guessing when the stream ended.
   */
  const manager = createVoiceInferenceTtsSegmentManager({
    voiceInferenceWorker: params.voiceInferenceWorker,
    ...(typeof params.ackTimeoutMs === 'number' ? { ackTimeoutMs: params.ackTimeoutMs } : {}),
    onStreamClosed: ({ streamId, outcome }) => {
      const context = diagnosticContextByStreamId.get(streamId);
      if (!context) return;
      diagnosticContextByStreamId.delete(streamId);
      void (outcome === 'completed' ? captureStaging(context) : discardStaging(context));
    },
  });

  const stageSegment = (
    context: TtsDiagnosticContext,
    segmentId: string,
    segmentIndex: number,
    contentBase64: string,
  ): void => {
    const fileName = `${segmentIndex}.wav`;
    context.stagedSegmentNames.set(segmentId, fileName);
    context.staging = context.staging.then(async () => {
      try {
        context.stagingDir ??= createHappierTempDir({
          purpose: 'voice-tts-diagnostics',
          lifetime: 'process',
          root: params.diagnosticsTempRoot,
        });
        await writeFile(join(context.stagingDir, fileName), Buffer.from(contentBase64, 'base64'), { mode: 0o600 });
      } catch {
        // Diagnostics must never break playback: drop only the segment that
        // could not be staged and keep the stream and its other segments.
        context.stagedSegmentNames.delete(segmentId);
      }
    });
  };

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START, async (raw: unknown, context) => {
    const parsed = DaemonVoiceInferenceTtsStreamStartRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    const response = await manager.start(parsed.data);
    const diagnostics = selectMachineVoiceDiagnosticCapture(parsed.data.diagnostics, context?.machineAdmission);
    if (response.ok && diagnostics) {
      diagnosticContextByStreamId.set(response.streamId, {
        sessionId: diagnostics.sessionId,
        authorizationId: diagnostics.authorizationId,
        providerId: parsed.data.packId ?? 'daemon-default',
        requestId: parsed.data.requestId,
        stagingDir: null,
        stagedSegmentNames: new Map<string, string>(),
        staging: Promise.resolve(),
      });
    }
    return response;
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceTtsStreamNextRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    const response = await manager.next(parsed.data);
    if (response.ok && response.event.type === 'segment') {
      const context = diagnosticContextByStreamId.get(response.streamId);
      if (context && !context.stagedSegmentNames.has(response.event.segmentId)) {
        stageSegment(context, response.event.segmentId, response.event.segmentIndex, response.event.audio.contentBase64);
      }
    }
    return response;
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_ACK, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceTtsStreamAckRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    return await manager.ack(parsed.data);
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_CANCEL, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceTtsStreamCancelRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    return await manager.cancel(parsed.data);
  });

  return {
    dispose: async () => {
      const contexts = [...diagnosticContextByStreamId.values()];
      diagnosticContextByStreamId.clear();
      await manager.dispose();
      await Promise.all(contexts.map(discardStaging));
    },
  };
}
