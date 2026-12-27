import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import type { SimulatorDeviceResourceV1 } from '@happier-dev/protocol/devices/simulator/v1';

const availableResource: SimulatorDeviceResourceV1 = {
    v: 1,
    simulatorId: 'sim_1',
    platform: 'ios',
    deviceId: 'device_1',
    displayName: 'iPhone 16',
    capture: {
        status: 'available',
        sourceId: 'source_1',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
        supportedInputKinds: ['hardware_button'],
        streamControls: {
            requestKeyframe: false,
            snapshot: false,
            setQuality: false,
            setFps: false,
            setScale: false,
        },
    },
};

const producerControlledResource: SimulatorDeviceResourceV1 = {
    ...availableResource,
    capture: {
        status: 'available',
        sourceId: 'source_1',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
        supportedInputKinds: ['hardware_button'],
        streamControls: {
            requestKeyframe: true,
            snapshot: true,
            setQuality: true,
            setFps: true,
            setScale: true,
        },
    },
};

describe('useSimulatorPreview', () => {
    it.each([
        { matchCount: 1, pickExplicitly: true },
        { matchCount: 0, pickExplicitly: true },
        { matchCount: 2, pickExplicitly: true },
        { matchCount: 1, pickExplicitly: false },
    ])('follows a vanished Android device with $matchCount stopped AVD matches (explicit pick: $pickExplicitly)', async ({ matchCount, pickExplicitly }) => {
        const { useSimulatorPreview } = await import('./useSimulatorPreview');
        const running: SimulatorDeviceResourceV1 = {
            ...availableResource, platform: 'android', simulatorId: 'emulator-5554',
            deviceId: 'emulator-5554', avdName: 'Pixel', state: 'running',
        };
        const stopped: SimulatorDeviceResourceV1 = {
            ...running, simulatorId: 'avd:Pixel', deviceId: 'avd:Pixel', state: 'stopped',
            capture: { status: 'unavailable', reasonCode: 'android_emulator_exited' },
            supportedDeviceOperations: ['boot'],
        };
        const other = { ...stopped, simulatorId: 'avd:Other', deviceId: 'avd:Other', avdName: 'Other' };
        let resources = pickExplicitly ? [other, running] : [running, other];
        const hook = await renderHook(() => useSimulatorPreview({
            resources, selectedSimulatorId: pickExplicitly ? running.simulatorId : null, viewerId: 'viewer_1',
        }));
        try {
            expect(hook.getCurrent().viewModel.selectedSimulatorId).toBe(running.simulatorId);
            resources = [other, ...Array.from({ length: matchCount }, (_, index) =>
                index === 0 ? stopped : { ...stopped, simulatorId: 'second-match' })];
            await hook.rerender();
            expect(hook.getCurrent().viewModel.selectedSimulatorId).toBe(matchCount === 1 ? stopped.simulatorId : null);
            if (matchCount === 1) expect(hook.getCurrent().viewModel.devices).toContainEqual(
                expect.objectContaining({ simulatorId: stopped.simulatorId, state: 'stopped', canBoot: true, selected: true }),
            );
        } finally {
            await hook.unmount();
        }
    });

    it('renews a held control lease at its lifetime threshold without another frame or render', async () => {
        const { useSimulatorPreview } = await import('./useSimulatorPreview');
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const renewLeaseInBackground = vi.fn(async () => {});
        const renewFromPicker = vi.fn(async () => {});
        const hook = await renderHook(() => useSimulatorPreview({
            resources: [producerControlledResource], selectedSimulatorId: 'sim_1', viewerId: 'viewer_1',
            api: { renewLease: renewFromPicker }, renewLeaseInBackground, renewLeaseThresholdMs: 100,
            previewStatesBySimulatorId: { sim_1: { phase: 'connected', lastFrame: null, activeLease: {
                v: 1, leaseId: 'lease_1', streamId: 'stream_1', sourceId: 'source_1', holderId: 'viewer_1',
                mode: 'exclusive', acquiredAtMs: 1_000, expiresAtMs: 2_000,
            } } },
        }));
        try {
            await vi.advanceTimersByTimeAsync(899);
            expect(renewLeaseInBackground).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(renewLeaseInBackground).toHaveBeenCalledExactlyOnceWith({ simulatorId: 'sim_1', streamId: 'stream_1',
                sourceId: 'source_1', viewerId: 'viewer_1', leaseId: 'lease_1' });
            expect(renewFromPicker).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
            vi.useRealTimers();
        }
    });

    it('selects a single view model and renews a held lease near expiry through the API boundary', async () => {
        const mod = await import('./useSimulatorPreview').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('useSimulatorPreview');
        if (!('useSimulatorPreview' in mod)) return;

        const renewLease = vi.fn();
        const releaseLease = vi.fn();
        const hook = await renderHook(() => mod.useSimulatorPreview({
            resources: [producerControlledResource],
            selectedSimulatorId: 'sim_1',
            viewerId: 'viewer_1',
            nowMs: () => 1_950,
            renewLeaseThresholdMs: 100,
            previewStatesBySimulatorId: {
                sim_1: {
                    phase: 'connected',
                    lastFrame: null,
                    activeLease: {
                        v: 1,
                        leaseId: 'lease_1',
                        streamId: 'stream_1',
                        sourceId: 'source_1',
                        holderId: 'viewer_1',
                        mode: 'exclusive',
                        acquiredAtMs: 1_000,
                        expiresAtMs: 2_000,
                    },
                },
            },
            playerStatesBySimulatorId: {},
            api: {
                renewLease,
                releaseLease,
            },
        }));

        expect(hook.getCurrent().viewModel).toMatchObject({
            kind: 'selected',
            lease: { state: 'held-by-me' },
        });
        expect(renewLease).toHaveBeenCalledWith({
            simulatorId: 'sim_1',
            streamId: 'stream_1',
            sourceId: 'source_1',
            leaseId: 'lease_1',
            viewerId: 'viewer_1',
        });

        await hook.getCurrent().actions.releaseLease();
        expect(releaseLease).toHaveBeenCalledWith({
            simulatorId: 'sim_1',
            streamId: 'stream_1',
            sourceId: 'source_1',
            leaseId: 'lease_1',
        });
    });

    it('builds toolbar and recovery controls from callbacks without invoking hooks outside render', async () => {
        const mod = await import('./useSimulatorPreview').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('useSimulatorPreview');
        if (!('useSimulatorPreview' in mod)) return;

        const sendControl = vi.fn();
        const requestKeyframe = vi.fn();
        const setQuality = vi.fn();
        const hook = await renderHook(() => mod.useSimulatorPreview({
            resources: [producerControlledResource],
            selectedSimulatorId: 'sim_1',
            viewerId: 'viewer_1',
            nowMs: () => 1_500,
            previewStatesBySimulatorId: {
                sim_1: {
                    phase: 'connected',
                    lastFrame: null,
                    activeLease: {
                        v: 1,
                        leaseId: 'lease_1',
                        streamId: 'stream_1',
                        sourceId: 'source_1',
                        holderId: 'viewer_1',
                        mode: 'exclusive',
                        acquiredAtMs: 1_000,
                        expiresAtMs: 2_000,
                    },
                },
            },
            playerStatesBySimulatorId: {},
            api: {
                sendControl,
                requestKeyframe,
                setQuality,
            },
        }));

        await expect(hook.getCurrent().actions.requestKeyframe()).resolves.toBeUndefined();
        await expect(hook.getCurrent().actions.lowerQuality()).resolves.toBeUndefined();
        await expect(hook.getCurrent().actions.setFps()).resolves.toBeUndefined();
        await expect(hook.getCurrent().actions.setScale()).resolves.toBeUndefined();
        await expect(hook.getCurrent().actions.rotateLeft()).resolves.toBeUndefined();

        expect(requestKeyframe).toHaveBeenCalledWith(expect.objectContaining({
            simulatorId: 'sim_1',
            streamId: 'stream_1',
            sourceId: 'source_1',
            control: expect.objectContaining({ kind: 'request_keyframe' }),
        }));
        expect(setQuality).toHaveBeenCalledWith(expect.objectContaining({
            simulatorId: 'sim_1',
            streamId: 'stream_1',
            sourceId: 'source_1',
            control: expect.objectContaining({ kind: 'set_quality' }),
        }));
        expect(setQuality).toHaveBeenCalledWith(expect.objectContaining({
            control: expect.objectContaining({ kind: 'set_quality', maxFramesPerSecond: 30 }),
        }));
        expect(setQuality).toHaveBeenCalledWith(expect.objectContaining({
            control: expect.objectContaining({ kind: 'set_quality', maxWidth: 1080, maxHeight: 1080 }),
        }));
        expect(sendControl).not.toHaveBeenCalledWith({
            control: expect.objectContaining({ kind: 'orientation', orientation: 'landscapeLeft' }),
        });
    });

    it('routes keyframe and quality toolbar actions through their typed API events without duplicate control dispatch', async () => {
        const mod = await import('./useSimulatorPreview').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('useSimulatorPreview');
        if (!('useSimulatorPreview' in mod)) return;

        const sendControl = vi.fn();
        const requestKeyframe = vi.fn();
        const setQuality = vi.fn();
        const hook = await renderHook(() => mod.useSimulatorPreview({
            resources: [producerControlledResource],
            selectedSimulatorId: 'sim_1',
            viewerId: 'viewer_1',
            nowMs: () => 1_500,
            previewStatesBySimulatorId: {
                sim_1: {
                    phase: 'connected',
                    lastFrame: null,
                    activeLease: {
                        v: 1,
                        leaseId: 'lease_1',
                        streamId: 'stream_1',
                        sourceId: 'source_1',
                        holderId: 'viewer_1',
                        mode: 'exclusive',
                        acquiredAtMs: 1_000,
                        expiresAtMs: 2_000,
                    },
                },
            },
            playerStatesBySimulatorId: {},
            api: {
                sendControl,
                requestKeyframe,
                setQuality,
            },
        }));

        await hook.getCurrent().actions.requestKeyframe();
        await hook.getCurrent().actions.lowerQuality();

        expect(requestKeyframe).toHaveBeenCalledWith(expect.objectContaining({
            simulatorId: 'sim_1',
            streamId: 'stream_1',
            sourceId: 'source_1',
            control: expect.objectContaining({ kind: 'request_keyframe' }),
        }));
        expect(setQuality).toHaveBeenCalledWith(expect.objectContaining({
            simulatorId: 'sim_1',
            streamId: 'stream_1',
            sourceId: 'source_1',
            control: expect.objectContaining({ kind: 'set_quality' }),
        }));
        expect(sendControl).not.toHaveBeenCalled();
    });

    it('does not send lease or device input actions when the adapter advertises inputMode none', async () => {
        const mod = await import('./useSimulatorPreview').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('useSimulatorPreview');
        if (!('useSimulatorPreview' in mod)) return;

        const acquireLease = vi.fn();
        const sendControl = vi.fn();
        const requestKeyframe = vi.fn();
        const hook = await renderHook(() => mod.useSimulatorPreview({
            resources: [{
                ...availableResource,
                capture: {
                    status: 'available',
                    sourceId: 'source_1',
                    supportedCodecs: ['image.mjpeg'],
                    inputMode: 'none',
                    streamControls: {
                        requestKeyframe: true,
                        snapshot: false,
                        setQuality: false,
                        setFps: false,
                        setScale: false,
                    },
                },
            }],
            selectedSimulatorId: 'sim_1',
            viewerId: 'viewer_1',
            nowMs: () => 1_500,
            previewStatesBySimulatorId: {
                sim_1: {
                    phase: 'connected',
                    lastFrame: {
                        v: 1,
                        streamId: 'stream_1',
                        sequence: 1,
                        timestampMs: 1_000,
                        payloadKind: 'image_keyframe',
                        payloadEncoding: 'binary_base64',
                        payloadBase64: 'AQID',
                        payloadSizeBytes: 3,
                    },
                },
            },
            playerStatesBySimulatorId: {},
            api: {
                acquireLease,
                sendControl,
                requestKeyframe,
            },
        }));

        expect(hook.getCurrent().viewModel.controls.canWatch).toBe(true);
        expect(hook.getCurrent().viewModel.controls.canControl).toBe(false);

        await expect(hook.getCurrent().actions.acquireLease()).resolves.toBeUndefined();
        await expect(hook.getCurrent().actions.rotateLeft()).resolves.toBeUndefined();
        await expect(hook.getCurrent().actions.requestKeyframe()).resolves.toBeUndefined();

        expect(acquireLease).not.toHaveBeenCalled();
        expect(sendControl).not.toHaveBeenCalled();
        expect(requestKeyframe).toHaveBeenCalledWith(expect.objectContaining({
            simulatorId: 'sim_1',
            streamId: 'stream_1',
            sourceId: 'source_1',
            control: expect.objectContaining({ kind: 'request_keyframe' }),
        }));
    });
    it('runs a device operation on the named device through its Action, only when that device advertises it', async () => {
        const { useSimulatorPreview } = await import('./useSimulatorPreview');
        const executeDeviceOperation = vi.fn(async () => ({ ok: true as const }));
        const stopped: SimulatorDeviceResourceV1 = {
            v: 1, simulatorId: 'avd_1', platform: 'android', deviceId: 'Pixel_9', displayName: 'Pixel 9', state: 'stopped',
            supportedDeviceOperations: ['boot'],
            capture: { status: 'unavailable', sourceId: 'source_avd', reasonCode: 'device_stopped' },
        };
        const hook = await renderHook(() => useSimulatorPreview({
            resources: [{ ...availableResource, supportedDeviceOperations: ['screenshot', 'power_off'] }, stopped],
            selectedSimulatorId: 'sim_1',
            viewerId: 'viewer_1',
            nowMs: () => 1_500,
            previewStatesBySimulatorId: {},
            playerStatesBySimulatorId: {},
            api: { executeDeviceOperation },
        }));

        await expect(hook.getCurrent().actions.runDeviceOperation('avd_1', { operation: 'boot' })).resolves.toEqual({ ok: true });
        expect(executeDeviceOperation).toHaveBeenCalledWith({ operation: 'boot', platform: 'android', deviceId: 'Pixel_9' });

        await hook.getCurrent().actions.runDeviceOperation('sim_1', { operation: 'screenshot', sessionId: 'session_1' });
        expect(executeDeviceOperation).toHaveBeenLastCalledWith({ operation: 'screenshot', platform: 'ios', deviceId: 'device_1', sessionId: 'session_1' });

        // Not advertised by that device: nothing is sent.
        await expect(hook.getCurrent().actions.runDeviceOperation('avd_1', { operation: 'power_off' })).resolves.toBeNull();
        expect(executeDeviceOperation).toHaveBeenCalledTimes(2);
    });
});
