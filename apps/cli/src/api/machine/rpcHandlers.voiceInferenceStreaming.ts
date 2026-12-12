import { DaemonVoiceInferenceSttStreamCancelRequestSchema, DaemonVoiceInferenceSttStreamChunkRequestSchema, DaemonVoiceInferenceSttStreamFinishRequestSchema, DaemonVoiceInferenceSttStreamStartRequestSchema } from '@happier-dev/protocol/daemon/voiceInference';
import type { DaemonVoiceInferenceSttStreamCancelResponse, DaemonVoiceInferenceSttStreamChunkResponse, VoiceMediaApplicationAuthorityV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import {
  createVoiceInferenceSpeechStreamManager,
  type VoiceInferenceSpeechStreamWorker,
} from '@/daemon/voiceInference/streaming/voiceInferenceSpeechStreamManager';

import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import { selectMachineVoiceDiagnosticCapture, type VoiceDiagnosticsController } from '@/daemon/voiceDiagnostics/controller';

import { toVoiceInferenceError } from './voiceInferenceRpcResponses';

function invalidParameters() {
  return toVoiceInferenceError(new Error('invalid_parameters'));
}

export type MachineVoiceInferenceSttBinaryAppendInput = Readonly<{
  streamId: string;
  generation: number;
  seq: number;
  payloadBytes: Uint8Array;
  voiceMediaApplicationAuthority: VoiceMediaApplicationAuthorityV1;
}>;

export type MachineVoiceInferenceSttBinaryAppendConsumer = (
  input: MachineVoiceInferenceSttBinaryAppendInput,
) => Promise<DaemonVoiceInferenceSttStreamChunkResponse | Uint8Array>;

export type MachineVoiceInferenceStreamingRpcRegistration = Readonly<{
  appendSttStreamBinaryFrame: MachineVoiceInferenceSttBinaryAppendConsumer;
  cancelSttStreamForTransportLoss: (input: Readonly<{
    voiceMediaApplicationAuthority: VoiceMediaApplicationAuthorityV1;
  }> & (
    | Readonly<{ streamId: string; generation: number }>
    | Readonly<{ streamId?: never; generation?: never }>
  )) => Promise<DaemonVoiceInferenceSttStreamCancelResponse>;
  dispose: () => Promise<void>;
}>;

export function registerMachineVoiceInferenceStreamingRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  voiceInferenceWorker: VoiceInferenceSpeechStreamWorker;
  voiceDiagnostics?: Pick<VoiceDiagnosticsController, 'captureFile'>;
}>): MachineVoiceInferenceStreamingRpcRegistration {
  const streamManager = createVoiceInferenceSpeechStreamManager({
    voiceInferenceWorker: params.voiceInferenceWorker,
    voiceDiagnostics: params.voiceDiagnostics,
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START, async (raw: unknown, context) => {
    const parsed = DaemonVoiceInferenceSttStreamStartRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    // The stream key exists exactly when this call's admitted content is E2EE:
    // it then leaves inside that sealed response. Plain Accounts stream plain
    // frames. Unknown content is refused, never reinterpreted as plain.
    const contentMode = context?.contentMode;
    if (!contentMode) {
      return toVoiceInferenceError(
        Object.assign(new Error('daemon_voice_inference_stream_content_mode_unavailable'), { code: 'runtime_unavailable' }));
    }
    const diagnostics = selectMachineVoiceDiagnosticCapture(parsed.data.diagnostics, context.machineAdmission);
    return await streamManager.start({ ...parsed.data, diagnostics }, context.signal, { issueStreamKey: contentMode === 'e2ee' });
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK, async (raw, context) => {
    const parsed = DaemonVoiceInferenceSttStreamChunkRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    return await streamManager.appendCompatibilityChunk(parsed.data, context?.contentMode === 'e2ee');
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_FINISH, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceSttStreamFinishRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    return await streamManager.finish(parsed.data);
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CANCEL, async (raw: unknown) => {
    const parsed = DaemonVoiceInferenceSttStreamCancelRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return invalidParameters();
    }
    return await streamManager.cancel(parsed.data);
  });

  return {
    appendSttStreamBinaryFrame: async (input) => await streamManager.appendTunnelFrame(input),
    cancelSttStreamForTransportLoss: async (input) => (
      await streamManager.cancelForTransportLoss(input)
    ),
    dispose: async () => {
      await streamManager.dispose();
    },
  };
}
