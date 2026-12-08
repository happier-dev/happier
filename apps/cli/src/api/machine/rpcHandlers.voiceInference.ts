import { DaemonVoiceInferenceStatusResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { VoiceInferenceWorkerHandle } from '@/daemon/voiceInference/voiceInferenceWorker';
import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';

import {
  registerMachineVoiceInferenceTransferRpcHandlers,
  type MachineVoiceInferenceTransferRpcRegistration,
} from './rpcHandlers.voiceInferenceTransfers';
import {
  registerMachineVoiceInferenceStreamingRpcHandlers,
  type MachineVoiceInferenceStreamingRpcRegistration,
} from './rpcHandlers.voiceInferenceStreaming';
import {
  registerMachineVoiceInferenceTtsStreamingRpcHandlers,
  type MachineVoiceInferenceTtsStreamingRpcRegistration,
} from './rpcHandlers.voiceInferenceTtsStreaming';
import { toVoiceInferenceError } from './voiceInferenceRpcResponses';
import { configuration } from '@/configuration';
import {
  createVoiceDiagnosticsController,
  type VoiceDiagnosticsController,
} from '@/daemon/voiceDiagnostics/controller';
import { registerMachineVoiceDiagnosticsRpcHandlers } from './rpcHandlers.voiceDiagnostics';

export type MachineVoiceInferenceRpcRegistration = Readonly<{
  voiceInferenceTransfers: MachineVoiceInferenceTransferRpcRegistration;
  voiceInferenceStreaming: MachineVoiceInferenceStreamingRpcRegistration;
  voiceInferenceTtsStreaming: MachineVoiceInferenceTtsStreamingRpcRegistration;
  voiceDiagnostics: ReturnType<typeof createVoiceDiagnosticsController>;
  dispose: () => Promise<void>;
}>;

export function registerMachineVoiceInferenceRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  voiceInferenceWorker: VoiceInferenceWorkerHandle;
  voiceDiagnostics?: VoiceDiagnosticsController;
}>): MachineVoiceInferenceRpcRegistration {
  const worker = params.voiceInferenceWorker;
  const voiceDiagnostics = params.voiceDiagnostics
    ?? createVoiceDiagnosticsController({ happyHomeDir: configuration.happyHomeDir });
  const voiceDiagnosticsRegistration = registerMachineVoiceDiagnosticsRpcHandlers({
    rpcHandlerManager: params.rpcHandlerManager,
    diagnostics: voiceDiagnostics,
  });
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS, async () => {
    try {
      const status = await worker.getStatus();
      return DaemonVoiceInferenceStatusResponseSchema.parse({ ok: true, ...status });
    } catch (error) {
      return toVoiceInferenceError(error);
    }
  });

  const voiceInferenceTransfers = registerMachineVoiceInferenceTransferRpcHandlers({
    rpcHandlerManager: params.rpcHandlerManager,
    voiceInferenceWorker: worker,
    voiceDiagnostics,
  });
  const voiceInferenceStreaming = registerMachineVoiceInferenceStreamingRpcHandlers({
    rpcHandlerManager: params.rpcHandlerManager,
    voiceInferenceWorker: worker,
    voiceDiagnostics,
  });
  const voiceInferenceTtsStreaming = registerMachineVoiceInferenceTtsStreamingRpcHandlers({
    rpcHandlerManager: params.rpcHandlerManager,
    voiceInferenceWorker: worker,
    voiceDiagnostics,
  });

  return {
    voiceInferenceTransfers,
    voiceInferenceStreaming,
    voiceInferenceTtsStreaming,
    voiceDiagnostics,
    dispose: async () => {
      await Promise.all([
        voiceInferenceTransfers.dispose(),
        voiceInferenceStreaming.dispose(),
        voiceInferenceTtsStreaming.dispose(),
        voiceDiagnosticsRegistration.dispose(),
      ]);
    },
  };
}
