import { describe, expect, it, vi } from 'vitest';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { BIREFNET_LITE_MODEL_PACK_ID } from '@happier-dev/protocol/modelPacks/catalog';

vi.mock('@/packagedRuntime/installables/optionalRuntimes', () => ({
    resolveInstalledOptionalRuntime: vi.fn(async () => ({ runtimePath: '/opt/runtime' })),
    ensureOptionalRuntime: vi.fn(async () => ({ runtimePath: '/opt/runtime' })),
}));

import { createVoiceInferenceError } from '../voiceInference/voiceInferenceWorker.shared';
import { createLocalInferenceService } from './createLocalInferenceService';

describe('createLocalInferenceService failure cause forwarding (DESIGN-R6)', () => {
    function makeWorker(overrides: Partial<{
        installModel: (...args: unknown[]) => Promise<unknown>;
        runBackgroundRemoval: (...args: unknown[]) => Promise<unknown>;
        installState: 'installed' | 'not_installed';
    }> = {}) {
        return {
            getModelsStatus: vi.fn(async () => [{
                model: BIREFNET_LITE_MODEL_PACK_ID,
                task: 'background-removal' as const,
                kind: 'transformers_onnx' as const,
                runtimeSupported: true,
                installState: overrides.installState ?? 'installed',
            }]),
            installModel: vi.fn(overrides.installModel ?? (async () => {})),
            runBackgroundRemoval: vi.fn(overrides.runBackgroundRemoval ?? (async () => {})),
        };
    }

    it('preserves the deferred Machine startup refusal when admitting background removal', async () => {
        const failureCause = {
            phase: 'voice.inference.runtime',
            errorClass: 'Error',
            errorCode: 'ort_load_failed',
            httpStatus: null,
        };
        const worker = makeWorker();
        worker.getModelsStatus.mockRejectedValueOnce(Object.assign(new Error('voice_inference_runtime_unavailable'), {
            code: 'runtime_unavailable',
            failureCause,
        }));
        const service = createLocalInferenceService(() => worker as never);

        await expect(service.run({
            task: 'background-removal',
            input: { image: { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) } },
        })).rejects.toMatchObject({
            code: 'local_inference_unavailable',
            data: { failureCause },
        });
        expect(worker.installModel).not.toHaveBeenCalled();
    });

    it('forwards worker runtime_unavailable failureCause through PluginError', async () => {
        const failureCause = {
            phase: 'voice.inference.runtime',
            errorClass: 'Error',
            errorCode: 'ort_load_failed',
            httpStatus: null,
        };
        const worker = makeWorker({
            runBackgroundRemoval: async () => {
                throw Object.assign(new Error('runtime_unavailable'), {
                    code: 'runtime_unavailable',
                    failureCause,
                });
            },
        });
        const service = createLocalInferenceService(() => worker as never);

        let caught: unknown;
        try {
            await service.run({
                task: 'background-removal',
                input: { image: { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) } },
            });
        } catch (error) {
            caught = error;
        }
        expect(isPluginError(caught)).toBe(true);
        if (isPluginError(caught)) {
            expect(caught.code).toBe('local_inference_unavailable');
            expect(caught.data.failureCause).toEqual(failureCause);
        }
    });

    it('forwards worker execution failureCause on local_inference_failed', async () => {
        const failureCause = {
            phase: 'voice.inference.worker',
            errorClass: 'Error',
            errorCode: 'checksum_mismatch',
            httpStatus: null,
        };
        const worker = makeWorker({
            installState: 'not_installed',
            installModel: async () => {
                throw Object.assign(new Error('checksum_mismatch'), {
                    code: 'checksum_mismatch',
                    failureCause,
                });
            },
        });
        const service = createLocalInferenceService(() => worker as never);
        const onProgress = vi.fn();

        let caught: unknown;
        try {
            await service.run({
                task: 'background-removal',
                input: { image: { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) } },
            }, { onProgress });
        } catch (error) {
            caught = error;
        }
        expect(onProgress).toHaveBeenCalledWith({ phase: 'needs_download', modelName: 'BiRefNet Lite' });
        expect(isPluginError(caught)).toBe(true);
        if (isPluginError(caught)) {
            expect(caught.code).toBe('local_inference_failed');
            expect(caught.data.failureCause).toEqual(failureCause);
        }
    });

    it('preserves the typed timeout when the inference worker cannot finish warming', async () => {
        const worker = makeWorker({
            runBackgroundRemoval: async () => {
                throw createVoiceInferenceError('runtime_timeout', 'voice_inference_worker_request_timeout');
            },
        });
        const service = createLocalInferenceService(() => worker as never);

        await expect(service.run({
            task: 'background-removal',
            input: { image: { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) } },
        })).rejects.toMatchObject({
            name: 'PluginError',
            code: 'runtime_timeout',
            data: { code: 'runtime_timeout' },
        });
    });

    it('settles cancellation while model status is pending', async () => {
        const controller = new AbortController();
        const worker = makeWorker({ installState: 'not_installed' });
        const entered = Promise.withResolvers<void>();
        const held = Promise.withResolvers<Awaited<ReturnType<typeof worker.getModelsStatus>>>();
        worker.getModelsStatus.mockImplementationOnce(() => {
            entered.resolve();
            return held.promise;
        });
        const service = createLocalInferenceService(() => worker as never);
        const run = service.run({
            task: 'background-removal',
            input: { image: { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) } },
        }, { signal: controller.signal }).catch((error: unknown) => error);

        await entered.promise;
        controller.abort();
        try {
            expect(await Promise.race([run, new Promise(resolve => setImmediate(() => resolve('still pending')))]))
                .toMatchObject({ code: 'plugin_operation_aborted' });
        } finally {
            held.resolve([]);
            await run;
        }
        expect(worker.installModel).not.toHaveBeenCalled();
        expect(worker.runBackgroundRemoval).not.toHaveBeenCalled();
    });

    it('preserves plugin_operation_aborted on cancellation', async () => {
        const controller = new AbortController();
        const worker = makeWorker({
            runBackgroundRemoval: async () => {
                controller.abort();
                throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
            },
        });
        const service = createLocalInferenceService(() => worker as never);

        await expect(service.run({
            task: 'background-removal',
            input: { image: { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) } },
        }, { signal: controller.signal })).rejects.toMatchObject({
            code: 'plugin_operation_aborted',
        });
    });
});
