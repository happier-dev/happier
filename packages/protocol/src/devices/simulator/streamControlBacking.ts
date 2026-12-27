import type { SimulatorStreamControlsV1 } from './v1.js';

/**
 * Compatibility inventory of simulator stream-control capability names. The producer advertises
 * each device's available bits. FPS and scale use the same encoder-restart path as quality.
 * Snapshot is the presentation bit for the separate Session-media screenshot Action.
 */
export const BACKABLE_SIMULATOR_STREAM_CONTROLS_V1: ReadonlySet<keyof SimulatorStreamControlsV1> =
  new Set<keyof SimulatorStreamControlsV1>([
    'requestKeyframe',
    'snapshot',
    'setQuality',
    'setFps',
    'setScale',
  ]);
