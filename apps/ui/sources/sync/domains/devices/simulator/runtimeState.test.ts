import { describe, expect, it } from 'vitest';

import {
    applySimulatorPreviewDaemonActionResult,
    applySimulatorPreviewDaemonRefreshStarted,
    applySimulatorPreviewDaemonRefreshFailed,
    applySimulatorPreviewDaemonSnapshot,
    createSimulatorPreviewDaemonState,
} from './runtimeState';

import { selectSimulatorPreviewViewModel } from './selectors';
import type { SimulatorDeviceResourceV1 } from '@happier-dev/protocol/devices/simulator/v1';

describe('simulator preview daemon runtime state', () => {
    it('shows the picture when discovery observes the same device running after a stopped health report', () => {
        const running: SimulatorDeviceResourceV1 = {
            v: 1, simulatorId: 'sim_1', platform: 'ios', deviceId: 'device_1', displayName: 'Phone', state: 'running',
            capture: { status: 'available', sourceId: 'source_1', supportedCodecs: ['image.mjpeg'], inputMode: 'none' },
        };
        const stopped: SimulatorDeviceResourceV1 = {
            ...running, state: 'stopped', capture: { status: 'unavailable', reasonCode: 'simulator_not_booted' },
        };
        const discover = (state: ReturnType<typeof createSimulatorPreviewDaemonState>, resource: SimulatorDeviceResourceV1) =>
            applySimulatorPreviewDaemonSnapshot(state, {
                v: 1, machineId: 'machine_1', generatedAt: 2_000, refreshState: 'idle', resources: [resource], diagnostics: [],
            });
        const unhealthy = applySimulatorPreviewDaemonActionResult(
            discover(createSimulatorPreviewDaemonState(), stopped),
            { type: 'simulator.sideband.request', simulatorId: 'sim_1', kind: 'capture_health' },
            { v: 1, eventType: 'simulator.sideband.request', status: 'accepted', diagnostics: [],
                sideband: { v: 1, simulatorId: 'sim_1', emittedAtMs: 1_000, kind: 'capture_health',
                    status: 'unavailable', reasonCode: 'simulator_not_booted' } },
        );
        const ready = discover(unhealthy, running);
        const firstFrame = { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
            lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, bufferedBytes: 0, droppedFrames: 0 } as const;
        const view = (state: typeof ready) => selectSimulatorPreviewViewModel({
            resources: state.resources ?? [], previewStatesBySimulatorId: state.previewStatesBySimulatorId,
            viewerId: 'viewer_1', playerStatesBySimulatorId: { sim_1: firstFrame },
        });
        expect(view(unhealthy).controls.canWatch).toBe(false);
        expect(view(ready)).toMatchObject({
            controls: { canWatch: true },
            stream: { phase: 'playing', lastFrameUrl: firstFrame.lastFrameUrl },
        });
    });
    it('keeps a failed discovery settled while a background retry is pending and fails again', () => {
        const failed = applySimulatorPreviewDaemonRefreshFailed(createSimulatorPreviewDaemonState(), 1_000);
        const retrying = applySimulatorPreviewDaemonRefreshStarted(failed, 2_000);
        expect(retrying).toBe(failed);
        expect(applySimulatorPreviewDaemonRefreshFailed(retrying, 3_000)).toBe(failed);
    });

    it('stores accepted sideband request messages by kind', () => {
        const state = applySimulatorPreviewDaemonActionResult(
            createSimulatorPreviewDaemonState(),
            {
                type: 'simulator.sideband.request',
                simulatorId: 'sim_1',
                kind: 'capture_health',
            },
            {
                v: 1,
                eventType: 'simulator.sideband.request',
                status: 'accepted',
                diagnostics: [],
                sideband: {
                    v: 1,
                    simulatorId: 'sim_1',
                    emittedAtMs: 1_000,
                    kind: 'capture_health',
                    status: 'available',
                },
            },
        );

        expect(state.previewStatesBySimulatorId.sim_1?.sidebandsByKind?.capture_health).toMatchObject({
            kind: 'capture_health',
            status: 'available',
        });
    });
});
