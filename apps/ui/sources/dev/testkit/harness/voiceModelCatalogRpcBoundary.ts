import {
    DaemonVoiceInferenceModelsListResponseSchema,
    DaemonVoiceInferenceModelsStatusRequestSchema,
    DaemonVoiceInferenceModelsStatusResponseSchema,
    type DaemonVoiceInferenceModelStatus,
    type DaemonVoiceInferenceModelsListResponse,
    type DaemonVoiceInferenceModelsStatusResponse,
} from '@happier-dev/protocol/daemon/voiceInference';

/** The catalog's one batched observation: a model status read that names no pack and is not a progress wait. */
export function isVoiceModelCatalogDiscoveryRequest(request: Readonly<{ method: string; params?: unknown }>): boolean {
    if (!request.method.endsWith('.models.status')) return false;
    const parsed = DaemonVoiceInferenceModelsStatusRequestSchema.parse(request.params ?? {});
    return !parsed.packIds?.length && !parsed.waitForInstallChange?.length;
}

/** One daemon inventory serves both discovery and exact-pack freshness reads. */
export function answerVoiceModelCatalogRpcRequest(
    request: Readonly<{ method: string; params?: unknown }>,
    models: readonly DaemonVoiceInferenceModelStatus[],
): DaemonVoiceInferenceModelsListResponse | DaemonVoiceInferenceModelsStatusResponse | null {
    if (request.method.endsWith(':daemon.inference.models.list')) {
        return DaemonVoiceInferenceModelsListResponseSchema.parse({ ok: true, models });
    }
    if (request.method.endsWith(':daemon.inference.models.status')) {
        const { packIds } = DaemonVoiceInferenceModelsStatusRequestSchema.parse(request.params);
        return DaemonVoiceInferenceModelsStatusResponseSchema.parse({ ok: true,
            models: packIds ? models.filter(model => packIds.includes(model.packId)) : models });
    }
    return null;
}
