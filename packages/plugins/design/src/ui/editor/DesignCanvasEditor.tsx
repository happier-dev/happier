import type { CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
/**
 * The Design canvas editor: one component for the Studio page and the Session Details pane (plan U3, Labs 1 & 2).
 *
 * Studio (`chrome: 'studio'`, the ★ default): header band, a fixed resizable left rail (Layers | Comments, Pages over
 * Layers), the canvas with the floating tool pill, and a strictly contextual right rail (Tokens | Style | Code). Either
 * rail unpins into one floating panel and pins back; ⌘. hides every piece of chrome but the canvas and the pill.
 * Details (`chrome: 'details'`): the same editor with its rails collapsed behind quiet Layers / Inspector toggles and a
 * compact header with Expand to Studio. Nothing reloads between the two: the document, selection and zoom are one.
 *
 * The canvas runs outside React. Frames draw through `attachDesignFrameRenderer` (one shadow root each), gestures write
 * the canvas store, and the selection box, AgentCursor and readouts paint from that store, so a pointer move costs no
 * React commit and no server call. Edits reach the Work once per gesture as `DesignLayerEditV1` batches; a token control
 * paints its in-gesture value on the frames' roots the same way and writes `tokens/set` once, when the gesture ends.
 * Play turns the Studio canvas into a read-only flow preview: a press on an element with `data-design-target="<frameId>"`
 * opens that frame, Back returns to the previous one, and Stop or Escape hands back Select.
 */
import { DESIGN_BUILT_CSS, DesignBuiltPage } from '../built/DesignBuiltPage.js';
import { DesignBuiltSwitch } from '../built/DesignBuiltSwitch.js';
import type { DesignBuiltControls } from '../built/designBuiltView.js';
import type { PluginUiOpenResourceAnchorV1 } from '@happier-dev/plugin-sdk/protocol';
import { hostControlAnchor } from '../hostControlAnchor.js';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { DESIGN_WORK_CONTEXT_KIND, type DesignMarkupImage } from '../designWorkIntents.js';
import type { DesignHandoff, DesignMarkupApprovalObservation } from '../designMessages.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiContextEnrichmentV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { FloatingWindowResizeEdges, useFloatingWindowPointerGesture, usePublishCurrentUiContext, type FloatingWindowResizeEdge } from '@happier-dev/plugin-ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import type { DesignRepoSaveBasis } from '../../actions/designRepoContracts.js';
import { designLayerLockFor, designLayerLockHolder } from '../../artifacts/designWorkV1.js';
import type {
  DesignLayerEditV1,
  DesignLayerTreeV1,
  DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { serializeDesignMarkup } from '../../artifacts/designCode.js';
import {
  DESIGN_LAYER_CLIPBOARD_TYPE, canUseDesignLayerAsMask, designInsertionParent, designLayerMask, designLayerNeighbour, designShapeLayer,
  duplicateDesignLayers, isDesignEditableEvent, moveDesignLayer, readDesignLayerClipboard, releaseDesignLayerMask, replaceDesignMaskSource, selectedDesignSubtrees,
  useDesignLayerAsMask, type DesignLayerInsertTarget,
  type DesignLayerMove, type DesignShapeKind,
  designArrangeEdits, designHiddenEdits, designLayerOrderEdits, designLockEdits, designNudgeEdits, groupDesignLayers,
  positionEdits, ungroupDesignLayers, type DesignLayerDisplacement, type DesignMeasuredLayer,
} from './designLayerCommands.js';
import { DesignAutoLayoutPad, type DesignArrange } from './designArrangeControls.js';
import { useDesignLayerDrag, type LayerDragHandlers } from './useDesignLayerDrag.js';
import {
  DesignLayerBrandLock, DesignLayerFramingSections, DesignLayerLockPill, DesignMultiSelectionArrange, DesignMultiSelectionStyle, DesignTextAlignment, designInspectorLock, displayedDesignTextStyle, designSelectionLock, isDesignTypographyLayer, supportsDesignTextAlignment,
} from './designInspectorLayout.js';
import type { DesignImageBackgroundRemoval } from './designImageSection.js';
import { DESIGN_LAYOUT_CSS } from './designLayoutCss.js';
import {
  attachDesignCanvasGestures,
  type DesignCanvasCommit,
} from '../../render/designCanvasGestures.js';
import { DESIGN_FILL_GRADIENT_PROPERTIES, DESIGN_GRADIENT_PROPERTIES, designMaskGradientCss, paintDesignGradientHandles,
  DESIGN_GRADIENT_VECTOR_ATTRIBUTE, parseDesignGradient, placeAuthoredDesignGradient, type DesignGradientTarget } from '../../render/designGradients.js';
import {
  bindWorldTransform,
  clampDesignZoom,
  createDesignCanvasStore,
  designZoomText,
  DESIGN_ZOOM_STEP,
  type DesignCanvasStore,
  type DesignCanvasTool,
} from '../../render/designCanvasStore.js';
import {
  attachDesignFrameRenderer,
  DESIGN_LAYER_ATTRIBUTE,
  type DesignFontFace, type DesignRenderInput,
  type DesignFrameRenderer,
} from '../../render/renderDesignFrame.js';
import { inlineDesignCascade } from '../../artifacts/designCode.js';
import {
  DESIGN_RASTER_MIME_TYPES,
  type DesignMediaSourceIntakeItem,
  type DesignSvgImportMode,
} from '../../artifacts/designMediaImport.js';
import { rasterizeMountedDesignFrame } from '../../render/mountedDesignRender.js';
import type { DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import { projectDesignSceneTokenModes, resolveDesignFrameModeId, resolveDesignRenderScene, resolveDesignSceneTokens } from '../../render/resolveDesignRenderScene.js';
import { DesignWorkHistory, designHistoryPage, retainedDesignFrameMode, type DesignHistoryActions, type DesignHistorySelection } from './DesignWorkHistory.js';
import { DesignFramePreview, designPreviewViewport } from '../designPanelCard.js';
import { designBuildPictureFailureText, errorMessage } from '../designMessages.js';
import { DesignForm } from '../DesignForm.js';
import { DesignAssetImportPicker, type DesignAssetImportExecuteAction, type DesignAssetImportItem, type DesignAssetImportSelection, type OpenDesignAssetPack } from '../DesignAssetImportPicker.js';
import { createDesignMarkupDrafts, EMPTY_DESIGN_MARKUP_DRAFT, designFeedbackDraftTarget, designPanelMarkupScene, designProposalAskSubmissionKey, designProposalAskText, readDesignProposalAskDrafts, writeDesignProposalAskDraft, type DesignDraftDevice, type DesignProposalAskDrafts, type DesignProposalAskSubmission } from './designMarkupDrafts.js';
import type { ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { captureDesignMarkup, type SavedMarkupScene } from './designMarkupHandoff.js';
import { DesignMenu, DesignOverflowMenu } from './DesignMenu.js';
import { DesignLayerRowMenu, type DesignLayerRowActions } from './DesignLayerRowMenu.js';
import { designLibrarySelection } from './designLibraryPlacements.js';
import { designBlockParameterKey } from '../../artifacts/designBlocks.js';
import { DESIGN_LIBRARY_CSS, DesignLibraryBlockParameters, DesignLibraryBlockSection, DesignLibraryUpdates, DesignSaveToLibrary, type DesignLibraryControls, type DesignLibraryInsertItem, type DesignLibraryParameterFocus } from './DesignLibrary.js';
import { DesignColorWell, DesignTokenPicker, swatchOf, tokenOf } from './designColorControls.js';
import { Field } from './designField.js';
import { paintDesignLayerPreview, restoreDesignLayerPreview, type DesignLayerPreviewOriginals } from '../../render/designLayerPreview.js';
import { designParentAxes, designRotationOf, type DesignParentAxes } from '../../render/designGestureGeometry.js';
import { DesignEffectsSection, DESIGN_EFFECTS_CSS } from './designEffectsSection.js';
import { designEffectStyleProperties, designProgressiveBlurOf, designRotationPatch } from './designEffects.js';
import { DesignFillRow } from './designFillEditor.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from './designEditorCss.js';
import { DesignCheckoutFile, DesignCheckoutIdentity, DesignCheckoutStatus, designCheckoutLine, type DesignCheckoutChrome } from './DesignCheckoutChrome.js';
import { DESIGN_FORMATS_POPOVER_WIDTH, DESIGN_WORK_CONTROLS_CSS, DesignFrameBar, DesignImproveSheet, DesignPanelStartSheet, DesignViewportsPage, designSocialViewports, useDesignPanelEngines, type DesignImproveSetup, type DesignWorkPanel } from './DesignWorkControls.js';
import { DesignWorkSheet, DesignWorkTitle, type DesignWorkPlacement } from './DesignWorkTitle.js';
import { DesignFontControlsProvider, DesignFontFamilyField } from './DesignFontPicker.js';
import { useDesignRowWindow } from './designRowWindow.js';
import { DesignFill, type DesignFillControls } from './DesignFill.js';
import { DESIGN_INSERT_CSS, DesignInsertPanel, DesignQuickInsert, type DesignInsertCategory, type DesignInsertCommands, type DesignInsertReplace, type DesignInsertSources, designInsertDockWidth, designReplaceCategories } from './DesignInsertPanel.js';
import { DesignParameterAuthoring } from './DesignParameterAuthoring.js';
import { Segmented } from './designEffectControls.js';
import {
  DESIGN_EDITOR_PARTS_CSS,
  DesignLevelBar,
  DesignMarkupBar,
  DesignMarkupLayer,
  DesignPencilPill,
  DEFAULT_DESIGN_MARKUP_STYLE,
  DesignOtherStylesSection,
  DesignSelectionColorsSection,
  DesignSheet,
  DesignTokensBody,
  DesignTouchPill,
  DesignTouchQuickBar,
  DesignTouchTopBar,
  useDesignSheetOpener,
  isColor,
  type DesignMarkupStroke,
  type DesignMarkupStrokeStyle,
  type DesignTouchSheet,
  type WriteDesignTokens,
} from './designEditorParts.js';
import {
  DESIGN_COLLABORATION_CSS,
  DesignCommentPopover,
  DesignCommentsList,
  DesignDiscussionDemand,
  DesignPresenceStack,
  type DesignCommentExpressionHost,
  type DesignCommentInput,
  type DesignCommentSubmissionResult,
  DesignProposalReview,
  type DesignCommentModeration,
  type DesignCommentThread,
  type DesignPresenceViewer,
  type DesignProposalReviewItem,
  type ReadDesignTellAgentName,
} from './designCollaboration.js';
import {
  designFrameForLevel,
  designLevelNav,
  designStepScreen,
} from './designNavigation.js';
import { DesignIcon, designIconMarkup, type DesignIconName } from './designIcons.js';
import { useDesignPointerDrag } from './useDesignPointerDrag.js';
import {
  designFramePlacements,
  frameIdsUnder,
  designViewports,
  designLayerFacts,
  designLayerName,
  designLayerPath,
  designLayerRows,
  designOtherStyles,
  designPages,
  designSelectionColors,
  designAddViewportSlots,
  designColorLabel,
  designDefaultModeId,
  designNextViewport,
  type DesignStylesOf,
  designTokenLabel,
  type DesignFramePlacement,
  type DesignLayerGlyph,
} from './designWorkProjection.js';
import { designClearCamera, designFitCamera, designPinPoint, designPlayCamera, isPhoneDesignViewport, preferDesignViewport, type DesignCanvasInsets } from './designCanvasFit.js';
import { DESIGN_ACTION_IDS, designActionName } from '../../actions/designActionIds.js';
import { DESIGN_EXPORT_CSS, DesignCodeSection, DesignExport, DesignExportMenu, type DesignEditorExportFormat, type DesignRenderExports } from './DesignExport.js';
import { say, sayCount } from '../designText.js';

import type { DesignImprovementRoundIdentity } from '../designDisplayedRevision.js';

export type DesignEditorChrome = 'studio' | 'details' | 'touch';
export type DesignEditorPerson = Readonly<{
  id: string;
  initials: string;
  color: string;
}>;
/** Where the agent is acting (a layer of a frame), and the name on its plate. */
export type DesignEditorAgent = Readonly<{
  frameId: string;
  layerId: string;
  name: string;
  activity: string;
}>;

export type DesignChipAnchor = Readonly<{ x: number; y: number; width: number; height: number }>;

export type DesignCanvasEditorProps = Readonly<{
  work: DesignWorkV1;
  repoTokenModes?: readonly DesignTokenModeV1[];
  title: string;
  onDuplicate?(): Promise<void>;
  /** Rename the Work and link it to a Project from the Studio title; absent when the viewer cannot edit. */
  place?: DesignWorkPlacement;
  fontActions?: Pick<Parameters<typeof DesignFontControlsProvider>[0], 'add' | 'readSystemFonts'>;
  keepImproving?: Readonly<{
    initialFrameId?: string;
    setup(frameId: string): DesignImproveSetup;
    listEngines: DesignWorkPanel['listEngines'];
    watchReconnect: DesignWorkPanel['watchReconnect'];
  }>;
  chrome: DesignEditorChrome;
  currentUiContext?: Readonly<{
    hostApi: Pick<PluginUiHostApi, 'publishCurrentUiContext'>;
    recordId: string;
    workRef: JsonValue;
    projectKey?: string;
    round?: DesignImprovementRoundIdentity;
    editBasis?: Readonly<Record<string, JsonValue>>;
    /** The agent's last edit here, for the Undo its Side Chat offers. */
    agentEdit?: PluginUiContextEnrichmentV1['agentEdit'];
    proposalBasis?: Pick<CanvasNodeRefV1, 'ref' | 'baseRevision'>;
    proposalTarget?: CanvasNodeRefV1;
    proposalParent?: DesignProposalReviewItem['ref'];
    proposalGuidance?: string;
  }>;
  onEditWithAgent?: (context: Readonly<{
    frameId: string | null;
    expectedFrameRevision?: number;
    viewportId: string | null;
    modeId: string | null;
    selection: readonly string[];
  }>) => void;
  onRefine?: () => Promise<void>;
  people?: readonly DesignEditorPerson[];
  agent?: DesignEditorAgent | null;
  /** Device-local preferences (rail widths, pin state, focus); absent in tests and previews. */
  preferences?: Storage | null;
  resolveAsset?: (assetId: string) => string | null;
  useLinkedPhotoHotlinks?: boolean;
  fonts?: readonly DesignFontFace[];
  initialSelection?: Readonly<{ frameId: string; layerId: string }> | null;
  /** The scene node whose frames the canvas shows (a page, a screen, a variant); defaults to the first page. */
  focusNodeId?: string;
  /** Details on a generated result: draw the level bar from the result's structure. */
  showLevels?: boolean;
  initialTool?: DesignCanvasTool;
  /** The result's Implement for the variant in view (Details footer); absent outside a Session result. */
  onImplement?: (frameId: string) => Promise<void>;
  onRegenerate?: () => void;
  /** Select parts of this result's designs for a Mix, as on its card. */
  onSelectParts?: () => void;
  initialFeedback?: Readonly<{ frameId: string; layerId: string; audience: 'agent' | 'discussion' }>;
  /** Markup drawn on the design, in design pixels, with the person's note. */
  markupDraftDevice?: DesignDraftDevice;
  panelMarkupFrameId?: string;
  onSettleMarkupApproval?: (approval: NonNullable<DesignHandoff['approvalPending']>, signal: AbortSignal,
    sendSession?: ActionSessionAddressV1) => Promise<DesignMarkupApprovalObservation>;
  onMarkupApprovalOutcome?: (message: string) => void;
  onSendMarkup?: (strokes: readonly DesignMarkupStroke[], note: string,
    capture: (scene: SavedMarkupScene) => Promise<DesignMarkupImage>) => Promise<DesignHandoff>;
  history?: DesignHistoryActions;
  /** Write a mode's tokens (`tokens/set`); token values are editable only when present. */
  onSetTokens?: WriteDesignTokens;
  /** The app's appearance: the work opens in its matching mode when it has one. */
  appearance?: 'light' | 'dark';
  /**
   * Make a frame on a page; `null` when the work has no page yet (the owner makes the page first). `layerTree` seeds
   * the new frame's layers (a Text press on an empty page). Resolves with the new frame once the Work shows it.
   */
  onCreateFrame?: (pageId: string | null, layerTree?: DesignLayerTreeV1) => void | Promise<string | undefined>;
  /** Draw a linked frame at one more viewport. */
  onAddViewport?: (viewport: DesignWorkV1['viewports'][number]) => void;
  /** Add a page; resolves with the new page once the Work shows it, so the editor opens it. */
  onCreatePage?: () => void | Promise<string | undefined>;
  /** Resolve a comment thread (its Discussion closes). */
  onResolveThread?: (threadId: string) => Promise<boolean>;
  /** Hide, show or delete one guest comment on the Work's preview link. */
  onModerateComment?: (thread: DesignCommentThread, messageId: string, change: DesignCommentModeration) => void;
  onBack?: () => void;
  /** What Back leaves, for assistive tech and the tooltip: “Close feedback” on a Panel card. */
  backLabel?: string;
  /**
   * The Machine this plugin runs on, from a host that lets Studio draw its chip (`context().page.machine`); `open`
   * asks the host to open its Machine picker at the chip's rect (desktop) or as a sheet (phone).
   */
  pageMachine?: Readonly<{ label: string; note?: string; open(anchor?: DesignChipAnchor): void }>;
  /** Room the header keeps at its trailing end for a control the host places over it (`context().page.headerEndInsetPx`). */
  headerEndInsetPx?: number;
  /** People in the room, from the pushed presence snapshot (`watchPresence`); never polled. */
  presence?: readonly DesignPresenceViewer[];
  /** Open comment threads on this work, each anchored to a layer of a frame. */
  comments?: readonly DesignCommentThread[];
  /** Shared expression/pack/GIF resolution and picker host for rich comments. */
  expressionHost?: DesignCommentExpressionHost;
  readCommentTarget?: (target: Readonly<{ frameId: string; nodeId: string }>) => CanvasNodeRefV1;
  /** Post a comment on a layer (a new thread, or a reply when `parent` is set). */
  onComment?: (target: Readonly<{ frameId: string; nodeId: string }>, draft: DesignCommentInput, parent: unknown, itemEncryptionMode: 'plain' | 'e2ee' | undefined, linkReplyTo: string | undefined, localId: string, commentTarget?: CanvasNodeRefV1) => Promise<DesignCommentSubmissionResult | undefined>;
  commentDraftDevice?: DesignDraftDevice;
  commentItemEncryptionMode?: 'plain' | 'e2ee';
  commentAccountEncryptionMode?: 'plain' | 'e2ee';
  /** Tell the agent: the note, or the open thread, goes to a Session and never to the Discussion. */
  onRefineNote?: (thread: DesignCommentThread) => void;
  onAskAgent?: (target: Readonly<{ frameId: string; nodeId: string }>, draft: DesignCommentInput, parent: unknown) => Promise<DesignCommentSubmissionResult | undefined>;
  onAskLinkReviewAgent?: DesignCanvasEditorProps['onAskAgent'];
  /** Telling the agent reaches the Session this design is open in, rather than a draft in a new one. */
  tellsThisSession?: boolean;
  readTellAgentName?: ReadDesignTellAgentName | undefined;
  /** Agent edit proposals waiting for a person. */
  proposals?: readonly DesignProposalReviewItem[];
  initialProposalId?: string;
  /** The proposal that answers an Ask on `from`. A person reviewing `from` moves on to it once, when it arrives. */
  continuedProposal?: Readonly<{ from: string; to: string }>;
  onReviewProposalChange?: (ref: DesignProposalReviewItem['ref'] | undefined) => void;
  onDecideProposal?: (proposal: DesignProposalReviewItem, decision: 'accept' | 'decline') => void;
  pendingAskFor?: (proposalId: string) => DesignCommentSubmissionResult['handoff'];
  onAskForAnotherChange?: (proposal: DesignProposalReviewItem, text: string, resumed?: DesignProposalAskSubmission) => Promise<DesignCommentSubmissionResult | undefined>;
  onRefineLatest?: (proposal: DesignProposalReviewItem) => Promise<boolean>;
  /** The viewer can edit this work (accepts proposals); viewers comment and ask agents only. */
  canEdit?: boolean;
  readOnlyFrameIds?: ReadonlySet<string>;
  /** A frozen public preview: read-only, outside the live room (no presence, no comments). */
  frozenPreview?: Readonly<{ revision: number }> | null;
  /** Repository Works use Git review and do not have a live Work room. */
  collaboration?: false;
  notice?: ReactNode;
  /** A full-page review occupies the editor body beneath its top bar. */
  mainPage?: ReactNode;
  /** One gesture's edits to one frame, as a single batch for `design.layers.edit`. */
  onEdit: (frameId: string, operations: DesignLayerEditV1[], options?: DesignEditOptions) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void | Promise<void>;
  onRedo?: () => void | Promise<void>;
  onEditError?: (message: string) => void;
  /** Says over the page what just happened. */
  onNotice?: (message: string) => void;
  readReplaceBasis?: (frameId: string, layerId: string) => DesignLayerInsertTarget['replaceBasis'];
  onInsertImage?: (file: File, target: DesignLayerInsertTarget, onReopened?: () => void) => Promise<DesignImageInsertResult>;
  onInsertPictureFrames?: (files: readonly File[], parentId: string) => Promise<void>;
  /** What the Insert panel browses beyond the Work itself. */
  insertSources?: DesignInsertSources;
  importAssets?: Readonly<{
    signal: AbortSignal;
    executeAction: DesignAssetImportExecuteAction;
    onOpenPack?: OpenDesignAssetPack;
    onImport(items: DesignAssetImportSelection['items'], target: DesignLayerInsertTarget, onPlaced: () => void,
      keepRetry: (retry: () => Promise<void>) => void): Promise<readonly string[] | undefined>;
  }>;
  onImportRepoFolder?: (path: string, svgMode: DesignSvgImportMode, onImported: (dropped: readonly string[]) => void) => Promise<void>;
  chooseRepoFolderImport?: (signal: AbortSignal) => Promise<DesignCanvasEditorProps['onImportRepoFolder']>;
  hasRepoFolderCheckout?: (signal: AbortSignal) => Promise<boolean>;
  onInsertMediaSource?: (
    item: DesignMediaSourceIntakeItem,
    target?: DesignLayerInsertTarget,
    workAssetId?: string,
  ) => Promise<DesignImageInsertResult>;
  removeBackground?: Readonly<{
    state?: Readonly<{ frameId: string; nodeId: string }
      & Pick<DesignImageBackgroundRemoval, 'busy' | 'progressLabel' | 'transfer' | 'error' | 'machineOffline'>> | null;
    onStart: (frameId: string, nodeId: string) => void;
    onChooseMachine?: (frameId: string, nodeId: string) => void;
    onCancel?: () => void;
    restore?: Readonly<{ frameId: string; nodeId: string; run: () => void }>;
  }>;
  onPresentedFrames?: (placements: readonly DesignFramePlacement[], modeForFrame: (savedModeId?: string) => string | undefined) => void;
  /** How this Work can be shared: one choice shares at once; several open the Share menu. */
  share?: readonly DesignShareChoice[];
  onCommitCheckout?: () => void;
  /** A repo-backed Work's checkout: its folder beside the title, its save state and Commit… in the band (phone: a strip). */
  checkout?: DesignCheckoutChrome;
  checkoutRefresh?: Readonly<{ pending: boolean; onRefresh(): void }>;
  onImportFigma?: (file: File) => void;
  /** Library updates for placed blocks and Save to library; absent where blocks cannot be written (a checkout, a viewer). */
  library?: DesignLibraryControls;
  /** The selection's code and Work tokens are read through the Design Export Actions. */
  presentExportFailure?: (error: unknown) => Promise<string | undefined>;
  readCode: (frameId: string, format: DesignEditorExportFormat, modeId?: string, viewportId?: string, nodeId?: string) => Promise<string>;
  rasterMedia?: Pick<Parameters<typeof rasterizeMountedDesignFrame>[1], 'assets' | 'fontFaces'>;
  exportRevision?: number | DesignRepoSaveBasis;
  renderExports?: DesignRenderExports;
  copyText?: (text: string) => Promise<void>;
  /** Fill a parameterised Work (Fill | Design): its media and Create through `template/apply`; absent where it cannot create. */
  fill?: DesignFillControls;
  /** What was built of this design, beside it (Design | Built 3); absent where there is nothing and none can be made. */
  built?: DesignBuiltControls;
  /** The built version a link opens. */
  initialBuilt?: number;
  /** The side that is on another page, as a repository Design and its saved builds are: a press goes there. */
  elsewhere?: Readonly<{ design?: () => void; built?: (number?: number, viewId?: string) => void }>;
  /** The size it opens at. */
  initialBuiltView?: string;
  initialBuiltFrame?: string;
  /** True while the host shell has a docked Side Chat column beside the Design page (folds Inspector to icon strip). */
  sideChatDocked?: boolean;
}>;

/** `allowLocked`: the person confirmed changing a Brand lock (the Action asks before it writes). */
export type DesignEditOptions = Readonly<{
  allowLocked?: boolean;
  /** Somebody else changed this text while it was typed in. */
  textChangedMeanwhile?: boolean;
}>;
export type DesignImageInsertResult = readonly string[] | Readonly<{ review: DesignAssetImportItem }> | undefined;

/** One way to share the Work (the live Work, a frozen preview), chosen from the Share menu. */
export type DesignShareChoice = Readonly<{
  id: string;
  label: string;
  description: string;
  icon: DesignIconName;
  /** `anchor`: the band's Share control, so the host's Share sheet hangs from it on wide layouts. */
  onSelect: (anchor?: PluginUiOpenResourceAnchorV1) => void;
}>;

/** What the canvas offers the editor's commands (keyboard zoom, the level bar's Fit, a Text press's inline edit). */
type CanvasCommands = {
  zoomBy: (factor: number) => void;
  fit: () => void;
  actualSize: () => void;
  editText: (frameId: string, layerId: string) => void;
  focusGradient: (frameId: string, layerId: string, kind: 'mask' | 'progressive') => void;
  /** The active frame's layers as drawn: their boxes in design pixels and the position styles a move rewrites. */
  measure: (layerIds: readonly string[], space?: 'canvas' | 'parent' | 'mask') => readonly DesignMeasuredLayer[];
  measureMove: (frameId: string, layerId: string, parentId: string | null) => DesignLayerDisplacement | undefined;
};
const NO_COMMANDS: CanvasCommands = {
  zoomBy: () => undefined, fit: () => undefined, actualSize: () => undefined, editText: () => undefined,
  focusGradient: () => undefined, measure: () => [], measureMove: () => undefined,
};

function parentAngle(axes: DesignParentAxes | undefined) {
  return axes ? Math.atan2(axes.c, axes.a) * 180 / Math.PI : 0;
}

/** 100%: exactly one design pixel per screen pixel, about the canvas centre (a factor of the current zoom drifts). */
function zoomToActualSize(store: DesignCanvasStore, box: Readonly<{ width: number; height: number }> | undefined) {
  const { x, y, zoom } = store.camera();
  const cx = (box?.width ?? 0) / 2;
  const cy = (box?.height ?? 0) / 2;
  store.setCamera({ x: Math.round(cx - (cx - x) / zoom), y: Math.round(cy - (cy - y) / zoom), zoom: 1 });
}

type CanvasInsert = Readonly<{ shape: (kind: DesignShapeKind) => void; toggle: () => void }>;
const NO_INSERT_SOURCES: DesignInsertSources = {};
/** Selection commands from the keyboard, Layers menu or align bar each write one `layers/edit` batch. */
type DesignLayerCommand = Readonly<
  | { kind: 'arrange'; arrange: DesignArrange }
  | { kind: 'group' | 'ungroup' | 'lock' | 'hide' }
  | { kind: 'order'; direction: -1 | 1 }
  | { kind: 'mask' }
  | { kind: 'nudge'; dx: number; dy: number }
>;
/** Arrow keys nudge by one design pixel, or ten with Shift. */
const NUDGES: Readonly<Record<string, readonly [number, number]>> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
/** A press on the canvas with a tool it does not own; `hit` is the frame under it, in that frame's design pixels. */
type DesignFeedbackAnchor = Readonly<{ frameId: string; nodeId: string; placementKey?: string }>;

type CanvasPress = Readonly<{
  tool: string;
  frameId: string | null;
  layerId: string | null;
  at?: { x: number; y: number };
  placementKey?: string;
  hit?: Readonly<{ frameId: string; x: number; y: number }> | null;
}>;

/** A new text layer at a point of its frame (design pixels): one paragraph, absolutely placed, ready to type into. */
function designTextLayer(at: Readonly<{ x: number; y: number }>): { layerId: string; layerTree: DesignLayerTreeV1 } {
  const layerId = globalThis.crypto.randomUUID();
  const textId = globalThis.crypto.randomUUID();
  return {
    layerId,
    layerTree: {
      roots: [layerId],
      nodes: {
        [layerId]: {
          kind: 'element', namespace: 'html', tag: 'p', children: [textId], attributes: {},
          styles: {
            position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px`, margin: '0',
            'font-size': '24px', 'line-height': '1.3', 'font-weight': '500', color: '#1C1C1E', 'white-space': 'pre',
          },
        },
        [textId]: { kind: 'text', text: say('plugins.design.ui.text', 'Text') },
      },
    },
  };
}
/** Where a Text press lands when it misses every frame. */
const TEXT_INSET = { x: 40, y: 40 } as const;

const RAIL = { left: 248, right: 284, min: 200, max: 400 } as const;
/**
 * The canvas tool pill at rest (`.dce-tools`: the tools, Insert, the divider and the zoom control, about 408 px) with its
 * 16 px margin on each side: the canvas never gets narrower, so the pill never runs under a rail.
 */
const CANVAS_TOOLS_PX = 440;
const subscribeWindowWidth = (listener: () => void) => {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
};
const TOOLS: ReadonlyArray<
  readonly [DesignCanvasTool, DesignIconName, string, string]
> = [
  ['select', 'select', say('plugins.design.ui.select', 'Select'), 'V'],
  ['hand', 'hand', say('plugins.design.ui.hand', 'Hand'), 'H'],
  ['frame', 'frame', say('plugins.design.ui.frame', 'Frame'), 'F'],
  ['text', 'text', say('plugins.design.ui.text', 'Text'), 'T'],
  ['draw', 'draw', say('plugins.design.text.draw', 'Draw'), 'P'],
  ['comment', 'comment', say('plugins.design.ui.comment', 'Comment'), 'C'],
];
const DETAILS_TOOLS = new Set<DesignCanvasTool>([
  'select',
  'frame',
  'text',
  'comment',
  'draw',
]);
const VIEWER_TOOLS = new Set<DesignCanvasTool>(['select', 'hand', 'comment']);
/** Where a drawing reaches an agent, a design a person can't edit is still theirs to draw on, as on a phone. */
const VIEWER_DRAWING_TOOLS = new Set<DesignCanvasTool>([...VIEWER_TOOLS, 'draw']);
/** A frozen preview is looked at, never changed: select to inspect, hand to move around. */
const FROZEN_TOOLS = new Set<DesignCanvasTool>(['select', 'hand']);
const REPO_TOOLS = new Set<DesignCanvasTool>(TOOLS.map(([tool]) => tool).filter(tool => tool !== 'comment' && tool !== 'draw'));
const NO_EDIT = () => undefined;
const SURFACES: ReadonlyArray<readonly ['fill' | 'design', string]> = [['fill', say('plugins.design.ui.fill', 'Fill')], ['design', say('plugin.design.name', 'Design')]];
const NO_COMMENTS: readonly DesignCommentThread[] = [];
const GLYPH_ICON: Readonly<Record<DesignLayerGlyph, DesignIconName>> = {
  frame: 'frame',
  text: 'text',
  autoV: 'autoV',
  autoH: 'autoH',
  component: 'component',
  image: 'image',
  vector: 'vector',
  box: 'box',
};
const ROW_HEIGHT = 28;

type Prefs = {
  left: number;
  right: number;
  leftPinned: boolean;
  rightPinned: boolean;
  focus: boolean;
  leftFloat: Rect;
  rightFloat: Rect;
};
type Rect = { x: number; y: number; width: number; height: number };
const DEFAULT_PREFS: Prefs = {
  left: RAIL.left,
  right: RAIL.right,
  leftPinned: true,
  rightPinned: true,
  focus: false,
  leftFloat: { x: 12, y: 12, width: 236, height: 404 },
  rightFloat: { x: -296, y: 12, width: 268, height: 468 },
};

function readPrefs(storage: Storage | null | undefined): Prefs {
  try {
    const raw = storage?.getItem('happier.design.editor.v1');
    return raw
      ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) }
      : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

function writePrefs(storage: Storage | null | undefined, prefs: Prefs) {
  try {
    storage?.setItem('happier.design.editor.v1', JSON.stringify(prefs));
  } catch {
    // Device preferences are a convenience: a blocked store keeps today's layout.
  }
}

function useStoreValue<T>(
  store: DesignCanvasStore,
  channel: Parameters<DesignCanvasStore['subscribe']>[0],
  read: () => T,
): T {
  return useSyncExternalStore(
    useCallback(
      (listener) => store.subscribe(channel, listener),
      [store, channel],
    ),
    read,
  );
}

/**
 * Whether the Studio window holds its left panel, the Inspector and the canvas tool pill side by side. Re-renders only
 * when the answer flips, not on every resized pixel.
 */
function useStudioRailsFit(leftPx: (windowWidth: number) => number, rightPx: number): boolean {
  return useSyncExternalStore(
    subscribeWindowWidth,
    () => window.innerWidth >= leftPx(window.innerWidth) + rightPx + CANVAS_TOOLS_PX,
  );
}

function findPreviewLayer(host: HTMLElement, layerId: string) {
  const escaped = layerId.replace(/["\\\u0000-\u001f\u007f]/gu, char => `\\${char.charCodeAt(0).toString(16)} `);
  return host.shadowRoot?.querySelector<HTMLElement | SVGElement>(`[data-sc-layer="${escaped}"]`);
}

/** The box around a mark, in the canvas units it was drawn in. */
function strokeBounds({ points }: DesignMarkupStroke) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function chooseFeedbackAudience(wantsAgent: boolean, canTell: boolean, canComment: boolean): 'agent' | 'discussion' {
  return canTell && (wantsAgent || !canComment) ? 'agent' : 'discussion';
}

// Effective styles (class rules + inline) per frame, through the cascade owner; recomputed when the Work changes.
function designFrameStyles(work: DesignWorkV1) {
  const cascades = new Map<string, ReadonlyMap<string, Readonly<Record<string, string>>>>();
  return (frameId: string): DesignStylesOf => {
    let cascade = cascades.get(frameId);
    if (!cascade) {
      const frame = work.frames[frameId];
      cascade = frame ? inlineDesignCascade(frame) : new Map();
      cascades.set(frameId, cascade);
    }
    const resolved = cascade;
    return (layerId, layer) => resolved.get(layerId) ?? layer.styles;
  };
}

export function DesignCanvasEditor(props: DesignCanvasEditorProps) {
  const { work, chrome } = props;
  // A frozen public preview is outside the live room and read-only: decided once here, consumed by every piece below.
  const live = !props.frozenPreview;
  const canEditWork = live && props.canEdit !== false;
  const collaboration = live && props.collaboration !== false;
  const { openLinkReview, counted = true, resolvedCounted = true } = useContext(DesignDiscussionDemand) ?? {};
  const showComments = live && (collaboration || Boolean(openLinkReview));
  const editorScope = useRef<HTMLDivElement>(null);
  const agent = live ? (props.agent ?? null) : null;
  const store = useMemo(() => {
    const created = createDesignCanvasStore({
      camera: { x: 48, y: 120, zoom: 0.28 },
      tool: props.initialTool,
    });
    // The first fit already sees the selection, so a phone can bring it into view.
    if (props.initialSelection) created.setSelection([props.initialSelection.layerId]);
    return created;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const tool = useStoreValue(store, 'tool', store.tool);
  const selection = useStoreValue(store, 'selection', store.selection);
  const [chosenPageId, setPageId] = useState(work.roots[0] ?? '');
  // A page that is gone (or a fresh work's first page) falls back to the work's first page.
  const pageId = work.nodes[chosenPageId] ? chosenPageId : (work.roots[0] ?? '');
  const pageForFrame = useCallback((frameId: string) => work.roots.find(page => frameIdsUnder(work, page).includes(frameId)), [work]);
  const canvasCommands = useRef<CanvasCommands>(NO_COMMANDS);
  const fittedCanvas = useRef<FittedCanvasView | null>(null);
  // Frame and Text presses: assigned once `select` exists below, read when a press arrives.
  const createFrame = useRef<() => void>(() => undefined);
  const addText = useRef<(hit: CanvasPress['hit']) => void>(() => undefined);
  const [strokeStyle, setStrokeStyle] = useState<DesignMarkupStrokeStyle>(DEFAULT_DESIGN_MARKUP_STYLE);
  const [modeOverride, setModeId] = useState<string | null>(null);
  const defaultModeId = designDefaultModeId(work, props.appearance);
  const modeForFrame = useCallback((savedModeId?: string) => resolveDesignFrameModeId(savedModeId, modeOverride, defaultModeId),
    [modeOverride, defaultModeId]);
  const [prefs, setPrefsState] = useState(() => readPrefs(props.preferences));
  const setPrefs = useCallback(
    (update: (prefs: Prefs) => Prefs) => {
      setPrefsState((current) => {
        const next = update(current);
        writePrefs(props.preferences, next);
        return next;
      });
    },
    [props.preferences],
  );
  const [leftTab, setLeftTab] = useState<'layers' | 'comments'>('layers');
  // Fill | Design: only on a Work that declares parameters, where the page can create from it (Studio and phone).
  const fillable = Boolean(props.fill && work.parameters?.length) && (chrome === 'studio' || chrome === 'touch');
  const built = chrome === 'studio' || chrome === 'touch' ? props.built : undefined;
  const [surface, setSurface] = useState<'fill' | 'design' | 'built'>(props.initialBuilt === undefined && !props.elsewhere?.design ? 'design' : 'built');
  const [chosenBuilt, setChosenBuilt] = useState<{ number: number; viewId?: string }>();
  const [deletingBuilt, setDeletingBuilt] = useState(false);
  const [builtList, setBuiltList] = useState(false);
  const showBuiltList = (open: boolean) => {
    setBuiltList(open);
    if (open) void built?.onListOpen?.();
  };
  const filling = fillable && surface === 'fill';
  const builtOpen = built !== undefined && surface === 'built';
  const openBuilt = chosenBuilt?.number ?? props.initialBuilt ?? built?.versions[0]?.number;
  // A link to a particular comparison stays there until the person picks or asks for another Built.
  const pinnedBuilt = !chosenBuilt && props.initialBuiltView !== undefined ? props.initialBuilt : undefined;
  useLayoutEffect(() => {
    if (builtOpen && !chosenBuilt && props.initialBuilt === undefined && openBuilt !== undefined) setChosenBuilt({ number: openBuilt });
  }, [builtOpen, chosenBuilt, props.initialBuilt, openBuilt]);
  const releaseBuiltLink = () => {
    if (pinnedBuilt !== undefined) setChosenBuilt({ number: pinnedBuilt, viewId: props.initialBuiltView });
  };
  const requestingBuilt = <Args extends unknown[],>(action: ((...args: Args) => Promise<void>) | undefined) =>
    action && ((...args: Args) => {
      releaseBuiltLink();
      return action(...args);
    });
  const [builtPictureTarget, setBuiltPictureTarget] = useState<Readonly<{ number: number; viewId: string }>>();
  const addsToOpenBuilt = builtOpen && openBuilt !== undefined;
  const canAddPictureFromList = addsToOpenBuilt ? builtPictureTarget?.number === openBuilt : built?.canAddCurrentPicture;
  const onAddPicture = built?.onAddPicture;
  const showBuilt = (number: number, viewId?: string) => {
    if (props.elsewhere?.built) { props.elsewhere.built(number, viewId); return; }
    setDeletingBuilt(false);
    if (number !== pinnedBuilt || viewId !== undefined) setChosenBuilt({ number, viewId });
    setSurface('built');
  };
  const saveBuiltPicture = onAddPicture && (async (file: File, target?: Parameters<typeof onAddPicture>[1]) => {
    const selection = target ?? currentBuildPictureTarget();
    releaseBuiltLink();
    const number = await onAddPicture(file, selection);
    const viewId = selection && ('number' in selection ? selection.viewId : selection.viewportId);
    showBuilt(number, viewId);
    return number;
  });
  const pickSurface = (next: 'fill' | 'design' | 'built') => {
    if (next === 'built' && props.elsewhere?.built) { props.elsewhere.built(openBuilt); return; }
    if (next === 'design' && props.elsewhere?.design) { props.elsewhere.design(); return; }
    // Fill has no canvas selection: nothing selected can be moved or deleted from behind the form.
    if (next !== 'design') store.setSelection([]);
    setSurface(next);
  };
  const surfaceSwitch = built ? <DesignBuiltSwitch surface={surface} surfaces={fillable ? SURFACES : SURFACES.slice(1)} onSurface={id => pickSurface(id as typeof surface)}
    versions={built.versions} number={openBuilt} onNumber={showBuilt} touch={chrome === 'touch'} listOpen={builtList} onListOpen={showBuiltList} onMenuOpen={built.onListOpen}
    {...(saveBuiltPicture && canAddPictureFromList ? { onAddPicture: (file: File) => {
      void saveBuiltPicture(file, addsToOpenBuilt ? builtPictureTarget : undefined)
        .catch(async error => props.onEditError?.(await designBuildPictureFailureText(error)));
    } } : {})}
    {...(built.onDelete && built.versions.some(({ number }) => number === openBuilt) ? { onDelete: () => setDeletingBuilt(true) } : {})} />
    : fillable ? <Segmented name={say('plugins.design.ui.fillOrDesign', 'Fill or Design')} value={surface === 'fill' ? 'fill' : 'design'} options={SURFACES} onPick={pickSurface} /> : null;
  const [inspectorTab, setInspectorTab] = useState<'auto' | 'tokens' | 'style' | 'code' | 'export'>(
    'auto',
  );
  // Pressing a placed component's sub-element in Layers points at its Parameter field (Lab 1 Instance).
  const [parameterFocus, setParameterFocus] = useState<DesignLibraryParameterFocus | null>(null);
  const clearParameterFocus = useCallback(() => setParameterFocus(null), []);
  const [drawer, setDrawer] = useState<{ layers: boolean; inspector: boolean }>(
    // Opening on a part shows its inspector; opening on a whole frame shows the design.
    () => ({ layers: false, inspector: Boolean(props.initialSelection
      && !work.frames[props.initialSelection.frameId]?.layerTree.roots.includes(props.initialSelection.layerId)) }),
  );
  const [frameMenu, setFrameMenu] = useState(false);
  const viewportRef = useRef<{ frameId: string; id: string }>(undefined);
  const [selectedViewport, setSelectedViewport] = useState<{ frameId: string; id: string }>();
  const canvasPaintRef = useRef<() => void>(() => undefined);
  const requestCanvasPaint = useCallback(() => canvasPaintRef.current(), []);
  const measureLayers = useCallback((layerIds: readonly string[]) => canvasCommands.current.measure(layerIds), []);
  const activeFrameRef = useRef<string | null>(
    props.initialSelection?.frameId ?? null,
  );
  const [activeFrameId, setActiveFrameId] = useState<string | null>(
    props.initialSelection?.frameId ?? null,
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [nodeId, setNodeId] = useState<string | null>(props.focusNodeId ?? null);
  const [sheet, setSheet] = useState<DesignTouchSheet>(null);
  // The layer being saved to a library while the Save to library sheet is open.
  // The Insert panel: open or not, on one image when replacing; it reopens where the person left it.
  const [insertPanel, setInsertPanel] = useState<Readonly<{ replace?: DesignInsertReplace & Pick<DesignLayerInsertTarget, 'replaceBasis'>; fromQuickMenu?: boolean }> | null>(null);
  const [insertCategory, setInsertCategory] = useState<DesignInsertCategory>('templates');
  const [librarySheet, setLibrarySheet] = useState<Readonly<{
    id: number;
    open: boolean;
    source: Readonly<{ frameId: string; nodeId: string; name: string }>;
  }> | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [fillExportSlot, setFillExportSlot] = useState<HTMLElement | null>(null);
  const [historySelection, setHistorySelection] = useState<DesignHistorySelection>();
  const historical = props.history && (chrome === 'touch' ? sheet === 'history' : historyOpen) ? historySelection : undefined;
  const [formatsOpen, setFormatsOpen] = useState(false);
  const [historyPreviewHost, setHistoryPreviewHost] = useState<HTMLDivElement | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [implementing, setImplementing] = useState(false);
  const [improveSetup, setImproveSetup] = useState<DesignImproveSetup | undefined>(() => {
    const improve = props.keepImproving;
    return improve?.initialFrameId ? improve.setup(improve.initialFrameId) : undefined;
  });
  const improveModels = useDesignPanelEngines(improveSetup ? props.keepImproving?.listEngines : undefined,
    undefined, improveSetup ? props.keepImproving?.watchReconnect : undefined);
  const improveSheet = improveSetup ? <>
    <DesignStylesheet css={DESIGN_WORK_CONTROLS_CSS} />
    <DesignImproveSheet setup={improveSetup} models={improveModels} onClose={() => setImproveSetup(undefined)} />
  </> : null;
  const [tokenView, setTokenView] = useState<'list' | 'grid'>('list');
  const [selectedToken, setSelectedToken] = useState<string | null>(null);
  const { markupDraftDevice, onEditError } = props;
  const markupDrafts = useMemo(() => createDesignMarkupDrafts(markupDraftDevice,
    () => onEditError?.(say('plugins.design.ui.couldNotSaveThisDrawing', 'Could not save this drawing on this device.'))), [markupDraftDevice, onEditError]);
  const [markupSending, setMarkupSending] = useState(false);
  // Posting can change the thread while the open composer still owns draft cleanup and Retry.
  const [thread, setThread] = useState<DesignFeedbackAnchor & { threadId: string | null; composerKey: number;
    at: { x: number; y: number } | null; audience: 'agent' | 'discussion' } | null>(() => props.initialFeedback ? {
    threadId: null, composerKey: 0, frameId: props.initialFeedback.frameId, nodeId: props.initialFeedback.layerId,
    at: null, audience: chooseFeedbackAudience(props.initialFeedback.audience !== 'discussion', Boolean(props.onAskAgent), Boolean(props.onComment)),
  } : null);
  const composerKey = thread?.composerKey;
  const changeThreadRecipient = useCallback((next: 'agent' | 'comment') => {
    const audience = next === 'comment' ? 'discussion' : 'agent';
    setThread(current => current && current.composerKey === composerKey && current.audience !== audience
      ? { ...current, audience } : current);
  }, [composerKey]);
  useDesignSheetOpener(props.chrome === 'touch' && Boolean(sheet || thread || insertPanel));
  const [reviewId, setReviewId] = useState<string | null>(props.initialProposalId ?? null);
  const [restoredAsks, setRestoredAsks] = useState<DesignProposalAskDrafts>();
  const askDrafts = useRef<DesignProposalAskDrafts | undefined>(undefined);
  const { key: askDraftKey, request: requestDraft } = (props.onAskForAnotherChange && props.commentDraftDevice) || {};
  const initialProposalId = props.initialProposalId;
  const initialDiscussionId = props.proposals?.find(proposal => proposal.id === initialProposalId)?.ref.discussion.discussionId;
  useEffect(() => {
    if (initialProposalId) setReviewId(initialProposalId);
  }, [initialProposalId]);
  useEffect(() => {
    if (!askDraftKey || !requestDraft) return;
    let active = true;
    void readDesignProposalAskDrafts({ key: askDraftKey, request: requestDraft }).then(drafts => {
      if (!active || !drafts) return;
      const restored = { ...drafts, ...askDrafts.current };
      askDrafts.current = restored;
      setRestoredAsks(restored);
    }, () => {});
    return () => { active = false; };
  }, [askDraftKey, requestDraft]);
  useEffect(() => {
    if (!initialProposalId || !restoredAsks || askDrafts.current !== restoredAsks || Object.hasOwn(restoredAsks, initialProposalId)) return;
    // Reopening at a reply can resume an unsent Ask in the same discussion.
    const original = props.proposals?.find(proposal =>
      proposal.ref.discussion.discussionId === initialDiscussionId && designProposalAskText(restoredAsks, proposal.id));
    if (original) setReviewId(current => current === initialProposalId ? original.id : current);
  }, [initialDiscussionId, initialProposalId, props.proposals, restoredAsks]);
  const changeAskDraft = (proposalId: string, text: string, submitted?: string) => {
    const currentText = designProposalAskText(askDrafts.current, proposalId);
    if (submitted !== undefined && submitted !== currentText) return false;
    if (text === askDrafts.current?.[proposalId]) return true;
    // Keep an explicit clear in memory so an in-flight read cannot restore those words.
    askDrafts.current = { ...askDrafts.current, [proposalId]: text };
    if (askDraftKey && requestDraft) {
      void writeDesignProposalAskDraft({ key: askDraftKey, request: requestDraft }, proposalId, text).catch(() => {
        onEditError?.(say('plugins.design.ui.theEditWasNotSaved', 'The edit was not saved.'));
      });
    }
    return true;
  };
  const { from: continuedFrom, to: continuedTo } = props.continuedProposal ?? {};
  useEffect(() => {
    if (continuedFrom && continuedTo && !designProposalAskText(askDrafts.current, continuedFrom)) {
      setReviewId(current => current === continuedFrom ? continuedTo : current);
    }
  }, [continuedFrom, continuedTo]);
  const reviewing = reviewId ? props.proposals?.find((proposal) => proposal.id === reviewId) ?? null : null;
  const reviewedRef = reviewing?.ref;
  const { onReviewProposalChange } = props;
  useLayoutEffect(() => { onReviewProposalChange?.(reviewedRef); }, [onReviewProposalChange, reviewedRef]);
  // Leaving the review returns the keyboard to the chip that opened it.
  const proposalChipRef = useRef<HTMLButtonElement>(null);
  const reviewed = useRef(false);
  useLayoutEffect(() => {
    if (reviewed.current && !reviewing) proposalChipRef.current?.focus({ preventScroll: true });
    reviewed.current = Boolean(reviewing);
  }, [reviewing]);
  // Play: the frames visited in the flow preview, the last one in view; empty when the canvas is not playing.
  const [playTrail, setPlayTrail] = useState<readonly string[]>([]);
  const playFrameId = playTrail.at(-1) ?? null;
  const playing = playFrameId !== null && work.frames[playFrameId] !== undefined;
  const askAgentForThread = useCallback((frameId: string | undefined, source?: DesignCommentThread['source']) =>
    source === 'link' ? props.onAskLinkReviewAgent ?? props.onAskAgent : frameId ? props.onAskAgent : undefined,
  [props.onAskAgent, props.onAskLinkReviewAgent]);
  const commentForThread = useCallback((source?: DesignCommentThread['source']) =>
    collaboration || source === 'link' ? props.onComment : undefined, [collaboration, props.onComment]);
  const openThread = useCallback((threadId: string | null, frameId: string, nodeId: string, at: { x: number; y: number } | null, placementKey?: string, wantsAgent = canEditWork || !threadId) => {
    const source = threadId ? props.comments?.find(candidate => candidate.id === threadId)?.source : undefined;
    const audience = chooseFeedbackAudience(wantsAgent, Boolean(askAgentForThread(frameId, source)), Boolean(commentForThread(source)));
    setThread(current => {
      if (current && current.threadId === threadId && current.frameId === frameId && current.nodeId === nodeId) {
        return { ...current, at, placementKey };
      }
      return { threadId, frameId, nodeId, at, placementKey, audience, composerKey: (current?.composerKey ?? 0) + 1 };
    });
  }, [askAgentForThread, canEditWork, commentForThread, props.comments]);

  const placements = useMemo(
    () => playing && playFrameId
      ? designFramePlacements(work, playFrameId).filter((placement) => placement.primary)
      : designFramePlacements(work, nodeId ?? pageId),
    [work, pageId, nodeId, playing, playFrameId],
  );
  // Use the page/variant root from the existing scene projection, so scene switches retain each local draft.
  // Frame edits within that scene do not strand its marks under a different placement list.
  const modeFrameId = playing ? playFrameId : activeFrameId ?? placements[0]?.frameId;
  const modeId = modeForFrame(modeFrameId ? work.frames[modeFrameId]?.modeId : undefined) ?? null;
  const panelMarkupFrame = !playing && nodeId === props.panelMarkupFrameId ? props.panelMarkupFrameId : undefined;
  const markupScene = panelMarkupFrame
    ? designPanelMarkupScene(panelMarkupFrame)
    : JSON.stringify([pageId, playing ? playFrameId : nodeId ?? pageId, modeForFrame()]);
  useEffect(() => { markupDrafts.open(markupScene); }, [markupDrafts, markupScene]);
  const readMarkup = useCallback(() => markupDrafts.get(markupScene), [markupDrafts, markupScene]);
  const { status: markupReadStatus, draft: markupDraft = EMPTY_DESIGN_MARKUP_DRAFT } =
    useSyncExternalStore(markupDrafts.subscribe, readMarkup, readMarkup);
  const { strokes, note: markNote, view: markView, failure: markupFailure, approvalPending: markupApprovalPending } = markupDraft;
  const { onSettleMarkupApproval: settleMarkupApproval, onMarkupApprovalOutcome } = props;
  useEffect(() => {
    if (!markupApprovalPending || !settleMarkupApproval) return;
    const observer = new AbortController();
    const settle = (result?: Awaited<ReturnType<typeof settleMarkupApproval>>) =>
      markupDrafts.settleApproval(markupScene, markupApprovalPending, result, observer.signal, onMarkupApprovalOutcome);
    void settleMarkupApproval(markupApprovalPending, observer.signal).then(settle, () => settle());
    return () => observer.abort();
  }, [markupApprovalPending, markupDrafts, markupScene, onMarkupApprovalOutcome, settleMarkupApproval]);
  const addStroke = useCallback((stroke: DesignMarkupStroke) => markupDrafts.edit(markupScene, {
    stroke,
    ...(panelMarkupFrame ? { view: { modeOverride, appearance: props.appearance } } : {}),
  }), [markupDrafts, markupScene, modeOverride, panelMarkupFrame, props.appearance]);
  const viewPage = useCallback((nextPageId: string) => {
    setPageId(nextPageId);
    setNodeId(null);
    activeFrameRef.current = null;
    setActiveFrameId(null);
    viewportRef.current = undefined;
    setSelectedViewport(undefined);
    store.setSelection([]);
  }, [store]);
  const { onPresentedFrames, exportRevision } = props;
  useLayoutEffect(() => {
    onPresentedFrames?.(placements, modeForFrame);
  }, [onPresentedFrames, placements, modeForFrame, exportRevision]);
  const { repoTokenModes } = props;
  const sceneModes = useMemo(() => projectDesignSceneTokenModes(work, repoTokenModes), [work.themeModes, repoTokenModes]);
  const inheritedTokens = useMemo(() => resolveDesignSceneTokens(undefined, repoTokenModes) ?? {}, [repoTokenModes]);
  const tokensForMode = useCallback((id?: string | null) => sceneModes.find(mode => mode.id === id)?.tokens ?? inheritedTokens,
    [sceneModes, inheritedTokens]);
  const tokensForFrame = useCallback((savedModeId?: string) => tokensForMode(modeForFrame(savedModeId)), [tokensForMode, modeForFrame]);
  const tokens = tokensForMode(modeId);
  const stylesOf = useMemo(() => designFrameStyles(work), [work]);
  const historicalWork = historical?.preview.work;
  const historicalStylesOf = useMemo(() => historicalWork && designFrameStyles(historicalWork), [historicalWork]);
  const selectedId = selection[0] ?? null;
  const activeInspectorTab = inspectorTab === 'auto' ? (selectedId ? 'style' : 'tokens') : inspectorTab;
  // The result's level bar reads the frame in view; "All" shows every variant of the screen.
  const navFrameId = activeFrameId ?? placements[0]?.frameId ?? null;
  const { readOnlyFrameIds } = props;
  const editable = canEditWork && (navFrameId === null || !readOnlyFrameIds?.has(navFrameId));
  const tools = editable ? collaboration ? null : REPO_TOOLS : collaboration ? props.onSendMarkup ? VIEWER_DRAWING_TOOLS : VIEWER_TOOLS : FROZEN_TOOLS;
  // The owner resolves with the page it added once the Work shows it: the editor opens that page.
  const createPage = props.onCreatePage && editable ? () => {
    void Promise.resolve(props.onCreatePage?.()).then((added) => {
      if (added) viewPage(added);
    });
  } : undefined;
  const { currentUiContext } = props;
  const contextRecordId = currentUiContext?.recordId;
  const contextWorkRef = currentUiContext?.workRef;
  const contextProjectKey = currentUiContext?.projectKey;
  const contextRound = currentUiContext?.round;
  const editBasis = currentUiContext?.editBasis;
  const agentEdit = currentUiContext?.agentEdit;
  const proposalBasis = currentUiContext?.proposalBasis;
  const proposalTarget = currentUiContext?.proposalTarget;
  const proposalFrameId = proposalTarget?.frameId;
  const proposalPageId = useMemo(() => proposalFrameId ? pageForFrame(proposalFrameId) ?? null : null, [pageForFrame, proposalFrameId]);
  const proposalParent = currentUiContext?.proposalParent;
  const proposalGuidance = currentUiContext?.proposalGuidance;
  const contextFrame = navFrameId ? work.frames[navFrameId] : undefined;
  const frameRevision = contextFrame?.frameRevision;
  const contextViewport = selectedViewport?.id ?? contextFrame?.viewportId ?? null;
  const contextDetail = useMemo(() => ({
    pageId, frameId: navFrameId, viewportId: contextViewport, modeId, tool, selection: [...selection],
    ...(frameRevision === undefined ? {} : { expectedFrameRevision: frameRevision }),
    ...(contextProjectKey ? { projectKey: contextProjectKey } : {}),
    ...(contextRound ? { round: contextRound } : {}),
  }), [contextProjectKey, contextRound, contextViewport, frameRevision, modeId, navFrameId, pageId, selection, tool]);
  const enrichment = useMemo(() => {
    if (!contextRecordId || !contextWorkRef) return null;
    const commands = [];
    if (editBasis && navFrameId && frameRevision !== undefined) commands.push({
      title: 'Edit frame layers',
      description: 'Apply Design layer operations to this frame. Provide operations and a mutationId.',
      actionInputKeys: ['operations', 'mutationId'],
      command: { kind: 'executeAction' as const, action: DESIGN_ACTION_IDS.edit,
        input: { ...editBasis, frameId: navFrameId, expectedFrameRevision: frameRevision } },
    });
    const nodeId = contextFrame && [...selection].find(id => Object.hasOwn(contextFrame.layerTree.nodes, id))
      || contextFrame?.layerTree.roots[0];
    const target = proposalTarget ?? (proposalBasis && contextFrame && navFrameId && nodeId ? {
      ...proposalBasis, v: 1, frameId: navFrameId, nodeId, frameRevision: contextFrame.frameRevision,
      ...(contextFrame.viewportId ? { viewportId: contextFrame.viewportId } : {}),
      ...(contextFrame.modeId ? { modeId: contextFrame.modeId } : {}),
    } : undefined);
    if (target) commands.push({
      title: 'Propose a change',
      description: proposalParent
        ? `Propose edits for a person to review, as the answer to the request opened last. Provide operations, a short rationale and a localId. To answer an earlier request, run ${designActionName(DESIGN_ACTION_IDS.proposalsCreate)} with the target and parentMessageRef of its attached Design selection.`
        : 'Propose edits for a person to review. Provide operations, a short rationale and a localId.',
      actionInputKeys: ['operations', 'rationale', 'localId'],
      command: { kind: 'executeAction' as const, action: DESIGN_ACTION_IDS.proposalsCreate, input: { designName: props.title, target,
        ...(contextRound ? { round: contextRound } : {}),
        ...(proposalParent ? { parentMessageRef: proposalParent } : {}) } },
    });
    const detail = proposalTarget ? {
      ...contextDetail,
      pageId: proposalPageId,
      frameId: proposalTarget.frameId,
      viewportId: proposalTarget.viewportId ?? null,
      modeId: proposalTarget.modeId ?? null,
      selection: [proposalTarget.nodeId],
      expectedFrameRevision: proposalTarget.frameRevision,
    } : contextDetail;
    return {
      recordRef: { kind: DESIGN_WORK_CONTEXT_KIND, id: contextRecordId },
      entity: { kind: DESIGN_WORK_CONTEXT_KIND, label: props.title.trim() || say('plugin.design.name', 'Design'), reference: contextWorkRef },
      detail: proposalGuidance ? { ...detail, guidance: proposalGuidance } : detail,
      ...(commands.length ? { commands } : {}),
      ...(agentEdit ? { agentEdit } : {}),
    };
  }, [agentEdit, contextRecordId, contextWorkRef, contextDetail, contextFrame, contextRound, editBasis, proposalBasis, proposalTarget, proposalParent, proposalGuidance, frameRevision,
    navFrameId, proposalPageId, props.title, selection]);
  usePublishCurrentUiContext(currentUiContext?.hostApi, enrichment);
  const editWithAgent = props.onEditWithAgent ? () => props.onEditWithAgent?.(contextDetail) : undefined;
  const pageMachine = props.pageMachine;
  const nav = useMemo(() => (props.showLevels && navFrameId ? designLevelNav(work, navFrameId) : null), [props.showLevels, navFrameId, work]);
  const showAll = Boolean(nav && nodeId !== null && nodeId !== nav.variantId && work.nodes[nodeId]?.kind !== 'variant' && nav.variants.length > 1);
  const viewFrame = useCallback((frameId: string | null, all: boolean) => {
    if (!frameId) return;
    const parent = Object.entries(work.nodes).find(([, node]) => node.children.includes(frameId))?.[0] ?? null;
    const screen = parent ? Object.entries(work.nodes).find(([, node]) => node.children.includes(parent))?.[0] ?? null : null;
    if (frameId !== activeFrameRef.current) {
      activeFrameRef.current = frameId;
      setActiveFrameId(frameId);
      viewportRef.current = undefined;
      setSelectedViewport(undefined);
      store.setSelection([]);
    }
    setNodeId(all && screen ? screen : parent);
  }, [work, store]);
  const onPress = useCallback((press: CanvasPress) => {
    if (press.tool === 'comment' && press.frameId && press.layerId && press.at && live) {
      openThread(null, press.frameId, press.layerId, press.at, press.placementKey);
      return;
    }
    if (press.tool === 'frame') {
      createFrame.current();
      return;
    }
    if (press.tool === 'text') {
      addText.current(press.hit);
      return;
    }
  }, [live, openThread]);
  // Your edits: every batch this editor sends, so Details can say what you changed before Implement.
  const [editCount, setEditCount] = useState(0);
  const sendEdit = useRef(props.onEdit);
  sendEdit.current = props.onEdit;
  const countedEdit = useCallback((frameId: string, operations: DesignLayerEditV1[], options?: DesignEditOptions) => {
    if (readOnlyFrameIds?.has(frameId)) return;
    setEditCount((count) => count + 1);
    if (options) sendEdit.current(frameId, operations, options);
    else sendEdit.current(frameId, operations);
  }, [readOnlyFrameIds]);
  const onEdit = canEditWork ? countedEdit : NO_EDIT;
  const makeToken = useCallback((frameId: string, layerId: string, value: string, name: string) => {
    if (modeId === null) return;
    onEdit(frameId, [{ op: 'make_token', nodeId: layerId, modeId, token: `--sc-${name}`, value }]);
  }, [modeId, onEdit]);
  const selectedFrame = activeFrameId
    ? (work.frames[activeFrameId] ?? null)
    : null;
  // A token control's in-gesture value, painted on every drawn frame's root (where the renderer sets mode tokens), so a
  // drag costs no React commit and no write. A frame that sets the token itself keeps its own value, as it renders.
  const previewToken = useCallback((token: string, value: string) => {
    for (const host of editorScope.current?.querySelectorAll<HTMLElement>('[data-dce-placement]') ?? []) {
      const key = host.dataset.dcePlacement ?? '';
      if (work.frames[key.slice(0, key.lastIndexOf(':'))]?.styles[token] !== undefined) continue;
      host.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]')?.style.setProperty(token, value);
    }
  }, [work]);

  // An Inspector drag's in-gesture styles for one layer, painted in place on each drawn copy of it (every viewport of
  // its frame) through the gesture owner's layer preview, so the canvas follows with no React commit and no write;
  // `null` puts the authored styles back before the one write.
  const layerPreview = useRef<Array<Readonly<{ node: HTMLElement | SVGElement; original: DesignLayerPreviewOriginals }>>>([]);
  const previewLayer = useCallback((frameId: string, layerId: string, styles: Readonly<Record<string, string>> | null) => {
    for (const { node, original } of layerPreview.current) restoreDesignLayerPreview(node, original);
    layerPreview.current = [];
    if (!styles) return;
    for (const host of editorScope.current?.querySelectorAll<HTMLElement>('[data-dce-placement]') ?? []) {
      const key = host.dataset.dcePlacement ?? '';
      if (key.slice(0, key.lastIndexOf(':')) !== frameId) continue;
      const node = findPreviewLayer(host, layerId);
      if (!node) continue;
      const original: DesignLayerPreviewOriginals = new Map();
      paintDesignLayerPreview(node, styles, original);
      layerPreview.current.push({ node, original });
    }
  }, []);

  // The same for a Color grading drag, whose values are attributes of the layer's filter.
  const gradingPreview = useRef<Array<() => void>>([]);
  const previewGrading = useCallback((frameId: string, operations: readonly DesignLayerEditV1[] | null) => {
    for (const restore of gradingPreview.current) restore();
    gradingPreview.current = [];
    const write = (node: Element, name: string, value: string | null) =>
      value === null ? node.removeAttribute(name) : node.setAttribute(name, value);
    for (const host of operations ? editorScope.current?.querySelectorAll<HTMLElement>('[data-dce-placement]') ?? [] : []) {
      const key = host.dataset.dcePlacement ?? '';
      if (key.slice(0, key.lastIndexOf(':')) !== frameId) continue;
      for (const operation of operations ?? []) {
        const node = operation.op === 'set_attributes' ? findPreviewLayer(host, operation.nodeId) : null;
        if (!node || operation.op !== 'set_attributes') continue;
        for (const [name, value] of Object.entries(operation.attributes)) {
          const before = node.getAttribute(name);
          gradingPreview.current.push(() => write(node, name, before));
          write(node, name, value);
        }
      }
    }
  }, []);

  // All selected layers stay visible in the shared Layers tree.
  useEffect(() => {
    if (!selectedFrame || !selection.length) return;
    const ancestors = selection.flatMap(id => designLayerPath(selectedFrame, id).slice(0, -1));
    setExpanded(current => ancestors.every(id => current.has(id)) ? current : new Set([...current, ...ancestors]));
  }, [selectedFrame, selection]);

  useEffect(() => {
    if (props.initialSelection)
      store.setSelection([props.initialSelection.layerId]);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const select = useCallback((
    frameId: string | null, layerIds: readonly string[], viewportId?: string, intent: 'replace' | 'toggle' | 'add' = 'replace',
  ) => {
    const current = frameId === activeFrameRef.current ? store.selection() : [];
    if (!layerIds.length && intent === 'add') return;
    if (frameId) {
      activeFrameRef.current = frameId;
      setActiveFrameId(frameId);
      viewportRef.current = viewportId ? { frameId, id: viewportId } : undefined;
      setSelectedViewport(viewportRef.current);
    }
    const ids = intent === 'replace' ? layerIds : intent === 'toggle'
      ? [...current.filter(id => !layerIds.includes(id)), ...layerIds.filter(id => !current.includes(id))]
      : [...new Set([...current, ...layerIds])];
    store.setSelection(ids);
    if (ids.length && chrome === 'details') setDrawer(current => ({ ...current, inspector: true }));
  }, [store, chrome]);

  useLayoutEffect(() => {
    const frameId = activeFrameRef.current;
    const tree = frameId && placements.some(placement => placement.frameId === frameId) ? work.frames[frameId]?.layerTree : undefined;
    if (frameId && !tree) {
      activeFrameRef.current = null;
      setActiveFrameId(null);
      viewportRef.current = undefined;
      setSelectedViewport(undefined);
    }
    store.setSelection(store.selection().filter(id => tree && Object.hasOwn(tree.nodes, id)));
  }, [work, placements, store]);

  function commandFrame() {
    const frameId = activeFrameRef.current;
    return (frameId && placements.some(placement => placement.frameId === frameId) ? frameId : placements[0]?.frameId) ?? null;
  }

  function currentInsertionTarget(): DesignLayerInsertTarget | undefined {
    const frameId = commandFrame();
    const frame = frameId ? work.frames[frameId] : undefined;
    if (!frameId || !frame) return;
    return { frameId, parentId: designInsertionParent(frame.layerTree,
      frameId === activeFrameRef.current ? store.selection()[0] : undefined) };
  }

  const onDuplicateLayers = () => {
    const frameId = activeFrameRef.current;
    const frame = frameId ? work.frames[frameId] : undefined;
    if (!editable || !frameId || !frame) return;
    const { operations, ids } = duplicateDesignLayers(frame.layerTree, store.selection());
    if (!operations.length) return;
    onEdit(frameId, operations);
    select(frameId, ids, viewportRef.current?.id);
    return true;
  };

  const onDeleteLayers = () => {
    const frameId = activeFrameRef.current;
    const frame = frameId ? work.frames[frameId] : undefined;
    if (!editable || !frameId || !frame) return;
    const { roots } = selectedDesignSubtrees(frame.layerTree, store.selection());
    if (!roots.length) return;
    onEdit(frameId, roots.map(nodeId => ({ op: 'delete', nodeId })));
    select(frameId, [], viewportRef.current?.id);
    return true;
  };

  /** Use as mask / Release mask: one atomic `layers/edit` batch either way, so one Undo reverses it. */
  const onMaskLayer = (frameId: string, layerId: string, use: boolean, sourceId?: string) => {
    const tree = work.frames[frameId]?.layerTree;
    if (!editable || !tree) return false;
    const paintId = sourceId ?? layerId;
    const source = tree.nodes[paintId];
    const paint = source?.kind === 'element' ? stylesOf(frameId)(paintId, source) : {};
    const measure = (ids: readonly string[]) => canvasCommands.current.measure(ids, source?.kind === 'element' && source.namespace === 'html' ? 'mask' : 'canvas');
    const operations = !use ? releaseDesignLayerMask(tree, layerId)
      : sourceId ? replaceDesignMaskSource(tree, layerId, sourceId, measure)
        : useDesignLayerAsMask(tree, layerId, undefined, undefined, measure);
    if (!operations) return false;
    onEdit(frameId, operations);
    if (sourceId) select(frameId, [sourceId], viewportRef.current?.id);
    const background = (paint['background-image'] ?? paint.background ?? '').replace(/\s*!important\s*$/iu, '');
    // Parsing in a unit box asks only which paint model the projector can consume.
    const gradient = use ? parseDesignGradient(background, { width: 1, height: 1 }) : undefined;
    if (use && /gradient\(/iu.test(background) && (!gradient || gradient.kind === 'conic')) {
      props.onEditError?.(say('plugins.design.ui.thisGradientCannotBePainted', 'This gradient cannot be painted as a mask yet. Use a linear or radial gradient.'));
    }
    return true;
  };

  const onToggleLayerHidden = (frameId: string, layerId: string) => {
    const frame = work.frames[frameId];
    if (!editable || !frame) return;
    const operations = designHiddenEdits(frame, [layerId], stylesOf(frameId));
    if (operations.length) onEdit(frameId, operations);
  };

  const onMoveLayer = (move: DesignLayerMove) => {
    const frame = work.frames[move.frameId];
    if (!editable || !frame) return;
    const operation = moveDesignLayer(frame.layerTree, move);
    if (!operation) return;
    const placement = canvasCommands.current.measureMove(move.frameId, operation.nodeId, operation.parentId);
    onEdit(move.frameId, placement ? [operation, ...positionEdits([placement])] : [operation]);
  };

  const onInsertImage = async (file: File, target = currentInsertionTarget()): Promise<void> => {
    if (!editable || !props.onInsertImage) return;
    if (!target) {
      props.onEditError?.(say('plugins.design.ui.openAFrameToInsert', 'Open a frame to insert an image.'));
      return;
    }
    await placeImageOnCanvas(file, target);
  };

  /**
   * Arrange, group, order, lock, hide and nudge the selection: each is one `layers/edit` batch on the active frame
   * (one Undo). Geometry comes from the canvas's measurement of the drawn layers. Returns whether it applied.
   */
  const onLayerCommand = (command: DesignLayerCommand): boolean => {
    const frameId = activeFrameRef.current;
    const frame = frameId ? work.frames[frameId] : undefined;
    const selected = store.selection();
    if (!editable || !frameId || !frame || !selected.length) return false;
    const tree = frame.layerTree;
    const measure = (space: 'canvas' | 'parent' = 'canvas') => canvasCommands.current.measure(selectedDesignSubtrees(tree, selected).roots, space);
    if (command.kind === 'mask') {
      return selected.length === 1 && onMaskLayer(frameId, selected[0]!, true);
    }
    if (command.kind === 'group') {
      const grouped = groupDesignLayers(tree, selected, measure('parent'));
      if (!grouped) return false;
      onEdit(frameId, grouped.operations);
      select(frameId, [grouped.groupId], viewportRef.current?.id);
      return true;
    }
    if (command.kind === 'ungroup') {
      const [groupId] = selected;
      const group = groupId ? tree.nodes[groupId] : undefined;
      const children = group?.kind === 'element' ? group.children : [];
      const operations = selected.length === 1 ? ungroupDesignLayers(tree, groupId!,
        (id, parentId) => canvasCommands.current.measureMove(frameId, id, parentId)) : undefined;
      if (!operations) return false;
      onEdit(frameId, operations);
      select(frameId, children.filter(id => tree.nodes[id]?.kind === 'element'), viewportRef.current?.id);
      return true;
    }
    if (command.kind === 'lock') {
      const lock = designSelectionLock(frame, selected);
      if (!lock) return false;
      if (lock.unlock) onEdit(frameId, designLockEdits(lock.ids, null), { allowLocked: true });
      else onEdit(frameId, designLockEdits(lock.ids, 'full'));
      return true;
    }
    const operations = command.kind === 'arrange' ? designArrangeEdits(measure(), command.arrange)
      : command.kind === 'order' ? designLayerOrderEdits(tree, selected, command.direction)
        : command.kind === 'hide' ? designHiddenEdits(frame, selected, stylesOf(frameId))
          : command.kind === 'nudge' ? designNudgeEdits(measure(), command.dx, command.dy) : [];
    if (operations.length) onEdit(frameId, operations);
    return true;
  };

  const editorCommands = useRef<{
    duplicate: typeof onDuplicateLayers;
    deleteSelection: typeof onDeleteLayers;
    layer: typeof onLayerCommand;
    undo?: () => void | Promise<void>;
    redo?: () => void | Promise<void>;
    insert?: CanvasInsert;
    copy(event: ClipboardEvent): void;
    paste(event: ClipboardEvent): void;
  }>(null);
  // Frame and Text make what they name, select it, and hand the canvas back to Select.
  const putToolDown = () => {
    store.setTool('select');
    setFrameMenu(false);
  };
  const framePage = work.nodes[pageId] ? pageId : null;
  /** An empty page: its first frame arrives with the new layer already in it, then `then` runs on that frame. */
  const seedFrame = (layerTree: DesignLayerTreeV1 | undefined, then: (frameId: string) => void) => {
    if (!props.onCreateFrame) return;
    void Promise.resolve(layerTree ? props.onCreateFrame(framePage, layerTree) : props.onCreateFrame(framePage)).then((frameId) => {
      if (frameId) then(frameId);
    });
  };
  const insertShape = (kind: DesignShapeKind) => {
    putToolDown();
    if (!editable) return;
    const target = currentInsertionTarget();
    // A frame-root shape lands where a Text press without a point would, so it is in view; a container keeps its flow.
    const { layerId, layerTree } = designShapeLayer(kind, target?.parentId ? undefined : TEXT_INSET);
    if (!target) {
      seedFrame(layerTree, (frameId) => select(frameId, [layerId]));
      return;
    }
    const viewport = viewportRef.current;
    onEdit(target.frameId, [{ op: 'insert_layers', parentId: target.parentId ?? null, layerTree }]);
    select(target.frameId, [layerId], viewport?.frameId === target.frameId ? viewport.id : undefined);
  };
  const [importAssetsOpen, setImportAssetsOpen] = useState<true | Readonly<{
    item: DesignAssetImportItem;
    target: DesignLayerInsertTarget;
    continueDrop?: () => Promise<void>;
  }> | null>(null);
  /** Places media where Insert would put a layer (the replaced image, the frame in view, or a first frame) and selects it. */
  const placeMedia = async (
    write: (target: DesignLayerInsertTarget) => Promise<DesignImageInsertResult>,
    { atFrameRoot = false, target: capturedTarget, continueDrop }: {
      atFrameRoot?: boolean;
      target?: DesignLayerInsertTarget;
      continueDrop?: () => Promise<void>;
    } = {},
  ) => {
    const replace = capturedTarget ? undefined : insertPanel?.replace;
    const seeded = replace || capturedTarget || currentInsertionTarget() ? undefined : await props.onCreateFrame?.(framePage);
    const target: DesignLayerInsertTarget | undefined = replace ? {
      frameId: replace.frameId, replace: replace.layerId,
      ...(replace.replaceBasis ? { replaceBasis: replace.replaceBasis } : {}),
    }
      : capturedTarget ?? currentInsertionTarget() ?? (seeded ? { frameId: seeded, parentId: null } : undefined);
    if (!target) return false;
    const placementTarget = atFrameRoot && !target.replace ? { frameId: target.frameId, parentId: null } : target;
    const viewport = viewportRef.current;
    const result = await write(placementTarget);
    if (result && 'review' in result) {
      if (chrome === 'touch') setInsertPanel(null);
      setImportAssetsOpen({ item: result.review, target: placementTarget, ...(continueDrop ? { continueDrop } : {}) });
      return false;
    }
    if (!result?.length) return false;
    select(target.frameId, result, viewport?.frameId === target.frameId ? viewport.id : undefined);
    return true;
  };
  const placeImage = (file: File, dropped?: DesignLayerInsertTarget, continueDrop?: () => Promise<void>) =>
    placeMedia(target => continueDrop ? props.onInsertImage!(file, target, continueDrop) : props.onInsertImage!(file, target),
      { target: dropped, continueDrop });
  /** A paste or a drop has no panel open, so the Studio's status says why a picture was refused. */
  const placeImageOnCanvas = async (...args: Parameters<typeof placeImage>) => {
    try {
      return await placeImage(...args);
    } catch (error) {
      props.onEditError?.(errorMessage(error, say('plugins.design.ui.theImageCouldNotBe', 'The image could not be inserted.')));
      return false;
    }
  };
  /** An all-picture drop beside the frames creates a scene per picture. Other drops use Insert. */
  const dropImages = props.onInsertImage ? async (files: readonly File[], hit: CanvasPress['hit'], start = 0): Promise<void> => {
    const parentId = nodeId ?? framePage;
    if (start === 0 && !hit && parentId !== null && props.onInsertPictureFrames && files.length > 1
      && files.every(file => DESIGN_RASTER_MIME_TYPES.some(mime => mime === file.type))) {
      await props.onInsertPictureFrames(files, parentId);
      return;
    }
    for (let index = start; index < files.length; index++) {
      const file = files[index]!;
      const target = hit ? { frameId: hit.frameId, parentId: null, at: { x: hit.x + index * 16, y: hit.y + index * 16 } } : undefined;
      const continueDrop = index + 1 < files.length ? () => dropImages!(files, hit, index + 1) : undefined;
      if (!await placeImageOnCanvas(file, target, continueDrop)) return;
    }
  } : undefined;
  const { onInsertMediaSource, insertSources, library } = props;
  const insertCommands: DesignInsertCommands = {
    shape: insertShape,
    ...(props.onInsertImage ? { file: placeImage } : {}),
    ...(onInsertMediaSource ? { media: (item: DesignMediaSourceIntakeItem, workAssetId?: string) =>
      placeMedia(target => onInsertMediaSource(item, target, workAssetId), { atFrameRoot: item.size === 'cover' }) } : {}),
    ...(library?.insert ? { async block(block: DesignLibraryInsertItem) {
      const target = currentInsertionTarget() ?? { frameId: await props.onCreateFrame?.(framePage), parentId: null };
      if (!target.frameId) throw new Error(say('plugins.design.ui.createAFrameToPlace', 'Create a frame to place a library block.'));
      const { frameId } = target;
      const ids = await library.insert!.onInsert({ ...target, frameId }, block);
      if (ids) select(frameId, ids);
      return ids !== undefined;
    } } : {}),
    ...(insertSources?.templates ? { async template(template: Parameters<NonNullable<DesignInsertSources['templates']>['insert']>[0]) {
      const frameId = await insertSources.templates!.insert(template, framePage);
      if (frameId) select(frameId, []);
      return frameId !== undefined;
    } } : {}),
    ...(props.importAssets || props.onImportRepoFolder ? { importAssets: () => { if (chrome === 'touch') setInsertPanel(null); setImportAssetsOpen(true); } } : {}),
  };
  /** The Insert panel's switch (touch, `I`) and the shapes with keys of their own. */
  const canvasInsert: CanvasInsert | undefined = editable ? {
    shape: insertShape,
    toggle: () => { putToolDown(); setInsertPanel(current => current && !current.replace ? null : {}); },
  } : undefined;
  const canReplaceImage = editable && Boolean(props.onInsertImage);
  // The open replacement panel needs the same capability as the Inspector command.
  if (insertPanel?.replace && !canReplaceImage) setInsertPanel(null);
  const replaceImage = (frameId: string, layerId: string) => {
    const frame = work.frames[frameId];
    const layer = frame?.layerTree.nodes[layerId];
    if (!frame || layer?.kind !== 'element') return;
    const replaceBasis = props.readReplaceBasis?.(frameId, layerId);
    if (!insertPanel?.replace && !designReplaceCategories.has(insertCategory)) setInsertCategory('photos');
    setSheet(null);
    setInsertPanel({ replace: {
      frameId, layerId, layer: designLayerName(frame, layerId), frame: work.nodes[frameId]?.title || say('plugins.design.ui.frame', 'Frame'),
      ...(replaceBasis ? { replaceBasis } : {}),
    } });
  };
  const undo = editable && props.canUndo ? props.onUndo : undefined;
  const redo = editable && props.canRedo ? props.onRedo : undefined;
  editorCommands.current = {
    duplicate: onDuplicateLayers, deleteSelection: onDeleteLayers, layer: onLayerCommand,
    undo,
    redo,
    insert: canvasInsert,
    copy(event) {
      const frameId = activeFrameRef.current;
      const frame = frameId ? work.frames[frameId] : undefined;
      if (!frame || !event.clipboardData) return;
      const tree = selectedDesignSubtrees(frame.layerTree, store.selection());
      if (!tree.roots.length) return;
      try {
        const html = serializeDesignMarkup(tree);
        event.clipboardData.setData('text/html', html);
        event.clipboardData.setData('text/plain', html);
        event.clipboardData.setData(DESIGN_LAYER_CLIPBOARD_TYPE, JSON.stringify(tree));
        event.preventDefault();
      } catch {
        props.onEditError?.(say('plugins.design.ui.theSelectedLayersCouldNot', 'The selected layers could not be copied.'));
      }
    },
    paste(event) {
      if (playing || !editable || !event.clipboardData) return;
      const image = Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'));
      if (image && props.onInsertImage) {
        event.preventDefault();
        void onInsertImage(image);
        return;
      }
      const target = currentInsertionTarget();
      if (!target) return;
      try {
        const paste = readDesignLayerClipboard(event.clipboardData, work.assets);
        if (!paste) return;
        event.preventDefault();
        onEdit(target.frameId, [{ op: 'insert_layers', parentId: target.parentId ?? null, ...paste }]);
        select(target.frameId, paste.layerTree.roots, viewportRef.current?.id);
      } catch (error) {
        event.preventDefault();
        props.onEditError?.(error instanceof Error ? error.message : say('plugins.design.ui.theseLayersCouldNotBe', 'These layers could not be pasted.'));
      }
    },
  };

  createFrame.current = () => {
    putToolDown();
    if (!editable || !props.onCreateFrame) return;
    void Promise.resolve(props.onCreateFrame(framePage)).then((frameId) => {
      if (frameId) select(frameId, []);
    });
  };
  addText.current = (hit) => {
    putToolDown();
    if (!editable) return;
    const inView = activeFrameRef.current !== null && placements.some((placement) => placement.frameId === activeFrameRef.current)
      ? activeFrameRef.current
      : (placements[0]?.frameId ?? null);
    const target = hit ?? (inView ? { frameId: inView, ...TEXT_INSET } : null);
    if (target) {
      const { layerId, layerTree } = designTextLayer(target);
      onEdit(target.frameId, [{ op: 'insert_layers', parentId: null, layerTree }]);
      select(target.frameId, [layerId]);
      canvasCommands.current.editText(target.frameId, layerId);
      return;
    }
    const { layerId, layerTree } = designTextLayer(TEXT_INSET);
    seedFrame(layerTree, (frameId) => {
      select(frameId, [layerId]);
      canvasCommands.current.editText(frameId, layerId);
    });
  };

  const mainPageOpen = props.mainPage != null;
  const canvasShortcutsCovered = mainPageOpen || improveSetup != null || Boolean(historical);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  // ⌘. focus, ⌘+ / ⌘− / ⌘0 zoom, tool keys, Escape and space-to-pan.
  useEffect(() => {
    if (canvasShortcutsCovered) return;
    let spaceTool: DesignCanvasTool | null = null;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isDesignEditableEvent(event)) return;
      // Play is read-only: Escape stops it, and no tool or edit key reaches the canvas meanwhile.
      if (playingRef.current) {
        if (event.key === 'Escape') setPlayTrail([]);
        return;
      }
      const command = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const commands = editorCommands.current;
      if (commands && inEditor(event) && !event.altKey) {
        const replay = command && key === 'z' ? (event.shiftKey ? commands.redo : commands.undo)
          : event.ctrlKey && !event.metaKey && key === 'y' ? commands.redo : undefined;
        if (replay) {
          event.preventDefault();
          void replay();
          return;
        }
        if (command && key === 'd' && !event.shiftKey && commands.duplicate()) {
          event.preventDefault();
          return;
        }
        if (!command && (key === 'delete' || key === 'backspace') && commands.deleteSelection()) {
          event.preventDefault();
          return;
        }
        // ⌘G group, ⇧⌘G ungroup, ⇧⌘L lock, ⇧⌘H hide, [ / ] send backward / bring forward, arrows nudge (⇧ = 10).
        const nudge = NUDGES[key];
        const layerCommand: DesignLayerCommand | undefined = command
          ? event.ctrlKey && event.metaKey && !event.shiftKey && key === 'm' ? { kind: 'mask' }
            : key === 'g' ? { kind: event.shiftKey ? 'ungroup' : 'group' }
            : event.shiftKey && key === 'l' ? { kind: 'lock' }
              : event.shiftKey && key === 'h' ? { kind: 'hide' } : undefined
          : key === '[' || key === ']' ? { kind: 'order', direction: key === ']' ? 1 : -1 }
            : nudge ? { kind: 'nudge', dx: nudge[0] * (event.shiftKey ? 10 : 1), dy: nudge[1] * (event.shiftKey ? 10 : 1) } : undefined;
        if (layerCommand && commands.layer(layerCommand)) {
          event.preventDefault();
          return;
        }
        const insert = commands.insert;
        if (insert && !command && !event.shiftKey && (key === 'r' || key === 'o' || key === 'i')) {
          event.preventDefault();
          if (key === 'i') insert.toggle();
          else insert.shape(key === 'r' ? 'rectangle' : 'ellipse');
          return;
        }
      }
      if (event.key === '.' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setPrefs((current) => ({ ...current, focus: !current.focus }));
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        const zoom = event.key === '=' || event.key === '+' ? DESIGN_ZOOM_STEP
          : event.key === '-' || event.key === '_' ? 1 / DESIGN_ZOOM_STEP : null;
        if (zoom !== null) {
          event.preventDefault();
          canvasCommands.current.zoomBy(zoom);
        } else if (event.key === '0') {
          event.preventDefault();
          canvasCommands.current.fit();
        } else if (event.key === '1') {
          event.preventDefault();
          canvasCommands.current.actualSize();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === ' ' && spaceTool === null && store.tool() !== 'hand'
        && !event.composedPath().some(target => target instanceof HTMLButtonElement)) {
        spaceTool = store.tool();
        store.setTool('hand');
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape') {
        setFrameMenu(false);
        // Escape puts the tool down first (Mix keeps its own Cancel), then clears the selection.
        const current = store.tool();
        if (current !== 'select') store.setTool('select');
        else store.setSelection([]);
        return;
      }
      const match = TOOLS.find(
        ([, , , key]) => key.toLowerCase() === event.key.toLowerCase(),
      );
      if (match && (!tools || tools.has(match[0]))) {
        store.setTool(match[0]);
        setFrameMenu(false);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ' && spaceTool !== null) {
        store.setTool(spaceTool);
        spaceTool = null;
      }
    };
    const inEditor = (event: Event) => {
      const scope = editorScope.current;
      return Boolean(scope && (event.composedPath().includes(scope)
        || (event.target === scope.ownerDocument.body && scope.contains(scope.ownerDocument.activeElement))));
    };
    const copy = (event: ClipboardEvent) => { if (!event.defaultPrevented && inEditor(event) && !isDesignEditableEvent(event)) editorCommands.current?.copy(event); };
    const paste = (event: ClipboardEvent) => { if (!event.defaultPrevented && inEditor(event) && !isDesignEditableEvent(event)) editorCommands.current?.paste(event); };
    window.addEventListener('copy', copy);
    window.addEventListener('paste', paste);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('copy', copy);
      window.removeEventListener('paste', paste);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [canvasShortcutsCovered, store, setPrefs, tools]);

  const startPlay = () => {
    const first = commandFrame();
    if (!first) return;
    store.setTool('select');
    store.setSelection([]);
    setThread(null);
    setFrameMenu(false);
    setPlayTrail([first]);
  };
  // While playing, a press on a frame never starts a canvas gesture (no selection, no move), and a click on an element
  // with `data-design-target` opens that frame. The target is checked against the Work; an unknown frame id does nothing.
  useEffect(() => {
    const scope = editorScope.current;
    if (!playing || !scope) return;
    const onFrame = (event: Event) => event.composedPath().some((node) => node instanceof HTMLElement && node.classList.contains('dce-frb'));
    const hold = (event: Event) => {
      if (onFrame(event)) event.stopPropagation();
    };
    const follow = (event: Event) => {
      if (!onFrame(event)) return;
      const link = event.composedPath().find((node): node is Element => node instanceof Element && node.hasAttribute('data-design-target'));
      const target = link?.getAttribute('data-design-target');
      if (!target || work.frames[target] === undefined) return;
      event.preventDefault();
      setPlayTrail((trail) => (trail.at(-1) === target ? trail : [...trail, target]));
    };
    scope.addEventListener('pointerdown', hold, true);
    scope.addEventListener('click', follow, true);
    return () => {
      scope.removeEventListener('pointerdown', hold, true);
      scope.removeEventListener('click', follow, true);
    };
  }, [playing, work]);

  const studio = chrome === 'studio';
  const focus = studio && prefs.focus;
  // A proposal review takes the whole page (before, after and the change list), like a focused view.
  const inserting = insertPanel && canvasInsert && !playing && !reviewing ? insertPanel : null;
  const showLeftRail = studio ? !inserting && !focus && !reviewing && !playing && prefs.leftPinned : false;
  const wantsRightRail = studio && !reviewing && !playing && (inspectorTab === 'export' || (!focus && prefs.rightPinned));
  // A docked Side Chat, or a window too narrow for both rails beside the canvas tools, folds the Inspector to its strip;
  // the person can still expand it over that strip.
  // A docked Insert panel takes the left rail's place, so it counts against the same budget.
  const railsFit = useStudioRailsFit(windowWidth => (studio && inserting ? designInsertDockWidth(windowWidth) : showLeftRail ? prefs.left : 0), prefs.right);
  const [inspectorExpandedOverStrip, setInspectorExpandedOverStrip] = useState(false);
  useEffect(() => {
    if (!props.sideChatDocked && railsFit) setInspectorExpandedOverStrip(false);
  }, [props.sideChatDocked, railsFit]);
  const compactRightStrip = Boolean((props.sideChatDocked || !railsFit) && wantsRightRail && inspectorTab !== 'export'
    && !inspectorExpandedOverStrip);
  const showRightRail = wantsRightRail && !compactRightStrip;
  // Export targets the viewport the canvas shows: on a phone that is the centered phone-width one.
  const activeFramePlacements = placements.filter(placement => placement.frameId === activeFrameId);
  const exportPlacement = preferDesignViewport(activeFramePlacements.length ? activeFramePlacements : placements,
    placement => placement.viewport, selectedViewport?.frameId === activeFrameId ? selectedViewport.id : undefined,
    chrome === 'touch');

  const currentBuildPictureTarget = () => exportPlacement ? {
    frameId: exportPlacement.frameId, viewportId: exportPlacement.viewport.id,
    modeId: modeForFrame(work.frames[exportPlacement.frameId]?.modeId),
  } : undefined;
  const exportWork = historicalWork ?? work;
  const historicalPage = useMemo(() => historicalWork && designHistoryPage(historicalWork, pageId), [historicalWork, pageId]);
  const retainedPlacements = historicalPage?.placements;
  const shownExportPlacement = retainedPlacements
    ? retainedPlacements.find(placement => placement.frameId === activeFrameId) ?? retainedPlacements[0]
    : exportPlacement;
  const exportBody = (close: () => void) => shownExportPlacement && (
    <DesignExport key={historical?.revision.bodyVersion} work={exportWork} placement={shownExportPlacement} readCode={historical?.readCode ?? props.readCode} copyText={props.copyText} presentFailure={props.presentExportFailure} revision={historical?.revision.bodyVersion ?? props.exportRevision} olderVersion={historical?.revision.bodyVersion}
      modeForFrame={historical ? savedModeId => retainedDesignFrameMode(exportWork, savedModeId) : modeForFrame}
      rasterMedia={historical ? historical.rasterMedia : props.rasterMedia} repoTokenModes={historical ? undefined : props.repoTokenModes}
      resolveAsset={historical ? historical.preview.resolveAsset : props.resolveAsset} fonts={historical ? historical.preview.fonts : props.fonts}
      nodeId={activeFrameId === shownExportPlacement.frameId && selectedId && exportWork.frames[activeFrameId]?.layerTree.nodes[selectedId] ? selectedId : undefined}
      renderExports={historical?.renderExports ?? props.renderExports}
      implement={implementButton(historical ? historical.implement : props.onImplement, shownExportPlacement.frameId, 'dce-btn primary sm', close)}
      onIssue={historical ? undefined : ({ issue, viewportId }) => {
        viewPageOf(issue.frameId);
        select(issue.frameId, [issue.nodeId], viewportId);
        setInspectorTab('style');
      }} canFixAlt={frameId => !historical && canEditWork && !readOnlyFrameIds?.has(frameId)} onFixAlt={!historical && canEditWork ? ({ issue }, alt) => {
        countedEdit(issue.frameId, [{ op: 'set_attributes', nodeId: issue.nodeId, attributes: { alt } }]);
      } : undefined} onUndo={!historical && canEditWork && props.canUndo ? props.onUndo : undefined} />
  );

  const comments = showComments ? (props.comments ?? []) : [];
  const proposalThread = reviewing && comments.find(candidate => candidate.id === reviewing.ref.discussion.discussionId);
  const viewPageOf = (frameId: string) => {
    const ownerPage = pageForFrame(frameId);
    if (ownerPage && ownerPage !== pageId) viewPage(ownerPage);
  };
  const openCommentThread = ({ id, frameId, nodeId }: DesignCommentThread) => {
    viewPageOf(frameId);
    openThread(id, frameId, nodeId, null);
  };
  const openListedThread = (threadId: string) => {
    const found = comments.find((candidate) => candidate.id === threadId);
    if (found?.built) showBuilt(found.built.number, found.built.viewId);
    else if (found) openCommentThread(found);
  };
  const canEditLayers = editable && !historical;
  const layersBody = (
    <LayersBody
      libraryPlacements={historical ? undefined : props.library?.placements}
      comments={comments}
      commentsTab={showComments}
      onCreatePage={canEditLayers ? createPage : undefined}
      openThreadId={thread?.threadId ?? null}
      onOpenThread={openListedThread}
      variant={chrome === 'touch' ? 'sheet' : 'rail'}
      work={historicalWork ?? work}
      pageId={historicalPage?.pageId ?? pageId}
      onPage={historical ? undefined : viewPage}
      tab={showComments ? leftTab : 'layers'}
      onTab={setLeftTab}
      frameId={historical ? shownExportPlacement?.frameId ?? null : activeFrameId ?? placements[0]?.frameId ?? null}
      expanded={expanded}
      onToggle={historical ? undefined : (id, open) =>
        setExpanded((current) => {
          const next = new Set(current);
          if (id.startsWith('frame:')) {
            const closed = `closed:${id.slice('frame:'.length)}`;
            if (open) {
              next.delete(id);
              next.add(closed);
            } else {
              next.add(id);
              next.delete(closed);
            }
          } else if (open) next.delete(id);
          else next.add(id);
          return next;
        })
      }
      stylesOf={historicalStylesOf ?? stylesOf}
      store={store}
      agentLayerId={historical ? null : agent?.layerId ?? null}
      onMoveLayer={canEditLayers ? onMoveLayer : undefined}
      onToggleHidden={canEditLayers ? onToggleLayerHidden : undefined}
      layerActions={canEditLayers ? {
        // The row's menu acts on the selection, so a row outside it becomes the selection first (as a press would).
        open: (frameId, layerId, viewportId) => {
          if (frameId !== activeFrameRef.current || !store.selection().includes(layerId)) select(frameId, [layerId], viewportId);
        },
        command: onLayerCommand,
        duplicate: onDuplicateLayers,
        remove: onDeleteLayers,
        mask: onMaskLayer,
        ...(!collaboration && props.onAskAgent && chrome !== 'touch' ? {
          askAgent: (frameId: string, nodeId: string) => askAboutSelection(frameId, nodeId),
        } : {}),
        ...(props.library?.save ? { saveToLibrary: (frameId: string, nodeId: string, name: string) =>
          setLibrarySheet(previous => ({ id: (previous?.id ?? 0) + 1, open: true, source: { frameId, nodeId, name } })) } : {}),
      } : undefined}
      onSelect={historical ? undefined : (frameId, id, viewportId, additive) => {
        select(frameId, [id], viewportId, additive ? 'toggle' : 'replace');
        const bound = additive ? undefined : designLibrarySelection(work, props.library?.placements ?? [], frameId, id);
        setParameterFocus(bound?.parameterKey
          ? { frameId: bound.placement.frameId, nodeId: bound.placement.nodeId, key: bound.parameterKey } : null);
        if (chrome === 'touch') {
          setInspectorTab('style');
          setSheet('inspector');
        }
      }}
      headerAction={
        studio ? (
          <button
            type="button"
            className="dce-ib"
            aria-label={prefs.leftPinned ? say('plugins.design.ui.unpinPanel', 'Unpin panel') : say('plugins.design.ui.pinToLeftRail', 'Pin to left rail')}
            title={prefs.leftPinned ? say('plugins.design.ui.unpinPanel', 'Unpin panel') : say('plugins.design.ui.pinToLeftRail', 'Pin to left rail')}
            onClick={() =>
              setPrefs((current) => ({
                ...current,
                leftPinned: !current.leftPinned,
              }))
            }
          >
            <DesignIcon name={prefs.leftPinned ? 'unpin' : 'pin'} />
          </button>
        ) : null
      }
    />
  );
  const inspectorBody = (
    <DesignFontControlsProvider fonts={props.fonts} add={editable ? props.fontActions?.add : undefined}
      readSystemFonts={editable ? props.fontActions?.readSystemFonts : undefined}>
    <InspectorBody
      title={props.title}
      onAddDarkMode={props.place?.onAddDarkMode}
      assets={props.rasterMedia?.assets}
      requestPaint={requestCanvasPaint}
      previewLayer={previewLayer}
      previewGrading={previewGrading}
      onMaskLayer={onMaskLayer}
      onFocusGradient={(frameId, layerId, kind) => canvasCommands.current.focusGradient(frameId, layerId, kind)}
      phone={chrome === 'touch'}
      tokenView={tokenView}
      onTokenView={setTokenView}
      selectedToken={selectedToken}
      onSelectToken={setSelectedToken}
      onMakeToken={modeId === null || !editable ? null : makeToken}
      onSetTokens={live && props.onSetTokens && modeId !== null ? props.onSetTokens : undefined}
      onPreviewToken={previewToken}
      work={work}
      frameId={inspectorTab === 'export' ? exportPlacement?.frameId ?? null : activeFrameId}
      layerId={selectedId}
      selection={selection}
      onArrange={editable ? (arrange) => { onLayerCommand({ kind: 'arrange', arrange }); } : undefined}
      measure={measureLayers}
      onReplaceImage={canReplaceImage ? replaceImage : undefined}
      removeBackground={editable && props.removeBackground ? props.removeBackground : undefined}
      tab={activeInspectorTab === 'export' ? 'code' : activeInspectorTab}
      exportFrame={inspectorTab === 'export'}
      onTab={setInspectorTab}
      modeId={modeId}
      onMode={setModeId}
      onEdit={editable ? countedEdit : null}
      readCode={live ? props.readCode : undefined}
      copyText={props.copyText}
      presentExportFailure={props.presentExportFailure}
      resolveAsset={props.resolveAsset}
      exportRevision={props.exportRevision}
      viewportId={exportPlacement?.viewport.id}
      tokens={tokens}
      stylesOf={stylesOf}
      library={props.library}
      parameterFocus={parameterFocus}
      onParameterFocused={clearParameterFocus}
      headerAction={
        studio ? (
          <button
            type="button"
            className="dce-ib"
            aria-label={prefs.rightPinned ? say('plugins.design.ui.unpinPanel', 'Unpin panel') : say('plugins.design.ui.pinToRightRail', 'Pin to right rail')}
            title={prefs.rightPinned ? say('plugins.design.ui.unpinPanel', 'Unpin panel') : say('plugins.design.ui.pinToRightRail', 'Pin to right rail')}
            onClick={() =>
              setPrefs((current) => ({
                ...current,
                rightPinned: !current.rightPinned,
              }))
            }
          >
            <DesignIcon name={prefs.rightPinned ? 'unpinR' : 'pinR'} />
          </button>
        ) : (
          <button
            type="button"
            className="dce-ib"
            aria-label={say('plugins.design.ui.closeInspector', 'Close inspector')}
            onClick={() =>
              setDrawer((current) => ({ ...current, inspector: false }))
            }
          >
            <DesignIcon name="x" />
          </button>
        )
      }
    />
    </DesignFontControlsProvider>
  );

  const openedThread = thread?.threadId ? comments.find((candidate) => candidate.id === thread.threadId) ?? null : null;
  const askThreadAgent = askAgentForThread(thread?.frameId, openedThread?.source);
  const commentOnThread = commentForThread(openedThread?.source);
  function askAboutSelection(frameId: string, nodeId: string) {
    const existing = collaboration ? comments.find(comment => !comment.resolved && comment.frameId === frameId && comment.nodeId === nodeId) : undefined;
    openThread(existing?.id ?? null, frameId, nodeId, null, undefined, true);
  }
  const threadFrame = thread ? work.frames[thread.frameId] : undefined;
  const threadLayer = thread && threadFrame ? designLayerName(threadFrame, thread.nodeId) : say('plugins.design.ui.layer', 'Layer');
  const threadWhere = thread ? `${work.nodes[thread.frameId]?.title ?? say('plugins.design.ui.frame', 'Frame')} › ${threadLayer}` : '';
  useEffect(() => {
    if (thread?.threadId && !openedThread) setThread(current => current === thread ? null : current);
  }, [openedThread, thread]);
  const threadToPosition = chrome !== 'touch' && thread && !thread.at ? {
    frameId: thread.frameId,
    nodeId: thread.nodeId,
    position: (at: { x: number; y: number }) => setThread(current => current === thread ? { ...current, at } : current),
  } : null;
  const threadTop = thread?.at ? `max(8px, min(${thread.at.y}px, calc(100% - 440px)))` : '16px';
  const threadPopover = thread && (thread.threadId === null || openedThread) ? (
    <DesignCommentPopover
      key={thread.composerKey}
      thread={openedThread}
      recipient={{
        value: thread.audience === 'discussion' ? 'comment' : 'agent',
        onChange: changeThreadRecipient,
      }}
      where={openedThread?.where ?? threadWhere}
      // Anchored beside its pin, kept inside the canvas; on a phone it is the bottom sheet's body.
      placement={chrome === 'touch' ? 'sheet' : 'anchored'}
      style={chrome === 'touch' ? {} : {
        ...(thread.at ? { left: `max(8px, min(${thread.at.x + 12}px, calc(100% - 348px)))` } : { right: 16 }),
        top: threadTop,
        maxHeight: `calc(100% - ${threadTop} - 8px)`,
      }}
      {...(askThreadAgent ? { tell: { inSession: props.tellsThisSession === true, readAgentName: props.readTellAgentName } } : {})}
      canComment={Boolean(commentOnThread)}
      expressionHost={props.expressionHost}
      itemEncryptionMode={props.commentItemEncryptionMode} accountEncryptionMode={props.commentAccountEncryptionMode}
      draftDevice={props.commentDraftDevice && designFeedbackDraftTarget(props.commentDraftDevice, thread, thread.threadId)}
      observeTellApproval={settleMarkupApproval}
      readCommentTarget={() => thread.frameId ? props.readCommentTarget?.({ frameId: thread.frameId, nodeId: thread.nodeId }) : undefined}
      onReply={async (draft, itemEncryptionMode, linkReplyTo, localId, commentTarget) => {
        const target = { frameId: thread.frameId, nodeId: thread.nodeId };
        const parent = openedThread?.parent ?? null;
        return commentOnThread?.(target, draft, parent, itemEncryptionMode, linkReplyTo, localId,
          ...(commentTarget && 'frameId' in commentTarget ? [commentTarget] as const : []));
      }}
      onThreadCreated={threadId => setThread(current => current === thread ? { ...current, threadId } : current)}
      {...(openedThread?.reviewNote && props.onRefineNote ? { onRefineNote: () => props.onRefineNote?.(openedThread) } : {})}
      onAskAgent={async (draft) => askThreadAgent?.({ frameId: thread.frameId, nodeId: thread.nodeId }, draft, openedThread?.parent ?? null)}
      {...(props.onResolveThread && openedThread?.canResolve && !openedThread.resolved ? { onResolve: async () => {
        if (await props.onResolveThread?.(openedThread.id)) setThread(current => current === thread ? null : current);
      } } : {})}
      {...(props.onModerateComment && openedThread?.source === 'link'
        ? { onModerate: (messageId: string, change: DesignCommentModeration) => props.onModerateComment?.(openedThread, messageId, change) } : {})}
      onClose={() => setThread(null)}
    />
  ) : null;
  const markupLayer = (
    <>
      <DesignMarkupLayer store={store} active={tool === 'draw' && markupReadStatus === 'ready' && !markupSending && !markupApprovalPending} strokes={strokes} strokeStyle={strokeStyle} onStroke={addStroke} />
      {tool === 'draw' ? <DesignPencilPill style={strokeStyle} onStyle={setStrokeStyle} onDone={() => store.setTool('select')} /> : null}
    </>
  );
  const sendMarkup = props.onSendMarkup;
  const markupBar = strokes.length || markupReadStatus === 'unavailable' ? (
    <DesignMarkupBar
      raised={chrome === 'touch' && Boolean(selectedId) && live && tool !== 'draw'}
      count={strokes.length}
      readStatus={markupReadStatus}
      onRetryRead={() => markupDrafts.retry(markupScene)}
      note={markNote}
      pending={markupSending}
      failure={markupSending ? null : typeof markupFailure === 'string' ? markupFailure : markupFailure?.message ?? null}
      waitingForApproval={Boolean(markupApprovalPending)}
      onNote={note => markupDrafts.edit(markupScene, { set: { note } })}
      onClear={() => markupDrafts.edit(markupScene, 'clear')}
      onSend={sendMarkup && (async () => {
        if (markupSending) return;
        setMarkupSending(true);
        try {
          if (!await markupDrafts.prepareHandoff(markupScene)) return;
          const result = await sendMarkup(strokes, markNote, saved =>
            captureDesignMarkup(document, saved, placements, strokes, markView ?? { modeOverride, appearance: props.appearance }))
            .catch(error => ({ delivered: false, outcome: errorMessage(error, say('plugins.design.ui.theMarkupCouldNotBe', 'The markup could not be sent.')) }));
          await markupDrafts.recordHandoff(markupScene, markupDraft, result, onMarkupApprovalOutcome);
        } finally { setMarkupSending(false); }
      })}
    />
  ) : null;
  const variantInView = nav?.variants.find((variant) => variant.frameId === navFrameId) ?? null;
  const keepImproving = navFrameId && props.keepImproving ? () => {
    setSheet(null);
    setImproveSetup(props.keepImproving?.setup(navFrameId));
  } : undefined;
  const implementButton = (implement: DesignCanvasEditorProps['onImplement'], frameId: string, className: string, onSent?: () => void) => implement ? (
    <button type="button" className={className} disabled={implementing} aria-busy={implementing} onClick={() => {
      setImplementing(true);
      void implement(frameId).then(onSent)
        .catch(error => props.onEditError?.(errorMessage(error, say('plugins.design.ui.thisDesignFrameCouldNot', 'This Design frame could not be sent to the Session.'))))
        .finally(() => setImplementing(false));
    }}><DesignIcon name="implement" />{say('plugins.design.built.buildThis', 'Build this')}{variantInView?.frameId === frameId ? ` #${variantInView.index}` : ''}</button>
  ) : null;
  const firstBuilder = props.built?.lastNumber === 0 ? props.built.working : undefined;
  const detailsFoot = chrome === 'details' && (props.onImplement || keepImproving) && navFrameId ? (
    <div className="dce-dfoot">
      {/* The card's own order: Refine leads, Implement ends, and the rarer actions wait in "…" (Design Lab r8 · improve 1b). */}
      {props.onRefine ? <button type="button" className="dce-btn secondary" onClick={() => { void props.onRefine?.(); }}><DesignIcon name="sparkle" />{say('plugins.design.ui.refine', 'Refine')}</button> : null}
      {props.onSelectParts ? <button type="button" className="dce-btn ghost" onClick={props.onSelectParts}><DesignIcon name="parts" />{say('plugins.design.ui.selectParts', 'Select parts')}</button> : null}
      <span className="sp" />
      <DesignOverflowMenu items={[
        keepImproving ? { icon: 'improve', text: say('plugins.design.ui.keepImproving', 'Keep improving…'), detail: say('plugins.design.ui.judgedRoundsOnAnyModel', 'Judged rounds on any model, in the background'), onPress: keepImproving } : null,
        props.onRegenerate ? { icon: 'regenerate', text: say('plugins.design.ui.regenerate', 'Regenerate'), onPress: props.onRegenerate } : null,
      ]} />
      {firstBuilder ? <>
        <span role="status">{say('plugins.design.built.isBuilding', '{agent} is building it', { agent: firstBuilder.agent })}</span>
        {firstBuilder.onOpen ? <button type="button" className="dce-btn secondary" onClick={firstBuilder.onOpen}>{say('plugins.design.built.seeItWork', 'See it work')}</button> : null}
      </> : implementButton(props.onImplement, navFrameId, 'dce-btn primary')}
    </div>
  ) : null;

  const addViewport = live && props.onAddViewport ? props.onAddViewport : undefined;
  const newFrame = live && props.onCreateFrame ? () => createFrame.current() : undefined;
  const share = props.share?.length ? props.share : undefined;
  const shareNow: ((anchor?: PluginUiOpenResourceAnchorV1) => void) | undefined = share?.length === 1 ? share[0]!.onSelect
    : share ? () => setSheet('share') : undefined;
  const { checkoutRefresh } = props;
  // Copy to and Version history stand in the band itself, only Built has no room for them there.
  const copyInMenu = builtOpen && Boolean(props.onDuplicate);
  // The versions are the design's own and open beside its canvas. A page that shows only what was built has neither.
  const openHistory = props.history && !(builtOpen && !mainPageOpen && props.elsewhere?.design) ? () => {
    if (builtOpen && !mainPageOpen) pickSurface('design');
    setHistoryOpen(true);
  } : undefined;
  const historyInMenu = builtOpen ? openHistory : undefined;
  const studioMenuAvailable = Boolean(copyInMenu || historyInMenu || props.onImportFigma || (props.onCommitCheckout && !props.checkout) || checkoutRefresh);
  const checkoutRefreshButton = (close?: () => void, className = 'dce-btn ghost') => checkoutRefresh ? (
    <button type="button" className={className} disabled={checkoutRefresh.pending} onClick={() => {
      close?.();
      checkoutRefresh.onRefresh();
    }}>{className === 'dce-mi2' ? <DesignIcon name="refresh" /> : null}{checkoutRefresh.pending ? say('plugins.design.ui.refreshingCheckout', 'Refreshing checkout…') : say('plugins.design.ui.refreshCheckout', 'Refresh checkout')}</button>
  ) : null;
  const duplicateButton = (className: string, close?: () => void, role?: 'menuitem') => props.onDuplicate ? (
    <button type="button" role={role} className={className} disabled={duplicating} aria-busy={duplicating} onClick={() => {
      setDuplicating(true);
      void props.onDuplicate!()
        .catch(error => props.onEditError?.(errorMessage(error, say('plugins.design.ui.thisDesignCouldNotBeDuplicated', 'This design could not be duplicated.'))))
        .finally(() => { setDuplicating(false); close?.(); });
    }}><DesignIcon name="copy" />{say('plugins.design.ui.copyTo', 'Copy to')}</button>
  ) : null;
  const variantNumber = (frameId: string) => nav?.variants.find((variant) => variant.frameId === frameId)?.index ?? null;
  const frameBar = studio && !focus && !playing && !historyOpen
    ? designSocialViewports(props.place?.formats, placements.some((placement) => work.frames[placement.frameId]?.viewportId === undefined))
    : undefined;
  // What floats over the canvas (Details drawers, unpinned panels): frames fit, and the selection pans, clear of it.
  const floating = studio && !focus;
  const canvasInsets: DesignCanvasInsets = {
    left: chrome === 'details' && drawer.layers ? 264 : floating && !prefs.leftPinned && prefs.leftFloat.x >= 0 ? prefs.leftFloat.x + prefs.leftFloat.width + 8 : 0,
    right: floating && !prefs.rightPinned && prefs.rightFloat.x < 0 ? -prefs.rightFloat.x + 8 : 0,
    top: frameBar ? 56 : 0,
    bottom: 0,
  };
  const figmaInput = props.onImportFigma ? <input ref={importInput} type="file" aria-label={say('plugins.design.ui.importFigma', 'Import Figma')} hidden accept=".fig,.json" onChange={event => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) props.onImportFigma?.(file);
  }} /> : null;
  const librarySave = librarySheet && props.library?.save ? (
    <PluginUiProvider hostApi={props.library.save.presentation.hostApi} context={props.library.save.presentation.surface}>
      <DesignSaveToLibrary key={librarySheet.id} open={librarySheet.open} save={props.library.save} work={work} source={librarySheet.source}
        onClose={() => setLibrarySheet(current => current?.id === librarySheet.id && current.open ? { ...current, open: false } : current)} />
    </PluginUiProvider>
  ) : null;
  const insertBody = inserting ? (
    <DesignInsertPanel key={inserting.replace ? `replace:${inserting.replace.layerId}` : 'insert'}
      placement={chrome === 'touch' ? 'sheet' : 'dock'} focusSearchOnOpen={!inserting.fromQuickMenu} category={insertCategory} onCategory={setInsertCategory}
      replace={inserting.replace} sources={insertSources ?? NO_INSERT_SOURCES} commands={insertCommands} library={props.library}
      work={work} media={props.rasterMedia} resolveAsset={props.resolveAsset} undone={props.canRedo} onClose={() => setInsertPanel(null)} />
  ) : null;
  const insertSurface = insertBody && chrome === 'touch'
    ? <DesignSheet label={inserting?.replace ? say('plugins.design.ui.replaceImage', 'Replace image') : say('plugins.design.ui.insert', 'Insert')} detent="large" onClose={() => setInsertPanel(null)}>{insertBody}</DesignSheet>
    : insertBody;
  const closeAssetImport = () => setImportAssetsOpen(null);
  const mediaReview = importAssetsOpen && importAssetsOpen !== true ? importAssetsOpen : undefined;
  const assetImport = importAssetsOpen && canvasInsert && (props.importAssets || props.onImportRepoFolder)
    ? <DesignSheet label={say('plugins.design.ui.importAssets', 'Import assets')} detent="large" desktopModal={chrome !== 'touch'} onClose={closeAssetImport}>
      {props.importAssets ? <div className="dce-libsave-body">
        <DesignAssetImportPicker key={mediaReview?.item.prepared.layerTree.roots[0]} signal={props.importAssets.signal}
          defaultMode={mediaReview ? 'editable' : 'keep-original'} {...(mediaReview ? { initialItem: mediaReview.item } : {})}
          executeAction={props.importAssets.executeAction} onOpenPack={props.importAssets.onOpenPack}
          onImport={({ items }, onPlaced, keepRetry) => placeMedia(target => props.importAssets!.onImport(items, target, onPlaced, keepRetry),
            { atFrameRoot: !mediaReview, target: mediaReview?.target })}
          onImportPlaced={() => {
            closeAssetImport();
            void mediaReview?.continueDrop?.();
          }} />
      </div> : null}
      <DesignAssetImportFolder onImport={props.onImportRepoFolder} chooseImport={props.chooseRepoFolderImport}
        hasCheckout={props.hasRepoFolderCheckout} onClose={closeAssetImport} />
    </DesignSheet> : null;
  const libraryBehind = props.library?.behind.length ? props.library.behind : undefined;

  const headerEndInset = props.headerEndInsetPx
    ? ({ '--dce-ttop-end': `${props.headerEndInsetPx}px` } as CSSProperties)
    : undefined;
  const phoneBuilt = chrome === 'touch' && builtOpen && !mainPageOpen;
  // These dialogs keep their forms mounted while the canvas and its controls switch layouts.
  const renderEditor = (body: ReactNode) => (
    <div ref={editorScope} className={`dce dce-${chrome}`} data-appearance={props.appearance}
      data-main-page={chrome === 'touch' && (mainPageOpen || phoneBuilt) || undefined} data-built={phoneBuilt || undefined} data-focus={focus && !mainPageOpen ? 'on' : undefined}
      style={headerEndInset}>
      {body}
      {!mainPageOpen && !phoneBuilt ? librarySave : null}
      {!mainPageOpen && !phoneBuilt ? assetImport : null}
    </div>
  );
  if (chrome === 'touch' && filling && !mainPageOpen) {
    return (
      <div ref={editorScope} className="dce dce-touch" data-appearance={props.appearance} style={headerEndInset}>
        <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_EDITOR_PARTS_CSS + DESIGN_EFFECTS_CSS + DESIGN_EXPORT_CSS + DESIGN_BUILT_CSS} />
        <DesignFill work={work} title={props.title} controls={props.fill!} copyText={props.copyText} chrome="touch" modeId={modeId} sourceFrameId={activeFrameId ?? undefined}
          {...(props.resolveAsset ? { resolveAsset: props.resolveAsset } : {})} {...(props.fonts ? { fonts: props.fonts } : {})}
          modeSwitch={surfaceSwitch} onBack={() => pickSurface('design')} {...(shareNow ? { onShare: () => shareNow() } : {})} />
        {sheet === 'share' && share ? <DesignSheet label={say('plugins.design.ui.share', 'Share')} detent="fit" onClose={() => setSheet(null)}>
          <DesignShareChoices choices={share} onChosen={() => setSheet(null)} />
        </DesignSheet> : null}
      </div>
    );
  }
  const onBuild = requestingBuilt(built?.onBuild);
  const builtControls: DesignBuiltControls | undefined = built && {
    ...built,
    onBuild,
    onRepair: requestingBuilt(built.onRepair),
    onTryAgain: requestingBuilt(built.onTryAgain),
    ...(built.prepareSay ? { prepareSay: (number, input) => {
      const post = built.prepareSay!(number, input);
      return input.to === 'agent' ? requestingBuilt(post)! : post;
    } } : {}),
    // The change comes to the canvas, as a proposal.
    ...(built.onChangeDesign ? { onChangeDesign: async (number: number, observationId: string) => { releaseBuiltLink(); await built.onChangeDesign!(number, observationId); pickSurface('design'); } } : {}),
    ...(saveBuiltPicture ? { onAddPicture: saveBuiltPicture } : {}),
  };
  const builtPage = builtControls && builtOpen && !mainPageOpen ? <DesignBuiltPage key="built" controls={builtControls} number={openBuilt}
    viewId={chosenBuilt ? chosenBuilt.viewId : props.initialBuiltView} frameId={chosenBuilt ? undefined : props.initialBuiltFrame}
    followNewest={pinnedBuilt === undefined} onNumber={showBuilt} onPictureTarget={setBuiltPictureTarget} placement={chrome === 'touch' ? 'phone' : 'page'}
    designVersion={typeof exportRevision === 'number' ? exportRevision : 0} deleting={deletingBuilt} onDeletingChange={setDeletingBuilt} onNotice={props.onNotice}
    drawToday={pair => {
      if (!work.frames[pair.frameId]) return null;
      const viewport = designPreviewViewport(work, pair.frameId, false, pair.viewportId);
      return {
        size: viewport,
        picture: <DesignFramePreview work={work} frameId={pair.frameId} modeId={pair.modeId ?? null} height="100%" viewport={viewport}
          resolveAsset={props.resolveAsset} fonts={props.fonts} />,
      };
    }} /> : null;
  const buildAgain = builtOpen && onBuild && built.versions[0] && !built.working && !built.designChanged?.takenOver && built.versions[0].designVersion !== undefined && built.versions[0].designVersion !== exportRevision
    ? () => { void onBuild().catch(error => props.onEditError?.(errorMessage(error, say('plugins.design.ui.thisDesignFrameCouldNot', 'This Design frame could not be sent to the Session.')))); } : undefined;
  if (phoneBuilt && builtPage) {
    return renderEditor(
      <>
        <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_EDITOR_PARTS_CSS + DESIGN_COLLABORATION_CSS + DESIGN_BUILT_CSS} />
        <DesignTouchTopBar title={props.title} center={surfaceSwitch} onBack={props.onBack} backLabel={props.backLabel}
          {...(built!.versions.length || built!.onAddPicture ? { onMore: () => showBuiltList(true), moreLabel: say('plugins.design.built.whatWasBuilt', 'What was built') } : { onShare: shareNow && (() => shareNow()) })}
          {...(buildAgain ? { primary: { icon: 'implement' as const, label: say('plugins.design.built.buildAgain', 'Build again'), onPress: buildAgain } } : {})} />
        {props.notice}
        {builtPage}
        {sheet === 'share' && share ? <DesignSheet label={say('plugins.design.ui.share', 'Share')} detent="fit" onClose={() => setSheet(null)}>
          <DesignShareChoices choices={share} onChosen={() => setSheet(null)} />
        </DesignSheet> : null}
      </>
    );
  }
  const nextProposal = props.proposals?.[0];
  const proposalNote = nextProposal && say('plugins.design.ui.proposedAChangeReview', '{proposer} proposed a change · Review', { proposer: nextProposal.proposer });
  const chipProposal = props.proposals?.find(proposal => askDrafts.current?.[proposal.id]) ?? nextProposal;
  const chipNote = chipProposal && say('plugins.design.ui.proposedAChangeReview', '{proposer} proposed a change · Review', { proposer: chipProposal.proposer });
  const proposalChip = chipProposal && !reviewing ? (
    <button ref={proposalChipRef} type="button" className="dce-propchip" aria-label={chipNote} title={chipNote} onClick={() => setReviewId(chipProposal.id)}>
      <i /><span className="full">{chipNote}</span><span className="short">{say('plugins.design.ui.review', 'Review')}</span>
    </button>
  ) : null;
  const askSubmissionKey = reviewing && designProposalAskSubmissionKey(reviewing.id);
  const askSubmission = askSubmissionKey ? askDrafts.current?.[askSubmissionKey] : undefined;
  const proposalReview = reviewing ? (
    <DesignProposalReview
      key={reviewing.id}
      work={work}
      proposal={reviewing}
      drawingVersion={typeof exportRevision === 'number' ? exportRevision : undefined}
      nextProposal={nextProposal && nextProposal.id !== reviewing.id && proposalNote
        ? { label: proposalNote, open: () => setReviewId(nextProposal.id) }
        : undefined}
      resolveAsset={props.resolveAsset}
      fonts={props.fonts}
      placement={chrome === 'touch' ? 'phone' : 'page'}
      modeId={modeForFrame(reviewing.target.modeId ?? work.frames[reviewing.target.frameId]?.modeId) ?? null}
      canDecide={Boolean(props.canEdit && props.onDecideProposal)}
      onDecide={(decision) => { props.onDecideProposal?.(reviewing, decision); setReviewId(null); }}
      onClose={() => setReviewId(null)}
      {...(canEditWork ? { onUnlock: (nodeId: string) => {
        // The lock may be on the group around the part, so the layer that holds it is the one released.
        const holder = designLayerLockHolder(work.frames[reviewing.target.frameId]!.layerTree, nodeId);
        if (holder) onEdit(reviewing.target.frameId, designLockEdits([holder.layerId], null), { allowLocked: true });
      } } : {})}
      {...(props.onRefineLatest ? { onRefineLatest: () => props.onRefineLatest!(reviewing) } : {})}
      {...(props.onAskForAnotherChange ? {
        pendingAsk: props.pendingAskFor?.(reviewing.id),
        askDraft: {
          text: designProposalAskText(askDrafts.current, reviewing.id),
          submission: typeof askSubmission === 'object' ? askSubmission : undefined,
          change: (text: string, submitted?: string) => changeAskDraft(reviewing.id, text, submitted),
        },
        onAskForAnotherChange: (text: string, resumed?: DesignProposalAskSubmission) => {
          if (!resumed) return props.onAskForAnotherChange!(reviewing, text);
          if (!askSubmissionKey || askDrafts.current?.[askSubmissionKey] !== resumed) return Promise.resolve(undefined);
          const drafts = { ...askDrafts.current };
          delete drafts[askSubmissionKey];
          askDrafts.current = drafts;
          return props.onAskForAnotherChange!(reviewing, text, resumed);
        },
      } : proposalThread && props.onComment ? { onRequestTweak: () => {
        setReviewId(null);
        openCommentThread(proposalThread);
      } } : {})}
    />
  ) : null;

  if (chrome === 'touch') {
    const pillActive = sheet === 'layers' ? 'layers' : sheet === 'inspector' && inspectorTab === 'tokens' ? 'tokens' : tool;
    const threadOpen = Boolean(threadPopover) && !sheet;
    const covered = Boolean(sheet || threadOpen || inserting);
    // The pencil has the room to itself: a part's actions and a waiting proposal are back when it is put down.
    const drawing = tool === 'draw';
    const quickBar = selectedId && live && !drawing;
    const lastStroke = !covered && drawing ? strokes.at(-1) : undefined;
    const canExport = Boolean(live && shownExportPlacement);
    const openMore = canExport || props.onDuplicate || props.history || share || props.onRegenerate || figmaInput || libraryBehind || checkoutRefresh
      || showComments || props.checkout?.onOpenFile || undo || redo || surfaceSwitch && props.place
      ? () => setSheet('more') : undefined;
    return renderEditor(
      <>
        <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_EDITOR_PARTS_CSS + DESIGN_COLLABORATION_CSS + DESIGN_EFFECTS_CSS + DESIGN_EXPORT_CSS + DESIGN_LIBRARY_CSS + DESIGN_INSERT_CSS + DESIGN_LAYOUT_CSS + DESIGN_WORK_CONTROLS_CSS + DESIGN_BUILT_CSS} />
        <DesignTouchTopBar title={props.title} onBack={props.onBack} backLabel={props.backLabel} onShare={shareNow && (() => shareNow())}
          onMore={mainPageOpen || quickBar ? undefined : sheet === 'more' ? () => setSheet(null) : openMore}
          onHistory={mainPageOpen && props.history ? () => setSheet('history') : undefined}
          {...(!mainPageOpen && props.place ? { titleControl: <DesignWorkTitle title={props.title} place={props.place} sheet={{ open: sheet === 'work', onOpen: () => setSheet('work') }} /> } : {})}
          {...(!mainPageOpen && surfaceSwitch ? { center: surfaceSwitch } : {})}
          {...(!mainPageOpen && props.checkout ? { subtitle: designCheckoutLine(props.checkout) } : {})} />
        {!mainPageOpen && props.checkout ? <div className="dce-checkout-strip">
          {props.checkout.machineName ? <DesignCheckoutIdentity checkout={props.checkout} machineOnly /> : null}
          <DesignCheckoutStatus checkout={props.checkout} />
          <span className="sp" />
          {props.onCommitCheckout ? <button type="button" className="dce-btn secondary" onClick={props.onCommitCheckout}>{say('plugins.design.ui.commit', 'Commit…')}</button> : null}
        </div> : null}
        {props.notice}
        {props.mainPage}
        {mainPageOpen && sheet === 'history' ? <div ref={setHistoryPreviewHost} /> : null}
        {!mainPageOpen ? <>
        {figmaInput}
        <Canvas
          store={store}
          work={work}
          placements={placements}
          tokensForFrame={tokensForFrame}
          tool={tool}
          tools={tools}
          compact
          agent={agent}
          resolveAsset={props.resolveAsset}
          assets={props.rasterMedia?.assets}
          useLinkedPhotoHotlinks={props.useLinkedPhotoHotlinks}
          fonts={props.fonts}
          activeFrameRef={activeFrameRef}
          selectedViewportRef={viewportRef}
          stylesOf={stylesOf}
          paintRequestRef={canvasPaintRef}
          commandsRef={canvasCommands}
          fitted={fittedCanvas}
          frameMenu={false}
          onFrameMenu={setFrameMenu}
          onSelect={select}
          onEdit={onEdit}
          readOnly={!canEditWork || sheet === 'history'}
          readOnlyFrameIds={readOnlyFrameIds}
          onPress={onPress}
          onDropFiles={dropImages}
          comments={comments}
          openThreadId={thread?.threadId ?? null}
          onOpenThread={openThread}
          feedbackAnchor={threadOpen ? thread : null}
          hideTools
          variantIndexOf={variantNumber}
          fit={sheet === 'viewports' ? 'strip' : 'phone'}
          // Top bar above; quick bar and pill below, or a sheet over the lower part of the screen.
          insets={{ left: 0, right: 0, top: strokes.length ? 110 : 150, bottom: !strokes.length ? 170 : quickBar ? 268 : 212 }}
          reveal={lastStroke ? strokeBounds(lastStroke) : undefined}
          sheetCover={sheet === 'viewports' || sheet === 'comments' ? 0.56 : sheet || threadOpen || inserting ? 0.74 : 0}
          selectionKey={JSON.stringify([activeFrameId, selectedViewport?.id, selection])}
        >
          {markupLayer}
          {covered ? null : markupBar}
          {sheet === 'history' ? <div ref={setHistoryPreviewHost} /> : null}
        </Canvas>
        {drawing ? null : proposalChip}
        {proposalReview}
        {/* A sheet covers these two; they stay mounted, so closing it gives focus back to the button that opened it. */}
        <div hidden={covered || drawing}>
        {quickBar ? (
          <DesignTouchQuickBar
            agentName={agent?.name ?? 'agent'}
            onAsk={props.onAskAgent && activeFrameId && selectedId ? () => askAboutSelection(activeFrameId, selectedId) : undefined}
            onMore={openMore}
            onStyle={() => { setInspectorTab('style'); setSheet('inspector'); }}
            {...(collaboration ? { onComment: () => store.setTool('comment') } : {})}
          />
        ) : null}
          <DesignTouchPill
            active={pillActive}
            {...(tools ? { only: new Set<string>([...tools, 'tokens', 'layers']) } : {})}
            canInsert={canvasInsert !== undefined}
            onPress={(id) => {
              if (id === 'layers') setSheet('layers');
              else if (id === 'insert') canvasInsert?.toggle();
              else if (id === 'tokens') { setInspectorTab('tokens'); setSheet('inspector'); }
              else store.setTool(id as DesignCanvasTool);
            }}
          />
        </div>
        {sheet === 'more' ? <DesignSheet label={say('plugins.design.ui.more', 'More')} title={say('plugins.design.ui.more', 'More')} detent="fit" onClose={() => setSheet(null)}>
          <div className="dce-worksheet">
          {/* The switch stands in the bar where the title's own menu is otherwise. */}
          {surfaceSwitch && props.place ? <button type="button" className="dce-mi2" aria-label={say('plugins.design.ui.renameOrLinkToA', '{title}: rename or link to a Project', { title: props.title })} onClick={() => setSheet('work')}>{props.title}</button> : null}
          {pageMachine ? <button type="button" className="dce-mi2 dce-machine" onClick={() => { setSheet(null); pageMachine.open(); }}>
            <DesignIcon name="laptop" />{say('plugins.design.ui.runsOn', 'Runs on {label}', { label: pageMachine.label })}{pageMachine.note ? <span className="dce-machine-note">{pageMachine.note}</span> : null}
          </button> : null}
          {keepImproving ? <button type="button" className="dce-mi2" onClick={keepImproving}><DesignIcon name="improve" />{say('plugin.design.workflows.panelImprove.title', 'Keep improving')}</button> : null}
          {props.onRefine ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); void props.onRefine?.(); }}><DesignIcon name="wand" />{say('plugins.design.ui.refine', 'Refine')}</button> : null}
          {editWithAgent ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); editWithAgent(); }}><DesignIcon name="sparkle" />{say('plugins.design.ui.editWithAnAgent', 'Edit with an agent')}</button> : null}
          {showComments ? <button type="button" className="dce-mi2" onClick={() => setSheet('comments')}><DesignIcon name="comment" />{say('plugins.design.ui.comments', 'Comments')}</button> : null}
          {props.onSelectParts ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); props.onSelectParts?.(); }}><DesignIcon name="parts" />{say('plugins.design.ui.selectParts', 'Select parts')}</button> : null}
          {duplicateButton('dce-mi2', () => setSheet(null))}
          {canExport ? <button type="button" className="dce-mi2" onClick={() => setSheet('export')}><DesignIcon name="code" />{say('plugins.design.ui.exportCode', 'Export / Code')}</button> : null}
          {props.onCommitCheckout && !props.checkout ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); props.onCommitCheckout?.(); }}><DesignIcon name="repo" />{say('plugins.design.ui.commit', 'Commit…')}</button> : null}
          {props.checkout?.onOpenFile ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); props.checkout?.onOpenFile?.(); }}><DesignIcon name="file" />{say('plugins.design.ui.openFile', 'Open file')}</button> : null}
          {checkoutRefreshButton(() => setSheet(null), 'dce-mi2')}
          {undo || redo ? <>
            <button type="button" className="dce-mi2" disabled={!undo} onClick={() => { setSheet(null); void undo?.(); }}><DesignIcon name="undo" />{say('plugins.design.ui.undo', 'Undo')}</button>
            <button type="button" className="dce-mi2" disabled={!redo} onClick={() => { setSheet(null); void redo?.(); }}><DesignIcon name="redo" />{say('plugins.design.ui.redo', 'Redo')}</button>
          </> : null}
          {shareNow ? <button type="button" className="dce-mi2" onClick={() => { if (share?.length === 1) setSheet(null); shareNow(); }}><DesignIcon name="share" />{say('plugins.design.ui.share', 'Share')}</button> : null}
          {figmaInput ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); importInput.current?.click(); }}><DesignIcon name="upload" />{say('plugins.design.ui.importFigma', 'Import Figma')}</button> : null}
          {props.history ? <button type="button" className="dce-mi2" onClick={() => setSheet('history')}><DesignIcon name="history" />{say('plugins.design.ui.versionHistory', 'Version history')}</button> : null}
          {props.onRegenerate ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); props.onRegenerate?.(); }}><DesignIcon name="regenerate" />{say('plugins.design.ui.regenerate', 'Regenerate')}</button> : null}
          {libraryBehind && props.library ? (
            <button type="button" className="dce-mi2" onClick={() => { setSheet(null); void props.library?.onUpdate(libraryBehind); }}>
              <DesignIcon name="books" />{sayCount(libraryBehind.length, ['plugins.design.ui.update1LibraryBlock', 'Update 1 library block'], ['plugins.design.ui.updateLibraryBlocks', 'Update {count} library blocks'])}
            </button>
          ) : null}
          </div>
        </DesignSheet> : null}
        {sheet === 'export' ? <DesignSheet label={say('plugins.design.ui.export', 'Export')} title={say('plugins.design.ui.export', 'Export')} detent="large" onClose={() => setSheet(null)}>
          {exportBody(() => setSheet(null))}
        </DesignSheet> : null}
        {sheet === 'work' && props.place ? <DesignWorkSheet title={props.title} place={props.place} onClose={() => setSheet(null)}
          onViewports={() => setSheet('viewports')} onPanel={() => setSheet('panel')}
          {...(props.history ? { onHistory: () => setSheet('history') } : {})} /> : null}
        {sheet === 'panel' && props.place?.panel ? <DesignPanelStartSheet panel={props.place.panel} onClose={() => setSheet(null)} /> : null}
        {sheet === 'viewports' && props.place?.formats ? <DesignSheet label={say('plugins.design.ui.viewports', 'Viewports')} detent="medium" onClose={() => setSheet(null)}>
          <DesignViewportsPage viewports={props.place.formats} />
        </DesignSheet> : null}
        {threadOpen ? <DesignSheet label={say('plugins.design.ui.commentThread', 'Comment thread')} title={openedThread ? say('plugins.design.ui.commentsOn', 'Comments on {place}', { place: threadLayer }) : say('plugins.design.ui.feedbackOn2', 'Feedback on {place}', { place: threadLayer })} detent="fit"
          onClose={() => setThread(null)}>{threadPopover}</DesignSheet> : null}
        {sheet === 'comments' ? <DesignSheet label={say('plugins.design.ui.comments', 'Comments')} title={say('plugins.design.ui.comments', 'Comments')}
          {...(counted && resolvedCounted ? { count: comments.length } : {})} detent="medium" onClose={() => setSheet(null)}>
          <DesignCommentsList touch threads={comments} onOpen={(threadId) => { setSheet(null); openListedThread(threadId); }} />
        </DesignSheet> : null}
        {sheet === 'layers' ? <DesignSheet label={say('plugins.design.ui.layers', 'Layers')} detent="large" onClose={() => setSheet(null)}>{layersBody}</DesignSheet> : null}
        {sheet === 'inspector' ? <DesignSheet label={say('plugins.design.ui.inspector', 'Inspector')} detent="large" onClose={() => setSheet(null)}>{inspectorBody}</DesignSheet> : null}
        {improveSheet}
        {insertSurface}
        </> : null}
        {sheet === 'share' && share ? <DesignSheet label={say('plugins.design.ui.share', 'Share')} detent="fit" onClose={() => setSheet(null)}>
          <DesignShareChoices choices={share} onChosen={() => setSheet(null)} />
        </DesignSheet> : null}
        {sheet === 'history' && props.history ? <DesignSheet label={say('plugins.design.ui.history', 'History')} title={say('plugins.design.ui.versionHistory', 'Version history')} detent="medium" onClose={() => setSheet(null)}>
          <DesignWorkHistory phone actions={props.history} placements={retainedPlacements} previewHost={historyPreviewHost} selected={historical} setSelected={setHistorySelection} onRestored={() => setSheet(null)} />
        </DesignSheet> : null}
      </>
    );
  }

  const historyBody = historyOpen && props.history ? <div className="dce-history-pane" role="dialog" aria-label={say('plugins.design.ui.history', 'History')}>
    <div className="dce-history-head">
      <b>{say('plugins.design.ui.versionHistory', 'Version history')}</b>
      <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.closeHistory', 'Close History')} onClick={() => setHistoryOpen(false)}><DesignIcon name="x" /></button>
    </div>
    <DesignWorkHistory actions={props.history} placements={retainedPlacements} previewHost={historyPreviewHost} selected={historical} setSelected={setHistorySelection} onRestored={() => setHistoryOpen(false)} />
  </div> : null;
  // The versions take the Inspector's rail while they are open; without that rail they float over the canvas.
  const historyInRail = historyBody !== null && showRightRail && !mainPageOpen;
  const historyPanel = historyBody ? <>
    <div ref={setHistoryPreviewHost} />
    {historyInRail ? null : <div className="dce-flt dce-thread dce-history-popover">{historyBody}</div>}
  </> : null;

  return renderEditor(
    <>
      <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_EDITOR_PARTS_CSS + DESIGN_COLLABORATION_CSS + DESIGN_EFFECTS_CSS + DESIGN_EXPORT_CSS + DESIGN_LIBRARY_CSS + DESIGN_INSERT_CSS + DESIGN_LAYOUT_CSS + DESIGN_BUILT_CSS} />
      {mainPageOpen ? null : figmaInput}
      {studio && (!focus || mainPageOpen || builtOpen) ? (
        <header className={`dce-band${builtOpen && !mainPageOpen ? ' built' : ''}`}>
          {mainPageOpen ? null : builtOpen ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.showPanels', 'Show panels')} title={say('plugins.design.ui.showPanels', 'Show panels')}
            onClick={() => { setPrefs((current) => ({ ...current, focus: false })); pickSurface('design'); }}><DesignIcon name="sidebar" /></button> : <button
            type="button"
            className="dce-ib on"
            aria-label={say('plugins.design.ui.hidePanels', 'Hide panels  ⌘.')}
            title={say('plugins.design.ui.hidePanels', 'Hide panels  ⌘.')}
            onClick={() => setPrefs((current) => ({ ...current, focus: true }))}
          >
            <DesignIcon name="sidebar" />
          </button>}
          <DesignWorkTitle title={props.title} {...(!mainPageOpen && props.place ? { place: props.place } : {})}
            {...(openHistory ? { onHistory: openHistory } : {})} />
          {!mainPageOpen && props.checkout ? <DesignCheckoutIdentity checkout={props.checkout} /> : null}
          {mainPageOpen ? null : surfaceSwitch}
          <span className="sp" />
          {!mainPageOpen && props.checkout ? <span className="dce-checkout-group">
            <DesignCheckoutStatus checkout={props.checkout} />
            <DesignCheckoutFile checkout={props.checkout} />
            {props.onCommitCheckout ? <button type="button" className="dce-btn secondary" onClick={props.onCommitCheckout}>{say('plugins.design.ui.commit', 'Commit…')}</button> : null}
          </span> : null}
          {pageMachine && !mainPageOpen && !builtOpen ? (
            <button type="button" className="dce-btn ghost dce-machine" title={say('plugins.design.ui.pluginRunsOn', 'Plugin runs on {label}', { label: pageMachine.label })}
              aria-label={`${say('plugins.design.ui.pluginRunsOn2', 'Plugin runs on {machine}', { machine: pageMachine.label })}${pageMachine.note ? `, ${pageMachine.note}` : ''}`}
              onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect();
                pageMachine.open({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }); }}>
              <DesignIcon name="laptop" /><span className="dce-machine-label">{pageMachine.label}{pageMachine.note ? <span className="dce-machine-note">{pageMachine.note}</span> : null}</span>
            </button>
          ) : null}
          {!mainPageOpen && !filling && !builtOpen && (props.history || (editable && (props.onUndo || props.onRedo))) ? (
            <span className="dce-undo" role="group" aria-label={say('plugins.design.ui.undoAndRedo', 'Undo and redo')}>
              {editable && (props.onUndo || props.onRedo) ? <>
              <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.undo', 'Undo')} title={say('plugins.design.ui.undoZ', 'Undo  ⌘Z')} aria-keyshortcuts="Meta+Z Control+Z"
                disabled={!undo} onClick={() => void undo?.()}>
                <DesignIcon name="undo" />
              </button>
              <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.redo', 'Redo')} title={say('plugins.design.ui.redoZ', 'Redo  ⇧⌘Z')} aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z"
                disabled={!redo} onClick={() => void redo?.()}>
                <DesignIcon name="redo" />
              </button>
              </> : null}
              {props.history ? <button type="button" className={`dce-ib${historyOpen ? ' on' : ''}`} aria-label={say('plugins.design.ui.history', 'History')} title={say('plugins.design.ui.versionHistory', 'Version history')}
                aria-pressed={historyOpen} onClick={() => setHistoryOpen((open) => !open)}>
                <DesignIcon name="history" />
              </button> : null}
              <i className="dce-dv" />
            </span>
          ) : null}
          {!mainPageOpen ? <>
          {proposalChip}
          {props.frozenPreview ? (
            <span className="dce-frozen"><DesignIcon name="link" size={12} />{say('plugins.design.ui.publicPreviewRevision', 'Public preview · version {revision}', { revision: props.frozenPreview.revision })}</span>
          ) : collaboration ? (
            <DesignPresenceStack viewers={props.presence ?? []} agentName={agent?.name ?? null} />
          ) : null}
          {props.library ? <DesignLibraryUpdates library={props.library} work={work} /> : null}
          {props.onRefine && !builtOpen ? <button type="button" className="dce-btn ghost" onClick={() => { void props.onRefine?.(); }}>{say('plugins.design.ui.refine', 'Refine')}</button> : null}
          {editWithAgent ? <button type="button" className="dce-btn ghost" title={say('plugins.design.ui.editWithAnAgent', 'Edit with an agent')} onClick={editWithAgent}><DesignIcon name="sparkle" />{say('plugins.design.ui.editWithAnAgent', 'Edit with an agent')}</button> : null}
          </> : null}
          {props.history && mainPageOpen ? <button type="button" className="dce-btn ghost" onClick={() => setHistoryOpen(open => !open)}>{say('plugins.design.ui.history', 'History')}</button> : null}
          {share && share.length > 1 ? (
            <DesignMenu
              label={say('plugins.design.ui.share', 'Share')}
              trigger={<><DesignIcon name="share" />{say('plugins.design.ui.share', 'Share')}</>}
              triggerClassName="dce-btn ghost"
              menuClassName="dce-sharemenu"
              align="end"
            >
              {(close) => <DesignShareChoices choices={share} onChosen={close} />}
            </DesignMenu>
          ) : shareNow ? (
            <button type="button" className="dce-btn ghost" title={say('plugins.design.ui.share', 'Share')} onClick={(event) => shareNow(hostControlAnchor(event.currentTarget))}>
              <DesignIcon name="share" />
              {say('plugins.design.ui.share', 'Share')}
            </button>
          ) : null}
          {!mainPageOpen ? <>
          {builtOpen ? null : duplicateButton('dce-btn secondary')}
          {studioMenuAvailable ? (
            <DesignMenu label={say('plugins.design.ui.more', 'More')} align="end" triggerClassName="dce-ib dce-band-more" trigger={<DesignIcon name="more" />}>
              {(close) => <>
                {copyInMenu ? duplicateButton('dce-mi2', close, 'menuitem') : null}
                {historyInMenu ? <button type="button" role="menuitem" className="dce-mi2" onClick={() => { close(); historyInMenu(); }}><DesignIcon name="history" />{say('plugins.design.ui.versionHistory', 'Version history')}</button> : null}
                {checkoutRefreshButton(close, 'dce-mi2')}
                {props.onCommitCheckout && !props.checkout ? <button type="button" role="menuitem" className="dce-mi2" onClick={() => { close(); props.onCommitCheckout?.(); }}><DesignIcon name="repo" />{say('plugins.design.ui.commit', 'Commit…')}</button> : null}
                {figmaInput ? <button type="button" role="menuitem" className="dce-mi2" onClick={() => { close(); importInput.current?.click(); }}><DesignIcon name="upload" />{say('plugins.design.ui.importFigma', 'Import Figma')}</button> : null}
              </>}
            </DesignMenu>
          ) : null}
          {buildAgain ? <button type="button" className="dce-btn primary" onClick={buildAgain}><DesignIcon name="implement" />{say('plugins.design.built.buildAgain', 'Build again')}</button> : null}
          {(placements.length || playing) && !filling && !builtOpen ? (
            <button
              type="button"
              className={`dce-btn ${playing ? 'secondary' : 'ghost'}`}
              aria-pressed={playing}
              title={playing ? say('plugins.design.ui.stopEsc', 'Stop  Esc') : say('plugins.design.ui.playTheFlow', 'Play the flow')}
              onClick={() => (playing ? setPlayTrail([]) : startPlay())}
            >
              {playing ? say('plugins.design.ui.stop', 'Stop') : say('plugins.design.ui.play', 'Play')}
            </button>
          ) : null}
          {live && !playing && !filling && !builtOpen ? <DesignExportMenu disabled={!shownExportPlacement}>{exportBody}</DesignExportMenu> : null}
          {/* Fill keeps its values and rows itself, so it puts its own Export here. */}
          {live && filling ? <span ref={setFillExportSlot} style={{ display: 'contents' }} /> : null}
          </> : null}
        </header>
      ) : null}
      {props.notice}
      {builtPage}
      {mainPageOpen ? <>{props.mainPage}{historyPanel}</> : <>
      {chrome === 'details' ? (
        <header className="dce-dhead">
          {props.onBack ? <button type="button" className="dce-ib" aria-label={props.backLabel ?? say('plugins.design.ui.back', 'Back')} title={props.backLabel ?? say('plugins.design.ui.back', 'Back')}
            onClick={props.onBack}><DesignIcon name="back" /></button> : null}
          <button
            type="button"
            className={`dce-ib${drawer.layers ? ' on' : ''}`}
            aria-label={say('plugins.design.ui.layers', 'Layers')}
            title={say('plugins.design.ui.layers', 'Layers')}
            aria-pressed={drawer.layers}
            onClick={() =>
              setDrawer((current) => ({ ...current, layers: !current.layers }))
            }
          >
            <DesignIcon name="sidebar" />
          </button>
          <span className="facts">
            <b>{props.title}</b>
            <span>
              {nav && nav.shape !== 'none'
                ? [nav.levels.length > 2 ? sayCount(nav.levels[1]?.options.length ?? 0, ['plugins.design.ui.1Step', '1 step'], ['plugins.design.ui.steps', '{count} steps']) : null, sayCount(nav.position.total, ['plugins.design.ui.1Screen', '1 screen'], ['plugins.design.ui.screens', '{count} screens']), nav.variants.length > 1 ? say('plugins.design.ui.variants', '{count} variants', { count: nav.variants.length }) : null].filter(Boolean).join(' · ')
                : sayCount(placements.length, ['plugins.design.ui.1Frame', '1 frame'], ['plugins.design.ui.frames', '{count} frames'])}
            </span>
          </span>
          {editCount ? (
            <span className="dce-edits"><DesignIcon name="pen" size={13} />{say('plugins.design.ui.yourEdits', 'Your edits')} · {sayCount(editCount, ['plugins.design.ui.1Change', '1 change'], ['plugins.design.ui.changes', '{count} changes'])}</span>
          ) : null}
          {props.onRefine && !detailsFoot ? <button type="button" className="dce-btn ghost" onClick={() => { void props.onRefine?.(); }}>{say('plugins.design.ui.refine', 'Refine')}</button> : null}
          {proposalChip}
          <ModeSwitch work={work} modeId={modeId} onMode={setModeId} />
          <button
            type="button"
            className={`dce-ib${drawer.inspector ? ' on' : ''}`}
            aria-label={say('plugins.design.ui.inspector', 'Inspector')}
            title={say('plugins.design.ui.inspector', 'Inspector')}
            aria-pressed={drawer.inspector}
            onClick={() =>
              setDrawer((current) => ({
                ...current,
                inspector: !current.inspector,
              }))
            }
          >
            <DesignIcon name="inspector" />
          </button>
        </header>
      ) : null}
      {chrome === 'details' && nav ? (
        <DesignLevelBar
          nav={nav}
          compact={false}
          showAll={showAll}
          onLevel={(id) => viewFrame(designFrameForLevel(work, id, nav), showAll)}
          onVariant={(id) => viewFrame(id === 'all' ? navFrameId : nav.variants.find((variant) => variant.id === id)?.frameId ?? null, id === 'all')}
          onStep={(delta) => viewFrame(designStepScreen(work, nav, delta), showAll)}
          trailing={
            <>
              {newFrame || addViewport ? (
                <button type="button" className="dce-btn ghost sm" aria-expanded={frameMenu} onClick={() => setFrameMenu((open) => !open)}>
                  <DesignIcon name="plus" />{say('plugins.design.ui.addFrame', 'Add frame')}
                </button>
              ) : null}
              <DesignZoomControl store={store} onFit={() => canvasCommands.current.fit()} onActualSize={() => canvasCommands.current.actualSize()} />
            </>
          }
        />
      ) : null}
      {builtPage ? null : filling ? (
        <DesignFill work={work} title={props.title} controls={props.fill!} copyText={props.copyText} chrome="studio" modeId={modeId} sourceFrameId={activeFrameId ?? undefined} exportSlot={fillExportSlot}
          {...(props.resolveAsset ? { resolveAsset: props.resolveAsset } : {})} {...(props.fonts ? { fonts: props.fonts } : {})}
          modeSwitch={surfaceSwitch} onBack={() => pickSurface('design')} />
      ) : (
      <div className="dce-main">
        {insertSurface}
        {showLeftRail ? (
          <Rail
            side="l"
            width={prefs.left}
            onWidth={(left) => setPrefs((current) => ({ ...current, left }))}
          >
            {layersBody}
          </Rail>
        ) : null}
        {reviewing ? (
          proposalReview
        ) : (
        <Canvas
          store={store}
          work={work}
          placements={placements}
          tokensForFrame={tokensForFrame}
          tool={tool}
          tools={tools}
          compact={chrome === 'details'}
          agent={agent}
          resolveAsset={props.resolveAsset}
          assets={props.rasterMedia?.assets}
          useLinkedPhotoHotlinks={props.useLinkedPhotoHotlinks}
          fonts={props.fonts}
          activeFrameRef={activeFrameRef}
          selectedViewportRef={viewportRef}
          stylesOf={stylesOf}
          paintRequestRef={canvasPaintRef}
          commandsRef={canvasCommands}
          fitted={fittedCanvas}
          frameMenu={frameMenu}
          onFrameMenu={setFrameMenu}
          onSelect={select}
          onEdit={onEdit}
          readOnly={!canEditWork || playing || historyOpen}
          readOnlyFrameIds={readOnlyFrameIds}
          onPress={onPress}
          onDropFiles={dropImages}
          comments={playing ? NO_COMMENTS : comments}
          threadToPosition={threadToPosition}
          openThreadId={thread?.threadId ?? null}
          onOpenThread={openThread}
          feedbackAnchor={threadPopover ? thread : null}
          hideTools={playing || tool === 'draw'}
          variantIndexOf={variantNumber}
          fit={playing ? 'play' : 'page'}
          insets={canvasInsets}
          popoverCover={frameBar && formatsOpen ? DESIGN_FORMATS_POPOVER_WIDTH + 24 : 0}
          selectionKey={JSON.stringify([activeFrameId, selectedViewport?.id, selection])}
          {...(newFrame && !playing ? { onNewFrame: newFrame } : {})}
          {...(addViewport && !playing ? { onAddViewport: addViewport } : {})}
          insert={canvasInsert && !playing ? (
            <DesignQuickInsert key="insert" panelOpen={Boolean(inserting && !inserting.replace)} onShape={canvasInsert.shape} onOpen={() => {
              putToolDown();
              if (!inserting || inserting.replace) setInsertPanel({ fromQuickMenu: true });
            }} />
          ) : null}
        >
          {playing && playFrameId ? (
            <div className="dce-flt dce-playbar" role="status">
              {playTrail.length > 1 ? (
                <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.previousFrame', 'Previous frame')} title={say('plugins.design.ui.previousFrame', 'Previous frame')}
                  onClick={() => setPlayTrail((trail) => trail.slice(0, -1))}>
                  <DesignIcon name="back" />
                </button>
              ) : null}
              <b>{work.nodes[playFrameId]?.title ?? say('plugins.design.ui.frame', 'Frame')}</b>
              <span className="dce-kbd">{say('plugins.design.ui.esc', 'Esc')}</span>
            </div>
          ) : null}
          {frameBar ? <DesignFrameBar viewports={frameBar} right={canvasInsets.right} onOpenChange={setFormatsOpen} /> : null}
          {markupLayer}
          {markupBar}
          {threadPopover}
          {historyPanel}
          {focus ? (
            <button
              type="button"
              className="dce-flt dce-focus"
              onClick={() =>
                setPrefs((current) => ({ ...current, focus: false }))
              }
            >
              <span className="dce-kbd">⌘</span>
              <span className="dce-kbd">.</span>{say('plugins.design.ui.showInterface', 'Show interface')}
            </button>
          ) : null}
          {studio && !focus && !prefs.leftPinned ? (
            <FloatingPanel
              title={say('plugins.design.ui.pagesLayers', 'Pages & layers')}
              rect={prefs.leftFloat}
              onRect={(leftFloat) =>
                setPrefs((current) => ({ ...current, leftFloat }))
              }
              pinIcon="pin"
              pinLabel={say('plugins.design.ui.pinToLeftRail', 'Pin to left rail')}
              onPin={() =>
                setPrefs((current) => ({ ...current, leftPinned: true }))
              }
            >
              {layersBody}
            </FloatingPanel>
          ) : null}
          {studio && !focus && !prefs.rightPinned ? (
            <FloatingPanel
              title={say('plugins.design.ui.inspector', 'Inspector')}
              rect={prefs.rightFloat}
              onRect={(rightFloat) =>
                setPrefs((current) => ({ ...current, rightFloat }))
              }
              pinIcon="pinR"
              pinLabel={say('plugins.design.ui.pinToRightRail', 'Pin to right rail')}
              onPin={() =>
                setPrefs((current) => ({ ...current, rightPinned: true }))
              }
            >
              {inspectorBody}
            </FloatingPanel>
          ) : null}
          {chrome === 'details' && drawer.layers ? (
            <div className="dce-flt dce-drawer l">{layersBody}</div>
          ) : null}
        </Canvas>
        )}
        {chrome === 'details' && drawer.inspector && selectedId ? (
          <div className="dce-dcol">{inspectorBody}</div>
        ) : null}
        {compactRightStrip ? (
          <aside
            className="dce-rail r dce-rail-strip"
            data-testid="design-inspector-strip"
            aria-label={say('plugins.design.ui.inspector', 'Inspector')}
          >
            <button
              type="button"
              className={`dce-ib${inspectorTab === 'style' ? ' on' : ''}`}
              aria-label={say('plugins.design.ui.expandStyleInspector', 'Expand Style inspector')}
              title={say('plugins.design.ui.style', 'Style')}
              onClick={() => {
                setInspectorTab('style');
                setInspectorExpandedOverStrip(true);
              }}
            >
              <DesignIcon name="sidebar" />
            </button>
            <button
              type="button"
              className="dce-ib"
              aria-label={say('plugins.design.ui.expandCodeInspector', 'Expand Code inspector')}
              title={say('plugins.design.ui.code', 'Code')}
              onClick={() => {
                setInspectorTab('export');
                setInspectorExpandedOverStrip(true);
              }}
            >
              <DesignIcon name="pages" />
            </button>
          </aside>
        ) : null}
        {showRightRail ? (
          <Rail
            side="r"
            width={prefs.right}
            onWidth={(right) => setPrefs((current) => ({ ...current, right }))}
          >
            {historyInRail ? historyBody : inspectorBody}
          </Rail>
        ) : null}
      </div>
      )}
      {detailsFoot}
      {improveSheet}
      </>}
    </>
  );
}

