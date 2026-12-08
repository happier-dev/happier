import { describe, expect, it, vi } from 'vitest';

import type {
    SimulatorDeviceResourceV1,
    SimulatorPreviewActionResultV1,
} from '@happier-dev/protocol';
import { DEFAULT_SIMULATOR_STREAM_CONTROLS_V1 } from '@happier-dev/protocol';

import { createDeferred } from '@/testkit/async/deferred';

import {
    createComposedSimulatorPreviewAdapter,
    type SimulatorPlatformPreviewAdapter,
} from './adapter';

const iosResource: SimulatorDeviceResourceV1 = {
    v: 1,
    simulatorId: 'sim_ios',
    platform: 'ios',
    deviceId: 'device_ios',
    displayName: 'iPhone 16 Pro',
    capture: {
        status: 'available',
        sourceId: 'source_ios',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
        streamControls: DEFAULT_SIMULATOR_STREAM_CONTROLS_V1,
    },
};

const androidResource: SimulatorDeviceResourceV1 = {
    v: 1,
    simulatorId: 'sim_android',
    platform: 'android',
    deviceId: 'device_android',
    displayName: 'Pixel 9',
    capture: {
        status: 'available',
        sourceId: 'source_android',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
        streamControls: DEFAULT_SIMULATOR_STREAM_CONTROLS_V1,
    },
};

function createPlatform(
    overrides: Partial<SimulatorPlatformPreviewAdapter> & Pick<SimulatorPlatformPreviewAdapter, 'platform'>,
): SimulatorPlatformPreviewAdapter {
    return {
        platform: overrides.platform,
        listResources: overrides.listResources ?? (() => ({ refreshState: 'idle', resources: [] })),
        listDiagnostics: overrides.listDiagnostics ?? (() => []),
        dispatchAction: overrides.dispatchAction ?? (() => undefined),
        stop: overrides.stop ?? (async () => {}),
    };
}

