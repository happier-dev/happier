/** Browser mutation IDs are leaf data so admission can classify them during catalog loading. */
export const BROWSER_PROFILE_MUTATION_ACTION_IDS = ['browser.profile.create', 'browser.profile.select', 'browser.profile.delete'] as const;
export const BROWSER_PROFILE_ACTION_IDS = ['browser.profile.list', ...BROWSER_PROFILE_MUTATION_ACTION_IDS] as const;
export function isBrowserProfileActionIdV1(actionId: string): actionId is typeof BROWSER_PROFILE_ACTION_IDS[number] {
  return (BROWSER_PROFILE_ACTION_IDS as readonly string[]).includes(actionId);
}

export const BROWSER_EXTENSION_MUTATION_ACTION_IDS = [
  'browser.extensions.install', 'browser.extensions.update', 'browser.extensions.enable', 'browser.extensions.disable', 'browser.extensions.remove',
] as const;
export const BROWSER_EXTENSION_ACTION_IDS = [
  'browser.extensions.list', ...BROWSER_EXTENSION_MUTATION_ACTION_IDS,
  'browser.extensions.openActionPopup', 'browser.extensions.openOptions',
] as const;
export type BrowserExtensionActionIdV1 = typeof BROWSER_EXTENSION_ACTION_IDS[number];
export function isBrowserExtensionActionIdV1(actionId: string): actionId is BrowserExtensionActionIdV1 {
  return (BROWSER_EXTENSION_ACTION_IDS as readonly string[]).includes(actionId);
}
export function isBrowserExtensionMutationActionIdV1(actionId: string): boolean {
  return (BROWSER_EXTENSION_MUTATION_ACTION_IDS as readonly string[]).includes(actionId);
}

/** Live diagnostics verbs routed to the selected browser's CDP interaction owner. */
export const BROWSER_DIAGNOSTICS_INTERACTION_ACTION_IDS = [
  'browser.diagnostics.pause', 'browser.diagnostics.resume', 'browser.diagnostics.eval',
  'browser.diagnostics.getProperties', 'browser.diagnostics.releaseObjectGroup',
  'browser.diagnostics.elementPicker.start', 'browser.diagnostics.elementPicker.cancel',
] as const;
export function isBrowserDiagnosticsInteractionActionIdV1(actionId: string): actionId is typeof BROWSER_DIAGNOSTICS_INTERACTION_ACTION_IDS[number] {
  return (BROWSER_DIAGNOSTICS_INTERACTION_ACTION_IDS as readonly string[]).includes(actionId);
}

/** Companion browser extension bridge actions (distinct from managed-profile browser.extensions.*). */
export const BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID = 'browser.bridge.attachTab';
export const BROWSER_BRIDGE_CONTROL_ACTION_IDS = [
  'browser.bridge.status',
  'browser.bridge.installHost',
  BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID,
  'browser.bridge.detachAll',
] as const;
export const BROWSER_BRIDGE_CAPTURE_TO_TARGET_ACTION_ID = 'browser.bridge.captureToTarget';
export const BROWSER_BRIDGE_CONTEXT_ACTION_IDS = [
  BROWSER_BRIDGE_CAPTURE_TO_TARGET_ACTION_ID,
] as const;
export const BROWSER_BRIDGE_ACTION_IDS = [
  ...BROWSER_BRIDGE_CONTROL_ACTION_IDS,
  ...BROWSER_BRIDGE_CONTEXT_ACTION_IDS,
] as const;
export type BrowserBridgeActionIdV1 = typeof BROWSER_BRIDGE_ACTION_IDS[number];
export function isBrowserBridgeActionIdV1(actionId: string): actionId is BrowserBridgeActionIdV1 {
  return (BROWSER_BRIDGE_ACTION_IDS as readonly string[]).includes(actionId);
}
