import type { SimulatorStreamControlsV1 } from './v1.js';

/**
 * The single capability-flip gate for stream controls (§B). A control name appears here ONLY
 * after a real Android producer/server-restart path backs it. The protocol normalizer (`v1.ts`)
 * projects a control's bit from the resource iff the control is in this set; controls outside it
 * stay forced-false (capability-truth).
 *
 * All five flip on: the Android scrcpy server-restart producer
 * (`apps/cli/src/daemon/devices/simulator/android/restartProducer.ts`) provides a verified path. The
 * producer exposes exactly ONE encoder-reconfiguration sink — `setQuality` (implemented by
 * `mergeEncoder`), which carries bitrate, fps, AND a longest-edge resolution cap; there is no
 * separate `setFps`/`setScale` producer method. The `setFps`/`setScale` entries here are CAPABILITY
 * signals (this producer can adjust fps / scale), not distinct sinks: the daemon folds the
 * `fps.set`/`scale.set` SCALAR runtime actions into a single `set_quality` sideband
 * (`actions/qualityScalarTranslator.ts`; fps → `maxFramesPerSecond`, scale → `maxWidth`/`maxHeight`).
 * `requestKeyframe` remains an encoder-refresh control. `snapshot` is the presentation capability
 * for the separate Session-media screenshot Action; its producer is the platform device-operation
 * owner. Per-resource advertisement still gates visibility on the paths that expose these controls.
 */
export const BACKABLE_SIMULATOR_STREAM_CONTROLS_V1: ReadonlySet<keyof SimulatorStreamControlsV1> =
  new Set<keyof SimulatorStreamControlsV1>([
    'requestKeyframe',
    'snapshot',
    'setQuality',
    'setFps',
    'setScale',
  ]);
