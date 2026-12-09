import { describe, expect, it, vi } from 'vitest';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { BIREFNET_LITE_MODEL_PACK_ID } from '@happier-dev/protocol/modelPacks/catalog';

vi.mock('@/packagedRuntime/installables/optionalRuntimes', () => ({
    resolveInstalledOptionalRuntime: vi.fn(async () => ({ runtimePath: '/opt/runtime' })),
    ensureOptionalRuntime: vi.fn(async () => ({ runtimePath: '/opt/runtime' })),
}));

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

    it('forwards worker runtime_unavailable failureCause through PluginError', async () => {
        const failureCause = {
            version: 1 as const,
            source: 'voice.inference.runtime',
            category: 'runtime_unavailable',
            code: 'ort_load_failed',
            message: 'Shared library libonnxruntime.so could not be loaded',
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
            version: 1 as const,
            source: 'voice.inference.worker',
            category: 'execution_failed',
            code: 'checksum_mismatch',
            message: 'Model pack checksum verification failed',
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
            expect(caught.code).toBe('local_inference_failed');
            expect(caught.data.failureCause).toEqual(failureCause);
        }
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
