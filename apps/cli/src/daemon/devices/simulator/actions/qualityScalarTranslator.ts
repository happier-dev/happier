import { createSimulatorPreviewSetQualityEventV1 } from '@happier-dev/protocol/devices/simulator/actionBuilders';
import { SIMULATOR_QUALITY_SCALAR_ACTION_IDS_V1, type SimulatorQualityScalarRuntimeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { SimulatorPreviewActionV1 } from '@happier-dev/protocol';

export type SimulatorQualityScalarInput = Readonly<{
    simulatorId: string;
    streamId: string;
    sourceId: string;
    value: number;
}>;

/**
 * Fold an `fps.set` / `scale.set` stream-control SCALAR into the single `set_quality` sideband the
 * simulator producer actually backs (X3).
 *
 * scrcpy runs raw_stream with the H.264 encoder configured at server launch, so there is no in-band
 * fps/resolution control channel. The Android scrcpy server-restart producer
 * (`android/restartProducer.ts`) exposes exactly ONE encoder-reconfiguration sink — `setQuality`,
 * implemented by `mergeEncoder`, which carries bitrate, fps, and a longest-edge resolution cap. There
 * is NO separate `setFps` / `setScale` producer method (the prior backing doc misnamed them). fps and
 * scale are dimensions of the SAME `set_quality` control, so this translator maps each scalar runtime
 * action onto that one sideband:
 *   - `fps.set`   → `set_quality.maxFramesPerSecond`
 *   - `scale.set` → `set_quality.maxWidth` = `maxHeight` (a longest-edge cap; `mergeEncoder` collapses
 *                   `max(maxWidth, maxHeight)` into scrcpy's single `max_size`)
 *
 * The control schema requires positive integers, so the scalar is rounded and clamped to `>= 1`.
 */
export function translateSimulatorQualityScalarRuntimeAction(input: Readonly<{
    actionId: SimulatorQualityScalarRuntimeActionIdV1;
    scalar: SimulatorQualityScalarInput;
    createEventId: (kind: string) => string;
}>): Extract<SimulatorPreviewActionV1, { type: 'simulator.quality.set' }> {
    const { simulatorId, streamId, sourceId, value } = input.scalar;
    const eventId = input.createEventId('quality');
    const magnitude = Math.max(1, Math.round(value));

    const control = input.actionId === SIMULATOR_QUALITY_SCALAR_ACTION_IDS_V1.fps
        ? {
            v: 1 as const,
            streamId,
            sourceId,
            eventId,
            kind: 'set_quality' as const,
            maxFramesPerSecond: magnitude,
        }
        : {
            v: 1 as const,
            streamId,
            sourceId,
            eventId,
            kind: 'set_quality' as const,
            maxWidth: magnitude,
            maxHeight: magnitude,
        };

    return createSimulatorPreviewSetQualityEventV1({ simulatorId, streamId, sourceId, control });
}
