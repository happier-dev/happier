import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { ACTION_ID_FAMILIES_V1, COMPUTER_RECORDING_ACTION_IDS_V1, SIMULATOR_INPUT_ACTION_IDS_V1, SIMULATOR_MUTATING_DEVICE_ACTION_IDS_V1, simulatorDeviceOperationKindForActionIdV1, type RuntimeActionIdV1 } from './actionIds.js';
import { BROWSER_NAVIGATION_ACTION_IDS, BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1 } from './actionIdsBrowser.js';
import { RUNTIME_SIDE_EFFECT_DANGER_ACTION_IDS } from './danger.js';

export { ActionSafetySchema, type ActionSafety } from './safetyVocabulary.js';

export const RuntimeActionHostEffectClassSchema = lazyZodSchema(() => z.enum([
  'readOnly',
  'mutating',
  'destructive',
  'recording',
  'externalNavigation',
  'diagnostic',
]));
export type RuntimeActionHostEffectClass = z.infer<typeof RuntimeActionHostEffectClassSchema>;

export type RuntimeActionSideEffectClass = 'none' | 'read' | 'write' | 'external' | 'danger';

const RUNTIME_EXTERNAL_SIDE_EFFECT_ACTION_IDS: ReadonlySet<RuntimeActionIdV1> = new Set<RuntimeActionIdV1>([
  'localServices.publicPreview.copyUrl',
  ...SIMULATOR_INPUT_ACTION_IDS_V1,
  ...SIMULATOR_MUTATING_DEVICE_ACTION_IDS_V1,
]);

const RUNTIME_DIAGNOSTIC_HOST_EFFECT_ACTION_IDS: ReadonlySet<RuntimeActionIdV1> = new Set<RuntimeActionIdV1>([
  ...ACTION_ID_FAMILIES_V1.browser_diagnostics,
  ...ACTION_ID_FAMILIES_V1.peer_mediation_observability,
]);

const RUNTIME_RECORDING_HOST_EFFECT_ACTION_IDS: ReadonlySet<RuntimeActionIdV1> = new Set<RuntimeActionIdV1>(
  [...ACTION_ID_FAMILIES_V1.browser_recording, ...Object.values(COMPUTER_RECORDING_ACTION_IDS_V1)],
);

const RUNTIME_EXTERNAL_NAVIGATION_HOST_EFFECT_ACTION_IDS: ReadonlySet<RuntimeActionIdV1> = new Set<RuntimeActionIdV1>([
  'browser.workspace.open',
  ...BROWSER_NAVIGATION_ACTION_IDS,
  'browser.automation.navigate',
  'browser.automation.reload',
  'browser.automation.goBack',
  'browser.automation.goForward',
  'localServices.launcher.openPreview',
  'localServices.preview.openOrCreate',
  'localServices.actions.openPreview',
]);

export function runtimeActionSideEffectClass(actionId: RuntimeActionIdV1): RuntimeActionSideEffectClass {
  if (simulatorDeviceOperationKindForActionIdV1(actionId) === 'screenshot') return 'read';
  if (actionId === 'computer.capture' || actionId === 'computer.query' || actionId === 'computer.clipboard.read') return 'read';
  if (actionId === BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1) return 'read';
  // Explicit content reads still require consent through the separate danger/approval owner.
  if (actionId === 'browser.automation.clipboardRead' || actionId === 'browser.automation.download') return 'read';
  if (RUNTIME_EXTERNAL_SIDE_EFFECT_ACTION_IDS.has(actionId)) return 'external';
  if (RUNTIME_SIDE_EFFECT_DANGER_ACTION_IDS.has(actionId)) return 'danger';
  if (
    actionId.endsWith('.snapshot')
    || actionId.endsWith('.status')
    || actionId.endsWith('.list')
    || actionId === COMPUTER_RECORDING_ACTION_IDS_V1.list
    || actionId.includes('.listForView')
    || actionId.includes('.observability.')
    || actionId.includes('.queryElements')
    || actionId.includes('.waitFor')
    || actionId.includes('.get')
  ) {
    return 'read';
  }
  return 'write';
}

export function resolveRuntimeActionHostEffectClass(
  actionId: RuntimeActionIdV1,
): RuntimeActionHostEffectClass | null {
  const sideEffectClass = runtimeActionSideEffectClass(actionId);

  if (RUNTIME_RECORDING_HOST_EFFECT_ACTION_IDS.has(actionId)) {
    return 'recording';
  }

  if (RUNTIME_DIAGNOSTIC_HOST_EFFECT_ACTION_IDS.has(actionId)) {
    if (sideEffectClass === 'read' || sideEffectClass === 'none') return 'diagnostic';
    if (sideEffectClass === 'write') return 'mutating';
    if (sideEffectClass === 'danger') return 'destructive';
    return null;
  }

  if (RUNTIME_EXTERNAL_NAVIGATION_HOST_EFFECT_ACTION_IDS.has(actionId)) {
    if (sideEffectClass === 'external' || sideEffectClass === 'write') return 'externalNavigation';
    if (sideEffectClass === 'danger') return 'destructive';
    if (sideEffectClass === 'read' || sideEffectClass === 'none') return 'readOnly';
    return null;
  }

  if (sideEffectClass === 'none' || sideEffectClass === 'read') return 'readOnly';
  if (sideEffectClass === 'write') return 'mutating';
  if (sideEffectClass === 'danger') return 'destructive';
  return null;
}
