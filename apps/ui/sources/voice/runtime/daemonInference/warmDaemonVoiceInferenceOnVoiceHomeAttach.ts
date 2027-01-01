import { DaemonVoiceInferenceModelsWarmResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { VOICE_RUNTIME_WARM_DEFAULTS } from '@happier-dev/protocol/voice/runtimeConfig';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { resolveVoiceHomeDaemonMachineId } from '@/voice/persistence/voiceConversationSession';
import {
    parseLocalVoiceSttSettings,
    parseLocalVoiceTtsSettings,
    resolveLocalVoiceAdapterSettings,
    resolveLocalVoiceDaemonSttPackId,
} from '@/voice/local/localVoiceSettings';
import { resolveKokoroDaemonTtsPackId } from '@/voice/kokoro/assets/resolveKokoroDaemonTtsPackId';
import { captureDaemonVoiceModelCatalogObservation } from '@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation';

import { createDaemonVoiceInferenceClientError } from './daemonVoiceInferenceErrors';

import { resolveDaemonVoiceInferenceExecution, resolveLocalNeuralExecutionPolicy } from './daemonVoiceInferencePolicy';

export type WarmDaemonVoiceInferenceOnVoiceHomeAttachDeps = Readonly<{
    warmModels: (packIds: readonly string[], signal?: AbortSignal | null) => Promise<void>;
}>;

export type WarmDaemonVoiceInferenceOnVoiceHomeAttachParams = Readonly<{
    settings: any;
    sessionId?: string | null;
    warmModels?: (packIds: readonly string[], signal?: AbortSignal | null) => Promise<void>;
    signal?: AbortSignal | null;
}>;

async function warmDaemonVoiceInferenceModels(
    packIds: readonly string[],
    signal?: AbortSignal | null,
): Promise<void> {
    const machineId = resolveVoiceHomeDaemonMachineId();
    if (!machineId) {
        return;
    }
    const observation = captureDaemonVoiceModelCatalogObservation(machineId);

    const parsed = DaemonVoiceInferenceModelsWarmResponseSchema.safeParse(
        await machineRpcWithServerScope({
            machineId,
            method: RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM,
            payload: { packIds },
            timeoutMs: VOICE_RUNTIME_WARM_DEFAULTS.warmRequestTimeoutMs,
            ...(signal ? { signal } : {}),
        }),
    );
    if (!parsed.success) {
        throw createDaemonVoiceInferenceClientError(
            'internal_error',
            'daemon_voice_inference_invalid_response',
        );
    }
    if (!parsed.data.ok) {
        throw createDaemonVoiceInferenceClientError(
            parsed.data.errorCode,
            parsed.data.error,
        );
    }
    observation.observeModels(parsed.data.models);
}

export async function warmDaemonVoiceInferenceOnVoiceHomeAttach(
    params: WarmDaemonVoiceInferenceOnVoiceHomeAttachParams,
): Promise<void> {
    const { config } = resolveLocalVoiceAdapterSettings(params.settings);
    const tts = parseLocalVoiceTtsSettings(config?.tts);
    const stt = parseLocalVoiceSttSettings(config?.stt);
    const speakingPackId = tts.autoSpeakReplies !== false && tts.provider === 'local_neural' && tts.localNeural.model === 'kokoro'
        && resolveLocalNeuralExecutionPolicy({ requestedExecution: tts.localNeural.execution }).preferredExecution === 'daemon'
        ? resolveKokoroDaemonTtsPackId(tts.localNeural.assetId)
        : null;
    const recognizerPackId = stt.provider === 'local_neural'
        && resolveLocalNeuralExecutionPolicy({ requestedExecution: stt.localNeural.execution }).preferredExecution === 'daemon'
        ? resolveLocalVoiceDaemonSttPackId(stt.localNeural.assetId, stt.localNeural.language)
        : null;
    if (!speakingPackId && !recognizerPackId) return;

    const daemonReady = resolveDaemonVoiceInferenceExecution({
        requestedExecution: 'daemon',
        sessionId: params.sessionId ?? null,
    });
    const warmModels = params.warmModels ?? warmDaemonVoiceInferenceModels;
    const warmPack = async (packId: string) => {
        await daemonReady;
        await warmModels([packId], params.signal);
    };

    await Promise.all([
        recognizerPackId ? warmPack(recognizerPackId) : undefined,
        // Playback reports its own failure when it actually uses this model.
        speakingPackId ? warmPack(speakingPackId).catch(() => {}) : undefined,
    ]);
}
