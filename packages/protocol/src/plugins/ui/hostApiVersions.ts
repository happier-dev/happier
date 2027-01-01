/**
 * The browser-safe, static definition of the Host API contract.
 *
 * Range admission is intentionally separate: only a host decides whether a
 * guest's requested range is compatible. Mounted clients consume that same
 * selection owner when validating their separately negotiated generation.
 */

/**
 * Semantic API generations are independent of wire epoch 1 and package SemVer.
 * Installed 1.0 SDKs have a closed method enum and require an exact 1.0 reply.
 */
const HOST_API_GENERATION_1_13 = '1.13.0';
export const PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1 = '1.14.0';
export const PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1 = '1.15.0';
export const PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1 = '1.16.0';
export const PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1 = '1.17.0';
export const PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1 = '1.18.0';
export const PLUGIN_UI_HOST_API_VERSIONS_V1 = Object.freeze(['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0', '1.7.0', '1.8.0', '1.9.0', '1.10.0', '1.11.0', '1.12.0', HOST_API_GENERATION_1_13, PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1, PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1, PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1, PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1, PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1] as const);
/** The pre-negotiation bootstrap carries no methods and retains its base shape. */
export const PLUGIN_UI_HOST_API_BASE_VERSION_V1 = PLUGIN_UI_HOST_API_VERSIONS_V1[0];
export const PLUGIN_UI_HOST_API_VERSION_V1 = PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1;

/** The default compatibility request is derived from the one semantic version. */
export const PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1 = `^${PLUGIN_UI_HOST_API_VERSION_V1}` as const;
export const PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1 = `^${HOST_API_GENERATION_1_13}` as const;
export const PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1 = `${PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1} || ${HOST_API_GENERATION_1_13}` as const;
export const PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1 = `${PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1} || ${HOST_API_GENERATION_1_13}` as const;
export const PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1 = `${PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1} || ${HOST_API_GENERATION_1_13}` as const;
/** A file's own page: its head, and Copy for a picture where the App can. */
export const PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1 = `${PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1} || ${PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1} || ${HOST_API_GENERATION_1_13}` as const;
export const PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1 = `${PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1} || ${HOST_API_GENERATION_1_13}` as const;

/**
 * The sole producer-backed host-method vocabulary (SDK-EU-28).
 *
 * Every method names its first semantic API generation here. Declarations,
 * wire schemas and transport projections derive from this one vocabulary;
 * adding a method must explicitly choose its generation.
 */
const QUESTION_PAGE_PROPOSAL_METHOD = 'proposeAnswer' as const;

const HOST_METHOD_INTRODUCTION_VERSION = Object.freeze({
  presentActionFailure: '1.1.0',
  context: '1.0.0',
  publishCurrentUiContext: '1.0.0',
  watchCurrentUiAction: '1.5.0',
  watchContext: '1.0.0',
  executeAction: '1.0.0',
  actionControl: '1.1.0',
  downloadFile: '1.0.0',
  admitAction: '1.0.0',
  readResource: '1.0.0',
  statOpenableContent: '1.0.0',
  readOpenableContent: '1.0.0',
  saveOpenableContent: '1.12.0',
  attachOpenableContentToSession: HOST_API_GENERATION_1_13,
  watchOpenableContent: '1.12.0',
  watchResource: '1.0.0',
  openSurface: '1.0.0',
  openResource: '1.1.0',
  openManagedMachineConfiguration: '1.1.0',
  openDeployment: '1.1.0',
  openConnectedAccounts: '1.0.0',
  pickWorkspaceFile: '1.3.0',
  replacePageLocation: '1.0.0',
  setPageNavigation: '1.1.0',
  setUnsavedChanges: '1.0.0',
  setHead: PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1,
  onHeadPress: PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1,
  deviceState: '1.2.0',
  notify: '1.0.0',
  confirm: '1.0.0',
  diagnostic: '1.0.0',
  readClipboard: '1.0.0',
  writeClipboard: '1.0.0',
  writeClipboardImage: PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1,
  openExternalLink: '1.0.0',
  selectActionInput: '1.0.0',
  openNewSession: '1.0.0',
  openSideChat: '1.5.0',
  openExpressionPicker: '1.6.0',
  resolveExpression: '1.6.0',
  suggestExpressions: '1.10.0',
  quickReactions: '1.11.0',
  [QUESTION_PAGE_PROPOSAL_METHOD]: HOST_API_GENERATION_1_13,
  browseMedia: '1.9.0',
  openPageMachinePicker: '1.9.0',
  pageBack: '1.9.0',
  mutateDiscussionReaction: '1.8.0',
  openAutomationEvent: '1.0.0',
  openAssignmentStart: PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1,
  settleEphemeralInput: '1.0.0',
  activeComposer: '1.0.0',
  readComposer: '1.0.0',
  readDiscussionComposer: '1.0.0',
  watchComposer: '1.0.0',
  applyComposer: '1.0.0',
  focusComposer: '1.0.0',
  setComposerDecorations: '1.0.0',
  acquireComposerInputLock: '1.0.0',
  pickComposerMedia: '1.0.0',
  inspectComposerContent: '1.0.0',
  releaseComposerContent: '1.0.0',
  readSession: '1.0.0',
  readMachineDisplayName: '1.0.0',
  revealSessionInput: '1.0.0',
  readStoredImage: '1.0.0',
  watchSession: '1.0.0',
  watchLiveStream: '1.0.0',
  watchPresence: '1.4.0',
  respondToSessionPermission: '1.0.0',
  readEntityDragItem: '1.0.0',
  updateEntityDragDrop: '1.0.0',
  watchEntityDragDrop: '1.0.0',
  widgetArea: '1.0.0',
} as const satisfies Record<string, (typeof PLUGIN_UI_HOST_API_VERSIONS_V1)[number]>);
export const PLUGIN_UI_HOST_METHODS_V1 = Object.freeze(
  Object.keys(HOST_METHOD_INTRODUCTION_VERSION) as (keyof typeof HOST_METHOD_INTRODUCTION_VERSION)[],
);
/** Methods an installed surface may expose through the public SDK interface. */
export const PLUGIN_UI_INSTALLED_HOST_METHODS_V1 = Object.freeze(
  PLUGIN_UI_HOST_METHODS_V1.filter(method => method !== QUESTION_PAGE_PROPOSAL_METHOD),
);

/** Browser-safe projection of the sole method/version definition. */
export function isPluginUiHostMethodSupportedInVersionV1(method: keyof typeof HOST_METHOD_INTRODUCTION_VERSION, version: string): boolean {
  const supportedIndex = PLUGIN_UI_HOST_API_VERSIONS_V1.findIndex(candidate => candidate === version);
  return supportedIndex >= PLUGIN_UI_HOST_API_VERSIONS_V1.indexOf(HOST_METHOD_INTRODUCTION_VERSION[method]);
}

export const PLUGIN_UI_HOST_API_WIRE_VERSION_V1 = 1 as const;

/** The host-owned ceiling for a page embedded in one question. */
export const PLUGIN_UI_QUESTION_PAGE_HOST_METHODS_V1 = Object.freeze([
  'context',
  'watchContext',
  QUESTION_PAGE_PROPOSAL_METHOD,
] as const satisfies readonly (keyof typeof HOST_METHOD_INTRODUCTION_VERSION)[]);
