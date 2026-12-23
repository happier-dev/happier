import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import { resolveInstalledOptionalRuntime } from '@/packagedRuntime/installables/optionalRuntimes';
import type { VoiceInferenceRuntime } from '@/daemon/voiceInference/voiceInferenceRuntimeTypes';

import { createBackgroundRemovalModel, type BackgroundRemovalRuntime } from './backgroundRemoval';
import { loadTransformersRuntime } from './loadTransformersRuntime';

export function createBackgroundRemovalRuntime(): VoiceInferenceRuntime {
    let resident: Readonly<{ packId: string; model: Awaited<ReturnType<typeof createBackgroundRemovalModel>> }> | undefined;
    let warming: { packId: string; generation: number; activeWaiters: number; promise: Promise<void> } | undefined;
    let generation = 0;

    function unavailable(): never {
        throw Object.assign(new Error('The local background removal runtime is unavailable.'), { code: 'local_inference_unavailable' });
    }
    async function release(): Promise<void> {
        generation++;
        warming = undefined;
        const previous = resident;
        resident = undefined;
        await previous?.model.release();
    }

    function awaitWarm(
        active: { activeWaiters: number; promise: Promise<void> },
        signal: AbortSignal | undefined,
    ): Promise<void> {
        if (!signal) return active.promise;
        if (signal.aborted) {
            active.activeWaiters--;
            return Promise.reject(signal.reason);
        }
        return new Promise<void>((resolve, reject) => {
            let settled = false;
            const onAbort = () => {
                if (settled) return;
                settled = true;
                active.activeWaiters--;
                reject(signal.reason);
            };
            signal.addEventListener('abort', onAbort, { once: true });
            active.promise.then(
                () => {
                    if (settled) return;
                    settled = true;
                    signal.removeEventListener('abort', onAbort);
                    resolve();
                },
                (error) => {
                    if (settled) return;
                    settled = true;
                    signal.removeEventListener('abort', onAbort);
                    reject(error);
                },
            );
        });
    }

    return {
        async warmModel({ packId, packDir, signal }) {
            if (resident?.packId === packId) return;
            signal?.throwIfAborted();
            if (warming?.packId === packId) {
                const active = warming;
                active.activeWaiters++;
                await awaitWarm(active, signal ?? undefined);
                return;
            }
            const currentGeneration = ++generation;
            const active = {
                packId,
                generation: currentGeneration,
                activeWaiters: 1,
                promise: Promise.resolve(),
            };
            warming = active;
            active.promise = (async () => {
                const runtimePath = await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS);
                if (!runtimePath) unavailable();
                if (generation !== currentGeneration || active.activeWaiters <= 0) return;
                const previous = resident;
                resident = undefined;
                await previous?.model.release();
                if (generation !== currentGeneration || active.activeWaiters <= 0) return;
                // Transformers discovers the fixed FP16 layout enforced by model-pack admission.
                const runtime = await loadTransformersRuntime(runtimePath) as unknown as BackgroundRemovalRuntime;
                if (generation !== currentGeneration || active.activeWaiters <= 0) return;
                const model = await createBackgroundRemovalModel(runtime, packDir);
                if (generation !== currentGeneration || active.activeWaiters <= 0) {
                    await model.release();
                    return;
                }
                resident = { packId, model };
            })().finally(() => {
                if (warming === active) warming = undefined;
            });
            // Keep errors observed if all waiters abort before settlement.
            active.promise.catch(() => {});
            await awaitWarm(active, signal ?? undefined);
        },
        async releaseModel({ packId }) {
            if (resident?.packId === packId || warming?.packId === packId) await release();
        },
        async runBackgroundRemoval({ packId, inputPath, outputPath, signal }) {
            if (resident?.packId !== packId) unavailable();
            await resident.model.run(inputPath, outputPath, signal);
        },
        async synthesizeTts() { return unavailable(); },
        async transcribeAudio() { return unavailable(); },
    };
}