/** A rail in flow, resized from its inner edge (200–400; double-click resets). */
function Rail({
  side,
  width,
  onWidth,
  children,
}: {
  side: 'l' | 'r';
  width: number;
  onWidth: (width: number) => void;
  children: ReactNode;
}) {
  const railRef = useRef<HTMLElement>(null);
  const { start: startDrag } = useDesignPointerDrag();
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (event: React.PointerEvent) => {
    const rail = railRef.current;
    if (!rail) return;
    event.preventDefault();
    const startX = event.clientX;
    const start = rail.getBoundingClientRect().width;
    setDragging(true);
    // The rail follows the pointer on its own style; the width commits once, on release.
    const move = (moveEvent: PointerEvent) => {
      const delta = (moveEvent.clientX - startX) * (side === 'l' ? 1 : -1);
      rail.style.width = `${Math.min(RAIL.max, Math.max(RAIL.min, start + delta))}px`;
    };
    startDrag(event.pointerId, move, () => {
      setDragging(false);
      onWidth(Math.round(rail.getBoundingClientRect().width));
    });
  };
  return (
    <aside ref={railRef} className={`dce-rail ${side}`} style={{ width }}>
      {children}
      <span
        className={`dce-grab ${side === 'l' ? 'l' : 'r'}${dragging ? ' on' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={say('plugins.design.ui.resizePanel', 'Resize panel')}
        onPointerDown={onPointerDown}
        onDoubleClick={() => onWidth(side === 'l' ? RAIL.left : RAIL.right)}
      >
        <i />
      </span>
    </aside>
  );
}

/** An unpinned rail: one compact floating panel (move by its bar, resize from any edge or corner, Pin snaps it back). */
function FloatingPanel(props: {
  title: string;
  rect: Rect;
  onRect: (rect: Rect) => void;
  pinIcon: DesignIconName;
  pinLabel: string;
  onPin: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const boundsWidth = useRef(0);
  const paint = (rect: Rect, rightAligned = false) => {
    const panel = ref.current;
    if (!panel) return;
    panel.style.left = rightAligned ? '' : `${rect.x}px`;
    panel.style.right = rightAligned ? `${-rect.x - rect.width}px` : '';
    panel.style.top = `${rect.y}px`;
    panel.style.width = `${rect.width}px`;
    panel.style.height = `${rect.height}px`;
  };
  const restore = () => paint(props.rect, props.rect.x < 0);
  const gesture = useFloatingWindowPointerGesture({
    onPreview: paint,
    onCancel: restore,
    onRelease(next, changed) {
      if (!changed) return restore();
      const rect = next.x < 0 ? { ...next, x: next.x - boundsWidth.current } : next;
      paint(rect, rect.x < 0);
      props.onRect(rect);
    },
  });
  const drag = (kind: 'move' | 'resize', edge?: FloatingWindowResizeEdge) => (event: React.PointerEvent<HTMLElement>) => {
    const panel = ref.current;
    const parent = panel?.parentElement;
    if (!panel || !parent) return;
    const box = panel.getBoundingClientRect();
    const bounds = parent.getBoundingClientRect();
    const rect = { x: box.left - bounds.left, y: box.top - bounds.top, width: box.width, height: box.height };
    const availableRect = { x: 0, y: 0, width: bounds.width, height: bounds.height };
    const headerHeight = header.current?.getBoundingClientRect().height ?? 0;
    if (gesture.start(event, kind, () => ({ rect, availableRect, headerHeight, minWidth: 200, minHeight: 180 }), edge)) {
      boundsWidth.current = bounds.width;
    }
  };
  const { x, y, width, height } = props.rect;
  return (
    <div
      ref={ref}
      className="dce-flt dce-panel"
      role="dialog"
      aria-label={props.title}
      onPointerMove={gesture.move}
      onPointerUp={gesture.finish}
      onPointerCancel={gesture.cancel}
      onLostPointerCapture={gesture.cancel}
      style={{
        left: x < 0 ? undefined : x,
        right: x < 0 ? -x - width : undefined,
        top: y,
        width,
        height,
      }}
    >
      <div ref={header} className="bar" onPointerDown={drag('move')}>
        <span className="gr">
          <DesignIcon name="grip" size={14} />
        </span>
        <b>{props.title}</b>
        <button
          type="button"
          className="dce-ib"
          aria-label={props.pinLabel}
          title={props.pinLabel}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={props.onPin}
        >
          <DesignIcon name={props.pinIcon} />
        </button>
      </div>
      <div className="body">{props.children}</div>
      <FloatingWindowResizeEdges onResizeStart={(event, edge) => drag('resize', edge)(event)} />
      <span
        className="rsz"
        role="separator"
        aria-label={say('plugins.design.ui.resizePanel', 'Resize panel')}
        onPointerDown={drag('resize')}
      >
        <DesignIcon name="resize" size={14} />
      </span>
    </div>
  );
}

/** The Share menu's rows (Studio popover, phone sheet): each names what it shares and how. */
function DesignShareChoices({ choices, onChosen }: { choices: readonly DesignShareChoice[]; onChosen: () => void }) {
  return (
    <>
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          className="dce-mi"
          role="menuitem"
          onClick={(event) => {
            // In the band's Share menu the sheet hangs from the menu's trigger; the phone sheet has none.
            const anchor = hostControlAnchor(event.currentTarget.closest('.dce-crumbw')?.querySelector(':scope > button'));
            onChosen();
            choice.onSelect(anchor);
          }}
        >
          <span className="g"><DesignIcon name={choice.icon} /></span>
          <span className="t">
            <b>{choice.label}</b>
            <em>{choice.description}</em>
          </span>
        </button>
      ))}
    </>
  );
}

/**
 * − Z% ▾ + (Studio pill and Details): one readout that follows the camera outside React, so a pinch or wheel commits
 * nothing; it opens the zoom menu (100%, Fit).
 */
function DesignZoomControl({ store, onFit, onActualSize, side = 'below' }: {
  store: DesignCanvasStore; onFit: () => void; onActualSize: () => void; side?: 'below' | 'above';
}) {
  const label = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const paint = () => {
      const text = designZoomText(store.camera().zoom);
      if (!label.current || label.current.textContent === text) return;
      label.current.textContent = text;
      // The readout is the trigger's name too, so the level is announced with the button.
      label.current.closest('button')?.setAttribute('aria-label', say('plugins.design.ui.zoomLevel', 'Zoom level {text}', { text }));
    };
    paint();
    return store.subscribe('camera', paint);
  }, [store]);
  const zoom = (factor: number) => (event: React.MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.closest('.dce')?.querySelector('.dce-canvas')?.getBoundingClientRect();
    store.zoomAt((box?.width ?? 0) / 2, (box?.height ?? 0) / 2, factor);
  };
  return (
    <div className="dce-zoomctl" role="group" aria-label={say('plugins.design.ui.zoom', 'Zoom')}>
      <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.zoomOut', 'Zoom out')} onClick={zoom(1 / DESIGN_ZOOM_STEP)}><DesignIcon name="minus" /></button>
      <DesignMenu label={say('plugins.design.ui.zoom', 'Zoom')} triggerLabel={say('plugins.design.ui.zoomLevel2', 'Zoom level')} triggerClassName="fit" menuClassName="dce-zoommenu" side={side} align="end"
        trigger={<><span ref={label} className="v" /><DesignIcon name="chevD" size={12} /></>}>
        {(close) => (
          <>
            <button type="button" role="menuitem" className="dce-mi2" onClick={() => { close(); onActualSize(); }}>
              <span className="t">100%</span><span className="dce-kbd">⌘1</span>
            </button>
            <button type="button" role="menuitem" className="dce-mi2" onClick={() => { close(); onFit(); }}>
              <span className="t">{say('plugins.design.ui.fit', 'Fit')}</span><span className="dce-kbd">⌘0</span>
            </button>
          </>
        )}
      </DesignMenu>
      <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.zoomIn', 'Zoom in')} onClick={zoom(DESIGN_ZOOM_STEP)}><DesignIcon name="plus" /></button>
    </div>
  );
}

function DesignAssetImportFolder({ onImport, chooseImport, hasCheckout, onClose }: Readonly<{
  onImport?: DesignCanvasEditorProps['onImportRepoFolder'];
  chooseImport?: DesignCanvasEditorProps['chooseRepoFolderImport'];
  hasCheckout?: DesignCanvasEditorProps['hasRepoFolderCheckout'];
  onClose(): void;
}>) {
  const [checkout, setCheckout] = useState<boolean | { error: string }>(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const [chosenImport, setChosenImport] = useState<typeof onImport>();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string>();
  const lifetime = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void hasCheckout?.(controller.signal).then(result => {
      if (!controller.signal.aborted) setCheckout(result);
    }, reason => {
      if (!controller.signal.aborted) setCheckout({ error: errorMessage(reason,
        say('plugins.design.ui.projectsCouldNotBeListed', 'Projects could not be listed.')) });
    });
    return () => controller.abort();
  }, [hasCheckout, readAttempt]);
  const importer = onImport ?? chosenImport;
  if (importer) return <DesignAssetImportForm onImport={importer} onClose={onClose} />;
  return <div className="dce-libsave-body">
    {checkout === true && chooseImport ? <p className="dce-lbl">{say('plugins.design.ui.repoFolder', 'Repo folder')}</p> : null}
    {typeof checkout === 'object' ? <>
      <p role="alert">{checkout.error}</p>
      <button type="button" className="dce-btn secondary" onClick={() => {
        setCheckout(false);
        setReadAttempt(attempt => attempt + 1);
      }}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button>
    </> : null}
    {error ? <p role="alert">{error}</p> : null}
    {checkout === true && chooseImport ? <button type="button" className="dce-btn secondary" disabled={choosing} onClick={() => {
      const signal = lifetime.current?.signal;
      if (!signal || signal.aborted) return;
      setChoosing(true);
      setError(undefined);
      void chooseImport(signal).then(importFolder => {
        if (!signal.aborted && importFolder) setChosenImport(() => importFolder);
      }, reason => {
        if (!signal.aborted) setError(errorMessage(reason, say('plugins.design.ui.theRepoFolderCouldNot', 'The repo folder could not be imported.')));
      }).finally(() => { if (!signal.aborted) setChoosing(false); });
    }}>{say('plugins.design.ui.chooseCheckout', 'Choose checkout')}</button> : null}
    <button type="button" className="dce-btn ghost" onClick={onClose}>{say('plugins.design.ui.close', 'Close')}</button>
  </div>;
}

function DesignAssetImportForm({ onImport, onClose }: Readonly<{
  onImport: NonNullable<DesignCanvasEditorProps['onImportRepoFolder']>;
  onClose(): void;
}>) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: string } | { dropped: readonly string[] }>();
  return <DesignForm aria-label={say('plugins.design.ui.importAssets', 'Import assets')} className="dce-libsave" onSubmit={form => {
    const data = new FormData(form);
    const path = String(data.get('folder') ?? '').trim();
    const svgMode = data.get('folder-svg-mode') === 'keep-original' ? 'keep-original' : 'editable';
    if (!path || busy) return;
    setBusy(true);
    setFeedback(undefined);
    void onImport(path, svgMode, dropped => {
      if (!form.isConnected) return;
      if (dropped.length) setFeedback({ dropped });
      else onClose();
    }).catch(reason => setFeedback({
      error: errorMessage(reason, say('plugins.design.ui.theRepoFolderCouldNot', 'The repo folder could not be imported.')),
    })).finally(() => setBusy(false));
  }}>
    <div className="dce-libsave-head">
      <h2>{say('plugins.design.ui.importAssets', 'Import assets')}</h2>
      <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.close', 'Close')} onClick={onClose}><DesignIcon name="x" /></button>
    </div>
    <div className="dce-libsave-body">
      <label className="dce-fld">
        <span className="dce-lbl">{say('plugins.design.ui.repoFolder', 'Repo folder')}</span>
        <input name="folder" className="dce-fbox" type="text" placeholder={say('plugins.design.ui.pathRelativeToTheCheckout', 'Path relative to the checkout')} required autoFocus disabled={busy} />
      </label>
      <label className="dce-fld">{say('plugins.design.ui.folderSvgs', 'Folder SVGs')}
        <select name="folder-svg-mode" defaultValue="editable" disabled={busy}>
          <option value="editable">{say('plugins.design.ui.sanitizedSvgArtwork', 'Sanitized SVG artwork')}</option>
          <option value="keep-original">{say('plugins.design.ui.keepOriginal', 'Keep original')}</option>
        </select>
      </label>
      {feedback && 'error' in feedback ? <p role="alert">{feedback.error}</p> : null}
      {feedback && 'dropped' in feedback ? <div role="status">
        <p>{say('plugins.design.ui.dropped', '{count} dropped', { count: feedback.dropped.length })}</p>
        <ul>{feedback.dropped.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </div> : null}
    </div>
    <div className="dce-libsave-foot">
      <button type="submit" className="dce-btn primary" disabled={busy} aria-busy={busy}>{busy ? say('plugins.design.ui.importing', 'Importing…') : say('plugins.design.text.import', 'Import')}</button>
    </div>
  </DesignForm>;
}

function ModeSwitch({
  work,
  modeId,
  onMode,
}: {
  work: DesignWorkV1;
  modeId: string | null;
  onMode: (id: string) => void;
}) {
  if (work.themeModes.length < 2) return null;
  return (
    <div className="dce-dir" role="radiogroup" aria-label={say('plugins.design.ui.mode', 'Mode')}>
      {work.themeModes.map((mode) => (
        <button
          key={mode.id}
          type="button"
          role="radio"
          aria-checked={mode.id === modeId}
          aria-label={mode.name}
          title={mode.name}
          className={mode.id === modeId ? 'on' : ''}
          onClick={() => onMode(mode.id)}
        >
          {mode.kind === 'dark' ? (
            <DesignIcon name="moon" />
          ) : mode.kind === 'light' ? (
            <DesignIcon name="sun" />
          ) : (
            mode.name.slice(0, 1)
          )}
        </button>
      ))}
    </div>
  );
}

const placementUnder = (placements: readonly DesignFramePlacement[], x: number, y: number) => placements.find(placement =>
  x >= placement.x && x <= placement.x + placement.viewport.width && y >= placement.y && y <= placement.y + placement.viewport.height);

type CanvasFit = 'page' | 'phone' | 'play' | 'strip';
type FittedCanvasView = Readonly<{
  pageKey: string;
  fit: CanvasFit;
  width: number;
  height: number;
  camera: ReturnType<DesignCanvasStore['camera']>;
}>;

type CanvasProps = {
  store: DesignCanvasStore;
  work: DesignWorkV1;
  placements: readonly DesignFramePlacement[];
  tokensForFrame(savedModeId?: string): Readonly<Record<string, string>>;
  tool: DesignCanvasTool;
  compact: boolean;
  agent: DesignEditorAgent | null;
  resolveAsset?: (assetId: string) => string | null;
  assets?: DesignRenderInput['assets'];
  useLinkedPhotoHotlinks?: boolean;
  fonts?: readonly DesignFontFace[];
  activeFrameRef: React.MutableRefObject<string | null>;
  /** Set to the canvas paint while it runs, so the Inspector can ask for the resolved size once it mounts. */
  paintRequestRef: React.MutableRefObject<() => void>;
  frameMenu: boolean;
  onFrameMenu: (open: boolean) => void;
  selectedViewportRef: React.MutableRefObject<{ frameId: string; id: string } | undefined>;
  stylesOf: (frameId: string) => DesignStylesOf;
  onSelect: (frameId: string | null, layerIds: readonly string[], viewportId?: string, intent?: 'replace' | 'toggle' | 'add') => void;
  onEdit: (frameId: string, operations: DesignLayerEditV1[], options?: DesignEditOptions) => void;
  onPress: (press: CanvasPress) => void;
  /** Picture files dropped on the canvas, with the point of the frame under them. */
  onDropFiles?: ((files: readonly File[], hit: CanvasPress['hit']) => void) | undefined;
  /** Set to the canvas's own commands while it runs (keyboard zoom, Fit, a Text press's inline edit). */
  commandsRef: React.MutableRefObject<CanvasCommands>;
  fitted: React.MutableRefObject<FittedCanvasView | null>;
  comments: readonly DesignCommentThread[];
  openThreadId: string | null;
  feedbackAnchor: DesignFeedbackAnchor | null;
  threadToPosition?: {
    frameId: string;
    nodeId: string;
    position: (at: { x: number; y: number }) => void;
  } | null;
  onOpenThread: (threadId: string | null, frameId: string, nodeId: string, at: { x: number; y: number }) => void;
  hideTools: boolean;
  /** A frame's variant number when the canvas shows a generated result (its label reads `#2 Split`). */
  variantIndexOf: (frameId: string) => number | null;
  /**
   * page: fit every frame of the page; phone: fit the first phone-width frame to the screen width; play: the played
   * frame alone, centred at its own size, with no canvas grid or frame label.
   */
  /** strip: the frames in a row at one scale above a phone sheet that changes them, the newest in view. */
  fit: CanvasFit;
  /** The tools offered (all when null). */
  tools: ReadonlySet<DesignCanvasTool> | null;
  /** Nothing on the canvas changes the work: no handles, no inline text editing. */
  readOnly: boolean;
  readOnlyFrameIds?: ReadonlySet<string>;
  /** Chrome floating over the canvas, in viewport pixels; frames fit and the selection pans clear of it. */
  insets: DesignCanvasInsets;
  /** What the person just drew, in canvas units: kept clear of that chrome in place of the selection. */
  reveal?: Readonly<{ x: number; y: number; width: number; height: number }>;
  /** The share of the canvas height a phone sheet covers (0 when none is open). */
  sheetCover?: number;
  /** How far an open popover reaches in from the right: frames fit clear of it, the canvas's own chrome stays put. */
  popoverCover?: number;
  /** Changes when the selection does, so a selection under chrome is brought clear. */
  selectionKey: string;
  onNewFrame?: () => void;
  onAddViewport?: (viewport: DesignWorkV1['viewports'][number]) => void;
  /** The editable Studio's Insert menu, beside Text in the tool pill. */
  insert?: ReactNode;
  children?: ReactNode;
};

function Canvas(props: CanvasProps) {
  const { store, work, placements, tokensForFrame } = props;
  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const renderers = useRef(
    new Map<
      string,
      { renderer: DesignFrameRenderer; placement: DesignFramePlacement }
    >(),
  );
  const editing = useRef<{ placementKey: string; layerId: string } | null>(
    null,
  );
  const latest = useRef(props);
  latest.current = props;
  const paintRef = useRef<() => void>(() => undefined);
  const fitRef = useRef<() => void>(() => undefined);
  const pendingEdit = useRef<{ frameId: string; layerId: string } | null>(null);
  const beginPendingEdit = useRef<() => void>(() => undefined);

  const preferredEntry = (frameId: string | null) => {
    const candidates = [...renderers.current.values()].filter(({ placement }) => placement.frameId === frameId);
    const selectedViewport = latest.current.selectedViewportRef.current;
    return preferDesignViewport(candidates, ({ placement }) => placement.viewport,
      selectedViewport?.frameId === frameId ? selectedViewport.id : undefined, latest.current.fit === 'phone');
  };
  // Feedback borrows the selection overlay and camera, leaving the editable selection in the store.
  const canvasSelection = () => {
    const { feedbackAnchor, activeFrameRef } = latest.current;
    const frameId = feedbackAnchor?.frameId ?? activeFrameRef.current;
    const placementKey = feedbackAnchor?.placementKey;
    const entry = (placementKey ? renderers.current.get(placementKey) : undefined) ?? preferredEntry(frameId);
    const [selectedId, ...additional] = store.selection();
    const layerId = feedbackAnchor?.nodeId ?? selectedId;
    return { entry, layerId, additional: feedbackAnchor ? [] : additional, feedbackAnchor,
      node: layerId ? entry?.renderer.layerElement(layerId) : undefined };
  };

  // Frames: one renderer per placement, created once per key and redrawn when the Work or the mode changes.
  // A stable ref callback per placement key, so React re-renders never detach a frame.
  const refCallbacks = useRef(new Map<string, (host: HTMLDivElement | null) => void>());
  const placementsByKey = useRef(new Map<string, DesignFramePlacement>());
  placementsByKey.current = new Map(placements.map((placement) => [placement.key, placement]));
  const hostRef = useCallback(
    (placement: DesignFramePlacement) => {
      const known = refCallbacks.current.get(placement.key);
      if (known) return known;
      const callback = (host: HTMLDivElement | null) => {
        const map = renderers.current;
        const existing = map.get(placement.key);
        if (!host) {
          existing?.renderer.dispose();
          map.delete(placement.key);
          refCallbacks.current.delete(placement.key);
          return;
        }
        if (existing) return;
        map.set(placement.key, {
          renderer: attachDesignFrameRenderer(host, {
            resolveAsset: latest.current.resolveAsset,
            useLinkedPhotoHotlinks: latest.current.useLinkedPhotoHotlinks,
          }),
          placement: placementsByKey.current.get(placement.key) ?? placement,
        });
        // A picture has no size until it has loaded; the selection box follows it then.
        host.shadowRoot?.addEventListener('load', () => latest.current.paintRequestRef.current(), true);
      };
      refCallbacks.current.set(placement.key, callback);
      return callback;
    },
    [],
  );

  useLayoutEffect(() => {
    for (const [key, entry] of renderers.current) {
      const placement = placementsByKey.current.get(key);
      if (!placement) continue;
      entry.placement = placement;
      const { renderer } = entry;
      const frame = work.frames[placement.frameId];
      if (!frame) continue;
      const skip =
        editing.current?.placementKey === placement.key
          ? editing.current.layerId
          : null;
      renderer.render(
        {
          frame,
          width: placement.viewport.width,
          height: placement.viewport.height,
          tokens: tokensForFrame(frame.modeId),
          fonts: props.fonts,
          assets: props.assets,
        },
        { skipLayerId: skip },
      );
    }
    paintRef.current();
    beginPendingEdit.current();
  }, [work, tokensForFrame, placements, props.fonts, props.assets]);

  // The canvas: gestures, world transform, overlays and the zoom readout, all outside React.
  useEffect(() => {
    const viewport = viewportRef.current!;
    const world = worldRef.current!;
    const overlay = overlayRef.current!;
    const selBoxes = [
      document.createElement('div'),
      document.createElement('div'),
    ];
    selBoxes[0]!.className = 'dce-selbox';
    selBoxes[0]!.innerHTML =
      '<i class="h nw" data-design-handle="nw"></i><i class="h ne" data-design-handle="ne"></i><i class="h sw" data-design-handle="sw"></i><i class="h se" data-design-handle="se"></i><em></em>';
    selBoxes[1]!.className = 'dce-selbox twin';
    const extraSelections = document.createElement('div');
    const guideNodes = [document.createElement('div'), document.createElement('div')];
    for (const guide of guideNodes) guide.className = 'dce-snap-guide';
    const marquee = document.createElement('div');
    marquee.className = 'dce-marq';
    const ring = document.createElement('div');
    ring.className = 'dce-ring';
    const hand = document.createElement('div');
    hand.className = 'dce-hand';
    hand.innerHTML =
      '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M3.5 2.5 16 9.6l-5.6 1.5-2.6 5.3L3.5 2.5Z" fill="var(--dce-text)" stroke="var(--dce-base)" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="plate"></span>';
    const pinLayer = document.createElement('div');
    const gradientLayer = document.createElement('div');
    gradientLayer.className = 'dce-gv';
    let gradientFocus: { frameId: string; layerId: string; kind: 'mask' | 'progressive' } | undefined;
    let pins: { comment: DesignCommentThread; button: HTMLButtonElement; point?: { x: number; y: number } }[] = [];
    let comments: readonly DesignCommentThread[] | undefined;
    overlay.append(pinLayer);
    overlay.append(selBoxes[0]!, selBoxes[1]!, extraSelections, ...guideNodes, marquee, ring, hand, gradientLayer);

    const stopPinGesture = (event: Event) => event.stopPropagation();
    const openPin = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      const pin = pins.find(pin => pin.button === button);
      if (pin?.point) {
        const { id, frameId, nodeId } = pin.comment;
        latest.current.onOpenThread(id, frameId, nodeId, pin.point);
      }
    };
    pinLayer.addEventListener('pointerdown', stopPinGesture);
    pinLayer.addEventListener('click', openPin);

    function syncOverlays() {
      if (comments !== latest.current.comments) {
        comments = latest.current.comments;
        const onLayer = new Map<string, number>();
        pins = comments.filter(comment => !comment.resolved && !comment.unpinned).map(comment => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'dce-pin';
          // Several comments on one layer stand below each other, one pin's height apart.
          const layer = `${comment.frameId}/${comment.nodeId}`;
          const above = onLayer.get(layer) ?? 0;
          onLayer.set(layer, above + 1);
          if (above) button.style.marginTop = `${above * 28}px`;
          const author = comment.messages[0]?.author;
          button.setAttribute('aria-label', say('plugins.design.ui.commentByOn', 'Comment by {someone} on {where}', { someone: author?.name ?? say('plugins.design.ui.someone', 'someone'), where: comment.where }));
          const face = document.createElement('span');
          // An agent's or a review's note carries the agent mark, as its row in Comments does.
          if (author?.agent) {
            face.className = 'agent';
            face.innerHTML = designIconMarkup('sparkle', 11);
          } else {
            const showInitials = () => {
              face.className = '';
              face.style.background = author?.color ?? 'var(--dce-accent)';
              face.textContent = author?.initials ?? '';
            };
            if (author?.avatarUrl) {
              face.className = 'dce-av';
              const photo = document.createElement('img');
              photo.onerror = showInitials;
              photo.src = author.avatarUrl;
              photo.alt = '';
              face.append(photo);
            } else showInitials();
          }
          button.append(face);
          const messages = Math.max(comment.messageCount ?? 0, comment.messages.length);
          if (messages > 1) {
            const count = document.createElement('em');
            count.textContent = String(messages);
            button.append(count);
          }
          return { comment, button };
        });
        pinLayer.replaceChildren(...pins.map(({ button }) => button));
      }
    }

    const placementOf = (event: Event): string | null => {
      for (const target of event.composedPath()) {
        if (target instanceof HTMLElement && target.dataset.dcePlacement)
          return target.dataset.dcePlacement;
      }
      return null;
    };
    const entry = (key: string | null) =>
      key ? (renderers.current.get(key) ?? null) : null;
    type RenderEntry = NonNullable<ReturnType<typeof entry>>;
    let pressed: RenderEntry | null = null;
    // The layer the latest press hit, decided before the gesture captured the pointer (see onDoubleClick).
    let pressHit: { key: string; layerId: string } | null = null;
    let gestureEntry: RenderEntry | null = null;
    let hitMatchesSelection = false;
    const activeEntry = () => preferredEntry(latest.current.activeFrameRef.current) ?? null;
    const viewportBox = () => viewport.getBoundingClientRect();
    const boxOf = (element: Element, v: Pick<DOMRect, 'left' | 'top'> = viewportBox()) => {
      const r = element.getBoundingClientRect();
      return {
        x: r.left - v.left,
        y: r.top - v.top,
        width: r.width,
        height: r.height,
      };
    };
    const commentPoint = ({ x, y, width }: ReturnType<typeof boxOf>) => ({ x: x + width, y });
    const place = (
      element: HTMLElement,
      box: { x: number; y: number; width: number; height: number },
      inset = 0,
    ) => {
      element.style.display = element === hand ? 'flex' : 'block';
      element.style.left = `${box.x - inset}px`;
      element.style.top = `${box.y - inset}px`;
      if (element !== hand) {
        element.style.width = `${box.width + inset * 2}px`;
        element.style.height = `${box.height + inset * 2}px`;
      }
    };

    // The Inspector's sizing fields show the size the selection resolves to, written here beside the readout.
    const editorRoot = viewport.closest('.dce') ?? viewport.ownerDocument;
    const paintResolved = (width: number | null, height: number | null) => {
      for (const target of editorRoot.querySelectorAll<HTMLElement>('[data-dce-resolved]')) {
        const size = target.dataset.dceResolved === 'width' ? width : height;
        const text = size === null ? '' : String(Math.round(size));
        if (target.textContent !== text) target.textContent = text;
      }
    };
    const paint = () => {
      let viewportRect: DOMRect | undefined;
      const measure = (element: Element) => boxOf(element, viewportRect ??= viewportBox());
      const { entry: current, node, layerId, additional, feedbackAnchor } = canvasSelection();
      selBoxes[0]!.toggleAttribute('data-feedback', Boolean(feedbackAnchor));
      if (feedbackAnchor) {
        const frame = latest.current.work.frames[feedbackAnchor.frameId];
        if (node && frame) {
          place(selBoxes[0]!, measure(node), 3);
          selBoxes[0]!.querySelector('em')!.textContent = designLayerName(frame, feedbackAnchor.nodeId);
        } else selBoxes[0]!.style.display = 'none';
        selBoxes[1]!.style.display = 'none';
      } else if (node && current) {
        const box = measure(node);
        place(selBoxes[0]!, box, 3);
        const geometry = store.geometry();
        const zoom = store.camera().zoom;
        const em = selBoxes[0]!.querySelector('em')!;
        const width =
          geometry?.layerId === layerId ? geometry.width : box.width / zoom;
        const height =
          geometry?.layerId === layerId ? geometry.height : box.height / zoom;
        const frame = latest.current.work.frames[current.placement.frameId];
        const lock = frame && layerId ? designLayerLockFor(frame.layerTree, layerId) : undefined;
        const size = `${Math.round(width)} × ${Math.round(height)}`;
        // The card's own words for a part the person protected.
        em.textContent = !lock ? size : `${size} · ${lock === 'full' ? say('plugins.design.ui.keptUnchanged', 'Kept unchanged') : say('plugins.design.ui.positionStyleLocked', 'Position & style locked')}`;
        paintResolved(width, height);
        const twin = [...renderers.current.values()].find(
          ({ placement }) =>
            placement.frameId === current.placement.frameId &&
            placement.key !== current.placement.key,
        );
        const twinNode = twin?.renderer.layerElement(layerId);
        const twinHost = twinNode ? (twinNode.getRootNode() as ShadowRoot).host : null;
        const twinBox = twinNode && twinHost ? measure(twinNode) : null;
        const frameBox = twinHost ? measure(twinHost) : null;
        // A twin scrolled past its frame's edge is not drawn outside the frame.
        if (twinBox && frameBox && twinBox.y < frameBox.y + frameBox.height && twinBox.y + twinBox.height > frameBox.y)
          place(selBoxes[1]!, twinBox, 3);
        else selBoxes[1]!.style.display = 'none';
      } else {
        selBoxes[0]!.style.display = 'none';
        selBoxes[1]!.style.display = 'none';
        paintResolved(null, null);
      }
      for (const handle of selBoxes[0]!.querySelectorAll<HTMLElement>('[data-design-handle]')) {
        handle.hidden = Boolean(feedbackAnchor) || additional.length > 0;
      }
      // The Inspector can focus a fade even when a Fill occupies the same layer.
      let gradient: ReturnType<typeof parseDesignGradient> = undefined;
      let target: DesignGradientTarget | undefined;
      let gradientBox: ReturnType<typeof measure> | undefined;
      const frameId = current?.placement.frameId;
      if (!feedbackAnchor && gradientFocus && (gradientFocus.frameId !== frameId || gradientFocus.layerId !== layerId)) gradientFocus = undefined;
      const tree = frameId ? latest.current.work.frames[frameId]?.layerTree : undefined;
      const selectedLayer = tree && layerId ? tree.nodes[layerId] : undefined;
      const zoomNow = store.camera().zoom;
      if (!feedbackAnchor && tree && node && selectedLayer?.kind === 'element' && current && layerId && !additional.length && !latest.current.readOnly) {
        const stylesOf = latest.current.stylesOf(current.placement.frameId);
        const parse = (css: string | undefined, box: ReturnType<typeof measure>, layer: typeof selectedLayer, property: string) => {
          const size = { width: box.width / zoomNow, height: box.height / zoomNow };
          return placeAuthoredDesignGradient(parseDesignGradient(css?.replace(/\s*!important\s*$/iu, ''), size),
            layer.attributes[DESIGN_GRADIENT_VECTOR_ATTRIBUTE], property, size);
        };
        const bandId = gradientFocus?.kind === 'progressive' ? designProgressiveBlurOf(tree, layerId)?.bandId : undefined;
        const band = bandId ? tree.nodes[bandId] : undefined;
        const bandNode = bandId ? current.renderer.layerElement(bandId) : undefined;
        if (bandId && band?.kind === 'element' && bandNode) {
          gradientBox = measure(bandNode);
          gradient = parse(designMaskGradientCss(stylesOf(bandId, band)), gradientBox, band, 'mask-image');
          target = { layerId: bandId, kind: 'progressive' };
        } else {
          gradientBox = measure(node);
          const authored = stylesOf(layerId, selectedLayer);
          if (gradientFocus?.kind !== 'mask') {
            for (const property of DESIGN_FILL_GRADIENT_PROPERTIES) {
              gradient = parse(authored[property], gradientBox, selectedLayer, property);
              if (gradient) { target = { layerId, kind: 'fill', property }; break; }
            }
          }
          if (!gradient) {
            gradient = parse(designMaskGradientCss(authored), gradientBox, selectedLayer, 'mask-image');
            target = { layerId, kind: 'mask' };
          }
        }
      }
      paintDesignGradientHandles(gradientLayer, gradient, target, gradientBox ?? { x: 0, y: 0, width: 0, height: 0 },
        { width: (gradientBox?.width ?? 0) / zoomNow, height: (gradientBox?.height ?? 0) / zoomNow });
      const extraNodes = current ? additional.flatMap(id => {
        const node = current.renderer.layerElement(id);
        const twins = [...renderers.current.values()].filter(({ placement }) =>
          placement.frameId === current.placement.frameId && placement.key !== current.placement.key);
        return node ? [{ node, twin: false }, ...twins.flatMap(({ renderer }) => {
          const twin = renderer.layerElement(id);
          if (!twin) return [];
          const host = (twin.getRootNode() as ShadowRoot).host;
          const clip = measure(host);
          const box = measure(twin);
          return box.y < clip.y + clip.height && box.y + box.height > clip.y ? [{ node: twin, twin: true }] : [];
        })] : [];
      }) : [];
      while (extraSelections.children.length > extraNodes.length) extraSelections.lastElementChild?.remove();
      for (const [index, { node, twin }] of extraNodes.entries()) {
        const outline = extraSelections.children[index] as HTMLElement | undefined ?? document.createElement('div');
        outline.className = twin ? 'dce-selbox twin' : 'dce-selbox';
        if (!outline.parentElement) extraSelections.append(outline);
        place(outline, measure(node), 3);
      }
      const rect = store.marquee();
      if (rect) place(marquee, rect);
      else marquee.style.display = 'none';
      syncOverlays();
      const thread = latest.current.threadToPosition;
      if (thread) {
        const node = preferredEntry(thread.frameId)?.renderer.layerElement(thread.nodeId);
        if (node) thread.position(commentPoint(measure(node)));
      }
      for (const pin of pins) {
        const { comment, button } = pin;
        const host = preferredEntry(comment.frameId);
        const pinned = host?.renderer.layerElement(comment.nodeId);
        pin.point = pinned ? designPinPoint(measure(pinned), measure((pinned.getRootNode() as ShadowRoot).host)) : undefined;
        button.style.display = pin.point ? '' : 'none';
        if (!pin.point) continue;
        button.classList.toggle('on', latest.current.openThreadId === comment.id);
        button.style.left = `${pin.point.x}px`;
        button.style.top = `${pin.point.y}px`;
      }
      const agent = latest.current.agent;
      const agentEntry = agent
        ? [...renderers.current.values()].find(
            ({ placement }) =>
              placement.frameId === agent.frameId && placement.primary,
          )
        : null;
      const agentNode =
        agent && agentEntry
          ? agentEntry.renderer.layerElement(agent.layerId)
          : null;
      if (agent && agentNode) {
        const box = measure(agentNode);
        place(ring, box, 5);
        place(hand, {
          x: box.x + box.width - 12,
          y: box.y + box.height - 8,
          width: 0,
          height: 0,
        });
        hand.querySelector('.plate')!.textContent = agent.name.slice(0, 1);
        hand.setAttribute('aria-label', `${agent.name}: ${agent.activity}`);
      } else {
        ring.style.display = 'none';
        hand.style.display = 'none';
      }
    };
    paintRef.current = paint;
    latest.current.paintRequestRef.current = paint;

    const paintGuides = () => {
      const { x, y, zoom } = store.camera();
      const guides = store.guides();
      for (const [index, node] of guideNodes.entries()) {
        const guide = guides[index];
        if (!guide) {
          node.style.display = 'none';
          continue;
        }
        const vertical = guide.axis === 'x';
        // Whole viewport pixels and a 1px stroke, so a guide stays one crisp line at any zoom or camera offset.
        const length = Math.max(1, Math.round((guide.to - guide.from) * zoom));
        place(node, {
          x: Math.round(x + (vertical ? guide.at : guide.from) * zoom),
          y: Math.round(y + (vertical ? guide.from : guide.at) * zoom),
          width: vertical ? 1 : length, height: vertical ? length : 1,
        });
      }
    };
    const unbindWorld = bindWorldTransform(world, store);
    const unsubscribers = [
      ...(['camera', 'selection', 'geometry', 'marquee'] as const).map(channel => store.subscribe(channel, paint)),
      store.subscribe('guides', paintGuides), store.subscribe('camera', paintGuides),
    ];

    function selectPlacement(current: RenderEntry | null, ids: readonly string[], intent: 'replace' | 'toggle' | 'add') {
      latest.current.onSelect(current?.placement.frameId ?? null, ids, current?.placement.viewport.id, intent);
    }

    /** A drawn layer's authored styles and the position styles a move rewrites (computed first, as the layer draws). */
    function drawnStyles(current: RenderEntry, layerId: string) {
      const frameId = current.placement.frameId;
      const layer = latest.current.work.frames[frameId]?.layerTree.nodes[layerId];
      const node = current.renderer.layerElement(layerId);
      if (!node || layer?.kind !== 'element') return undefined;
      const authored = latest.current.stylesOf(frameId)(layerId, layer);
      const computed = node.ownerDocument.defaultView?.getComputedStyle(node);
      const position = Object.fromEntries(['position', 'left', 'top', 'right', 'bottom', 'translate', 'rotate'].map(property => [
        property, computed?.getPropertyValue(property) || authored[property]?.replace(/\s*!important\s*$/iu, '') || '',
      ]));
      return { node, authored, position };
    }

    const detachGestures = attachDesignCanvasGestures({
      viewport,
      store,
      isChrome: event => isDesignEditableEvent(event) || event.composedPath().some(target =>
        // The slot takes its own press; a wheel, a pan or a drawing tool over it still reaches the canvas.
        target instanceof Element && (target.matches('.dce-flt, .dce-canvas-empty')
          || (event.type === 'pointerdown' && event.button === 0 && store.tool() === 'select' && target.matches('.dce-addvp')))),
      hitTest: event => {
        const hit = entry(placementOf(event));
        const found = hit?.renderer.layerIdAt(event) ?? null;
        if (event.type === 'pointerdown') {
          pressed = hit;
          pressHit = hit && found ? { key: hit.placement.key, layerId: found } : null;
          gestureEntry = hit;
          const current = activeEntry();
          hitMatchesSelection = Boolean(found && hit && current?.placement.frameId === hit.placement.frameId);
          if (found && hit && hitMatchesSelection && current !== hit && store.selection().includes(found)) {
            selectPlacement(hit, store.selection(), 'replace');
            paint();
          }
        }
        return found;
      },
      beginResize: () => { gestureEntry = activeEntry(); },
      selectionMatchesHit: () => hitMatchesSelection,
      canWrite: () => !latest.current.readOnly,
      layerElement: layerId => (gestureEntry ??= activeEntry())?.renderer.layerElement(layerId) ?? null,
      layerStyles: layerId => {
        const current = gestureEntry;
        const drawn = current ? drawnStyles(current, layerId) : undefined;
        if (!drawn) return {};
        // A used style gives every inset in pixels. An edge the design left open stays open, so a resize holds the
        // edge the layer is placed from.
        const typed = drawn.node.computedStyleMap?.();
        const open = (property: string) => typed ? String(typed.get(property)) === 'auto' : !drawn.authored[property];
        return Object.fromEntries([
          ...Object.entries(drawn.position),
          ...([['left', 'right'], ['top', 'bottom']] as const).flatMap(([leading, trailing]) =>
            open(leading) && !open(trailing) ? [[leading, 'auto']] : []),
          // Gradient handles edit the authored gradient (computed values resolve tokens and lose the authored form).
          ...DESIGN_GRADIENT_PROPERTIES.flatMap(property => drawn.authored[property] === undefined ? []
            : [[property, drawn.authored[property]!.replace(/\s*!important\s*$/iu, '')]]),
        ]);
      },
      snapSiblings: nodes => {
        const parents = new Set(nodes.map(node => node.parentElement));
        const selected = new Set(nodes);
        return Array.from(parents).flatMap(parent => [...(parent?.children ?? [])].filter(node =>
          node.hasAttribute(DESIGN_LAYER_ATTRIBUTE) && !selected.has(node) && !nodes.some(other => other.contains(node))));
      },
      layersInRect: rect => {
        const viewportRect = viewportBox();
        const candidates = pressed ? [pressed] : [...renderers.current.values()];
        for (const current of candidates) {
          const picked: Element[] = [];
          for (const child of current.renderer.frameRoot().querySelectorAll(`[${DESIGN_LAYER_ATTRIBUTE}]`)) {
            const box = boxOf(child, viewportRect);
            if (box.width > 0 && box.height > 0 && box.x >= rect.x && box.y >= rect.y
                && box.x + box.width <= rect.x + rect.width && box.y + box.height <= rect.y + rect.height
                && !picked.some(parent => parent.contains(child))) picked.push(child);
          }
          if (picked.length) {
            pressed = current;
            return picked.map(node => node.getAttribute(DESIGN_LAYER_ATTRIBUTE)!);
          }
        }
        return [];
      },
      onSelect: (ids, intent) => {
        selectPlacement(pressed, ids, intent);
        paint();
      },
      onCommit: (change: DesignCanvasCommit) => {
        const current = gestureEntry;
        gestureEntry = null;
        if (!current || latest.current.readOnly) return;
        latest.current.onEdit(current.placement.frameId, change.changes.flatMap(({ layerId, styles, attributes }): DesignLayerEditV1[] => [
          { op: 'set_styles', nodeId: layerId, styles },
          ...(attributes ? [{ op: 'set_attributes' as const, nodeId: layerId, attributes }] : []),
        ]));
      },
      onToolPress: ({ tool, layerId, x, y }) => {
        openedField = tool === 'text' || tool === 'comment';
        const under = pressed?.placement ?? placementUnder(latest.current.placements, x, y);
        if (tool === 'comment') {
          // Between the layers, a comment is about the frame as a whole: its outermost layer, as on a shared preview.
          const nodeId = layerId ?? (under ? latest.current.work.frames[under.frameId]?.layerTree.roots[0] : undefined);
          const node = layerId ? pressed?.renderer.layerElement(layerId) : null;
          const camera = store.camera();
          if (under && nodeId) {
            latest.current.onPress({
              tool, frameId: under.frameId, layerId: nodeId, placementKey: under.key,
              at: node ? commentPoint(boxOf(node)) : { x: x * camera.zoom + camera.x, y: y * camera.zoom + camera.y },
            });
            return;
          }
        }
        latest.current.onPress({
          tool, frameId: pressed?.placement.frameId ?? null, layerId,
          hit: under ? { frameId: under.frameId, x: x - under.x, y: y - under.y } : null,
        });
      },
    });

    // The browser focuses the canvas on the mousedown that follows a press; a text just placed or a comment just opened keeps the keyboard.
    // On the document: a phone sheet has already slid under the pointer by then.
    let openedField = false;
    const keepOpenedFieldFocus = (event: MouseEvent) => {
      if (openedField) event.preventDefault();
      openedField = false;
    };
    // Double-click a text layer (or place one with Text) to type into it; the renderer leaves it alone until it ends.
    let inlineEdit: { finish: () => void; detach: () => void } | undefined;
    // The gesture captures each press's pointer, so a browser dispatches the dblclick at the canvas and the layer is
    // not in its event path; the second press already resolved that layer, so the double-click consumes it.
    const onDoubleClick = (event: MouseEvent) => {
      const key = placementOf(event);
      const layerId = entry(key)?.renderer.layerIdAt(event);
      if (key && layerId) beginTextEdit(key, layerId, false);
      else if (pressHit) beginTextEdit(pressHit.key, pressHit.layerId, false);
    };
    const beginTextEdit = (key: string, layerId: string, selectAll: boolean) => {
      const current = entry(key);
      if (latest.current.readOnly || !current || latest.current.readOnlyFrameIds?.has(current.placement.frameId)) return false;
      const frame = latest.current.work.frames[current.placement.frameId];
      const layer = frame?.layerTree.nodes[layerId];
      if (layer?.kind !== 'element' || layer.children.length !== 1) return false;
      const opened = frame?.layerTree.nodes[layer.children[0]!];
      if (!frame || opened?.kind !== 'text') return false;
      const node = current.renderer.layerElement(layerId) as HTMLElement | null;
      if (!node) return false;
      if (editing.current?.placementKey === key && editing.current.layerId === layerId) return true;
      inlineEdit?.finish();
      const before = node.textContent ?? '';
      editing.current = { placementKey: key, layerId };
      node.setAttribute('contenteditable', 'plaintext-only');
      node.focus();
      if (selectAll) node.ownerDocument.getSelection()?.selectAllChildren(node);
      const detach = () => {
        node.removeEventListener('blur', finish);
        node.removeEventListener('keydown', onKey);
        node.removeAttribute('contenteditable');
        editing.current = null;
        inlineEdit = undefined;
      };
      const finish = () => {
        const text = node.textContent ?? '';
        detach();
        if (text === before) return;
        const now = latest.current.work.frames[current.placement.frameId]?.layerTree.nodes[layer.children[0]!];
        const changedMeanwhile = now?.kind === 'text' && now.text !== opened.text && now.text !== text;
        latest.current.onEdit(current.placement.frameId, [
          { op: 'set_text', nodeId: layer.children[0]!, text },
        ], changedMeanwhile ? { textChangedMeanwhile: true } : undefined);
      };
      // Escape ends typing and keeps the text; the next Escape clears the selection.
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        finish();
        node.blur();
      };
      inlineEdit = { detach, finish };
      node.addEventListener('blur', finish);
      node.addEventListener('keydown', onKey);
      return true;
    };
    // A Text press asks for an edit before its layer is drawn: it starts on the first paint that has the layer.
    beginPendingEdit.current = () => {
      const pending = pendingEdit.current;
      if (!pending) return;
      const host = preferredEntry(pending.frameId);
      if (host && beginTextEdit(host.placement.key, pending.layerId, true)) pendingEdit.current = null;
    };
    const commands: CanvasCommands = {
      zoomBy: (factor) => {
        const box = viewportBox();
        store.zoomAt(box.width / 2, box.height / 2, factor);
      },
      fit: () => fitRef.current(),
      actualSize: () => zoomToActualSize(store, viewportBox()),
      editText: (frameId, layerId) => {
        pendingEdit.current = { frameId, layerId };
        beginPendingEdit.current();
      },
      focusGradient: (frameId, layerId, kind) => {
        gradientFocus = gradientFocus?.frameId === frameId && gradientFocus.layerId === layerId && gradientFocus.kind === kind
          ? undefined : { frameId, layerId, kind };
        paint();
      },
      measureMove: (frameId, layerId, parentId) => {
        const current = preferredEntry(frameId);
        if (!current) return;
        const drawn = drawnStyles(current, layerId);
        const target = parentId ? current.renderer.layerElement(parentId) : current.renderer.frameRoot();
        if (!drawn || !target) return;
        const { node, position } = drawn;
        const parent = node.parentElement;
        if (!parent || target === parent || node.contains(target)) return;
        // The layout of a flow child belongs to its new container. A placed layer keeps its canvas pose.
        if (position.position !== 'absolute' && position.position !== 'fixed') return;
        const before = node.getBoundingClientRect();
        const angle = parentAngle(designParentAxes(node));
        const own = designRotationOf(position);
        const next = node.nextSibling;
        const original: DesignLayerPreviewOriginals = new Map();
        try {
          // Measure in the actual containing block so CSS insets, origins, translations and borders stay browser-owned.
          target.append(node);
          const axes = designParentAxes(node);
          const delta = angle - parentAngle(axes);
          const rotate = own !== undefined && delta ? designRotationPatch(own + delta).rotate : undefined;
          if (rotate) paintDesignLayerPreview(node, { rotate }, original);
          const after = node.getBoundingClientRect();
          const { zoom } = store.camera();
          const dx = (before.left - after.left + (before.width - after.width) / 2) / zoom;
          const dy = (before.top - after.top + (before.height - after.height) / 2) / zoom;
          return { layerId, styles: position, dx, dy, axes, rotate: rotate ?? undefined };
        } finally {
          restoreDesignLayerPreview(node, original);
          parent.insertBefore(node, next);
        }
      },
      measure: (layerIds, space = 'canvas') => {
        const current = activeEntry();
        if (!current) return [];
        const { zoom } = store.camera();
        const measuredBox = (node: HTMLElement | SVGElement, origin: Pick<DOMRect, 'left' | 'top'>) => {
          if (space !== 'mask') return boxOf(node, origin);
          // The projected HTML paint will apply the transform itself. Measure the layout box before that transform.
          const original: DesignLayerPreviewOriginals = new Map();
          try {
            paintDesignLayerPreview(node, { transform: 'none', translate: 'none', rotate: 'none', scale: 'none' }, original);
            return boxOf(node, origin);
          } finally {
            restoreDesignLayerPreview(node, original);
          }
        };
        const measureFrom = (origin: Pick<DOMRect, 'left' | 'top'>) => layerIds.flatMap(layerId => {
          const drawn = drawnStyles(current, layerId);
          if (!drawn) return [];
          const box = measuredBox(drawn.node, origin);
          return [{ layerId, styles: drawn.position, axes: space === 'canvas' ? designParentAxes(drawn.node) : undefined,
            box: { x: box.x / zoom, y: box.y / zoom, width: box.width / zoom, height: box.height / zoom } }];
        });
        if (space === 'canvas') return measureFrom(viewportBox());
        const first = layerIds[0] && current.renderer.layerElement(layerIds[0]);
        if (!first) return [];
        // Group and Mask need the siblings' bounds in their containing block. Cancel the ancestors' axes on the
        // frame while measuring. Group keeps each member's own transform, and Mask measures its layout box.
        const parent = (first instanceof HTMLElement ? first.offsetParent : null) ?? current.renderer.frameRoot();
        const axes = designParentAxes(first);
        const host = (first.getRootNode() as ShadowRoot).host as HTMLElement;
        const original: DesignLayerPreviewOriginals = new Map();
        try {
          if (axes) paintDesignLayerPreview(host, { transform: `matrix(${axes.a},${axes.b},${axes.c},${axes.d},0,0)` }, original);
          const box = parent.getBoundingClientRect();
          return measureFrom({
            left: box.left + (parent.clientLeft - parent.scrollLeft) * zoom,
            top: box.top + (parent.clientTop - parent.scrollTop) * zoom,
          });
        } finally {
          restoreDesignLayerPreview(host, original);
        }
      },
    };
    latest.current.commandsRef.current = commands;
    // A press on the bare canvas takes keyboard focus, so V / F / T / P / C / Esc and ⌘± reach the editor in the frame.
    // One that opened a field leaves it there: a phone sheet's field is outside the canvas.
    const takeFocus = (event: PointerEvent) => {
      if (openedField || isDesignEditableEvent(event)) return;
      if (event.composedPath().some((target) => target instanceof Element && target.matches('.dce-flt, input, textarea, [contenteditable]'))) return;
      const active = viewport.ownerDocument.activeElement;
      if (!active || !viewport.contains(active)) viewport.focus({ preventScroll: true });
    };
    viewport.addEventListener('pointerdown', takeFocus);
    viewport.ownerDocument.addEventListener('mousedown', keepOpenedFieldFocus, true);
    viewport.addEventListener('dblclick', onDoubleClick);
    const fonts = viewport.ownerDocument.fonts;
    fonts?.addEventListener('loadingdone', paint);
    paint();
    return () => {
      inlineEdit?.detach();
      pinLayer.removeEventListener('pointerdown', stopPinGesture);
      pinLayer.removeEventListener('click', openPin);
      fonts?.removeEventListener('loadingdone', paint);
      viewport.removeEventListener('dblclick', onDoubleClick);
      viewport.removeEventListener('pointerdown', takeFocus);
      viewport.ownerDocument.removeEventListener('mousedown', keepOpenedFieldFocus, true);
      beginPendingEdit.current = () => undefined;
      if (latest.current.commandsRef.current === commands) latest.current.commandsRef.current = NO_COMMANDS;
      detachGestures();
      unbindWorld();
      for (const unsubscribe of unsubscribers) unsubscribe();
      overlay.replaceChildren();
      paintRef.current = () => undefined;
      if (latest.current.paintRequestRef.current === paint) latest.current.paintRequestRef.current = () => undefined;
    };
  }, [store]);

  const feedbackFrame = props.feedbackAnchor?.frameId;
  const feedbackLayer = props.feedbackAnchor?.nodeId;
  const feedbackPlacement = props.feedbackAnchor?.placementKey;
  useLayoutEffect(() => paintRef.current(), [props.selectionKey, feedbackFrame, feedbackLayer, feedbackPlacement]);

  /**
   * The selection in design pixels, cut to the part its frame shows. Measured against the frame's host, so it holds
   * whatever transform the world carries right now (a first fit runs before the world transform is bound).
   */
  const selectionInDesign = () => {
    const { entry, node } = canvasSelection();
    const host = node ? (node.getRootNode() as ShadowRoot).host : null;
    if (!entry || !node || !host) return null;
    const { placement } = entry;
    const hostBox = host.getBoundingClientRect();
    const nodeBox = node.getBoundingClientRect();
    const scale = hostBox.width / placement.viewport.width || 1;
    const clip = (value: number, size: number) => Math.max(0, Math.min(size, value / scale));
    const left = clip(nodeBox.left - hostBox.left, placement.viewport.width);
    const right = clip(nodeBox.right - hostBox.left, placement.viewport.width);
    const top = clip(nodeBox.top - hostBox.top, placement.viewport.height);
    const bottom = clip(nodeBox.bottom - hostBox.top, placement.viewport.height);
    return { x: placement.x + left, y: placement.y + top, width: right - left, height: bottom - top };
  };
  const clearInsets = { ...props.insets, right: props.insets.right + (props.popoverCover ?? 0) };
  /** The one place a selection is brought clear of floating chrome: after a fit, and whenever chrome opens over it. */
  const revealSelection = (mark = props.reveal) => {
    const viewport = viewportRef.current;
    const box = viewport?.getBoundingClientRect();
    const design = mark ?? selectionInDesign();
    if (!box || box.width === 0 || !design || (!mark && design.width === 0)) return;
    const camera = store.camera();
    const insets = clearInsets;
    const next = designClearCamera(
      camera,
      { x: camera.x + design.x * camera.zoom, y: camera.y + design.y * camera.zoom, width: design.width * camera.zoom, height: design.height * camera.zoom },
      { left: insets.left, top: insets.top, right: box.width - insets.right, bottom: box.height - Math.max(insets.bottom, box.height * (props.sheetCover ?? 0)) },
    );
    if (next) store.setCamera(next);
  };

  /**
   * Fit the page's frames into the visible rect. A page fits when it is first drawn; after that the camera is the
   * person's, except that while it is still the camera a fit placed, a change to the visible area (a panel unpinned or
   * pinned, ⌘. focus, the window resized) fits again. One pan or zoom ends that.
   */
  const pageKey = placements.map((placement) => placement.key).join('|');
  const fitted = props.fitted;
  const fit = () => {
    const box = viewportRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0 || placements.length === 0) return;
    const phoneFrame = props.fit === 'phone' ? placements.find((placement) => isPhoneDesignViewport(placement.viewport)) : undefined;
    const playFrame = props.fit === 'play' ? placements[0] : undefined;
    if (playFrame) {
      store.setCamera(designPlayCamera({ box, insets: props.insets, frame: playFrame }));
    } else if (props.fit === 'strip') {
      const top = 110;
      const height = box.height * (1 - (props.sheetCover ?? 0)) - top - 16;
      const zoom = Math.min(1, height / Math.max(...placements.map((placement) => placement.viewport.height)));
      const before = fitted.current?.fit === 'strip' ? fitted.current.pageKey.split('|') : null;
      const added = before ? placements.find((placement) => !before.includes(placement.key)) : undefined;
      const start = 20 - placements[0]!.x * zoom;
      store.setCamera({ x: added ? Math.min(start, box.width - 20 - (added.x + added.viewport.width) * zoom) : start, y: top, zoom });
    } else if (phoneFrame) {
      // The phone shows one phone-width frame, its neighbours peeking at the edges.
      const phoneZoom = clampDesignZoom(Math.min(1, (box.width - 150) / phoneFrame.viewport.width));
      store.setCamera({ x: (box.width - phoneFrame.viewport.width * phoneZoom) / 2 - phoneFrame.x * phoneZoom, y: 130, zoom: phoneZoom });
    } else {
      store.setCamera(designFitCamera({ box, insets: clearInsets, frames: placements }));
    }
    if (props.fit !== 'strip') revealSelection();
    fitted.current = { pageKey, fit: props.fit, width: box.width, height: box.height, camera: store.camera() };
  };
  fitRef.current = fit;
  const untouched = () => {
    const camera = store.camera();
    const last = fitted.current?.camera;
    return last !== undefined && last.x === camera.x && last.y === camera.y && last.zoom === camera.zoom;
  };
  useLayoutEffect(() => {
    const last = fitted.current;
    if (last?.pageKey !== pageKey
        || (last.fit === 'strip') !== (props.fit === 'strip')
        || (last.fit !== props.fit && untouched())) fit();
  }, [pageKey, store, props.fit]); // eslint-disable-line react-hooks/exhaustive-deps

  // Chrome opening over the canvas (a drawer, a panel, a phone sheet) or a new selection under it: fit again while the
  // camera is untouched, otherwise bring the selection clear.
  const { left: insetLeft, right: insetRight, top: insetTop, bottom: insetBottom } = clearInsets;
  const covered = insetLeft + insetRight + insetTop + insetBottom > 0 || (props.sheetCover ?? 0) > 0;
  const insetsKey = `${insetLeft}|${insetRight}|${insetTop}|${insetBottom}`;
  const lastInsets = useRef(insetsKey);
  const revealKey = JSON.stringify(props.reveal);
  const lastReveal = useRef(props.reveal);
  useLayoutEffect(() => {
    const insetsChanged = lastInsets.current !== insetsKey;
    lastInsets.current = insetsKey;
    // Putting the pencil down brings chrome back around the mark that was just drawn.
    const mark = props.reveal ?? (insetsChanged ? lastReveal.current : undefined);
    lastReveal.current = props.reveal;
    if (props.fit === 'strip') return;
    if (insetsChanged && props.fit !== 'phone' && untouched()) fit();
    else if (covered) revealSelection(mark);
  }, [insetsKey, props.sheetCover, props.selectionKey, revealKey, feedbackFrame, feedbackLayer, feedbackPlacement]); // eslint-disable-line react-hooks/exhaustive-deps
  const resizeFit = useRef<(box: DOMRectReadOnly) => void>(() => undefined);
  resizeFit.current = ({ width, height }) => {
    const last = fitted.current;
    if (last?.pageKey !== pageKey
        || ((last.fit !== props.fit || width !== last.width || (props.fit !== 'phone' && height !== last.height))
          && untouched())) fit();
  };
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) resizeFit.current(entry.contentRect);
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => paintRef.current(), [props.comments, props.openThreadId]);
  useLayoutEffect(() => {
    if (props.threadToPosition) paintRef.current();
  }, [props.threadToPosition]);
  const twins = placements.filter((placement) => placement.linked && !placement.primary);
  const slots = designAddViewportSlots(placements);
  const { onAddViewport, insert } = props;
  const nextViewport = designNextViewport(work);
  // Add viewport links the frame in view (or the page's first frame) to one more width.
  const viewportTarget = placements.find((placement) => placement.frameId === props.activeFrameRef.current && !work.frames[placement.frameId]?.viewportId)
    ?? placements.find((placement) => !work.frames[placement.frameId]?.viewportId)
    ?? null;
  const { onDropFiles } = props;
  const dropsFiles = onDropFiles && !props.readOnly;
  return (
    <div
      ref={viewportRef}
      onDragOver={dropsFiles ? event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      } : undefined}
      onDrop={dropsFiles ? event => {
        const files = [...event.dataTransfer.files];
        if (!files.length) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const camera = store.camera();
        const x = (event.clientX - box.x - camera.x) / camera.zoom;
        const y = (event.clientY - box.y - camera.y) / camera.zoom;
        const under = placementUnder(placements, x, y);
        onDropFiles(files, under ? { frameId: under.frameId, x: x - under.x, y: y - under.y } : null);
      } : undefined}
      className={props.fit === 'play' ? 'dce-canvas play' : 'dce-canvas'}
      data-tool={props.tool}
      data-readonly={props.readOnly ? '' : undefined}
      tabIndex={-1}
      aria-label={say('plugins.design.ui.designCanvas', 'Design canvas')}
    >
      <div ref={worldRef} className="dce-world">
        {placements.map((placement) => (
          <div
            key={placement.key}
            className={`dce-fr${props.agent?.frameId === placement.frameId && placement.primary ? ' pulse' : ''}`}
            style={{
              left: placement.x,
              top: placement.y,
              width: placement.viewport.width,
              height: placement.viewport.height,
              // The label never runs past its frame: it is as wide as the frame is on screen.
              ['--fw' as string]: placement.viewport.width,
            }}
          >
            {props.fit === 'play' ? null : <div className="dce-frl">
              {props.variantIndexOf(placement.frameId) ? null : <DesignIcon name={placement.linked ? 'link' : 'frame'} />}
              <b>
                {props.variantIndexOf(placement.frameId)
                  ? `#${props.variantIndexOf(placement.frameId)} ${placement.title}`
                  : placement.linked
                  ? placement.primary
                    ? `${placement.title} · ${placement.viewport.name}`
                    : props.fit === 'phone' ? `${placement.title} · ${placement.viewport.name}` : placement.viewport.name
                  : placement.title}
              </b>
              <span>{`${placement.viewport.width} × ${placement.viewport.height}`}</span>
              {props.agent?.frameId === placement.frameId &&
              placement.primary ? (
                <span className="ed" title={say('plugins.design.ui.isEditing', '{name} is editing', { name: props.agent.name })}>
                  <i />
                  <em>{say('plugins.design.ui.isEditing', '{name} is editing', { name: props.agent.name })}</em>
                </span>
              ) : null}
            </div>}
            <div
              className="dce-frb"
              ref={hostRef(placement)}
              data-dce-placement={placement.key}
            />
          </div>
        ))}
        {twins.map((placement) => (
          <span
            key={`link-${placement.key}`}
            className="dce-link"
            style={{
              left: placement.x - 20,
              top: Math.min(placement.viewport.height, 900) / 2,
            }}
          >
            <DesignIcon name="link" />
          </span>
        ))}
        {onAddViewport ? slots.map((slot) => (
          <button
            key={`slot-${slot.frameId}`}
            type="button"
            className="dce-addvp"
            aria-label={say('plugins.design.ui.addViewport', 'Add viewport')}
            style={{ left: slot.x, top: slot.y, width: slot.width, height: slot.height, ['--sw' as string]: slot.width }}
            onClick={() => onAddViewport(nextViewport)}
          >
            <div>
              <span className="pl">
                <DesignIcon name="plus" />
              </span>
              <b>{say('plugins.design.ui.addViewport', 'Add viewport')}</b>
              <span>{nextViewport.name} · {nextViewport.width}</span>
            </div>
          </button>
        )) : null}
      </div>
      <div ref={overlayRef} className="dce-ov" />
      {placements.length === 0 ? (
        <div className="dce-canvas-empty">
          <b>{say('plugins.design.ui.nothingOnThisPageYet', 'Nothing on this page yet')}</b>
          {props.onNewFrame ? (
            <>
              <span>{say('plugins.design.ui.startWithAFrameThen', 'Start with a frame, then ask the agent to fill it.')}</span>
              <button type="button" className="dce-btn secondary" onClick={props.onNewFrame}>
                <DesignIcon name="frame" />
                {say('plugins.design.ui.newFrame', 'New frame')}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <div
        className={`dce-flt dce-tools${props.compact ? ' compact' : ''}`}
        hidden={props.hideTools}
        role="toolbar"
        aria-label={say('plugins.design.ui.canvasTools', 'Canvas tools')}
        // Centred in the part of the canvas left visible by floating chrome.
        style={{ left: `calc(50% + ${(props.insets.left - props.insets.right) / 2}px)` }}
      >
        {TOOLS.filter(([id]) => (!props.compact || DETAILS_TOOLS.has(id)) && (!props.tools || props.tools.has(id))).map(
          ([id, icon, label, key]) => [
            <button
              key={id}
              type="button"
              className={`tb${props.tool === id ? ' on' : ''}`}
              aria-label={label}
              aria-pressed={props.tool === id}
              title={`${label}  ${key}`}
              onClick={() => {
                // Pressing the tool in hand again puts it down (Frame closes its menu with it).
                const next = props.tool === id && id !== 'select' ? 'select' : id;
                store.setTool(next);
                props.onFrameMenu(next === 'frame' ? !props.frameMenu : false);
              }}
            >
              <DesignIcon name={icon} />
            </button>,
            id === 'text' && !props.compact ? insert : null,
          ],
        )}
        {props.compact ? null : (
          <>
            <i className="dce-dv" />
            <DesignZoomControl store={store} side="above" onFit={fit} onActualSize={() => zoomToActualSize(store, viewportRef.current?.getBoundingClientRect())} />
          </>
        )}
        {props.frameMenu && (props.onNewFrame || (onAddViewport && viewportTarget)) ? (
          <div className="dce-flt dce-menu" role="menu" aria-label={say('plugins.design.ui.frame', 'Frame')}>
            {props.onNewFrame ? (
              <button
                type="button"
                className="dce-mi on"
                role="menuitem"
                onClick={() => {
                  props.onFrameMenu(false);
                  props.onNewFrame?.();
                }}
              >
                <span className="g">
                  <DesignIcon name="frame" />
                </span>
                <span className="t">
                  <b>{say('plugins.design.ui.newFrame', 'New frame')}</b>
                  <em>{say('plugins.design.ui.anIndependentSceneOnThis', 'An independent scene on this page')}</em>
                </span>
                <span className="dce-kbd">F</span>
              </button>
            ) : null}
            {onAddViewport && viewportTarget ? (
              <button
                type="button"
                className="dce-mi"
                role="menuitem"
                onClick={() => {
                  props.onFrameMenu(false);
                  onAddViewport(nextViewport);
                }}
              >
                <span className="g">
                  <DesignIcon name="viewport" />
                </span>
                <span className="t">
                  <b>{say('plugins.design.ui.addViewport', 'Add viewport')}</b>
                  <em>{say('plugins.design.ui.linkedTo', 'Linked to {title} · {name} {width}', { title: viewportTarget.title, name: nextViewport.name, width: nextViewport.width })}</em>
                </span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {props.children}
    </div>
  );
}

type LayersBodyProps = {
  libraryPlacements?: DesignLibraryControls['placements'];
  comments: readonly DesignCommentThread[];
  /** False on a frozen preview: comments belong to the live Work, so the rail is Layers alone. */
  commentsTab: boolean;
  openThreadId: string | null;
  onOpenThread: (threadId: string) => void;
  onCreatePage: (() => void) | undefined;
  /** rail: Pages over Layers (rail, floating panel, drawer); sheet: the phone sheet's head and 30 pt rows. */
  variant: 'rail' | 'sheet';
  work: DesignWorkV1;
  pageId: string;
  onPage?: (id: string) => void;
  tab: 'layers' | 'comments';
  onTab: (tab: 'layers' | 'comments') => void;
  frameId: string | null;
  expanded: ReadonlySet<string>;
  onToggle?: (id: string, open: boolean) => void;
  stylesOf: (frameId: string) => DesignStylesOf;
  store: DesignCanvasStore;
  agentLayerId: string | null;
  onSelect?: (frameId: string, layerId: string, viewportId: string, additive: boolean) => void;
  onMoveLayer?: (move: DesignLayerMove) => void;
  /** A layer row's eye: `hidden` is the layer's current state; absent when the viewer cannot edit. */
  onToggleHidden?: (frameId: string, layerId: string) => void;
  /** Layer menu actions are absent when the viewer cannot edit. */
  layerActions?: Readonly<{
    open: (frameId: string, layerId: string, viewportId: string) => void;
    command: DesignLayerRowActions['command'];
    duplicate: () => void;
    remove: () => void;
    mask: (frameId: string, layerId: string, use: boolean) => void;
    saveToLibrary?: (frameId: string, layerId: string, name: string) => void;
    askAgent?: (frameId: string, layerId: string) => void;
  }>;
  headerAction: ReactNode;
};

/** Pages over Layers (or Comments): one body, placed as a rail, a floating panel or a drawer. */
function LayersBody(props: LayersBodyProps) {
  const { counted = true, resolvedCounted = true } = useContext(DesignDiscussionDemand) ?? {};
  const { work } = props;
  // Find: `null` while closed; otherwise pages, frames and layers narrow to the names that contain it.
  const [query, setQuery] = useState<string | null>(null);
  const needle = query?.trim().toLowerCase() ?? '';
  const pages = designPages(work).filter((page) => !needle || page.title.toLowerCase().includes(needle));
  const findToggle = (
    <button
      type="button"
      className={`dce-ib${query !== null ? ' on' : ''}`}
      aria-label={say('plugins.design.ui.findALayer', 'Find a layer')}
      title={say('plugins.design.ui.findALayer', 'Find a layer')}
      aria-pressed={query !== null}
      onClick={() => setQuery((current) => (current === null ? '' : null))}
    >
      <DesignIcon name="search" />
    </button>
  );
  const findField = query !== null ? (
    <div className="dce-find" role="search">
      <DesignIcon name="search" size={14} />
      <input
        autoFocus
        value={query}
        aria-label={say('plugins.design.ui.findPagesFramesAndLayers', 'Find pages, frames and layers')}
        placeholder={say('plugins.design.ui.findPagesFramesAndLayers', 'Find pages, frames and layers')}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          setQuery(null);
        }}
      />
      {query ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.clearSearch', 'Clear search')} onClick={() => setQuery('')}><DesignIcon name="x" size={12} /></button> : null}
    </div>
  ) : null;
  if (props.variant === 'sheet') {
    const page = designPages(work).find((candidate) => candidate.id === props.pageId);
    return (
      <>
        <div className="dce-sheethead">
          <b>{say('plugins.design.ui.layers', 'Layers')}</b>
          <DesignMenu label={say('plugins.design.ui.pages', 'Pages')} triggerLabel={page?.title ?? say('plugins.design.ui.page2', 'Page')} align="end" triggerClassName="dce-pagepick"
            trigger={<><DesignIcon name="pages" size={14} /><span>{page?.title ?? say('plugins.design.ui.page2', 'Page')}</span><DesignIcon name="chevD" size={12} /></>}>
            {(close) => designPages(work).map(({ id, title }) => (
              <button key={id} type="button" role="menuitemradio" aria-checked={id === props.pageId} className={`dce-mi2${id === props.pageId ? ' on' : ''}`}
                disabled={!props.onPage} onClick={() => { close(); props.onPage?.(id); }}>
                <span className="t">{title}</span>
                {id === props.pageId ? <DesignIcon name="check" size={14} /> : null}
              </button>
            ))}
          </DesignMenu>
          {findToggle}
        </div>
        {findField}
        <LayerRows {...props} query={needle} />
      </>
    );
  }
  return (
    <>
      <div className="dce-railhead">
        {props.commentsTab ? (
          <div className="dce-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={props.tab === 'layers'}
              className={props.tab === 'layers' ? 'on' : ''}
              onClick={() => props.onTab('layers')}
            >
              {say('plugins.design.ui.layers', 'Layers')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={props.tab === 'comments'}
              className={props.tab === 'comments' ? 'on' : ''}
              onClick={() => props.onTab('comments')}
            >
              {say('plugins.design.ui.comments', 'Comments')}{counted && resolvedCounted && props.comments.length ? <em> {props.comments.length}</em> : null}
            </button>
          </div>
        ) : (
          <b className="dce-railtitle">{say('plugins.design.ui.layers', 'Layers')}</b>
        )}
        {props.headerAction}
      </div>
      {props.tab === 'comments' ? (
        <DesignCommentsList threads={props.comments} openId={props.openThreadId} onOpen={props.onOpenThread} />
      ) : (
        <>
          {findField}
          <div className="dce-sh">
            <span>{say('plugins.design.ui.pages', 'Pages')}</span>
            {props.onCreatePage ? (
              <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.newPage', 'New page')} title={say('plugins.design.ui.newPage', 'New page')} onClick={props.onCreatePage}>
                <DesignIcon name="plus" />
              </button>
            ) : null}
          </div>
          {pages.map((page) => (
            <button
              key={page.id}
              type="button"
              className={`dce-pg${page.id === props.pageId ? ' on' : ''}`}
              disabled={!props.onPage}
              onClick={() => props.onPage?.(page.id)}
            >
              <span className="g">
                <DesignIcon name="pages" />
              </span>
              <span className="t">{page.title}</span>
              <span className="m">
                {page.frameCount === 1
                  ? say('plugins.design.ui.1Frame', '1 frame')
                  : say('plugins.design.ui.frames2', '{frameCount} frames', { frameCount: page.frameCount })}
              </span>
            </button>
          ))}
          {needle && !pages.length ? <div className="dce-empty">{say('plugins.design.ui.noPagesMatch', 'No pages match')}</div> : null}
          <div className="dce-hr" />
          <div className="dce-sh">
            <span>{say('plugins.design.ui.layers', 'Layers')}</span>
            {findToggle}
          </div>
          <LayerRows {...props} query={needle} />
        </>
      )}
    </>
  );
}

/** Frames of the page and the open frame's layers, virtualized at fixed row height. */
function LayerRows(props: LayersBodyProps & { query: string }) {
  const behind = useMemo(() => new Set(props.libraryPlacements?.filter(placement => placement.behind)
    .map(placement => `${placement.frameId}:${placement.nodeId}`)), [props.libraryPlacements]);
  const rowHeight = props.variant === 'sheet' ? 30 : ROW_HEIGHT;
  const { work, store } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const { range: windowRange, onScroll } = useDesignRowWindow(scrollRef, rowHeight);
  const selection = useSyncExternalStore(
    useCallback((listener) => store.subscribe('selection', listener), [store]),
    store.selection,
  );
  const rows = useMemo(() => {
    const out: Array<{
      key: string;
      frameId: string;
      viewportId: string;
      id: string | null;
      depth: number;
      name: string;
      icon: DesignIconName;
      expandable: boolean;
      expanded: boolean;
      hidden: boolean;
      masked?: true;
    }> = [];
    const opened = new Set<string>();
    const { query } = props;
    const matches = (name: string) => name.toLowerCase().includes(query);
    const placements = designFramePlacements(work, props.pageId);
    const sizes = new Map<string, number>();
    for (const { frameId } of placements) sizes.set(frameId, (sizes.get(frameId) ?? 0) + 1);
    // A frame drawn at one size is its title; only a frame with several sizes needs the size's name to tell them apart.
    const rowName = ({ frameId, title, viewport }: DesignFramePlacement) => (sizes.get(frameId) ?? 0) > 1 ? `${title} · ${viewport.name}` : title;
    for (const placement of placements) {
      const { frameId } = placement;
      const frame = work.frames[frameId];
      if (!frame) continue;
      const rowKey = `frame:${placement.key}`;
      const stylesOf = props.stylesOf(frameId);
      const hidden = (id: string) => {
        const layer = frame.layerTree.nodes[id];
        return layer?.kind === 'element' && stylesOf(id, layer).visibility === 'hidden';
      };
      if (query) {
        // Searching: every layer of every frame is a candidate, folded or not; a frame shows when it or a layer matches.
        const everyLayer = new Set(Object.keys(frame.layerTree.nodes));
        const found = designLayerRows(frame, everyLayer, stylesOf).filter((row) => matches(row.name));
        const name = rowName(placement);
        if (!found.length && !matches(name)) continue;
        out.push({ key: rowKey, frameId, viewportId: placement.viewport.id, id: null, depth: 0, name, icon: 'frame',
          expandable: found.length > 0, expanded: found.length > 0, hidden: false });
        for (const row of found) {
          out.push({ key: `${placement.key}:${row.id}`, frameId, viewportId: placement.viewport.id, id: row.id, depth: 1,
            name: row.name, icon: GLYPH_ICON[row.glyph], expandable: false, expanded: false, hidden: hidden(row.id) });
        }
        continue;
      }
      // The selected frame opens once, at its first viewport; its twins stay folded unless opened.
      const open = props.expanded.has(rowKey) || (frameId === props.frameId && !opened.has(frameId) && !props.expanded.has(`closed:${placement.key}`));
      if (open) opened.add(frameId);
      out.push({
        key: rowKey,
        frameId,
        viewportId: placement.viewport.id,
        id: null,
        depth: 0,
        name: rowName(placement),
        icon: 'frame',
        expandable: true,
        expanded: open,
        hidden: false,
      });
      if (!open) continue;
      for (const row of designLayerRows(frame, props.expanded, stylesOf)) {
        out.push({
          key: `${placement.key}:${row.id}`,
          frameId,
          viewportId: placement.viewport.id,
          id: row.id,
          depth: row.depth + 1,
          name: row.name,
          icon: GLYPH_ICON[row.glyph],
          expandable: row.expandable,
          expanded: row.expanded,
          hidden: hidden(row.id),
          ...(row.masked ? { masked: true } : {}),
        });
      }
    }
    return out;
  }, [work, props.pageId, props.expanded, props.frameId, props.query, props.stylesOf]);

  const visible = rows.slice(
    windowRange.start,
    windowRange.start + windowRange.count,
  );
  const dragHandlers = useDesignLayerDrag(visible, work, rowHeight, props.onMoveLayer);
  return (
    <div
      ref={scrollRef}
      className="dce-layers"
      onScroll={onScroll}
      role="tree"
      aria-label={say('plugins.design.ui.layers', 'Layers')}
    >
      <div className="win" style={{ height: rows.length * rowHeight }}>
        {visible.map((row, index) => (
          <LayerRow
            key={row.key}
            row={row}
            top={(windowRange.start + index) * rowHeight}
            store={props.onSelect ? store : undefined}
            selected={
              Boolean(props.onSelect) &&
              row.id !== null &&
              selection.includes(row.id) &&
              row.frameId === props.frameId
            }
            agent={row.id !== null && row.id === props.agentLayerId}
            libraryUpdate={behind.has(`${row.frameId}:${row.id}`)}
            onToggle={props.onToggle ? () => props.onToggle?.(row.id ?? row.key, row.expanded) : undefined}
            onToggleHidden={props.onToggleHidden && row.id ? () => props.onToggleHidden!(row.frameId, row.id!) : undefined}
            actions={props.layerActions && props.onMoveLayer && row.id ? (() => {
              const { layerActions, onMoveLayer } = props;
              const layerId = row.id;
              const frame = work.frames[row.frameId]!;
              const tree = frame.layerTree;
              const step = (direction: -1 | 1) => {
                const targetId = designLayerNeighbour(tree, layerId, direction);
                return targetId ? () => onMoveLayer({ frameId: row.frameId, nodeId: layerId, targetId, placement: direction < 0 ? 'before' : 'after' }) : undefined;
              };
              const masking = designLayerMask(tree, layerId) !== undefined;
              return {
                open: () => layerActions.open(row.frameId, layerId, row.viewportId),
                frame, selection, command: layerActions.command,
                duplicate: layerActions.duplicate, remove: layerActions.remove, up: step(-1), down: step(1),
                masking,
                // Use as mask is checked on a mask; choosing it again releases it, as Release mask does.
                useAsMask: masking ? () => layerActions.mask(row.frameId, layerId, false)
                  : canUseDesignLayerAsMask(tree, layerId) ? () => layerActions.mask(row.frameId, layerId, true) : undefined,
                releaseMask: masking ? () => layerActions.mask(row.frameId, layerId, false) : undefined,
                saveToLibrary: layerActions.saveToLibrary ? () => layerActions.saveToLibrary!(row.frameId, layerId, row.name) : undefined,
                askAgent: layerActions.askAgent ? () => layerActions.askAgent!(row.frameId, layerId) : undefined,
              };
            })() : undefined}
            move={dragHandlers(index)}
            onSelect={props.onSelect ? (additive) => {
              const layerId = row.id ?? work.frames[row.frameId]?.layerTree.roots[0];
              if (!row.id && !row.expanded) props.onToggle?.(row.key, false);
              if (layerId) props.onSelect?.(row.frameId, layerId, row.viewportId, additive);
            } : undefined}
          />
        ))}
      </div>
    </div>
  );
}

function LayerRow(props: {
  row: {
    id: string | null;
    depth: number;
    name: string;
    icon: DesignIconName;
    expandable: boolean;
    expanded: boolean;
    hidden: boolean;
    masked?: true;
  };
  top: number;
  store?: DesignCanvasStore;
  selected: boolean;
  agent: boolean;
  libraryUpdate?: boolean;
  onToggle?: () => void;
  onSelect?: (additive: boolean) => void;
  /** Hides or shows the row's layer; absent on frame rows and when the viewer cannot edit. */
  onToggleHidden?: () => void;
  actions?: DesignLayerRowActions;
  move?: LayerDragHandlers;
}) {
  const { row, store } = props;
  // Per-row hover: only the rows whose hovered state flips re-render.
  const hovered = useSyncExternalStore(
    useCallback(
      (listener) =>
        store && row.id ? store.subscribeHover(row.id, listener) : () => undefined,
      [store, row.id],
    ),
    () => row.id !== null && store?.hover() === row.id,
  );
  return (
    <div
      role="treeitem"
      tabIndex={props.selected ? 0 : -1}
      aria-selected={props.selected}
      aria-expanded={row.expandable ? row.expanded : undefined}
      className={`dce-lr${props.selected ? ' on' : ''}${hovered ? ' hov' : ''}${row.hidden ? ' hid' : ''}`}
      style={{
        position: 'absolute',
        top: props.top,
        left: 0,
        right: 0,
        ['--d' as string]: row.depth,
      }}
      onClick={props.onSelect && (event => props.onSelect?.(event.shiftKey))}
      onContextMenu={event => {
        // A right-click is the row's own menu, as it is behind ⋯.
        const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.act button');
        if (!trigger || event.defaultPrevented) return;
        event.preventDefault();
        if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
      }}
      draggable={Boolean(props.move)}
      {...props.move}
      onPointerEnter={() => row.id && store?.setHover(row.id)}
      onPointerLeave={() =>
        row.id && store?.hover() === row.id && store.setHover(null)
      }
    >
      {row.masked ? <i className="lk" role="img" aria-label={say('plugins.design.ui.maskedByTheLayerAbove', 'Masked by the layer above')} /> : null}
      <span
        className={`car${row.expanded ? ' open' : ''}`}
        onClick={(event) => {
          event.stopPropagation();
          if (row.expandable) props.onToggle?.();
          else props.onSelect?.(event.shiftKey);
        }}
      >
        {row.expandable ? <DesignIcon name="chevR" /> : null}
      </span>
      <span className="g">
        <DesignIcon name={row.icon} />
      </span>
      <span className="t">{row.name}</span>
      {props.libraryUpdate ? <i className="dce-libdot" role="img" aria-label={say('plugins.design.ui.libraryUpdateAvailable', 'Library update available')} title={say('plugins.design.ui.libraryUpdateAvailable', 'Library update available')} /> : null}
      {props.actions?.masking ? <span className="mk" role="img" aria-label={say('plugins.design.ui.mask', 'Mask')} title={say('plugins.design.ui.mask', 'Mask')}><DesignIcon name="mask" size={14} /></span> : null}
      {props.agent ? (
        <span className="ag" title={say('plugins.design.ui.agentIsEditing', 'Agent is editing')}>
          <i />
        </span>
      ) : null}
      {props.actions ? <DesignLayerRowMenu name={row.name} actions={props.actions} /> : null}
      {props.onToggleHidden ? (
        // The eye is its own press: it does not select the row.
        <button type="button" className="eye" aria-label={row.hidden ? say('plugins.design.ui.showLayer', 'Show layer') : say('plugins.design.ui.hideLayer', 'Hide layer')} aria-pressed={row.hidden}
          onClick={(event) => { event.stopPropagation(); props.onToggleHidden!(); }}>
          <DesignIcon name="eye" size={14} />
        </button>
      ) : (
        <span className="eye" aria-hidden="true"><DesignIcon name="eye" size={14} /></span>
      )}
    </div>
  );
}

type InspectorProps = {
  /** The design's name: the head when no layer is selected. */
  title: string;
  onAddDarkMode?: (() => void) | undefined;
  exportFrame: boolean;
  work: DesignWorkV1;
  assets?: NonNullable<DesignCanvasEditorProps['rasterMedia']>['assets'];
  frameId: string | null;
  layerId: string | null;
  tab: 'tokens' | 'style' | 'code';
  onTab: (tab: 'tokens' | 'style' | 'code') => void;
  modeId: string | null;
  onMode: (id: string) => void;
  /** The whole selection; more than one layer shows the Align & Distribute bar and Mixed sizes. */
  selection: readonly string[];
  onArrange: ((arrange: DesignArrange) => void) | undefined;
  /** The canvas's measurement of drawn layers, in design pixels. */
  measure: (layerIds: readonly string[]) => readonly DesignMeasuredLayer[];
  onReplaceImage: ((frameId: string, layerId: string) => void) | undefined;
  removeBackground?: DesignCanvasEditorProps['removeBackground'];
  /** Null on a read-only canvas: every value reads, nothing commits. */
  onEdit: ((frameId: string, operations: DesignLayerEditV1[], options?: DesignEditOptions) => void) | null;
  onSetTokens: DesignCanvasEditorProps['onSetTokens'];
  onPreviewToken: (token: string, value: string) => void;
  readCode: DesignCanvasEditorProps['readCode'] | undefined;
  copyText: DesignCanvasEditorProps['copyText'];
  presentExportFailure?: DesignCanvasEditorProps['presentExportFailure'];
  exportRevision?: DesignCanvasEditorProps['exportRevision'];
  viewportId: string | undefined;
  /** The active mode's tokens, to paint swatches outside the frames' shadow roots. */
  tokens: Readonly<Record<string, string>>;
  stylesOf: (frameId: string) => DesignStylesOf;
  phone: boolean;
  tokenView: 'list' | 'grid';
  onTokenView: (view: 'list' | 'grid') => void;
  selectedToken: string | null;
  onSelectToken: (token: string | null) => void;
  onMakeToken: ((frameId: string, layerId: string, value: string, name: string) => void) | null;
  headerAction: ReactNode;
  /** Asks the canvas for one paint, which writes the selection's resolved size into the sizing fields. */
  requestPaint: () => void;
  onMaskLayer: (frameId: string, layerId: string, use: boolean, sourceId?: string) => void;
  onFocusGradient: CanvasCommands['focusGradient'];
  /** Paints an Inspector drag's styles on the layer's drawn nodes in place (no commit, no write); `null` ends it. */
  previewLayer: (frameId: string, layerId: string, styles: Readonly<Record<string, string>> | null) => void;
  previewGrading: (frameId: string, operations: readonly DesignLayerEditV1[] | null) => void;
  /** The canvas renderer's asset URLs, for the Levels histogram of a selected image layer. */
  resolveAsset?: ((assetId: string) => string | null) | undefined;
  /** Library block controls for a selected placed block instance. */
  library?: DesignLibraryControls | undefined;
  parameterFocus?: DesignLibraryParameterFocus | null;
  onParameterFocused?: () => void;
};

/** The contextual Inspector keeps the Work's Tokens and the selected layer's Style and Code available. */
function InspectorBody(props: InspectorProps) {
  const { work, frameId, layerId } = props;
  const frame = frameId ? (work.frames[frameId] ?? null) : null;
  const layer =
    frame && layerId ? (frame.layerTree.nodes[layerId] ?? null) : null;
  const element = layer?.kind === 'element' ? layer : null;
  // A selection of several layers in this frame arranges and sizes them together.
  const selected = frame ? props.selection.filter((id) => frame.layerTree.nodes[id]?.kind === 'element') : [];
  const multi = selected.length > 1 && props.tab !== 'tokens' && !props.exportFrame;
  const name = multi ? say('plugins.design.ui.layers2', '{count} layers', { count: selected.length }) : frame && layerId ? designLayerName(frame, layerId) : props.title;
  const layerFacts = frame && frameId && layerId && element
    ? designLayerFacts(frame, layerId, work.nodes[frameId]?.title || say('plugins.design.ui.frame', 'Frame'), props.stylesOf(frameId))
    : null;
  const tabs: InspectorProps['tab'][] = props.readCode ? ['tokens', 'style', 'code'] : ['tokens', 'style'];
  const librarySelection = frameId && layerId ? designLibrarySelection(work, props.library?.placements ?? [], frameId, layerId) : undefined;
  const placement = librarySelection?.placement;
  // The placed component's own actions stand under its name, above the tabs; its Parameters lead Style.
  const libraryActions = placement && props.library && !multi && !(props.phone && props.tab === 'tokens') ? (
    <DesignLibraryBlockSection work={work} placement={placement} library={props.library} showName={placement.nodeId !== layerId || name !== (placement.title ?? placement.blockId)} />
  ) : null;
  const ownPlacement = !multi && placement?.nodeId === layerId ? placement : undefined;
  const facts = multi
    ? say('plugins.design.ui.selection', 'Selection')
    : ownPlacement
    ? say('plugins.design.ui.libraryComponentVersion', 'Library component · v{revision}', { revision: ownPlacement.revision })
    : layerFacts
      ? layerFacts.text
      : say('plugins.design.ui.nothingSelectedThemeTokens', 'Nothing selected · theme tokens');
  const librarySection = placement && props.onEdit && props.library?.onParameter ? (
      <DesignLibraryBlockParameters key={`${placement.frameId}:${placement.nodeId}`} work={work} placement={placement}
        focus={props.parameterFocus} onFocused={props.onParameterFocused}
        resolveAsset={props.resolveAsset}
        onParameter={(key, value) => props.library!.onParameter!(placement, key, value)} />
  ) : null;
  // The layer's own parameter comes first; a layer without one keeps its styles on top.
  const ownParameterKey = element ? designBlockParameterKey(element) : undefined;
  const hasOwnParameter = ownParameterKey !== undefined && !!work.parameters?.some(parameter => parameter.key === ownParameterKey);
  const parameters = frameId && layerId && element && props.onEdit ? (
    <DesignParameterAuthoring key={`parameter:${frameId}:${layerId}`} work={work} assets={props.assets} layer={element} layerId={layerId}
      onEdit={(edits) => props.onEdit?.(frameId, edits)} />
  ) : null;
  return (
    <div className="dce-ins">
      <div className="dce-ih" hidden={props.phone && (props.tab === 'tokens' || !(multi || layerFacts))}>
        <span className="g">
          <DesignIcon
            name={multi ? 'layers' : ownPlacement ? 'component' : layerFacts ? GLYPH_ICON[layerFacts.glyph] : 'palette'}
          />
        </span>
        <div className="x">
          <b>{name}</b>
          <span>{facts}</span>
        </div>
        {props.headerAction}
      </div>
      {libraryActions}
      {multi ? (
        <DesignMultiSelectionArrange count={selected.length} onArrange={props.onArrange} />
      ) : frame && element && layerId && props.tab !== 'tokens' ? (
        <DesignLayerLockPill frame={frame} layerId={layerId} onEdit={props.onEdit} />
      ) : null}
      <div className="dce-seg dce-itabs" role="tablist">
        {tabs.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={props.tab === tab}
            className={props.tab === tab ? 'on' : ''}
            onClick={() => props.onTab(tab)}
          >
            {tab === 'tokens' ? say('plugins.design.ui.tokens2', 'Tokens') : tab === 'style' ? say('plugins.design.ui.style', 'Style') : say('plugins.design.ui.code', 'Code')}
          </button>
        ))}
      </div>
      <div className="dce-ibody">
        {props.tab === 'code' && props.readCode && frameId && frame && (props.exportFrame || layer) ? (
          <DesignCodeSection frameId={frameId} nodeId={layer ? layerId ?? undefined : undefined}
            modeId={props.modeId ?? undefined} viewportId={props.viewportId}
            revision={props.exportRevision} readCode={props.readCode} copyText={props.copyText} presentFailure={props.presentExportFailure} />
        ) : props.tab === 'tokens' ? (
          <DesignTokensBody
            work={work}
            stylesOf={props.stylesOf}
            tokens={props.tokens}
            modeId={props.modeId}
            onMode={props.onMode}
            view={props.tokenView}
            onView={props.onTokenView}
            selected={props.selectedToken}
            onSelect={props.onSelectToken}
            phone={props.phone}
            canEdit={props.onEdit !== null}
            {...(props.onAddDarkMode ? { onAddDarkMode: props.onAddDarkMode } : {})}
            {...(props.onSetTokens ? { onSetTokens: props.onSetTokens, onPreviewToken: props.onPreviewToken } : {})}
          />
        ) : !frameId || !layerId || !layer ? (
          <p className="dce-empty">{say('plugins.design.ui.selectALayer', 'Select a layer')}</p>
        ) : multi && frame ? (
          <DesignMultiSelectionStyle
            frame={frame}
            layerIds={selected}
            stylesOf={props.stylesOf(frameId)}
            onEdit={props.onEdit}
          />
        ) : !element ? (
          <>{librarySection}<p className="dce-empty">{say('plugins.design.ui.thisLayerHasNoStyles', 'This layer has no styles.')}</p></>
        ) : (
          <>
            {librarySection}
            {hasOwnParameter ? parameters : null}
            <StyleSections
              key={`${frameId}:${layerId}`}
              frameId={frameId}
              layerId={layerId}
              work={work}
              tokens={props.tokens}
              stylesOf={props.stylesOf(frameId)}
              onMakeToken={props.onMakeToken ? (value, name) => props.onMakeToken?.(frameId, layerId, value, name) : null}
              onEdit={props.onEdit}
              requestPaint={props.requestPaint}
              onMaskLayer={props.onMaskLayer}
              onFocusGradient={props.onFocusGradient}
              previewLayer={props.previewLayer}
              previewGrading={props.previewGrading}
              resolveAsset={props.resolveAsset}
              phone={props.phone}
              measure={props.measure}
              onReplaceImage={props.onReplaceImage}
              removeBackground={props.removeBackground}
            />
            {hasOwnParameter ? null : parameters}
          </>
        )}
      </div>
    </div>
  );
}

const px = (value: string | undefined) =>
  value === undefined ? '' : value.replace(/px$/u, '');
const asPx = (value: string) =>
  /^-?\d+(?:\.\d+)?$/u.test(value.trim()) ? `${value.trim()}px` : value.trim();
/** A colour-bearing value leads with its swatch; anything else keeps its property name. */
function colorLead(name: string, value: string | undefined, tokens: Readonly<Record<string, string>>): ReactNode {
  const colour = swatchOf(value, tokens);
  return colour ? <span className="sw" style={{ background: colour }} /> : name;
}

type DesignSizing = 'fixed' | 'fill' | 'hug';
const SIZINGS: ReadonlyArray<readonly [DesignSizing, string]> = [['fixed', say('plugins.design.ui.fixed', 'Fixed')], ['fill', say('plugins.design.ui.fill', 'Fill')], ['hug', say('plugins.design.ui.hug', 'Hug')]];
const HUG_SIZES = new Set(['auto', 'fit-content', 'max-content', 'min-content']);
const FILL_SIZES = new Set(['100%', 'stretch', '-webkit-fill-available']);

/** How a dimension is decided: written as a length (Fixed), taken from the parent (Fill), or from the content (Hug). */
function designSizingOf(value: string | undefined, grows: boolean): DesignSizing {
  const written = value?.trim();
  if (written && FILL_SIZES.has(written)) return 'fill';
  if (!written || HUG_SIZES.has(written)) return grows && written !== 'fit-content' ? 'fill' : 'hug';
  return 'fixed';
}

/** Whether a flex parent grows this layer along the axis: its main axis and a positive grow factor. */
function designGrowsAlong(axis: 'width' | 'height', styles: Readonly<Record<string, string>>, parent: Readonly<Record<string, string>> | null): boolean {
  if (!parent || (parent.display !== 'flex' && parent.display !== 'inline-flex')) return false;
  const column = parent['flex-direction']?.startsWith('column') ?? false;
  if ((axis === 'height') !== column) return false;
  const shorthand = styles.flex?.trim();
  const grow = styles['flex-grow'] ?? (shorthand === 'auto' ? '1' : shorthand === 'none' ? '0' : /^\d*\.?\d+/u.exec(shorthand ?? '')?.[0]);
  return Number(grow ?? 0) > 0;
}

/**
 * W and H as a sizing mode with the size it resolves to. The resolved size is painted by the canvas outside React
 * (`data-dce-resolved`), the same paint as the selection readout, so a drag commits nothing here.
 */
function SizeField({ axis, value, grows, onPatch, requestPaint }: {
  axis: 'width' | 'height';
  value: string | undefined;
  grows: boolean;
  onPatch: ((styles: Record<string, string | null>) => void) | undefined;
  requestPaint: () => void;
}) {
  const name = axis === 'width' ? say('plugins.design.ui.width', 'Width') : say('plugins.design.ui.height', 'Height');
  const mode = designSizingOf(value, grows);
  const resolved = useRef<HTMLElement>(null);
  // Fixed with no measured size yet waits for a typed length instead of inventing one.
  const [typing, setTyping] = useState(false);
  useEffect(() => setTyping(false), [value, mode]);
  useLayoutEffect(() => requestPaint(), [requestPaint, mode, typing]);
  const shown = typing ? 'fixed' : mode;
  const stopGrowing: Record<string, string> = grows ? { 'flex-grow': '0' } : {};
  const choose = (next: DesignSizing) => {
    if (!onPatch || next === mode) return;
    if (next === 'fill') onPatch({ [axis]: '100%' });
    else if (next === 'hug') onPatch({ [axis]: 'fit-content', ...stopGrowing });
    else {
      const size = Number.parseFloat(resolved.current?.textContent ?? '');
      if (Number.isFinite(size)) onPatch({ [axis]: `${Math.round(size)}px`, ...stopGrowing });
      else setTyping(true);
    }
  };
  const lead = axis === 'width' ? 'W' : 'H';
  const sizingMenu = (
    <>
      <em ref={resolved} data-dce-resolved={axis} aria-hidden="true" />
      <DesignMenu label={say('plugins.design.ui.sizingOptions', '{name} sizing options', { name })} triggerLabel={say('plugins.design.ui.sizing', '{name} sizing', { name })} trigger={<DesignIcon name="chevD" size={12} />}
        triggerClassName="dce-sizepick" menuClassName="dce-sizemenu" align="end" disabled={!onPatch}>
        {(close) => SIZINGS.map(([value, label]) => (
          <button key={value} type="button" role="menuitemradio" aria-checked={shown === value} className={`dce-mi2${shown === value ? ' on' : ''}`}
            onClick={() => { close(); choose(value); }}>{label}</button>
        ))}
      </DesignMenu>
    </>
  );
  if (shown === 'fixed') {
    return (
      <Field className="dce-size fixed" lead={lead} label={name} number={{}}
        value={mode === 'fixed' ? px(value) : ''} trailing={sizingMenu} onCommit={onPatch ? (typed) => {
          if (typed.trim()) onPatch({ [axis]: asPx(typed), ...stopGrowing });
          else setTyping(false);
        } : undefined} />
    );
  }
  return (
    <div className={`dce-f dce-size ${shown}`}>
      <i>{lead}</i>
      <span className="v">{shown === 'fill' ? say('plugins.design.ui.fill', 'Fill') : say('plugins.design.ui.hug', 'Hug')}</span>
      {sizingMenu}
    </div>
  );
}

type StyleSectionId = 'layout' | 'fill' | 'border' | 'effects' | 'type' | 'text';

/** A section title with its + that shows every property the section can still take. */
function StyleSectionHead({ title, name, open, onOpen, canAdd }: {
  title: string; name: string; open: boolean; onOpen: () => void; canAdd: boolean;
}) {
  return (
    <div className="dce-sh">
      <span>{title}</span>
      {canAdd ? (
        <button type="button" className="dce-ib" aria-label={open ? say('plugins.design.ui.hideUnsetProperties', 'Hide unset {name} properties', { name }) : say('plugins.design.ui.addProperty', 'Add {name} property', { name })} aria-expanded={open} onClick={onOpen}>
          <DesignIcon name={open ? 'minus' : 'plus'} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * The Style tab: each section shows the properties the layer sets or binds, as compact rows, and its + reveals the rest
 * of the section, so the full Inspector (F7) stays one press away without a wall of empty fields.
 */
function StyleSections({
  work,
  frameId,
  layerId,
  tokens,
  stylesOf,
  onMakeToken,
  onEdit,
  requestPaint,
  onMaskLayer,
  onFocusGradient,
  previewLayer,
  previewGrading,
  resolveAsset,
  phone,
  measure,
  onReplaceImage,
  removeBackground,
}: {
  work: DesignWorkV1;
  frameId: string;
  layerId: string;
  tokens: Readonly<Record<string, string>>;
  stylesOf: DesignStylesOf;
  onMakeToken: ((value: string, name: string) => void) | null;
  onEdit: InspectorProps['onEdit'];
  requestPaint: () => void;
  onMaskLayer: InspectorProps['onMaskLayer'];
  onFocusGradient: InspectorProps['onFocusGradient'];
  previewLayer: InspectorProps['previewLayer'];
  previewGrading: InspectorProps['previewGrading'];
  resolveAsset?: InspectorProps['resolveAsset'];
  phone: boolean;
  measure: InspectorProps['measure'];
  onReplaceImage: InspectorProps['onReplaceImage'];
  removeBackground?: InspectorProps['removeBackground'];
}) {
  // Keyed by layer at its call site, so another layer starts calm again.
  const [open, setOpen] = useState<ReadonlySet<StyleSectionId>>(new Set());
  const frame = work.frames[frameId]!;
  const layer = frame.layerTree.nodes[layerId];
  if (layer?.kind !== 'element') return null;
  const styles = stylesOf(layerId, layer);
  const parentEntry = Object.entries(frame.layerTree.nodes)
    .find(([, node]) => node.kind === 'element' && node.children.includes(layerId));
  const parent = parentEntry && parentEntry[1].kind === 'element' ? stylesOf(parentEntry[0], parentEntry[1]) : null;
  // A lock that covers the layer's style (decided by the lock owner) leaves every style row reading only.
  const styleLocked = designInspectorLock(frame, layerId).styleLocked;
  const styleEdit = styleLocked ? null : onEdit;
  const patch = styleEdit ? (styles: Record<string, string | null>) => styleEdit(frameId, [{ op: 'set_styles', nodeId: layerId, styles }]) : undefined;
  const vector = layer.namespace === 'svg';
  const layerBgRemoval: DesignImageBackgroundRemoval | undefined = removeBackground
    ? (() => {
      const active = removeBackground.state && removeBackground.state.frameId === frameId && removeBackground.state.nodeId === layerId
        ? removeBackground.state : null;
      const restore = removeBackground.restore;
      return {
        busy: Boolean(active?.busy),
        startDisabled: Boolean(removeBackground.state?.busy),
        progressLabel: active?.progressLabel ?? null,
        ...(active?.transfer ? { transfer: active.transfer } : {}),
        error: active?.error ?? null,
        machineOffline: active?.machineOffline,
        onStart: () => removeBackground.onStart(frameId, layerId),
        ...(removeBackground.onChooseMachine ? { onChooseMachine: () => removeBackground.onChooseMachine!(frameId, layerId) } : {}),
        ...(restore?.frameId === frameId && restore.nodeId === layerId ? { onRestore: restore.run } : {}),
        ...(removeBackground.onCancel ? { onCancel: removeBackground.onCancel } : {}),
      };
    })()
    : undefined;
  const framing = (
    <DesignLayerFramingSections frame={frame} layerId={layerId} styles={styles} tokens={tokens} onEdit={onEdit}
      resolveAsset={resolveAsset} measure={measure} onReplaceImage={onReplaceImage}
      {...(layerBgRemoval ? { removeBackground: layerBgRemoval } : {})} />
  );
  // Read-only: a field without a commit renders as a read-only input.
  const set = (property: string, normalize = (value: string) => value) => patch ? (value: string) =>
    patch({ [property]: value.trim() ? normalize(value.trim()) : null }) : undefined;
  const column = styles['flex-direction']?.startsWith('column') ?? false;
  const flex = styles.display === 'flex' || styles.display === 'inline-flex';
  const colors = designSelectionColors(frame, layerId, stylesOf);
  const borderProperty = styles.border ? 'border' : styles['border-color'] ? 'border-color' : 'border';
  const toggle = (section: StyleSectionId) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(section)) next.add(section);
    return next;
  });
  /** One property row: shown when the layer sets it, or when its section is open. */
  type Row = Readonly<{ property: string; node: (value: string) => ReactNode; always?: boolean }>;
  const rows = (section: StyleSectionId, list: readonly Row[]) => {
    const shown = list.filter((row) => row.always || styles[row.property] !== undefined || open.has(section));
    return { shown, canAdd: list.some((row) => styles[row.property] === undefined) };
  };
  const colorTokens = Object.entries(tokens).filter(([, value]) => isColor(value));
  const field = (property: string, lead: ReactNode, options: { normalize?: (value: string) => string; num?: boolean; numeric?: boolean; label?: string; colorTokens?: boolean } = {}): Row => ({
    property,
    node: (value) => {
      const input = (
        <Field key={property} lead={lead} value={options.normalize === asPx ? px(value) : value} tokens={tokens} num={options.num}
          {...(options.numeric ? { number: {} } : {})} {...(options.label ? { label: options.label } : {})} onCommit={set(property, options.normalize)} />
      );
      if (!options.colorTokens || !patch) return input;
      // A colour field always offers a raw colour well, and beside it a picker of the mode's colour tokens when the
      // Work has any; both write through the same set_styles patch.
      return (
        <div key={property} className="dce-fpick">
          {input}
          <DesignColorWell name={options.label ?? property} colour={swatchOf(value, tokens)}
            onPick={(colour) => patch({ [property]: colour })} />
          {colorTokens.length ? (
            <DesignTokenPicker name={options.label ?? property} value={value} tokens={colorTokens}
              onPick={(token) => patch({ [property]: `var(${token})` })} />
          ) : null}
        </div>
      );
    },
  });
  const pairs = (nodes: readonly ReactNode[]) => nodes.length ? <div className="dce-grid2">{nodes}</div> : null;
  const render = (list: readonly Row[]) => list.map((row) => row.node(styles[row.property] ?? ''));

  const layout = rows('layout', [
    field('gap', <DesignIcon name="gap" />, { numeric: true, normalize: asPx, label: say('plugins.design.ui.gap', 'Gap') }),
    field('padding', <DesignIcon name="padding" />, { numeric: true, normalize: asPx, label: say('plugins.design.ui.padding', 'Padding') }),
    ...(flex ? [field('flex-wrap', say('plugins.design.ui.wrap', 'Wrap'))] : []),
    ...(styles.display === 'grid' ? [field('grid-template-columns', say('plugins.design.ui.columns', 'Columns')), field('grid-template-rows', say('plugins.design.ui.rows', 'Rows'))] : []),
    field('align-items', say('plugins.design.ui.align', 'Align')),
    field('justify-content', say('plugins.design.ui.justify', 'Justify')),
  ]);
  // An SVG layer's stroke belongs to its Stroke section; the Border section keeps the box border.
  const border = rows('border', [
    field(borderProperty, colorLead(say('plugins.design.ui.border', 'Border'), styles[borderProperty], tokens), { label: say('plugins.design.ui.border', 'Border') }),
  ]);
  const radius = styles['border-radius'];
  const effects = rows('effects', [
    {
      property: 'border-radius',
      node: () => (
        <div key="border-radius" className="dce-grid2">
          <Field lead={<DesignIcon name="corner" />} label={say('plugins.design.ui.radius', 'Radius')} value={px(resolveToken(radius, tokens))} number={{}} onCommit={set('border-radius', asPx)} />
          {tokenOf(radius) ? <TokenChip value={radius!} tokens={tokens} /> : <span />}
        </div>
      ),
    },
  ]);
  const textTag = isDesignTypographyLayer(frame, layer);
  const textAlignment = supportsDesignTextAlignment(frame, layer);
  const inheritedFont = textTag && !styles['font-family'] ? resolveToken(displayedDesignTextStyle(frame, layerId, stylesOf, 'font-family'), tokens) : undefined;
  const typeRows: readonly Row[] = [
    // A text layer always names its font, inherited or set, as the first Typography row.
    { property: 'font-family', always: textTag, node: (value) => <DesignFontFamilyField key="font-family" value={value} {...(inheritedFont && !inheritedFont.startsWith('var(') ? { inherited: inheritedFont } : {})} {...(patch ? { onPick: (family: string) => patch({ 'font-family': family }) } : {})} /> },
    field('font-weight', say('plugins.design.ui.weight', 'Weight'), { numeric: true }),
    field('font-size', say('plugins.design.ui.size', 'Size'), { numeric: true, normalize: asPx }),
    field('line-height', say('plugins.design.ui.leading', 'Leading'), { numeric: true }),
    field('letter-spacing', say('plugins.design.ui.spacing', 'Spacing'), { numeric: true, normalize: asPx }),
    field('font-variation-settings', say('plugins.design.ui.variation', 'Variation')),
    field('font-feature-settings', say('plugins.design.ui.features', 'Features')),
  ];
  const type = rows('type', typeRows);
  const textRow = field('color', colorLead(say('plugins.design.ui.text', 'Text'), styles.color, tokens), { label: say('plugins.design.ui.text', 'Text'), colorTokens: true });
  const text = rows('text', [textRow]);
  // A layer placed by hand carries its own X and Y; one in a flow has none to set.
  const placed = styles.position === 'absolute' ? [
    field('left', 'X', { numeric: true, normalize: asPx, label: 'X' }),
    field('top', 'Y', { numeric: true, normalize: asPx, label: 'Y' }),
  ] : [];
  const [layoutGrid, layoutRest] = [layout.shown.filter((row) => row.property === 'gap' || row.property === 'padding'), layout.shown.filter((row) => row.property !== 'gap' && row.property !== 'padding')];
  const typePairs = type.shown.filter((row) => ['font-size', 'font-weight', 'line-height', 'letter-spacing'].includes(row.property));
  const arranges = flex || styles.display === 'grid';
  const isTextLead = textTag && (type.shown.length > 0 || type.canAdd);
  // Other styles lists only what no control above shows: on a text layer Typography shows its own properties.
  const other = designOtherStyles(frame, layerId, stylesOf, (values) => isTextLead
    ? new Set([...designEffectStyleProperties(values), ...typeRows.map((row) => row.property), ...placed.map((row) => row.property), ...(textAlignment ? ['text-align'] : [])])
    : new Set([...designEffectStyleProperties(values), ...placed.map((row) => row.property)]));
  const typographySection = type.shown.length || type.canAdd ? (
    <>
    <section className="dce-sec">
      <StyleSectionHead title={say('plugins.design.ui.typography', 'Typography')} name="typography" open={open.has('type')} onOpen={() => toggle('type')} canAdd={type.canAdd} />
      {render(type.shown.filter((row) => row.property === 'font-family'))}
      {pairs(render(typePairs))}
      {render(type.shown.filter((row) => row.property === 'font-variation-settings' || row.property === 'font-feature-settings'))}
    </section>
    <section className="dce-sec">
      <StyleSectionHead title={say('plugins.design.ui.text', 'Text')} name="text" open={open.has('text')} onOpen={() => toggle('text')} canAdd={text.canAdd} />
      {render(text.shown)}
      {textAlignment ? <DesignTextAlignment frame={frame} layerIds={[layerId]} stylesOf={stylesOf} onEdit={styleEdit} /> : null}
    </section>
    </>
  ) : null;
  return (
    <div className={styleLocked ? 'dce-locked' : undefined}>
      {layer.namespace === 'html' && layer.tag === 'img' ? framing : null}
      {isTextLead ? typographySection : null}
      <section className="dce-sec">
        <StyleSectionHead title={isTextLead && !arranges ? say('plugins.design.ui.position', 'Position') : say('plugins.design.ui.layout', 'Layout')} name="layout" open={open.has('layout')} onOpen={() => toggle('layout')} canAdd={layout.canAdd} />
        {isTextLead && !arranges ? null : <div className="dce-row2">
          <div className="dce-dir" role="radiogroup" aria-label={say('plugins.design.ui.direction', 'Direction')}>
            <button
              type="button"
              role="radio"
              aria-checked={flex && !column}
              aria-label={say('plugins.design.ui.horizontal', 'Horizontal')}
              disabled={!patch}
              className={flex && !column ? 'on' : ''}
              onClick={() => patch?.({ display: 'flex', 'flex-direction': 'row' })}
            >
              <DesignIcon name="autoH" />
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={flex && column}
              aria-label={say('plugins.design.ui.vertical', 'Vertical')}
              disabled={!patch}
              className={flex && column ? 'on' : ''}
              onClick={() => patch?.({ display: 'flex', 'flex-direction': 'column' })}
            >
              <DesignIcon name="autoV" />
            </button>
            <button type="button" role="radio" aria-checked={styles.display === 'grid'} aria-label={say('plugins.design.ui.grid', 'Grid')} disabled={!patch}
              className={styles.display === 'grid' ? 'on' : ''} onClick={() => patch?.({ display: 'grid' })}>
              <DesignIcon name="grid" />
            </button>
          </div>
          {arranges ? <DesignAutoLayoutPad styles={styles} {...(patch ? { onPatch: patch } : {})} /> : null}
        </div>}
        {pairs(render(layoutGrid))}
        {pairs(render(placed))}
        <div className="dce-grid2">
          <SizeField axis="width" value={styles.width} grows={designGrowsAlong('width', styles, parent)} onPatch={patch} requestPaint={requestPaint} />
          <SizeField axis="height" value={styles.height} grows={designGrowsAlong('height', styles, parent)} onPatch={patch} requestPaint={requestPaint} />
        </div>
        {pairs(render(layoutRest))}
      </section>
      {vector ? framing : (
        <>
          <section className="dce-sec">
            {/* Every layer offers its Fill, set or not, as one row opening the Fill editor (DesignFillRow). */}
            <div className="dce-sh"><span>{say('plugins.design.ui.fill', 'Fill')}</span></div>
            <DesignFillRow styles={styles} tokens={tokens}
              {...(patch ? { onPatch: patch, onPreview: (preview: Readonly<Record<string, string>> | null) => previewLayer(frameId, layerId, preview) } : {})} />
            {patch && !colorTokens.length ? <p className="dce-none">{say('plugins.design.ui.linkADesignSystemTo', 'Link a design system to fill from its colour tokens.')}</p> : null}
          </section>
          <section className="dce-sec">
            <StyleSectionHead title={say('plugins.design.ui.border', 'Border')} name="border" open={open.has('border')} onOpen={() => toggle('border')} canAdd={border.canAdd} />
            {render(border.shown)}
          </section>
        </>
      )}
      <section className="dce-sec">
        <StyleSectionHead title={say('plugins.design.ui.cornerRadius', 'Corner radius')} name="radius" open={open.has('effects')} onOpen={() => toggle('effects')} canAdd={effects.canAdd} />
        {render(effects.shown)}
      </section>
      <DesignEffectsSection work={work} frameId={frameId} layerId={layerId} styles={styles} tokens={tokens} onEdit={styleEdit} resolveAsset={resolveAsset} phone={phone}
        onMaskLayer={styleEdit ? (use, sourceId) => onMaskLayer(frameId, layerId, use, sourceId) : undefined}
        onPreviewGrading={styleEdit ? operations => previewGrading(frameId, operations) : undefined}
        onFocusGradient={styleEdit ? kind => onFocusGradient(frameId, layerId, kind) : undefined} />
      {isTextLead ? null : typographySection}
      <DesignSelectionColorsSection colors={colors} tokens={tokens} canMakeToken={onMakeToken !== null} onMakeToken={(value, name) => onMakeToken?.(value, name)} />
      <DesignOtherStylesSection
        styles={other}
        inline={layer.styles}
        onCommit={styleEdit ? patches => styleEdit(frameId, patches.map(styles => ({ op: 'set_styles', nodeId: layerId, styles }))) : undefined}
      />
      <DesignLayerBrandLock frame={frame} layerId={layerId} onEdit={onEdit} />
    </div>
  );
}

/** A bound value reads as the token's current value; the chip beside it names the token. */
function resolveToken(value: string | undefined, tokens: Readonly<Record<string, string>>): string | undefined {
  const token = tokenOf(value);
  return token ? (tokens[token] ?? value) : value;
}

function TokenChip({ value, tokens }: { value: string; tokens: Readonly<Record<string, string>> }) {
  const token = /var\(\s*(--sc-[a-zA-Z0-9_-]+)/u.exec(value)?.[1] ?? null;
  const paint = token ? tokens[token] : value;
  return (
    <span className="dce-tok">
      {/* A length or shadow token names itself; only a colour draws a swatch. */}
      {paint && isColor(paint) ? <i style={{ background: paint }} /> : null}
      <span className="mono" title={value}>{token ? designTokenLabel(token) : designColorLabel(value)}</span>
    </span>
  );
}
