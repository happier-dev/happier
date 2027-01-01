import type { BrowserAutomationActionKindV1 } from '../browser/automation/kinds.js';
import type { RuntimeActionIdV1 } from './actionIds.js';
import { BROWSER_RECORDING_ACTION_IDS_V1 } from './recordingActionIds.js';

export const BROWSER_REQUEST_RULES_ACTION_IDS_V1 = {
  set: 'browser.requestRules.set',
  read: 'browser.requestRules.read',
} as const;

export const BROWSER_NAVIGATION_ACTION_IDS = [
  'browser.navigate', 'browser.reload', 'browser.goBack', 'browser.goForward', 'browser.stop',
] as const;
export const BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 = 'browser.automation.check';
export const BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 = 'browser.automation.secret.fill';
export function isBrowserNavigationActionId(actionId: string): actionId is typeof BROWSER_NAVIGATION_ACTION_IDS[number] {
  return (BROWSER_NAVIGATION_ACTION_IDS as readonly string[]).includes(actionId);
}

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

export const BROWSER_HAR_SAVE_ACTION_ID_V1 = 'browser.har.record.save';
export const BROWSER_HAR_ACTION_IDS = ['browser.har.record.start', 'browser.har.record.stop', BROWSER_HAR_SAVE_ACTION_ID_V1] as const;
export function isBrowserHarActionIdV1(actionId: string): actionId is typeof BROWSER_HAR_ACTION_IDS[number] {
  return (BROWSER_HAR_ACTION_IDS as readonly string[]).includes(actionId);
}

// These Machine Actions can use an admitted Session as their Browser recording or Workspace owner.
export function usesBrowserActionSessionTarget(actionId: string): boolean {
  return isBrowserHarActionIdV1(actionId) || actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set;
}

