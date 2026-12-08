import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import { resolveInstalledOptionalRuntime } from '@/packagedRuntime/installables/optionalRuntimes';
import type { VoiceInferenceRuntime } from '@/daemon/voiceInference/voiceInferenceRuntimeTypes';

import { createBackgroundRemovalModel, type BackgroundRemovalRuntime } from './backgroundRemoval';
import { loadTransformersRuntime } from './loadTransformersRuntime';

export function createBackgroundRemovalRuntime(): VoiceInferenceRuntime {
    let resident: Readonly<{ packId: string; model: Awaited<ReturnType<typeof createBackgroundRemovalModel>> }> | undefined;
    function unavailable(): never {
        throw Object.assign(new Error('The local background removal runtime is unavailable.'), { code: 'local_inference_unavailable' });
    }
    async function release(): Promise<void> {
        const previous = resident;
        resident = undefined;
        await previous?.model.release();
    }

    return {
        async warmModel({ packId, packDir, signal }) {
            if (resident?.packId === packId) return;
            signal?.throwIfAborted();
            const runtimePath = await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS);
            if (!runtimePath) unavailable();
            await release();
            // Transformers discovers the fixed FP16 layout enforced by model-pack admission.
            const runtime = await loadTransformersRuntime(runtimePath) as unknown as BackgroundRemovalRuntime;
            const model = await createBackgroundRemovalModel(runtime, packDir);
            resident = { packId, model };
        },
        async releaseModel({ packId }) {
            if (resident?.packId === packId) await release();
        },
        async runBackgroundRemoval({ packId, inputPath, outputPath, signal }) {
            if (resident?.packId !== packId) unavailable();
            await resident.model.run(inputPath, outputPath, signal);
        },
        async synthesizeTts() { return unavailable(); },
        async transcribeAudio() { return unavailable(); },
    };
}
