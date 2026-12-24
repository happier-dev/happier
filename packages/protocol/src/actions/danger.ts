import { SIMULATOR_INPUT_ACTION_IDS_V1, SIMULATOR_MUTATING_DEVICE_ACTION_IDS_V1, type RuntimeActionIdV1 } from './actionIds.js';
import { BROWSER_EXTENSION_MUTATION_ACTION_IDS, BROWSER_PROFILE_MUTATION_ACTION_IDS } from './actionIdsBrowser.js';
import { BROWSER_RECORDING_ACTION_IDS_V1, COMPUTER_RECORDING_ACTION_IDS_V1 } from './recordingActionIds.js';

// Side-effect danger SSOT: the actions whose `sideEffectClass` is `'danger'` (the highest
// host-effect class). This is intentionally NARROWER than the SAFETY danger SSOT below: navigation
// + page-input + view-lifecycle browser verbs are dangerous for AGENT CONSENT purposes but keep
// their `external`/`externalNavigation`/`write` host-effect semantics (a navigate is not a
// `destructive` host effect). Do not widen this set to drive the consent floor - use the safety set.
export const RUNTIME_SIDE_EFFECT_DANGER_ACTION_IDS: ReadonlySet<RuntimeActionIdV1> = new Set<RuntimeActionIdV1>([
  ...BROWSER_EXTENSION_MUTATION_ACTION_IDS,
  ...BROWSER_PROFILE_MUTATION_ACTION_IDS,
  'browser.bridge.installHost',
  'browser.bridge.removeHost',
  'browser.profile.logins.import',
  'projects.service.relocate',
  'browser.sandbox.install',
  'browser.diagnostics.eval',
  BROWSER_RECORDING_ACTION_IDS_V1.start,
  BROWSER_RECORDING_ACTION_IDS_V1.discard,
  COMPUTER_RECORDING_ACTION_IDS_V1.discard,
  'localServices.launcher.start',
  'localServices.publicPreview.create',
  'localServices.publicPreview.revoke',
  'localServices.actions.stopManaged',
  'localServices.actions.restartManaged',
  'localServices.actions.terminateDetected',
  ...SIMULATOR_INPUT_ACTION_IDS_V1,
  ...SIMULATOR_MUTATING_DEVICE_ACTION_IDS_V1,
]);

// SAFETY danger SSOT (single source of truth for the `safety` flag and the derived agent approval
// floor in `actionApprovalPolicy.ts`). It is the side-effect danger set UNIONED with the
// mutating/navigating browser verbs that must reach human consent on the `agent` surface
// (the agent-browser consent hole - CON-1/CON-2). Read-only browser verbs
// (`status`/`snapshot`/`semanticSnapshot`/`queryElements`/`waitFor`/`timeline.get`/
// `view.focus`/`target.set`/`elementPicker.*`) stay `safe` and agent-allowed without consent.
// `cancelActive` is safe for this danger classification; its configurable authority approval
// default belongs to the Action spec and canonical approval policy.
export const RUNTIME_DANGER_ACTION_IDS: ReadonlySet<RuntimeActionIdV1> = new Set<RuntimeActionIdV1>([
  'computer.input',
  'computer.secret.fill',
  ...RUNTIME_SIDE_EFFECT_DANGER_ACTION_IDS,
  'browser.navigate',
  'browser.reload',
  'browser.goBack',
  'browser.goForward',
  'browser.stop',
  'browser.view.open',
  'browser.bridge.attachTab',
  'browser.workspace.open',
  'browser.view.close',
  'browser.automation.navigate',
  'browser.automation.reload',
  'browser.automation.goBack',
  'browser.automation.goForward',
  'browser.automation.click',
  'browser.automation.tap',
  'browser.automation.type',
  'browser.automation.press',
  'browser.automation.scroll',
  'browser.automation.hover',
  'browser.automation.focus',
  'browser.automation.select',
  'browser.automation.setValue',
  'browser.automation.secret.fill',
  'browser.automation.upload',
  'browser.automation.clipboardRead',
  'browser.automation.clipboardWrite',
  'browser.automation.answerDialog',
  'browser.automation.download',
  'browser.automation.drag',
]);
