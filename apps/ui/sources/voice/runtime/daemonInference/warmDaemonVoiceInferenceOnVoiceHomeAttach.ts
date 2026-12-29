import { DaemonVoiceInferenceModelsWarmResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { VOICE_RUNTIME_WARM_DEFAULTS } from '@happier-dev/protocol/voice/runtimeConfig';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { resolveVoiceHomeDaemonMachineId } from '@/voice/persistence/voiceConversationSession';
import {
    parseLocalVoiceSttSettings,
    parseLocalVoiceTtsSettings,
    resolveLocalVoiceAdapterSettings,
} from '@/voice/local/localVoiceSettings';
import { resolveKokoroDaemonTtsPackId } from '@/voice/kokoro/assets/resolveKokoroDaemonTtsPackId';
import { captureDaemonVoiceModelCatalogObservation } from '@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation';

import { createDaemonVoiceInferenceClientError } from './daemonVoiceInferenceErrors';
import { resolveSttModelPackId } from '@happier-dev/protocol/modelPacks/catalog';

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

async function resolveWarmPackIds(params: Readonly<{
    settings: any;
    sessionId?: string | null;
}>): Promise<readonly string[]> {
    const { config } = resolveLocalVoiceAdapterSettings(params.settings);
    const packIds: string[] = [];

    const tts = parseLocalVoiceTtsSettings(config?.tts);
    const stt = parseLocalVoiceSttSettings(config?.stt);
    const warmTts = tts.provider === 'local_neural' && tts.localNeural.model === 'kokoro'
        && resolveLocalNeuralExecutionPolicy({ requestedExecution: tts.localNeural.execution }).preferredExecution === 'daemon';
    const warmStt = stt.provider === 'local_neural'
        && resolveLocalNeuralExecutionPolicy({ requestedExecution: stt.localNeural.execution }).preferredExecution === 'daemon';
    if (!warmTts && !warmStt) return packIds;

    await resolveDaemonVoiceInferenceExecution({
        requestedExecution: 'daemon',
        sessionId: params.sessionId ?? null,
    });
    if (warmTts) {
        packIds.push(resolveKokoroDaemonTtsPackId(tts.localNeural.assetId));
    }
    if (warmStt) {
        const packId = typeof stt.localNeural.assetId === 'string' ? stt.localNeural.assetId.trim() : '';
        const compatiblePackId = resolveSttModelPackId(packId || null, stt.localNeural.language, false);
        if (compatiblePackId) packIds.push(compatiblePackId);
    }

    return [...new Set(packIds)];
}

export async function warmDaemonVoiceInferenceOnVoiceHomeAttach(
    params: WarmDaemonVoiceInferenceOnVoiceHomeAttachParams,
): Promise<void> {
    const warmModels = params.warmModels ?? warmDaemonVoiceInferenceModels;
    const packIds = await resolveWarmPackIds({
        settings: params.settings,
        sessionId: params.sessionId ?? null,
    });
    if (packIds.length === 0) {
        return;
    }

    await warmModels(packIds, params.signal);
}
