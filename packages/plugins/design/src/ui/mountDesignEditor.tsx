/**
 * Mounts the Design canvas editor for one opened Work inside the plugin's hosted page, over the `design.*` Actions.
 *
 * The editor uses the same scene reducer for drafts and `layers/edit` for saves. Edits that require confirmation
 * appear after the Action acknowledges them. Artifact writes can rebase. Repo writes use the acknowledged checkout
 * basis, and a refused save keeps the draft on screen until the person chooses to refresh from disk.
 */
import type { PluginUiOpenResourceAnchorV1 } from '@happier-dev/plugin-sdk/protocol';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';

import { DesignLintResultV1Schema, buildDiscussionPublicReviewDisplayV1, decodeBase64, encodeBase64, pluginJsonValuesEqual, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { buildQualifiedPluginContributionKey, computeSha256HexDigest, isPluginError, isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, PluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, SESSION_INPUT_HANDOFF_ACTION_ID_V1, SIDE_CHAT_ACTION_IDS, SideChatListResultSchema } from '@happier-dev/plugin-sdk/actions';
import { derivePluginSessionInputLocalIdV1 } from '@happier-dev/plugin-sdk/sessions';
import type { HostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import { classifyAccountActorLabelV1 } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiContextEnrichmentV1, PluginUiHostApi, PluginUiActionExecutionOptions, RenderContext } from '@happier-dev/plugin-sdk/ui';
import { ArtifactAccessActionOutputSchemasV1, ArtifactActionOutputSchemasV1, ArtifactHistoryWritersV1Schema, ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ArtifactRevisionV1Schema, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, PublicShareReviewOwnerOpenedCommentsV1Schema,
  type ArtifactRevisionV1, type CanvasNodeRefV1, type readArtifactRevisionDisplayAuthorV1 } from '@happier-dev/plugin-sdk/resources';
import { DiscussionDetailsResultV1Schema, DiscussionParticipantsListResponseV1Schema, DiscussionPostResultV1Schema,
  DiscussionReadResultV1Schema, type CanvasDiscussionNoteV1, type DiscussionOpenedMessageV1, type DiscussionReadInputV1 } from '@happier-dev/plugin-sdk/actions';

import { CanvasEditDecisionInputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { DiscussionMessageRefV1Schema, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';

import type { DesignHistoryActions } from './editor/DesignWorkHistory.js';
import { createSavedDesignBuildHandoff, type SavedDesignBuildRequest } from './built/savedDesignBuildHandoff.js';
import { designBuiltName } from './built/DesignBuiltSwitch.js';
import { createDesignBuiltSource, designBuiltActions, type DesignBuiltSource } from './built/designBuiltSource.js';
import { listDesignProjects, type DesignProjectChoice } from './designProjects.js';
import { DESIGN_ACTION_IDS, DESIGN_BLOCK_ACTION_IDS, DESIGN_PLUGIN_ID, designActionName } from '../actions/designActionIds.js';
import { DesignPreviewListResultSchema, readDesignPreviewLinkQuestion } from '../actions/designPreviewContracts.js';
import type { DesignSystemFontSource } from './editor/DesignFontPicker.js';
import { listDesignArtifacts, readDesignSystemDocument, readListedDesignSystem, type DesignStoreCopy } from './designArtifactReads.js';
import { designLibraryPreviews } from './editor/designLibraryPreviews.js';
import { fileDesignArtifact } from './designArtifactFolder.js';
import { DesignStoreUpdate, type DesignStoreUpdatePresentation } from './DesignStoreUpdate.js';
import { afterDesignCoverPaint, makeDesignCoverJpeg } from './native/compileDesignWorkCover.js';
import { designWorkCover, readDesignCatalogPage, type DesignCatalogRow } from './native/designCatalog.js';
import { describeDesignLibraryAudience, type DesignLibraryContents, type DesignLibraryDestination, type DesignLibraryDestinationPage, type DesignLibraryInsertItem, type DesignLibraryProjectSetup, type DesignLibrarySaveRequest } from './editor/DesignLibrary.js';
import {
  designLibrarySystemIds, projectDesignLibraryPlacements, type DesignLibraryPlacement, type DesignLibrarySnapshot,
} from './editor/designLibraryPlacements.js';
import { DesignRepoAddImageResultSchema, DesignRepoReadResultSchema, DesignRepoRefSchema, DesignRepoSaveBasisSchema, DesignRepoSaveResultSchema, encodeDesignRepoActionMedia, type DesignRepoRef, type DesignRepoSaveBasis } from '../actions/designRepoContracts.js';
import { designCommentPerson, isDesignLinkReviewParent, projectDesignDiscussionMessage, projectDesignDiscussionRead, projectDesignLinkReview, readDesignCanvasDiscussions, readDesignDiscussionMessages,
  type DesignLinkReviewComment, type DesignLinkReviewLink, type DesignLinkReviewParent } from '../actions/designCommentProjection.js';
import { DesignProposalCreateInputSchema, DesignProposalDecisionResultSchema, DesignProposalDiscussionReceiptSchema } from '../actions/designProposalContracts.js';
import { PERSONAL_DESIGN_LIBRARY_TITLE, type DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import { DESIGN_CODE_EXPORT_FORMATS } from '../artifacts/designExport.js';
import { DesignPreferencesSchema } from '../actions/designWorkBreakpoints.js';
import {
  decodeDesignPackageV1, includeDesignWorkAssetIds, mergeDesignPackageMedia, type DesignPackageAssetV1,
} from '../artifacts/designPackageV1.js';
import { DESIGN_MEDIA_CREDIT_ATTRIBUTES } from '../artifacts/designUnsplashPhoto.js';
import {
  DESIGN_IMAGE_MIME_TYPES,
  DESIGN_RASTER_MIME_TYPES,
  prepareDesignMediaImport,
  type DesignMediaSourceIntakeItem,
  type DesignSvgImportMode,
} from '../artifacts/designMediaImport.js';
import { sameDesignInlineStyles, sameDesignLayerTree } from '../artifacts/designMarkup.js';
import { collectEditableDesignSceneAssetIds } from '../artifacts/designBlocks.js';
import { applyDesignParameters, designParameterBatchUpdatesWork, fillDesignFrames, planDesignPlacementParameterEdit, planDesignPlacementParameterReset, type DesignFillTargets } from '../artifacts/designParameters.js';
import type { DesignStudioVisitorImprovement } from './designStudioRoutes.js';
import { designImproveSetup, designPanelEngineList, type ReadDesignSessionEngine } from './designImproveResults.js';
import { designImageResolver } from './designPanelCard.js';
import { createDesignLayerHistory, designHistoryOverlaps, designHistoryRequiresWorkRevision, designHistorySteps, reconcileObservedDesignSaves, type DesignHistoryDirection, type DesignLayerHistoryEntry, type DesignLayerHistoryStep } from './editor/designLayerHistory.js';
import type { DesignAppearanceSource } from './designAppearance.js';
import { designLockEdits, type DesignLayerInsertTarget } from './editor/designLayerCommands.js';
import {
  DesignLayerEditV1Schema,
  DesignWorkV1Schema,
  deriveObservedDesignLayerUndoSteps,
  designLayerInversePassesLock,
  observeDesignParameterRenames,
  sameDesignFrameContent,
  setDesignWorkViewports,
  type DesignLayerEditV1,
  type DesignLayerTreeV1,
  type DesignWorkV1,
} from '../artifacts/designWorkV1.js';
import { rasterizeMountedDesignFrame, type connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { DesignBuildPickedSaveInputV1Schema, DesignBuildSaveResultV1Schema } from '../artifacts/designBuildManifestV1.js';
import type { DesignBuiltPictureTarget } from './built/designBuiltView.js';
import { DEFAULT_DESIGN_RENDER_MODE, designWorkWithEffectiveTokens, editLinkedDesignLayers, resolveDesignFrameModeId, resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import {
  DesignCanvasEditor,
  type DesignChipAnchor,
  type DesignEditOptions,
  type DesignEditorChrome,
  type DesignImageInsertResult,
  type DesignShareChoice,
} from './editor/DesignCanvasEditor.js';
import { copyDesignText } from './editor/DesignExport.js';
import { createDesignFillDraft, type DesignFillControls, type DesignFillCreateRequest, type DesignFilledFormat } from './editor/DesignFill.js';
import type { DesignInsertSources, DesignInsertTemplate, DesignInsertTemplateWork } from './editor/DesignInsertPanel.js';
import type { DesignBulkRow, DesignParameterValue } from './editor/designBulkRows.js';
import { isDesignTokenNameAvailable, type WriteDesignTokens } from './editor/designEditorParts.js';
import { DesignPhotosPage } from './editor/DesignPhotosPage.js';
import type { DesignAlbumAnswer } from './editor/DesignPhotosAskPage.js';
import { designFrameViewports, designViewports, designWorkWithEffectiveViewports, readDesignReviewAlbum, type DesignFramePlacement } from './editor/designWorkProjection.js';
import {
  buildDesignCommentParts,
  createDesignPresenceStore,
  designCommentInputText,
  DesignDiscussionDemand,
  DesignPresenceSource,
  designPresenceViewers,
  type DesignCommentExpressionHost,
  type DesignCommentInput,
  type DesignCommentSubmissionResult,
  type DesignCommentModeration,
  type DesignProposalReviewItem,
  type DesignCommentThread,
  type DesignPresenceSnapshot,
  type DesignReactionChange,
  designTellAgentNameReader,
} from './editor/designCollaboration.js';
import {
  loadDesignStudioPreviousLinkReviews,
  type DesignLinkReviewHistoryEntry,
  type PublicReviewDiscussionHistoryPage,
} from './editor/designLinkReviewHistory.js';
import { prepareDesignRepoDraftCopy } from '../artifacts/designWorkCreation.js';
import { createHostedDesignWork, duplicateDesignArtifact } from './designArtifactWrites.js';
import { applyCheckoutDraftChanges, assertCheckoutDraftRemovals, CopyToRepoForm, mergeCheckoutDraft, readRepoDesignEditor, RepoDesignEditorNotice, type CopyRepoCheckout, type DesignRepoEditorFailure, type DesignRepoEditorOpened } from './repoDesignEditor.js';
import { importDesignFigmaFile } from './designFigmaImport.js';
import { designFeedbackDraftKey, designMarkupDraftKey, settleDesignProposalAskSubmission, writeDesignProposalAskSubmission, type DesignProposalAskSubmission } from './editor/designMarkupDrafts.js';
import { createDesignWaitingEdits, designWaitingText, type DesignWaitingEdit } from './editor/designWaitingEdits.js';
import { sameDesignRevision } from './designDisplayedRevision.js';
import { designBuildRecord, designCheckoutOfflineMessage, designMarkupApprovalInbox, errorMessage, failureText, isDesignCheckoutOffline, isDesignCommentOutcomeUnknown, isDesignNetworkFailure, isRestrictedDesignCheckout, refusalText, presentDesignActionFailure, presentDesignHandoff, readDesignHandoff, type DesignHandoff } from './designMessages.js';
import { DESIGN_REFINEMENT_ATTACHMENT_ID } from '../actions/designAttachmentIds.js';
import { followDesignHandoffApproval, observeDesignMarkupApproval, sendDesignMarkup, type WaitForDesignMarkupApproval } from './editor/designMarkupHandoff.js';
import { designCanvasNodeRef, postDesignComment, prepareDesignComment, tellDesignAgent } from './designFeedback.js';
import { settleDesignBulkWriteFailure } from '../actions/designBulkApplyResult.js';
import { DesignBulkOutputRowsSchema } from '../actions/designRepoContracts.js';
import {
  DESIGN_WORK_CONTEXT_KIND, designFormatRows, designPanelFrames, designSelectionAttachment, designUiContext, designPanelStartInput, designToggledViewports,
  designCaptureAltText, designSocialLaunch, designThemeModesWithDark, readDesignCaptureReceipt, SOCIAL_POSTS_SURFACE, type DesignCaptureAltScene, type DesignPanelProject, type DesignViewportsChange,
} from './designWorkIntents.js';
import { designPanelNewSessionPrompt } from '../artifacts/designExplore.js';
import type { DesignSocialDraft } from './designStudioRoutes.js';
import { designLocale, say, sayCount } from './designText.js';

type ExecuteAction = (
  actionId: string,
  input: JsonValue,
  options: Pick<PluginUiActionExecutionOptions, 'externalActionTarget' | 'requestId' | 'file'> & { signal: AbortSignal },
) => Promise<unknown>;

export type DesignOperationProgressV1 = NonNullable<NonNullable<
  import('@happier-dev/plugin-sdk/protocol').PluginUiActionOperationHostReadResultV1['operation']
>['progress']>;

type RefuseSave = (cause: unknown) => void;
type ReopenSaved = (refuse: RefuseSave) => Promise<void>;
type KeepSaveReopen = (reopen: ReopenSaved) => void;

type LayerWriteOptions = DesignEditOptions & Readonly<{
  optimistic?: DesignWorkV1;
  shownOptimistically?: boolean;
  keepReopen?: KeepSaveReopen;
  onAcknowledged?: () => void;
  onSaved?: () => void;
  recordedDraftHistory?: boolean;
  asset?: DesignPackageAssetV1;
  existingCheckoutAsset?: boolean;
  pickedFile?: File;
  replaying?: { direction: DesignHistoryDirection; entry: DesignLayerHistoryEntry };
}>;
type LayerWriteDraft = LayerWriteOptions & Readonly<{
  snapshot: DesignWorkV1;
  operations: DesignLayerEditV1[];
  expectedFrameRevision: number;
}>;

export type DesignArtifactEditorOpened = Readonly<{
  artifactId: string;
  revision: ArtifactRevisionV1;
  storageMode?: 'plain' | 'e2ee';
  savedBy?: ReturnType<typeof readArtifactRevisionDisplayAuthorV1>;
  title: string;
  reviewQuestion?: string;
  ownerDisplayName?: string;
  /** The Project the Work is linked to; absent for a Work linked to none. */
  projectKey?: string;
  /** This person or this device can't tell whether the Work is in a Project. */
  projectUnknown?: true;
  work: DesignWorkV1;
  storeCopy?: DesignStoreCopy;
  media?: ReturnType<typeof decodeDesignPackageV1>;
  breakpointProjection?: DesignBreakpointProjection;
  canEdit?: boolean;
  /** Somebody else owns this Work, so a person may ask before changing it. */
  shared?: true;
}>;

export type DesignRefinementNote = Readonly<{
  text: string;
  frameId: string;
  nodeId: string;
  parentMessageRef: DiscussionOpenedMessageV1['messageRef'];
}>;

export type DesignRepoBuildEditorSource = Readonly<{
  ref: DesignRepoRef;
  repoSaveBasis: DesignRepoSaveBasis;
  breakpointProjection?: DesignBreakpointProjection;
}>;

export type DesignEditorMountInput = Readonly<{
  accountEncryptionMode?: 'plain' | 'e2ee';
  binary?: Pick<HostedWebArtifactBinaryClient, 'withStagedUpload'> & Partial<Pick<HostedWebArtifactBinaryClient, 'read' | 'releaseRead' | 'saveDesignCover'>>;
  element: HTMLElement;
  executeAction: ExecuteAction;
  initialDiscussions?: ReturnType<typeof readDesignCanvasDiscussions>;
  openBuiltFromDetails?(number: number, viewId?: string): Promise<void>;
  hostApi?: Pick<PluginUiHostApi, 'openSideChat' | 'publishCurrentUiContext' | 'watchCurrentUiAction' | 'readComposer' | 'applyComposer'>
    & Partial<Pick<PluginUiHostApi, 'readSession' | 'watchSession' | 'watchResource' | 'readResource' | 'openSurface' | 'openResource' | 'browseMedia' | 'version' | 'presentActionFailure' | 'selectActionInput' | 'executeAction' | 'watchContext' | 'deviceState' | 'openNewSession' | 'openPageMachinePicker' | 'pageBack' | 'writeClipboard'>>;
  waitForMarkupApproval?: WaitForDesignMarkupApproval;
  waitForHandoffApproval?: WaitForDesignMarkupApproval;
  sessionInputCaller?: Readonly<{ pluginId: string; contributionLocalId: string }>;
  libraryPresentation?: Pick<RenderContext, 'hostApi' | 'surface'>;
  socialDraft?: DesignSocialDraft;
  signal: AbortSignal;
  serverId: string;
  opened: DesignArtifactEditorOpened | DesignRepoEditorOpened;
  initialBreakpointProjection?: Promise<DesignBreakpointProjection>;
  readProjectLibrary?(signal: AbortSignal): Promise<string | undefined>;
  readProjectLibrarySetup?(): Promise<DesignLibraryProjectSetup | undefined>;
  /** Reads another Work the person can open, to preview it as a template. */
  readTemplate?(artifactId: string, signal: AbortSignal): Promise<DesignInsertTemplateWork>;
  reopen?(revision?: ArtifactRevisionV1): Promise<DesignArtifactEditorOpened>;
  refinement?: boolean;
  refinementRound?: import('./designDisplayedRevision.js').DesignImprovementRoundIdentity;
  readHistoricalWork?(revision: ArtifactRevisionV1): Promise<DesignArtifactEditorOpened>;
  chrome: DesignEditorChrome;
  mountedRender?: NonNullable<ReturnType<typeof connectMountedDesignRender>>;
  onStatus: (message: string, action?: Readonly<{ label?: string; run(): Promise<void> }>, busy?: boolean) => void;
  presentFailure?(error: PluginError, signal: AbortSignal): Promise<string | undefined>;
  openRepoShare?(source: { ref: DesignRepoRef; name: string; repoSaveBasis: DesignRepoEditorOpened['repoSaveBasis']; photoCount?: number }, anchor?: PluginUiOpenResourceAnchorV1): Promise<void>;
  /** Open another Work in this Studio (the copy Duplicate Work made). */
  openWork?(artifactId: string): Promise<void>;
  onStoreReplace?(): void;
  /** This person may delete a saved build. */
  mayDeleteBuilt?: boolean;
  openWorkShare?(anchor?: PluginUiOpenResourceAnchorV1, photoCount?: number): Promise<void>;
  openSourceControl?(): Promise<void>;
  repoProjectName?: string;
  repoMachineName?: string;
  openRepoFile?(): Promise<void>;
  /** What was built of a repository Design is kept with a copy at Home, which opens as a page of its own. */
  repoBuildHistory?: Readonly<{ ref: Readonly<{ serverId: string; artifactId: string }>; open(number?: number): Promise<void> }>;
  repoHistoryOnly?: true;
  openEditableRepo?(): Promise<void>;
  copyToRepo?: Readonly<{
    /** The checkout this Work was opened from; without one the person chooses. */
    checkout?: CopyRepoCheckout;
    chooseCheckout(signal?: AbortSignal): Promise<CopyRepoCheckout | undefined>;
    hasCheckout?(signal: AbortSignal): Promise<boolean>;
    onCopied(ref: DesignRepoRef): Promise<void>;
  }>;
  /** The host's pushed room for this work (`hostApi.watchPresence`); absent where the host does not offer it. */
  watchPresence?: (
    location: Readonly<{ kind: 'artifact'; artifactId: string }>,
    listener: (snapshot: DesignPresenceSnapshot) => void,
    options: { signal: AbortSignal },
  ) => Promise<{ dispose(): void } | Disposable>;
  watchDiscussion?(
    discussionId: string,
    onInvalidated: (messageSeqs?: readonly number[]) => void,
    options: { signal: AbortSignal },
  ): Promise<{ dispose(): void | Promise<void> }>;
  /** Follow Account Discussion changes for the Work and its Home preview reviews. */
  watchDiscussions?(
    artifactId: string | undefined,
    onInvalidated: () => void,
    options: { signal: AbortSignal },
  ): Promise<{ dispose(): void | Promise<void> }>;
  /** The page is in front again after another tab or page was; returns the unsubscribe. */
  watchReturn?(listener: () => void): () => void;
  /** Follow this Work's own saved revision, so a change made elsewhere arrives while the Work is open. Without a revision, the change was announced but not read. */
  watchRevision?(
    artifactId: string,
    onRevision: (revision?: ArtifactRevisionV1) => void,
    options: { signal: AbortSignal },
  ): Promise<{ dispose(): void | Promise<void> }>;
  /** Follow the revision of a System referenced by this Work. */
  watchLibrary?(
    systemId: string,
    onRevision: (event: 'invalidated' | 'denied' | 'unavailable') => void,
    options: { signal: AbortSignal },
  ): Promise<{ dispose(): void | Promise<void> }>;
  /** Subscribe to live progress phases of an admitted Action operation (e.g. background removal). */
  watchBackgroundRemoval?(
    requestId: string,
    onProgress: (progress: DesignOperationProgressV1 | undefined, stop?: () => Promise<unknown>) => void,
    options: { signal: AbortSignal },
  ): Promise<{ dispose(): void | Promise<void> }>;
  /** Live host appearance source (color scheme + docked Side Chat state). */
  appearanceSource?: DesignAppearanceSource;
  /** Explicit docked Side Chat presentation flag when not using appearanceSource. */
  sideChatDocked?: boolean;
  /** The viewer's own Account (left out of the room stack). */
  selfAccountId?: string | null;
  /** The Session a Details pane belongs to: where Ask agent sends a thread. */
  sessionId?: string | null;
  readSessionEngine?: ReadDesignSessionEngine;
  improveFrom?: Parameters<typeof designImproveSetup>[0]['from'];
  visitorImprovement?: DesignStudioVisitorImprovement;
  /** The viewer can edit this work (decides proposals); viewers comment and ask agents only. */
  canEdit?: boolean;
  /** Opened as itself, not at a part, a version or a proposal: a set of photos then opens as its page. */
  opensPhotos?: boolean;
  appearance?: 'light' | 'dark';
  editorOptions?: Pick<Parameters<typeof DesignCanvasEditor>[0], 'initialBuilt' | 'initialBuiltView' | 'initialBuiltFrame' | 'focusNodeId' | 'showLevels' | 'initialSelection' | 'initialFeedback' | 'initialTool' | 'onRegenerate' | 'onSelectParts' | 'onBack' | 'backLabel' | 'onDuplicate' | 'panelMarkupFrameId'>;
  /** Check Refine against the full revision rendered by this editor. */
  onRefine?(displayedRevision: ArtifactRevisionV1): Promise<void>;
  onRefineNote?(displayedRevision: ArtifactRevisionV1, note: DesignRefinementNote): Promise<void>;
  initialLayerLock?: Readonly<{ frameId: string; layerId: string; lock: 'full' | null }>;
  /** Remember the exact receipt of a successful save, including header-only and accepted proposal edits. */
  onSavedRevision?(revision: ArtifactRevisionV1): Promise<void>;
  retainSavedRevision?: boolean;
  startRefinement?: true | DesignRefinementNote;
  initialProposalResult?: unknown;
  /** The saved proposal this open shows for review while it is still waiting for a decision. */
  initialProposalRef?: DiscussionOpenedMessageV1['messageRef'];
  onInitialProposalDisposition?(result: { kind: 'accepted'; revision: ArtifactRevisionV1 } | { kind: 'declined' }): void;
  /** Implement the saved frame, or return the revision chosen elsewhere so the editor can show it first. */
  onImplement?(saved: Pick<DesignArtifactEditorOpened, 'artifactId' | 'revision' | 'work' | 'breakpointProjection'>
    & Readonly<{ fromHistory?: true }>, frameId: string, onSent?: (sessionId: string) => void): Promise<ArtifactRevisionV1 | void>;
  onResumeBuild?(revision: ArtifactRevisionV1, signal: AbortSignal): void;
  onImplementRepo?(source: DesignRepoBuildEditorSource, frameId: string): Promise<void>;
  figmaImport?: Readonly<{
    projectKey?: string;
    projectSourceId?: string;
    onImported(artifactId: string, diagnostics: readonly unknown[]): void | Promise<void>;
  }>;
  readOnly?: boolean;
  /**
   * A frozen public preview (`design_preview.v1`): drawn read-only and outside the live room, so the mount never joins
   * presence and never reads the Work's discussions. The page decides it once, from the opened Artifact's kind.
   */
  frozenPreview?: boolean;
  /** Shared expression/pack/GIF resolution and picker host for rich comments. */
  expressionHost?: DesignCommentExpressionHost;
  /** Open a Work this editor just created (Fill's Create design); absent, the status line names it instead. */
  onCreatedWork?(artifactId: string): Promise<void>;
  onCreatedRepoWork?(ref: DesignRepoRef): Promise<void>;
  /** Optional host reader for rotated/revoked preview-link review discussions (`GET /v1/artifacts/:artifactId/public-review-discussions`). */
  fetchPublicReviewDiscussions?(
    query: Readonly<{ artifactId: string; after?: string; limit?: number }>,
    options: { signal: AbortSignal },
  ): Promise<PublicReviewDiscussionHistoryPage>;
}>;

/**
 * The chrome a hosted page's target gets: Sessions the Details pane, the rest the Studio. A phone-wide page draws the
 * touch canvas instead, read live from `appearanceSource` so narrowing or widening an open page recomposes it.
 */
/** What a write that waits for approval still has to finish. */
const APPROVAL_WAITS = {
  proposal: say('plugins.design.ui.approveTheRequestToFinishDeciding', 'Approve the request to finish deciding the proposal.'),
  copy: say('plugins.design.ui.approveTheRequestToFinishAdding', 'Approve the request to finish adding the copy.'),
  page: say('plugins.design.ui.approveTheRequestToFinishAddingThe', 'Approve the request to finish adding the page.'),
  frame: say('plugins.design.ui.approveTheRequestToFinishAddingTheFrame', 'Approve the request to finish adding the frame.'),
  'library reset': say('plugins.design.ui.approveTheRequestToFinishAddingTheLibrary', 'Approve the request to finish adding the library reset.'),
  'library detach': say('plugins.design.ui.approveTheRequestToFinishAddingTheLibraryDetach', 'Approve the request to finish adding the library detach.'),
  'library swap': say('plugins.design.ui.approveTheRequestToFinishAddingTheLibrarySwap', 'Approve the request to finish adding the library swap.'),
  'library update': say('plugins.design.ui.approveTheRequestToFinishAddingTheLibraryUpdate', 'Approve the request to finish adding the library update.'),
  'library block': say('plugins.design.ui.approveTheRequestToFinishAddingTheLibraryBlock', 'Approve the request to finish adding the library block.'),
  template: say('plugins.design.ui.approveTheRequestToFinishAddingTheTemplate', 'Approve the request to finish adding the template.'),
  design: say('plugins.design.ui.approveTheRequestToFinishAddingTheDesign', 'Approve the request to finish adding the design.'),
  'design update': say('plugins.design.ui.approveTheRequestToFinishUpdating', 'Approve the request to finish updating the design.'),
  format: say('plugins.design.ui.approveTheRequestToFinishAddingTheFormat', 'Approve the request to finish adding the format.'),
  restore: say('plugins.design.ui.approveTheRequestToFinishSavingThe', 'Approve the request to finish saving the restore.'),
  viewport: say('plugins.design.ui.approveTheRequestToFinishAddingTheViewport', 'Approve the request to finish adding the viewport.'),
  'folder assets': say('plugins.design.ui.approveTheRequestToFinishAddingTheFolder', 'Approve the request to finish adding the folder assets.'),
  draft: say('plugins.design.ui.approveTheRequestToFinishAddingTheDraft', 'Approve the request to finish adding the draft.'),
  'layer edit': say('plugins.design.ui.approveTheRequestToFinishAddingTheLayer', 'Approve the request to finish adding the layer edit.'),
  edit: say('plugins.design.ui.approveTheRequestToFinishAddingTheEdit', 'Approve the request to finish adding the edit.'),
  token: say('plugins.design.ui.approveTheRequestToFinishAddingTheToken', 'Approve the request to finish adding the token.'),
  mode: say('plugins.design.ui.approveTheRequestToFinishAddingTheMode', 'Approve the request to finish adding the mode.'),
  font: say('plugins.design.ui.approveTheRequestToFinishAddingTheFont', 'Approve the request to finish adding the font.'),
  'background removal': say('plugins.design.ui.approveTheRequestToFinishAddingTheBackground', 'Approve the request to finish adding the background removal.'),
  'background removal cancellation': say('plugins.design.ui.approveTheRequestToFinishAddingTheBackgroundRemoval', 'Approve the request to finish adding the background removal cancellation.'),
} as const;

export function designEditorChrome(target: 'project' | 'session' | 'app'): DesignEditorChrome {
  return target === 'session' ? 'details' : 'studio';
}

/** The same design to look at: saving, undoing and restoring only move the frame revisions and may leave a picture unused. */
function sameDesignContent(left: DesignWorkV1, right: DesignWorkV1): boolean {
  const { assets: _leftAssets, frames: leftFrames, ...leftWork } = left;
  const { assets: _rightAssets, frames: rightFrames, ...rightWork } = right;
  const frames = Object.entries(leftFrames);
  return pluginJsonValuesEqual(leftWork, rightWork)
    && frames.length === Object.keys(rightFrames).length
    && frames.every(([id, frame]) => rightFrames[id] && sameDesignFrameContent(frame, rightFrames[id]));
}

/** Whether a change would replace what it replaced when it was made. Added layers replace nothing. */
function replacesTheSame(inverse: readonly DesignLayerEditV1[], before: unknown): boolean {
  const replaced = inverse.filter(edit => edit.op !== 'delete');
  const previous = Array.isArray(before) ? before.filter(edit => edit.op !== 'delete') : [];
  if (!pluginJsonValuesEqual(projectNativeJsonValueForTransport(replaced), previous)) return false;
  // JSON equality establishes the saved inverse's shape and values. The CSS cascade also depends on declaration order.
  return replaced.every((edit, index) => {
    const saved = previous[index] as typeof edit;
    if (edit.op === 'insert_layers' && saved.op === 'insert_layers') return sameDesignLayerTree(edit.layerTree, saved.layerTree);
    if ((edit.op === 'set_styles' || edit.op === 'set_frame_styles') && saved.op === edit.op) {
      return sameDesignInlineStyles(edit.styles, saved.styles);
    }
    return true;
  });
}

type CheckoutDraftBasis = Readonly<{ previous: DesignWorkV1 }>;
type RestoredCheckoutDraft = CheckoutDraftBasis & Readonly<{
  checkoutMedia: Pick<NonNullable<DesignArtifactEditorOpened['media']>, 'assets' | 'fontFaces'> | undefined;
}>;

export function mountDesignEditor(input: DesignEditorMountInput): () => void {
  const opened = input.opened;
  const artifact = 'artifactId' in opened ? {
    ref: { serverId: input.serverId, artifactId: opened.artifactId },
    revision: opened.revision,
    storageMode: opened.storageMode,
  } : undefined;
  const repo = 'ref' in opened ? {
    ref: opened.ref,
    basis: opened.repoSaveBasis,
    revision: undefined as string | undefined,
    diagnostics: opened.diagnostics,
    confirmedFiles: new Map<string, string>(),
    failure: undefined as DesignRepoEditorFailure | undefined,
    pendingEdits: new Map<DesignLayerHistoryEntry & { pendingOnly?: true }, boolean | 'draft'>(),
    refreshing: false,
    /** The basis of the draft on the canvas. Undo also retains the media of the checkout it replaced. */
    draft: undefined as CheckoutDraftBasis | RestoredCheckoutDraft | undefined,
  } : undefined;
  const mediaCheckout = repo?.ref ?? input.copyToRepo?.checkout;
  const draftDevice = input.hostApi?.deviceState?.bind(input.hostApi);
  function artifactBasis() {
    if (!artifact) throw new Error(say('plugins.design.ui.thisDesignActionNeedsA', 'This Design action needs a Work in Happier Home.'));
    return artifact;
  }
  const workRef = repo?.ref ?? artifactBasis().ref;
  const recordId = artifact?.ref.artifactId ?? (repo ? JSON.stringify([repo.ref.machineId, repo.ref.workspaceId, repo.ref.path]) : '');
  const photosContext = input.hostApi && { hostApi: input.hostApi, kind: DESIGN_WORK_CONTEXT_KIND, recordId, reference: workRef };
  const markupDraftDevice = draftDevice && !input.frozenPreview && (artifact || !input.readOnly)
    ? { request: draftDevice, key: designMarkupDraftKey(input.serverId, artifact ? 'artifact' : 'repo', recordId, input.readOnly ? artifact?.revision : undefined) }
    : undefined;
  const waitingEdits = createDesignWaitingEdits(artifact && draftDevice && !input.frozenPreview && !input.readOnly
    ? { request: draftDevice, key: `designWaitingEdits:${JSON.stringify([input.serverId, artifact.ref.artifactId])}` } : undefined);
  const stopped = () => !root || input.signal.aborted;
  const options = { signal: input.signal };
  const hostClipboard = input.hostApi?.writeClipboard?.bind(input.hostApi);
  const copyText = hostClipboard ? (text: string) => hostClipboard(text, options) : copyDesignText;
  let coverRevision: number | undefined;
  let committed: DesignWorkV1 | undefined = input.opened.work;
  let work = input.opened.work;
  const fillDraft = createDesignFillDraft(() => work.parameters);
  /** The saved Work the Fill draft last followed. */
  let filledWork: DesignWorkV1 | undefined;
  let media: Pick<NonNullable<DesignArtifactEditorOpened['media']>, 'assets' | 'fontFaces'> | undefined = input.opened.media;
  let repoTokenModes = 'ref' in opened ? opened.repoTokenModes : undefined;
  let breakpointProjection = input.opened.breakpointProjection;
  let canEdit = input.opened.canEdit ?? input.canEdit ?? false;
  let reviewQuestion = 'artifactId' in opened ? opened.reviewQuestion : undefined;
  let ownerDisplayName = 'artifactId' in opened ? opened.ownerDisplayName : undefined;
  let title = input.opened.title;
  let draftTitle: { value: string } | undefined;
  let projectKey = 'artifactId' in opened ? opened.projectKey : undefined;
  let projectUnknown = 'artifactId' in opened && opened.projectUnknown === true;
  let copyingToRepo: 'editing' | 'saving' | undefined;
  let copyToRepoError: string | undefined;
  let copyCheckout: CopyRepoCheckout | undefined;
  let copyingToHome = false;
  let displayBasis: DesignWorkV1 | undefined;
  let displayRepoTokenModes: typeof repoTokenModes;
  let displayWork = work;
  // Whoever drops photos onto the canvas stays there until the Design is opened again.
  let photosOpen = input.opensPhotos === true && readDesignReviewAlbum(work) !== undefined;
  let sharePressed = false;
  let albumReader: string | undefined;
  let albumPeople: readonly Readonly<{ id: string; name: string }>[] = [];
  const resolveAsset = designImageResolver(() => media?.assets);
  const readFonts = (source = media) => source?.fontFaces.flatMap(face => {
    const asset = source.assets.get(face.assetId);
    return asset ? [{ ...face, bytes: asset.bytes }] : [];
  });
  let fonts = readFonts();
  function installMedia(next: typeof media) {
    media = next;
    resolveAsset.clear();
    fonts = readFonts();
  }
  let root: Root | null = createRoot(input.element);
  type SaveAttempt = 'retry' | 'replace-frame' | undefined;
  type SaveWrite = ((snapshot: DesignWorkV1, refuse: RefuseSave, retrying: SaveAttempt, keepReopen: KeepSaveReopen) => Promise<void>) & {
    reopenSaved?: ReopenSaved;
    restoreDraft?: () => void;
    keepDraftHistory?: () => void;
    deviceSaved?: Promise<boolean>;
    waitingText?: () => readonly string[];
    recoverUnplacedText?: (snapshot: DesignWorkV1) => boolean;
  };
  type SaveRetry = {
    offline: boolean;
    message: string;
    deviceSaved?: boolean;
    writes: { write: SaveWrite; savesRestoredDraft: boolean }[];
  };
  type SaveRefusal = Readonly<{ cause: unknown; retry?: SaveRetry }>;
  let offlineRetry: SaveRetry | undefined;
  let pending = Promise.resolve<SaveRefusal | undefined>(undefined);
  // Copies can share layer ids. Give back the last text typed for each frame and layer.
  const unplacedText = new Map<string, Readonly<{ text: string; ids: readonly string[] }>>();
  let backgroundRemoval: Promise<SaveRefusal | undefined> | undefined;
  const storeCopy = 'artifactId' in opened ? opened.storeCopy : undefined;
  async function readStoreSaved() {
    if (!await savedWork()) return;
    const saved = await input.reopen?.();
    if (saved?.storeCopy && saved.canEdit) {
      return { body: saved.work, media: saved.media, copy: saved.storeCopy, revision: saved.revision };
    }
  }
  let writes = 0;
  let bgRemovalState: NonNullable<Parameters<typeof DesignCanvasEditor>[0]['removeBackground']>['state'] = null;
  let bgRemovalStop: (() => Promise<unknown>) | undefined;
  let bgRemovalTarget: PluginUiActionExecutionOptions['externalActionTarget'];
  /** A canvas from before or after a Refresh. `previous` is the checkout a draft was made on; the checkout itself has none. */
  type CheckoutRefresh = Readonly<{ checkoutRefresh: { work: DesignWorkV1; media: typeof media; previous?: DesignWorkV1 } }>;
  /** A whole-design step can go back a version while the design still reads `work`. */
  type RestoreStep = Readonly<{ restore: { bodyVersion: number; work: DesignWorkV1 } }>;
  type EditorHistoryEntry = DesignLayerHistoryEntry | CheckoutRefresh | RestoreStep;
  const historyLost = (entry: EditorHistoryEntry, previous: DesignWorkV1 | undefined, opened: DesignWorkV1,
    acceptedFrameId?: string, outsideBodyAdvance = false) =>
    'frameId' in entry && designHistoryOverlaps(entry, previous, opened, acceptedFrameId, outsideBodyAdvance);
  const layerHistory = createDesignLayerHistory<EditorHistoryEntry>();
  /** The agent's last mounted edit as the history entry that reverses it, offered as Undo in its Side Chat. */
  let agentEdit: Readonly<{ entry: DesignLayerHistoryEntry; mutationId: string; bodyVersion?: number;
    published: NonNullable<PluginUiContextEnrichmentV1['agentEdit']> }> | undefined;
  function findAgentHistoryEntry(frameId: string, frameRevision: number) {
    const entry = layerHistory.find(entry => 'frameId' in entry && entry.frameId === frameId && entry.agentFrameRevision === frameRevision);
    return entry && 'frameId' in entry ? entry : undefined;
  }
  function agentEditTitle(operations: unknown) {
    const layers = new Set(Array.isArray(operations) ? operations.map(edit => isRecord(edit) ? edit.nodeId ?? edit : edit) : []).size;
    return sayCount(layers, ['plugins.design.ui.1LayerChanged', '1 layer changed'], ['plugins.design.ui.layersChanged', '{count} layers changed']);
  }
  function offerAgentEdit(entry: DesignLayerHistoryEntry, frameRevision: number, title: string, state: 'applied' | 'undone',
    observedSessionId?: string, revision = artifact?.revision) {
    const mutationId = globalThis.crypto.randomUUID();
    // The basis is the one this edit produced, so the Action refuses the call once anyone changed the frame again.
    agentEdit = { entry, mutationId, bodyVersion: revision?.bodyVersion, published: {
      title, detail: revision ? say('plugins.design.ui.savedAsRevision', 'Saved as version {bodyVersion}', { bodyVersion: revision.bodyVersion }) : say('plugins.design.ui.savedToTheCheckout', 'Saved to the checkout'), state,
      ...(observedSessionId ? { observedSessionId } : {}),
      action: DESIGN_ACTION_IDS.edit, input: { ...mutationBasis(), ...(revision ? { expectedRevision: revision } : {}),
        frameId: entry.frameId, expectedFrameRevision: frameRevision,
        mutationId, operations: projectNativeJsonValueForTransport(entry.inverse), ...(entry.allowLocked ? { allowLocked: true } : {}) },
    } };
  }
  const restoredCheckoutDraft = () => {
    const draft = repo?.draft;
    return draft && 'checkoutMedia' in draft ? draft : undefined;
  };
  const canWrite = () => !repo || !repo.failure && !repo.refreshing;
  const editable = () => committed !== undefined && canEdit && !input.readOnly && !input.frozenPreview && !repo?.refreshing;
  const presence = createDesignPresenceStore();
  const observationLifetime = new AbortController();
  const observationSignal = AbortSignal.any([input.signal, observationLifetime.signal]);
  let builtSource: DesignBuiltSource | undefined;
  const { repoBuildHistory: builtHistory } = input;
  function listenOnEditorWindow<TEvent extends 'online' | 'focus' | 'pointerover'>(event: TEvent, callback: (event: WindowEventMap[TEvent]) => void) {
    const target = input.element.ownerDocument.defaultView;
    if (!target || observationSignal.aborted) return;
    target.addEventListener(event, callback);
    observationSignal.addEventListener('abort', () => target.removeEventListener(event, callback), { once: true });
  }
  let actionResults: Awaited<ReturnType<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>> | undefined;
  type ResolutionCapabilities = Pick<ReturnType<typeof DiscussionDetailsResultV1Schema.parse>['discussion']['capabilities'], 'archive' | 'restore'>;
  type DiscussionPage = NonNullable<Awaited<ReturnType<typeof readDesignCanvasDiscussions>>>;
  type Discussion = {
    build?: DiscussionPage['builtThreads'][number]['build'];
    first: DiscussionOpenedMessageV1;
    canvas?: Parameters<typeof projectDesignDiscussionRead>[5];
    messages: Map<string, ReturnType<typeof projectDesignDiscussionMessage> & { order: number; reactionWriteStart?: number }>;
    throughSeq?: number;
    /** The newest message the Discussion list has reported. */
    listedSeq?: number;
    /** A covered message later than this proposal has already been settled by Home. */
    listedProposalSeq?: number;
    /** The `discussionChanges` its messages were last read in full at. */
    readAtChange?: number;
    resolved: boolean;
    encryptionMode: 'plain' | 'e2ee';
    capabilities: ResolutionCapabilities;
    projection: ReturnType<typeof projectDesignDiscussionRead>;
  };
  const discussions = new Map<string, Discussion>();
  // Reads take their order when they start; local mutations take theirs when confirmed.
  let messageOrder = 0;
  /** Changes reported for the Discussions here. A reaction changes an older message without adding one. */
  let discussionChanges = 0;
  let selectedThread: ReturnType<typeof DiscussionMessageRefV1Schema.parse> | undefined;
  /** The agent proposes in Refine and while Studio awaits a decision on an adjustment. */
  type ProposalContinuation = Pick<DesignProposalReviewItem, 'ref' | 'target'> & {
    adjustment?: DesignProposalReviewItem['ref'];
    /** Who was asked. Another maker's proposal waits in the list for its own Review. */
    sessionId?: string;
    /** The Ask as its Session received it, and the Asks it took over from: a late answer to one of those is not this one's. */
    inputId?: string;
    pending?: DesignHandoff;
    replaces?: ProposalContinuation;
  };
  let continuation: ProposalContinuation | undefined;
  const isProposing = () => input.refinement === true || continuation !== undefined;
  let initialProposal: DiscussionOpenedMessageV1['messageRef'] | undefined;
  /** `undefined` until the first resolved page was read; `null` once there is no further page. */
  const cursors: Record<'active' | 'archived', string | null | undefined> = { active: null, archived: undefined };
  const discussionErrors: Partial<Record<'active' | 'archived', string>> = {};
  /** Some comments in this list can't be read here yet. */
  const lockedDiscussions = { active: false, archived: false };
  let discussionState: 'active' | 'archived' = 'active';
  let loadingPage = false;
  let activePages = 0;
  const emptyProjection = { comments: [] as NonNullable<Parameters<typeof DesignCanvasEditor>[0]['comments']>,
    proposals: [] as NonNullable<Parameters<typeof DesignCanvasEditor>[0]['proposals']> };
  let projected: (typeof emptyProjection & { checkoutWork?: DesignWorkV1 }) | undefined = emptyProjection;
  let projectedWork = work;
  let projectedRevision = artifact?.revision;
  // Guest comments on all associated preview links of this Work: read when the comment list opens and after the owner acts on one.
  type LinkReview = Readonly<{ link: DesignLinkReviewLink; comments: readonly DesignLinkReviewComment[]; discussionId?: string }>;
  let linkReview: readonly LinkReview[] = [];
  /** What the copy behind each link asks about its photos. */
  let linkQuestions: readonly string[] = [];
  let linkReviewRead = false;
  let linkReviewReading = false;
  let linkReviewInvalidated = false;
  const linkReviewWatches = new Map<string, { lifetime: AbortController; shareId: string }>();
  let previousLinkReviewEntries: readonly DesignLinkReviewHistoryEntry[] = [];
  let previousLinkReviewNextByArtifact = new Map<string, string | null>();
  let previousLinkReviewLoading = false;
  let previousLinkReviewError: string | null = null;
  let previousLinkReviewArtifactIds: readonly string[] = [];
  let previousLinkReviewActiveIds: ReadonlySet<string> = new Set();
  const hasMorePreviousLinkReviews = () => [...previousLinkReviewNextByArtifact.values()].some((next) => next !== null);
  const linkReviewDemand = !input.frozenPreview && !input.readOnly ? { openLinkReview } : {};
  function currentDiscussionDemand(includeLinkReview = true) {
    const linkDemand = includeLinkReview ? linkReviewDemand : {};
    const hasMore = hasMorePreviousLinkReviews();
    const previousLinkReviews =
      linkDemand.openLinkReview &&
      (input.fetchPublicReviewDiscussions || previousLinkReviewEntries.length > 0 || previousLinkReviewLoading || previousLinkReviewError)
        ? {
            entries: previousLinkReviewEntries,
            expressionHost: input.expressionHost,
            hasMore,
            loading: previousLinkReviewLoading,
            error: previousLinkReviewError,
            ...(hasMore ? { loadMore: loadMorePreviousLinkReviews } : {}),
          }
        : undefined;
    return {
      openThread,
      ...(artifact && !input.frozenPreview ? {
        state: discussionState,
        selectState: selectDiscussionState,
        loading: loadingPage,
        error: discussionErrors[discussionState],
        locked: lockedDiscussions[discussionState],
        retry: loadMoreDiscussions,
        countResolved,
        ...(!input.readOnly ? { reopenThread: reopenDiscussion } : {}),
        readPeople,
      } : {}),
      viewerAccountId: input.selfAccountId ?? null,
      ...(input.selfAccountId && input.expressionHost?.mutateDiscussionReaction && !input.frozenPreview
        && (artifact || linkReview.some(review => review.discussionId)) ? { changeReaction } : {}),
      ...(cursors[discussionState] && !loadingPage ? { loadMore: loadMoreDiscussions } : {}),
      ...linkDemand,
      counted: !cursors.active && (!linkDemand.openLinkReview || linkReviewRead),
      resolvedCounted: cursors.archived === null && (!linkDemand.openLinkReview || linkReviewRead),
      ...(previousLinkReviews ? { previousLinkReviews } : {}),
    };
  }

  let observedRevision: ArtifactRevisionV1 | undefined;
  function revisionAhead(revision: ArtifactRevisionV1, basis: ArtifactRevisionV1) {
    return revision.bodyVersion >= basis.bodyVersion && revision.headerVersion >= basis.headerVersion
      && (revision.bodyVersion > basis.bodyVersion || revision.headerVersion > basis.headerVersion);
  }

  function projectDiscussion(discussion: Discussion) {
    const { ref, revision } = artifactBasis();
    const proposalRevision = observedRevision && revisionAhead(observedRevision, revision) ? observedRevision : revision;
    const messages = [...discussion.messages.values()].sort((left, right) => left.row.seq - right.row.seq);
    const visibleMessages = discussion.listedProposalSeq === undefined ? messages : messages.filter(({ row }) =>
      row.docEditProposalDispositionV1?.state !== 'open'
      || row.seq <= discussion.listedProposalSeq! || row.seq > (discussion.listedSeq ?? 0));
    const adjustment = continuation?.adjustment;
    if (adjustment?.discussion.discussionId === discussion.first.discussionId
        && !visibleMessages.some(({ row }) => row.id === adjustment.messageId)) {
      continuation = undefined;
    }
    if (discussion.build) {
      const { first, build } = discussion;
      const comments = messages.flatMap(({ comment }) => comment ? [comment] : []);
      discussion.projection = { proposals: [], ...(comments.length ? { thread: {
        id: first.discussionId, frameId: '', nodeId: '', where: say('plugins.design.built.onBuilt', 'on {built}', { built: designBuiltName(build.number) }),
        built: { number: build.number, viewId: build.viewId }, unpinned: true, resolved: discussion.resolved,
        messages: comments, startedAt: first.createdAt, parent: first.messageRef,
      } } : {}) };
    } else {
      discussion.projection = projectDesignDiscussionRead(discussion.first, visibleMessages, ref, work, proposalRevision, discussion.canvas);
    }
    projected = undefined;
    reportInitialProposalDisposition(discussion);
  }

  function reportInitialProposalDisposition(discussion: Discussion) {
    if (!initialProposal || initialProposal.discussion.discussionId !== discussion.first.discussionId) return;
    const outcome = discussion.messages.get(initialProposal.messageId)?.row.docEditProposalDispositionV1;
    if (!outcome || outcome.state === 'open') return;
    initialProposal = undefined;
    input.onInitialProposalDisposition?.(outcome.state === 'accepted'
      ? { kind: 'accepted', revision: outcome.acceptedRevision } : { kind: 'declined' });
  }

  function addDiscussion(first: DiscussionOpenedMessageV1, resolved: boolean, capabilities: ResolutionCapabilities,
    encryptionMode: Discussion['encryptionMode'], canvas?: Discussion['canvas'], build?: Discussion['build']) {
    const existing = discussions.get(first.discussionId);
    if (existing) {
      existing.resolved = resolved;
      existing.capabilities = capabilities;
      existing.encryptionMode = encryptionMode;
      const hasNewAnchor = (canvas !== undefined && existing.canvas === undefined) || (build !== undefined && existing.build === undefined);
      existing.canvas ??= canvas;
      existing.build ??= build;
      const previous = existing.messages.get(first.id);
      const incoming = first.docEditProposalDispositionV1;
      // A decision replaces the root in place, without changing the thread's sequence.
      if (incoming && incoming.state !== 'open' && previous?.row.docEditProposalDispositionV1?.state !== incoming.state) {
        storeMessage(existing, { ...(previous?.row ?? first), docEditProposalDispositionV1: incoming }, previous?.order);
        projectDiscussion(existing);
      } else if (hasNewAnchor) {
        projectDiscussion(existing);
      } else {
        projected = undefined;
      }
      return existing;
    }
    const discussion: Discussion = { first, canvas, build, resolved, capabilities, encryptionMode, messages: new Map(), projection: { proposals: [] } };
    storeMessage(discussion, first);
    discussions.set(first.discussionId, discussion);
    projectDiscussion(discussion);
    return discussion;
  }

  async function loadDiscussions(initial?: DesignEditorMountInput['initialDiscussions'], refreshActive = false) {
    if (!artifact || loadingPage || !root || observationSignal.aborted) return;
    const { ref } = artifact;
    loadingPage = true;
    const displayedState = discussionState;
    const state = refreshActive ? 'active' : displayedState;
    let cursor = refreshActive ? null : cursors[state];
    const firstPage = cursor == null;
    if (!refreshActive) {
      delete discussionErrors[state];
      render();
    }
    const before = refreshActive ? [...discussions.values()].filter(thread => !thread.resolved) : [];
    try {
      type Page = NonNullable<Awaited<ReturnType<typeof readDesignCanvasDiscussions>>>;
      const pages: Page[] = [];
      const pageCount = refreshActive ? Math.max(1, activePages) : 1;
      do {
        const page = await ((pages.length === 0 ? initial : undefined)
          ?? readDesignCanvasDiscussions(input.executeAction, ref, { state, cursor }, observationSignal));
        if (!root || observationSignal.aborted || !page) return;
        pages.push(page);
        cursor = page.next;
      } while (cursor && pages.length < pageCount);

      const threads = pages.flatMap(page => page.threads);
      for (const thread of threads) adoptListedDiscussion(thread);
      for (const page of pages) adoptBuiltThreads(page.builtThreads);
      lockedDiscussions[state] = pages.some(page => page.locked) || (!firstPage && lockedDiscussions[state]);
      cursors[state] = cursor;
      if (state === 'active') activePages = firstPage ? pages.length : activePages + pages.length;
      // A missing active thread may still be beyond the range read, or hidden on an incomplete page.
      if (refreshActive && !cursor && !pages.some(page => page.locked || page.incomplete)) {
        const listed = new Set(pages.flatMap(page => [...page.threads, ...page.builtThreads].map(thread => thread.first.discussionId)));
        for (const discussion of before) {
          const id = discussion.first.discussionId;
          if (!discussion.resolved && discussions.get(id) === discussion && !listed.has(id)) {
            discussions.delete(id);
            if (selectedThread?.discussion.discussionId === id) selectedThread = undefined;
            projected = undefined;
          }
        }
      }
      return threads;
    } catch (error) {
      if (!refreshActive && root && !observationSignal.aborted) {
        const message = await failureText(error, say('plugins.design.ui.designDiscussionsCouldNotBe', 'Design discussions could not be read.'), input.presentFailure, observationSignal);
        if (root && !observationSignal.aborted) discussionErrors[state] = message;
      }
    } finally {
      loadingPage = false;
      if (root && !observationSignal.aborted) {
        if (displayedState !== discussionState) void loadDiscussions();
        if (changedAgain && !readingChanges && !loadingPage) {
          changedAgain = false;
          void readChangedDiscussions();
        }
        render();
      }
    }
  }

  /** The first resolved page, read as the comment list opens so its number shows. Opening Resolved reads and reports failures. */
  function countResolved() {
    if (!artifact || !root || discussionState === 'archived') return;
    void readDesignCanvasDiscussions(input.executeAction, artifact.ref, { state: 'archived', cursor: null }, observationSignal).then((page) => {
      if (!root || observationSignal.aborted || !page) return;
      for (const thread of page.threads) adoptListedDiscussion(thread);
      adoptBuiltThreads(page.builtThreads);
      if (cursors.archived === undefined) {
        lockedDiscussions.archived = page.locked;
        cursors.archived = page.next;
      }
      render();
    }, () => undefined);
  }

  function adoptBuiltThreads(threads: DiscussionPage['builtThreads']) {
    for (const thread of threads) {
      const discussion = addDiscussion(thread.first, thread.archived, thread.capabilities, thread.encryptionMode, undefined, thread.build);
      discussion.listedSeq = Math.max(discussion.listedSeq ?? 0, thread.messageSeq);
    }
    if (threads.length) builtSource?.commented();
  }

  function adoptListedDiscussion(thread: NonNullable<Awaited<ReturnType<typeof readDesignCanvasDiscussions>>>['threads'][number]) {
    addDiscussion(thread.first, thread.archived, thread.capabilities, thread.encryptionMode, thread.canvas);
    const discussion = discussions.get(thread.first.discussionId);
    if (!discussion) return;
    if (thread.messageSeq < (discussion.listedSeq ?? 0)) return;
    discussion.listedSeq = thread.messageSeq;
    if (thread.newestOpenProposal === undefined) return;
    discussion.listedProposalSeq = thread.newestOpenProposal?.seq ?? 0;
    if (thread.newestOpenProposal) storeMessage(discussion, thread.newestOpenProposal);
    projectDiscussion(discussion);
  }

  let reviewedProposal: DesignProposalReviewItem['ref'] | undefined;
  function holdReviewedProposal(ref: DesignProposalReviewItem['ref'] | undefined) {
    reviewedProposal = ref;
  }

  let readingChanges = false;
  let changedAgain = false;
  /** Refresh the loaded active pages when the host reports a change. */
  async function readChangedDiscussions() {
    if (!root || observationSignal.aborted || (!artifact && !linkReviewReading && !linkReview.length)) return;
    if (readingChanges || loadingPage) { changedAgain = true; return; }
    readingChanges = true;
    try {
      // An empty review cannot be watched by ID, even when publishing reserved one.
      if (linkReviewReading) linkReviewInvalidated = true;
      await Promise.all(linkReview.filter(({ link, discussionId }) => !link.cloudDestination && !discussionId)
        .map(({ link }) => refreshLinkReviewComments(link, undefined, undefined, observationSignal)));
      if (!artifact || !root || observationSignal.aborted) return;
      if (loadingPage) { changedAgain = true; return; }
      const threads = await loadDiscussions(undefined, true);
      if (!root || observationSignal.aborted || !threads) return;
      const named = input.initialProposalRef ? initialProposal : undefined;
      const held = reviewedProposal;
      const refreshes: Promise<void>[] = [];
      if (named && selectedThread?.discussion.discussionId !== named.discussion.discussionId
          && !threads.some(thread => thread.first.discussionId === named.discussion.discussionId && thread.first.id === named.messageId)) {
        const refresh = refreshInitialProposal();
        if (refresh) refreshes.push(refresh);
      }
      if (held && !pluginJsonValuesEqual(held, named)
          && selectedThread?.discussion.discussionId !== held.discussion.discussionId) {
        const discussion = discussions.get(held.discussion.discussionId);
        const row = discussion?.messages.get(held.messageId)?.row;
        const listed = threads.find(thread => thread.first.discussionId === held.discussion.discussionId);
        // The list supplies the root and newest open reply. An earlier open reply needs its own disposition.
        if (discussion && row && listed?.first.id !== row.id && listed?.newestOpenProposal?.id !== row.id
            && discussion.projection.proposals.some(proposal => proposal.ref.messageId === held.messageId)) {
          refreshes.push(refreshEditedMessages(discussion, [row.seq], observationSignal));
        }
      }
      await Promise.all(refreshes);
    } catch {
      // The next change, or opening Comments, reads them again.
    } finally {
      readingChanges = false;
      if (changedAgain && !loadingPage) { changedAgain = false; void readChangedDiscussions(); }
    }
  }

  function selectDiscussionState(state: 'active' | 'archived') {
    if (discussionState === state) return;
    discussionState = state;
    projected = undefined;
    void loadDiscussions();
    render();
  }

  function openThread(discussionId: string) {
    const discussion = discussions.get(discussionId);
    if (!discussion) return;
    selectedThread = discussion.first.messageRef;
    const { ref } = artifactBasis();
    const lifetime = new AbortController();
    const signal = AbortSignal.any([observationSignal, lifetime.signal]);
    const active = () => root && !signal.aborted && discussions.get(discussionId) === discussion;
    let dispose: (() => void | Promise<void>) | undefined;
    let reading = false;
    let invalidated = false;
    let summaryInvalidated = false;
    let readOnOpen = discussion.readAtChange !== discussionChanges;

    const refresh = async (readSummary = false) => {
      if (!active()) return;
      summaryInvalidated ||= readSummary;
      if (reading) { invalidated = true; return; }
      reading = true;
      const checkSummary = summaryInvalidated;
      summaryInvalidated = false;
      const change = discussionChanges;
      let readAll = readOnOpen;
      try {
        if (checkSummary) {
          const summary = DiscussionDetailsResultV1Schema.parse(await input.executeAction('discussion.get', { discussionId }, { signal }));
          if (!active() || summary.serverId !== ref.serverId || summary.discussion.id !== discussionId) return;
          const capabilities = summary.discussion.capabilities;
          const capabilitiesChanged = discussion.capabilities.archive !== capabilities.archive || discussion.capabilities.restore !== capabilities.restore;
          discussion.capabilities = capabilities;
          discussion.encryptionMode = summary.discussion.encryptionMode;
          const resolved = summary.discussion.archivedAt !== null;
          if (resolved && !discussion.resolved) {
            finishThreadResolution(discussionId);
            return;
          }
          // A generic observation with no identified summary transition can include edits to retained replies.
          readAll ||= discussion.resolved === resolved && !capabilitiesChanged;
          if (discussion.resolved !== resolved || capabilitiesChanged) {
            discussion.resolved = resolved;
            projected = undefined;
            render();
          }
        }
        let afterSeq = readAll ? undefined : discussion.throughSeq;
        if (afterSeq !== undefined) {
          for (const { row } of discussion.messages.values()) {
            if (row.docEditProposalDispositionV1?.state === 'open') afterSeq = Math.min(afterSeq, row.seq - 1);
          }
        }
        const order = ++messageOrder;
        const result = await readDesignDiscussionMessages(input.executeAction, ref.serverId,
          { discussionId, ...(afterSeq === undefined ? {} : { afterSeq }) }, signal);
        if (!active() || !result) return;
        discussion.throughSeq = Math.max(discussion.throughSeq ?? 0, result.throughSeq);
        if (readAll) { readOnOpen = false; discussion.readAtChange = change; }
        storeReadMessages(discussion, result.messages, order, signal);
      } catch (error) {
        const message = await refusalText(error, say('plugins.design.ui.thisDiscussionCouldNotBe', 'This discussion could not be opened.'));
        if (active()) input.onStatus(message);
      } finally {
        reading = false;
        if (invalidated) { invalidated = false; void refresh(); }
      }
    };

    const finish = (subscription: { dispose(): void | Promise<void> }) => {
      void Promise.resolve().then(() => subscription.dispose()).catch(async error => {
        const message = await refusalText(error, say('plugins.design.ui.thisDiscussionObservationCouldNot', 'This discussion observation could not be closed.'));
        if (root && !input.signal.aborted) input.onStatus(message);
      });
    };
    if (input.watchDiscussion) {
      void input.watchDiscussion(discussionId, (sequences) => {
        if (!sequences) void refresh(true);
        else if (discussion.throughSeq === undefined || sequences.some(seq => seq > discussion.throughSeq!)) void refresh();
        const held = sequences?.filter(seq => discussion.throughSeq !== undefined && seq <= discussion.throughSeq);
        if (held?.length) void refreshEditedMessages(discussion, held, signal);
      }, { signal }).then(subscription => {
        if (active()) dispose = () => finish(subscription);
        else finish(subscription);
      }).catch(async error => {
        const message = await refusalText(error, say('plugins.design.ui.thisDiscussionCouldNotBeWatched', 'This discussion could not be watched.'));
        if (active()) input.onStatus(message);
      }).then(() => refresh());
    } else {
      void refresh();
    }
    return () => { lifetime.abort(); void dispose?.(); };
  }

  function answersContinuation({ producerV1: producer }: DiscussionOpenedMessageV1, asked: ProposalContinuation) {
    const agent = producer?.kind === 'agent' ? producer : undefined;
    if (asked.sessionId !== undefined && agent?.sessionId !== asked.sessionId) return false;
    const cause = agent?.sourceSession?.sourceInputId;
    for (let earlier = asked.replaces; earlier && cause; earlier = earlier.replaces) if (earlier.inputId === cause) return false;
    return true;
  }

  function storeMessage(discussion: Discussion, message: DiscussionOpenedMessageV1, order = ++messageOrder, reactionWriteStart?: number) {
    const present = discussion.messages.get(message.id);
    if (present && present.order > order) return false;
    const disposition = present?.row.docEditProposalDispositionV1;
    // A read begun before the local decision can return the earlier open state.
    if (disposition && disposition.state !== 'open' && message.docEditProposalDispositionV1?.state === 'open') return false;
    discussion.messages.set(message.id, { ...projectDesignDiscussionMessage(message, input.selfAccountId), order, reactionWriteStart });
    if (message.docEditProposalDispositionV1?.state === 'declined' && disposition?.state !== 'declined') {
      void retireProducerBadge(message.messageRef);
    }
    if (continuation?.ref.discussion.discussionId === discussion.first.discussionId) {
      const content = message.content;
      const target = content && 'kind' in content && content.kind === 'canvas_edit_proposal' ? content.proposal.target : undefined;
      const disposition = message.docEditProposalDispositionV1?.state;
      const adjustment = continuation.adjustment && discussion.messages.get(continuation.adjustment.messageId);
      if (disposition === 'open' && message.replyTarget?.kind === 'message'
          && message.replyTarget.messageId === continuation.ref.messageId
          && answersContinuation(message, continuation)
          && target?.baseRevision.bodyVersion === continuation.target.baseRevision.bodyVersion
          && pluginJsonValuesEqual({ ...target, baseRevision: continuation.target.baseRevision }, continuation.target)
          && (!adjustment || message.seq > adjustment.row.seq)) {
        continuation.adjustment = message.messageRef;
      } else if (disposition === 'declined'
          && pluginJsonValuesEqual(continuation.adjustment ?? continuation.ref, message.messageRef)) {
        continuation = undefined;
      }
    }
    return true;
  }

  function storeReadMessages(discussion: Discussion, rows: readonly DiscussionOpenedMessageV1[], order: number, signal: AbortSignal) {
    let changed = false;
    const conflicts: number[] = [];
    for (const row of rows) {
      const current = discussion.messages.get(row.id);
      if (current && current.order > order && current.reactionWriteStart !== undefined
          && current.reactionWriteStart < order
          && !pluginJsonValuesEqual(current.row.reactions ?? [], row.reactions ?? [])) {
        conflicts.push(row.seq);
      }
      changed = storeMessage(discussion, row, order) || changed;
    }
    if (changed) { projectDiscussion(discussion); render(); }
    // A read begun during a reaction save may have seen either side of the edit.
    if (conflicts.length) void refreshEditedMessages(discussion, conflicts, signal);
  }

  async function refreshEditedMessages(discussion: Discussion, sequences: readonly number[], signal: AbortSignal) {
    const { ref } = artifactBasis();
    const { discussionId } = discussion.first;
    const active = () => root && !signal.aborted && discussions.get(discussionId) === discussion;
    try {
      const selections: DiscussionReadInputV1[] = [...new Set(sequences)].map(seq => ({ discussionId, afterSeq: seq - 1, throughSeq: seq }));
      const order = ++messageOrder;
      const reads = await Promise.allSettled(selections.map(async selection => DiscussionReadResultV1Schema.parse(
        await input.executeAction('discussion.read', selection, { signal }))));
      if (!active()) return;
      const rows = reads.flatMap(read => read.status === 'fulfilled' && read.value.serverId === ref.serverId
        && read.value.discussionId === discussionId ? read.value.messages : []);
      storeReadMessages(discussion, rows, order, signal);
      const failedRead = reads.find(read => read.status === 'rejected');
      if (failedRead) throw failedRead.reason;
    } catch (error) {
      if (active()) input.onStatus(errorMessage(error, say('plugins.design.ui.thisDiscussionCouldNotBeRefreshed', 'This discussion could not be refreshed.')));
    }
  }

  function refreshInitialProposal() {
    if (!initialProposal) return;
    const discussion = discussions.get(initialProposal.discussion.discussionId);
    const message = discussion?.messages.get(initialProposal.messageId);
    if (discussion && message) return refreshEditedMessages(discussion, [message.row.seq], observationSignal);
  }

  async function openInitialProposal(proposalRef: DiscussionOpenedMessageV1['messageRef']) {
    const { discussion: { serverId, discussionId }, messageId } = proposalRef;
    const { ref } = artifactBasis();
    const unavailable = () => new Error(say('plugins.design.ui.theDesignProposalCouldNot', 'The Design proposal could not be opened.'));
    if (serverId !== ref.serverId) throw unavailable();

    async function read(selection: DiscussionReadInputV1) {
      const page = DiscussionReadResultV1Schema.parse(await input.executeAction('discussion.read', selection, { signal: observationSignal }));
      observationSignal.throwIfAborted();
      if (page.serverId !== serverId || page.discussionId !== discussionId) throw unavailable();
      return page.messages;
    }

    let discussion = discussions.get(discussionId);
    const retained = discussion?.messages.get(messageId)?.row;
    const order = ++messageOrder;
    const message = retained ?? (await read({ discussionId, messageId })).find(row => row.id === messageId);
    const content = message?.content;
    const target = content && 'kind' in content && content.kind === 'canvas_edit_proposal' ? content.proposal.target : undefined;
    if (!message?.docEditProposalDispositionV1 || target?.ref.serverId !== serverId || target.ref.artifactId !== ref.artifactId) throw unavailable();

    if (!discussion) {
      // A transcript names a message independently of where its thread is listed.
      const summary = DiscussionDetailsResultV1Schema.parse(await input.executeAction('discussion.get', { discussionId }, { signal: observationSignal }));
      observationSignal.throwIfAborted();
      const { id, anchor, archivedAt, capabilities, encryptionMode } = summary.discussion;
      if (summary.serverId !== serverId || id !== discussionId || anchor?.kind !== 'canvas'
          || anchor.canvas.ref.serverId !== serverId || anchor.canvas.ref.artifactId !== ref.artifactId) throw unavailable();
      const first = message.seq === 1 ? message
        : (await read({ discussionId, afterSeq: 0, throughSeq: 1 })).find(row => row.seq === 1);
      if (!first?.content) throw unavailable();
      addDiscussion(first, archivedAt !== null, capabilities, encryptionMode, anchor.canvas);
      discussion = discussions.get(discussionId)!;
    }
    if (!retained) storeMessage(discussion, message, order);
    projectDiscussion(discussion);
    if (discussion.messages.get(messageId)?.row.docEditProposalDispositionV1?.state === 'open'
        && !discussion.projection.proposals.some(proposal => proposal.ref.messageId === messageId)) throw unavailable();
    initialProposal = proposalRef;
    reportInitialProposalDisposition(discussion);
    render();
  }

  function loadMoreDiscussions() { void loadDiscussions(); }

  async function readPeople(discussionId: string) {
    const { accountActors = [] } = DiscussionParticipantsListResponseV1Schema.parse(
      await input.executeAction('discussion.participants.list', { discussionId }, { signal: observationSignal }));
    return new Map(accountActors.flatMap(actor => {
      const label = classifyAccountActorLabelV1(actor, false);
      const avatarUrl = actor.profile?.avatarUrl;
      return label.kind === 'profile'
        ? [[actor.accountId, designCommentPerson({ name: label.label, ...(avatarUrl ? { avatarUrl } : {}) })] as const] : [];
    }));
  }

  async function changeReaction(discussionId: string, messageId: string, change: DesignReactionChange) {
    const discussion = discussions.get(discussionId);
    const mutate = input.expressionHost?.mutateDiscussionReaction;
    const viewer = input.selfAccountId;
    const inDiscussion = discussion?.messages.has(messageId);
    const linkComment = linkReview.find(review => review.discussionId === discussionId)
      ?.comments.find(comment => comment.id === messageId);
    if ((!inDiscussion && !linkComment) || !mutate || !viewer) return;
    const writeStart = ++messageOrder;
    try {
      const result = await mutate({ discussionId, messageId, change }, { signal: observationSignal });
      if (!root || observationSignal.aborted) return;
      if (!result.ok) throw new PluginError({ code: result.errorCode });
      const currentDiscussion = discussions.get(discussionId);
      const current = currentDiscussion?.messages.get(messageId);
      if (currentDiscussion && current) {
        if (current.order <= writeStart) {
          storeMessage(currentDiscussion, { ...current.row, reactions: result.reactions }, ++messageOrder, writeStart);
          projectDiscussion(currentDiscussion);
        } else if (!pluginJsonValuesEqual(current.row.reactions ?? [], result.reactions)) {
          void refreshEditedMessages(currentDiscussion, [current.row.seq], observationSignal);
        }
      }
      if (linkComment) {
        const review = linkReview.find(review => review.discussionId === discussionId);
        const comment = review?.comments.find(comment => comment.id === messageId);
        if (review && comment) {
          // The signed-in receipt carries Account facts. Guest facts belong to the link review.
          const mine = result.reactions.filter(reaction => reaction.actorId === viewer).map(reaction => ({ ...reaction, mine: true }));
          if (comment === linkComment) {
            linkReview = linkReview.map(entry => entry === review ? { ...entry,
              comments: entry.comments.map(row => row === comment ? { ...row,
                reactions: [...(row.reactions ?? []).filter(reaction => !reaction.mine), ...mine] } : row),
            } : entry);
            projected = undefined;
          } else if (!pluginJsonValuesEqual((comment.reactions ?? []).filter(reaction => reaction.mine), mine)) {
            void refreshLinkReviewComments(review.link, discussionId, undefined, observationSignal);
          }
        }
      }
      render();
    } catch (error) {
      if (root && !observationSignal.aborted) await presentActionFailure(error, say('plugins.design.ui.theReactionCouldNotBe', 'The reaction could not be changed.'));
    }
  }

  async function readLinkReviewComments(link: DesignLinkReviewLink, signal: AbortSignal) {
    const comments: DesignLinkReviewComment[] = [];
    let beforeSeq: number | undefined;
    let discussionId: string | undefined;
    for (;;) {
      const page = PublicShareReviewOwnerOpenedCommentsV1Schema.parse(await input.executeAction(
        'artifact.public_link.comments.list', beforeSeq === undefined ? link : { ...link, beforeSeq }, { signal },
      ));
      discussionId = page.discussionId ?? discussionId;
      comments.push(...page.comments);
      if (page.nextBeforeSeq === null || (beforeSeq !== undefined && page.nextBeforeSeq >= beforeSeq)) break;
      beforeSeq = page.nextBeforeSeq;
    }
    const observedDiscussionId = !link.cloudDestination && comments.length ? discussionId : undefined;
    return { comments, discussionId, observedDiscussionId };
  }

  async function readLinkReview() {
    const signal = observationSignal;
    const { previews, cloudPreviews = [] } = DesignPreviewListResultSchema.parse(
      await input.executeAction(DESIGN_ACTION_IDS.previewList, { ref: workRef }, { signal }),
    );
    const publications = [...previews, ...cloudPreviews].map(preview => {
      const address: Omit<DesignLinkReviewLink, 'shareId'> = { artifactId: preview.artifactId, ...('cloudDestination' in preview ? { cloudDestination: preview.cloudDestination } : {}) };
      return { preview, address };
    });
    const previewArtifactIds = previews.map(({ artifactId }) => artifactId);
    type PublicationOutcome =
      | { kind: 'ok'; entries: { link: DesignLinkReviewLink; comments: DesignLinkReviewComment[]; observedDiscussionId: string | undefined; question: string }[] }
      | { kind: 'failure'; publication: Omit<DesignLinkReviewLink, 'shareId'>; cause: unknown };
    const outcomes = await Promise.all(publications.map(async ({ preview, address: publication }): Promise<PublicationOutcome> => {
      try {
        const { publicShares, frozen } = ArtifactActionOutputSchemasV1['artifact.public_link.list'].parse(
          await input.executeAction('artifact.public_link.list', publication, { signal }));
        if (signal.aborted) return { kind: 'ok', entries: [] };
        const entries = await Promise.all(publicShares.map(async (share) => {
          const link: DesignLinkReviewLink = { ...publication, shareId: share.id };
          const { comments, observedDiscussionId } = await readLinkReviewComments(link, signal);
          return { link, comments, observedDiscussionId, question: readDesignPreviewLinkQuestion(preview, frozen) };
        }));
        return { kind: 'ok', entries };
      } catch (cause) {
        if (signal.aborted) throw cause;
        return { kind: 'failure', publication, cause };
      }
    }));
    const reviews: LinkReview[] = [];
    const questions: string[] = [];
    const activeDiscussions = new Map<string, DesignLinkReviewLink>();
    let failure: Extract<PublicationOutcome, { kind: 'failure' }> | undefined;
    for (const outcome of outcomes) {
      if (outcome.kind === 'failure') {
        failure ??= outcome;
        for (const review of linkReview) {
          const { artifactId, cloudDestination } = review.link;
          if (artifactId !== outcome.publication.artifactId
            || !pluginJsonValuesEqual(cloudDestination ?? null, outcome.publication.cloudDestination ?? null)) continue;
          reviews.push(review);
          if (review.discussionId) activeDiscussions.set(review.discussionId, review.link);
        }
        continue;
      }
      for (const { link, comments, observedDiscussionId, question } of outcome.entries) {
        questions.push(question);
        if (observedDiscussionId) activeDiscussions.set(observedDiscussionId, link);
        if (!link.cloudDestination || comments.length) {
          reviews.push({ link, comments, ...(observedDiscussionId ? { discussionId: observedDiscussionId } : {}) });
        }
      }
    }
    return { previewArtifactIds, reviews, questions, activeDiscussions, failure };
  }

  function watchLinkReviews(active: ReadonlyMap<string, DesignLinkReviewLink>) {
    for (const [discussionId, entry] of linkReviewWatches) {
      if (active.get(discussionId)?.shareId !== entry.shareId) unwatchLinkReview(discussionId);
    }
    for (const [discussionId, link] of active) watchLinkReview(discussionId, link);
  }

  function unwatchLinkReview(discussionId: string) {
    linkReviewWatches.get(discussionId)?.lifetime.abort();
    linkReviewWatches.delete(discussionId);
  }

  function watchLinkReview(discussionId: string, link: DesignLinkReviewLink) {
    const watch = input.watchDiscussion;
    if (!watch || linkReviewWatches.has(discussionId)) return;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([observationSignal, lifetime.signal]);
    linkReviewWatches.set(discussionId, { lifetime, shareId: link.shareId });
    void watch(discussionId, sequences => {
      if (!signal.aborted && (sequences === undefined || sequences.length > 0)) {
        void refreshLinkReviewComments(link, discussionId, sequences, signal);
      }
    }, { signal }).then(subscription => {
      const release = () => { void Promise.resolve().then(() => subscription.dispose()).catch(error => {
        if (root && !observationSignal.aborted) input.onStatus(errorMessage(error, say('plugins.design.ui.thisReviewObservationCouldNot', 'This review observation could not be closed.')));
      }); };
      if (signal.aborted) release();
      else signal.addEventListener('abort', release, { once: true });
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      linkReviewWatches.delete(discussionId);
      input.onStatus(errorMessage(error, say('plugins.design.ui.thisReviewCouldNotBe', 'This review could not be watched.')));
    });
  }

  async function refreshLinkReviewComments(link: DesignLinkReviewLink, discussionId: string | undefined, sequences: readonly number[] | undefined, signal: AbortSignal) {
    try {
      const retained = linkReview.find(review => pluginJsonValuesEqual(review.link, link));
      let observedDiscussionId = discussionId;
      let comments: readonly DesignLinkReviewComment[];
      let failedRead: PromiseRejectedResult | undefined;
      if (sequences === undefined) {
        // A whole-Discussion invalidation can remove a message, so replace this link's retained comments.
        const review = await readLinkReviewComments(link, signal);
        if (discussionId !== undefined && review.discussionId !== discussionId) return;
        if (discussionId === undefined && !link.cloudDestination && !review.observedDiscussionId) return;
        observedDiscussionId = review.observedDiscussionId;
        comments = review.comments;
      } else {
        const reads = await Promise.allSettled([...new Set(sequences)].map(async messageSeq => PublicShareReviewOwnerOpenedCommentsV1Schema.parse(
          await input.executeAction('artifact.public_link.comments.list', { ...link, messageSeq }, { signal }))));
        failedRead = reads.find(read => read.status === 'rejected');
        comments = reads.flatMap(read => read.status === 'fulfilled' && read.value.discussionId === discussionId ? read.value.comments : []);
        const changedRetained = retained?.comments.filter(comment => comment.seq !== undefined && sequences.includes(comment.seq)) ?? [];
        if (!comments.length) {
          if (failedRead) throw failedRead.reason;
          if (changedRetained.length > 0) return refreshLinkReviewComments(link, discussionId, undefined, signal);
          return;
        }
        if (!failedRead && changedRetained.some(previous => !comments.some(comment => comment.seq === previous.seq || comment.id === previous.id))) {
          return refreshLinkReviewComments(link, discussionId, undefined, signal);
        }
      }
      if (!root || signal.aborted) return;
      const currentIndex = linkReview.findIndex(review => pluginJsonValuesEqual(review.link, link));
      const current = linkReview[currentIndex];
      if (discussionId === undefined) {
        if (link.cloudDestination ? !current : current && current !== retained) return;
      }
      if (discussionId !== undefined && current?.discussionId !== discussionId) return;
      if (sequences === undefined && current !== retained) {
        // A whole page can remove rows. Read it again if an update settled while it was in flight.
        return refreshLinkReviewComments(link, discussionId, sequences, signal);
      }
      if (sequences !== undefined && current) {
        const byId = new Map(current.comments.map(comment => [comment.id, comment]));
        if (current !== retained) {
          const previousRows = new Map(retained?.comments.map(comment => [comment.id, comment]));
          if (comments.some(comment => byId.get(comment.id) !== previousRows.get(comment.id))) {
            return refreshLinkReviewComments(link, discussionId, sequences, signal);
          }
        }
        for (const comment of comments) byId.set(comment.id, comment);
        comments = [...byId.values()];
      }
      const next = { link, discussionId: observedDiscussionId, comments };
      linkReview = currentIndex < 0 ? [...linkReview, next]
        : linkReview.map((review, index) => index === currentIndex ? next : review);
      if (discussionId && !observedDiscussionId) unwatchLinkReview(discussionId);
      if (observedDiscussionId && !discussionId) {
        previousLinkReviewActiveIds = new Set([...previousLinkReviewActiveIds, observedDiscussionId]);
        watchLinkReview(observedDiscussionId, link);
      }
      projected = undefined;
      render();
      if (failedRead) throw failedRead.reason;
    } catch (error) {
      if (root && !signal.aborted) await presentActionFailure(error, say('plugins.design.ui.commentsOnThePreviewLink', 'Comments on the preview link could not be refreshed.'));
    }
  }
  function refreshChangedLinkReview({ artifactId, shareId, cloudDestination }: DesignLinkReviewLink) {
    const target = { artifactId, shareId, ...(cloudDestination ? { cloudDestination } : {}) };
    const review = linkReview.find(({ link }) => pluginJsonValuesEqual(link, target));
    if (review) void refreshLinkReviewComments(review.link, review.discussionId, undefined, observationSignal);
  }
  async function loadPreviousLinkReviewsPage(append: boolean) {
    const fetchHistory = input.fetchPublicReviewDiscussions;
    if (!fetchHistory || previousLinkReviewArtifactIds.length === 0 || previousLinkReviewLoading || !root || input.signal.aborted) return;
    previousLinkReviewLoading = true;
    previousLinkReviewError = null;
    render();
    try {
      const nextCursors = append ? new Map(previousLinkReviewNextByArtifact) : new Map<string, string | null>();
      const targets = previousLinkReviewArtifactIds.flatMap((previewArtifactId) => {
        const after = append ? (previousLinkReviewNextByArtifact.get(previewArtifactId) ?? undefined) : undefined;
        return append && !after ? [] : [{ previewArtifactId, after }];
      });
      const pages = await Promise.all(targets.map(async ({ previewArtifactId, after }) => ({
        previewArtifactId,
        page: await loadDesignStudioPreviousLinkReviews({
          artifactId: previewArtifactId,
          activeDiscussionIds: previousLinkReviewActiveIds,
          fetchHistory: (query) => fetchHistory(query, { signal: observationSignal }),
          executeAction: input.executeAction,
          signal: observationSignal,
          ...(after ? { after } : {}),
        }),
      })));
      if (!root || input.signal.aborted) return;
      const nextEntries: DesignLinkReviewHistoryEntry[] = [];
      for (const { previewArtifactId, page } of pages) {
        nextEntries.push(...page.entries);
        nextCursors.set(previewArtifactId, page.next);
      }
      if (!root || input.signal.aborted) return;
      previousLinkReviewEntries = append
        ? [...previousLinkReviewEntries, ...nextEntries]
        : nextEntries;
      previousLinkReviewNextByArtifact = nextCursors;
    } catch (error) {
      const message = await refusalText(error, say('plugins.design.ui.previousLinkReviewsCouldNot', 'Previous link reviews could not be read.'));
      if (root && !input.signal.aborted) previousLinkReviewError = message;
    } finally {
      previousLinkReviewLoading = false;
      if (root && !input.signal.aborted) render();
    }
  }
  function loadMorePreviousLinkReviews() {
    if (hasMorePreviousLinkReviews()) void loadPreviousLinkReviewsPage(true);
  }
  function openLinkReview() {
    if (!root || input.signal.aborted) return;
    if (linkReviewReading) { linkReviewInvalidated = true; return; }
    linkReviewReading = true;
    const retained = linkReview;
    void readLinkReview().then(({ previewArtifactIds, reviews, questions, activeDiscussions, failure }) => {
      if (!root || input.signal.aborted) return;
      if (linkReview !== retained) {
        // A per-link refresh settled while this snapshot was in flight. Keep it until a current snapshot arrives.
        linkReviewInvalidated = true;
        return;
      }
      linkReview = reviews;
      linkQuestions = questions;
      linkReviewRead = !failure;
      previousLinkReviewArtifactIds = previewArtifactIds;
      previousLinkReviewActiveIds = new Set(activeDiscussions.keys());
      watchLinkReviews(activeDiscussions);
      projected = undefined;
      render();
      if (failure) {
        const { cause, publication } = failure;
        const message = publication.cloudDestination
          ? Promise.resolve(isPluginError(cause) ? input.presentFailure?.(cause, observationSignal) : undefined)
            .catch(() => undefined).then(words => words ?? errorMessage(cause,
              say('plugins.design.ui.commentsOnTheCloudPreview', 'Comments on the Cloud preview link could not be read.')))
          : refusalText(cause, say('plugins.design.ui.commentsOnThePreviewLinkCould', 'Comments on the preview link could not be read.'));
        void message.then(words => { if (root && !observationSignal.aborted) input.onStatus(words); });
      }
      if (previewArtifactIds.length > 0 && input.fetchPublicReviewDiscussions) {
        void loadPreviousLinkReviewsPage(false);
      }
    }).catch(async (error: unknown) => {
      const message = await refusalText(error, say('plugins.design.ui.commentsOnThePreviewLinkCould', 'Comments on the preview link could not be read.'));
      if (root && !input.signal.aborted) input.onStatus(message);
    }).finally(() => {
      linkReviewReading = false;
      if (linkReviewInvalidated) { linkReviewInvalidated = false; openLinkReview(); }
    });
  }
  const editorChrome = () => {
    const appearance = input.appearanceSource?.current();
    return appearance?.phone && !(input.chrome === 'details' && appearance.pane) ? 'touch' : input.chrome;
  };
  async function presentActionFailure(error: unknown, fallback: string, itemComment?: Parameters<typeof failureText>[4]) {
    if (!root || input.signal.aborted) return;
    // The phone's comment sheet says "Post comment"; the popover's button and the photos page say Send.
    const button = photosOpen && ownerDisplayName ? say('plugins.design.ui.sendTo', 'Send to {name}', { name: ownerDisplayName })
      : photosOpen || editorChrome() !== 'touch' ? say('plugins.design.ui.send', 'Send') : undefined;
    const message = await failureText(error, fallback, input.presentFailure, input.signal, itemComment, button);
    if (root && !input.signal.aborted) input.onStatus(message);
    return message;
  }
  type CommentTarget = Parameters<typeof nodeRef>[0];
  const commentSlot = (target: CommentTarget, parent: unknown) => JSON.stringify([target.frameId, target.nodeId, parent]);
  type PreparedPost =
    | { kind: 'discussion'; key: string; action: ReturnType<typeof prepareDesignComment> }
    | { kind: 'link'; key: string; action: Promise<JsonValue> };
  const preparedPosts = new Map<string, PreparedPost>();
  async function readOwnProfile() {
    const profile = await input.executeAction('account.profile.get', {}, options);
    const read = !isPluginActionApprovalRequestCreated(profile) && isRecord(profile) ? profile : {};
    const words = (value: unknown) => typeof value === 'string' ? value.trim() : '';
    return { name: words(read.name), username: words(read.username) };
  }
  /** The name other people read; a username is never put in its place. */
  const readReviewDisplayName = async (fallback: string) => (await readOwnProfile()).name || fallback;
  async function prepareLinkReply(parent: DesignLinkReviewParent, draft: DesignCommentInput, localId: string): Promise<JsonValue> {
    const name = await readReviewDisplayName(say('plugins.design.ui.owner', 'Owner'));
    const parts = buildDesignCommentParts(draft, localId);
    return {
      artifactId: parent.artifactId, shareId: parent.shareId,
      ...(parent.cloudDestination ? { cloudDestination: parent.cloudDestination } : {}),
      comment: { localId, replyTo: parent.commentId,
        content: { t: 'plain', v: { v: 1, parts, publicReview: { name } } } },
    } as unknown as JsonValue;
  }
  async function replyOnLink(slot: string, parent: DesignLinkReviewParent, draft: DesignCommentInput, localId: string): Promise<DesignCommentSubmissionResult | undefined> {
    try {
      const key = localId;
      let prepared = preparedPosts.get(slot);
      if (prepared?.kind !== 'link' || prepared.key !== key) {
        const action = prepareLinkReply(parent, draft, localId).catch(error => {
          if (preparedPosts.get(slot)?.action === action) preparedPosts.delete(slot);
          throw error;
        });
        prepared = { kind: 'link', key, action };
        preparedPosts.set(slot, prepared);
      }
      const result = await input.executeAction('artifact.public_link.comments.reply', await prepared.action, options);
      if (isPluginActionApprovalRequestCreated(result)) {
        if (root && !input.signal.aborted) input.onStatus(say('plugins.design.ui.approveTheRequestToPostThis', 'Approve the request to post this reply.'));
        return;
      }
      if (!root || input.signal.aborted) return { accepted: true };
      if (preparedPosts.get(slot) === prepared) preparedPosts.delete(slot);
      input.onStatus('');
      refreshChangedLinkReview(parent);
      return { accepted: true };
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.theReplyWasNotPosted', 'The reply was not posted.'), 'comment');
      return { accepted: false, outcomeUnknown: isDesignCommentOutcomeUnknown(error) };
    }
  }
  function moderateLinkComment(thread: DesignCommentThread, commentId: string, change: DesignCommentModeration) {
    const parent = thread.parent;
    if (!isDesignLinkReviewParent(parent)) return;
    const target = { artifactId: parent.artifactId, shareId: parent.shareId, commentId,
      ...(parent.cloudDestination ? { cloudDestination: parent.cloudDestination } : {}) };
    void input.executeAction(change === 'delete' ? 'artifact.public_link.comments.delete' : 'artifact.public_link.comments.set_hidden',
      change === 'delete' ? target : { ...target, hidden: change === 'hide' }, options).then(result => {
      if (isPluginActionApprovalRequestCreated(result) || !root || input.signal.aborted) return;
      refreshChangedLinkReview(parent);
    }).catch(async (error: unknown) => {
      const message = await refusalText(error, say('plugins.design.ui.theCommentCouldNotBe', 'The comment could not be changed.'));
      if (root && !input.signal.aborted) input.onStatus(message);
    });
  }
  async function restoreDiscussion(discussionId: string, discussion: Discussion,
    retry?: Readonly<{ label: string; run(): Promise<void> }>) {
    const restored = await input.executeAction('discussion.restore', { discussionId }, options);
    if (!root || input.signal.aborted) return;
    if (isPluginActionApprovalRequestCreated(restored)) {
      input.onStatus(say('plugins.design.ui.approveTheRequestToReopen', 'Approve the request to reopen this discussion.'), retry);
      return;
    }
    discussion.resolved = false;
    discussion.capabilities = DiscussionDetailsResultV1Schema.parse(restored).discussion.capabilities;
    discussions.set(discussionId, discussion);
    projectDiscussion(discussion);
    projected = undefined;
    render();
    input.onStatus('');
  }

  async function reopenDiscussion(discussionId: string) {
    const discussion = discussions.get(discussionId);
    if (!discussion?.capabilities.restore) return;
    try {
      await restoreDiscussion(discussionId, discussion);
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.theDiscussionCouldNotBe', 'The discussion could not be reopened.'));
    }
  }

  function finishThreadResolution(discussionId: string) {
    const discussion = discussions.get(discussionId);
    if (discussion) discussion.resolved = true;
    if (selectedThread?.discussion.discussionId === discussionId) {
      selectedThread = undefined;
    }
    projected = undefined;
    render();
    if (discussion?.capabilities.restore) {
      const undo = {
        label: say('plugins.design.ui.undo', 'Undo'),
        async run() {
          if (!root || input.signal.aborted || !discussion.resolved) return;
          try {
            await restoreDiscussion(discussionId, discussion, undo);
          } catch (error) {
            if (root && !input.signal.aborted) input.onStatus(errorMessage(error, say('plugins.design.ui.theDiscussionCouldNotBe', 'The discussion could not be reopened.')), undo);
          }
        },
      };
      input.onStatus(say('plugins.design.ui.discussionResolved', 'Discussion resolved.'), undo);
    } else if (discussion) input.onStatus(say('plugins.design.ui.discussionResolved', 'Discussion resolved.'));
  }

  async function resolveThread(discussionId: string): Promise<boolean> {
    try {
      const result = await input.executeAction('discussion.archive', { discussionId }, options);
      if (!root || input.signal.aborted) return false;
      if (isPluginActionApprovalRequestCreated(result)) {
        input.onStatus(say('plugins.design.ui.approveTheRequestToResolve', 'Approve the request to resolve this discussion.'));
        return false;
      }
      const discussion = discussions.get(discussionId);
      if (discussion) discussion.capabilities = DiscussionDetailsResultV1Schema.parse(result).discussion.capabilities;
      finishThreadResolution(discussionId);
      return true;
    } catch (error) {
      if (root && !input.signal.aborted) input.onStatus(errorMessage(error, say('plugins.design.ui.theDiscussionCouldNotBeResolved', 'The discussion could not be resolved.')));
      return false;
    }
  }

  let disposePresence: (() => void) | null = null;
  if (artifact && input.watchPresence && !input.frozenPreview) {
    void input.watchPresence({ kind: 'artifact', artifactId: artifact.ref.artifactId }, (snapshot) => {
      if (!root || input.signal.aborted) return;
      presence.set(designPresenceViewers(snapshot, input.selfAccountId ?? null));
      // The Home pushes the room again as soon as the App is connected, which is later than the browser's own `online`.
      if (snapshot?.state === 'active') retryWhenReachable();
    }, { signal: observationSignal }).then((subscription) => {
      const dispose = () => ('dispose' in subscription ? subscription.dispose() : (subscription as Disposable)[Symbol.dispose]());
      if (!root) dispose();
      else disposePresence = dispose;
    }, async (error: unknown) => {
      const message = await refusalText(error, say('plugins.design.ui.whoIsHereCouldNot', 'Who is here could not be shown.'));
      if (root && !observationSignal.aborted) input.onStatus(message);
    });
  }

  /** A layer of a frame, pinned to the exact revision it was seen at (`CanvasNodeRefV1`). */
  function nodeRef(target: Readonly<{ frameId: string; nodeId: string }>): CanvasNodeRefV1 {
    return designCanvasNodeRef(work, artifactBasis(), target);
  }
  function applyPostedMessage(post: ReturnType<typeof DiscussionPostResultV1Schema.parse>) {
    if (post.serverId !== input.serverId) return;
    const discussion = discussions.get(post.message.discussionId);
    if (!discussion) return post.message.messageRef;
    storeMessage(discussion, post.message);
    // Only extend a covered window when the acknowledgement is the next sequence.
    if (discussion.throughSeq !== undefined && post.message.seq === discussion.throughSeq + 1) discussion.throughSeq = post.message.seq;
    projectDiscussion(discussion);
    return post.message.messageRef;
  }
  function applyProposalResult(result: unknown) {
    const receipt = DesignProposalDiscussionReceiptSchema.parse(result);
    if ('firstMessage' in receipt) {
      if (receipt.serverId !== input.serverId) return;
      const { firstMessage } = receipt;
      addDiscussion(firstMessage, false, receipt.discussion.capabilities, receipt.discussion.encryptionMode);
      return firstMessage.messageRef;
    }
    return applyPostedMessage(receipt);
  }

  async function comment(target: Readonly<{ frameId: string; nodeId: string }>, draft: DesignCommentInput, parent: unknown, localId: string,
    itemEncryptionMode: 'plain' | 'e2ee' | undefined, commentTarget?: CanvasDiscussionNoteV1['target'],
    publicReview?: CanvasDiscussionNoteV1['content']['publicReview']) {
    let itemComment: Parameters<typeof failureText>[4] = 'comment';
    try {
      const slot = commentSlot(target, parent);
      const key = JSON.stringify([localId, itemEncryptionMode]);
      let prepared = preparedPosts.get(slot);
      if (prepared?.kind !== 'discussion' || prepared.key !== key) {
        const committed = target.frameId ? undefined : DiscussionMessageRefV1Schema.safeParse(parent).data;
        const canvas = committed && discussions.get(committed.discussion.discussionId)?.canvas;
        const address = canvas ? { v: 1 as const, ref: canvas.ref, baseRevision: canvas.revision } : commentTarget ?? nodeRef(target);
        prepared = { kind: 'discussion', key, action: prepareDesignComment(address, draft, parent, input.serverId, localId, itemEncryptionMode, publicReview) };
        preparedPosts.set(slot, prepared);
      }
      const { action } = prepared;
      if (action.actionId === 'discussion.reply') {
        if (discussions.get(action.input.discussionId)?.encryptionMode === 'plain') itemComment = 'plainReply';
      } else if (action.input.expectedItemEncryptionMode) itemComment = 'pinnedCreate';
      const posted = await postDesignComment(input.executeAction, action, parent, options);
      if (posted.kind === 'approval') {
        if (root && !input.signal.aborted) input.onStatus(say('plugins.design.ui.approveTheRequestToPost', 'Approve the request to post this comment.'));
        return;
      }
      const created = posted.kind === 'thread' ? posted.created : undefined;
      if (created && created.serverId !== input.serverId) return;
      if (!root || input.signal.aborted) return { accepted: true };
      if (created) {
        const anchor = created.discussion.anchor;
        addDiscussion(created.firstMessage, false, created.discussion.capabilities, created.discussion.encryptionMode,
          anchor?.kind === 'canvas' ? anchor.canvas : undefined);
      } else if (posted.kind === 'reply') applyPostedMessage(posted.post);
      if (preparedPosts.get(slot) === prepared) preparedPosts.delete(slot);
      input.onStatus('');
      render();
      return { accepted: true, ...(created ? { threadId: created.discussion.id, messageRef: created.firstMessage.messageRef } : {}) };
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.theCommentWasNotPosted', 'The comment was not posted.'), itemComment);
      return { accepted: false, outcomeUnknown: isDesignCommentOutcomeUnknown(error) };
    }
  }
  // Everybody but the owner answers a set of photos, whether they may change it or not. The Home takes a comment from every reader.
  const canAnswerAlbum = () => root !== null && !input.signal.aborted && photosOpen
    && 'shared' in opened && opened.shared === true;
  let albumAnswer: Readonly<{
    key: string;
    localId: string;
    review: Promise<NonNullable<CanvasDiscussionNoteV1['content']['publicReview']>>;
  }> | undefined;
  const answerAlbum: DesignAlbumAnswer = async (text, selectedPhotos) => {
    const note = text.trim();
    if (!artifact || !canAnswerAlbum() || !note) return;
    const marks = selectedPhotos.map(({ frameId, nodeId }) => ({ frameId, nodeId, x: 0.5, y: 0.5 }));
    const key = JSON.stringify([note, marks]);
    const address = { v: 1 as const, ref: artifact.ref, baseRevision: artifact.revision };
    if (albumAnswer?.key !== key) {
      albumAnswer = { key, localId: globalThis.crypto.randomUUID(),
        review: readReviewDisplayName(say('plugins.design.ui.happierMember', 'Happier member'))
          .then(name => buildDiscussionPublicReviewDisplayV1(name, marks)) };
    }
    const submitted = albumAnswer;
    let review: Awaited<typeof submitted.review>;
    try {
      review = await submitted.review;
    } catch (error) {
      if (albumAnswer === submitted) albumAnswer = undefined;
      if (!canAnswerAlbum()) return;
      await presentActionFailure(error, say('plugins.design.ui.theCommentWasNotPosted', 'The comment was not posted.'));
      return { accepted: false };
    }
    if (!canAnswerAlbum()) return;
    const result = await comment({ frameId: '', nodeId: '' }, note, undefined, submitted.localId, artifact.storageMode, address, review);
    if (result?.accepted && albumAnswer === submitted) albumAnswer = undefined;
    return result;
  };
  const refinementRecord = {
    kind: buildQualifiedPluginContributionKey({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_WORK_CONTEXT_KIND }),
    id: recordId,
  };

  async function existingRefinementSession(exclude?: { serverId: string; sessionId: string }) {
    const result = SideChatListResultSchema.parse(await input.executeAction(SIDE_CHAT_ACTION_IDS.list, {
      serverId: input.serverId, record: refinementRecord,
    }, { signal: observationSignal }));
    if (result.status !== 'ready' || !('sessions' in result)) throw new Error(say('plugins.design.ui.thePreviousSideChatsCould', 'The previous Side Chats could not be read.'));
    return result.sessions.find(session => session.serverId !== exclude?.serverId || session.sessionId !== exclude.sessionId);
  }

  async function openAgent(prompt: string, detail?: Readonly<Record<string, JsonValue>>,
    { selection: requestedSelection, reviewLayer }: {
      selection?: Readonly<Record<string, JsonValue>>; reviewLayer?: Parameters<typeof nodeRef>[0];
    } = {}) {
    const saved = await savedWork({ leaveRetryVisible: true }).catch((error: unknown) => {
      if (error instanceof Error && isPluginError(error.cause)) throw error.cause;
      throw error;
    });
    if (!saved) return false;
    const reviewFrame = reviewLayer && saved?.work.frames[reviewLayer.frameId];
    const linkedLayer = reviewFrame && reviewLayer && Object.hasOwn(reviewFrame.layerTree.nodes, reviewLayer.nodeId) ? reviewLayer : undefined;
    const selection = requestedSelection ?? (linkedLayer && !saved?.artifact ? { frameId: linkedLayer.frameId, nodeIds: [linkedLayer.nodeId] } : undefined);
    const frameId = selection?.frameId;
    const frame = typeof frameId === 'string' ? saved?.work.frames[frameId] : undefined;
    if (selection && !frame) throw new Error(say('plugins.design.ui.theSelectedFrameIsNo', 'The selected frame is no longer in the design.'));
    const selected = selection && frame ? { ...selection, expectedFrameRevision: frame.frameRevision } : undefined;
    const contextDetail = { ...saved?.basis, ...(projectKey ? { projectKey } : {}), ...detail,
      ...(linkedLayer && saved?.artifact ? { target: designCanvasNodeRef(saved.work, saved.artifact, linkedLayer) } : {}),
      ...selected,
    };
    const revision = 'revision' in saved.exportTarget ? saved.exportTarget.revision.bodyVersion : saved.exportTarget.repoSaveBasis;
    const request: Parameters<PluginUiHostApi['openSideChat']>[0] = { kind: 'seed', record: refinementRecord, seed: {
      prompt,
      ...(selected ? { attachments: [designSelectionAttachment({ ...saved.basis, ...selected })] } : {}),
      currentUiContext: designUiContext({ title, reference: workRef, ...(revision === undefined ? {} : { revision }), detail: contextDetail }),
    } };
    return input.hostApi?.openSideChat(request);
  }

  function refinementSelection(target: CanvasNodeRefV1, parentMessageRef?: DiscussionOpenedMessageV1['messageRef']) {
    return {
      frameId: target.frameId,
      ...(input.refinementRound ? { round: input.refinementRound } : {}),
      target, selection: [target.nodeId], ...(parentMessageRef ? { parentMessageRef } : {}),
    };
  }

  function openRefinementDraft(prompt: string, target: CanvasNodeRefV1, parentMessageRef?: DiscussionOpenedMessageV1['messageRef'],
    builtObservation?: Readonly<{ number: number; observationId: string; text: string }>) {
    const selection = refinementSelection(target, parentMessageRef);
    return input.hostApi?.openSideChat({ kind: 'seed', record: refinementRecord, seed: {
      prompt,
      attachments: [designSelectionAttachment(selection, DESIGN_REFINEMENT_ATTACHMENT_ID)],
      ...(builtObservation ? { postCreateAction: {
        action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtAccept },
        input: { designArtifactRef: { kind: 'artifact', ...target.ref }, number: builtObservation.number,
          update: { kind: 'change', observationId: builtObservation.observationId } },
        sessionIdPath: 'update.sessionId', firstInputIdPath: 'update.inputId', beforeFirstMessage: true,
      } } : {}),
      currentUiContext: designUiContext({ title, reference: target.ref, revision: target.baseRevision.bodyVersion,
        detail: { ...(projectKey ? { projectKey } : {}), ...selection, ...(builtObservation ? { builtObservation } : {}) } }),
    } }, { signal: observationSignal });
  }

  type ProposalMessageRef = DiscussionOpenedMessageV1['messageRef'];
  let retireRefinementSelection: ((onlyFor?: ProposalMessageRef) => Promise<boolean>) | undefined;

  async function retireProducerBadge(onlyFor?: ProposalMessageRef) {
    const retire = retireRefinementSelection;
    if (!retire) return;
    try {
      if (await retire(onlyFor) && retireRefinementSelection === retire) retireRefinementSelection = undefined;
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.theSessionComposerCouldNot', 'The Session composer could not verify this Design badge.'));
    }
  }

  async function openRefinementSession(host: Pick<PluginUiHostApi, 'openSideChat' | 'readComposer' | 'applyComposer'>,
    session: { serverId: string; sessionId: string }, target: CanvasNodeRefV1, parentMessageRef?: DiscussionOpenedMessageV1['messageRef'],
    { fallbackOnUnavailable = false } = {}) {
    const options = { signal: observationSignal };
    const { serverId, sessionId } = session;
    try {
      await host.openSideChat({ kind: 'existing', serverId, sessionId, record: refinementRecord }, options);
    } catch (error) {
      if (fallbackOnUnavailable) return false;
      throw error;
    }
    if (observationSignal.aborted) return false;
    const ref = { kind: 'session' as const, sessionId };
    const composer = await host.readComposer(ref, options);
    if (observationSignal.aborted) return false;
    const message = say('plugins.design.ui.theSessionComposerCouldNot', 'The Session composer could not verify this Design badge.');
    if (composer.status !== 'ready') {
      if (fallbackOnUnavailable) return false;
      throw new PluginError({ code: composer.status, message });
    }
    const attachment = designSelectionAttachment(refinementSelection(target, parentMessageRef), DESIGN_REFINEMENT_ATTACHMENT_ID);
    const applied = await host.applyComposer(ref, { expectedRevision: composer.snapshot.revision,
      operations: [{ kind: 'attachment.add', ...attachment }],
    }, options);
    if (applied.status !== 'applied') {
      throw new PluginError({ code: applied.status === 'invalidOperation' ? applied.reason : applied.status,
        details: applied, message: applied.status === 'conflict'
          ? say('plugins.design.ui.theComposerChangedTryAdding', 'The composer changed. Try adding these parts again.')
          : message });
    }
    retireRefinementSelection = async onlyFor => {
      if (onlyFor && (!parentMessageRef || onlyFor.messageId !== parentMessageRef.messageId
        || onlyFor.discussion.discussionId !== parentMessageRef.discussion.discussionId
        || onlyFor.discussion.serverId !== parentMessageRef.discussion.serverId)) return false;
      const current = await host.readComposer(ref, options);
      if (current.status !== 'ready') throw new PluginError({ code: current.status, message });
      const attached = current.snapshot.attachments.find(item => item.attachment.pluginId === DESIGN_PLUGIN_ID
        && item.attachment.localId === DESIGN_REFINEMENT_ATTACHMENT_ID && item.key === attachment.value.key);
      if (!attached || observationSignal.aborted) return true;
      const removed = await host.applyComposer(ref, { expectedRevision: current.snapshot.revision,
        operations: [{ kind: 'attachment.remove', instanceId: attached.instanceId }],
      }, options);
      if (removed.status !== 'applied') {
        throw new PluginError({ code: removed.status === 'invalidOperation' ? removed.reason : removed.status, message });
      }
      return true;
    };
    return true;
  }

  async function tellAgent(target: { frameId: string; nodeId: string }, note: string): Promise<DesignCommentSubmissionResult | undefined> {
    if (input.signal.aborted) return;
    try {
      const saved = await savedWork({ leaveRetryVisible: true });
      if (!saved) return { accepted: false };
      const frame = saved.work.frames[target.frameId];
      const pin = saved.exportTarget;
      if (!frame || !Object.hasOwn(frame.layerTree.nodes, target.nodeId)) {
        throw new Error(say('plugins.design.ui.theSelectedFrameIsNo', 'The selected frame is no longer in the design.'));
      }
      const result = await tellDesignAgent(input.executeAction, { serverId: input.serverId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}), title: saved.title, work: saved.work,
        target: 'repoSaveBasis' in pin ? { ...target, ...pin, frameRevision: frame.frameRevision,
          viewportId: frame.viewportId, modeId: frame.modeId } : designCanvasNodeRef(saved.work, pin, target), note }, { ...options, host: input.hostApi });
      if (!root || input.signal.aborted) return;
      // The feedback composer keeps and settles its own approval receipt.
      if (!result.handoff.approvalPending) input.onStatus(result.handoff.outcome);
      return result;
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.theFeedbackWasNotSent', 'The feedback was not sent.'));
      return { accepted: false };
    }
  }

  async function refineSaved(refine: (revision: ArtifactRevisionV1) => Promise<void>) {
    try {
      const saved = await savedWork({ leaveRetryVisible: true });
      if (saved?.artifact) await refine(saved.artifact.revision);
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.couldNotOpenSideChat', 'Could not open Side Chat.'));
    }
  }

  async function askAgent(target: { frameId: string; nodeId: string }, draft: DesignCommentInput, parent: unknown): Promise<DesignCommentSubmissionResult | undefined> {
    if (!input.hostApi || !root || input.signal.aborted) return;
    const text = designCommentInputText(draft).trim();
    if (isDesignLinkReviewParent(parent)) {
      try {
        const linkThread = projected?.comments.find(entry => entry.source === 'link' && entry.parent === parent);
        const opened = await openAgent(text || 'Please look at this guest review comment.', {
          untrustedLinkReview: {
            artifactId: parent.artifactId,
            shareId: parent.shareId,
            commentId: parent.commentId,
            comments: (linkThread?.messages ?? []).map(message => ({
              id: message.id,
              author: message.author.name,
              text: message.text,
            })),
          },
        }, { reviewLayer: target });
        if (opened !== false && root && !input.signal.aborted) return { accepted: true };
      } catch (error) {
        await presentActionFailure(error, say('plugins.design.ui.couldNotOpenSideChat', 'Could not open Side Chat.'));
      }
      return undefined;
    }
    const committedParent = DiscussionMessageRefV1Schema.safeParse(parent);
    if (!committedParent.success) return text ? tellAgent(target, text) : { accepted: false };
    const result = { accepted: false };
    if (committedParent.success && root && !input.signal.aborted) {
      try {
        const opened = await openAgent(text || 'Please look at this Design comment.', {
          parentMessageRef: committedParent.data,
        }, { reviewLayer: target });
        result.accepted = Boolean(opened !== false && root && !input.signal.aborted);
      } catch (error) {
        await presentActionFailure(error, say('plugins.design.ui.couldNotOpenSideChat', 'Could not open Side Chat.'));
      }
    }
    return result;
  }

  async function refineLatestForProposal(proposal: DesignProposalReviewItem) {
    if (!artifact) return false;
    const failure = await enqueue(async () => {
      await reopen(undefined, proposal.currentRevision);
      if (root && !observationSignal.aborted) await input.onSavedRevision?.(artifact.revision);
    }, false, async error => {
      await presentActionFailure(error, say('plugins.design.ui.theWorkCouldNotBe', 'The design could not be reopened.'));
    });
    return !failure && Boolean(root && !observationSignal.aborted);
  }

  const builtHandoff = createSavedDesignBuildHandoff({
    executeAction: input.executeAction,
    openNewSession: (...draft) => {
      if (!input.hostApi?.openNewSession) throw new Error(say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.'));
      return input.hostApi.openNewSession(...draft);
    },
  });
  /** Repair, Try again, Build again and what was drawn go to the Session that built it. */
  async function askBuilder(request: SavedDesignBuildRequest): Promise<string | undefined> {
    // What a person decided is carried out, also when the page closes.
    const { signal } = new AbortController();
    const result = await builtHandoff(request, { signal }).catch(async error => {
      if (!root || input.signal.aborted) throw error;
      const fallback = say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.');
      throw new Error(await failureText(error, fallback, input.presentFailure, input.signal), { cause: error });
    });
    const shown = root && !input.signal.aborted;
    if (result.kind === 'origin_unavailable') {
      if (shown) input.onStatus(say('plugins.design.built.sessionGone', 'The Session that built it can’t be reached.'), {
        label: say('plugins.design.built.openNewSession', 'Open a new Session'),
        run: async () => { await builtHandoff(request, { signal, destination: 'new_session_draft' }); },
      });
      return;
    }
    if (result.kind !== 'existing') return;
    const handoff = await presentDesignHandoff(input.hostApi, result.handoff, signal);
    if (handoff.approvalPending) {
      if (shown) input.onStatus(handoff.outcome);
      return;
    }
    if (!handoff.delivered) throw new Error(handoff.outcome);
    return handoff.session?.sessionId;
  }

  /** Asks a Session for a proposal on this part of the design. */
  const requestProposal = async (serverId: string, sessionId: string, text: string, target: CanvasNodeRefV1,
    options?: { parentMessageRef?: DiscussionOpenedMessageV1['messageRef']; idempotencyKey?: string }) =>
    readDesignHandoff(await input.executeAction(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
      v: 1,
      sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [{ serverId, sessionId }] } },
      delivery: 'send',
      input: { text, attachments: [designSelectionAttachment(refinementSelection(target, options?.parentMessageRef), DESIGN_REFINEMENT_ATTACHMENT_ID)] },
      idempotencyKey: options?.idempotencyKey ?? `design-refinement:${globalThis.crypto.randomUUID()}`,
    }, { signal: observationSignal }));

  /** Built → Change the design: whoever built it proposes the change. */
  async function changeDesignAsBuilt({ number, observationId, frameId, text, sessionId }: Parameters<NonNullable<Parameters<typeof createDesignBuiltSource>[0]['changeDesign']>>[0]) {
    const saved = await savedWork();
    const nodeId = saved?.work.frames[frameId]?.layerTree.roots[0];
    if (!saved?.artifact || !nodeId) throw new Error(say('plugins.design.ui.thisDesignPartIsUnavailable', 'This part of the design is unavailable in the latest version.'));
    const target = designCanvasNodeRef(saved.work, saved.artifact, { frameId, nodeId });
    const prompt = `Change the design so that it matches Built ${number}: ${text}`;
    if (sessionId === undefined) await openRefinementDraft(prompt, target, undefined, { number, observationId, text });
    else {
      const serverId = saved.artifact.ref.serverId;
      const caller = input.sessionInputCaller;
      if (!caller || !builtSource) throw new PluginError({ code: 'artifact_content_unavailable' });
      const idempotencyKey = `design-refinement:${globalThis.crypto.randomUUID()}`;
      const localId = derivePluginSessionInputLocalIdV1({ caller, sessionId, idempotencyKey });
      // Approval can outlive this editor. An undelivered input cannot be the source of a proposal.
      await builtSource.recordChange(number, observationId, sessionId, localId);
      const handoff = await presentDesignHandoff(input.hostApi,
        await requestProposal(serverId, sessionId, prompt, target, { idempotencyKey }), observationSignal);
      if (!handoff.delivered && !handoff.approvalPending) throw new Error(handoff.outcome);
      if (root && !observationSignal.aborted) input.onStatus(handoff.outcome);
      // The press is done once it waits. Somebody may approve it hours later, and the page stays usable until then.
      if (handoff.approvalPending) void followDesignHandoffApproval(handoff, {
        wait: input.waitForHandoffApproval, host: input.hostApi, destination: { serverId, sessionId },
        signal: observationSignal, report: next => input.onStatus(next.outcome),
      });
    }
  }

  const proposalId = (ref: DesignProposalReviewItem['ref']) => `${ref.discussion.discussionId}:${ref.messageId}`;
  function pendingAskFor(id: string) {
    for (let asked = continuation; asked; asked = asked.replaces) {
      if (asked.pending && proposalId(asked.ref) === id) return asked.pending;
    }
  }

  function unlinkContinuation(asked: ProposalContinuation) {
    if (continuation === asked) {
      continuation = asked.replaces;
      return true;
    }
    for (let later = continuation; later; later = later.replaces) {
      if (later.replaces !== asked) continue;
      later.replaces = asked.replaces;
      return true;
    }
    return false;
  }

  function commentDraftDevice() {
    return !input.frozenPreview && draftDevice && (artifact || linkReviewDemand.openLinkReview)
      ? { request: draftDevice, key: designFeedbackDraftKey(artifact?.ref ?? { serverId: input.serverId, checkoutId: recordId }) }
      : undefined;
  }

  async function askForAnotherChange(proposal: DesignProposalReviewItem, text: string,
    resumed?: DesignProposalAskSubmission): Promise<DesignCommentSubmissionResult | undefined> {
    const host = input.hostApi;
    const { frameId, nodeId } = proposal.target;
    if (!host || !artifact || observationSignal.aborted) return;
    let target = resumed?.target;
    if (!target) {
      const saved = await savedWork({ leaveRetryVisible: true }).catch(async error => {
        await presentActionFailure(error, say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.'));
        return undefined;
      });
      if (!saved?.artifact) return { accepted: false };
      const frame = saved.work.frames[frameId];
      if (!frame || !Object.hasOwn(frame.layerTree.nodes, nodeId)) {
        input.onStatus(say('plugins.design.ui.thisDesignPartIsUnavailable', 'This part of the design is unavailable in the latest version.'));
        return;
      }
      target = { ...proposal.target, ...designCanvasNodeRef(saved.work, saved.artifact, proposal.target) };
    }
    const pending = pendingAskFor(proposal.id);
    if (pending) return { accepted: false, handoff: pending };
    const destination = resumed?.destination ?? (proposal.producerSessionId
      ? { serverId: proposal.ref.discussion.serverId, sessionId: proposal.producerSessionId } : undefined);
    const nextContinuation: ProposalContinuation = { ref: proposal.ref, target, sessionId: destination?.sessionId, replaces: continuation };
    continuation = nextContinuation;
    const restoreContinuation = () => {
      if (unlinkContinuation(nextContinuation)) render();
    };
    render();
    let handoff: DesignHandoff;
    try {
      if (!destination) {
        await openRefinementDraft(text, target, proposal.ref);
        return { accepted: Boolean(root && !observationSignal.aborted) };
      }
      handoff = resumed ? readDesignHandoff(resumed.receipt) : await presentDesignHandoff(host,
        await requestProposal(destination.serverId, destination.sessionId, text, target, { parentMessageRef: proposal.ref }), observationSignal);
      if (handoff.approvalPending) {
        const device = commentDraftDevice();
        const id = proposalId(proposal.ref);
        let saved = resumed;
        const keepReceipt = async (receipt: NonNullable<DesignHandoff['approvalPending']>) => {
          if (!device || saved?.receipt.artifactId === receipt.artifactId) return;
          const submission = { text, target, receipt, destination };
          await writeDesignProposalAskSubmission(device, id, submission).then(() => { saved = submission; }, reportDraftFailure);
        };
        const reportDraftFailure = () => {
          if (!observationSignal.aborted) input.onStatus(say('plugins.design.ui.theEditWasNotSaved', 'The edit was not saved.'));
        };
        nextContinuation.pending = handoff;
        render();
        const settled = await followDesignHandoffApproval(handoff, {
          wait: input.waitForHandoffApproval, host, destination, signal: observationSignal, keepReceipt,
          report(next) {
            if (next.approvalPending) {
              nextContinuation.pending = next;
              render();
            }
          },
        });
        if (!settled) {
          if (!root || observationSignal.aborted) return;
          return { accepted: false, handoff: { ...handoff, outcome: designMarkupApprovalInbox(handoff.outcome) } };
        }
        handoff = settled;
        if (observationSignal.aborted) return;
        if (device && saved) {
          await settleDesignProposalAskSubmission(device, id, saved)
            .catch(reportDraftFailure);
        }
        nextContinuation.pending = undefined;
        render();
      }
    } catch (error) {
      restoreContinuation();
      await presentActionFailure(error, say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.'));
      return { accepted: false };
    }
    const accepted = handoff.delivered && handoff.sendResult !== undefined;
    if (!accepted) restoreContinuation();
    else if (handoff.sendResult && 'localId' in handoff.sendResult) nextContinuation.inputId = handoff.sendResult.localId;
    if (!resumed && accepted && handoff.session && root && !observationSignal.aborted) {
      if (continuation !== nextContinuation && unlinkContinuation(nextContinuation)) {
        nextContinuation.replaces = continuation;
        continuation = nextContinuation;
      }
      // Side Chat resolves commands from the mounted page as soon as the producer opens.
      flushSync(render);
      try {
        await host.openSideChat({ kind: 'existing', ...handoff.session, record: refinementRecord }, { signal: observationSignal });
      } catch (error) {
        await presentActionFailure(error, say('plugins.design.ui.theRequestWasSentBut', 'The request was sent, but Side Chat could not be opened.'));
      }
    }
    if (!root || observationSignal.aborted) return;
    return { accepted, handoff };
  }

  function decideProposal(proposal: DesignProposalReviewItem, decision: 'accept' | 'decline') {
    const proposalRef = proposal.ref;
    const action = CanvasEditDecisionInputV1Schema.parse(decision === 'accept'
      ? { decision, proposalRef, expectedRevision: proposal.currentRevision }
      : { decision, proposalRef });
    async function applyDecision(refuse?: RefuseSave) {
      const result = await input.executeAction(DESIGN_ACTION_IDS.proposalsDecide, action, options);
      if (!root || input.signal.aborted || awaitingApproval(result, 'proposal', refuse)) return;
      const receipt = DesignProposalDecisionResultSchema.parse(result);
      const { proposalRef, docEditProposalDispositionV1 } = receipt;
      const discussion = discussions.get(proposalRef.discussion.discussionId);
      const message = discussion?.messages.get(proposalRef.messageId);
      if (!discussion || !message) return receipt;
      storeMessage(discussion, { ...message.row, docEditProposalDispositionV1 });
      projectDiscussion(discussion);
      return receipt;
    }
    if (decision === 'accept') enqueueReopeningMutation(async (refuse, snapshot) => {
      const receipt = await applyDecision(refuse);
      if (!receipt || receipt.docEditProposalDispositionV1.state !== 'accepted') return;
      const disposition = receipt.docEditProposalDispositionV1;
      continuation = undefined;
      const { target: { frameId }, operations } = proposal;
      const revision = disposition.acceptedRevision;
      const { work: edited, inverse } = editLinkedDesignLayers(snapshot, repoTokenModes, frameId, operations, revision.bodyVersion);
      const frameRevision = edited.frames[frameId]!.frameRevision;
      return { result: { revision }, frameId, frameRevision, inverse, settlement: receipt.builtSettlement, decidedAt: disposition.decidedBy.atMs };
    }, async ({ result: { revision }, frameId, frameRevision, inverse, settlement, decidedAt }) => {
      try {
        if (committed?.frames[frameId]?.frameRevision === frameRevision && artifactBasis().revision.bodyVersion === revision.bodyVersion) {
          layerHistory.record({ frameId, inverse });
        }
      } finally {
        await retireProducerBadge();
      }
      if (stopped()) return;
      if (settlement?.state === 'settled') {
        builtSource?.showTakenOver(revision.bodyVersion, decidedAt);
        input.onStatus(say('plugins.design.built.designIsChanged', 'The design is changed'));
      } else if (settlement?.state === 'failed') {
        const message = settlement.historyIncomplete
          ? say('plugins.design.built.answersMissing', 'Answers from other versions could not all be read. Something accepted or repaired may show as open.')
          : say('plugins.design.built.changedMarkOpen', 'The design is changed, but its mark on Built may still be open. Choose “{fine}” there.', {
            fine: say('plugins.design.built.fineSo', 'It’s fine so'),
          });
        input.onStatus(message);
      }
    }, ({ result: { revision }, frameId, frameRevision }) => reopen({ frameId, frameRevision }, revision));
    else void applyDecision().then(receipt => {
      if (receipt?.docEditProposalDispositionV1) render();
    }).catch(async error => {
      const message = await refusalText(error, say('plugins.design.ui.theProposalCouldNotBe', 'The proposal could not be decided.'));
      if (root && !input.signal.aborted) input.onStatus(message);
    });
  }

  function offerSaveRestoredDraft() {
    input.onStatus(say('plugins.design.ui.draftRestored', 'Draft restored.'), {
      label: say('plugins.design.ui.saveDraft', 'Save draft'),
      run: async () => { await enqueue(); },
    });
  }

  async function openRepoShare(anchor?: PluginUiOpenResourceAnchorV1) {
    await pending;
    await followCheckout();
    const saved = await savedWork({ leaveRetryVisible: true });
    if (!saved || !('repoSaveBasis' in saved.exportTarget)) return;
    const photoCount = readDesignReviewAlbum(saved.work)?.length;
    await input.openRepoShare?.({ ...saved.exportTarget, name: saved.title, ...(photoCount === undefined ? {} : { photoCount }) }, anchor);
  }

  async function commitCheckout() {
    await pending;
    if (root && !input.signal.aborted && canWrite()) await input.openSourceControl?.();
  }

  async function copyRepoToHome() {
    if (!repo || copyingToHome) return;
    copyingToHome = true;
    render();
    try {
      await pending;
      if (!root || input.signal.aborted) return;
      const draft = repo.failure || restoredCheckoutDraft() ? { title, draft: work, repoTokenModes } : undefined;
      let copyMedia = media;
      let omittedUploads = false;
      if (draft) {
        const missingIds = new Set(draft.draft.assets.filter(id => !copyMedia?.assets.has(id)));
        if (missingIds.size > 0) {
          // A checkout read failure can still leave enough local media to save the draft.
          const checkout = await readRepoDesignEditor(input.executeAction, repo.ref, input.signal, { recover: [...missingIds] })
            .catch(() => undefined);
          if (!root || input.signal.aborted) return;
          if (checkout?.media) {
            copyMedia = mergeDesignPackageMedia(copyMedia, {
              assets: [...checkout.media.assets.values()].filter(asset => missingIds.has(asset.assetId)),
              faces: checkout.media.fontFaces.filter(face => missingIds.has(face.assetId)),
            });
          }
          omittedUploads = [...missingIds].some(id => !copyMedia?.assets.has(id));
        }
      }
      const result = draft && input.binary
        ? await createHostedDesignWork(input.binary, input.executeAction,
            prepareDesignRepoDraftCopy({ ...draft, media: copyMedia }), input.signal)
        : await input.executeAction(DESIGN_ACTION_IDS.copyToAccount, {
            ref: repo.ref, ...(draft ? {
              title: draft.title, draft: draft.draft as unknown as JsonValue,
              ...(draft.repoTokenModes ? { repoTokenModes: draft.repoTokenModes as unknown as JsonValue } : {}),
              ...(copyMedia ? { media: encodeDesignRepoActionMedia({ assets: copyMedia.assets.values(), fontFaces: copyMedia.fontFaces }) } : {}),
            } : {}),
          }, options);
      if (awaitingApproval(result, 'copy')) return;
      const ref = isRecord(result) && isRecord(result.ref) ? result.ref : result;
      if (!isRecord(ref) || typeof ref.artifactId !== 'string') {
        throw new Error(say('plugins.design.ui.theCopyCouldNotBeSaved', 'The copy could not be saved to Happier Home.'));
      }
      const { artifactId } = ref;
      const openWork = input.openWork;
      if (root && !input.signal.aborted) {
        const message = omittedUploads
          ? say('plugins.design.ui.copySavedWithoutUnusedUploads', 'Copy saved to Happier Home without unused uploads that couldn’t be read from the checkout.')
          : say('plugins.design.ui.copySavedToHappierHome', 'Copy saved to Happier Home.');
        input.onStatus(message, openWork ? { label: say('plugins.design.ui.open', 'Open'), run: () => openWork(artifactId) } : undefined);
      }
    } finally {
      copyingToHome = false;
      if (root && !input.signal.aborted) render();
    }
  }

  async function startCopyToRepo() {
    if (!input.copyToRepo || copyingToRepo) return;
    const checkout = input.copyToRepo.checkout ?? await input.copyToRepo.chooseCheckout();
    if (!checkout || !root || input.signal.aborted) return;
    copyCheckout = checkout;
    copyToRepoError = undefined;
    copyingToRepo = 'editing';
    render();
  }

  async function copyArtifactToRepo(target: DesignRepoRef) {
    if (!input.copyToRepo || !artifact || copyingToRepo !== 'editing') return;
    copyingToRepo = 'saving';
    copyToRepoError = undefined;
    render();
    try {
      const saved = await savedWork({ leaveRetryVisible: true });
      if (!saved?.artifact) return;
      const { ref, revision } = saved.artifact;
      const result = await input.executeAction(DESIGN_ACTION_IDS.copyToRepo, { ref, revision, target }, options);
      if (isPluginActionApprovalRequestCreated(result)) {
        input.onStatus(say('plugins.design.ui.approveTheRequestToFinishSavingTheCopy', 'Approve the request to finish saving the copy.'));
        return;
      }
      if (root && !input.signal.aborted) {
        const copied = DesignRepoRefSchema.parse(isRecord(result) ? result.ref : undefined);
        copyingToRepo = undefined;
        await input.copyToRepo.onCopied(copied);
      }
    } catch (error) {
      if (copyingToRepo !== 'saving') throw error;
      if (root && !input.signal.aborted) {
        copyToRepoError = isDesignCheckoutOffline(error) ? designCheckoutOfflineMessage(copyCheckout?.machineName)
          : await failureText(error, say('plugins.design.ui.theEditCouldNotBe', 'The edit could not be saved to the checkout.'),
            input.presentFailure, input.signal);
      }
    } finally {
      if (copyingToRepo === 'saving') copyingToRepo = 'editing';
      if (root && !input.signal.aborted) render();
    }
  }

  /** How this viewer can share: decided once from what the page offers, drawn by the editor's Share menu. */
  const reportOperation = (operation: () => Promise<void>, fallback = say('plugins.design.ui.sharingCouldNotBeOpened', 'Sharing could not be opened.')) => () => {
    void operation().catch(error => {
      if (root && !input.signal.aborted) input.onStatus(errorMessage(error, fallback));
    });
  };
  const shareChoices: DesignShareChoice[] = [
    ...(input.openWorkShare ? [{ id: 'work', label: say('plugins.design.ui.shareWork', 'Share design'), icon: 'users' as const,
      description: say('plugins.design.ui.invitePeopleToViewOr', 'Invite people to view or edit this live design.'),
      onSelect: (anchor?: PluginUiOpenResourceAnchorV1) => reportOperation(async () => {
        const saved = await savedWork({ leaveRetryVisible: true });
        if (saved) await input.openWorkShare!(anchor, readDesignReviewAlbum(saved.work)?.length);
      })() }] : []),
    ...(input.openRepoShare ? [{ id: 'preview', label: say('plugins.design.ui.publishFrozenPreview', 'Publish frozen preview'), icon: 'link' as const,
      description: say('plugins.design.ui.aReadOnlyLinkPinned', 'A read-only link pinned to this version.'), onSelect: (anchor?: PluginUiOpenResourceAnchorV1) => reportOperation(() => openRepoShare(anchor))() }] : []),
    ...(repo ? [{ id: 'copy-home', label: say('plugins.design.ui.copyToHappierHome', 'Copy to Happier Home'), icon: 'copy' as const,
      description: say('plugins.design.ui.createASeparateWorkIn', 'Create a separate design in your Home.'), onSelect: reportOperation(copyRepoToHome) }] : []),
  ];

  /**
   * A write that waits for approval is not a failure: say so, and the reopened Work shows what landed.
   * Inside the write queue it is also an edit this Work does not have yet.
   */
  function awaitingApproval(result: unknown, what: keyof typeof APPROVAL_WAITS, refuse?: RefuseSave) {
    if (!isPluginActionApprovalRequestCreated(result)) return false;
    const message = APPROVAL_WAITS[what];
    refuse?.(new Error(message));
    input.onStatus(message);
    return true;
  }

  function adoptArtifactRevision(revision: ArtifactRevisionV1) {
    artifactBasis().revision = revision;
    // The held adjustment names the drawing that was reviewed. A new body starts a new proposal basis.
    if (continuation && continuation.target.baseRevision.bodyVersion !== revision.bodyVersion) continuation = undefined;
  }

  /** Adopt the saved checkout or the exact Artifact receipt before an optional scene reload. */
  async function adoptMutation(result: unknown, what?: keyof typeof APPROVAL_WAITS, refresh?: boolean | { frameId: string; frameRevision: number },
    refuse?: RefuseSave, keepReopen?: KeepSaveReopen) {
    if (what && awaitingApproval(result, what, refuse)) {
      if (!repo && refresh !== false) await reopen();
      return false;
    }
    if (repo) return adoptRepoMutation(result, repo, keepReopen);
    const revision = readRevision(result);
    if (revision.bodyVersion > artifactBasis().revision.bodyVersion) coverRevision = revision.bodyVersion;
    adoptArtifactRevision(revision);
    if (root && !input.signal.aborted) await input.onSavedRevision?.(revision);
    if (refresh ?? what) await reopen(typeof refresh === 'object' ? refresh : undefined, revision);
    return true;
  }

  /** Retry and reconnect finish reopening the acknowledged save through the same queued operation. */
  function enqueueReopeningMutation<Saved extends { result: unknown }>(
    send: (refuse: RefuseSave, snapshot: DesignWorkV1, keepReopen: KeepSaveReopen) => Promise<Saved | undefined>,
    onReopened?: (saved: Saved) => void | Promise<void>,
    reopenWork: (saved: Saved) => Promise<void> = () => reopen(undefined, undefined, 'own-write'),
  ) {
    const write: SaveWrite = async (snapshot, refuse, _retrying, keepReopen) => {
      const saved = await send(refuse, snapshot, keepReopen);
      if (!saved) return;
      const finish = () => { if (!stopped()) return onReopened?.(saved); };
      const keepReopening: KeepSaveReopen = read => keepReopen(async reopenRefuse => {
        await read(reopenRefuse);
        await finish();
      });
      if (!repo) keepReopening(() => reopenWork(saved));
      if (!await adoptMutation(saved.result, undefined, undefined, refuse, keepReopening)) return;
      if (write.reopenSaved) await write.reopenSaved(refuse);
      else await finish();
    };
    return enqueue(write);
  }

  function mutationBasis(): Record<string, JsonValue> {
    if (repo) return {
      ref: repo.ref, repoSaveBasis: repo.basis,
      ...(repo.confirmedFiles.size ? { confirmUnsupportedMarkup: [...repo.confirmedFiles.keys()] } : {}),
    };
    const { ref, revision } = artifactBasis();
    return { ref, expectedRevision: revision };
  }

  function acceptRepoObservations(basis: DesignRepoSaveBasis, diagnostics?: DesignRepoEditorOpened['diagnostics']) {
    if (!repo) return;
    for (const [file, hash] of repo.confirmedFiles) {
      if (basis.files[file] !== hash) repo.confirmedFiles.delete(file);
    }
    // A write-only receipt carries no preview for an overwritten or replaced member.
    repo.diagnostics = diagnostics ?? repo.diagnostics.filter(({ file }) => basis.files[file] === repo.basis.files[file]);
    repo.basis = basis;
  }

  function acceptRepoSave(basis: DesignRepoSaveBasis, workspaceFileWrite: unknown, diagnostics?: DesignRepoEditorOpened['diagnostics']) {
    if (!repo) return;
    const receipt = DesignRepoSaveResultSchema.shape.workspaceFileWrite.safeParse(workspaceFileWrite).data;
    if (receipt || basis.manifestHash !== repo.basis.manifestHash) repo.revision = receipt?.hash;
    acceptRepoObservations(basis, diagnostics);
  }

  async function adoptRepoMutation(result: unknown, checkout: NonNullable<typeof repo>, keepReopen?: KeepSaveReopen) {
    if (!isRecord(result)) throw new Error(say('plugins.design.ui.theSavedDesignWorkCould', 'The saved Design work could not be read.'));
    const next = DesignWorkV1Schema.parse(result.work);
    const basis = DesignRepoSaveBasisSchema.parse(result.repoSaveBasis);
    const diagnostics = DesignRepoReadResultSchema.shape.diagnostics.optional().parse(result.diagnostics);
    if (stopped()) return false;
    const hasLayerHistory = result.historyBefore !== undefined;
    if (hasLayerHistory && result.historyBefore !== null) {
      // Invalidate only the peer changes the Action saw before applying our layer operations.
      const before = DesignWorkV1Schema.parse(result.historyBefore);
      layerHistory.invalidate(entry => historyLost(entry, committed, before));
    }
    acceptRepoSave(basis, result.workspaceFileWrite, diagnostics);
    if (result.includesCopiedMedia === true || [...collectEditableDesignSceneAssetIds(next)].some(id => !media?.assets.has(id))) {
      // The write landed. Keep the visible scene until its media can be read.
      const read = () => reopenSavedRepo(checkout.ref, basis, result.workspaceFileWrite, hasLayerHistory ? next : undefined);
      if (keepReopen) keepReopen(read);
      else await read();
    } else {
      markPendingCheckoutOverlaps(checkout, next);
      if (!hasLayerHistory) layerHistory.invalidate(entry => historyLost(entry, committed, next));
      committed = next;
    }
    return !stopped();
  }

  async function reopenSavedRepo(ref: DesignRepoRef, basis: DesignRepoSaveBasis, workspaceFileWrite: unknown,
    previous?: DesignWorkV1) {
    const current = await readRepoDesignEditor(input.executeAction, ref, input.signal);
    if (stopped()) return;
    const matches = matchesRepoSceneBasis(basis, current.repoSaveBasis);
    installRepoWork(current, { accepted: matches ? basis : undefined, previous: previous ?? committed });
    if (matches) acceptRepoSave(basis, workspaceFileWrite, current.diagnostics);
  }

  function markPendingCheckoutOverlaps(checkout: NonNullable<typeof repo>, next: DesignWorkV1, acceptedFrameId?: string) {
    if (restoredCheckoutDraft()) return false;
    // A queued edit still belongs to the scene the person saw before this receipt.
    let hasOverlap = false;
    for (const [entry, overlapped] of checkout.pendingEdits) {
      if (overlapped === 'draft') continue;
      if (overlapped || historyLost(entry, committed, next, acceptedFrameId)) {
        checkout.pendingEdits.set(entry, true);
        hasOverlap = true;
      }
    }
    if (committed && work !== committed) checkout.draft ??= { previous: committed };
    return hasOverlap;
  }

  async function sendPage(snapshot: DesignWorkV1, refuse: RefuseSave) {
    const pageId = globalThis.crypto.randomUUID();
    const result = await input.executeAction(DESIGN_ACTION_IDS.pages, {
      ...mutationBasis(), roots: [...snapshot.roots, pageId],
      nodes: { ...snapshot.nodes, [pageId]: { kind: 'screen', title: say('plugins.design.ui.page3', 'Page {value}', { value: snapshot.roots.length + 1 }), children: [] } },
    }, options);
    if (awaitingApproval(result, 'page', refuse)) return;
    return { result, pageId };
  }

  /** One page through the write queue; resolves with it once the reopened Work shows it (the editor opens it). */
  function addPage() {
    let pageId: string | undefined;
    return enqueueReopeningMutation(async (refuse, snapshot) => {
      const saved = await sendPage(snapshot, refuse);
      if (!saved && !repo) await reopen();
      return saved;
    }, saved => { pageId = saved.pageId; }, () => reopen()).then(() => (pageId && work.nodes[pageId] ? pageId : undefined));
  }

  /** A frame on a page (the Work's first page is made first when it has none), optionally seeded with layers. */
  function createFrame(pageId: string | null, layerTree?: DesignLayerTreeV1) {
    const frameId = globalThis.crypto.randomUUID();
    let parentId = pageId;
    return enqueueReopeningMutation(async (refuse, snapshot) => {
      // A retry can still see the earlier scene after the first page was acknowledged.
      if (parentId === null || (parentId === pageId && !snapshot.nodes[parentId])) {
        const saved = await sendPage(snapshot, refuse);
        if (!saved) {
          if (!repo) await reopen();
          return;
        }
        parentId = saved.pageId;
        if (!await adoptMutation(saved.result, undefined, undefined, refuse)) return;
      }
      const result = await input.executeAction(DESIGN_ACTION_IDS.frame, {
        ...mutationBasis(), frame: { frameId, layerTree: layerTree ?? { roots: [], nodes: {} }, stylesheet: '', styles: {} },
        title: say('plugins.design.ui.frame3', 'Frame {value}', { value: Object.keys(snapshot.frames).length + 1 }), parentId,
      } as unknown as JsonValue, options);
      if (awaitingApproval(result, 'frame', refuse)) {
        if (!repo) await reopen();
        return;
      }
      return { result };
    }, undefined, ({ result }) => reopen(undefined, readRevision(result))).then(() => (work.frames[frameId] ? frameId : undefined));
  }

  function addViewport(viewport: DesignWorkV1['viewports'][number]) {
    updateViewports(snapshot => {
      const current = designViewports(snapshot, breakpointProjection && { ...breakpointProjection, personalBreakpoints: [] });
      return current.some(size => size.id === viewport.id) ? null : [...current, viewport];
    });
  }

  /**
   * Read each placed System through the Library Action and refresh it when the host signals a revision change.
   * Keep the observation scoped to the current Work's placements.
   */
  type OpenedLibrary = DesignLibrarySnapshot & DesignLibraryContents & {
    revision: ArtifactRevisionV1;
    readDocument(): ReturnType<typeof readDesignSystemDocument>;
  };
  const libraries = new Map<string, OpenedLibrary>();
  const libraryReads = new Map<string, Promise<OpenedLibrary>>();
  const libraryWatches = new Map<string, { lifetime: AbortController; ready: Promise<void> }>();
  let libraryBasis: DesignWorkV1 | undefined;
  let libraryPlacements: readonly DesignLibraryPlacement[] = [];
  let libraryBehind: readonly DesignLibraryPlacement[] = [];

  function syncLibraryProjection() {
    if (libraryBasis === work) return;
    libraryBasis = work;
    const projectedLibrary = projectDesignLibraryPlacements(work, libraries);
    libraryPlacements = projectedLibrary.placements;
    libraryBehind = projectedLibrary.behind;
  }

  function behindLibraries() {
    syncLibraryProjection();
    return libraryBehind;
  }

  function allLibraryPlacements() {
    syncLibraryProjection();
    return libraryPlacements;
  }

  async function editLibraryParameter(placement: DesignLibraryPlacement, key: string, value: DesignParameterValue | File | undefined) {
    const shown = work;
    let parameterValue: DesignParameterValue | undefined;
    if (value instanceof File) {
      const mime = DESIGN_RASTER_MIME_TYPES.find(type => type === value.type);
      if (!mime) throw new Error(say('plugins.design.ui.chooseAPngJpegWebpOr', 'Choose a PNG, JPEG, WebP, or GIF image.'));
      parameterValue = { kind: 'base64', mime, data: encodeBase64(new Uint8Array(await value.arrayBuffer())) };
    } else parameterValue = value;
    const { frameId, nodeId } = placement;
    const planEdit = (snapshot: DesignWorkV1) => parameterValue === undefined
      ? { ...planDesignPlacementParameterReset(snapshot, frameId, nodeId, key), asset: undefined }
      : planDesignPlacementParameterEdit(snapshot, frameId, nodeId, key, parameterValue, media);
    const replaced = (snapshot: DesignWorkV1, { operations, asset }: ReturnType<typeof planEdit>) => {
      const basis = asset ? includeDesignWorkAssetIds(snapshot, [asset.assetId]) : snapshot;
      const { inverse } = editLinkedDesignLayers(basis, repoTokenModes, frameId, operations, snapshot.frames[frameId]!.frameRevision + 1);
      return inverse.map(edit => edit.op === 'set_parameters'
        ? { ...edit, parameters: edit.parameters.filter(field => field.key === key) }
        : edit);
    };
    const visiblePlan = planEdit(shown);
    const displayedFrame = shown.frames[frameId]!;
    const local = work === shown && visiblePlan.operations.length
      ? foldLayerWrite(frameId, { snapshot: shown, ...visiblePlan, expectedFrameRevision: displayedFrame.frameRevision },
        displayedFrame.frameRevision + 1)
      : undefined;
    let failure: unknown;
    let attemptedFrameRevision: number | undefined;
    const saved = enqueue(async (snapshot, refuse, retrying, keepReopen) => {
      const frame = snapshot.frames[frameId];
      if (!frame) {
        failure = new PluginError({ code: 'version_mismatch' });
        return;
      }
      let plan: ReturnType<typeof planEdit>;
      try {
        plan = snapshot === shown ? visiblePlan : planEdit(snapshot);
        if (plan.operations.length && attemptedFrameRevision === undefined && snapshot !== shown
            && !replacesTheSame(replaced(snapshot, plan), projectNativeJsonValueForTransport(replaced(shown, visiblePlan)))) {
          throw new PluginError({ code: 'version_mismatch' });
        }
      } catch (error) {
        failure = error;
        return;
      }
      const { operations, asset } = plan;
      if (operations.length > 0) {
        attemptedFrameRevision ??= frame.frameRevision;
        const expectedFrameRevision = retrying === 'replace-frame' ? frame.frameRevision : attemptedFrameRevision;
        await writeLayers(snapshot, frameId, expectedFrameRevision, operations, refuse, {
          asset: asset && !snapshot.assets.includes(asset.assetId) ? asset : undefined, keepReopen,
        });
      }
    });
    if (local) {
      work = local;
      observeLibraries();
      render();
    }
    await saved;
    if (failure !== undefined) throw failure;
  }

  function swapTargetsForSystem(systemId: string) {
    const library = libraries.get(systemId);
    if (!library) return;
    return {
      targets: library.blocks.map(block => ({
        systemId,
        blockId: block.id,
        systemBodyVersion: library.bodyVersion,
        title: block.title,
        ...(block.category ? { category: block.category } : {}),
      })),
      readPreviews: library.readPreviews,
    };
  }

  function refreshLibraryPlacement(
    placement: DesignLibraryPlacement,
    mode: 'reset' | 'detach' | 'swap',
    swapTarget?: Readonly<{ systemId: string; blockId: string; systemBodyVersion?: number }>,
  ) {
    return enqueueReopeningMutation(async refuse => {
      const before = artifactBasis().revision.bodyVersion;
      const systemBodyVersion = swapTarget ? swapTarget.systemBodyVersion : placement.systemBodyVersion;
      const payload: Record<string, JsonValue> = {
        ...mutationBasis(),
        frameId: placement.frameId,
        nodeId: placement.nodeId,
        mode,
        ...(mode === 'detach'
          ? {}
          : {
              systemRef: {
                serverId: input.serverId,
                artifactId: swapTarget?.systemId ?? placement.systemId,
              },
            }),
        ...(mode !== 'detach' && systemBodyVersion !== undefined ? { systemBodyVersion } : {}),
        ...(mode === 'swap' && swapTarget ? { blockId: swapTarget.blockId } : {}),
      };
      const result = await input.executeAction(DESIGN_BLOCK_ACTION_IDS.refresh, payload, options);
      if (awaitingApproval(result, `library ${mode}`, refuse)) return;
      if (!isRecord(result) || typeof result.frameRevision !== 'number') {
        throw new Error(say('plugins.design.ui.theLibraryBlockChangeCould', 'The library block change could not be read.'));
      }
      return { result, before, frameRevision: result.frameRevision };
    }, ({ result, before, frameRevision }) => {
      if (committed?.frames[placement.frameId]?.frameRevision !== frameRevision) return;
      const inverse = DesignLayerEditV1Schema.array().safeParse(result.inverse);
      const entry = result.themeModesChanged === true ? recordWholeStep(result, before)
        : inverse.success && inverse.data.length ? recordSavedLayerHistory({ frameId: placement.frameId, inverse: inverse.data }, result)
        : undefined;
      const message = mode === 'reset'
        ? say('plugins.design.ui.localOverridesReset', 'Local overrides reset')
        : mode === 'detach'
          ? say('plugins.design.ui.detachedFromLibrary', 'Detached from library')
          : say('plugins.design.ui.swappedLibraryBlock', 'Swapped library block.');
      showLibraryChange(result, message, entry);
    });
  }

  function observeLibraries() {
    if (!input.readProjectLibrary || !libraryWatches.size) {
      observeLibraryIds();
      return;
    }
    void input.readProjectLibrary(observationSignal).then(id => {
      if (!observationSignal.aborted) observeLibraryIds(id && libraryWatches.has(id) ? id : undefined);
    }, () => {
      if (!observationSignal.aborted) observeLibraryIds();
    });
  }

  function observeLibraryIds(projectLibrary?: string) {
    if (observationSignal.aborted) return;
    const systemIds = designLibrarySystemIds(work);
    const watch = input.frozenPreview ? undefined : input.watchLibrary;
    if (!watch) {
      const unread = systemIds.filter(id => !libraryReads.has(id));
      if (unread.length) void readLibraries(unread);
      return;
    }
    const active = new Set(systemIds);
    if (projectLibrary) active.add(projectLibrary);
    for (const [id, { lifetime }] of libraryWatches) {
      if (active.has(id)) continue;
      lifetime.abort();
      libraryWatches.delete(id);
      libraryReads.delete(id);
      libraries.delete(id);
    }
    for (const id of active) {
      if (libraryWatches.has(id)) continue;
      const lifetime = new AbortController();
      const signal = AbortSignal.any([observationSignal, lifetime.signal]);
      const readPlaced = () => {
        if (!signal.aborted && designLibrarySystemIds(work).includes(id) && !libraryReads.has(id)) void readLibraries([id]);
      };
      const observationFailed = () => {
        libraryWatches.delete(id);
        lifetime.abort();
        if (designLibrarySystemIds(work).includes(id)) showLibraryRetry();
      };
      const ready = watch(id, event => {
        if (signal.aborted) return;
        libraryReads.delete(id);
        if (event === 'invalidated') {
          if (designLibrarySystemIds(work).includes(id)) readPlaced();
          else libraries.delete(id);
          return;
        }
        libraries.delete(id);
        libraryBasis = undefined;
        if (event === 'unavailable') observationFailed();
        else lifetime.abort();
        if (writes === 0) render();
      }, { signal }).then(subscription => {
        const release = () => { void Promise.resolve().then(() => subscription.dispose()).catch(() => undefined); };
        if (signal.aborted) release();
        else {
          signal.addEventListener('abort', release, { once: true });
          libraryReads.delete(id);
          libraries.delete(id);
          readPlaced();
        }
      }, () => {
        if (signal.aborted) return;
        readPlaced();
        observationFailed();
      });
      libraryWatches.set(id, { lifetime, ready });
    }
    return projectLibrary ? libraryWatches.get(projectLibrary) : undefined;
  }

  function readLibraryBlock(value: unknown): DesignLibrarySnapshot['blocks'][number] | undefined {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string' || typeof value.revision !== 'number') return;
    return { id: value.id, title: value.title, revision: value.revision,
      ...(typeof value.category === 'string' ? { category: value.category } : {}) };
  }

  function readLibrarySnapshot(result: unknown): DesignLibrarySnapshot {
    if (!isRecord(result) || !Array.isArray(result.blocks)) throw new Error(say('plugins.design.ui.theLibraryCouldNotBe', 'The library could not be opened.'));
    return { blocks: result.blocks.map(readLibraryBlock).filter(block => block !== undefined) };
  }

  function readLibraryDocument(artifactId: string, revision?: ArtifactRevisionV1) {
    const binary = input.binary?.read && input.binary.releaseRead
      ? { read: input.binary.read, releaseRead: input.binary.releaseRead }
      : undefined;
    return readDesignSystemDocument(input.executeAction, binary, artifactId, {
      ...(revision ? { revision } : {}), includeAssets: true,
    }, options);
  }

  function openLibrary(
    artifactId: string,
    blocks: DesignLibrarySnapshot['blocks'],
    revision: ArtifactRevisionV1,
    opened?: Awaited<ReturnType<typeof readDesignSystemDocument>>,
  ): OpenedLibrary {
    let document = opened ? Promise.resolve(opened) : undefined;
    const previews = new Map<number | '100%', Promise<ReadonlyMap<string, ReactNode>>>();
    function readDocument() {
      if (document) return document;
      document = readLibraryDocument(artifactId, revision).catch(error => {
        document = undefined;
        throw error;
      });
      return document;
    }
    return {
      blocks,
      bodyVersion: revision.bodyVersion,
      revision,
      readDocument,
      readPreviews(height) {
        const previous = previews.get(height);
        if (previous) return previous;
        const projection = readDocument().then(opened =>
          new Map(designLibraryPreviews(opened, height).map(row => [row.id, row.preview])),
        ).catch(error => {
          previews.delete(height);
          throw error;
        });
        previews.set(height, projection);
        return projection;
      },
      async readImages() {
        const opened = await readDocument();
        const resolve = designImageResolver(() => opened.media?.assets);
        return [...opened.media?.assets.values() ?? []].filter(asset => DESIGN_IMAGE_MIME_TYPES.some(mime => mime === asset.mime))
          .map(asset => ({ assetId: asset.assetId, title: opened.system.assetRoles?.[asset.assetId]?.label ?? asset.assetId,
            preview: <img src={resolve(asset.assetId) ?? undefined} alt="" /> }));
      },
    };
  }

  function readLibrary(artifactId: string, includeDocument = false): Promise<OpenedLibrary> {
    const pending = libraryReads.get(artifactId);
    if (pending) return pending;
    const opening = includeDocument
      ? readLibraryDocument(artifactId).then(opened =>
          openLibrary(artifactId, opened.system.blocks ?? [], opened.revision, opened))
      : input.executeAction(DESIGN_BLOCK_ACTION_IDS.list, {
          ref: { serverId: input.serverId, artifactId }, includeLayerTrees: false,
        }, options).then(result => openLibrary(artifactId, readLibrarySnapshot(result).blocks, readRevision(result)));
    const read = opening.then(snapshot => {
      if (libraryReads.get(artifactId) === read) libraries.set(artifactId, snapshot);
      return libraries.get(artifactId) ?? snapshot;
    }).catch(error => {
      if (libraryReads.get(artifactId) === read) libraryReads.delete(artifactId);
      throw error;
    });
    libraryReads.set(artifactId, read);
    return read;
  }

  async function readLibraries(systemIds: readonly string[]) {
    const results = await Promise.allSettled(systemIds.map(id => readLibrary(id)));
    if (!root || input.signal.aborted) return;
    libraryBasis = undefined;
    if (writes === 0) render();
    const active = designLibrarySystemIds(work);
    const failed = systemIds.filter((id, index) => results[index]?.status === 'rejected'
      && active.includes(id) && !libraryReads.has(id));
    if (failed.length) showLibraryRetry();
  }

  function showLibraryRetry() {
    input.onStatus(say('plugins.design.ui.theLibraryCouldNotBe', 'The library could not be opened.'), {
      label: say('plugins.design.ui.retry', 'Retry'),
      run: async () => {
        if (stopped()) return;
        const active = designLibrarySystemIds(work);
        const watching = !input.frozenPreview && input.watchLibrary;
        const unread = active.filter(id => !libraryReads.has(id)
          && (!watching || libraryWatches.get(id)?.lifetime.signal.aborted === false));
        const reconnect = watching && active.some(id => !libraryWatches.has(id));
        if (!reconnect && !unread.length) return;
        input.onStatus('');
        if (reconnect) observeLibraries();
        if (unread.length) await readLibraries(unread);
      },
    });
  }


  function readLayerHistorySteps(result: unknown) {
    if (!isRecord(result) || !Array.isArray(result.frames)) throw new Error(say('plugins.design.ui.theDesignEditCouldNot', 'The Design edit could not be read.'));
    return result.frames.map(frame => {
      if (!isRecord(frame) || typeof frame.frameId !== 'string' || typeof frame.frameRevision !== 'number') {
        throw new Error(say('plugins.design.ui.theDesignEditCouldNot', 'The Design edit could not be read.'));
      }
      return {
        frameId: frame.frameId, frameRevision: frame.frameRevision, inverse: DesignLayerEditV1Schema.array().parse(frame.inverse),
        ...(frame.allowLocked === true ? { allowLocked: true } : {}),
      };
    });
  }

  async function updateLibraryPlacements(placements: readonly DesignLibraryPlacement[], onUpdated?: () => Promise<void>) {
    if (!placements.length) return;
    return enqueueReopeningMutation(async refuse => {
      const before = artifactBasis().revision.bodyVersion;
      const result = await input.executeAction(DESIGN_BLOCK_ACTION_IDS.refresh, {
        ...mutationBasis(),
        placements: placements.map(({ frameId, nodeId, systemId, systemBodyVersion }) => ({
          frameId, nodeId, systemRef: { serverId: input.serverId, artifactId: systemId },
          ...(systemBodyVersion === undefined ? {} : { systemBodyVersion }),
        })),
      }, options);
      if (awaitingApproval(result, 'library update', refuse)) return;
      return { result, before };
    }, ({ result, before }) => {
      const frames = readLayerHistorySteps(result);
      const first = frames[0];
      if (first && frames.every(frame => committed?.frames[frame.frameId]?.frameRevision === frame.frameRevision)) {
        const entry = isRecord(result) && result.themeModesChanged === true ? recordWholeStep(result, before)
          : recordSavedLayerHistory(frames.length === 1 ? first : { ...first, group: frames }, result);
        if (!onUpdated && isRecord(result)) showLibraryChange(result, say('plugins.design.ui.updatedLibraryBlocks', 'Updated library blocks.'), entry);
      }
      return onUpdated?.();
    });
  }

  function showLibraryChange(result: Record<string, unknown>, fallback: string, entry?: DesignLayerHistoryEntry | RestoreStep) {
    const kept = typeof result.localChangesKept === 'number' ? result.localChangesKept : 0;
    const dropped = Array.isArray(result.droppedSlots) ? result.droppedSlots.filter(name => typeof name === 'string') : [];
    const summary = kept > 0 ? sayCount(kept, ['plugins.design.ui.1LocalChangeKept', '1 local change kept.'], ['plugins.design.ui.localChangesKept', '{count} local changes kept.']) : fallback;
    input.onStatus(dropped.length ? say('plugins.design.ui.removedParameters', '{summary} Removed parameters {join}.', { summary, join: dropped.join(', ') }) : summary,
      entry ? { label: say('plugins.design.ui.undo', 'Undo'), run: async () => { await replay('undo', entry); } } : undefined);
  }

  function describeLibrary(row: DesignCatalogRow, projectSystemId?: string) {
    const attached = row.id === projectSystemId;
    const audience = describeDesignLibraryAudience({
      broad: row.publicAudience === 'retained',
      team: row.team || Boolean(row.ownership.teamId),
    });
    return {
      destination: {
        artifactId: row.id,
        title: row.title,
        publicAudience: row.publicAudience,
        ...(audience ? { audience } : {}),
        ...(attached ? { context: say('plugins.design.ui.projectLibrary', 'Project library') }
          : row.team ? { context: say('plugins.design.ui.sharedWithTeam', 'Shared with Team') } : row.projectKey ? { context: say('plugins.design.ui.linkedToAProject', 'Linked to a Project') } : {}),
      },
      writable: row.writable,
      personal: row.personalLibrary,
      attached,
    };
  }

  const libraryListFailure = say('plugins.design.ui.yourDesignSystemsCouldNot', 'Your design systems could not be listed.');
  async function listLibraryPage(signal: AbortSignal, cursor?: string, limit?: number) {
    return readDesignCatalogPage('system', await listDesignArtifacts(input.executeAction, DESIGN_SYSTEM_ARTIFACT_KIND_V1,
      { includeFiling: true, ...(cursor ? { cursor } : {}), ...(limit === undefined ? {} : { limit }) }, { signal }), libraryListFailure);
  }

  function orderDefaultLibraries(rows: readonly DesignCatalogRow[], projectSystemId?: string) {
    const attached = rows.find(row => row.id === projectSystemId);
    const personal = rows.find(row => row.personalLibrary);
    const ordered = rows.filter(row => row !== attached && row !== personal);
    if (personal && personal !== attached) ordered.unshift(personal);
    if (attached) ordered.unshift(attached);
    return ordered;
  }

  async function listLibrarySystems(signal: AbortSignal, defaultFound?: (row: DesignCatalogRow) => boolean) {
    const rows: DesignCatalogRow[] = [];
    let cursor: string | undefined;
    do {
      const page = await listLibraryPage(signal, cursor, defaultFound ? ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 : undefined);
      rows.push(...page.rows);
      cursor = page.cursor;
      if (defaultFound && page.rows.some(defaultFound)) break;
    } while (cursor);
    return { rows, cursor };
  }

  async function libraryCatalog(signal: AbortSignal) {
    const [{ rows }, projectSystemId] = await Promise.all([listLibrarySystems(signal), input.readProjectLibrary?.(signal)]);
    return orderDefaultLibraries(rows, projectSystemId).map(row => describeLibrary(row, projectSystemId));
  }

  async function openLibraryDestinations(signal: AbortSignal): Promise<DesignLibraryDestinationPage> {
    const projectSystemId = await input.readProjectLibrary?.(signal);
    if (projectSystemId && !signal.aborted) await observeLibraryIds(projectSystemId)?.ready;
    signal.throwIfAborted();
    function destinationPage(rows: readonly DesignCatalogRow[], next?: DesignLibraryDestinationPage['next']): DesignLibraryDestinationPage {
      return {
        destinations: rows.map(row => describeLibrary(row, projectSystemId).destination),
        ...(next ? { next } : {}),
      };
    }
    const nextPage = (cursor?: string, exclude?: string) => async (request: AbortSignal): Promise<DesignLibraryDestinationPage> => {
      const page = await listLibraryPage(request, cursor, ARTIFACT_LIST_PAGE_MAX_ITEMS_V1);
      return destinationPage(page.rows.filter(row => row.id !== exclude), page.cursor ? nextPage(page.cursor, exclude) : undefined);
    };
    if (projectSystemId) {
      // Exact header lookup keeps the attached System independent of inventory position.
      const attached = await readListedDesignSystem(input.executeAction, projectSystemId, libraryListFailure, { signal });
      if (attached) return destinationPage([attached], nextPage(undefined, attached.id));
    }
    // Personal membership is private header metadata and cannot be selected by title.
    const { rows, cursor } = await listLibrarySystems(signal, row => row.personalLibrary === true || row.id === projectSystemId);
    return destinationPage(orderDefaultLibraries(rows, projectSystemId), cursor ? nextPage(cursor) : undefined);
  }

  /** Save to library publishes the layer from the Work version the person chose it in. */
  async function saveToLibrary(request: DesignLibrarySaveRequest) {
    const { library, blockId, source } = request;
    const artifactId = library?.artifactId;
    const destination: Record<string, JsonValue> = library ? {
      ref: { serverId: input.serverId, artifactId: library.artifactId }, expectedRevision: library.revision,
    } : { createSystem: {
      title: request.destination.title,
      ...(request.forkFromId ? { forkFrom: { serverId: input.serverId, artifactId: request.forkFromId } } : {}),
    } };

    const result = await input.executeAction(DESIGN_BLOCK_ACTION_IDS.put, {
      ...destination, blockId: blockId ?? globalThis.crypto.randomUUID(), title: request.title,
      ...(request.category ? { category: request.category } : {}),
      fromWork: {
        ref: artifactBasis().ref, revision: source.revision, frameId: request.frameId, nodeId: request.nodeId,
        ...(request.editableParameterKeys === undefined ? {} : { editableParameterKeys: [...request.editableParameterKeys] }),
      },
    }, options);
    if (awaitingApproval(result, 'library block')) return;
    if (isRecord(result)) {
      const libraryId = artifactId ?? (typeof result.artifactId === 'string' ? result.artifactId : undefined);
      const block = readLibraryBlock(result.block);
      if (libraryId && block && !request.forkFromId) {
        const blocks = library?.blocks ?? [];
        const snapshot = openLibrary(libraryId,
          blockId ? blocks.map(entry => entry.id === blockId ? block : entry) : [...blocks, block], readRevision(result));
        libraryReads.set(libraryId, Promise.resolve(snapshot));
        libraries.set(libraryId, snapshot);
        libraryBasis = undefined;
        if (writes === 0) render();
      }
    }
    const savedLibraryId = artifactId ?? (isRecord(result) && typeof result.artifactId === 'string' ? result.artifactId : undefined);
    const savedMessage = blockId && artifactId
      ? say('plugins.design.ui.updatedComponentIn', 'Updated {title} in {library}. Designs that use it can take the update.',
        { title: request.title, library: request.destination.title })
      : say('plugins.design.ui.savedTo', 'Saved {title} to {title2}.', { title: request.title, title2: request.destination.title });
    async function fileSavedLibrary() {
      if (!request.folderId || !savedLibraryId) return;
      const warning = await fileDesignArtifact(input.libraryPresentation?.hostApi, request.folderId, savedLibraryId, input.signal);
      if (warning) input.onStatus(warning, { label: say('plugins.design.ui.retry', 'Retry'), run: fileSavedLibrary });
      else input.onStatus(savedMessage);
    }
    async function completePublication() {
      input.onStatus(savedMessage);
      await fileSavedLibrary();
    }
    if (blockId && artifactId) {
      // The copy that was just published is the new revision: link it to that one, so it does not ask to be updated.
      // A copy somebody changed since, or one placed from another library, keeps its update waiting.
      const latest = committed ?? work;
      const own = latest.frames[request.frameId]?.frameRevision !== source.work.frames[request.frameId]?.frameRevision ? []
        : projectDesignLibraryPlacements(latest, libraries).behind.filter(row => row.systemId === artifactId
          && row.frameId === request.frameId && row.nodeId === request.nodeId && row.blockId === blockId);
      if (own.length) {
        await updateLibraryPlacements(own, completePublication);
        return;
      }
    }
    await completePublication();
  }

  const libraryInsert = {
    destinations: openLibraryDestinations,
    open: readLibrary,
    async onInsert(target: DesignLayerInsertTarget, block: DesignLibraryInsertItem) {
      let placed: readonly string[] | undefined;
      await enqueueReopeningMutation(async refuse => {
        const before = artifactBasis().revision.bodyVersion;
        const image = 'assetId' in block;
        const result = await input.executeAction(image ? DESIGN_BLOCK_ACTION_IDS.insertImage : DESIGN_BLOCK_ACTION_IDS.insert, {
          ...mutationBasis(), frameId: target.frameId, parentId: target.parentId ?? null,
          ...(image ? { assetId: block.assetId, alt: block.alt } : { blockId: block.blockId }),
          systemRef: { serverId: input.serverId, artifactId: block.systemId },
          ...(block.systemBodyVersion === undefined ? {} : { systemBodyVersion: block.systemBodyVersion }),
        }, options);
        if (awaitingApproval(result, 'library block', refuse)) return;
        if (!isRecord(result) || typeof result.frameRevision !== 'number') throw new Error(say('plugins.design.ui.theLibraryBlockCouldNotBe', 'The library block could not be inserted.'));
        return { result, before, frameRevision: result.frameRevision };
      }, ({ result, before, frameRevision }) => {
        if (committed?.frames[target.frameId]?.frameRevision !== frameRevision) return;
        placed = Array.isArray(result.insertedRootIds) ? result.insertedRootIds.filter(id => typeof id === 'string') : [];
        if (result.themeModesChanged === true) recordWholeStep(result, before);
        else recordSavedLayerHistory({ frameId: target.frameId, inverse: DesignLayerEditV1Schema.array().parse(result.inverse) }, result);
        render();
      });
      return placed;
    },
  };
  const librarySave = input.libraryPresentation && {
    presentation: input.libraryPresentation,
    async catalog(signal: AbortSignal) {
      const [catalog, projectSetup] = await Promise.all([libraryCatalog(signal), input.readProjectLibrarySetup?.()]);
      const writable = catalog.filter(row => row.writable);
      const destinations: DesignLibraryDestination[] = writable.map(row => row.destination);
      if (!writable.some(row => row.personal) && (input.readProjectLibrary || destinations.length === 0)) {
        const index = writable[0]?.attached ? 1 : 0;
        destinations.splice(index, 0, { title: PERSONAL_DESIGN_LIBRARY_TITLE });
      }
      return { destinations, forkSources: catalog.map(row => row.destination), ...(projectSetup ? { projectSetup } : {}) };
    },
    async blocks(artifactId: string, refresh?: boolean) {
      if (refresh) libraryReads.delete(artifactId);
      const { blocks, revision } = await readLibrary(artifactId);
      return { artifactId, blocks, revision };
    },
    async source() {
      const saved = await savedWork();
      return saved?.artifact && { revision: saved.artifact.revision, work: saved.work };
    },
    onSave: saveToLibrary,
  };

  /** Other Works this person can open: this Project's first, then their own that belong to no Project. */
  async function listTemplates(signal: AbortSignal): Promise<readonly DesignInsertTemplate[]> {
    const rows = new Map<string, DesignInsertTemplate>();
    for (const scope of projectKey ? [{ projectKey }, {}] : [{}]) {
      let cursor: string | undefined;
      do {
        const page = readDesignCatalogPage('work', await listDesignArtifacts(input.executeAction, DESIGN_WORK_ARTIFACT_KIND_V1,
          { ...scope, includeFiling: true, ...(cursor ? { cursor } : {}) }, { signal }), say('plugins.design.ui.yourDesignsCouldNotBe', 'Your designs could not be listed.'));
        for (const row of page.rows) {
          const inProject = projectKey !== undefined && row.projectKey === projectKey;
          if (row.id !== artifact?.ref.artifactId && (inProject || (row.withoutProject && row.ownership.yours))) rows.set(row.id, { id: row.id, title: row.title, project: inProject });
        }
        cursor = page.cursor;
      } while (cursor);
    }
    return [...rows.values()];
  }

  async function insertTemplate(template: Readonly<{ id: string; label: string; revision: ArtifactRevisionV1; frameIds?: readonly string[] }>, pageId: string | null) {
    let frameId: string | undefined;
    await enqueueReopeningMutation(async (refuse, snapshot) => {
      const before = repo ? undefined : artifactBasis().revision.bodyVersion;
      const result = await input.executeAction(DESIGN_ACTION_IDS.frame, {
        ...mutationBasis(), parentId: pageId !== null && snapshot.nodes[pageId] ? pageId : null,
        fromWork: { ref: { serverId: input.serverId, artifactId: template.id }, revision: template.revision, ...(template.frameIds ? { frameIds: [...template.frameIds] } : {}) },
      }, options);
      if (awaitingApproval(result, 'template', refuse)) {
        if (!repo) await reopen(undefined, undefined, 'own-write');
        return;
      }
      return { result, before };
    }, ({ result, before }) => {
      if (!isRecord(result) || !Array.isArray(result.frameIds) || typeof result.frameIds[0] !== 'string') return;
      frameId = result.frameIds[0];
      if (committed?.frames[frameId]) recordWholeStep(result, before, say('plugins.design.ui.added3', 'Added {label}.', { label: template.label }));
    });
    return frameId !== undefined && work.frames[frameId] ? frameId : undefined;
  }

  /** A save that is no layer edit, as one step: Undo goes back to the version before it. `done` says so with that Undo beside it. */
  function recordWholeStep(result: unknown, before: number | undefined, done?: string) {
    if (before === undefined || !committed || readRevision(result).bodyVersion !== artifactBasis().revision.bodyVersion) return;
    const step: RestoreStep = { restore: { bodyVersion: before, work: committed } };
    layerHistory.record(step);
    if (done) input.onStatus(done, { label: say('plugins.design.ui.undo', 'Undo'), run: async () => { await replay('undo', step); } });
    return step;
  }

  /** Theme values are saved with the whole design, so Undo takes one save back whatever it changed. */
  function saveThemes(what: 'mode' | 'token', send: (snapshot: DesignWorkV1) => Promise<unknown>, done?: string) {
    return enqueueReopeningMutation(async (refuse, snapshot) => {
      const before = repo ? undefined : artifactBasis().revision.bodyVersion;
      const result = await send(snapshot);
      if (result === undefined) return;
      if (awaitingApproval(result, what, refuse)) {
        if (!repo) await reopen(undefined, undefined, 'own-write');
        return;
      }
      return { result, before };
    }, ({ result, before }) => { recordWholeStep(result, before, done); });
  }

  const browseMedia = input.hostApi?.version?.().methods.includes('browseMedia') ? input.hostApi.browseMedia?.bind(input.hostApi) : undefined;
  const insertSources: DesignInsertSources = {
    ...(browseMedia ? { browse: browseMedia } : {}),
    ...(input.readTemplate ? { templates: { list: listTemplates, read: input.readTemplate, insert: insertTemplate } } : {}),
    ...(repo ? { checkoutUploads(signal: AbortSignal) {
      const previous = pending;
      const read = previous.then(async () => {
        if (signal.aborted) return;
        const opened = await readRepoDesignEditor(input.executeAction, repo.ref, signal, true);
        if (signal.aborted) return;
        const observed = opened.repoSaveBasis;
        // A picture the draft doesn't hold yet comes with the file state of this read. What the draft holds stays as it
        // was observed: only Refresh takes another person's change to it.
        if (opened.media && observed.manifestHash === repo.basis.manifestHash) {
          const added = [...opened.media.assets].filter(([id]) => !media?.assets.has(id));
          const files = { ...observed.files, ...repo.basis.files };
          for (const [id] of added) {
            const file = observed.assetFiles?.[id];
            if (file !== undefined && observed.files[file] !== undefined) files[file] = observed.files[file];
          }
          acceptRepoObservations({ ...repo.basis, files });
          installMedia(mergeDesignPackageMedia(media, { assets: added.map(([, asset]) => asset), faces: opened.media.fontFaces }));
        }
        return opened.media?.assets;
      });
      pending = previous.then(refusal => read.then(() => refusal, () => refusal));
      return read.catch(async (cause: unknown) => {
        throw new Error(await failureText(cause, say('plugins.design.ui.checkoutUploadsCouldNotBe', 'Checkout uploads could not be opened.'), input.presentFailure, signal), { cause });
      });
    } } : {}),
  };

  async function createFromTemplate(request: DesignFillCreateRequest): ReturnType<DesignFillControls['onCreate']> {
    const checkout = repo;
    if (checkout && designParameterBatchUpdatesWork(request)) {
      const sourceWork = work;
      const waitedForSave = writes > 0;
      const batch = {
        rows: [...request.rows],
        ...(request.frameIds ? { frameIds: [...request.frameIds] } : {}),
        ...(request.viewportId ? { viewportId: request.viewportId } : {}),
      };
      function fillEntry(snapshot: DesignWorkV1, checkoutRead?: DesignRepoEditorOpened) {
        const source = projectWork(snapshot, checkoutRead);
        let targets: DesignFillTargets = {};
        const [filled] = applyDesignParameters(source, checkoutRead ? checkoutRead.media : media, batch, undefined, undefined, {
          inPlace: true, onTargets: selected => { targets = selected; },
        });
        if (!filled) return { targets };
        const steps: DesignLayerHistoryStep[] = deriveObservedDesignLayerUndoSteps({ ...source, parameters: filled.work.parameters }, filled.work) ?? [];
        if (!pluginJsonValuesEqual(source.parameters, filled.work.parameters)) {
          const inverse: DesignLayerEditV1 = { op: 'set_parameters', parameters: source.parameters ?? [] };
          const first = steps[0];
          if (first) first.inverse.push(inverse);
          else steps.push({ frameId: filled.frames[0]!.frameId, inverse: [inverse] });
        }
        const first = steps[0];
        return { targets, entry: first && { ...first, group: steps, pendingOnly: true as const } };
      }
      let shown: ReturnType<typeof fillEntry>;
      try {
        shown = fillEntry(sourceWork);
      } catch (error) {
        input.onStatus(errorMessage(error, say('plugins.design.ui.theDesignCouldNotBeCreated', 'The design could not be created.')));
        return;
      }
      const { entry, targets } = shown;
      if (entry) checkout.pendingEdits.set(entry, false);
      const checkFillBasis = (snapshot: DesignWorkV1, checkoutRead?: DesignRepoEditorOpened) => {
        if (entry && (checkout.pendingEdits.get(entry) || historyLost(entry, sourceWork, snapshot))) {
          throw new PluginError({ code: 'version_mismatch' });
        }
        if (snapshot !== sourceWork) {
          // An answer equal to the displayed value has no inverse until a peer changes its target.
          const current = fillEntry(snapshot, checkoutRead);
          if (!pluginJsonValuesEqual(targets, current.targets)
            || (current.entry && historyLost(current.entry, sourceWork, snapshot))) {
            throw new PluginError({ code: 'version_mismatch' });
          }
        }
      };
      await enqueueReopeningMutation(async (refuse, snapshot) => {
        try {
          checkFillBasis(snapshot);
          if (waitedForSave) {
            // Files can change after the earlier Action took its receipt.
            const current = await readRepoDesignEditor(input.executeAction, checkout.ref, input.signal);
            if (stopped()) return;
            if (!matchesRepoSceneBasis(checkout.basis, current.repoSaveBasis)) {
              checkFillBasis(current.work, current);
              markPendingCheckoutOverlaps(checkout, current.work);
              installRepoWork(current);
            }
          }
          const result = await input.executeAction(DESIGN_ACTION_IDS.templateApply, {
            ...mutationBasis(),
            ...batch,
            rows: batch.rows as unknown as JsonValue,
          }, options);
          if (!awaitingApproval(result, 'design', refuse)) return { result };
        } catch (error) {
          if (!isPluginError(error) || error.code !== 'design_repo_markup_confirmation_required') throw error;
          refuse(error);
          if (!stopped()) input.onStatus(error.message);
        } finally {
          if (entry) checkout.pendingEdits.delete(entry);
        }
      }, ({ result }) => {
        if (isRecord(result)) {
          const saved = DesignRepoSaveBasisSchema.parse(result.repoSaveBasis);
          if (result.history && matchesRepoSceneBasis(saved, checkout.basis)) {
            const frames = readLayerHistorySteps(result.history);
            const first = frames[0];
            if (first) recordSavedLayerHistory(frames.length === 1 ? first : { ...first, group: frames }, result);
          }
        }
        input.onStatus(say('plugins.design.ui.updated', 'Updated {title}.', { title }));
      }).finally(() => {
        if (entry) checkout.pendingEdits.delete(entry);
      });
      return;
    }
    const saved = await savedWork().catch((error: unknown) => {
      if (root && !input.signal.aborted) input.onStatus(errorMessage(error, say('plugins.design.ui.theDesignCouldNotBeCreated', 'The design could not be created.')));
      return undefined;
    });
    if (!saved) return;
    const source = saved.artifact ? { ref: saved.artifact.ref, revision: saved.artifact.revision } : saved.basis;
    const sourceProjectKey = projectKey;
    // The failed rows belong to the Work revision that produced the successful rows.
    async function apply(request: DesignFillCreateRequest, retry = false) {
      try {
        const result = await input.executeAction(DESIGN_ACTION_IDS.templateApply, {
          ...source, title: request.title, rows: request.rows as unknown as JsonValue,
          ...(request.output ? { output: request.output } : {}),
          ...(request.destination ? { destination: request.destination } : {}),
          ...(request.frameIds ? { frameIds: [...request.frameIds] } : {}),
          ...(request.viewportId ? { viewportId: request.viewportId } : {}),
          ...(sourceProjectKey ? { projectKey: sourceProjectKey } : {}),
        }, options);
        if (awaitingApproval(result, 'design')) return;
        if (request.output === 'per-row' && isRecord(result) && 'outcomes' in result) {
          return DesignBulkOutputRowsSchema.parse(result.outcomes);
        }
        const works = isRecord(result) && Array.isArray(result.works) ? result.works : [];
        const created = isRecord(works[0]) ? works[0].ref : undefined;
        if (checkout) {
          const ref = DesignRepoRefSchema.parse(created);
          if (input.onCreatedRepoWork) {
            await input.onCreatedRepoWork(ref);
            return;
          }
        } else {
          const artifactId = isRecord(created) ? created.artifactId : undefined;
          if (typeof artifactId !== 'string') throw new Error(say('plugins.design.ui.theNewDesignCouldNot', 'The new design could not be opened.'));
          if (input.onCreatedWork) {
            await input.onCreatedWork(artifactId);
            return;
          }
        }
        if (!stopped()) input.onStatus(say('plugins.design.ui.created2', 'Created {title}.', { title: request.title }));
      } catch (error) {
        if (root && !input.signal.aborted) input.onStatus(errorMessage(error, say('plugins.design.ui.theDesignCouldNotBeCreated', 'The design could not be created.')));
        if (retry) {
          return request.rows.map((row, rowIndex) => settleDesignBulkWriteFailure(rowIndex, row.title ?? request.title, error));
        }
      }
    }
    const outcomes = await apply(request);
    if (outcomes) return {
      outcomes,
      retry: (rows: DesignFillCreateRequest) => apply(rows, true),
      work: saved.scene.work,
      media: saved.scene.rasterMedia,
      fonts: saved.scene.rasterMedia ? readFonts(saved.scene.rasterMedia) : undefined,
      filledExports: (values, frameIds) =>
        filledExports(values, frameIds, () => Promise.resolve(saved)),
    };
  }
  async function addFillFormat(sourceFrameId: string, viewport: DesignWorkV1['viewports'][number]) {
    await enqueueReopeningMutation(async (refuse, snapshot) => {
      const source = snapshot.frames[sourceFrameId];
      if (!source) throw new Error(say('plugins.design.ui.theFormatToCopyIs', 'The format to copy is unavailable.'));
      if (source.viewportId === undefined) {
        const viewports = designToggledViewports(designWorkWithEffectiveViewports(snapshot, breakpointProjection), viewport.id, 'enable');
        if (viewports) return writeViewports(snapshot, viewports, refuse);
        return;
      }
      const frame = { ...source, frameId: globalThis.crypto.randomUUID(), viewportId: viewport.id };
      const { frameRevision: _frameRevision, ...scene } = frame;
      const parentId = Object.entries(snapshot.nodes).find(([, node]) => node.children.includes(sourceFrameId))?.[0] ?? null;
      const result = await input.executeAction(DESIGN_ACTION_IDS.frame, {
        ...mutationBasis(), frame: scene, viewport, title: viewport.name, parentId,
      }, options);
      if (awaitingApproval(result, 'format', refuse)) {
        if (!repo) await reopen();
        return;
      }
      return { result };
    }, undefined, () => reopen());
  }
  // One controls object per opened media, so Fill re-applies its rows only when the Work's media changes, not per render.
  let fill: { media: typeof media; addFormat: boolean; controls: DesignFillControls } | undefined;
  const fillControls = () => {
    const addFormat = editable() && canWrite();
    if (!fill || fill.media !== media || fill.addFormat !== addFormat) fill = { media, addFormat, controls: {
      ...(media ? { media: { assets: media.assets, fontFaces: media.fontFaces } } : {}),
      draft: fillDraft,
      onCreate: createFromTemplate,
      filledExports,
      ...(addFormat ? { onAddFormat: addFillFormat } : {}),
      ...(!input.readOnly && openSurface ? { onSendToSocial: async (source: DesignWorkV1, formats: readonly DesignFilledFormat[], values: DesignBulkRow['values']) => {
        const saved = await exportBasis();
        if (source !== saved.scene.work && !pluginJsonValuesEqual(source, saved.scene.work)) {
          throw new PluginError({ code: 'stale_renderer', message: say('plugins.design.ui.theSelectedFrameIsUnavailable', 'The selected frame is unavailable.') });
        }
        await sendFormatsToSocial(saved, formats, { filledValues: values });
      } } : {}),
      canCreatePerRow: true,
      ...(input.hostApi ? { onAskAgent: (frameId: string) => {
        void openAgent('Help me fill rows for this Design template. Ask for the brief if needed, then return a JSON array with one object per row using the template parameter keys. I can paste it into Bulk.', {
          format: work.nodes[frameId]?.title ?? frameId,
          parameters: (work.parameters ?? []) as JsonValue,
        }).catch(error => presentActionFailure(error, say('plugins.design.ui.couldNotOpenSideChat', 'Could not open Side Chat.')));
      } } : {}),
    } };
    return fill.controls;
  };

  function canAddCurrentPicture() {
    return editable() && canWrite() && writes === 0 && work === committed && Object.keys(work.frames).length > 0;
  }

  async function pickBuildPng(file: File) {
    try {
      const document = input.element.ownerDocument;
      const bitmap = await createImageBitmap(file);
      try {
        const { width, height } = bitmap;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error();
        context.drawImage(bitmap, 0, 0);
        const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
        if (png?.type !== 'image/png') throw new Error();
        return { width, height, mime: 'image/png' as const, data: encodeBase64(new Uint8Array(await png.arrayBuffer())) };
      } finally { bitmap.close(); }
    } catch (cause) {
      input.signal.throwIfAborted();
      throw new PluginError({ code: 'artifact_design_build_picture_unusable' }, { cause });
    }
  }

  async function addBuildPicture(file: File, target?: DesignBuiltPictureTarget) {
    const refused = () => new PluginError({ code: 'artifact_design_build_reference_unavailable' });
    if (!artifact || !canEdit || (input.readOnly && !input.repoHistoryOnly) || !canWrite()) throw refused();
    type Reference = typeof DesignBuildPickedSaveInputV1Schema._output.reference;
    let reference: Reference;
    if (target && 'number' in target) {
      reference = { kind: 'saved', number: target.number, viewId: target.viewId };
    } else {
      if (!canAddCurrentPicture()) throw refused();
      const snapshot = displayWork;
      const renderMedia = media;
      const modeTokenProjection = repoTokenModes;
      const frameId = target?.frameId ?? Object.keys(snapshot.frames)[0]!;
      const frame = snapshot.frames[frameId];
      const revision = artifact.revision;
      if (!frame || (!renderMedia && snapshot.assets.length > 0)) throw refused();
      const sizes = designFrameViewports(snapshot, frameId);
      const viewId = target?.viewportId ?? sizes[0]?.id;
      if (!viewId || !sizes.some(size => size.id === viewId)) throw refused();
      const frameTitle = snapshot.nodes[frameId]?.title;
      try {
        const views = await Promise.all(sizes.map(async ({ id: viewportId, name: label }) => {
          const render = resolveDesignRenderScene(snapshot,
            { frameId, frameRevision: frame.frameRevision, viewportId, modeId: target?.modeId }, undefined, modeTokenProjection);
          if (!render.ok) throw refused();
          const { viewport, modeId } = render;
          const png = await rasterizeMountedDesignFrame(input.element.ownerDocument, {
            frame: render.frame, viewport, tokens: render.tokens ?? {},
            ...(renderMedia ? { assets: renderMedia.assets, fontFaces: renderMedia.fontFaces } : {}),
          }, { scale: 1, mime: 'image/png', signal: input.signal });
          return { id: viewportId, frameId, viewportId, modeId, label, frameTitle,
            reference: { width: Math.round(viewport.width), height: Math.round(viewport.height), mime: 'image/png' as const,
              data: encodeBase64(new Uint8Array(await png.arrayBuffer())) } };
        }));
        reference = { kind: 'rendered', selection: { kind: 'revision', revision }, viewId, views };
      } catch {
        input.signal.throwIfAborted();
        throw refused();
      }
    }
    const pickedPicture = await pickBuildPng(file);
    input.signal.throwIfAborted();
    const result = await input.executeAction(DESIGN_ACTION_IDS.builtAddPicture,
      projectNativeJsonValueForTransport({ designArtifactRef: artifact.ref, requestId: globalThis.crypto.randomUUID(), pickedPicture, reference }), options);
    const parsed = DesignBuildSaveResultV1Schema.safeParse(result);
    if (!parsed.success || parsed.data.number === undefined) throw new PluginError({ code: 'artifact_content_unavailable' });
    await builtSource?.refresh().catch(() => {});
    return parsed.data.number;
  }

  function present(placements: readonly DesignFramePlacement[], modeForFrame: (savedModeId?: string) => string | undefined) {
    if (!artifact || !input.mountedRender || !root || input.signal.aborted || writes > 0 || !committed) return;
    const { ref, revision } = artifact;
    const snapshot = committed;
    input.mountedRender.publish(snapshot, placements.flatMap(({ frameId, viewport }) => {
      const frame = snapshot.frames[frameId];
      return frame ? [{ ref, revision, frameId, frameRevision: frame.frameRevision, viewportId: viewport.id,
        modeId: modeForFrame(frame.modeId) ?? DEFAULT_DESIGN_RENDER_MODE }] : [];
    }), media && fonts ? { resolveAsset, fonts, assets: media.assets, fontFaces: media.fontFaces } : undefined, breakpointProjection);
  }

  async function importFigma(file: File) {
    const placement = input.figmaImport;
    if (!placement) return;
    let imported: Awaited<ReturnType<typeof importDesignFigmaFile>>;
    try {
      input.onStatus(say('plugins.design.ui.importingFigma', 'Importing Figma…'), undefined, true);
      const { projectKey, projectSourceId } = placement;
      imported = await importDesignFigmaFile(input.executeAction, file,
        { ...(projectKey ? { projectKey } : {}), ...(projectSourceId ? { projectSourceId } : {}) }, options);
    } catch (error) {
      const message = await failureText(error, say('plugins.design.ui.theFigmaFileCouldNot', 'The Figma file could not be imported.'), input.presentFailure, input.signal);
      if (root && !input.signal.aborted) input.onStatus(message, { label: say('plugins.design.ui.retry', 'Retry'), run: () => importFigma(file) });
      return;
    }
    if (imported.kind === 'approval') {
      input.onStatus(imported.message);
      return;
    }
    try {
      await placement.onImported(imported.artifactId, imported.diagnostics);
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.theImportedDesignWorkCould', 'The imported Design work could not be opened.'));
    }
  }

  // The export sheet says it itself.
  const presentExportFailure = (error: unknown) => failureText(error, say('plugins.design.ui.theExportCouldNotBe', 'The export could not be generated.'), input.presentFailure, input.signal);
  async function exportBasis() {
    const saved = await savedWork();
    input.signal.throwIfAborted();
    if (restoredCheckoutDraft()) {
      throw new Error(say('plugins.design.ui.saveTheCurrentDesignChanges', 'Save the current Design changes before exporting or checking the frame.'));
    }
    if (!saved) throw new Error(say('plugins.design.ui.theExportCouldNotBe', 'The export could not be generated.'));
    return saved;
  }

  type RenderExports = NonNullable<Parameters<typeof DesignCanvasEditor>[0]['renderExports']>;
  type PreparedExports = Awaited<ReturnType<RenderExports['prepare']>>;
  /** The Actions fill their own read of the saved version with the same answers as the preview. */
  type FilledExportAnswers = { filledValues: DesignBulkRow['values'] };
  type ExportBasis = Pick<Awaited<ReturnType<typeof exportBasis>>, 'work' | 'exportTarget' | 'scene'> & { fill?: FilledExportAnswers };
  type ExportTarget = Parameters<PreparedExports['preflight']>[0];
  const readCodeAtBasis = (saved: ExportBasis): PreparedExports['readCode'] => async (frameId, format, modeId, viewportId, nodeId) => {
    const frameFormat = DESIGN_CODE_EXPORT_FORMATS.some(candidate => candidate === format);
    const result = await input.executeAction(
      frameFormat ? DESIGN_ACTION_IDS.exportCode : DESIGN_ACTION_IDS.exportTokens,
      {
        ...saved.exportTarget, format,
        ...(frameFormat ? { frameId, ...(modeId ? { modeId } : {}), ...(viewportId ? { viewportId } : {}), ...(nodeId ? { nodeId } : {}),
          ...(saved.fill ? { ...saved.fill, filledValues: projectNativeJsonValueForTransport(saved.fill.filledValues) } : {}) } : {}),
      },
      options,
    );
    if (!isRecord(result) || typeof result.code !== 'string') throw new Error(say('plugins.design.ui.theExportCouldNotBe', 'The export could not be generated.'));
    return result.code;
  };

  const readCode: PreparedExports['readCode'] = async (...target) => readCodeAtBasis(await exportBasis())(...target);

  function renderTarget(saved: ExportBasis, target: ExportTarget) {
    const frame = saved.work.frames[target.frameId];
    if (!frame) {
      throw new PluginError({ code: 'stale_renderer', message: say('plugins.design.ui.theSelectedFrameIsUnavailable', 'The selected frame is unavailable.') });
    }
    const modeId = resolveDesignFrameModeId(frame.modeId, target.modeId, saved.work.themeModes[0]?.id) ?? DEFAULT_DESIGN_RENDER_MODE;
    return { ...target, frameRevision: frame.frameRevision, modeId };
  }

  function addressedExport(saved: ExportBasis, target: ExportTarget) {
    return { ...renderTarget(saved, target), ...saved.exportTarget };
  }

  type AddressedExport = ReturnType<typeof addressedExport>;
  type ExportScale = NonNullable<Parameters<PreparedExports['preflight']>[1]>;
  async function checkFrame(target: AddressedExport, scale: ExportScale = 1, fill?: FilledExportAnswers) {
    const result = await input.executeAction(DESIGN_ACTION_IDS.lint, {
      ...target, ...(scale !== 1 ? { scale } : {}), ...fill,
    }, options);
    input.signal.throwIfAborted();
    const parsed = DesignLintResultV1Schema.safeParse(result);
    if (!parsed.success) throw new Error(say('plugins.design.ui.preflightResultsAreUnavailable', 'Preflight results are unavailable.'));
    if (fill === undefined) lastCheck = { target, scale, result: parsed.data };
    return parsed.data;
  }
  let lastCheck: { target: AddressedExport; scale: ExportScale; result: Awaited<ReturnType<typeof checkFrame>> } | undefined;

  function checkedFrame(target: AddressedExport) {
    return lastCheck?.scale === 1 && pluginJsonValuesEqual(lastCheck.target, target) ? lastCheck.result : checkFrame(target);
  }

  async function captureImage(target: AddressedExport, fill?: FilledExportAnswers) {
    const result = await input.executeAction(DESIGN_ACTION_IDS.screenshot, {
      ...target, destination: 'artifact', ...fill,
    }, options);
    input.signal.throwIfAborted();
    if (isPluginActionApprovalRequestCreated(result)) throw new Error(say('plugins.design.ui.approveTheCaptureToSave', 'Approve the capture to save the image.'));
    return result;
  }

  const openSurface = input.hostApi?.openSurface?.bind(input.hostApi);
  async function sendFormatsToSocial(saved: ExportBasis, formats: readonly { target: ExportTarget; scene?: DesignCaptureAltScene }[], fill?: FilledExportAnswers) {
    if (!openSurface) throw new Error(say('plugins.design.ui.socialIsUnavailable', 'Social is unavailable.'));
    const scenes = await Promise.all(formats.map(async ({ target, scene }) => {
      const addressed = addressedExport(saved, target);
      if (!scene) {
        const resolved = resolveDesignRenderScene(saved.scene.work, addressed, undefined, saved.scene.repoTokenModes);
        if (!resolved.ok) throw new PluginError({ code: resolved.code, message: say('plugins.design.ui.theSelectedDesignFrameIs', 'The selected Design frame is unavailable.') });
        scene = { frame: resolved.frame, viewport: resolved.viewport, ...(resolved.tokens ? { tokens: resolved.tokens } : {}),
          ...(saved.scene.rasterMedia ? { assets: saved.scene.rasterMedia.assets } : {}) };
      }
      const { frame, viewport, tokens, assets } = scene;
      const altText = await designCaptureAltText(frame, {
        viewport, ...(tokens ? { tokens } : {}), signal: input.signal,
        ...(assets ? { resolveAsset: designImageResolver(() => assets) } : {}),
      });
      const check = fill === undefined ? await checkedFrame(addressed) : await checkFrame(addressed, 1, fill);
      return { addressed, check, altText };
    }));
    const issues = scenes.flatMap(({ addressed, check }) => check.issues.map(issue => ({ issue, viewportId: addressed.viewportId })));
    const captures = await Promise.all(scenes.map(async ({ addressed, check, altText }) => ({
      result: await captureImage(addressed, fill),
      altText,
      designReport: check,
    })));
    const launch = designSocialLaunch(captures, input.socialDraft);
    if (!launch) throw new Error(say('plugins.design.ui.theSavedImageCouldNot', 'The saved image could not be attached.'));
    await openSurface(SOCIAL_POSTS_SURFACE, launch, options);
    return issues;
  }
  const canSaveImage = !input.readOnly;
  const canSendToSocial = canSaveImage && Boolean(openSurface);
  const renderExports: RenderExports = {
    canSaveImage, canSendToSocial,
    async prepare() { return prepareExports(await exportBasis()); },
  };
  const prepareExports = (saved: ExportBasis): PreparedExports => ({
    ...saved.scene,
    readCode: readCodeAtBasis(saved),
    async pdf(target, pages = []) {
      try {
        const result = await input.executeAction(DESIGN_ACTION_IDS.screenshot, {
          ...addressedExport(saved, target), format: 'pdf',
          ...(pages.length ? { pages: pages.map(page => renderTarget(saved, page)) } : {}),
        }, options);
        if (!isRecord(result) || typeof result.pdfBase64 !== 'string') throw new Error(say('plugins.design.ui.theRenderedPdfIsUnavailable', 'The rendered PDF is unavailable.'));
        return new Blob([Uint8Array.from(decodeBase64(result.pdfBase64, 'base64'))], { type: 'application/pdf' });
      } catch (error) {
        if (isPluginError(error) && ['daemon_offline', 'already_offline'].includes(error.code)) {
          throw new PluginError({ code: 'design_pdf_requires_chromium', message: say('plugins.design.ui.chooseAConnectedMachineWith', 'Choose a connected Machine with managed Chromium to export PDF.') });
        }
        throw error;
      }
    },
    async preflight(target, scale) {
      const result = await checkFrame(addressedExport(saved, target), scale, saved.fill);
      return { checks: result.checks, issues: result.issues.map(issue => ({ issue, viewportId: target.viewportId })) };
    },
    ...(canSaveImage ? { saveImage: async (target: ExportTarget) => {
      const addressed = addressedExport(saved, target);
      const check = saved.fill ? await checkFrame(addressed, 1, saved.fill) : await checkedFrame(addressed);
      if (!readDesignCaptureReceipt(await captureImage(addressed, saved.fill))) {
        throw new Error(say('plugins.design.ui.theSavedImageReceiptIs', 'The saved image receipt is unavailable.'));
      }
      return check.issues.map(issue => ({ issue, viewportId: target.viewportId }));
    } } : {}),
    ...(canSendToSocial ? { sendToSocial: (targets: readonly ExportTarget[]) =>
      sendFormatsToSocial(saved, targets.map(target => ({ target })), saved.fill) } : {}),
  });
  /** Export of what Fill shows: the same panel and Actions over the saved version, filled and not yet created. */
  const filledExports = (values: DesignBulkRow['values'], frameIds?: readonly string[],
    readBasis: () => Promise<ExportBasis> = exportBasis): ReturnType<DesignFillControls['filledExports']> => {
    const basis = async (): Promise<ExportBasis> => {
      const saved = await readBasis();
      const { work, media } = fillDesignFrames(saved.scene.work, saved.scene.rasterMedia, values, frameIds);
      return { ...saved, work, fill: { filledValues: values },
        scene: { ...saved.scene, work, rasterMedia: media } };
    };
    return {
      readCode: async (...target) => readCodeAtBasis(await basis())(...target),
      renderExports: { ...renderExports, canExportPdf: false, async prepare() { return prepareExports(await basis()); } },
      presentFailure: presentExportFailure,
    };
  };

  const history: DesignHistoryActions = {
    async list(signal) {
      const { ref, revision: current } = artifactBasis();
      const result = await input.executeAction('artifact.revisions.list', { artifactId: ref.artifactId, projection: 'headers' },
        { signal: AbortSignal.any([options.signal, signal]) });
      if (!isRecord(result) || !Array.isArray(result.revisions)) throw new Error(say('plugins.design.ui.designVersionHistoryIsUnavailable', 'Design version history is unavailable.'));
      const writers = new Map(ArtifactHistoryWritersV1Schema.safeParse(result.historyWriters).data
        ?.map(writer => [writer.bodyVersion, writer]));
      const versions = result.revisions.flatMap(row =>
        isRecord(row) && typeof row.bodyVersion === 'number' && row.bodyVersion < current.bodyVersion
          ? [{ version: row.bodyVersion, writer: writers.get(row.bodyVersion),
            ...(typeof row.createdAt === 'number' ? { savedAt: row.createdAt } : {}) }] : []);
      return { current, versions };
    },
    async read(selected) {
      const { ref } = artifactBasis();
      const historical = input.readHistoricalWork
        ? await input.readHistoricalWork(selected)
        : await readHistoricalWork(ref, selected);
      const { work, media, savedBy, breakpointProjection } = historical;
      const scene = { work: designWorkWithEffectiveViewports(work, breakpointProjection), rasterMedia: media, repoTokenModes: undefined };
      const saved: ExportBasis = { work, exportTarget: { ref, revision: selected }, scene };
      return {
        savedBy,
        preview: {
          work: scene.work,
          ...(media ? { resolveAsset: designImageResolver(() => media.assets), fonts: readFonts(media) } : {}),
        },
        rasterMedia: scene.rasterMedia,
        readCode: readCodeAtBasis(saved),
        renderExports: { ...renderExports, async prepare() { return prepareExports(saved); } },
        ...(input.onImplement ? { implement: (frameId: string) => implementArtifactFrame({
          artifactId: ref.artifactId, revision: selected, work, breakpointProjection, fromHistory: true,
        }, frameId) } : {}),
      };
    },
    async restore(expectedRevision, bodyVersion) {
      let outcome: Awaited<ReturnType<DesignHistoryActions['restore']>> = {
        kind: 'refused', error: new Error(say('plugins.design.ui.thisDesignVersionIsUnavailable', 'This Design version is unavailable.')),
      };
      await enqueueReopeningMutation(async refuse => {
        const { ref } = artifactBasis();
        try {
          const result = await input.executeAction(DESIGN_ACTION_IDS.restore, { ref, expectedRevision, bodyVersion }, options);
          if (awaitingApproval(result, 'restore', refuse)) {
            outcome = { kind: 'approval' };
            return;
          }
          outcome = { kind: 'restored' };
          return { result };
        } catch (error) {
          refuse(error);
          if (!isPluginError(error) || error.code !== 'version_mismatch') {
            outcome = { kind: 'refused', error };
            return;
          }
          outcome = { kind: 'conflict', error };
          await reopen();
          if (committed) outcome = { kind: 'conflict', error, current: artifactBasis().revision };
          return;
        }
      }, undefined, () => reopen());
      return outcome;
    },
  };

  async function readHistoricalWork(ref: ReturnType<typeof artifactBasis>['ref'], revision: ArtifactRevisionV1): Promise<DesignArtifactEditorOpened> {
    const result = await input.executeAction(DESIGN_ACTION_IDS.read, { ref, revision }, options);
    if (!isRecord(result) || !isRecord(result.header)) throw new Error(say('plugins.design.ui.thisDesignVersionIsUnavailable', 'This Design version is unavailable.'));
    return { artifactId: ref.artifactId, revision, title: typeof result.header.title === 'string' ? result.header.title : input.opened.title,
      work: DesignWorkV1Schema.parse(result.work) };
  }

  function projectWork(snapshot: DesignWorkV1, checkoutRead?: DesignRepoEditorOpened) {
    return designWorkWithEffectiveTokens(designWorkWithEffectiveViewports(snapshot, checkoutRead?.breakpointProjection ?? breakpointProjection),
      checkoutRead ? checkoutRead.repoTokenModes : repoTokenModes);
  }

  function scheduleSavedCover() {
    const save = input.binary?.saveDesignCover;
    if (!save || !artifact || !editable() || coverRevision === undefined || work !== committed) return;
    if (artifact.revision.bodyVersion < coverRevision) return;
    const bodyVersion = coverRevision;
    coverRevision = undefined;
    if (artifact.revision.bodyVersion !== bodyVersion) return;
    const artifactId = artifact.ref.artifactId;
    const savedWork = work;
    const savedMedia = media;
    const document = input.element.ownerDocument;
    afterDesignCoverPaint(document, input.signal, () => {
      if (stopped() || artifact?.revision.bodyVersion !== bodyVersion || committed !== savedWork || work !== savedWork) return;
      const cover = designWorkCover(savedWork);
      void makeDesignCoverJpeg(document, cover, savedMedia, input.signal).then(async picture => {
        if (picture && !stopped() && artifact?.revision.bodyVersion === bodyVersion && committed === savedWork && work === savedWork) {
          await save({ ...picture, artifactId, bodyVersion, frameCount: cover.frameCount }, options);
        }
      }).catch(() => undefined);
    });
  }

  let buildObservation: { revision: ArtifactRevisionV1; lifetime: AbortController } | undefined;
  function render() {
    if (artifact && input.onResumeBuild && (!buildObservation || !sameDesignRevision(buildObservation.revision, artifact.revision))) {
      buildObservation?.lifetime.abort();
      const lifetime = new AbortController();
      buildObservation = { revision: artifact.revision, lifetime };
      input.onResumeBuild(artifact.revision, AbortSignal.any([observationSignal, lifetime.signal]));
    }
    // An optimistic edit may still be refused. Snapshot-only changes retire orphaned keys.
    if (!writes && work === committed && work !== filledWork) {
      fillDraft.reconcile(work.parameters, filledWork && observeDesignParameterRenames(filledWork, work));
      filledWork = work;
    }
    const proposing = isProposing();
    const undoEntry = layerHistory.peek('undo');
    const markupBasis = repo?.basis.files;
    const unconfirmedMarkup = repo?.diagnostics.filter(item => !repo.confirmedFiles.has(item.file)) ?? [];
    const framesWithMarkup = unconfirmedMarkup.length
      ? new Set(unconfirmedMarkup.flatMap(item => item.frameId === undefined ? [] : [item.frameId])) : undefined;
    if (displayBasis !== work || displayRepoTokenModes !== repoTokenModes) {
      const refreshingProjection = displayBasis === undefined;
      displayBasis = work;
      displayRepoTokenModes = repoTokenModes;
      const nextDisplayWork = projectWork(work);
      // A refresh can recreate the same Work. Keep its active checks and previews attached.
      if (!refreshingProjection || (displayWork !== nextDisplayWork && !pluginJsonValuesEqual(displayWork, nextDisplayWork))) {
        displayWork = nextDisplayWork;
      }
    }
    const checkoutWork = repo && linkReview.length ? work : undefined;
    if (!projected || projected.checkoutWork !== checkoutWork) {
      const projection = Array.from(discussions.values(), discussion => ({
        ...discussion.projection,
        proposals: discussion.resolved ? [] : discussion.projection.proposals,
        thread: discussion.projection.thread ? {
          ...discussion.projection.thread, encryptionMode: discussion.encryptionMode, resolved: discussion.resolved, messageCount: discussion.listedSeq,
          canResolve: discussion.capabilities.archive, canRestore: discussion.capabilities.restore,
        } : null,
      }));
      projected = {
        checkoutWork,
        comments: [...projection.flatMap(item => item.thread ? [item.thread] : []),
          ...linkReview.flatMap(review => projectDesignLinkReview(review.comments, review.link, work, review.discussionId))]
          .sort((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0)),
        proposals: projection.flatMap(item => item.proposals).sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0)),
      };
    }
    const visitorImprovement = input.visitorImprovement;
    const keepImproving = artifact && !input.frozenPreview && listSessionPanelEngines
      ? {
          setup: setupDetailsImprove, listEngines: listSessionPanelEngines, watchReconnect: watchPanelReconnect,
          ...(visitorImprovement && work.frames[visitorImprovement.frameId]
            ? { initialFrameId: visitorImprovement.frameId } : {}),
        } : undefined;
    const refine = input.onRefine;
    const onRefine = refine && artifact ? () => refineSaved(refine) : undefined;
    const discussionProjection = projected;
    const appearance = input.appearanceSource?.current();
    const onBack = appearance?.back && input.hostApi?.pageBack
      ? () => {
          void input.hostApi?.pageBack?.().catch(error => presentActionFailure(
            error,
            say('plugins.design.ui.backCouldNotLeaveThis', 'Back could not leave this page.'),
          ));
        }
      : input.editorOptions?.onBack;
    const photos = photosOpen ? readDesignReviewAlbum(displayWork) : undefined;
    if (!photos) photosOpen = false;
    if (photos) {
      scheduleSavedCover();
      const editAlbum = editable();
      const shareWork = editAlbum ? shareChoices.find(({ id }) => id === 'work') : undefined;
      root?.render(<DesignDiscussionDemand.Provider value={currentDiscussionDemand(editAlbum)}>
        <DesignPhotosPage title={draftTitle?.value ?? title} work={displayWork} photos={photos}
          reviewQuestion={reviewQuestion} ownerDisplayName={ownerDisplayName} onAnswer={canAnswerAlbum() ? answerAlbum : undefined}
          comments={editAlbum ? projected.comments : projected.comments.filter(thread => thread.source !== 'link')}
          linked={!editAlbum || linkQuestions.length === 0 ? undefined
            : linkQuestions.every(question => question === (reviewQuestion ?? '')) ? 'current' : 'behind'}
          sharedWith={editAlbum ? albumPeople : []} reader={albumReader}
          resolveAsset={resolveAsset} fonts={fonts} appearance={input.appearance} phone={appearance?.phone === true} headerEndInsetPx={appearance?.headerEndInsetPx}
          uiContext={photosContext} onBack={onBack && (() => { void closeAfterSaves(onBack); })}
          onShare={shareWork && (anchor => { sharePressed = true; shareWork.onSelect(anchor); })}
          onEdit={editAlbum ? () => { photosOpen = false; render(); } : undefined} />
      </DesignDiscussionDemand.Provider>);
      return;
    }
    const editor = (storeUpdate?: DesignStoreUpdatePresentation) => (
      <DesignDiscussionDemand.Provider value={currentDiscussionDemand()}>
        <DesignCanvasEditor
          initialProposalId={initialProposal ? proposalId(initialProposal) : undefined}
          pendingAskFor={pendingAskFor}
          continuedProposal={continuation?.adjustment ? { from: proposalId(continuation.ref), to: proposalId(continuation.adjustment) } : undefined}
          work={displayWork}
          useLinkedPhotoHotlinks={!input.frozenPreview}
          repoTokenModes={repoTokenModes}
          {...input.editorOptions}
          {...(onBack ? { onBack: () => { void closeAfterSaves(onBack); } } : {})}
          onRefine={onRefine}
          keepImproving={keepImproving}
          {...(input.onImplement || input.onImplementRepo ? { onImplement: implementFrame } : {})}
          {...(input.appearance ? { appearance: input.appearance } : {})}
          title={draftTitle?.value ?? title}
          {...(artifact && editable() ? { place: {
            projectKey,
            ...(projectUnknown ? { projectUnknown: true as const } : {}),
            listProjects: (signal: AbortSignal) => listDesignProjects(input.executeAction, input.serverId, signal),
            onRename: (next: string) => updateWork({ title: next }),
            onPlace: (project: DesignProjectChoice | null) => updateWork(project
              ? { projectKey: project.projectKey, ...(project.sourceId ? { projectSourceId: project.sourceId } : {}) }
              : { projectKey: null }),
            onDuplicate: reportOperation(duplicateWork, say('plugins.design.ui.thisDesignCouldNotBeDuplicated', 'This design could not be duplicated.')),
            ...(input.copyToRepo ? { onCopyToRepo: reportOperation(startCopyToRepo, say('plugins.design.ui.theProjectsCouldNotBe', 'The Projects could not be opened.')) } : {}),
            ...(canWrite() ? { formats: { rows: designFormatRows(work), onUpdate: updateViewports } } : {}),
            ...(canWrite() && designThemeModesWithDark(displayWork) ? { onAddDarkMode: addDarkMode } : {}),
            ...(input.sessionId || input.hostApi?.selectActionInput && input.hostApi.openNewSession ? { panel: {
              frames: designPanelFrames(work), listEngines: listPanelEngines, start: startPanel,
              ...(input.sessionId ? { watchReconnect: watchPanelReconnect } : { choosePlacement: choosePanelPlacement }),
            } } : {}),
          } } : {})}
          {...(editable() && canWrite() ? { fontActions: { add: addFont,
            ...(artifact && input.readProjectLibrary ? { readSystemFonts } : {}),
          } } : {})}
          built={builtSource?.controls(input.onImplement && editable() && canWrite() ? implementFrame : undefined, !input.repoHistoryOnly && !editable(),
            artifact && canEdit && (!input.readOnly || input.repoHistoryOnly) && canWrite() ? {
              onAddPicture: addBuildPicture, ...(canAddCurrentPicture() ? { canAddCurrentPicture: true } : {}),
            } : undefined)}
          {...(builtHistory ? { elsewhere: { built: (number?: number) => reportOperation(() => builtHistory.open(number), say('plugins.design.built.couldNotOpenIt', '{built} couldn’t be opened', { built: number === undefined ? say('plugins.design.built.built', 'Built') : designBuiltName(number) }))() } }
            : input.openEditableRepo ? { elsewhere: { design: reportOperation(input.openEditableRepo, say('plugins.design.ui.couldNotOpenThisCheckout', 'Could not open this checkout file.')) } }
            : input.openBuiltFromDetails ? { elsewhere: { built: (number?: number, viewId?: string) => {
              if (number !== undefined) reportOperation(() => input.openBuiltFromDetails!(number, viewId),
                say('plugins.design.built.couldNotOpenIt', '{built} couldn’t be opened', { built: designBuiltName(number) }))();
            } } } : {})}
          onNotice={input.onStatus}
          chrome={editorChrome()}
          {...(appearance?.headerEndInsetPx ? { headerEndInsetPx: appearance.headerEndInsetPx } : {})}
          {...(appearance?.machine && input.hostApi?.openPageMachinePicker ? { pageMachine: { ...appearance.machine,
            open: (anchor?: DesignChipAnchor) => { void input.hostApi?.openPageMachinePicker?.(anchor ? { anchor } : {})
              .catch(error => presentActionFailure(error, say('plugins.design.ui.theMachinePickerCouldNot', 'The Machine picker could not open.'))); },
          } } : {})}
          {...(input.hostApi && !input.frozenPreview ? {
            currentUiContext: { hostApi: input.hostApi, recordId, workRef, ...(projectKey ? { projectKey } : {}),
              ...(actionResults && editable() && canWrite() && !restoredCheckoutDraft() && (!repo || work === committed) ? proposing && artifact
                ? continuation ? { proposalTarget: continuation.target, proposalParent: continuation.ref }
                  : { proposalBasis: { ref: artifact.ref, baseRevision: artifact.revision } }
                : { editBasis: mutationBasis(), ...(agentEdit && (agentEdit.bodyVersion === artifact?.revision.bodyVersion
                  || !designHistoryRequiresWorkRevision(agentEdit.entry)) ? { agentEdit: agentEdit.published } : {}) } : {}),
              ...(proposing && input.refinementRound ? { round: input.refinementRound } : {}),
            },
            ...(editable() && canWrite() ? { onEditWithAgent: context => {
              const selection = context.frameId && context.expectedFrameRevision !== undefined && context.selection.length ? {
                frameId: context.frameId, expectedFrameRevision: context.expectedFrameRevision, nodeIds: [...context.selection],
                ...(context.viewportId ? { viewportId: context.viewportId } : {}), ...(context.modeId ? { modeId: context.modeId } : {}),
              } : undefined;
              void openAgent('Help me edit this Design work.', {
                guidance: `Change this Design work instead of creating another one. Read it with ${designActionName(DESIGN_ACTION_IDS.read)}, then save the change with ${designActionName(DESIGN_ACTION_IDS.edit)}. Say it is done only after the save succeeded.`,
              }, { selection })
                .catch(error => presentActionFailure(error, say('plugins.design.ui.couldNotOpenSideChat', 'Could not open Side Chat.')));
            } } : {}),
          } : {})}
          preferences={safeLocalStorage()}
          resolveAsset={resolveAsset}
          rasterMedia={media ? { assets: media.assets, fontFaces: media.fontFaces } : undefined}
          fonts={fonts}
          {...(input.mountedRender ? { onPresentedFrames: present } : {})}
          onEdit={edit}
          onEditError={input.onStatus}
          readCode={readCode}
          copyText={copyText}
          presentExportFailure={presentExportFailure}
          {...(!input.frozenPreview ? { renderExports } : {})}
          {...(input.figmaImport && !input.readOnly ? { onImportFigma: (file: File) => { void importFigma(file); } } : {})}
          exportRevision={artifact?.revision.bodyVersion ?? repo?.basis}
          {...(input.frozenPreview && artifact ? { frozenPreview: { revision: artifact.revision.bodyVersion } } : {})}
          markupDraftDevice={markupDraftDevice}
          commentDraftDevice={commentDraftDevice()}
          commentItemEncryptionMode={artifact?.storageMode}
          commentAccountEncryptionMode={input.accountEncryptionMode}
          comments={discussionProjection.comments}
          proposals={discussionProjection.proposals}
          {...(shareChoices.length && !repo?.failure ? { share: shareChoices } : {})}
          {...(repo ? { checkout: {
            ref: repo.ref, basis: repo.basis, revision: repo.revision,
            projectName: input.repoProjectName, machineName: input.repoMachineName,
            status: repo.failure ? 'unsaved' as const : writes > 0 ? 'saving' as const
              : restoredCheckoutDraft() ? 'unsaved' as const : 'saved' as const,
            onOpenFile: input.openRepoFile ? reportOperation(input.openRepoFile, say('plugins.design.ui.couldNotOpenThisCheckout', 'Could not open this checkout file.')) : undefined,
          } } : {})}
          {...(repo && input.openSourceControl && canWrite() ? {
            onCommitCheckout: reportOperation(commitCheckout, say('plugins.design.ui.couldNotOpenSourceControl', 'Could not open Source Control for this checkout.')),
          } : {})}
          {...(repo && !repo.failure && !unconfirmedMarkup.length ? {
            checkoutRefresh: { pending: repo.refreshing || writes > 0, onRefresh: () => { void refreshRepo(); } },
          } : {})}
          {...(repo ? { collaboration: false as const, notice: <RepoDesignEditorNotice
            diagnostics={unconfirmedMarkup}
            failure={repo.failure} machineName={input.repoMachineName}
            hasDraft={work !== committed}
            refreshing={repo.refreshing}
            copying={copyingToHome}
            onRefresh={() => { void refreshRepo(); }}
            onConfirmMarkup={canEdit && !repo.refreshing ? file => {
              const hash = markupBasis?.[file];
              if (hash === undefined || hash !== repo.basis.files[file]) return;
              repo.confirmedFiles.set(file, hash);
              render();
            } : undefined}
            onCopy={reportOperation(copyRepoToHome)}
          /> } : copyCheckout && copyingToRepo ? { notice: <CopyToRepoForm
            checkout={copyCheckout}
            title={draftTitle?.value ?? title}
            pending={copyingToRepo === 'saving'}
            error={copyToRepoError}
            onCancel={() => { copyingToRepo = undefined; render(); }}
            onCopy={target => reportOperation(() => copyArtifactToRepo(target))()}
          /> } : storeUpdate)}
          canEdit={editable() && (Boolean(repo?.failure) || unconfirmedMarkup.every(item => item.frameId !== undefined))}
          readOnlyFrameIds={repo?.failure ? undefined : framesWithMarkup}
          sideChatDocked={appearance?.sideChatDocked ?? Boolean(input.sideChatDocked)}
          {...((artifact || (repo && editable() && canWrite())) && !input.readOnly && !input.frozenPreview ? { fill: fillControls() } : {})}
          {...(artifact && editable() && canWrite() ? {
            library: {
              behind: behindLibraries(),
              placements: allLibraryPlacements(),
              onUpdate: async target => { await updateLibraryPlacements(target); },
              onParameter: editLibraryParameter,
              onReset: async (placement: DesignLibraryPlacement) => { await refreshLibraryPlacement(placement, 'reset'); },
              onDetach: async (placement: DesignLibraryPlacement) => {
                await refreshLibraryPlacement(placement, 'detach');
              },
              onSwap: async (placement: DesignLibraryPlacement, target: Readonly<{ systemId: string; blockId: string; systemBodyVersion?: number }>) => {
                await refreshLibraryPlacement(placement, 'swap', target);
              },
              swapTargets: swapTargetsForSystem,
              ...(librarySave ? { save: librarySave } : {}),
              insert: libraryInsert,
            },
          } : {})}
          {...(editable() ? {
            ...(artifact ? { history } : {}),
            canUndo: Boolean(undoEntry),
            canRedo: Boolean(layerHistory.peek('redo')),
            onUndo: async () => { await replay('undo'); },
            onRedo: async () => { await replay('redo'); },
            ...(canWrite() ? {
              onInsertImage: insertImage,
              readReplaceBasis: replaceBasis,
              // One Undo for the whole drop needs the Home's version history; a checkout keeps placing pictures in a frame.
              ...(repo ? {} : { onInsertPictureFrames: insertPictureFrames }),
              importAssets: {
                signal: input.signal, executeAction: input.executeAction, onImport: insertLocalAssets,
                ...(input.hostApi?.openResource ? { onOpenPack: (artifactId, signal) => input.hostApi!.openResource!({ kind: 'artifact', artifactId }, { signal }) } : {}),
              },
              ...(mediaCheckout ? { onImportRepoFolder: (path: string, mode: DesignSvgImportMode, onImported: (dropped: readonly string[]) => void) => importRepoFolder(mediaCheckout, path, mode, onImported) }
                : input.copyToRepo?.hasCheckout ? { chooseRepoFolderImport: chooseRepoFolderImport, hasRepoFolderCheckout: input.copyToRepo.hasCheckout } : {}),
              onInsertMediaSource: (item, target, workAssetId) => insertMediaSourceItem(item, target, { workAssetId }),
              insertSources,
              ...(artifact ? {
                removeBackground: {
                  state: bgRemovalState,
                  onStart: (frameId: string, nodeId: string) => {
                    void removeBackground(frameId, nodeId, backgroundRemovalAssetId(frameId, nodeId));
                  },
                  ...(input.hostApi?.selectActionInput ? { onChooseMachine: (frameId: string, nodeId: string) => {
                    void chooseBackgroundRemovalMachine(frameId, nodeId);
                  } } : {}),
                  ...(bgRemovalStop ? { onCancel: () => { void stopBackgroundRemoval(); } } : {}),
                  ...(undoEntry && 'frameId' in undoEntry && undoEntry.cutoutNodeId ? { restore: {
                    frameId: undoEntry.frameId, nodeId: undoEntry.cutoutNodeId, run: () => { void replay('undo', undoEntry); },
                  } } : {}),
                },
              } : {}),
              onCreatePage: addPage,
              onCreateFrame: createFrame,
              onAddViewport: addViewport,
              onSetTokens: (async (changes, add) => {
                let nameInUse = false;
                await saveThemes('token', async (snapshot) => {
                  const [only] = changes;
                  if (!only) return;
                  const effectiveModes = designWorkWithEffectiveTokens(snapshot, repoTokenModes).themeModes;
                  if (add && !isDesignTokenNameAvailable(add.token, effectiveModes.filter((mode) =>
                    mode.id === add.modeId || changes.some(({ modeId }) => modeId === mode.id)))) {
                    nameInUse = true;
                    return;
                  }
                  // Only the changed tokens arrive; the rest is what the Work holds now, a colleague's colours too.
                  const themeModes = effectiveModes.map((mode) => {
                    const change = changes.find(({ modeId }) => modeId === mode.id);
                    return change ? { ...mode, tokens: { ...mode.tokens, ...change.tokens } } : mode;
                  });
                  // Light and Dark together are one edit, so one Undo takes both back.
                  return changes.length === 1
                    ? input.executeAction(DESIGN_ACTION_IDS.setTokens, { ...mutationBasis(), modeId: only.modeId,
                      tokens: { ...(themeModes.find(({ id }) => id === only.modeId)?.tokens ?? only.tokens) } }, options)
                    : input.executeAction(DESIGN_ACTION_IDS.modes, { ...mutationBasis(), themeModes }, options);
                });
                if (nameInUse) return 'name-in-use';
              }) satisfies WriteDesignTokens,
            } : {}),
            ...(artifact ? { onDecideProposal: decideProposal,
              ...((input.refinement || input.initialProposalRef) && input.hostApi ? { onAskForAnotherChange: askForAnotherChange, onRefineLatest: refineLatestForProposal }
                : input.retainSavedRevision && input.reopen ? { onRefineLatest: refineLatestForProposal } : {}),
            } : {}),
          } : {})}
          {...(input.expressionHost ? { expressionHost: input.expressionHost } : {})}
          {...(artifact ? { readCommentTarget: nodeRef, onReviewProposalChange: holdReviewedProposal } : {})}
          {...(artifact || linkReviewDemand.openLinkReview ? {
            onComment: async (target: Parameters<typeof nodeRef>[0], draft: DesignCommentInput, parent: unknown,
              itemEncryptionMode: 'plain' | 'e2ee' | undefined, linkReplyTo: string | undefined, localId: string, commentTarget?: CanvasNodeRefV1) => {
              if (isDesignLinkReviewParent(parent)) {
                return replyOnLink(commentSlot(target, parent), linkReplyTo === undefined ? parent : { ...parent, commentId: linkReplyTo }, draft, localId);
              }
              if (artifact) return comment(target, draft, parent, localId, itemEncryptionMode, commentTarget);
            },
          } : {})}
          {...(linkReviewDemand.openLinkReview ? { onModerateComment: moderateLinkComment } : {})}
          {...(repo && linkReviewDemand.openLinkReview && input.hostApi ? { onAskLinkReviewAgent: askAgent } : {})}
          {...(repo && input.hostApi && !input.frozenPreview ? { onAskAgent: askAgent, tellsThisSession: Boolean(input.sessionId),
              readTellAgentName: designTellAgentNameReader(input.hostApi, input.sessionId) } : {})}
          {...(artifact ? {
            onResolveThread: resolveThread,
            ...(input.hostApi ? { onAskAgent: askAgent, tellsThisSession: Boolean(input.sessionId),
              readTellAgentName: designTellAgentNameReader(input.hostApi, input.sessionId) } : {}),
            ...(input.onRefineNote ? { onRefineNote: (thread: DesignCommentThread) => {
              const parent = DiscussionMessageRefV1Schema.safeParse(thread.parent);
              if (!thread.reviewNote || !parent.success) return;
              const text = thread.reviewNote;
              void refineSaved(revision => input.onRefineNote!(revision, {
                text, frameId: thread.frameId, nodeId: thread.nodeId, parentMessageRef: parent.data,
              }));
            } } : {}),
          } : {})}
          {...(input.hostApi && !input.frozenPreview ? { onSendMarkup: sendMarkup, onSettleMarkupApproval: settleMarkupApproval, onMarkupApprovalOutcome: presentMarkupApprovalOutcome } : {})}
        />
      </DesignDiscussionDemand.Provider>
    );
    const body = !repo && !copyingToRepo && artifact && storeCopy && editable() && input.onStoreReplace && appearance
      ? <DesignStoreUpdate kind="designTemplate" copy={storeCopy} readSaved={readStoreSaved} artifactId={artifact.ref.artifactId}
          serverId={input.serverId} executeAction={input.executeAction} signal={input.signal} theme={appearance.theme}
          onReplaced={input.onStoreReplace} onCopy={id => input.openWork?.(id)}>
          {editor}
        </DesignStoreUpdate>
      : editor();
    root?.render(<DesignPresenceSource.Provider value={presence}>{body}</DesignPresenceSource.Provider>);
    scheduleSavedCover();
  }

  function readRevision(result: unknown) {
    return ArtifactRevisionV1Schema.parse(isRecord(result) ? result.revision : undefined);
  }

  function recordSavedLayerHistory(entry: DesignLayerHistoryEntry, result: unknown,
    replaying?: LayerWriteOptions['replaying'], replacing?: DesignLayerHistoryEntry) {
    // A matching frame can outlive the Work revision that made this inverse safe.
    if (artifact && designHistoryRequiresWorkRevision(entry)
        && readRevision(result).bodyVersion !== artifact.revision.bodyVersion) return;
    // Undoing a lock change or taking back a locked copy has to pass the lock.
    const withLockAllowance = <Step extends DesignLayerHistoryStep,>(step: Step) =>
      !step.allowLocked && designLayerInversePassesLock(step.inverse, committed?.frames[step.frameId]?.layerTree)
        ? { ...step, allowLocked: true } : step;
    const accepted = entry.group ? { ...entry, group: entry.group.map(withLockAllowance) } : withLockAllowance(entry);
    if (replacing) layerHistory.replace(replacing, accepted);
    else layerHistory.record(accepted, replaying);
    return accepted;
  }

  function reconcileObservedSaves(previous: DesignWorkV1, previousBodyVersion: number, opened: DesignArtifactEditorOpened) {
    return reconcileObservedDesignSaves({
      previous, previousBodyVersion, opened, selfAccountId: input.selfAccountId,
      readHistoricalWork: input.readHistoricalWork, isCurrent: () => !!root && !input.signal.aborted,
      recordRestore: (bodyVersion, work) => layerHistory.record({ restore: { bodyVersion, work } }),
      recordAgentEdit: ({ frameRevision, ...step }, revision, sessionId) => {
        if (findAgentHistoryEntry(step.frameId, frameRevision)) return;
        const entry: DesignLayerHistoryEntry = { ...step, agentFrameRevision: frameRevision, derivedAgentInverse: true };
        layerHistory.record(entry);
        if (sessionId && (!input.sessionId || input.sessionId === sessionId)) {
          offerAgentEdit(entry, frameRevision, agentEditTitle(entry.inverse), 'applied', sessionId, revision);
        }
      },
      invalidateOverlaps: (before, saved, beforeVersion) => {
        const after = saved.work;
        const assetsChanged = !pluginJsonValuesEqual(before.assets, after.assets);
        const offered = agentEdit;
        const possibleReplay = offered && offered.bodyVersion === beforeVersion && saved.revision.bodyVersion === beforeVersion + 1
          && after.frames[offered.entry.frameId]?.frameRevision === saved.revision.bodyVersion
          ? { mutationId: offered.mutationId,
              overlaps: (entry: EditorHistoryEntry) => 'restore' in entry ? assetsChanged : historyLost(entry, before, after, offered.entry.frameId) }
          : undefined;
        layerHistory.invalidate(entry => 'restore' in entry ? assetsChanged : historyLost(entry, before, after, undefined, true), possibleReplay);
      },
    });
  }

  async function reopen(accepted?: { frameId: string; frameRevision: number; bodyVersion?: number }, requested?: ArtifactRevisionV1,
    source?: 'own-write' | 'revision-watch') {
    const active = artifactBasis();
    const previous = committed;
    function accept(snapshot: DesignWorkV1, revision: ArtifactRevisionV1) {
      if (source === 'own-write' && revision.bodyVersion === active.revision.bodyVersion) {
        // This editor's own whole-design step, with nobody's change after it: the steps before it still fit.
        committed = snapshot;
        return;
      }
      const confirmed = accepted && snapshot.frames[accepted.frameId]?.frameRevision === accepted.frameRevision;
      // A newer body may include a peer's upload even when the visible layers still match.
      const unseenAdvance = revision.bodyVersion > active.revision.bodyVersion && (source === 'own-write' || !previous);
      const assetsChanged = previous !== undefined && !pluginJsonValuesEqual(previous.assets, snapshot.assets);
      const onlyAcceptedSave = confirmed && revision.bodyVersion === (accepted.bodyVersion ?? requested?.bodyVersion)
        && revision.bodyVersion === active.revision.bodyVersion + 1;
      const outsideBodyAdvance = revision.bodyVersion > active.revision.bodyVersion && !onlyAcceptedSave;
      layerHistory.invalidate(entry => 'restore' in entry ? unseenAdvance || assetsChanged
        : historyLost(entry, previous, snapshot, confirmed ? accepted.frameId : undefined, outsideBodyAdvance));
      committed = snapshot;
    }
    if (!root || input.signal.aborted) return;
    if (input.reopen) {
      const opened = await input.reopen(input.retainSavedRevision ? requested : undefined);
      if (!root || input.signal.aborted) return;
      if (source === 'revision-watch' && previous && input.selfAccountId && !input.readOnly
        && (opened.canEdit ?? canEdit) && opened.revision.bodyVersion > active.revision.bodyVersion) {
        await reconcileObservedSaves(previous, active.revision.bodyVersion, opened);
        if (!root || input.signal.aborted) return;
        committed = opened.work;
      } else {
        accept(opened.work, opened.revision);
      }
      if (revisionAhead(active.revision, opened.revision)
          && (!observedRevision || revisionAhead(active.revision, observedRevision))) {
        observedRevision = active.revision;
      }
      adoptArtifactRevision(opened.revision);
      active.storageMode = opened.storageMode;
      installMedia(opened.media);
      breakpointProjection = opened.breakpointProjection;
      title = opened.title;
      reviewQuestion = opened.reviewQuestion;
      ownerDisplayName = opened.ownerDisplayName;
      projectKey = opened.projectKey;
      projectUnknown = opened.projectUnknown === true;
      displayBasis = undefined;
      canEdit = opened.canEdit ?? canEdit;
      return;
    }
    const result = await input.executeAction(
      DESIGN_ACTION_IDS.read,
      { ref: active.ref },
      options,
    );
    if (!isRecord(result)) throw new PluginError({ code: 'design_content_unavailable' });
    const snapshot = DesignWorkV1Schema.parse(result.work);
    const revision = readRevision(result);
    accept(snapshot, revision);
    adoptArtifactRevision(revision);
    if (isRecord(result.header)) {
      if (typeof result.header.title === 'string') title = result.header.title;
      reviewQuestion = typeof result.header.reviewQuestion === 'string' ? result.header.reviewQuestion : undefined;
      projectKey = typeof result.projectKey === 'string' ? result.projectKey : undefined;
    }
  }

  function matchesRepoSharedBasis(basis: DesignRepoSaveBasis, scene: DesignRepoSaveBasis) {
    return scene.manifestHash === basis.manifestHash
      && pluginJsonValuesEqual(scene.systemFiles ?? null, basis.systemFiles ?? null);
  }

  function matchesRepoSceneBasis(basis: DesignRepoSaveBasis, scene: DesignRepoSaveBasis) {
    return matchesRepoSharedBasis(basis, scene)
      && Object.entries(scene.files).every(([file, hash]) => basis.files[file] === hash);
  }

  function checkoutRefreshFailureMessage(cause: unknown) {
    return isDesignCheckoutOffline(cause) ? designCheckoutOfflineMessage(input.repoMachineName)
      : failureText(cause, say('plugins.design.ui.couldNotRefreshTheCheckout', 'Could not refresh the checkout.'),
        input.presentFailure, input.signal);
  }

  async function refreshRepo() {
    if (!repo || repo.refreshing) return;
    const recovering = Boolean(repo.failure);
    repo.refreshing = true;
    render();
    let retry: SaveRetry | undefined;
    try {
      retry = (await pending)?.retry;
      if (!root || input.signal.aborted || (!recovering && repo.failure)) return;
      const current = await readRepoDesignEditor(input.executeAction, repo.ref, input.signal);
      if (!root || input.signal.aborted) return;
      const previous = repo.draft?.previous ?? committed;
      const draft = previous && (repo.failure || repo.draft) && work !== committed
        ? { work, media, previous } : undefined;
      if (!installRepoWork(current, { refresh: true, deferPendingOverlap: Boolean(retry?.writes.length) })) {
        if (retry) showSaveRetry(retry);
        return;
      }
      work = current.work;
      repo.draft = undefined;
      repo.failure = undefined;
      if (draft) layerHistory.record({ checkoutRefresh: draft });
      observeLibraries();
      if (retry?.writes.length) {
        showSaveRetry(retry);
      } else {
        const undo = layerHistory.peek('undo');
        input.onStatus(undo && 'checkoutRefresh' in undo
          ? say('plugins.design.ui.loadedTheLatestFromThe', 'Loaded the latest from the checkout. Undo can restore your draft.') : '');
      }
    } catch (cause) {
      const message = await checkoutRefreshFailureMessage(cause);
      if (!root || input.signal.aborted) return;
      if (!repo.failure && isPluginError(cause) && (cause.code === 'source_unavailable' || isDesignCheckoutOffline(cause)
        || isRestrictedDesignCheckout(cause))) {
        repo.failure = { cause, message };
      }
      if (retry?.writes.length) showSaveRetry(retry, message);
      else input.onStatus(message);
    } finally {
      repo.refreshing = false;
      if (root && !input.signal.aborted) render();
    }
  }

  /** Coming back to a design in a repository shows its files as they are now: a pull or an agent may have changed them. */
  async function followCheckout() {
    const settled = () => root && !input.signal.aborted && repo && !repo.refreshing && !repo.failure
      && !writes && work === committed && !restoredCheckoutDraft();
    if (!repo || !settled()) return;
    const queued = pending;
    if ((await queued)?.retry || queued !== pending || !settled()) return;
    const { ref, basis } = repo;
    try {
      const current = await readRepoDesignEditor(input.executeAction, ref, input.signal);
      if (!settled() || repo.basis !== basis || matchesRepoSceneBasis(basis, current.repoSaveBasis)) return;
      installRepoWork(current);
      work = current.work;
      observeLibraries();
      render();
    } catch (cause) {
      const message = await checkoutRefreshFailureMessage(cause);
      if (!settled() || repo.basis !== basis) return;
      repo.failure = { cause, message };
      render();
    }
  }

  function installRepoWork(current: DesignRepoEditorOpened, {
    acceptedFrameId, acceptedPendingFrameId, accepted, previous = committed, refresh = false, deferPendingOverlap = false,
  }: Readonly<{
    acceptedFrameId?: string; acceptedPendingFrameId?: string; accepted?: DesignRepoSaveBasis;
    previous?: DesignWorkV1; refresh?: boolean; deferPendingOverlap?: boolean;
  }> = {}) {
    if (!repo) return false;
    const overlaps = markPendingCheckoutOverlaps(repo, current.work, acceptedPendingFrameId);
    // Retry owns the unfinished read and still has the visible draft if a queued edit conflicts.
    if (deferPendingOverlap && overlaps) return false;
    // A scene read omits unbound media. Keep known hashes for Undo, with the read taking precedence.
    const known = accepted ?? repo.basis;
    const incoming = current.repoSaveBasis;
    const retained = incoming.manifestHash === known.manifestHash ? known.files
      : Object.fromEntries(Object.entries(known.assetFiles ?? {}).flatMap(([id, file]) => {
          const hash = known.files[file];
          return incoming.assetFiles?.[id] === file && hash !== undefined ? [[file, hash]] : [];
        }));
    const basis = { ...incoming, files: { ...retained, ...incoming.files } };
    let nextMedia = current.media;
    if (writes && media && work !== committed) {
      // A receipt's reread can omit pictures that still belong to the visible draft.
      const draftMedia = media;
      const draftAssets = [...collectEditableDesignSceneAssetIds(work)].flatMap(id => {
        const asset = draftMedia.assets.get(id);
        return asset && !current.media?.assets.has(id) ? [asset] : [];
      });
      if (draftAssets.length) nextMedia = mergeDesignPackageMedia(nextMedia, { assets: draftAssets, faces: [] });
    }
    // Refresh records one step for the whole draft. The saves beneath its local inverses still have their own history.
    layerHistory.invalidate((entry, direction) => {
      if ('checkoutRefresh' in entry) return direction === 'redo';
      if ('frameId' in entry && repo.pendingEdits.get(entry) === 'draft') return refresh;
      return historyLost(entry, previous, current.work, acceptedFrameId);
    });
    if (refresh) {
      for (const [entry, disposition] of repo.pendingEdits) {
        if (disposition === 'draft') repo.pendingEdits.delete(entry);
      }
    }
    committed = current.work;
    acceptRepoObservations(basis, current.diagnostics);
    repo.revision = undefined;
    // A draft typed during a failure stays under that notice until Refresh.
    const hasLocalDraftEdits = [...repo.pendingEdits.values()].includes('draft');
    if (!hasLocalDraftEdits) repo.failure = undefined;
    canEdit = current.canEdit;
    title = current.title;
    if (refresh || !repo.draft || (!overlaps && !hasLocalDraftEdits && !restoredCheckoutDraft())) installMedia(nextMedia);
    repoTokenModes = current.repoTokenModes;
    breakpointProjection = current.breakpointProjection;
    displayBasis = undefined;
    return true;
  }

  /** Copy the saved revision, then open the copy. */
  async function duplicateWork() {
    const saved = await savedWork({ leaveRetryVisible: true });
    if (!saved?.artifact) return;
    const { ref, revision } = saved.artifact;
    const result = await duplicateDesignArtifact(input.executeAction, { ref, revision, title: say('plugins.design.ui.copy2', '{title} copy', { title }) }, { ...options, host: input.hostApi });
    if (result.kind === 'cancelled') return;
    if (result.kind === 'approval') {
      input.onStatus(say('plugins.design.ui.approveTheRequestToFinishDuplicating', 'Approve the request to finish duplicating this design.'));
      return;
    }
    if (input.openWork) await input.openWork(result.artifactId);
    else input.onStatus(say('plugins.design.ui.duplicatedAsCopy', 'Duplicated as {title} copy.', { title }));
  }

  /** Viewports: one `viewports/update` per change (a preset on or off, a size added, renamed, resized or deleted). */
  function updateViewports(change: (work: DesignWorkV1) => ReturnType<DesignViewportsChange>) {
    void enqueueReopeningMutation(async (refuse, snapshot) => {
      const viewports = change(snapshot);
      if (viewports) return writeViewports(snapshot, viewports, refuse);
    }, undefined, ({ result }) => reopen(undefined, readRevision(result)));
  }

  async function writeViewports(snapshot: DesignWorkV1, viewports: DesignWorkV1['viewports'], refuse: RefuseSave) {
    const result = await input.executeAction(DESIGN_ACTION_IDS.viewports, { ...mutationBasis(), viewports }, options);
    if (!root || input.signal.aborted) return;
    if (awaitingApproval(result, 'viewport', refuse)) {
      if (!repo) await reopen();
      return;
    }
    // Empty explicit viewports return to inherited widths. Reopen to read that external projection.
    if (repo || viewports.length === 0) return { result };
    const revision = readRevision(result);
    const next = setDesignWorkViewports(snapshot, viewports, revision.bodyVersion);
    layerHistory.invalidate(entry => historyLost(entry, snapshot, next));
    committed = next;
    coverRevision = revision.bodyVersion;
    adoptArtifactRevision(revision);
    await input.onSavedRevision?.(revision);
  }

  /** Add Dark mode: one `modes/update` with a Dark mode that starts from the light values. */
  function addDarkMode() {
    void saveThemes('mode', async (snapshot) => {
      const themeModes = designThemeModesWithDark(designWorkWithEffectiveTokens(snapshot, repoTokenModes));
      return themeModes ? input.executeAction(DESIGN_ACTION_IDS.modes, { ...mutationBasis(), themeModes }, options) : undefined;
    }, say('plugins.design.ui.addedDarkMode', 'Added Dark mode · every colour token has a Dark value'));
  }

  async function readSystemFonts() {
    try {
      const artifactId = await input.readProjectLibrary?.(input.signal);
      if (!artifactId) return;
      const watch = observeLibraryIds(artifactId);
      await watch?.ready;
      const currentWatch = libraryWatches.get(artifactId);
      const opened = currentWatch && !currentWatch.lifetime.signal.aborted
        ? await (await readLibrary(artifactId, true)).readDocument()
        : await readLibraryDocument(artifactId);
      return opened.media ? { source: { artifactId, revision: opened.revision }, faces: readFonts(opened.media) ?? [] } : undefined;
    } catch (error) {
      await presentActionFailure(error, say('plugins.design.ui.theDesignSystemCouldNot', 'The design system could not be opened.'));
    }
  }

  /** Add the family, reopen the Work with its own faces, then edit the chosen layer. */
  function addFont(family: string, onAdded: () => void, system?: DesignSystemFontSource) {
    const added = () => {
      if (stopped()) return;
      input.onStatus(say('plugins.design.ui.addedToThisWork', '{family} added to this design.', { family }));
      onAdded();
    };
    const checkout = repo;
    if (checkout) {
      void enqueue(async (_snapshot, refuse, _retrying, keepReopen) => {
        const result = await input.executeAction(DESIGN_ACTION_IDS.fontsAdd, {
          ref: checkout.ref, repoSaveBasis: checkout.basis, family,
        }, { ...options, externalActionTarget: { kind: 'machine', machineId: checkout.ref.machineId } });
        if (stopped() || awaitingApproval(result, 'font', refuse)) return;
        const { repoSaveBasis: basis, workspaceFileWrite } = DesignRepoAddImageResultSchema.parse(result);
        acceptRepoSave(basis, workspaceFileWrite);
        const read = async () => {
          await reopenSavedRepo(checkout.ref, basis, workspaceFileWrite);
          added();
        };
        keepReopen(read);
        await read();
      });
      return;
    }
    void enqueueReopeningMutation(async refuse => {
      const { ref, revision } = artifactBasis();
      const result = await input.executeAction(DESIGN_ACTION_IDS.fontsAdd, {
        artifactId: ref.artifactId, expectedRevision: revision, family, ...(system ? { system } : {}),
      }, options);
      if (awaitingApproval(result, 'font', refuse)) {
        await reopen();
        return;
      }
      return { result };
    }, added, ({ result }) => reopen(undefined, readRevision(result), 'own-write'));
  }

  async function chooseRepoFolderImport(signal: AbortSignal) {
    const checkout = await input.copyToRepo?.chooseCheckout(signal);
    if (!checkout || signal.aborted) return;
    return (path: string, mode: DesignSvgImportMode, onImported: (dropped: readonly string[]) => void) => importRepoFolder(checkout, path, mode, onImported);
  }

  async function importRepoFolder(checkout: Pick<CopyRepoCheckout, 'workspaceId' | 'machineId'>, path: string,
    svgMode: DesignSvgImportMode, onImported: (dropped: readonly string[]) => void) {
    if (!editable() || !canWrite()) return;
    const source = { kind: 'repo-folder', workspaceId: checkout.workspaceId, machineId: checkout.machineId, path,
      ...(svgMode === 'keep-original' ? { svgMode } : {}) };
    let failure: { cause: unknown } | undefined;
    await enqueue(async (snapshot, refuse, _retrying, keepReopen) => {
      const request: JsonValue = repo ? { ref: repo.ref, repoSaveBasis: repo.basis, source }
        : { artifactId: artifactBasis().ref.artifactId, expectedRevision: artifactBasis().revision, source };
      let result: unknown;
      try {
        result = await input.executeAction(DESIGN_ACTION_IDS.assetsImportRepoFolder, request, options);
      } catch (cause) {
        if (isPluginError(cause) && cause.code === 'version_mismatch') throw cause;
        refuse(cause);
        failure = { cause };
        return;
      }
      if (!root || input.signal.aborted || awaitingApproval(result, 'folder assets', refuse)) return;
      if (!isRecord(result) || !Array.isArray(result.assetIds) || !result.assetIds.every(id => typeof id === 'string')) {
        throw new Error(say('plugins.design.ui.theImportedAssetsCouldNot', 'The imported assets could not be read.'));
      }
      const count = result.assetIds.length;
      const dropped = Array.isArray(result.diagnostics) ? result.diagnostics.flatMap(item =>
        isRecord(item) && item.code === 'svg_feature_dropped' && typeof item.path === 'string' && typeof item.message === 'string'
          ? [`${item.path} ${item.message}`] : []) : [];
      const finish = () => {
        if (stopped()) return;
        input.onStatus(sayCount(count, ['plugins.design.ui.imported1AssetIntoThis', 'Imported 1 asset into this design.'], ['plugins.design.ui.importedAssetsIntoThisWork', 'Imported {count} assets into this design.']));
        onImported(dropped);
      };
      if (repo) {
        acceptRepoSave(DesignRepoSaveBasisSchema.parse(result.repoSaveBasis), result.workspaceFileWrite);
        committed = includeDesignWorkAssetIds(snapshot, result.assetIds);
        finish();
      } else {
        const revision = readRevision(result);
        const reopenSaved = async () => {
          await reopen(undefined, revision, 'own-write');
          finish();
        };
        keepReopen(reopenSaved);
        await adoptMutation(result);
        await reopenSaved();
      }
    });
    if (failure) throw failure.cause;
  }

  async function watchPanelReconnect(refresh: () => void, signal: AbortSignal) {
    let wasUnavailable = false;
    return input.hostApi?.watchContext?.(surface => {
      if (signal.aborted) return;
      if (surface.machineExecutionReady === false) wasUnavailable = true;
      if (surface.machineExecutionReady === true && wasUnavailable) {
        wasUnavailable = false;
        refresh();
      }
    }, { signal });
  }

  async function choosePanelPlacement(signal: AbortSignal) {
    const selected = await input.hostApi?.selectActionInput?.({
      hostAction: { action: WORKFLOW_RUN_START_ACTION_ID_V1, projection: 'workflowPlacement' },
    }, { signal });
    return selected?.kind === 'workflowPlacement' ? selected.project : null;
  }

  const improveSessionId = input.visitorImprovement?.sessionId ?? input.sessionId;
  const listSessionPanelEngines = improveSessionId
    ? designPanelEngineList(input.executeAction, { sessionId: improveSessionId }, input.signal, { readSessionEngine: input.readSessionEngine }) : undefined;

  function listPanelEngines(signal: AbortSignal, project?: DesignPanelProject) {
    if (project) return designPanelEngineList(input.executeAction, { machineId: project.machineId }, input.signal)(signal);
    return listSessionPanelEngines?.(signal) ?? Promise.resolve([]);
  }

  function setupDetailsImprove(frameId: string) {
    const { ref } = artifactBasis();
    const name = work.nodes[frameId]?.title ?? title;
    return designImproveSetup({
      executeAction: input.executeAction, sessionId: improveSessionId!, signal: input.signal,
      presentFailure: input.presentFailure,
      visitorImprovement: input.visitorImprovement,
      from: input.improveFrom ?? { brief: `Improve ${name}.` },
      target: { ref, frameId, name, async revision() {
        const saved = await savedWork();
        if (!saved?.artifact || !saved.work.frames[frameId]) throw new Error(say('plugins.design.ui.thisFrameIsNoLonger', 'This frame is no longer in the design.'));
        return saved.artifact.revision;
      } },
    });
  }

  async function activeEditSettlement() {
    const settling = writes > 0;
    const refusal = await pending;
    return settling || refusal?.retry?.writes[0]?.write.reopenSaved ? refusal : undefined;
  }

  /**
   * The Work to hand on once the edits made so far have settled; nothing from a closed editor. One that was refused or
   * waits for approval stops this handoff and says why. The editor then shows the saved design, and a new press sends it.
   * Edits that wait for the Home are sent first: an older design than the one on the canvas is never handed on.
   */
  async function savedWork({ leaveRetryVisible = false } = {}) {
    const waiting = offlineRetry;
    if (waiting) await retrySave(waiting);
    const settlingEdits = waiting || writes > 0;
    const [queuedRefusal, backgroundRefusal] = await Promise.all([pending, backgroundRemoval]);
    // A checkout keeps the refused draft on the canvas. In Home the receipt can be ahead of the scene until its Work reopens.
    const unsaved = repo ? queuedRefusal?.retry : queuedRefusal?.retry?.writes[0]?.write.reopenSaved;
    const refusal = (settlingEdits || unsaved ? queuedRefusal : undefined) ?? backgroundRefusal;
    if (!root || input.signal.aborted) return undefined;
    if (restoredCheckoutDraft() && !repo?.failure) {
      offerSaveRestoredDraft();
      return undefined;
    }
    if (refusal?.retry && leaveRetryVisible) return undefined;
    if (refusal) throw new Error(errorMessage(refusal.cause, say('plugins.design.ui.theEditWasNotSaved', 'The edit was not saved.')), { cause: refusal.cause });
    if (repo?.failure) throw new Error(repo.failure.message, { cause: repo.failure.cause });
    if (!committed) throw new Error(say('plugins.design.ui.thisDesignCouldNotBeReloaded', 'This design could not be reloaded. Open it again, then try once more.'));
    const savedArtifact = artifact ? { ...artifact } : undefined;
    const exportTarget: { ref: DesignRepoRef; repoSaveBasis: DesignRepoSaveBasis } | Pick<ReturnType<typeof artifactBasis>, 'ref' | 'revision'> = repo
      ? { ref: repo.ref, repoSaveBasis: repo.basis }
      : { ref: savedArtifact!.ref, revision: savedArtifact!.revision };
    return {
      basis: mutationBasis(), artifact: savedArtifact, work: committed, title, exportTarget,
      scene: {
        work: work === committed ? displayWork : projectWork(committed), repoTokenModes,
        rasterMedia: media ? { assets: media.assets, fontFaces: media.fontFaces } : undefined,
      },
    };
  }

  async function implementFrame(frameId: string) {
    const saved = await savedWork({ leaveRetryVisible: true });
    if (!saved) return;
    if ('repoSaveBasis' in saved.exportTarget) {
      return input.onImplementRepo?.({ ...saved.exportTarget, breakpointProjection }, frameId);
    }
    const savedArtifact = saved.artifact;
    if (!savedArtifact) return;
    const implementation = {
      artifactId: savedArtifact.ref.artifactId, revision: savedArtifact.revision, work: saved.work, breakpointProjection,
    };
    return implementArtifactFrame(implementation, frameId);
  }

  async function implementArtifactFrame(implementation: Parameters<NonNullable<DesignEditorMountInput['onImplement']>>[0], frameId: string) {
    if (stopped()) return;
    const chosen = input.sessionId
      ? await input.onImplement?.(implementation, frameId, sessionId => {
        if (!editable() || sessionId !== input.sessionId || stopped()) return;
        const source = builtSource ?? startBuiltSource(artifactBasis().ref);
        source.followFirstBuild(sessionId);
      })
      : await input.onImplement?.(implementation, frameId);
    if (chosen) {
      const failure = await enqueue(() => reopen(undefined, chosen), false, async () => {});
      if (failure) throw failure.cause;
    }
  }

  /** Start a Design panel: one `panel/start` for the frame at the revision this Work has once its edits are saved. */
  async function startPanel(request: Parameters<import('./editor/DesignWorkControls.js').DesignWorkPanel['start']>[0]) {
    const saved = await savedWork();
    if (!saved?.artifact) return;
    const { ref, revision } = saved.artifact;
    const frame = saved.work.frames[request.frameId];
    if (!frame) throw new Error(say('plugins.design.ui.thisFrameIsNoLonger', 'This frame is no longer in the design.'));
    const project = input.sessionId ? undefined : request.project;
    const panelInput = designPanelStartInput({
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      brief: request.brief, mode: request.mode, ref, revision,
      frame: { frameId: request.frameId, frameRevision: frame.frameRevision },
      engines: request.engines, ...(request.judge ? { judge: request.judge } : {}),
    });
    if (!input.sessionId) {
      if (!project || !input.hostApi?.openNewSession) throw new Error(say('plugins.design.ui.chooseWhereThisPanelRuns', 'Choose where this panel runs.'));
      await input.hostApi.openNewSession({
        placement: { kind: 'exactTarget', serverId: input.serverId, machineId: project.machineId, directory: project.directory },
        prompt: designPanelNewSessionPrompt(request.brief),
        postCreateAction: {
          action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.panelStart },
          // The person can still rewrite the brief there: what they send is what is drawn.
          input: panelInput, sessionIdPath: 'sessionId', promptPath: 'brief',
        },
      }, options);
      if (root && !input.signal.aborted) input.onStatus(say('plugins.design.ui.continueInNewSessionTo', 'Continue in New Session to start this panel.'));
      return;
    }
    const result = await input.executeAction(DESIGN_ACTION_IDS.panelStart, panelInput, options);
    if (isPluginActionApprovalRequestCreated(result)) {
      input.onStatus(say('plugins.design.ui.approveTheRequestToStart', 'Approve the request to start the Design panel.'));
      return;
    }
    if (root && !input.signal.aborted) {
      input.onStatus(sayCount(request.engines.length, ['plugins.design.ui.startedADesignPanel1', 'Started a Design panel · 1 variant.'], ['plugins.design.ui.startedADesignPanelVariants', 'Started a Design panel · {count} variants.']));
    }
  }

  /** Draw → Send: the note and the marked areas go to the Session this is open in, else to the one the person set. */
  async function sendMarkup(...[strokes, note, capture]: Parameters<NonNullable<Parameters<typeof DesignCanvasEditor>[0]['onSendMarkup']>>) {
    const saved = await savedWork();
    if (!saved) throw new Error(say('plugins.design.ui.theWorkRevisionIsUnavailable', 'This version is unavailable. Reopen this design before sending.'));
    const target = saved.exportTarget;
    const image = await capture({ ...saved.scene, title: saved.title,
      revision: 'revision' in target ? target.revision.bodyVersion : target.repoSaveBasis });
    input.signal.throwIfAborted();
    const settings = input.sessionId ? undefined : await input.executeAction(DESIGN_ACTION_IDS.settings, {}, options);
    input.signal.throwIfAborted();
    const redesignSessionId = input.sessionId
      ?? DesignPreferencesSchema.parse(isRecord(settings) ? settings.preferences : undefined).redesignSessionId;
    const presented = await sendDesignMarkup(input.executeAction, input.hostApi,
      { title: saved.title, artifactId: recordId, reference: workRef, note, strokes, image, redesignSessionId }, input.signal, input.presentFailure);
    if (root && !input.signal.aborted) input.onStatus(presented.outcome);
    return presented;
  }

  async function settleMarkupApproval(approval: NonNullable<DesignHandoff['approvalPending']>, signal: AbortSignal,
    sendSession?: Parameters<typeof observeDesignMarkupApproval>[4]) {
    const wait = sendSession ? input.waitForHandoffApproval ?? input.waitForMarkupApproval : input.waitForMarkupApproval;
    if (!wait) throw new Error(say('plugins.design.ui.checkInboxForTheRequest', 'Check Inbox for the request before retrying.'));
    return observeDesignMarkupApproval(wait, input.hostApi, approval, signal, sendSession);
  }

  function presentMarkupApprovalOutcome(message: string) {
    if (root && !input.signal.aborted) input.onStatus(message);
  }

  /** Name and Project use one `work/update` through the same write queue as every edit. */
  function updateWork(patch: Readonly<{ title?: string; projectKey?: string | null; projectSourceId?: string }>,
    restored?: Extract<DesignWaitingEdit, { title: string }>) {
    if (!editable()) return;
    const previousTitle = title;
    const titleBasis = restored?.basis ?? (patch.title !== undefined && artifact
      ? { title: draftTitle?.value ?? title, headerVersion: artifact.revision.headerVersion } : undefined);
    const previousProjectKey = projectKey;
    const nextProjectKey = patch.projectKey ?? undefined;
    const rename = artifact && patch.title !== undefined ? { value: patch.title } : undefined;
    if (patch.title !== undefined) {
      if (rename) draftTitle = rename;
      else title = patch.title;
    }
    if (patch.projectKey !== undefined) projectKey = nextProjectKey;
    render();
    const waitingTitle = patch.title;
    const kept = waitingTitle === undefined ? undefined
      : waitingEdits.keep({ title: waitingTitle, ...(titleBasis ? { basis: titleBasis } : {}) }, restored?.id);
    const send: SaveWrite = async (_snapshot, refuse, retrying) => {
      const projectBeforeWrite = projectKey;
      const basis = mutationBasis();
      if (artifact && titleBasis && !retrying && titleBasis.title !== title) {
        // A body edit can rebase and bring back a different saved title.
        // Carry the rename's original header revision to the Action's conflict check.
        basis.expectedRevision = { ...artifact.revision, headerVersion: titleBasis.headerVersion };
      }
      const result = await input.executeAction(DESIGN_ACTION_IDS.update, { ...basis, ...patch }, options);
      if (awaitingApproval(result, 'design update', refuse)) {
        if (draftTitle === rename) draftTitle = undefined;
        return reopen();
      }
      await adoptMutation(result);
      if (patch.title !== undefined && (artifact || retrying)) {
        title = patch.title;
        if (draftTitle === rename) draftTitle = undefined;
      }
      if (retrying && patch.projectKey !== undefined && projectKey === projectBeforeWrite) projectKey = nextProjectKey;
    };
    const write = keepWaitingSave(send, kept, waitingTitle === undefined ? undefined : () => [waitingTitle]);
    write.restoreDraft = () => {
      if (artifact) draftTitle = undefined;
      else if (patch.title !== undefined && title === patch.title) title = previousTitle;
      if (patch.projectKey !== undefined && projectKey === nextProjectKey) projectKey = previousProjectKey;
      render();
    };
    enqueue(write);
  }

  async function saveRestoredCheckoutDraft(
    draft: DesignWorkV1,
    refuse: RefuseSave,
    edit?: Readonly<{ frameId: string; operations: readonly DesignLayerEditV1[]; revision: number }>,
  ) {
    const pendingDraft = restoredCheckoutDraft();
    if (!pendingDraft || !committed) return false;
    const recovered = mergeCheckoutDraft(pendingDraft.previous, draft, committed, edit?.frameId);
    const applied = edit && editLinkedDesignLayers(recovered, repoTokenModes, edit.frameId, edit.operations, edit.revision);
    if (edit && applied) assertCheckoutDraftRemovals(pendingDraft.previous, draft, committed, edit.frameId, applied);
    const merged = applied?.work ?? recovered;
    const existing = new Set(committed.assets);
    const used = new Set(merged.assets);
    const draftAssets = media && [...media.assets.values()].filter(asset => used.has(asset.assetId));
    const draftFaces = media?.fontFaces.filter(face => used.has(face.assetId));
    const newAssets = draftAssets?.filter(asset => !existing.has(asset.assetId));
    const newMedia = newAssets?.length ? encodeDesignRepoActionMedia({
      assets: newAssets,
      fontFaces: draftFaces?.filter(face => !existing.has(face.assetId)) ?? [],
    }) : undefined;
    const { checkoutMedia } = pendingDraft;
    const result = await input.executeAction(DESIGN_ACTION_IDS.restore, {
      ...mutationBasis(), draft: merged as unknown as JsonValue, ...(newMedia ? { media: newMedia } : {}),
    }, options);
    if (!root || input.signal.aborted || awaitingApproval(result, 'draft', refuse)) return false;
    // Bring back the pictures already held here, so adopting the receipt reads only what is still missing.
    const restoredAssets = draftAssets?.filter(asset => !checkoutMedia?.assets.has(asset.assetId)) ?? [];
    const restoredFaces = draftFaces?.filter(face => !checkoutMedia?.assets.has(face.assetId)) ?? [];
    installMedia(restoredAssets.length || restoredFaces.length
      ? mergeDesignPackageMedia(checkoutMedia, { assets: restoredAssets, faces: restoredFaces }) : checkoutMedia);
    await adoptMutation(result);
    if (repo) repo.draft = undefined;
    layerHistory.invalidate((entry, direction) => direction === 'redo' && 'checkoutRefresh' in entry);
    if (edit && applied) layerHistory.record({ frameId: edit.frameId, inverse: applied.inverse });
    input.onStatus('');
    return true;
  }

  function keepWaitingSave(send: SaveWrite, kept: ReturnType<typeof waitingEdits.keep>,
    waitingText?: SaveWrite['waitingText']): SaveWrite {
    const write: SaveWrite = kept ? (...args) => kept.send(() => send(...args), stopped) : send;
    write.waitingText = waitingText;
    write.deviceSaved = kept?.deviceSaved;
    return write;
  }

  async function copyWaitingText(text: string): Promise<boolean> {
    try { await copyText(text); } catch { return false; }
    return true;
  }

  function showSaveRetry(retry: SaveRetry, failureMessage = retry.message) {
    if (stopped()) return;
    const waitingForEditAccess = !canEdit && retry.writes.some(({ write }) => !write.reopenSaved && write.waitingText);
    let message = waitingForEditAccess
      ? say('plugins.design.ui.youDoNotHaveEdit', 'You do not have edit access to this Design Work.')
      : failureMessage;
    if (retry.deviceSaved !== undefined) {
      const reason = message.trimEnd();
      const unspaced = /^(ja|zh)(-|$)/i.test(designLocale() ?? '');
      const endsSentence = /[.!?。！？…]$/u.test(reason);
      const stop = endsSentence ? '' : unspaced ? '。' : '.';
      message = reason + stop + (unspaced ? '' : ' ')
        + (retry.deviceSaved
          ? say('plugins.design.ui.editsSavedOnThisDevice', 'Edits are saved on this device.')
          : say('plugins.design.ui.keepOpenUntilEditsSave', 'Keep this page open until your edits are saved.'));
    }
    if (waitingForEditAccess) {
      const text = retry.writes.flatMap(({ write }) => write.waitingText?.() ?? []).join('\n\n');
      input.onStatus(text ? `${message} “${text}”` : message, text ? {
        label: say('plugins.design.ui.copy', 'Copy'),
        run: async () => { if (!stopped()) await copyWaitingText(text); },
      } : undefined);
      return;
    }
    input.onStatus(message, { label: say('plugins.design.ui.retry', 'Retry'), run: () => retrySave(retry) });
  }

  function warnsFrameReplacement(error: unknown) {
    return isPluginError(error) && error.code === 'version_mismatch'
      && isRecord(error.details) && typeof error.details.frameRevision === 'number';
  }

  async function retrySave(retry: SaveRetry): Promise<void> {
    const current = pending;
    const failure = await current;
    if (stopped() || failure?.retry !== retry || !retry.writes.length) return;
    if (current !== pending) return retrySave(retry);
    const jobs = retry.writes.splice(0);
    offlineRetry = undefined;
    pending = Promise.resolve(undefined);
    input.onStatus('');
    const retrying: SaveAttempt = retry.offline || jobs[0]?.write.reopenSaved ? undefined
      : warnsFrameReplacement(failure.cause) ? 'replace-frame' : 'retry';
    const sends = jobs.map((job, index) => enqueue(job.write, job.savesRestoredDraft, undefined,
      index === 0 ? { retrying, retryFailure: { cause: failure.cause, retry } } : undefined));
    const replay = pending;
    await Promise.all(sends);
    if (!await replay && replay === pending && !stopped()) showUnplacedText();
  }

  function retryWhenReachable() {
    if (offlineRetry) void retrySave(offlineRetry);
  }

  async function closeAfterSaves(onBack: () => void) {
    // Let queued saves publish their revisions before Back can unmount the editor.
    while (!stopped() && writes > 0) await pending;
    if (!stopped()) onBack();
  }

  function enqueue(
    write?: SaveWrite,
    savesRestoredDraft = false,
    onFailure?: (error: unknown) => Promise<void>,
    { retrying, retainRetry = false, retryFailure }: { retrying?: SaveAttempt; retainRetry?: boolean; retryFailure?: SaveRefusal } = {},
  ) {
    const draft = work;
    input.mountedRender?.retire();
    const previous = pending;
    const ongoing = writes > 0;
    let failure: SaveRefusal | undefined;
    const refuse: RefuseSave = cause => { failure ??= { cause }; };
    writes++;
    const settled = previous.then(async prior => {
      if (!root || input.signal.aborted) return;
      if (prior?.retry && write && !onFailure && (ongoing || prior.retry.offline || prior.retry.writes[0]?.write.reopenSaved)) {
        // The waiting edit was made against the optimistic scene. Its frame number
        // can match the reopened scene even though the layers came from another writer.
        prior.retry.writes.push({ write, savesRestoredDraft });
        if (prior.retry.offline) {
          write.keepDraftHistory?.();
          const saved = await write.deviceSaved;
          if (prior.retry.deviceSaved !== false && (saved === false || (prior.retry.deviceSaved === true && !saved))) {
            prior.retry.deviceSaved = false;
            showSaveRetry(prior.retry);
          }
        } else {
          write.restoreDraft?.();
          if (!canEdit && write.waitingText) {
            prior.retry.deviceSaved = prior.retry.deviceSaved === true && await write.deviceSaved === true;
            showSaveRetry(prior.retry);
          }
        }
        failure = prior;
        return;
      }
      if (write?.reopenSaved) return write.reopenSaved(refuse);
      if (repo?.failure) { refuse(repo.failure.cause); return; }
      if (!committed) await reopen();
      if (stopped()) return;
      if (!canEdit && write?.waitingText) {
        // A latest read can make this editor view-only. A skipped send must leave its waiting edit on the device.
        write.restoreDraft?.();
        const retry: SaveRetry = {
          offline: false,
          message: retryFailure?.retry?.message ?? say('plugins.design.ui.theEditWasNotSaved', 'The edit was not saved.'),
          deviceSaved: await write.deviceSaved ?? false,
          writes: [{ write, savesRestoredDraft }],
        };
        // There was no new send. Retain the refusal that originally offered Retry.
        failure = { cause: retryFailure?.cause ?? new PluginError({ code: 'access_denied' }), retry };
        showSaveRetry(retry);
        return;
      }
      if (!savesRestoredDraft && restoredCheckoutDraft() && !await saveRestoredCheckoutDraft(draft, refuse)) return;
      if (write && committed) await write(committed, refuse, retrying, reopen => { write.reopenSaved = reopen; });
    }).catch(async error => {
      refuse(error);
      if (onFailure) return onFailure(error);
      const reopening = Boolean(write?.reopenSaved);
      if (!repo || reopening) {
        const offline = Boolean(write && !input.readOnly && !input.frozenPreview && isDesignNetworkFailure(error));
        const cause = offline && !isPluginError(error) ? new PluginError({ code: 'network_error' }) : error;
        const fallback = reopening ? say('plugins.design.ui.theWorkCouldNotBe', 'The design could not be reopened.')
          : say('plugins.design.ui.theEditWasNotSaved', 'The edit was not saved.');
        const reason = repo ? await checkoutRefreshFailureMessage(cause)
          : cause instanceof Error && !isPluginError(cause) ? cause.message
            : await failureText(cause, fallback, input.presentFailure, input.signal);
        const message = !reopening && write && warnsFrameReplacement(error)
          ? `${reason} ${say('plugins.design.ui.retryReplacesTheOtherVersion', 'Retry replaces the other version, which stays in History.')}`
          : reason;
        if (!root || input.signal.aborted) return;
        if (offline && !reopening) {
          write?.keepDraftHistory?.();
        } else if (committed && !reopening) {
          const lastConfirmed = committed;
          write?.restoreDraft?.();
          try {
            await reopen(undefined, undefined, isPluginError(error) && error.code === 'version_mismatch' ? 'revision-watch' : undefined);
          } catch (cause) {
            if (!root || input.signal.aborted) return;
            // Keep the saved scene visible while Retry obtains a writable basis.
            work = lastConfirmed;
            committed = undefined;
            if (!write) throw cause;
          }
        }
        if (!root || input.signal.aborted) return;
        if (!reopening && retrying && !offline && canEdit && committed && write?.recoverUnplacedText?.(committed)) return;
        if (write && (reopening || offline || isPluginError(error) || !committed)) {
          const retry: SaveRetry = { offline, message, writes: [{ write, savesRestoredDraft }] };
          if (offline) offlineRetry = retry;
          failure = { cause: error, retry };
          if (!reopening && offline) retry.deviceSaved = await write.deviceSaved;
          else if (!reopening && !canEdit && write.waitingText) retry.deviceSaved = await write.deviceSaved ?? false;
          showSaveRetry(retry);
        } else input.onStatus(message);
        return;
      }
      if (!root || input.signal.aborted) return;
      const code = isPluginError(error) ? error.code : undefined;
      if (code === 'access_denied') canEdit = false;
      const fallback = code === 'access_denied' ? say('plugins.design.ui.thisCheckoutIsReadOnly', 'This checkout is read-only for this edit.') : say('plugins.design.ui.theEditCouldNotBe', 'The edit could not be saved to the checkout.');
      const checkoutFailure = {
        cause: error,
        message: code === 'version_mismatch' ? say('plugins.design.ui.theCheckoutChangedBeforeThis', 'The checkout changed before this edit was saved.') : errorMessage(error, fallback),
      };
      repo.failure = checkoutFailure;
      // The notice says how to go on now: saving the same draft again can't.
      if (restoredCheckoutDraft()) input.onStatus('');
      for (const [entry, disposition] of repo.pendingEdits) {
        if (entry.pendingOnly) repo.pendingEdits.delete(entry);
        else if (disposition !== 'draft') recordCheckoutDraftEdit(entry);
      }
      if (input.hostApi && isPluginError(error)) {
        void presentDesignActionFailure(input.hostApi, error, input.signal)?.then(presentation => {
          if (root && !input.signal.aborted && repo.failure === checkoutFailure) {
            repo.failure = { ...checkoutFailure, presentation };
            render();
          }
        }, () => {});
      }
    }).catch(error => {
      void refusalText(error, say('plugins.design.ui.theWorkCouldNotBe', 'The design could not be reopened.')).then(message => { if (root && !input.signal.aborted) input.onStatus(message); });
    }).finally(() => {
      writes--;
      if (writes > 0) return;
      if (!offlineRetry && !repo?.failure && !(repo && failure?.retry) && committed && !restoredCheckoutDraft()) {
        if (repo) repo.draft = undefined;
        work = committed;
        observeLibraries();
        if (artifact && (projectedWork !== work || projectedRevision !== artifact.revision)) {
          projectedWork = work;
          projectedRevision = artifact.revision;
          for (const discussion of discussions.values()) projectDiscussion(discussion);
          projected = undefined;
        }
      }
      if (root && !input.signal.aborted) render();
    });
    const outcome = settled.then(() => failure);
    pending = outcome.then(async own => {
      const prior = ongoing || retainRetry ? await previous : undefined;
      return (ongoing || prior?.retry ? prior : undefined) ?? own;
    });
    return outcome;
  }

  async function writeLayers(snapshot: DesignWorkV1, frameId: string, expectedFrameRevision: number,
    operations: DesignLayerEditV1[], refuse: RefuseSave, write: LayerWriteOptions = {}) {
    if (!canEdit || input.readOnly || input.frozenPreview) return false;
    const { allowLocked, pickedFile } = write;
    const asset = write.existingCheckoutAsset ? undefined : write.asset;
    const source = asset && pickedFile ? { sourceId: globalThis.crypto.randomUUID(), sizeBytes: pickedFile.size,
      sha256: computeSha256HexDigest(asset.bytes) } : undefined;
    const image = asset ? { mime: asset.mime, ...(asset.mime === 'image/svg+xml' ? { svgMode: 'keep-original' } : {}) } : undefined;
    let result: unknown;
    const draft = { snapshot, operations, expectedFrameRevision, ...write };
    try {
      result = await input.executeAction(DESIGN_ACTION_IDS.edit, {
        ...mutationBasis(), frameId, expectedFrameRevision,
        mutationId: globalThis.crypto.randomUUID(), operations: projectNativeJsonValueForTransport(operations),
        ...(allowLocked ? { allowLocked: true } : {}),
        ...(image && asset ? source ? { source, pickedImage: image } : { image: { ...image, data: encodeBase64(asset.bytes) } } : {}),
      }, source ? { ...options, file: pickedFile } : options);
      if (!root || input.signal.aborted) return false;
      if (awaitingApproval(result, 'layer edit', refuse)) {
        if (repo && !allowLocked) throw new Error(say('plugins.design.ui.approveTheRequestToFinishSavingThis', 'Approve the request to finish saving this layer edit.'));
        if (!repo && !allowLocked) await reopen();
        return false;
      }
      if (repo) return await adoptLayerWrite(frameId, result, allowLocked, draft);
    } catch (error) {
      const refusal = isPluginError(error) ? error : undefined;
      if (refusal?.code === PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE) {
        refuse(refusal);
        void refusalText(refusal, refusal.message).then(message => { if (root && !input.signal.aborted) input.onStatus(message); });
        return false;
      }
      const refusedEntry = refusal ? write.replaying?.entry : undefined;
      const replayConflict = refusedEntry && refusal?.code === 'version_mismatch';
      // The queue reopens after a typed refusal. Its overlap check decides whether the attempted step still applies.
      if (!repo && !replayConflict && !isDesignNetworkFailure(error)) {
        layerHistory.invalidate(entry => entry !== refusedEntry && 'frameId' in entry && entry.frameId === frameId);
      }
      throw error;
    }
    draft.onAcknowledged?.();
    return adoptLayerWrite(frameId, result, allowLocked, draft);
  }

  function rememberImage(asset: DesignPackageAssetV1) {
    media = { assets: new Map(media?.assets).set(asset.assetId, asset), fontFaces: media?.fontFaces ?? [] };
  }

  function foldLayerWrite(frameId: string, draft: LayerWriteDraft, revision: number) {
    const snapshot = draft.asset ? includeDesignWorkAssetIds(draft.snapshot, [draft.asset.assetId]) : draft.snapshot;
    const next = draft.optimistic ?? editLinkedDesignLayers(snapshot, repoTokenModes, frameId, draft.operations, revision, { allowLocked: draft.allowLocked }).work;
    if (draft.asset) rememberImage(draft.asset);
    return next;
  }

  async function adoptLayerWrite(frameId: string, result: unknown, allowLocked = false, draft?: LayerWriteDraft,
    { replaying = draft?.replaying, cutoutNodeId = replaying?.entry.cutoutNodeId, agentTitle, observed, keepReopen = draft?.keepReopen }: Readonly<{
      replaying?: LayerWriteOptions['replaying']; cutoutNodeId?: string; agentTitle?: string; keepReopen?: KeepSaveReopen;
      observed?: Readonly<{ restore?: RestoreStep; derived?: DesignLayerHistoryEntry }> }> = {}) {
    if (!isRecord(result) || typeof result.frameRevision !== 'number') throw new Error(say('plugins.design.ui.theSavedLayerEditCould', 'The saved layer edit could not be read.'));
    const { frameRevision } = result;
    const inverse = DesignLayerEditV1Schema.array().safeParse(isRecord(result.result) ? result.result.inverse : undefined);
    // A watch can retire the whole-version Undo without making this frame inverse stale.
    if (observed && !replaying && (!inverse.success || !inverse.data.length
        || (!observed.derived && findAgentHistoryEntry(frameId, frameRevision)))) return false;
    if (repo) {
      const nextBasis = DesignRepoSaveBasisSchema.parse(result.repoSaveBasis);
      const receipt = !draft ? DesignRepoSaveResultSchema.shape.workspaceFileWrite.safeParse(result.workspaceFileWrite).data : undefined;
      if (receipt && repo.revision === receipt.hash && committed?.frames[frameId]?.frameRevision === frameRevision) return false;
      // An unseen receipt needs to reach the waiting draft before committed moves forward.
      const previous = repo.draft?.previous ?? (draft && !draft.shownOptimistically && work !== committed ? committed : undefined);
      if (draft && previous && !restoredCheckoutDraft()) {
        const snapshot = draft.asset ? includeDesignWorkAssetIds(previous, [draft.asset.assetId]) : previous;
        const acknowledged = editLinkedDesignLayers(snapshot, repoTokenModes, frameId, draft.operations, frameRevision,
          { allowLocked: draft.allowLocked }).work;
        if (draft.shownOptimistically) {
          repo.draft = { previous: acknowledged };
        } else {
          try {
            // The receipt uses the same layer identities. Keep later draft changes over its effects.
            work = applyCheckoutDraftChanges(previous, work, acknowledged);
            repo.draft = { previous: acknowledged };
            observeLibraries();
          } catch (error) {
            if (!isPluginError(error) || error.code !== 'design_invalid_edit') throw error;
            // Keep the original pair when these structural changes cannot be combined.
            repo.draft ??= { previous };
          }
        }
      }
      const needsRepoMedia = draft?.operations.some(edit => edit.op === 'set_asset'
        && edit.assetId !== draft.asset?.assetId && !media?.assets.has(edit.assetId));
      const next = draft ? foldLayerWrite(frameId, draft, draft.expectedFrameRevision + 1) : undefined;
      const revisions = DesignRepoSaveResultSchema.shape.frameRevisions.safeParse(result.frameRevisions).data;
      // Older layer receipts cover only the target. Reopen when the optimistic fold advanced a sibling without a receipt.
      const needsRepoRevisions = next && Object.entries(next.frames).some(([id, frame]) =>
        id !== frameId && revisions?.[id] === undefined && frame.frameRevision !== draft?.snapshot.frames[id]?.frameRevision);
      if (next && !needsRepoMedia && !needsRepoRevisions) {
        const frames = Object.fromEntries(Object.entries(next.frames).map(([id, frame]) => {
          // A frame this edit left alone keeps the number of the content shown here: somebody else may have changed the file.
          if (id !== frameId && frame.frameRevision === draft?.snapshot.frames[id]?.frameRevision) return [id, frame];
          const revision = revisions?.[id] ?? (id === frameId ? frameRevision : frame.frameRevision);
          return [id, revision === frame.frameRevision ? frame : { ...frame, frameRevision: revision }];
        }));
        committed = { ...next, frames };
        acceptRepoSave(nextBasis, result.workspaceFileWrite);
      } else if (!draft && pluginJsonValuesEqual(repo.basis, nextBasis)) {
        // Returning to the panel can open the same checkout before its first save receipt arrives.
        if (!receipt || committed?.frames[frameId]?.frameRevision !== frameRevision) return false;
        repo.revision = receipt.hash;
      } else {
        const checkout = repo;
        const reopenSaved = async () => {
          const current = await readRepoDesignEditor(input.executeAction, checkout.ref, input.signal);
          if (!root || input.signal.aborted) return false;
          // Sibling files may have advanced while this saved frame and its shared inputs stayed the same.
          const matches = current.work.frames[frameId]?.frameRevision === frameRevision
            && matchesRepoSharedBasis(nextBasis, current.repoSaveBasis);
          const acceptedFrameId = matches ? frameId : undefined;
          // Compare with our acknowledged edit when the read matches its receipt.
          installRepoWork(current, {
            acceptedFrameId, acceptedPendingFrameId: draft ? acceptedFrameId : undefined,
            accepted: matches ? nextBasis : undefined, previous: matches ? next : undefined,
          });
          if (!matches) return false;
          acceptRepoSave(checkout.basis, result.workspaceFileWrite);
          return finish();
        };
        keepReopen?.(async () => { await reopenSaved(); });
        return reopenSaved();
      }
    } else if (draft && result.rebased === false) {
      const nextRevision = readRevision(result);
      committed = foldLayerWrite(frameId, draft, nextRevision.bodyVersion);
      await adoptMutation(result);
    } else {
      // A rebase may include a peer's save. Keep only the history scoped to individual frames.
      if (result.rebased === true && !observed?.derived) layerHistory.invalidate(entry =>
        'restore' in entry || ('frameId' in entry && designHistoryRequiresWorkRevision(entry)));
      if (!observed) {
        // Reopen to load IDs materialized by the Action before making its inverse available.
        const accepted = { frameId, frameRevision };
        if (keepReopen) {
          const revision = readRevision(result);
          const finishReopen = async () => {
            await reopen(accepted, revision);
            if (stopped()) return false;
            if (committed?.frames[frameId]?.frameRevision === frameRevision) return finish();
            // The edit was acknowledged. A newer frame only makes this edit's inverse stale.
            input.onStatus('');
            return false;
          };
          keepReopen(async () => { await finishReopen(); });
          await adoptMutation(result);
          return finishReopen();
        }
        if (draft || cutoutNodeId) await adoptMutation(result, undefined, accepted);
        else await reopen({ ...accepted, bodyVersion: readRevision(result).bodyVersion });
        if (committed?.frames[frameId]?.frameRevision !== frameRevision) return false;
      }
    }
    return finish();

    function finish() {
      if (draft && committed && (repo || readRevision(result).bodyVersion === artifactBasis().revision.bodyVersion)) {
        if (!draft.shownOptimistically) fillDraft.retireBulkReadForEdits(draft.operations);
        fillDraft.reconcile(committed.parameters, draft.operations);
      }
      draft?.onSaved?.();
      if (draft?.recordedDraftHistory) {
        input.onStatus('');
        return true;
      }
      if (inverse.success && inverse.data.length) {
        const step: DesignLayerHistoryEntry = {
          frameId, inverse: inverse.data, allowLocked,
          ...(cutoutNodeId ? { cutoutNodeId } : {}),
          ...(artifact && agentTitle !== undefined ? { agentFrameRevision: frameRevision } : {}),
        };
        if (observed?.restore) layerHistory.invalidate(previous => previous === observed.restore);
        const derived = observed?.derived;
        const entry = recordSavedLayerHistory(step, result, replaying, derived);
        if (!entry) return false;
        const receiptRevision = artifact && agentTitle !== undefined ? readRevision(result) : undefined;
        if (agentTitle !== undefined && (!derived || agentEdit?.entry === derived
            || (committed?.frames[frameId]?.frameRevision === frameRevision
              && (agentEdit?.bodyVersion ?? 0) <= (receiptRevision?.bodyVersion ?? 0)))) {
          offerAgentEdit(entry, frameRevision, agentTitle, 'applied',
            derived && agentEdit?.entry === derived ? agentEdit.published.observedSessionId : undefined, receiptRevision);
        } else if (agentEdit && replaying?.entry === agentEdit.entry) {
          offerAgentEdit(entry, frameRevision, agentEdit.published.title, replaying.direction === 'undo' ? 'undone' : 'applied',
            agentEdit.published.observedSessionId);
        }
        if (cutoutNodeId && !replaying) {
          input.onStatus(say('plugins.design.ui.backgroundRemoved', 'Background removed.'),
            { label: say('plugins.design.ui.undo', 'Undo'), run: async () => { await replay('undo', entry); } });
          return true;
        }
      } else {
        layerHistory.invalidate(entry => 'frameId' in entry && entry.frameId === frameId);
      }
      input.onStatus('');
      return true;
    }
  }

  function receiveMountedAction(event: Parameters<Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0]>[0]) {
    if (observationSignal.aborted || restoredCheckoutDraft()) return;
    if (event.action === DESIGN_ACTION_IDS.proposalsCreate) {
      const proposed = DesignProposalCreateInputSchema.safeParse(event.input);
      if (!isProposing() || !proposed.success || !pluginJsonValuesEqual(proposed.data.target.ref, workRef)) return;
      if (isPluginActionApprovalRequestCreated(event.result)) return;
      try {
        applyProposalResult(event.result);
        render();
      } catch (error) {
        input.onStatus(errorMessage(error, say('plugins.design.ui.theDesignProposalCouldNot', 'The Design proposal could not be opened.')));
      }
      return;
    }
    if (event.action !== DESIGN_ACTION_IDS.edit || !isRecord(event.input)
        || !isRecord(event.result) || typeof event.result.frameRevision !== 'number') return;
    const { ref, frameId, allowLocked, mutationId, operations } = event.input;
    const result = event.result;
    const frameRevision = event.result.frameRevision;
    if (!pluginJsonValuesEqual(ref, workRef) || typeof frameId !== 'string') return;
    void enqueue(async (snapshot, _refuse, _retrying, keepReopen) => {
      const current = snapshot.frames[frameId]?.frameRevision;
      const previousAgentEdit = artifact && findAgentHistoryEntry(frameId, frameRevision);
      const derived = previousAgentEdit?.derivedAgentInverse ? previousAgentEdit : undefined;
      if (current === undefined || (!repo && current > frameRevision && !derived)) return;
      // The host ran the Undo or Redo this editor offered: settle it in the same history as the canvas buttons.
      const replaying: LayerWriteOptions['replaying'] = agentEdit && mutationId === agentEdit.mutationId
        ? { direction: agentEdit.published.state === 'applied' ? 'undo' : 'redo', entry: agentEdit.entry }
        : undefined;
      let observed: Readonly<{ restore?: RestoreStep; derived?: DesignLayerHistoryEntry }> | undefined;
      if (artifact && (current === frameRevision || derived)) {
        const revision = ArtifactRevisionV1Schema.safeParse(result.revision).data;
        if (!revision || revision.bodyVersion > artifact.revision.bodyVersion
            || (replaying && revision.bodyVersion !== artifact.revision.bodyVersion)) return;
        const undo = layerHistory.peek('undo');
        const restore = undo && 'restore' in undo && undo.restore.bodyVersion === revision.bodyVersion - 1 ? undo : undefined;
        // The watcher already loaded this edit. Prefer its frame inverse so Undo preserves other saves.
        if (replaying && typeof mutationId === 'string' && result.rebased === false) layerHistory.confirmObservedReplay(mutationId);
        observed = { restore, derived };
      }
      await adoptLayerWrite(frameId, result, allowLocked === true, undefined, {
        replaying, observed, keepReopen, agentTitle: replaying ? undefined : agentEditTitle(operations),
      });
    });
  }

  function advanceWaitingFrame(frameId: string, basis: DesignWorkV1['frames'][string] | undefined) {
    // Following saves hold this frame. Advance their basis only with the adopted receipt.
    const saved = committed?.frames[frameId];
    if (artifact && basis && saved) basis.frameRevision = saved.frameRevision;
  }

  function recordCheckoutDraftEdit(entry: DesignLayerHistoryEntry, replaying?: Readonly<{
    direction: DesignHistoryDirection; entry: DesignLayerHistoryEntry;
  }>) {
    if (replaying) repo?.pendingEdits.delete(replaying.entry);
    repo?.pendingEdits.set(entry, 'draft');
    layerHistory.record(entry, replaying);
  }

  function edit(frameId: string, operations: DesignLayerEditV1[], editOptions?: DesignEditOptions,
    restored?: Readonly<{ id: string; asks: boolean }>, replaying?: LayerWriteOptions['replaying']) {
    const frame = work.frames[frameId];
    if (!frame || !editable()) return;
    const allowLocked = editOptions?.allowLocked === true;
    if (allowLocked && !canWrite()) {
      input.onStatus(say('plugins.design.ui.refreshTheCheckoutBeforeChanging', 'Refresh the checkout before changing a lock.'));
      return;
    }
    const draftBasis = work;
    const draftVersion = (artifact?.revision.bodyVersion ?? frame.frameRevision) + 1;
    let local: ReturnType<typeof editLinkedDesignLayers> | undefined;
    // Permission to change a lock comes from the Action. Keep it out of the optimistic checkout draft.
    if (!allowLocked) {
      try {
        local = editLinkedDesignLayers(draftBasis, repoTokenModes, frameId, operations, draftVersion);
      } catch (error) {
        input.onStatus(errorMessage(error, say('plugins.design.ui.theEditIsInvalid', 'The edit is invalid.')));
        return;
      }
    }
    // Typed on the text before somebody else's: sent as such, so theirs is replaced only after Retry says so.
    const textChangedMeanwhile = editOptions?.textChangedMeanwhile === true;
    // Read at each use: a save before this one advances the frame's revision.
    const editedRevision = () => textChangedMeanwhile ? frame.frameRevision - 1 : frame.frameRevision;
    const entry = local && { frameId, inverse: local.inverse,
      allowLocked: designLayerInversePassesLock(local.inverse, local.work.frames[frameId]?.layerTree) };
    if (repo?.failure) {
      if (entry) recordCheckoutDraftEdit(entry);
    } else {
      if (entry) repo?.pendingEdits.set(entry, textChangedMeanwhile);
      const kept = local && !repo ? waitingEdits.keep({ frameId, frameRevision: editedRevision(), operations, inverse: local.inverse }, restored?.id) : undefined;
      let recordedDraftHistory = false;
      const send: SaveWrite = async (snapshot, refuse, retrying, keepReopen) => {
        if (entry && repo?.pendingEdits.get(entry)) throw new PluginError({ code: 'version_mismatch' });
        if (local && restoredCheckoutDraft()) {
          await saveRestoredCheckoutDraft(draftBasis, refuse, { frameId, operations, revision: draftVersion });
          if (entry) repo?.pendingEdits.delete(entry);
          return;
        }
        const previous = snapshot.frames[frameId];
        if (!previous) {
          throw new Error(repo ? say('plugins.design.ui.theSelectedFrameIsMissing', 'The selected frame is missing from the checkout.') : say('plugins.design.ui.thisFrameIsNoLongerIn', 'This frame is no longer in the design.'));
        }
        const optimistic = snapshot === draftBasis && (artifact?.revision.bodyVersion ?? previous.frameRevision) + 1 === draftVersion ? local?.work : undefined;
        const replaceFrame = retrying === 'replace-frame';
        if (restored?.asks && !retrying) {
          throw new PluginError({ code: 'version_mismatch', message: 'The Design work changed. Open the latest version to continue.',
            details: { frameRevision: previous.frameRevision } });
        }
        await writeLayers(snapshot, frameId, repo || replaceFrame ? previous.frameRevision : editedRevision(),
          operations, refuse, {
            optimistic, shownOptimistically: Boolean(local), allowLocked, recordedDraftHistory, replaying, keepReopen,
            onAcknowledged: kept?.saved,
            onSaved: () => advanceWaitingFrame(frameId, local?.work.frames[frameId]),
          });
        if (entry) repo?.pendingEdits.delete(entry);
      };
      const typed = local && !repo ? designWaitingText(operations) : undefined;
      if (restored && typed?.length) input.onStatus(say('plugins.design.ui.notSaved', 'Not saved'), undefined, true);
      const write = keepWaitingSave(send, kept, typed ? () => typed.map(operation => operation.text) : undefined);
      if (typed?.length) {
        write.recoverUnplacedText = snapshot => {
          const unavailable = typed.some(operation => {
            try {
              editLinkedDesignLayers(snapshot, repoTokenModes, frameId, [operation], draftVersion);
              return false;
            } catch { return true; }
          });
          if (!unavailable) return false;
          keepUnplacedText(frameId, typed, kept?.id);
          showUnplacedText();
          return true;
        };
      }
      if (entry && artifact) {
        write.keepDraftHistory = () => {
          if (recordedDraftHistory) return;
          layerHistory.record(entry, replaying);
          recordedDraftHistory = true;
        };
        write.restoreDraft = () => {
          if (!recordedDraftHistory) return;
          layerHistory.invalidate(found => found === entry);
          recordedDraftHistory = false;
        };
      }
      enqueue(write, Boolean(local));
    }
    if (local) {
      fillDraft.retireBulkReadForEdits(operations);
      work = local.work;
      if (repo?.failure) fillDraft.reconcile(work.parameters, operations);
      observeLibraries();
      render();
    }
  }

  /** Send again what an earlier visit left without an answer. A frame changed since then asks through Retry, like any late edit. */
  function restoreWaitingEdits(edits: readonly DesignWaitingEdit[]) {
    const continued = new Set<string>();
    for (const waiting of edits) {
      if ('title' in waiting) {
        if (waiting.title === (draftTitle?.value ?? title)) waitingEdits.drop(waiting.id);
        else updateWork({ title: waiting.title }, waiting);
        continue;
      }
      const { id, frameId, frameRevision, operations, inverse } = waiting;
      const current = work.frames[frameId];
      let followsRead = continued.has(frameId) || current?.frameRevision === frameRevision;
      if (followsRead && current) {
        // Its number was foreseen from the change before it. Somebody else's save can carry the same number.
        try {
          followsRead = replacesTheSame(editLinkedDesignLayers(work, repoTokenModes, frameId, operations, frameRevision + 1).inverse, inverse);
        } catch { followsRead = false; }
      }
      if (!followsRead) {
        // The Home may have saved this one just before the page closed.
        let changes = false;
        try {
          changes = !sameDesignContent(editLinkedDesignLayers(work, repoTokenModes, frameId, operations, frameRevision + 1).work, work);
        } catch {
          // Its layers are already here, or are gone or locked. Typed text isn't thrown away with them.
          const typed = designWaitingText(operations);
          if (typed.length) {
            keepUnplacedText(frameId, typed, id);
            continue;
          }
        }
        if (!changes) { waitingEdits.drop(id); continue; }
      }
      edit(frameId, operations, undefined, { id, asks: !followsRead });
      continued.add(frameId);
    }
    showUnplacedText();
  }

  function keepUnplacedText(frameId: string, operations: ReturnType<typeof designWaitingText>, id?: string) {
    for (const { nodeId, text } of operations) {
      const key = JSON.stringify([frameId, nodeId]);
      const ids = unplacedText.get(key)?.ids ?? [];
      unplacedText.set(key, { text, ids: id === undefined ? ids : [...ids, id] });
    }
  }

  function showUnplacedText() {
    if (!unplacedText.size) return;
    const offered = [...unplacedText];
    const text = offered.map(([, entry]) => entry.text).join('\n\n');
    input.onStatus(say('plugins.design.ui.textWithoutLayer', 'The layer was deleted or locked, so this text wasn’t saved: “{text}”', { text }), {
      label: say('plugins.design.ui.copy', 'Copy'),
      run: async () => {
        if (stopped() || offered.some(([key, entry]) => unplacedText.get(key) !== entry)) return;
        // A blocked clipboard leaves the text available on this visit and the next.
        const current = pending;
        if (!await copyWaitingText(text)) return;
        for (const [key, entry] of offered) {
          entry.ids.forEach(waitingEdits.drop);
          if (unplacedText.get(key) === entry) unplacedText.delete(key);
        }
        if (current !== pending || stopped()) return;
        if (unplacedText.size) showUnplacedText();
        else input.onStatus('');
      },
    });
  }

  function replay(direction: DesignHistoryDirection, requested?: DesignLayerHistoryEntry | RestoreStep) {
    const entry = layerHistory.peek(direction);
    if (!editable() || !entry || (requested && requested !== entry)) return;
    if ('checkoutRefresh' in entry) {
      if (writes > 0 || !repo) return;
      const { previous } = entry.checkoutRefresh;
      const restored = restoredCheckoutDraft();
      layerHistory.record({ checkoutRefresh: { work, media, previous: repo.draft?.previous } }, { direction, entry });
      repo.draft = previous && { previous, checkoutMedia: restored ? restored.checkoutMedia : media };
      work = entry.checkoutRefresh.work;
      installMedia(entry.checkoutRefresh.media);
      displayBasis = undefined;
      observeLibraries();
      if (restoredCheckoutDraft()) offerSaveRestoredDraft();
      else input.onStatus('');
      render();
      return;
    }
    if ('restore' in entry) {
      return enqueueReopeningMutation(async (refuse, snapshot) => {
        if (layerHistory.peek(direction) !== entry || !editable()) return;
        const refuseNewerChanges = (): undefined => {
          layerHistory.invalidate(found => found === entry);
          const message = say('plugins.design.ui.undoWouldTakeOutNewer', 'This step can no longer be undone, because that would also take out newer changes.');
          refuse(new Error(message));
          input.onStatus(message);
        };
        if (!sameDesignContent(snapshot, entry.restore.work)) return refuseNewerChanges();
        const { bodyVersion } = artifactBasis().revision;
        try {
          const result = await input.executeAction(DESIGN_ACTION_IDS.restore, { ...mutationBasis(), bodyVersion: entry.restore.bodyVersion }, options);
          if (awaitingApproval(result, 'restore', refuse)) return;
          return { result, from: bodyVersion };
        } catch (error) {
          if (!isPluginError(error) || error.code !== 'version_mismatch') throw error;
          // The Action can see a newer save before this editor receives its revision.
          await reopen(undefined, undefined, 'revision-watch');
          return refuseNewerChanges();
        }
      }, ({ result, from }) => {
        if (committed && readRevision(result).bodyVersion === artifactBasis().revision.bodyVersion) {
          layerHistory.record({ restore: { bodyVersion: from, work: committed } }, { direction, entry });
        }
        input.onStatus('');
      });
    }
    if (repo?.failure) {
      const steps = designHistorySteps(entry);
      if (steps.some(step => step.allowLocked)) {
        input.onStatus(say('plugins.design.ui.refreshTheCheckoutBeforeChanging', 'Refresh the checkout before changing a lock.'));
        return;
      }
      try {
        let draftWork = work;
        const inverse: DesignLayerHistoryEntry[] = [];
        for (const step of steps) {
          const frame = draftWork.frames[step.frameId];
          if (!frame) return;
          const next = editLinkedDesignLayers(draftWork, repoTokenModes, step.frameId, step.inverse, frame.frameRevision + 1);
          draftWork = next.work;
          inverse.unshift({ frameId: step.frameId, inverse: next.inverse });
        }
        const first = inverse[0];
        if (!first) return;
        const edits = steps.flatMap(step => step.inverse);
        fillDraft.retireBulkReadForEdits(edits);
        work = draftWork;
        fillDraft.reconcile(work.parameters, edits);
        observeLibraries();
        recordCheckoutDraftEdit(inverse.length === 1 ? first : { ...first, group: inverse }, { direction, entry });
        render();
      } catch (error) {
        input.onStatus(errorMessage(error, say('plugins.design.ui.couldNotUndoThisDraft', 'Could not undo this draft change.')));
      }
      return;
    }
    if (offlineRetry) {
      const steps = designHistorySteps(entry);
      const step = steps[0];
      if (steps.length === 1 && step && !step.allowLocked) {
        return edit(step.frameId, step.inverse, undefined, undefined, { direction, entry });
      }
    }
    // Resolve queued presses in order, and keep the first attempted step through Retry or reconnect.
    let attempted: DesignLayerHistoryEntry | undefined;
    return enqueueReopeningMutation(async (refuse, snapshot, keepReopen) => {
      const entry = layerHistory.peek(direction);
      if (attempted && (entry !== attempted || !editable())) {
        const message = say('plugins.design.ui.thisDesignVersionIsUnavailable', 'This Design version is unavailable.');
        refuse(new Error(message));
        input.onStatus(message);
        return;
      }
      if (!entry || 'checkoutRefresh' in entry || 'restore' in entry || !editable() || (requested && requested !== entry)) return;
      attempted = entry;
      const steps = designHistorySteps(entry);
      if (steps.length === 1) {
        const step = steps[0]!;
        const frame = snapshot.frames[step.frameId];
        if (!frame) {
          throw new Error(repo ? say('plugins.design.ui.theSelectedFrameIsMissing', 'The selected frame is missing from the checkout.') : say('plugins.design.ui.thisFrameIsNoLongerIn', 'This frame is no longer in the design.'));
        }
        await writeLayers(snapshot, step.frameId, frame.frameRevision, step.inverse, refuse, {
          allowLocked: step.allowLocked, replaying: { direction, entry }, keepReopen,
        });
        return;
      }
      const result = await input.executeAction(DESIGN_ACTION_IDS.edit, {
        ...mutationBasis(), mutationId: globalThis.crypto.randomUUID(),
        edits: steps.map(step => ({ frameId: step.frameId, operations: step.inverse as unknown as JsonValue,
          ...(step.allowLocked ? { allowLocked: true } : {}) })),
      }, options);
      if (awaitingApproval(result, 'edit', refuse)) return;
      return { result, inverse: readLayerHistorySteps(result), entry };
    }, ({ result, inverse, entry }) => {
      if (!inverse.every(step => committed?.frames[step.frameId]?.frameRevision === step.frameRevision)) return;
      const first = inverse[0];
      if (!first) return;
      const opposite = { ...first, group: inverse };
      if (repo && committed) {
        const saved = DesignWorkV1Schema.parse(isRecord(result) ? result.work : undefined);
        if (historyLost(opposite, saved, committed)) return;
      }
      recordSavedLayerHistory(opposite, result, { direction, entry });
    });
  }

  function formatBackgroundRemovalError(error: unknown): string {
    if (isPluginError(error)) {
      switch (error.code) {
        case 'local_inference_unavailable': return say('plugins.design.ui.localInferenceIsUnavailableOn', 'Local inference is unavailable on this Machine.');
        case 'local_inference_license_required': return say('plugins.design.ui.acceptTheModelLicenseIn', 'Accept the model license in Local models before removing backgrounds.');
        case 'local_inference_failed': return say('plugins.design.ui.couldNotRemoveTheImage', 'Could not remove the image background.');
        case 'version_mismatch': return say('plugins.design.ui.thisDesignWorkChangedBefore', 'This Design Work changed before the cutout could be saved. Refresh and try again.');
        case 'forbidden': return say('plugins.design.ui.youDoNotHaveEdit', 'You do not have edit access to this Design Work.');
        default: break;
      }
    }
    return errorMessage(error, say('plugins.design.ui.couldNotRemoveTheImage', 'Could not remove the image background.'));
  }

  function formatBackgroundRemovalProgress(progress: DesignOperationProgressV1): string {
    const label = progress.label ?? say('plugins.design.ui.removingBackground', 'Removing background');
    return progress.kind === 'determinate'
      ? `${label} (${Math.round((progress.current / progress.total) * 100)}%)…`
      : `${label}…`;
  }

  function backgroundRemovalAssetId(frameId: string, nodeId: string) {
    const source = work.frames[frameId]?.layerTree.nodes[nodeId];
    return source?.kind === 'element' ? source.assetId : undefined;
  }

  async function chooseBackgroundRemovalMachine(frameId: string, nodeId: string) {
    const sourceAssetId = backgroundRemovalAssetId(frameId, nodeId);
    try {
      const selected = await input.hostApi?.selectActionInput?.({
        hostAction: { action: 'externalActionTarget', projection: 'machineTarget' },
      }, { signal: input.signal });
      if (!root || input.signal.aborted || selected?.kind !== 'machineTarget') return;
      bgRemovalTarget = { kind: 'machine', machineId: selected.target.machineId };
      await removeBackground(frameId, nodeId, sourceAssetId);
    } catch (error) {
      const presented = isPluginError(error)
        ? await input.presentFailure?.(error, input.signal).catch(() => undefined)
        : undefined;
      if (!root || input.signal.aborted) return;
      bgRemovalState = { frameId, nodeId, busy: false, machineOffline: true,
        error: presented ?? formatBackgroundRemovalError(error) };
      render();
    }
  }

  async function stopBackgroundRemoval() {
    const stop = bgRemovalStop;
    if (!stop || !bgRemovalState?.busy) return;
    try {
      const result = await stop();
      if (!root || input.signal.aborted) return;
      if (awaitingApproval(result, 'background removal cancellation')) return;
      if (isRecord(result) && (result.kind === 'unsupported' || result.kind === 'not_found')) {
        input.onStatus(result.kind === 'unsupported'
          ? say('plugins.design.ui.thisBackgroundRemovalCannotBe', 'This background removal cannot be stopped.')
          : say('plugins.design.ui.thisBackgroundRemovalIsNo', 'This background removal is no longer available to stop.'));
      }
      // Stop admission is not settlement. The original Action owns the result and progress lifetime.
    } catch (error) {
      if (!root || input.signal.aborted) return;
      const presented = isPluginError(error)
        ? await input.presentFailure?.(error, input.signal).catch(() => undefined) : undefined;
      if (root && !input.signal.aborted) input.onStatus(presented ?? formatBackgroundRemovalError(error));
    }
  }

  async function removeBackground(frameId: string, nodeId: string, sourceAssetId: string | undefined) {
    if (!artifact || !editable() || !canWrite() || backgroundRemoval) return;
    backgroundRemoval = runBackgroundRemoval(frameId, nodeId, sourceAssetId);
    try {
      render();
      await backgroundRemoval;
    } finally {
      backgroundRemoval = undefined;
    }
  }

  async function runBackgroundRemoval(frameId: string, nodeId: string, sourceAssetId: string | undefined): Promise<SaveRefusal | undefined> {
    const settlingEdits = activeEditSettlement();
    const controller = new AbortController();
    bgRemovalStop = undefined;
    bgRemovalState = { frameId, nodeId, busy: true, progressLabel: say('plugins.design.ui.removingBackground2', 'Removing background…'), error: null };
    render();
    let disposeOperationWatch: (() => void | Promise<void>) | undefined;
    const runSignal = AbortSignal.any([observationSignal, controller.signal]);
    const showFailure = async (error: unknown) => {
      if (!root || input.signal.aborted || controller.signal.aborted
          || (isPluginError(error) && (error.code === 'plugin_operation_aborted' || error.code === 'cancelled'))) return;
      const presented = isPluginError(error)
        ? await input.presentFailure?.(error, runSignal).catch(() => undefined)
        : undefined;
      if (root && !runSignal.aborted) {
        bgRemovalState = {
          frameId, nodeId, busy: false, progressLabel: null, error: presented ?? formatBackgroundRemovalError(error),
          ...(isPluginError(error) && (error.code === 'machine_offline' || error.code === 'machine_unreachable')
            ? { machineOffline: true } : {}),
        };
      }
    };
    try {
      const queuedRefusal = await settlingEdits;
      if (!root || !artifact || runSignal.aborted) return undefined;
      if (queuedRefusal) {
        bgRemovalState = null;
        render();
        return queuedRefusal;
      }
      // A newer saved revision is usable only if it still has the picture this press selected.
      const savedSource = committed?.frames[frameId]?.layerTree.nodes[nodeId];
      if (savedSource?.kind !== 'element' || savedSource.assetId !== sourceAssetId) {
        throw new PluginError({ code: 'version_mismatch' });
      }
      const requestId = globalThis.crypto.randomUUID();
      if (input.watchBackgroundRemoval) {
        void input.watchBackgroundRemoval(requestId, (progress, stop) => {
          if (!root || runSignal.aborted || !bgRemovalState?.busy) return;
          const stopChanged = Boolean(bgRemovalStop) !== Boolean(stop);
          bgRemovalStop = stop;
          const progressLabel = progress ? formatBackgroundRemovalProgress(progress) : bgRemovalState.progressLabel;
          const transfer = progress?.kind === 'determinate' ? { current: progress.current, total: progress.total } : undefined;
          if (stopChanged || bgRemovalState.progressLabel !== progressLabel || bgRemovalState.transfer?.current !== transfer?.current
              || bgRemovalState.transfer?.total !== transfer?.total) {
            bgRemovalState = { frameId, nodeId, busy: true, progressLabel, ...(transfer ? { transfer } : {}) };
            render();
          }
        }, { signal: runSignal }).then(sub => {
          if (runSignal.aborted) return sub.dispose();
          disposeOperationWatch = () => sub.dispose();
        }).catch(() => {
          // Observation must never delay admission or replace the finite Action's result.
        });
      }
      runSignal.throwIfAborted();
      const result = await input.executeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, {
        ref: { serverId: input.serverId, artifactId: artifact.ref.artifactId },
        expectedRevision: artifact.revision,
        frameId,
        nodeId,
      }, { signal: runSignal, requestId, ...(bgRemovalTarget ? { externalActionTarget: bgRemovalTarget } : {}) });
      if (!root || runSignal.aborted) return undefined;
      const refusal = await enqueue(async (_snapshot, refuse, _retrying, keepReopen) => {
        if (runSignal.aborted || awaitingApproval(result, 'background removal', refuse)) return;
        await adoptLayerWrite(frameId, result, false, undefined, { cutoutNodeId: nodeId, keepReopen });
      });
      if (!root || input.signal.aborted) return refusal;
      if (bgRemovalState?.busy) bgRemovalState = null;
      render();
      return refusal;
    } catch (error) {
      await showFailure(error);
      if (root && !input.signal.aborted) {
        if (bgRemovalState?.busy) bgRemovalState = null;
        render();
      }
      return { cause: error };
    } finally {
      void disposeOperationWatch?.();
      controller.abort();
      bgRemovalStop = undefined;
    }
  }

  async function insertPictureFrames(files: readonly File[], parentId: string) {
    if (!editable()) return;
    const pictures: { mime: string; data: string; label: string; width: number; height: number }[] = [];
    const failedLabels: string[] = [];
    const reportFailures = (rejected = failedLabels) => {
      if (!rejected.length || stopped()) return;
      const message = say('plugins.design.ui.theImageCouldNotBe', 'The image could not be inserted.');
      input.onStatus(rejected.map(label => `${label}: ${message}`).join(' '));
    };
    for (const file of files) {
      if (stopped()) return;
      try {
        const data = encodeBase64(new Uint8Array(await file.arrayBuffer()));
        const image = new Image();
        image.src = `data:${file.type};base64,${data}`;
        await image.decode();
        const { naturalWidth: width, naturalHeight: height } = image;
        if (width && height) pictures.push({ mime: file.type, data, label: file.name, width, height });
        else failedLabels.push(file.name);
      } catch {
        failedLabels.push(file.name);
      }
    }
    if (!pictures.length) {
      reportFailures();
      return;
    }
    await enqueueReopeningMutation(async refuse => {
      const before = artifactBasis().revision.bodyVersion;
      const result = await input.executeAction(DESIGN_ACTION_IDS.frame, { ...mutationBasis(), parentId, fromPictures: pictures }, options);
      if (awaitingApproval(result, 'frame', refuse)) {
        await reopen(undefined, undefined, 'own-write');
        return;
      }
      if (!isRecord(result) || !Array.isArray(result.frameIds)) return;
      const rejected = [...failedLabels, ...(Array.isArray(result.failedLabels)
        ? result.failedLabels.filter((label): label is string => typeof label === 'string') : [])];
      if (!result.frameIds.length) {
        reportFailures(rejected);
        return;
      }
      return { result, before, rejected };
    }, ({ result, before, rejected }) => {
      if (committed && readRevision(result).bodyVersion === artifactBasis().revision.bodyVersion) {
        layerHistory.record({ restore: { bodyVersion: before, work: committed } });
      }
      reportFailures(rejected);
    });
  }

  async function insertImage(
    file: File,
    target?: DesignLayerInsertTarget,
    onReopened?: () => void,
  ): Promise<DesignImageInsertResult> {
    if (!editable()) return;
    try {
      const mime = DESIGN_IMAGE_MIME_TYPES.find(type => type === file.type);
      if (!mime) throw new Error(say('plugins.design.ui.chooseAPngJpegWebp', 'Choose a PNG, JPEG, WebP, GIF, or SVG image.'));
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!root || input.signal.aborted) return;
      return await insertMediaSourceItem({ mime, bytes, label: file.name, svgMode: 'editable' }, target, { originalFile: file, onReopened });
    } catch (error) {
      const message = await refusalText(error, say('plugins.design.ui.theImageCouldNotBe', 'The image could not be inserted.'));
      if (root && !input.signal.aborted) throw new Error(message, { cause: error });
    }
  }

  /**
   * Place local files, media-source items and Store assets through one Work edit. A refusal before the save is thrown
   * in words: the Insert panel shows it, and a paste or a drop hands it to the Studio's status.
   */
  async function insertMediaSourceItem(
    item: DesignMediaSourceIntakeItem,
    target?: DesignLayerInsertTarget,
    { originalFile, workAssetId, onReopened }: { originalFile?: File; workAssetId?: string; onReopened?: () => void } = {},
  ): Promise<DesignImageInsertResult> {
    try {
      const isSvg = item.mime === 'image/svg+xml';
      const checkoutSvg = repo && isSvg && !target?.replace ? workAssetId : undefined;
      // Preserve the indexed image for review, or when replacing a single image.
      const review = prepareDesignMediaImport(isSvg && (checkoutSvg || target?.replace)
        ? { ...item, svgMode: 'keep-original' } : item);
      if (checkoutSvg || review.issues.length) {
        return { review: { ...review, originalFile, ...(checkoutSvg ? { workAssetId: checkoutSvg } : {}),
          ...(item.credit || item.rights ? { metadata: { author: item.credit ?? undefined, licence: item.rights } } : {}),
        } };
      }
      const pickedFile = originalFile && repo && input.hostApi?.version?.().actionFileUploads ? originalFile : undefined;
      return await insertPreparedMedia([{ prepared: review.prepared, pickedFile }], target, { workAssetId, onReopened });
    } catch (error) {
      const fallback = originalFile && item.mime === 'image/svg+xml' && !target?.replace
        ? say('plugins.design.ui.theImageCouldNotBe', 'The image could not be inserted.')
        : say('plugins.design.ui.theAssetCouldNotBe', 'The asset could not be inserted.');
      const message = await refusalText(error, fallback);
      if (root && !input.signal.aborted) throw new Error(message, { cause: error });
    }
  }

  async function insertLocalAssets(
    items: readonly Readonly<{ prepared: PreparedMediaGroup['prepared']; originalFile?: File; workAssetId?: string }>[],
    target: DesignLayerInsertTarget,
    onPlaced: () => void,
    keepRetry: (retry: () => Promise<void>) => void,
  ): Promise<readonly string[] | undefined> {
    const groups: PreparedMediaGroup[] = [];
    const canStageFile = repo && input.hostApi?.version?.().actionFileUploads;
    const workAssetId = items.length === 1 ? items[0]?.workAssetId : undefined;
    let offset = 0;
    while (offset < items.length) {
      const { prepared, originalFile } = items[offset++]!;
      const additionalLayers: DesignLayerTreeV1[] = [];
      if (!target.replace) {
        // Following editable SVGs need no additional upload. Stop at the next binary item.
        for (let next = items[offset]?.prepared; next && !next.asset; next = items[offset]?.prepared) {
          additionalLayers.push(next.layerTree);
          offset++;
        }
      }
      const pickedFile = canStageFile && prepared.asset && prepared.asset.assetId !== workAssetId
        ? originalFile ?? new File([new Uint8Array(prepared.asset.bytes)], 'imported-image', { type: prepared.asset.mime })
        : undefined;
      groups.push({ prepared, pickedFile, additionalLayers });
    }
    return insertPreparedMedia(groups, target, { workAssetId, onPlaced, keepRetry });
  }

  type PreparedMediaGroup = Readonly<{
    prepared: ReturnType<typeof prepareDesignMediaImport>['prepared'];
    pickedFile?: File | undefined;
    additionalLayers?: readonly DesignLayerTreeV1[];
  }>;

  function checkoutAssetHash(assetId: string) {
    if (!repo) return;
    const file = repo.basis.assetFiles?.[assetId];
    return file ? repo.basis.files[file] : undefined;
  }

  function replaceBasis(frameId: string, layerId: string, snapshot = work): DesignLayerInsertTarget['replaceBasis'] {
    const layer = snapshot.frames[frameId]?.layerTree.nodes[layerId];
    if (layer?.kind !== 'element') return;
    // Home asset IDs already identify the bytes. Checkout files also carry their own observation.
    if (!repo) return { layer, assetHash: undefined };
    const assetId = layer.assetId;
    const hash = assetId ? checkoutAssetHash(assetId) : undefined;
    const savedLayer = committed?.frames[frameId]?.layerTree.nodes[layerId];
    // A pending replacement can precede the checkout receipt that records its file hash.
    const pendingAsset = hash === undefined && assetId
      && (savedLayer?.kind !== 'element' || savedLayer.assetId !== assetId) && media?.assets.get(assetId);
    return { layer, assetHash: pendingAsset ? computeSha256HexDigest(pendingAsset.bytes) : hash };
  }

  function matchesReplace(shown: NonNullable<DesignLayerInsertTarget['replaceBasis']>,
    current: DesignLayerInsertTarget['replaceBasis'], replaceMedia = false) {
    return current && current.layer.tag === shown.layer.tag && current.layer.namespace === shown.layer.namespace
      && (replaceMedia || (current.layer.assetId === shown.layer.assetId && current.assetHash === shown.assetHash
        && DESIGN_MEDIA_CREDIT_ATTRIBUTES.every(name => current.layer.attributes[name] === shown.layer.attributes[name])));
  }

  async function insertPreparedMedia(
    groups: readonly PreparedMediaGroup[],
    target?: DesignLayerInsertTarget,
    { workAssetId, onPlaced, keepRetry, onReopened }: {
      workAssetId?: string | undefined;
      onPlaced?: () => void;
      keepRetry?: (retry: () => Promise<void>) => void;
      onReopened?: () => void;
    } = {},
  ): Promise<readonly string[] | undefined> {
    if (!editable() || groups.length === 0) return;
    const frameId = target?.frameId ?? Object.keys(work.frames)[0];
    if (!frameId) {
      input.onStatus(say('plugins.design.ui.openAFrameToInsert', 'Open a frame to insert an image.'));
      return;
    }
    let frameBasis = work.frames[frameId];
    const inserted: string[] = [];
    let offset = 0;
    const recordPlaced = (ids: readonly string[], snapshot: DesignWorkV1) => {
      inserted.push(...ids);
      offset++;
      frameBasis = snapshot.frames[frameId];
    };

    const replace = target?.replace;
    const original = target?.replaceBasis;
    const group = groups[0]!;
    const previewFrame = work.frames[frameId];
    const preview = repo && replace && original && previewFrame && groups.length === 1 && !restoredCheckoutDraft()
      && matchesReplace(original, replaceBasis(frameId, replace))
      ? foldLayerWrite(frameId, { snapshot: work, ...placement(group, previewFrame), asset: group.prepared.asset,
        expectedFrameRevision: previewFrame.frameRevision }, previewFrame.frameRevision + 1)
      : undefined;

    // Both Retry controls resume this write at the first unacknowledged group.
    const write: SaveWrite = async (snapshot, refuse, retrying, keepReopen) => {
      try {
        while (offset < groups.length && editable() && !stopped()) {
          const ids = await placeGroup(frameId, groups[offset]!, snapshot, refuse, retrying === 'replace-frame', (ids, read) => {
            keepReopen(async retryRefuse => {
              await read(retryRefuse);
              write.reopenSaved = undefined;
              if (stopped()) return;
              const latest = committed ?? snapshot;
              recordPlaced(ids, latest);
              await write(latest, retryRefuse, undefined, keepReopen);
              // The remaining drop queues its own writes behind this one.
              if (offset === groups.length) void onReopened?.();
            });
          });
          write.reopenSaved = undefined;
          if (!ids?.length) return;
          snapshot = committed ?? snapshot;
          recordPlaced(ids, snapshot);
        }
      } catch (error) {
        if (repo && !preview && !stopped()) {
          // The visible draft has none of this placement yet, including any groups already saved.
          for (const group of groups) {
            const frame = work.frames[frameId];
            if (!frame) break;
            const { operations } = placement(group, frame);
            try {
              work = foldLayerWrite(frameId, { snapshot: work, operations, asset: group.prepared.asset,
                expectedFrameRevision: frame.frameRevision }, frame.frameRevision + 1);
            } catch {
              // An edit that cannot apply locally still reports the original save failure.
            }
          }
        }
        throw error;
      }
      if (offset === groups.length) onPlaced?.();
    };
    const saved = enqueue(write);
    if (preview) {
      work = preview;
      render();
    }
    await saved;
    if (offset === groups.length) return inserted;
    if (inserted.length) keepRetry?.(async () => {
      const failure = await pending;
      if (offset === groups.length || stopped()) return;
      if (failure?.retry?.writes.some(job => job.write === write)) await retrySave(failure.retry);
      else await enqueue(write);
    });
    if (onPlaced) throw new Error(inserted.length
      ? say('plugins.design.ui.layersWereImportedBeforeThe', '{count} layers were imported before the next asset could be placed.', { count: inserted.length })
      : say('plugins.design.ui.theAssetsCouldNotBePlaced', 'The assets could not be placed in this design.'));
    return undefined;

    function placement({ prepared: { asset, layerTree }, additionalLayers = [] }: PreparedMediaGroup,
      frame: DesignWorkV1['frames'][string]) {
      const replace = target?.replace;
      const [placedId] = layerTree.roots;
      const placedLayer = placedId === undefined ? undefined : layerTree.nodes[placedId];
      const at = target?.at;
      const layers = [at && placedLayer?.kind === 'element' ? { ...layerTree, nodes: { ...layerTree.nodes, [placedId!]: { ...placedLayer,
        styles: { ...placedLayer.styles, position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px` } } } } : layerTree, ...additionalLayers];
      const operations: DesignLayerEditV1[] = replace && asset
        ? [{ op: 'set_asset', nodeId: replace, assetId: asset.assetId }]
        : layers.map(layerTree => ({ op: 'insert_layers', parentId: target?.parentId ?? null, layerTree }));
      if (replace) {
        const previous = frame.layerTree.nodes[replace];
        const next = layerTree.nodes[layerTree.roots[0]!];
        const attributes = previous?.kind === 'element' && next?.kind === 'element' ? Object.fromEntries(DESIGN_MEDIA_CREDIT_ATTRIBUTES
          .filter(name => previous.attributes[name] !== next.attributes[name])
          .map(name => [name, next.attributes[name] ?? null] as const)) : {};
        if (Object.keys(attributes).length) operations.push({ op: 'set_attributes', nodeId: replace, attributes });
      }
      return { operations, ids: replace ? [replace] : layers.flatMap(tree => tree.roots) };
    }

    async function placeGroup(frameId: string, group: PreparedMediaGroup, snapshot: DesignWorkV1, refuse: RefuseSave, replaceFrame: boolean,
      keepGroupReopen: (ids: readonly string[], read: ReopenSaved) => void) {
      const frame = snapshot.frames[frameId];
      if (replace && original) {
        const current = replaceBasis(frameId, replace, snapshot);
        if (!matchesReplace(original, current, !repo && replaceFrame)) {
          const canReplaceMedia = !repo && frame && matchesReplace(original, current, true);
          throw new PluginError({
            code: 'version_mismatch',
            ...(canReplaceMedia ? { details: { frameRevision: frame.frameRevision } } : {}),
          });
        }
      }
      if (!frame) throw new Error(say('plugins.design.ui.theSelectedFrameIsMissing2', 'The selected frame is missing.'));
      const { prepared: { asset }, pickedFile } = group;
      const { operations, ids } = placement(group, frame);
      // Bytes in the pending preview do not establish which bytes are on disk.
      const alreadyOpened = asset && snapshot.assets.includes(asset.assetId) && (!repo || checkoutAssetHash(asset.assetId) !== undefined);
      const suppliedAsset = alreadyOpened ? undefined : asset;
      const existingCheckoutAsset = repo && suppliedAsset && suppliedAsset.assetId === workAssetId && snapshot.assets.includes(workAssetId);
      const expectedFrameRevision = repo || replaceFrame || (replace && original)
        ? frame.frameRevision : frameBasis?.frameRevision ?? frame.frameRevision;
      let acknowledged = false;
      const write: LayerWriteOptions = {
        asset: suppliedAsset,
        onSaved: () => advanceWaitingFrame(frameId, frameBasis),
        keepReopen: read => {
          acknowledged = true;
          keepGroupReopen(ids, read);
        },
        ...(existingCheckoutAsset ? { existingCheckoutAsset: true } : {}),
        ...(suppliedAsset && pickedFile ? { pickedFile } : {}),
      };
      if (await writeLayers(snapshot, frameId, expectedFrameRevision, operations, refuse, write) || acknowledged) return ids;
    }
  }

  render();
  const builtRef = artifact?.ref ?? builtHistory?.ref;
  if (builtRef && !input.frozenPreview && input.chrome !== 'details') startBuiltSource(builtRef);
  function startBuiltSource(builtRef: CanvasNodeRefV1['ref']) {
    const builtHost = input.hostApi;
    const buildHistory = { hostRead: 'artifact.get', input: { artifactId: builtRef.artifactId, includeDesignBuilds: true } } as const;
    const watchBuildHistory = builtHost?.watchResource && builtHost.readResource ? builtHost : undefined;
    const interactive = !input.readOnly || input.repoHistoryOnly;
    const canFindFirstBuild = !input.sessionId && canEdit && interactive;
    const answered = canEdit && interactive ? artifact : undefined;
    // Whoever can open a Design may comment on it; the Home decides who may resolve a comment.
    const commentable = interactive && 'artifactId' in opened ? artifact : undefined;
    const source = builtSource = createDesignBuiltSource({
      initialNumber: input.editorOptions?.initialBuilt,
      actions: designBuiltActions(input.executeAction, builtRef, {
        mayDelete: input.mayDeleteBuilt === true, mayAnswer: answered !== undefined,
        ...(watchBuildHistory ? { async readList(signal) {
          const { bytes } = await watchBuildHistory.readResource!(buildHistory, { signal });
          return JSON.parse(new TextDecoder().decode(bytes));
        } } : {}),
        ...(answered && canWrite() ? { ask: askBuilder } : {}),
        ...(commentable ? { comment: { revision: () => commentable.revision, posted: readChangedDiscussions },
          async clear(id, cleared) {
            const discussion = discussions.get(id);
            if (!discussion) return;
            if (cleared) await resolveThread(id);
            else await restoreDiscussion(id, discussion);
          },
        } : {}),
      }), work: () => work, designVersion: () => artifact?.revision.bodyVersion, threads: () => [...discussions.values()].flatMap(discussion => {
        const { build, first, resolved, capabilities } = discussion;
        if (!build) return [];
        const text = discussion.messages.get(first.id)?.comment?.text ?? '';
        return [{ id: first.discussionId, number: build.number, viewId: build.viewId,
          side: build.picture === 'reference' ? 'design' : 'built', strokes: build.strokes, text,
          mine: Boolean(input.selfAccountId) && first.authorAccountId === input.selfAccountId,
          cleared: resolved, canClear: resolved ? capabilities.restore : capabilities.archive }];
      }),
      ...(answered && canWrite() ? {
        // A repository Design is changed on its own page, where the button leads.
        ...(builtHost ? { changeDesign: input.repoHistoryOnly ? async () => {} : changeDesignAsBuilt } : {}),
        async pin(frameId) {
          const saved = await savedWork({ leaveRetryVisible: true });
          const frame = saved?.work.frames[frameId];
          return saved?.artifact && frame ? { ref: saved.artifact.ref, revision: saved.artifact.revision, frameId, frameRevision: frame.frameRevision } : undefined;
        },
      } : {}),
      accountId: input.selfAccountId ?? undefined, signal: observationSignal, onChange: () => render(),
      ...(builtHost?.readSession && builtHost.watchSession ? { session: {
        ...(canFindFirstBuild ? { async findFirstBuild(signal: AbortSignal) {
          if (!canEdit) return;
          const result = SideChatListResultSchema.parse(await input.executeAction(SIDE_CHAT_ACTION_IDS.list, {
            serverId: builtRef.serverId, record: designBuildRecord(builtRef.artifactId),
          }, { signal }));
          return result.status === 'ready' && 'sessions' in result ? result.sessions[0]?.sessionId : undefined;
        } } : {}),
        async read(id, signal) {
          const session = await builtHost.readSession!(id, { includeActivity: false, signal });
          return session && { working: session.workStatus.bucket === 'working', ...(session.agent ? { agent: session.agent.displayName } : {}) };
        },
        // One that can't be followed any more is read again with the next build.
        watch(id, changed) { void builtHost.watchSession!(id, changed, { includeActivity: false, signal: observationSignal }).catch(() => {}); },
        open(id) {
          void builtHost.openSideChat({ kind: 'existing', serverId: builtRef.serverId, sessionId: id, record: null }, { signal: observationSignal })
            .catch(error => presentActionFailure(error, say('plugins.design.ui.couldNotOpenSideChat', 'Could not open Side Chat.')));
        },
      } } : {}),
    });
    // A docked Composer can leave the page active. Recheck when focus returns to this window.
    if (canFindFirstBuild && builtHost?.readSession && builtHost.watchSession) {
      listenOnEditorWindow('focus', () => { void source.findFirstBuild(); });
    }
    const refreshBuilt = () => { void source.refresh().catch(() => {}); };
    if (watchBuildHistory) {
      // The admitted watch reads its baseline and keeps it available for our read.
      void watchBuildHistory.watchResource!(buildHistory, event => {
        if (event.kind === 'invalidated') refreshBuilt();
      }, { signal: observationSignal }).then(refreshBuilt, () => {});
    } else refreshBuilt();
    return source;
  }
  if (input.initialLayerLock) {
    const { frameId, layerId, lock } = input.initialLayerLock;
    edit(frameId, designLockEdits([layerId], lock), lock === null ? { allowLocked: true } : undefined);
  }
  void input.initialBreakpointProjection?.then(projection => {
    if (!root || input.signal.aborted || work.breakpoints !== input.opened.work.breakpoints || breakpointProjection) return;
    breakpointProjection = projection;
    displayBasis = undefined;
    render();
  }, () => {
    // The Work page presents the typed breakpoint failure without dropping the canvas.
  });
  observeLibraries();
  if (editable()) void waitingEdits.restore().then(edits => {
    if (stopped() || !editable()) return;
    if (edits === null) input.onStatus(say('plugins.design.ui.keptEditsUnreadable', 'Edits kept on this device couldn’t be read. Reopen this design to try again.'));
    else if (edits?.length) restoreWaitingEdits(edits);
  });
  // The Share window belongs to the host and doesn't say what it changed.
  if (photosOpen) {
    const readAlbumPeople = async () => {
      if (!artifact || !editable()) return;
      const roster = ArtifactAccessActionOutputSchemasV1['artifact.access.grants.list'].safeParse(
        await input.executeAction('artifact.access.grants.list', { artifactId: artifact.ref.artifactId }, { signal: observationSignal })).data;
      if (!roster || roster.access !== 'owner' || stopped()) return;
      albumPeople = roster.grants.flatMap(({ principal, display }) => {
        const name = display.name ?? display.username;
        return principal.kind === 'account' && name ? [{ id: principal.accountId, name }] : [];
      });
      render();
    };
    const readAfterShare = () => {
      if (!photosOpen || !sharePressed) return;
      sharePressed = false;
      openLinkReview();
      void readAlbumPeople().catch(() => undefined);
    };
    listenOnEditorWindow('focus', readAfterShare);
    // Closing a question the window asked leaves the focus with the host; the pointer comes back all the same.
    listenOnEditorWindow('pointerover', event => { if (event.relatedTarget === null) readAfterShare(); });
    if (editable()) void readAlbumPeople().catch(() => undefined);
    // Only the person reads this one, so somebody without a name is shown the username they sign in with.
    if (canAnswerAlbum()) void readOwnProfile().then(({ name, username }) => {
      if (!(name || username) || stopped()) return;
      albumReader = name || username;
      render();
    }).catch(() => undefined);
  }
  const unsubscribeAppearance = input.appearanceSource?.subscribe(() => {
    if (root && !input.signal.aborted) render();
  });
  if (!input.frozenPreview && !input.readOnly && input.hostApi?.watchCurrentUiAction) {
    void input.hostApi.watchCurrentUiAction(receiveMountedAction, { signal: observationSignal }).then(subscription => {
      if (observationSignal.aborted) { subscription.dispose(); return; }
      actionResults = subscription;
      render();
    }).catch(() => undefined);
  }
  if (artifact && !input.readOnly && !input.frozenPreview) {
    listenOnEditorWindow('online', retryWhenReachable);
  }
  if (artifact && !input.frozenPreview && (!input.retainSavedRevision || input.refinement) && input.watchRevision) {
    const follow = (revision?: ArtifactRevisionV1): void => {
      const behind = () => !observationSignal.aborted && (!revision || revisionAhead(revision, artifact.revision));
      // This editor's own save reports its revision first.
      void pending.then(failure => {
        if (!behind()) return;
        if (offlineRetry) return retryWhenReachable();
        if (!input.retainSavedRevision) {
          void enqueue(async () => {
            if (!behind()) return;
            const wasEditable = canEdit;
            await reopen(undefined, undefined, 'revision-watch');
            if (unreadChange) {
              unreadChange = false;
              input.onStatus('');
            }
            if (!wasEditable && canEdit && failure?.retry) showSaveRetry(failure.retry);
          }, false, async error => {
            // A save that still waits for its own Retry reads the newer version with it.
            if (failure?.retry) return;
            const message = await failureText(error, say('plugins.design.ui.theWorkCouldNotBe', 'The design could not be reopened.'), input.presentFailure, input.signal);
            if (!behind() || stopped()) return;
            unreadChange = true;
            input.onStatus(message, { label: say('plugins.design.ui.retry', 'Retry'), run: async () => follow(revision) });
          }, { retainRetry: true });
          return;
        }
        // Refine keeps its chosen drawing and compares proposals with the Home's current revision.
        if (!revision || observedRevision && !revisionAhead(revision, observedRevision)) return;
        observedRevision = revision;
        for (const discussion of discussions.values()) projectDiscussion(discussion);
        render();
      });
    };
    let unreadChange = false;
    void input.watchRevision(artifact.ref.artifactId, follow, { signal: observationSignal }).catch(() => undefined);
  }
  if (!input.frozenPreview && (artifact || linkReviewDemand.openLinkReview) && input.watchDiscussions) {
    void input.watchDiscussions(artifact?.ref.artifactId, () => {
      if (artifact) discussionChanges += 1;
      void readChangedDiscussions();
    }, { signal: observationSignal }).catch(() => undefined);
  }
  const initialDiscussionRead = artifact && !input.frozenPreview ? loadDiscussions(input.initialDiscussions) : undefined;
  void initialDiscussionRead?.then(async () => {
    if (observationSignal.aborted) return;
    if (input.initialProposalResult !== undefined) {
      try {
        initialProposal = applyProposalResult(input.initialProposalResult);
        const discussion = initialProposal && discussions.get(initialProposal.discussion.discussionId);
        if (discussion) reportInitialProposalDisposition(discussion);
        if (initialProposal) listenOnEditorWindow('focus', refreshInitialProposal);
        render();
      } catch (error) {
        input.onStatus(errorMessage(error, say('plugins.design.ui.theDesignProposalCouldNot', 'The Design proposal could not be opened.')));
      }
    }
    if (input.initialProposalRef) {
      try {
        await openInitialProposal(input.initialProposalRef);
      } catch (error) {
        if (!observationSignal.aborted) input.onStatus(errorMessage(error, say('plugins.design.ui.theDesignProposalCouldNot', 'The Design proposal could not be opened.')));
      }
    }
  });
  const initialRefinementSelection = input.editorOptions?.initialSelection;
  const refinementHost = input.hostApi;
  if (artifact && !input.frozenPreview && input.startRefinement && initialRefinementSelection && refinementHost && !observationSignal.aborted) void (async () => {
    try {
      const continueFrom = (target: CanvasNodeRefV1, ref: ProposalMessageRef | undefined) => {
        if (!ref || continuation) return;
        continuation = { ref, target };
        render();
      };
      if (typeof input.startRefinement === 'object') {
        const note = input.startRefinement;
        const target = nodeRef(note);
        continueFrom(target, note.parentMessageRef);
        await openRefinementDraft(note.text, target, note.parentMessageRef);
        return;
      }
      await initialDiscussionRead;
      if (observationSignal.aborted) return;
      const target = nodeRef({ frameId: initialRefinementSelection.frameId, nodeId: initialRefinementSelection.layerId });
      const proposal = projected?.proposals.find(item => item.target.frameId === target.frameId && item.producerSessionId);
      continueFrom(target, proposal?.ref);
      const producer = proposal?.producerSessionId
        ? { serverId: proposal.ref.discussion.serverId, sessionId: proposal.producerSessionId }
        : undefined;
      if (producer && await openRefinementSession(refinementHost, producer, target, proposal?.ref, { fallbackOnUnavailable: true })) return;
      if (observationSignal.aborted) return;
      const session = await existingRefinementSession(producer);
      if (observationSignal.aborted) return;
      if (session) await openRefinementSession(refinementHost, session, target, proposal?.ref);
      else await openRefinementDraft('Help me refine this Design.', target, proposal?.ref);
    } catch (error) {
      if (!observationSignal.aborted) await presentActionFailure(error, say('plugins.design.ui.couldNotOpenSideChat', 'Could not open Side Chat.'));
    }
  })();
  const stopReturn = input.watchReturn?.(() => {
    // The files stay as shown when this read fails; saving or Refresh then names the reason.
    if (repo) void followCheckout().catch(() => undefined);
    void builtSource?.findFirstBuild();
  });
  return () => {
    stopReturn?.();
    unsubscribeAppearance?.();
    observationLifetime.abort();
    actionResults?.dispose();
    disposePresence?.();
    disposePresence = null;
    input.mountedRender?.retire();
    root?.unmount();
    root = null;
    resolveAsset.clear();
  };
}

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
