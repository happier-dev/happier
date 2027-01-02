import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { LocalInferenceRequest, LocalInferenceService } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import { getDefaultModelPackId, getModelPackCatalogEntry } from '@happier-dev/protocol/modelPacks/catalog';

import { ensureOptionalRuntime, resolveInstalledOptionalRuntime, type OptionalRuntimeInvocationRequester } from '@/packagedRuntime/installables/optionalRuntimes';
import { logger } from '@/ui/logger';

import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { VoiceInferenceWorkerHandle } from '../voiceInference/voiceInferenceWorker';
import { readVoiceInferenceErrorCode } from '../voiceInference/voiceInferenceWorker.shared';

function readFailureCause(error: unknown) {
    return error && typeof error === 'object' && 'failureCause' in error
        ? readActionFailureCauseV1(error.failureCause)
        : undefined;
}

function localInferenceUnavailable(message: string, error?: unknown) {
    const failureCause = readFailureCause(error);
    return new PluginError({ code: 'local_inference_unavailable', message, ...(failureCause ? { failureCause } : {}) });
}

export type DaemonLocalInferenceService = Readonly<{
    status: LocalInferenceService['status'];
    run: (...args: [...Parameters<LocalInferenceService['run']>, requester?: OptionalRuntimeInvocationRequester]) => ReturnType<LocalInferenceService['run']>;
}>;

export function createLocalInferenceService(
    readWorker: () => Pick<VoiceInferenceWorkerHandle, 'getModelsStatus' | 'installModel' | 'runBackgroundRemoval'> | null,
): DaemonLocalInferenceService {
    const runtimeKey = INSTALLABLE_KEYS.LOCAL_EMBEDDINGS;

    async function readModel(request: Pick<LocalInferenceRequest, 'task' | 'model'>) {
        const worker = readWorker();
        if (!worker) return null;
        const packId = request.model ?? getDefaultModelPackId('transformers_onnx');
        if (packId === null) return null;
        const status = (await worker.getModelsStatus([packId]))[0];
        if (status?.task !== request.task) return null;
        const catalogEntry = getModelPackCatalogEntry(packId);
        return {
            worker,
            status,
            model: {
                packId,
                displayName: catalogEntry?.displayName ?? status.model,
                sizeBytes: catalogEntry?.sizeBytes ?? null,
            },
        };
    }

    return {
        async status(request) {
            const result = await readModel(request).catch(() => null);
            if (!result) return { state: 'unavailable' };
            const { status, model } = result;
            if (status.licenseReview?.accepted === false) return { state: 'needs_license', model };
            if (!status.runtimeSupported) return { state: 'unavailable' };
            if (!await resolveInstalledOptionalRuntime(runtimeKey)) return { state: 'needs_runtime', model };
            return { state: status.installState === 'installed' ? 'ready' : 'needs_download', model };
        },
        async run(request, options, requester) {
            const signal = options?.signal ?? new AbortController().signal;
            const cancelled = () => new PluginError({ code: 'plugin_operation_aborted', message: 'Background removal was cancelled.' });
            if (signal.aborted) throw cancelled();
            const result = await raceWithAbort(readModel(request), signal).catch((error: unknown) => {
                if (signal.aborted || readVoiceInferenceErrorCode(error) === 'cancelled') throw cancelled();
                if (isPluginError(error)) throw error;
                throw localInferenceUnavailable('This model is unavailable on the selected Machine.', error);
            });
            if (signal.aborted) throw cancelled();
            if (result?.status.licenseReview?.accepted === false) {
                throw new PluginError({
                    code: 'local_inference_license_required',
                    message: 'Review and accept the model licence before using this pack.',
                    details: { licenseReview: result.status.licenseReview },
                });
            }
            if (!result?.status.runtimeSupported) {
                throw localInferenceUnavailable('This model is unavailable on the selected Machine.');
            }
            const { model: { packId }, worker } = result;
            try {
                await raceWithAbort(
                    ensureOptionalRuntime(runtimeKey, requester, signal, {
                        onNeedsInstall: () => {
                            signal.throwIfAborted();
                            options?.onProgress?.({ phase: 'needs_runtime' });
                        },
                        ...(options?.onProgress ? { onProgress: ({ phase, receivedBytes, totalBytes }) => {
                            if (phase === 'downloading' && receivedBytes !== undefined) {
                                options.onProgress?.({ phase: 'needs_runtime', current: receivedBytes, total: totalBytes });
                            }
                        } } : {}),
                    }),
                    signal,
                );
            } catch (error) {
                if (signal.aborted) throw cancelled();
                if (isPluginError(error)) throw error;
                throw localInferenceUnavailable('The local ML runtime is unavailable on the selected Machine.', error);
            }

            let directory: ReturnType<typeof createHappierTempDir> | undefined;
            try {
                signal.throwIfAborted();
                if (result.status.installState !== 'installed') {
                    const modelName = result.model.displayName;
                    options?.onProgress?.({ phase: 'needs_download', modelName });
                    await worker.installModel({ packId, ifMissing: true, signal, reportProgress(progress) {
                        if (progress.phase !== 'downloading') return;
                        options?.onProgress?.({
                            phase: 'needs_download',
                            modelName,
                            current: progress.bytesDownloaded ?? undefined,
                            total: progress.totalBytes ?? undefined,
                        });
                    } });
                }
                signal.throwIfAborted();
                directory = createHappierTempDir({ purpose: 'local-inference-image' });
                const inputPath = join(directory, 'input');
                const outputPath = join(directory, 'output.png');
                await writeFile(inputPath, request.input.image.bytes, { mode: 0o600, signal });
                await worker.runBackgroundRemoval({ packId, inputPath, outputPath, signal });
                return { image: { mimeType: 'image/png', bytes: await readFile(outputPath, { signal }) } };
            } catch (error) {
                const code = readVoiceInferenceErrorCode(error);
                if (signal.aborted || code === 'cancelled') throw cancelled();
                if (code === 'local_inference_unavailable' || code === 'runtime_unavailable' || code === 'worker_stopped') {
                    throw localInferenceUnavailable('The local ML runtime is unavailable on the selected Machine.', error);
                }
                const failureCause = readFailureCause(error);
                if (code === 'local_inference_license_required' || code === 'model_not_installed' || code === 'runtime_timeout') {
                    throw new PluginError({ code, ...(failureCause ? { failureCause } : {}) });
                }
                throw new PluginError({
                    code: 'local_inference_failed',
                    message: code === 'local_inference_failed' && error instanceof Error ? error.message : 'Local background removal failed.',
                    ...(failureCause ? { failureCause } : {}),
                });
            } finally {
                if (directory) {
                    await removeHappierTempDirAsync(directory).catch((error: unknown) =>
                        logger.warnLocalFile('inference_image_cleanup_failed', error instanceof Error ? error.name : 'unknown'));
                }
            }
        },
    };
}
