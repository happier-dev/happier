import { ACTION_ID_FAMILIES_V1, SIMULATOR_STATICALLY_BACKED_ACTION_IDS_V1, SIMULATOR_STATICALLY_UNBACKED_ACTION_IDS_V1, SIMULATOR_RESOURCE_GATED_ACTION_IDS_V1, type RuntimeActionIdV1 } from '../../actions/actionIds.js';
import type { SimulatorStreamControlsV1 } from './v1.js';

/**
 * Canonical backed-set source-of-truth for `devices.simulator.*` runtime action ids.
 *
 * Both the UI runtime-action executor and the daemon runtime-action executor consume this
 * classifier so the two can never silently disagree on which ids are backed (M1). The daemon
 * is the platform-adapter authority, so this classification is seeded from daemon truth:
 *
 * - `statically-backed`   — the daemon always routes these (snapshot/dispatch) and the UI may
 *                           forward them. Payload-level gating (e.g. sideband kind, lease) still
 *                           applies inside the executors; the *id* itself is backed.
 * - `statically-unbacked` — no producer path exists; always fail-closed (forced false). This is
 *                           the interim posture for not-yet-backed stream controls and the
 *                           absolute-orientation control stock scrcpy cannot service.
 * - `resource-gated`      — backed iff the live resource/producer snapshot advertises the control
 *                           (scrcpy gesture controls). The daemon evaluates this against its live
 *                           capability snapshot; the UI defers to the daemon so its verdict is a
 *                           strict subset of (never a contradiction with) the daemon's.
 */
export type SimulatorRuntimeActionBackingV1 =
  | 'statically-backed'
  | 'statically-unbacked'
  | 'resource-gated';

export type SimulatorRuntimeActionIdV1 = typeof ACTION_ID_FAMILIES_V1.devices_simulator[number];

export const STATICALLY_BACKED_SIMULATOR_RUNTIME_ACTION_IDS_V1: ReadonlySet<SimulatorRuntimeActionIdV1> =
  new Set(SIMULATOR_STATICALLY_BACKED_ACTION_IDS_V1);

export const STATICALLY_UNBACKED_SIMULATOR_RUNTIME_ACTION_IDS_V1: ReadonlySet<SimulatorRuntimeActionIdV1> =
  new Set(SIMULATOR_STATICALLY_UNBACKED_ACTION_IDS_V1);

export const RESOURCE_GATED_SIMULATOR_RUNTIME_ACTION_IDS_V1: ReadonlySet<SimulatorRuntimeActionIdV1> =
  new Set(SIMULATOR_RESOURCE_GATED_ACTION_IDS_V1);

export { BACKABLE_SIMULATOR_STREAM_CONTROLS_V1 } from './streamControlBacking.js';

export function isSimulatorRuntimeActionIdV1(
  actionId: RuntimeActionIdV1,
): actionId is SimulatorRuntimeActionIdV1 {
  return STATICALLY_BACKED_SIMULATOR_RUNTIME_ACTION_IDS_V1.has(actionId as SimulatorRuntimeActionIdV1)
    || STATICALLY_UNBACKED_SIMULATOR_RUNTIME_ACTION_IDS_V1.has(actionId as SimulatorRuntimeActionIdV1)
    || RESOURCE_GATED_SIMULATOR_RUNTIME_ACTION_IDS_V1.has(actionId as SimulatorRuntimeActionIdV1);
}

export function classifySimulatorRuntimeActionBackingV1(
  actionId: SimulatorRuntimeActionIdV1,
): SimulatorRuntimeActionBackingV1 {
  if (STATICALLY_UNBACKED_SIMULATOR_RUNTIME_ACTION_IDS_V1.has(actionId)) return 'statically-unbacked';
  if (RESOURCE_GATED_SIMULATOR_RUNTIME_ACTION_IDS_V1.has(actionId)) return 'resource-gated';
  return 'statically-backed';
}