describe('simulator preview composed adapter', () => {
    it('starts local discovery while pool activation is pending and lists each adapter once', async () => {
        const activation = createDeferred<readonly SimulatorPlatformPreviewAdapter[]>();
        const listLocal = vi.fn(() => ({ refreshState: 'idle' as const, resources: [iosResource] }));
        const listPool = vi.fn(() => ({ refreshState: 'idle' as const, resources: [androidResource] }));
        const loadPools = vi.fn(() => activation.promise);
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [createPlatform({ platform: 'ios', listResources: listLocal })],
            loadPools,
        });

        const snapshot = adapter.listResources();
        await Promise.resolve();
        const readsWhileActivating = listLocal.mock.calls.length;
        activation.resolve([createPlatform({ platform: 'android', listResources: listPool })]);

        await expect(snapshot).resolves.toEqual({ refreshState: 'idle', resources: [iosResource, androidResource] });
        expect(readsWhileActivating).toBe(1);
        expect(listLocal).toHaveBeenCalledTimes(1);
        expect(loadPools).toHaveBeenCalledTimes(1);
        expect(listPool).toHaveBeenCalledTimes(1);
    });

    it('composes platform resources and isolates resource/diagnostic failures', async () => {
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [
                createPlatform({
                    platform: 'ios',
                    listResources: () => ({ refreshState: 'idle', resources: [iosResource] }),
                    listDiagnostics: () => [{
                        platform: 'ios',
                        reasonCode: 'ios_private_helper_unavailable',
                    }],
                }),
                createPlatform({
                    platform: 'android',
                    listResources: () => {
                        throw new Error('adb unavailable');
                    },
                    listDiagnostics: () => {
                        throw new Error('scrcpy unavailable');
                    },
                }),
            ],
        });

        await expect(adapter.listResources()).resolves.toEqual({ refreshState: 'error', resources: [iosResource] });
        await expect(adapter.listDiagnostics()).resolves.toEqual([
            {
                platform: 'android',
                code: 'simulator_platform_resources_unavailable',
                errorName: 'Error',
            },
            {
                platform: 'ios',
                reasonCode: 'ios_private_helper_unavailable',
            },
            {
                platform: 'android',
                code: 'simulator_platform_diagnostics_unavailable',
                errorName: 'Error',
            },
        ]);
    });

    it('routes simulator actions to the owning platform by simulator id', async () => {
        const iosDispatch = vi.fn(async (): Promise<SimulatorPreviewActionResultV1> => ({
            v: 1,
            eventType: 'simulator.sideband.request',
            status: 'accepted',
            diagnostics: [],
        }));
        const androidDispatch = vi.fn();
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [
                createPlatform({
                    platform: 'ios',
                    listResources: () => ({ refreshState: 'idle', resources: [iosResource] }),
                    dispatchAction: iosDispatch,
                }),
                createPlatform({
                    platform: 'android',
                    listResources: () => ({ refreshState: 'idle', resources: [androidResource] }),
                    dispatchAction: androidDispatch,
                }),
            ],
        });
        const { resources } = await adapter.listResources();

        await expect(adapter.dispatchAction({
            event: {
                type: 'simulator.sideband.request',
                simulatorId: 'sim_ios',
                kind: 'logs',
            },
            resources,
        })).resolves.toMatchObject({ status: 'accepted' });

        expect(iosDispatch).toHaveBeenCalledWith({
            event: {
                type: 'simulator.sideband.request',
                simulatorId: 'sim_ios',
                kind: 'logs',
            },
            resources,
            platformResources: [iosResource],
            resource: iosResource,
        });
        expect(androidDispatch).not.toHaveBeenCalled();
    });

    it('routes same-OS device and capture-source actions to the adapter that listed the device', async () => {
        const pooledResource = { ...androidResource,
            simulatorId: 'pooled_android', deviceId: 'pooled_device',
            capture: { ...androidResource.capture, sourceId: 'pooled_source' },
        } satisfies SimulatorDeviceResourceV1;
        const localDispatch = vi.fn();
        const pooledDispatch = vi.fn(({ event }: Parameters<SimulatorPlatformPreviewAdapter['dispatchAction']>[0]) => ({
            v: 1 as const, eventType: event.type, status: 'accepted' as const, diagnostics: [],
        }));
        const adapter = createComposedSimulatorPreviewAdapter({ platforms: [
            createPlatform({ platform: 'android', listResources: () => ({ refreshState: 'idle', resources: [androidResource] }),
                dispatchAction: localDispatch }),
            createPlatform({ platform: 'android', listResources: () => ({ refreshState: 'idle', resources: [pooledResource] }),
                dispatchAction: pooledDispatch }),
        ] });
        const { resources } = await adapter.listResources();

        await expect(adapter.dispatchAction({ resources, event: {
            type: 'simulator.sideband.request', simulatorId: pooledResource.simulatorId, kind: 'logs',
        } })).resolves.toMatchObject({ status: 'accepted' });
        await expect(adapter.dispatchAction({ resources, event: { type: 'simulator.control.send', control: {
            v: 1, kind: 'tap', streamId: 'stream_pool', sourceId: pooledResource.capture.sourceId,
            eventId: 'tap_pool', x: 0.25, y: 0.75,
        } } })).resolves.toMatchObject({ status: 'accepted' });
        expect(localDispatch).not.toHaveBeenCalled();
        expect(pooledDispatch).toHaveBeenCalledTimes(2);
        expect(pooledDispatch).toHaveBeenLastCalledWith(expect.objectContaining({
            resource: pooledResource, platformResources: [pooledResource],
        }));
    });

    it('selects the same-OS capture and screenshot producer from the listed device identity', async () => {
        const pooledResource: SimulatorDeviceResourceV1 = { ...iosResource, simulatorId: 'pooled_ios',
            deviceId: 'device-pool:pooled_device', capture: { ...iosResource.capture, sourceId: 'pooled_source' } };
        const localCapture = { start: async () => ({ ok: false as const, reasonCode: 'local_capture' }) };
        const poolCapture = { start: async () => ({ ok: false as const, reasonCode: 'pooled_capture' }) };
        const pooledPng = Buffer.from('pool-screenshot');
        const requestContext = { surface: 'ui', authority: 'present_user' } as const;
        const localOperation = { operation: 'screenshot', platform: 'ios', deviceId: iosResource.deviceId, sessionId: 'session' } as const;
        const adapter = createComposedSimulatorPreviewAdapter({
            executeUnlistedLocalDeviceOperation: async () => ({ ok: true, png: Buffer.from('native-screenshot') }),
            platforms: [
                { ...createPlatform({ platform: 'ios', listResources: () => ({ refreshState: 'idle', resources: [iosResource] }) }),
                    createCaptureAdapter: () => localCapture, executeDeviceOperation: async () => ({ ok: true, png: Buffer.from('listed-screenshot') }) },
                { ...createPlatform({ platform: 'ios', listResources: () => ({ refreshState: 'idle', resources: [pooledResource] }) }),
                    createCaptureAdapter: () => poolCapture, executeDeviceOperation: async () => ({ ok: true, png: pooledPng }) },
            ],
        });
        await expect(adapter.executeDeviceOperation(localOperation, requestContext))
            .resolves.toEqual({ ok: true, png: Buffer.from('native-screenshot') });
        await expect(adapter.executeDeviceOperation({ ...localOperation, deviceId: pooledResource.deviceId }, requestContext))
            .resolves.toMatchObject({ ok: false, errorCode: 'simulator_device_operations_unavailable' });
        await adapter.listResources();
        expect(adapter.resolveCaptureAdapter?.(pooledResource)?.adapter).toBe(poolCapture);
        expect(adapter.resolveCaptureAdapter?.(iosResource)?.adapter).toBe(localCapture);
        await expect(adapter.executeDeviceOperation(localOperation, requestContext))
            .resolves.toEqual({ ok: true, png: Buffer.from('listed-screenshot') });
        await expect(adapter.executeDeviceOperation({ ...localOperation, deviceId: pooledResource.deviceId }, requestContext))
            .resolves.toEqual({ ok: true, png: pooledPng });
    });

    it('routes control actions to the owning platform by source id', async () => {
        const androidDispatch = vi.fn(async (): Promise<SimulatorPreviewActionResultV1> => ({
            v: 1,
            eventType: 'simulator.control.send',
            status: 'accepted',
            diagnostics: [],
        }));
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [
                createPlatform({
                    platform: 'ios',
                    listResources: () => ({ refreshState: 'idle', resources: [iosResource] }),
                }),
                createPlatform({
                    platform: 'android',
                    listResources: () => ({ refreshState: 'idle', resources: [androidResource] }),
                    dispatchAction: androidDispatch,
                }),
            ],
        });
        const { resources } = await adapter.listResources();

        await expect(adapter.dispatchAction({
            event: {
                type: 'simulator.control.send',
                control: {
                    v: 1,
                    kind: 'tap',
                    streamId: 'stream_android',
                    sourceId: 'source_android',
                    eventId: 'tap_1',
                    x: 0.25,
                    y: 0.75,
                },
            },
            resources,
        })).resolves.toMatchObject({ status: 'accepted' });

        expect(androidDispatch).toHaveBeenCalledWith(expect.objectContaining({
            platformResources: [androidResource],
            resource: androidResource,
        }));
    });

    it('routes sideband requests to the owning platform even when capture is unavailable', async () => {
        const unavailableIosResource: SimulatorDeviceResourceV1 = {
            ...iosResource,
            capture: {
                status: 'unavailable',
                sourceId: 'source_ios',
                reasonCode: 'ios_capture_adapter_unavailable',
            },
            unavailableReason: 'ios_capture_adapter_unavailable',
        };
        const iosDispatch = vi.fn(async (): Promise<SimulatorPreviewActionResultV1> => ({
            v: 1,
            eventType: 'simulator.sideband.request',
            status: 'accepted',
            diagnostics: [],
        }));
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [
                createPlatform({
                    platform: 'ios',
                    listResources: () => ({ refreshState: 'idle', resources: [unavailableIosResource] }),
                    dispatchAction: iosDispatch,
                }),
            ],
        });
        const { resources } = await adapter.listResources();

        await expect(adapter.dispatchAction({
            event: {
                type: 'simulator.sideband.request',
                simulatorId: 'sim_ios',
                kind: 'capture_health',
            },
            resources,
        })).resolves.toMatchObject({ status: 'accepted' });
        expect(iosDispatch).toHaveBeenCalledWith(expect.objectContaining({
            resource: unavailableIosResource,
        }));
    });

    it('rejects ambiguous duplicate simulator/source routing without calling native dispatch', async () => {
        const dispatchAction = vi.fn();
        const duplicate: SimulatorDeviceResourceV1 = {
            ...androidResource,
            simulatorId: 'sim_ios',
            capture: {
                status: 'available',
                sourceId: 'source_ios',
                supportedCodecs: ['image.mjpeg'],
                inputMode: 'exclusive',
                streamControls: DEFAULT_SIMULATOR_STREAM_CONTROLS_V1,
            },
        };
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [
                createPlatform({
                    platform: 'ios',
                    listResources: () => ({ refreshState: 'idle', resources: [iosResource] }),
                    dispatchAction,
                }),
                createPlatform({
                    platform: 'android',
                    listResources: () => ({ refreshState: 'idle', resources: [duplicate] }),
                    dispatchAction,
                }),
            ],
        });
        const { resources } = await adapter.listResources();

        await expect(adapter.dispatchAction({
            event: {
                type: 'simulator.sideband.request',
                simulatorId: 'sim_ios',
                kind: 'logs',
            },
            resources,
        })).resolves.toMatchObject({
            status: 'rejected',
            reasonCode: 'ambiguous_simulator',
        });
        await expect(adapter.dispatchAction({
            event: {
                type: 'simulator.control.send',
                control: {
                    v: 1,
                    kind: 'tap',
                    streamId: 'stream_1',
                    sourceId: 'source_ios',
                    eventId: 'tap_1',
                    x: 0.5,
                    y: 0.5,
                },
            },
            resources,
        })).resolves.toMatchObject({
            status: 'rejected',
            reasonCode: 'ambiguous_simulator_source',
        });
        expect(dispatchAction).not.toHaveBeenCalled();
    });

    it('stops every platform once even when one stop rejects', async () => {
        const stopIos = vi.fn(async () => {
            throw new Error('helper stop failed');
        });
        const stopAndroid = vi.fn(async () => {});
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [
                createPlatform({ platform: 'ios', stop: stopIos }),
                createPlatform({ platform: 'android', stop: stopAndroid }),
            ],
        });

        await expect(adapter.stop()).resolves.toBeUndefined();
        await expect(adapter.stop()).resolves.toBeUndefined();
        expect(stopIos).toHaveBeenCalledOnce();
        expect(stopAndroid).toHaveBeenCalledOnce();
    });
});