/** Companion browser extension bridge actions (distinct from managed-profile browser.extensions.*). */
export const BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID = 'browser.bridge.attachTab';
export const BROWSER_BRIDGE_CONTROL_ACTION_IDS = [
  'browser.bridge.status',
  'browser.bridge.installHost',
  'browser.bridge.removeHost',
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
export const BROWSER_VIEW_OPEN_ACTION_ID_V1 = 'browser.view.open';
export const BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1 = 'browser.view.setViewport';
export const BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1 = 'browser.automation.semanticSnapshot';

const BROWSER_VOICE_VIEW_ACTION_BINDINGS = {
  'browser.view.list': { kind: 'listViews', access: 'see' },
  [BROWSER_VIEW_OPEN_ACTION_ID_V1]: { kind: 'openView', access: 'use' },
  'browser.view.focus': { kind: 'focusView', access: 'use' },
} as const;

export type BrowserVoiceViewActionIdV1 = keyof typeof BROWSER_VOICE_VIEW_ACTION_BINDINGS;

export function isBrowserVoiceViewActionIdV1(actionId: string): actionId is BrowserVoiceViewActionIdV1 {
  return Object.hasOwn(BROWSER_VOICE_VIEW_ACTION_BINDINGS, actionId);
}

/** The picker owns view selection. These tools operate within that disclosure. */
const BROWSER_VOICE_ACTION_BINDINGS = {
  ...BROWSER_VOICE_VIEW_ACTION_BINDINGS,
  'browser.automation.status': { kind: 'getStatus', access: 'see' },
  [BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1]: { kind: 'semanticSnapshot', access: 'see' },
  'browser.automation.queryElements': { kind: 'queryElements', access: 'see' },
  'browser.automation.snapshot': { kind: 'snapshot', access: 'see' },
  'browser.automation.waitFor': { kind: 'waitFor', access: 'see' },
  [BROWSER_AUTOMATION_CHECK_ACTION_ID_V1]: { kind: 'check', access: 'see' },
  'browser.automation.getInteractionState': { kind: 'getInteractionState', access: 'see' },
  'browser.automation.navigate': { kind: 'navigate', access: 'use' },
  'browser.automation.click': { kind: 'click', access: 'use' },
  'browser.automation.tap': { kind: 'tap', access: 'use' },
  'browser.automation.type': { kind: 'type', access: 'use' },
  'browser.automation.press': { kind: 'press', access: 'use' },
  'browser.automation.scroll': { kind: 'scroll', access: 'use' },
  'browser.automation.hover': { kind: 'hover', access: 'use' },
  'browser.automation.focus': { kind: 'focus', access: 'use' },
  'browser.automation.select': { kind: 'select', access: 'use' },
  'browser.automation.setValue': { kind: 'setValue', access: 'use' },
  'browser.automation.drag': { kind: 'drag', access: 'use' },
  'browser.automation.cancelActive': { kind: 'cancelActive', access: 'use' },
} as const satisfies Partial<Record<RuntimeActionIdV1, Readonly<{
  kind: BrowserAutomationActionKindV1 | 'cancelActive' | typeof BROWSER_VOICE_VIEW_ACTION_BINDINGS[BrowserVoiceViewActionIdV1]['kind'];
  access: 'see' | 'use';
}>>>;

const BROWSER_NON_VOICE_AUTOMATION_STEP_ACTION_IDS = [
  'browser.automation.reload', 'browser.automation.goBack', 'browser.automation.goForward', 'browser.automation.answerDialog',
] as const;

/** Page interactions on the exact views assigned by the Review, with managed recording. */
export const REVIEW_TRY_IT_BROWSER_ACTION_IDS_V1: ReadonlySet<string> = new Set([
  ...Object.keys(BROWSER_VOICE_ACTION_BINDINGS).filter(id => id !== 'browser.view.list'),
  ...BROWSER_NON_VOICE_AUTOMATION_STEP_ACTION_IDS,
  'browser.view.close', BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1,
  BROWSER_RECORDING_ACTION_IDS_V1.start, BROWSER_RECORDING_ACTION_IDS_V1.stop,
]);

type BrowserVoiceActionIdV1 = keyof typeof BROWSER_VOICE_ACTION_BINDINGS;

export function isBrowserVoiceActionIdV1(actionId: string): actionId is BrowserVoiceActionIdV1 {
  return Object.hasOwn(BROWSER_VOICE_ACTION_BINDINGS, actionId);
}

export function readBrowserVoiceActionBindingV1(actionId: string):
  (Readonly<{ id: BrowserVoiceActionIdV1 }> & (typeof BROWSER_VOICE_ACTION_BINDINGS)[BrowserVoiceActionIdV1]) | null {
  return isBrowserVoiceActionIdV1(actionId) ? { id: actionId, ...BROWSER_VOICE_ACTION_BINDINGS[actionId] } : null;
}

/**
 * Looking at, moving through and working in the pages of the Session's own Browser. The person says yes to these once
 * per Session. Files, the clipboard, secrets, sign-ins, extensions and taking control back from the person ask for themselves.
 */
const BROWSER_STEP_ACTION_IDS: ReadonlySet<string> = new Set([
  ...BROWSER_HAR_ACTION_IDS,
  'browser.workspace.open', 'browser.view.open', 'browser.view.close', 'browser.view.focus', BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1,
  'browser.target.set', ...BROWSER_NAVIGATION_ACTION_IDS, ...Object.values(BROWSER_REQUEST_RULES_ACTION_IDS_V1),
  'browser.context.capturePage', 'browser.context.captureScreenshot', 'browser.context.captureSelectedElement',
  'browser.context.captureNetworkSummary', 'browser.context.captureConsoleSummary',
  'browser.automation.snapshot', BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1, 'browser.automation.queryElements',
  'browser.automation.waitFor', BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, 'browser.automation.getInteractionState', 'browser.automation.cancelActive',
  'browser.automation.navigate', ...BROWSER_NON_VOICE_AUTOMATION_STEP_ACTION_IDS,
  'browser.automation.click', 'browser.automation.tap', 'browser.automation.type', 'browser.automation.press',
  'browser.automation.scroll', 'browser.automation.hover', 'browser.automation.focus', 'browser.automation.select',
  'browser.automation.setValue', 'browser.automation.drag',
]);

export function isBrowserStepActionIdV1(actionId: string): boolean {
  return BROWSER_STEP_ACTION_IDS.has(actionId);
}

/** Whose yes for the Session covers the Browser steps: a step, or attaching a tab, which is only done to take steps in it. */
export function allowsBrowserStepsV1(actionId: string): boolean {
  return isBrowserStepActionIdV1(actionId) || actionId === BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID;
}
