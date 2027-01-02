import { hashModelPackManifest } from '@happier-dev/model-packs';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import type { MemoryEmbeddingsPresetId } from '@happier-dev/protocol/memory/memorySettings';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import { BUILTIN_MEMORY_EMBEDDING_PACKS } from '@happier-dev/protocol/modelPacks/embeddingPacks';

import { ensureOptionalRuntime } from '@/packagedRuntime/installables/optionalRuntimes';

import type { MemoryEmbeddingPackAcquisition, MemoryEmbeddingPackMissingFile } from '../memory/memoryIndexerBoundary';
import type { VoiceInferenceWorkerHandle } from '../voiceInference/voiceInferenceWorker';
import { readVoiceInferenceErrorCode } from '../voiceInference/voiceInferenceWorker.shared';

type MemoryEmbeddingPackWorker = Pick<VoiceInferenceWorkerHandle,
    'installModel' | 'resolveInstalledPack' | 'reportMissingInstalledPackFile'>;

export async function acquireMemoryEmbeddingPack(
    worker: MemoryEmbeddingPackWorker | null,
    presetId: MemoryEmbeddingsPresetId,
    signal?: AbortSignal,
): Promise<MemoryEmbeddingPackAcquisition> {
    if (!worker) return { ok: false, code: 'local_inference_unavailable' };
    const { packId } = BUILTIN_MEMORY_EMBEDDING_PACKS[presetId];
    let runtimePath: string;
    try {
        signal?.throwIfAborted();
        runtimePath = await raceWithAbort(ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS, undefined, signal), signal);
    } catch {
        return { ok: false, code: signal?.aborted ? 'cancelled' : 'local_inference_unavailable' };
    }
    try {
        signal?.throwIfAborted();
        await worker.installModel({ packId, ifMissing: 'unlessRejected', signal });
        const { localPath, manifest } = await worker.resolveInstalledPack(packId);
        signal?.throwIfAborted();
        return { ok: true, localPath, runtimePath, modelIdentity: `${packId}:${hashModelPackManifest(manifest)}` };
    } catch (error) {
        const code = readVoiceInferenceErrorCode(error);
        return { ok: false, code: signal?.aborted || code === 'cancelled'
            ? 'cancelled' : code || 'local_inference_failed' };
    }
}

export async function reportMissingMemoryEmbeddingPack(
    worker: MemoryEmbeddingPackWorker | null,
    report: MemoryEmbeddingPackMissingFile,
    signal?: AbortSignal,
): Promise<void> {
    const { packId } = BUILTIN_MEMORY_EMBEDDING_PACKS[report.presetId];
    const identityPrefix = `${packId}:`;
    if (!report.modelIdentity.startsWith(identityPrefix)) return;
    await worker?.reportMissingInstalledPackFile({
        packId,
        manifestHash: report.modelIdentity.slice(identityPrefix.length),
        filePath: report.filePath,
        signal,
    });
}
