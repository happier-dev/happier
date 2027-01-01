// Host-only: how a full widget group stacks on a phone (not part of the governed public plugin API).
// Exported before the public barrel so its leaf module evaluates first: host modules reached through the
// public barrel's import cycle read this binding during evaluation (Systemic 2026-11-10 16:42Z).
export { orderWidgetGroupCellsForStack } from './layout/widgetGroupLayout.js';
export { resolveHappierWorkflowMapNodePresentation } from './work/workflowMapPresentation.js';
export { HappierThemeSurfaceScope, useHappierThemeSurfaceOverridesEnabled, useThemeSurfaceBinder, useThemeSurfaceBinding, useThemeSurfaceInspectionBinding, resolveThemeSurfaceState, resolveThemeSurfaceAddress, type ThemeSurfaceStateFacts } from './themeSurfaceBinding.js';
export { resolveHappierThemeSurfaceStyle } from './themeSurface.js';
// Host-only active semantic inspection; no portable registry or plugin ABI changes.
export { beginThemeSurfaceInspection, createThemeSurfaceInspectionBinding } from './themeSurfaceInspection.js';
// Host-only: panes and overlays can enter the first control without collecting every eligible target.
export { findFirstWebFocusableElement } from './interaction/webFocusableElements.js';
// Host-only: the one "is the person typing here" decision, shared by the app keyboard owners.
export { deferEscapeToHappierTextField, isHappierTextEntryTarget, readHappierTextEntryKind } from './interaction/textEntryTarget.js';
// Host-only: `/` reaches a page's standing-open search through the lists' own key owner.
export { SEARCH_FOCUS_KEY, useCollectionShortcut } from '../components/collectionShortcut.js';
// Host-only: whether the enclosing field is read-only, for host controls drawn inside a HappierField (R4-2).
export { HAPPIER_READ_ONLY_WEB_CURSOR_STYLE, useHappierFieldReadOnly } from './form/fieldReadOnly.js';
// Host-only: the tray that shares its room between approval cards scrolls to a focused field by the cards' own rule,
// and a field the person opens inside a card asks that card to show it.
export { resolveHappierFactsRevealOffset, useHappierApprovalFactsReveal } from './interaction/approvalFactsReveal.js';
// Host-only: one node drawn by one owner and shown in another subtree (Collection's toolbar lends, Deploy an app's
// Where row).
export { createHappierNodeOutlet, HappierNodeOutletView, type HappierNodeOutlet } from './layout/nodeOutlet.js';
// Host-only: fixed-height host rows grow by the same factor as the collection row's own lines.
export { resolveHappierIconBesideLabelPx, resolveHappierRowTextGrowth, useHappierHostFontScale } from './text/hostFontScale.js';
// Host-only: core list rows draw their tree guides with the map's stroke, ink and corner.
export { resolveHappierTreeConnector } from './collection/treeConnector.js';
export * from './index.public.js';
// Host-only: Home's Today, the day so far and what is still scheduled.
export {
  UsageDayHorizon, UsageLaterHorizon, usageDayHorizonCapacity, usageLaterHorizonCapacity, type UsageDayHorizonRow, type UsageDayHours,
} from './usage/charts/UsageDayHorizon.js';
// Host-only: the Work view's Agent → Project → outcome bands, drawn from the Project ledger's own sums.
export { UsageWorkFlow, type UsageWorkFlowLabels } from './usage/charts/UsageWorkFlow.js';
export type { UsageWorkFlowCell, UsageWorkFlowEntry, UsageWorkFlowModel } from './usage/charts/usageWorkFlowLayout.js';
// Host-only: the Work view's one merged pull request from its first Session on.
export { UsageSessionToMerge, type UsageSessionToMergeLabels, type UsageSessionToMergeModel } from './usage/charts/UsageSessionToMerge.js';
// Host-only: the one Store listing card the Publish preview and a creator's "Published in Store" draw.
export { HappierStoreListingCard, type HappierStoreListingCardProps } from './capabilities/StoreListingCard.js';
export {
  WorkflowWaitCard, WorkflowWaitSummary, projectWorkflowWaitV1, type WorkflowWaitCardProps,
  type WorkflowWaitSummaryProps, type WorkflowWaitPresentation,
} from '../components/WorkflowWaitCard.js';
// Host-only: the composer strip keeps a dismissible status item's floor when it sets the item's shrink priority.
export { HAPPIER_COMPOSER_STATUS_DISMISSIBLE_MIN_WIDTH } from './status/ComposerStatusBadge.js';
export { HAPPIER_SERIES_ANNOTATION_GAP_PX, HappierSeriesTrailingReadingContext } from './data/StackedSeriesChart.js';
// Host-only report rasterization shares the declarative chart geometry rather than reimplementing it on the server.
export { resolveHappierSeriesGeometry, buildHappierSeriesPath, createHappierPeriodReading, createHappierSeriesCategoryPoint } from './data/dataModel.js';
// Host-only: a first read holds a grid's room from the same geometry the grid draws with.
export { resolveHappierDataGridContentHeightPx, resolveHappierDataGridGeometry, type HappierDataGridGeometry } from './data/gridGeometry.js';
export { HappierDataValuesMenuContext, HappierDataValuesToggle, type HappierDataValuesMenuEntry } from './data/ValuesToggle.js';
// Host-only: core's type scale draws the compact title and its inline control in the same text flow.
export { HappierPageHeaderInlineTitleContext } from './layout/PageHeader.js';
// Host-only: the person's choice of page section surface; plugin sections read it through `ItemGroup`.
export { HappierPageSectionDefaultSurfaceContext } from './layout/PageSection.js';
// Host-only: a host surface that stands its controls at one height of its own (a signed-out step) scopes its field boxes to it.
export { HappierFieldBoxHeightScope, useHappierFieldBoxScopeHeight } from './form/FieldBox.js';
// Host-only: the host's windowed list draws a flow's choice rows with this face and owns the choosing itself.
export { HappierChoiceRowBody } from './form/RadioChoiceList.js';
// Host-only: a host identity mark (a plugin's brand) fills a tile's title-sized mark slot instead of overhanging it.
export { HappierSelectionTileMarkSizeContext } from './form/SelectionTiles.js';
// Host-only: which text edge a section's plain action stands on (`start` once it drops beneath the section's text), so a
// host action row can order its controls for that edge from the header's own measured decision.
export { HappierTextActionEdgeContext } from './interaction/textActionEdge.js';
// Host-only: the resting view a passive phone viewer of a Browser or Computer stream gets (the picture fills its pane).
export { fillViewTransform } from './media/gestureMapping.js';
// Host-only: the page count line a core main screen's head draws under its band; plugins reach the same owner
// through `PageHeader`'s `count` (one drawing, one formatting rule).
export { formatHappierPageCount, HappierPageCountLine, type HappierPageCountLineTextRender, type HappierPageCountPart, type HappierPageCountTone } from './layout/PageCountLine.js';
// Host-only: the one rule between list and column rows, for core rows (column rows, Sessions) that draw it themselves;
// plugin rows draw it through `List.Item`.
export {
  HappierListRowFollowedContext,
  HappierListRowPrecedesSelectedContext,
  HappierListRowRule,
  resolveHappierCollectionRowTextStartPx,
  resolveHappierListRowRuleShown,
} from './collection/CollectionList.js';
// Host-only: one scroll per navigation column. The shell offers its destination rows above a column's title, and a
// column list offers its head to the virtualizer that scrolls its rows; each is drawn once, by whoever claims it.
export {
  HAPPIER_COLUMN_HEAD_LIST_HEADER_STYLE,
  HappierColumnLeadContext,
  HappierColumnScrollHeadContext,
  renderHappierColumnHeadListHeader,
  useHappierColumnOfferClaims,
  useHappierColumnScrollHead,
  type HappierColumnOffer,
  type HappierColumnScrollHeadParts,
} from './collection/columnScrollHead.js';
// Host-only: the one search-behind-a-magnifier rule a core main screen's head shares with a plugin collection page.
export {
  CollectionFoldedSearchContext,
  useHappierSearchDisclosure,
  type HappierSearchDisclosure,
} from './collection/searchDisclosure.js';
// Host-only: how a shrink-wrapping container (a popover, a capture window) places a sized state.
export { HappierSurfaceStateFit } from './state/InfoState.js';
// Host-only: custom controls such as the Bots rail share the discrete press feedback of plugin buttons.
export { happierDiscretePressStyle } from './interaction/pressFeedback.js';
// Host-only: the hover fill's timing (in at once, out over `hoverMs`) for core rows drawn on React Native's own
// Pressable.
export { HAPPIER_PAINT_FADE_DURATION_CSS, happierHoverPaintTransitionStyle } from './interaction/pressFeedback.js';
// Host-only: an icon button's unpainted press frame, shared per disabled state (core IconButton's press host).
export { resolveHappierIconButtonFrame } from './interaction/iconButtonChrome.js';
// Host-only: a custom navigator can use the same named panel semantics as Tabs.
export { resolveHappierTabPanelAccessibility } from './navigation/Tabs.js';
// Host-only: a tab bar shows the pressed tab before its owner builds the new surface (P03-TAB-SWITCH). Core bars and
// the public Tabs draw through it; not part of the governed public plugin API.
export { useHappierTabSelection } from './navigation/tabSelection.js';
// Host-only: a body presented away from its shell (a retained popover or dialog body) reads the shell's material plane.
export { HappierMaterialPlaneTransfer, useContainingHappierMaterialPlane } from './layout/Surface.js';
// Host-only: the one roving tab-stop rule, for app composites that bind their own focus targets (the composer's
// Agent rail). Not part of the governed public plugin API.
export { resolveHappierRovingTabStop } from './collection/semantics.js';
// Host-only: selection verbs and phone tabs share the half-item edge-peek rule.
export { resolveHappierBarEdgeMaskOptions } from './navigation/barFit.js';
export { DEFAULT_SCROLL_EDGE_MASK_SIZE } from './layout/scrollEdgeMask.js';
// Host-only: the frame a page's bottom bar floats over; the app's pages and every list/detail pane provide one.
export { HappierPageBarFrameProvider, useHappierPageBarFrame, type HappierPageBarFrame } from './layout/pageBarFrame.js';
// Host-only: the one clipped-preview owner, for core content excerpts (a quoted source message). Plugins use
// `ContentPreview` from the components barrel.
export { HappierCollapsibleBody, type HappierCollapsibleBodyActionProps } from './content/CollapsibleBody.js';
// Host-only: the core controller and its public plugin bindings use the same Automations section and picker.
export { HappierAutomationsSection, type HappierAutomationsSectionBindings } from './automations/AutomationsSection.js';
export { HappierAutomationSubjectPicker, type HappierAutomationSubjectPickerRow } from './automations/AutomationSubjectPicker.js';
// Host-only: the media gallery's tiles and line model (Files gallery, Details gallery, Session Media).
export {
  HAPPIER_MEDIA_GRID_METRICS,
  HappierMediaFolderTile,
  HappierMediaGridFootLine,
  HappierMediaGridHeading,
  HappierMediaGridRow,
  HappierMediaTile,
  HappierMediaTileSkeleton,
  buildHappierMediaGridLines,
  resolveHappierMediaGridGeometry,
  type HappierMediaGridLine,
  type HappierMediaGridSection,
} from './collection/MediaGrid.js';

export type { HappierCountedGroupRequestState } from './data/CountedGroups.js';
