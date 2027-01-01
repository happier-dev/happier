import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';

import * as ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

// The ownership audit invokes portable menu semantics, not the native SDK.
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { resolveHappierPopoverPlacement } from './presentation/interaction/Menu.js';

/**
 * §8.2 — the duplicate-owner audit, driven by an EXPLICIT owner mapping.
 *
 * This is the clause that stops "shared presentation" from becoming "43 core UI
 * directories and 43 plugin copies of them". A graduated family is shared only
 * when a real Happier core adapter AND a plugin adapter reach the same named
 * presentation owner, and when the predecessor it replaced is gone. A core
 * adapter may render its own host only when its portable primitive cannot own
 * required private RN props/styles and it consumes a named shared semantic
 * mechanism instead. Anything less is a plugin-only copy with unification
 * scheduled for later, which §3.10.3 calls a gate failure.
 *
 * Deliberately NOT a similarity heuristic (§8.2 forbids that): semantic
 * equivalence is a review judgement. This check is mechanical — one named owner
 * per module, both consumers present, no second mapped owner, one deterministic
 * dev mount.
 */
type CatalogDisposition = 'required' | 'deferred' | 'host-mediated';
type ProofTier = 'simple' | 'behavior-owning';
type GraduationPhase = 'graduated' | 'in-progress' | 'absent';
type PositiveConsumerKind = 'plugin-surface' | 'external-author-reference';

/**
 * The approved §6 vocabulary plus the r0.9 mounted-surface amendment, written
 * independently of both the implementation catalog and the public barrel. A
 * family cannot silently disappear by being removed from those two
 * self-consistent sources at the same time.
 */
const APPROVED_CATALOG_VOCABULARY = [
  'Screen', 'Stack', 'Row', 'ScrollArea', 'ContentInset',
  'Surface', 'Card',
  'Text', 'Heading', 'Label',
  'Icon', 'Image', 'StoredImage', 'BrandMark', 'SocialNetworkMark', 'QRCode',
  'Divider', 'Badge', 'Metadata', 'Link', 'FactStrip',
  'Markdown', 'CodeBlock', 'ContentPreview', 'ReturnedArtifactPreview', 'SceneArt', 'CodeEditor',
  'ShareConnectedPeoplePrompt', 'ShareGrantRow', 'ShareHelp', 'ShareLevelControl',
  'SharePrincipalVisual', 'ShareRowAction', 'ShareSheet',
  'Spinner', 'Status', 'ReviewSeverity', 'HappierReviewFinding', 'HappierReviewFindingBody', 'HappierReviewSummaryHost', 'ReviewPublicationSummaryPreview', 'ReviewPublicationSheet', 'ReviewPublicationEntry', 'ReviewRunnerPicker', 'ConnectedAccountPurposeTargetChooser', 'SessionQuestion',
  'ApprovalPrompt', 'ApprovalFields', 'ApprovalPendingNotice', 'Timeline', 'LogLine',
  'State', 'LoadingState', 'EmptyState', 'ErrorState',
  'Button', 'IconButton',
  // Owner ruling 2026-11-07 "Agent actions: one shared flow": one split for every agent action.
  'AgentActionButton',
  'Action.Control', 'Action.Execute', 'Action.Copy', 'Action.Failure', 'Action.OpenExternal', 'Action.OpenSurface', 'Action.Refresh',
  'ActionPanel', 'ActionPanel.Section',
  'List', 'List.Section', 'List.Item', 'Item', 'ItemGroup', 'ItemAddRow',
  'CountedDisclosureItem', 'TechnicalDetailsDisclosure', 'WorkflowRunFoldHeader',
  'List.SelectionActionBar', 'ListSelectionActionBar',
  'ListMultiSelectionProvider', 'createListMultiSelectionStore',
  'Form', 'Field', 'TextField', 'Toggle', 'Checkbox', 'Select', 'ValidationMessage', 'PropertyList', 'RelationList',
  'Form.Field', 'Form.TextField', 'Form.Toggle', 'Form.Select', 'Form.ValidationMessage', 'Form.Actions',
  'Popover', 'Dropdown', 'Menu', 'SheetMenu', 'ContextMenu',
  'Tabs', 'Tabs.Item',
  'TargetedSurface',
  'Progress', 'Banner',
  'PluginNavigation', 'Tooltip', 'Dialog', 'Sheet', 'Drawer',
  'Grid', 'Tree', 'Skeleton', 'DiffViewer', 'ChangedFilesReview', 'MarkdownEditor', 'MarkdownEditorModeToggle', 'KeyHint',
  // Plan 70s2: the one widget frame with controlled viewer-local disclosure.
  'WidgetFrame',
  'WidgetPresentationProvider',
  'EmptySlot',
  // Teams/Home design-sdk-unify: one owner each for the full state, link handover and settings-row anatomy.
  'SurfaceState', 'LinkDelivery', 'SettingRow', 'SettingValueSlot', 'SettingStatusLine',
  'FloatingFrame',
  // r0.42 (Triage plan): the numbered story-rail step, one presentation owner.
  'Step',
  // configuration-surfaces r1 U9 (03b amendment r0.14): visual tiles, one presentation owner.
  'SelectionTiles',
  // Themes G11: the same static palette drawing in host and plugin pickers.
  'ThemePalettePreview',
  // configuration-surfaces r1 U9 (03b amendment r0.14): the page header, one presentation owner.
  'PageHeader',
  // RU2 §9.5 (UI-6): the phone-aware dialog title band, one presentation owner.
  'ModalHeader',
  // configuration-surfaces pilot (consumed by that plan): measured list+detail and column layouts.
  'ListDetailLayout', 'Columns', 'Column',
  // r0.41 (Triage plan): the generic Collection (table, list, board, grid and their detail containers).
  'Collection', 'CollectionAddMenu', 'CollectionFilterMenu', 'CollectionLoadingRows', 'CollectionToolbar',
  // Embeddable Happier plan 05: a host-mediated live Session (one controller, composable parts).
  'SessionProvider', 'SessionTranscript', 'SessionComposer', 'SessionChat',
  // Teamwork: who has a Task and what came back, drawn by the App on a Task's page.
  'TaskPersonTop', 'TaskWorkerScreens',
  // Pane states and shell columns: existing public adapters over shared presentation owners.
  'FreshnessLine', 'NavigationList', 'NavigationList.Group', 'NavigationList.Row',
  'DetailPage', 'DetailsPane', 'DetailsPaneFooter', 'DetailsPaneOpenAsPageButton', 'PaneHeaderContent', 'Avatar', 'AgentCursor', 'PresenceCapsule', 'StatusCapsule',
  'TaskStatusGlyph', 'ProgressRing', 'CheckStatusGlyph', 'AnsiText',
  'HappierPublicProfile', 'HappierPublicProfileWidget', 'HappierPublicProfileDataProvider',
  'UsageDailyChart', 'UsageRhythmChart', 'UsagePeriodSummaryBody', 'UsageFootprintBody', 'UsageSourceCoverageBody',
  'UsageMeterRow', 'OfferedChoices', 'OfferedChoiceFeedbackInput',
  'UsageBreakdownsBody', 'UsageOutcomesBody', 'UsageRecapBody',
  'UsageNinetyPlanets', 'UsageStreakThread', 'UsageWeeksSkyline', 'UsageAroundThePeriod', 'UsageDaysOnSurface', 'UsageRingedByStreaks',
  'UsageAgentMoons', 'UsageMachines', 'UsageProjects', 'UsageAtmosphere',
  'UsageSkyOfDays', 'UsageWeekTide', 'UsageDaylight', 'UsageDayInAgents', 'UsageScore', 'UsageOrbit', 'UsageCrew',
  'UsageAgentRiver', 'UsageShipped', 'UsageConstellation', 'UsagePlanetPortrait', 'UsagePersonalRecords', 'UsageSteeringTide', 'UsageRunLength',
  // Entity drag-and-drop r1: declared sources/targets join the mounted host lifecycle.
  'DragSource', 'DropTarget', 'HostedAnchoredMenu',
  // Widgets platform r1 (WGT-11): the native metric, rows/table and one-series chart nodes.
  'Metric', 'DataRows', 'DataTable', 'Chart',
  // Widgets platform: declared areas delegate to the incumbent mounted host.
  'WidgetSurface',
  // Public setup and Voice author adapters documented by docs/plugin-platform.md.
  'SetupSteps', 'SetupBlockTile', 'SetupBlockGrid', 'VoiceMarkArt', 'StatusCell', 'DictationButton',
  'VoicePresence', 'VoiceMark', 'VoiceStatusLine', 'VoiceTransport', 'VoiceCompactTranscript',
  // Lane 12 Machines: the typed-or-picked local date and time (a provisioner's lease or expiry input).
  'LocalDateTimeField',
  // Lane 12 Projects: the widget-body glance row and the lines-added/removed readout, one owner each.
  'WidgetGlanceRow', 'DiffStat',
  // Lane 12 Scripts/Session guidance: the inline command chip set inside a localized sentence.
  'InlineCode',
  // BADGEPUBLIC (Forge L05A / D-23): the composer instrument strip's status item, one owner for core and authors.
  'ComposerStatusBadge',
  // C3 DISC-13: the existing Discussion frame shared with external author threads.
  'ThreadMessage',
  'ReplyQuote',
  // INT-PLUGINREACH: who sent a message, from the host-classified Account label.
  'AccountByline',
  // Census reconciliation: exports already public in the author barrel.
  'RowStatusLine', 'HappierRequesterDisclosureContent', 'SessionCard', 'WorkerUpdateCard', 'AnchoredDiscussionThread', 'CommentWalk', 'BotFace', 'PageAsideColumns', 'PagePinnedBar', 'KeyboardStickyFooter', 'widgetFootprintBodyRows',
  // OB-FIX-PLUGINUI: the spaces strip and needs-you highlight Happier's own lists draw.
  'CollectionSavedViewsStrip',
  'CollectionRowNeedsYouHighlight',
  // C2 U4: the answer another session returned to an Ask, shared by core and external authors.
  'ReturnedAnswerQuote',
  'FollowPolicyEditor',
  // Cloudflare integrations A08 (plan §5.1): one endpoint's public request headers at one layer.
  'EndpointHeadersEditor',
  // C3/C4 R7: one host-mediated, controlled participant choice/search presentation.
  'ExecutableParticipantPicker',
  // Providers parity S3 (1115): a secret value's masked/revealed text and its reveal/copy controls, host-rendered.
  'SecretValueText', 'SecretValueControls',
  // Providers parity S3a (owner 2026-11-15): the host's saved-secret choice list; the host loads the catalog.
  'SavedSecretChoiceList', 'HostedConnectedAccountCredential',
  // Automations everywhere D13: public requests to the one resource controller and subject picker.
  'AutomationsSection', 'AutomationSubjectPicker',
  // C6/C5 (N3 FR1-10): the controlled Memory duplicate choice and the Doc suggested-edit card.
  'MemoryDuplicateChoice', 'DocEditProposal',
  // Capabilities A7 (owner-approved 2026-10-22): the capability row anatomy Happier's Skills/MCP/Agents pages use.
  'CapabilityStatusChip', 'CapabilityFacts', 'CapabilityDetailHeader', 'CapabilityBlockingBanner', 'capabilityCollectionAnatomy',
  // Capabilities A7 ruling 2: Where it's on, engine-agnostic (computed state in, the person's choice out as an intent).
  'WhereItsOnControl',
  // DBW Review and grid: an old -> new value and the tint on an edited cell; plus the host's flow sheet.
  'ValueChange', 'ValueChangeMark', 'FlowSheet',
  // Capabilities A7 ruling 1: the Add dialog's body (tabs, catalog list, footer, registry selector); the frame stays the host's.
  'CapabilityAddBody', 'CapabilityAddDetailAction',
  'CapabilityListingSections',
  // Public shared adapters already consumed by core, plugins or the maintained author reference.
  'AvatarStack', 'CollectionConditionTokens', 'CollectionSpaceIcon', 'CollectionTitleButton',
  'EntityFlatReorderList', 'HorizontalScrollEdgeMask', 'ModalCardFooterActions', 'PageLoadingRows',
  'PlanChecklistCard', 'RegistryShelf', 'RegistryShelfAddControl', 'RegistrySourcesUnavailable',
  'HappierDisclosureCaret', 'HappierReviewRoundChanges', 'PassiveDocument', 'PropertyListRow',
  'PullRequestPreviewSection', 'WidgetSummary', 'WorkflowRunsForSubject',
] as const;

// These author-barrel values build or describe presentation models without mounting UI.
const APPROVED_PRESENTATION_SUPPORT_EXPORTS = [
  // How wide the buttons inside it are drawn: no UI is mounted.
  'PinnedLeadAction',
  // The one filter's words in the host's locale (polish lab filters:menu): no UI is mounted.
  'buildCollectionConditionEditorLabels',
  'SELECTION_LIST_STATUS_VARIANTS',
  'SHARE_ACCESS_LEVEL_ORDER',
  'SHARE_DIRECTORY_KINDS',
  'buildDirectorySelectionSection',
  'buildShareSheetSelectionStep',
  // The name of the control a test step points at, for the App and the QA page: no UI is mounted.
  'describeWorkflowLocator',
  'fitWidgetBodyRows',
  'formatHappierReviewFindingLocation',
  'formatHappierReviewRange',
  'orderShareAccessLevels',
  'readCollectionCardMarks',
  'reviewPublicationBlockedReason',
  'reviewPublicationFindingTitle',
  'reviewPublicationPublish',
  'shareSheetStepId',
] as const;

type DeclarativeDisposition = Readonly<{
  kind: 'node';
  node: 'text' | 'markdown' | 'stack' | 'group' | 'field' | 'status' | 'action' | 'list' | 'section' | 'item' | 'state' | 'metadata' | 'actionPanel' | 'dragSource' | 'dropTarget'
    | 'metric' | 'rows' | 'table' | 'chart' | 'widgetArea';
  /** Exact node-local adapter that joins this catalog row to the renderer. */
  rendererSymbol: string;
}> | Readonly<{
  /**
   * A mounted-only declarative node whose physical mount is supplied by the
   * existing host rather than another declarative renderer.
   */
  kind: 'mounted-node';
  node: 'targetedSurface';
  bridgeSymbol: string;
}> | Readonly<{
  kind: 'not-applicable';
  reason: string;
}>;

type HostComposition = Readonly<{
  /** The one thin adapter joining the public request to its existing physical host. */
  adapter: Readonly<{ module: string; symbol: string }>;
  /** The incumbent physical host that consumes the adapter's mounted request. */
  physicalHost: Readonly<{ module: string; symbol: string; callbackSymbol: string }>;
}>;

/**
 * A graduation consumer is either a maintained installed-plugin surface or
 * the controlled external-author reference source. Generated artifacts,
 * package tests, and dev galleries are supporting evidence only.
 */
type PositiveConsumer = Readonly<{
  kind: PositiveConsumerKind;
  pathFromRepoRoot: string;
}>;

/**
 * The single machine-readable presentation catalog (§6, §9 L0).
 *
 * This deliberately remains in the ownership test instead of growing a second
 * registry beside the package exports. Each public component/member names its
 * exact prop type, portable implementation owner, disposition, proof tier and
 * declarative status. `in-progress` is an honest state: it means the public
 * host tree is real, but the full core/plugin/declarative vertical has not yet
 * closed and must not be mistaken for graduation.
 */
type GraduatedFamily = Readonly<{
  /** Exact author-visible component or compound member. */
  publicName: string;
  /**
   * The exact exported type that names this member's public contract: its
   * props for a component, and the store contract it produces for the one
   * selection factory. `never` is used only for intentionally absent rows.
   */
  propTypeName: string;
  family: string;
  disposition: CatalogDisposition;
  proofTier: ProofTier;
  phase: GraduationPhase;
  publiclyExported: boolean;
  /** The single shared implementation, relative to `packages/plugin-ui/src`. */
  sharedModule: string;
  /** The portable implementation symbol the plugin adapter uses once graduated. */
  sharedSymbol: string;
  /** The author adapter module/symbol, relative to `packages/plugin-ui/src`. */
  pluginOwner: Readonly<{ module: string; symbol: string }>;
  /** Real Happier core consumers, relative to `apps/ui/sources`. */
  coreConsumers: readonly string[];
  /**
   * Optional shared adapter used by core when the primitive is intentionally
   * nested (for example Label inside Field). Both links are then proven.
   */
  coreAdapter?: Readonly<{ module: string; symbol: string }>;
  /**
   * A core adapter with private React Native props/styles may render its own
   * native host while consuming this shared semantic mechanism. This keeps the
   * portable primitive narrow without creating a second owner for its behavior.
   */
  corePresentationMechanism?: Readonly<{ module: string; symbol: string }>;
  /**
   * A maintained public-API consumer. Every graduated behavior-owning export
   * must bind one exact public render here; core adapters and sibling members
   * cannot stand in for that vertical.
   */
  positiveConsumer?: PositiveConsumer;
  /** The plugin-facing names the §8.2 dev mount must render. */
  devMountSymbols: readonly string[];
  declarative: DeclarativeDisposition;
  /**
   * Present only when a public semantic component delegates to an existing
   * app-owned physical host rather than a shared RN presentation primitive.
   */
  hostComposition?: HostComposition;
  /**
   * §8.2's forbidden predecessor symbols. Naming the former local owner keeps
   * the shared mechanism from becoming a third implementation beside it.
   */
  deletedCoreDuplicates?: readonly Readonly<{
    path: string;
    symbol: string;
  }>[];
  /** Marker/placeholder modules that must disappear with this family. */
  deletedPackagePaths?: readonly string[];
}>;

/**
 * The catalog is expanded atomically with a family. Do not add an export first
 * and plan its owner/disposition later.
 */
const GRADUATED_FAMILIES: readonly GraduatedFamily[] = [
  {
    publicName: 'ContentInset',
    propTypeName: 'ContentInsetProps',
    family: 'Layout content inset',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // DetailsPaneBody shares this owner inside the package; a direct app adapter
    // and deterministic dev mount are not yet present, so do not claim graduation.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/ContentInset.tsx',
    sharedSymbol: 'HappierContentInset',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'ContentInset' },
    coreConsumers: [],
    devMountSymbols: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/database-workbench/src/ui/surface/OverviewFacts.tsx' },
    declarative: { kind: 'not-applicable', reason: 'V2 has no content-inset node; mounted content consumes the enclosing column edge.' },
  },
  {
    publicName: 'Screen',
    propTypeName: 'ScreenProps',
    family: 'Layout screen',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Layout.tsx',
    sharedSymbol: 'HappierScreen',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'Screen' },
    coreConsumers: ['components/plugins/surfaces/DeclarativePluginSurface.tsx'],
    devMountSymbols: ['Screen as PluginScreen'],
    declarative: { kind: 'not-applicable', reason: 'V2 has no screen node; surface placement owns the outer container.' },
  },
  {
    publicName: 'Stack',
    propTypeName: 'StackProps',
    family: 'Layout stack',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Layout.tsx',
    sharedSymbol: 'HappierStack',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'Stack' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['Stack as PluginStack'],
    declarative: { kind: 'node', node: 'stack', rendererSymbol: 'HappierStack' },
  },
  {
    publicName: 'Row',
    propTypeName: 'RowProps',
    family: 'Layout row',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Layout.tsx',
    sharedSymbol: 'HappierStack',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'Row' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['Row as PluginRow'],
    declarative: { kind: 'not-applicable', reason: 'V2 horizontal stack disposition is carried by the stack node.' },
  },
  {
    publicName: 'ScrollArea',
    propTypeName: 'ScrollAreaProps',
    family: 'Layout scroll',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Layout.tsx',
    sharedSymbol: 'HappierScrollArea',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'ScrollArea' },
    coreConsumers: ['components/plugins/surfaces/DeclarativePluginSurface.tsx'],
    devMountSymbols: ['ScrollArea as PluginScrollArea'],
    declarative: { kind: 'not-applicable', reason: 'V2 has no scroll-owner node.' },
  },
  {
    publicName: 'Text',
    propTypeName: 'TextProps',
    family: 'Text',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/text/Text.tsx',
    sharedSymbol: 'HappierText',
    pluginOwner: { module: 'components/Text.tsx', symbol: 'Text' },
    coreConsumers: ['components/ui/text/Text.tsx'],
    corePresentationMechanism: { module: 'presentation/text/Text.tsx', symbol: 'useHappierTextPresentation' },
    devMountSymbols: ['Text as PluginText'],
    declarative: { kind: 'node', node: 'text', rendererSymbol: 'Text' },
  },
  {
    publicName: 'Spinner',
    propTypeName: 'SpinnerProps',
    family: 'Spinner',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/feedback/Spinner.tsx',
    sharedSymbol: 'HappierSpinner',
    pluginOwner: { module: 'components/Spinner.tsx', symbol: 'Spinner' },
    coreConsumers: ['components/ui/feedback/ActivitySpinner.tsx'],
    corePresentationMechanism: { module: 'presentation/feedback/Spinner.tsx', symbol: 'resolveHappierSpinnerPresentation' },
    devMountSymbols: ['Spinner as PluginSpinner'],
    declarative: { kind: 'not-applicable', reason: 'V2 has status, not a standalone spinner node.' },
  },
  {
    publicName: 'Status',
    propTypeName: 'StatusProps',
    family: 'Status',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/status/Status.tsx',
    sharedSymbol: 'HappierStatus',
    pluginOwner: { module: 'components/Status.tsx', symbol: 'Status' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['Status as PluginStatus'],
    declarative: { kind: 'node', node: 'status', rendererSymbol: 'HappierStatus' },
  },
  {
    publicName: 'FactStrip',
    propTypeName: 'FactStripProps',
    family: 'Fact strip',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/data/FactStrip.tsx',
    sharedSymbol: 'HappierFactStrip',
    pluginOwner: { module: 'components/FactStrip.tsx', symbol: 'FactStrip' },
    coreConsumers: ['components/ui/lists/FactStrip.tsx'],
    devMountSymbols: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/headerFacts.tsx' },
    declarative: { kind: 'not-applicable', reason: 'Core and plugin detail screens project their own domain facts into the shared strip.' },
  },
  {
    publicName: 'ReviewSeverity',
    propTypeName: 'ReviewSeverityProps',
    family: 'Review severity',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/status/ReviewSeverity.tsx',
    sharedSymbol: 'HappierReviewSeveritySign',
    pluginOwner: { module: 'components/Status.tsx', symbol: 'ReviewSeverity' },
    coreConsumers: ['components/sessions/reviews/findings/ReviewSeverity.tsx'],
    devMountSymbols: ['ReviewSeverity as PluginReviewSeverity'],
    declarative: { kind: 'not-applicable', reason: 'V2 findings are host review content, not a declarative node.' },
    deletedCoreDuplicates: [
      { path: 'components/sessions/reviews/findings/reviewFindingPresentation.ts', symbol: 'reviewSeverityTone' },
    ],
  },
  {
    publicName: 'HappierReviewFinding',
    propTypeName: 'HappierReviewFindingProps',
    family: 'Review finding disclosure',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ReviewFinding.tsx',
    sharedSymbol: 'HappierReviewFinding',
    pluginOwner: { module: 'components/ReviewFinding.tsx', symbol: 'HappierReviewFinding' },
    coreConsumers: ['components/sessions/reviews/findings/ReviewFindingRow.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Findings consume admitted Review data and controlled decisions in mounted product hosts.' },
  },
  {
    publicName: 'HappierReviewFindingBody',
    propTypeName: 'HappierReviewFindingBodyProps',
    family: 'Review finding content',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ReviewFinding.tsx',
    sharedSymbol: 'HappierReviewFindingBody',
    pluginOwner: { module: 'components/ReviewFinding.tsx', symbol: 'HappierReviewFindingBody' },
    coreConsumers: ['components/reviews/finding/ReviewFindingBody.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Finding evidence, history and conversation are supplied by the admitted mounted Review host.' },
  },
  {
    publicName: 'HappierReviewSummaryHost',
    propTypeName: 'HappierReviewSummaryHostProps',
    family: 'Admitted Review summary',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ReviewSummaryHost.tsx',
    sharedSymbol: 'HappierReviewSummaryHost',
    pluginOwner: { module: 'components/ReviewSummaryHost.tsx', symbol: 'HappierReviewSummaryHost' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Mounted GitHub and GitLab surfaces consume the admitted native Review finding Resource.' },
  },
  {
    publicName: 'ReviewPublicationSummaryPreview',
    propTypeName: 'ComponentProps<typeof ReviewPublicationSummaryPreview>',
    family: 'Review publication preview',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ReviewPublicationSummaryPreview.tsx',
    sharedSymbol: 'ReviewPublicationSummaryPreview',
    pluginOwner: { module: 'components/ReviewPublicationSummaryPreview.tsx', symbol: 'ReviewPublicationSummaryPreview' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The public sheet renders this preview internally; no maintained direct public consumer is recorded yet.' },
  },
  {
    publicName: 'ReviewPublicationSheet',
    propTypeName: 'ReviewPublicationSheetProps',
    family: 'Review publication sheet',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ReviewPublicationSheet.tsx',
    sharedSymbol: 'ReviewPublicationSheet',
    pluginOwner: { module: 'components/ReviewPublicationSheet.tsx', symbol: 'ReviewPublicationSheet' },
    coreConsumers: [],
    devMountSymbols: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/triage-sources/src/ui/reviewPublicationForm.tsx' },
    declarative: { kind: 'not-applicable', reason: 'The forge publication controls own the selection and the plan the sheet draws.' },
  },
  {
    publicName: 'ReviewPublicationEntry',
    propTypeName: 'ComponentProps<typeof ReviewPublicationEntry>',
    family: 'Review publication entry',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ReviewPublicationSheet.tsx',
    sharedSymbol: 'ReviewPublicationEntry',
    pluginOwner: { module: 'components/ReviewPublicationSheet.tsx', symbol: 'ReviewPublicationEntry' },
    coreConsumers: [],
    devMountSymbols: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/triage-sources/src/ui/reviewPublicationForm.tsx' },
    declarative: { kind: 'not-applicable', reason: 'The forge publication controls open their mounted Publish step from this entry.' },
  },
  {
    publicName: 'State',
    propTypeName: 'StateProps',
    family: 'InfoState',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/state/InfoState.tsx',
    sharedSymbol: 'HappierInfoState',
    pluginOwner: { module: 'components/State.tsx', symbol: 'State' },
    coreConsumers: ['components/ui/empty/EmptyState.tsx'],
    devMountSymbols: ['State as PluginState'],
    declarative: { kind: 'node', node: 'state', rendererSymbol: 'HappierInfoState' },
  },
  {
    publicName: 'LoadingState',
    propTypeName: 'LoadingStateProps',
    family: 'InfoState',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/state/InfoState.tsx',
    sharedSymbol: 'HappierInfoState',
    pluginOwner: { module: 'components/State.tsx', symbol: 'LoadingState' },
    coreConsumers: ['components/ui/empty/EmptyState.tsx'],
    devMountSymbols: ['LoadingState as PluginLoadingState'],
    declarative: { kind: 'node', node: 'state', rendererSymbol: 'HappierInfoState' },
  },
  {
    publicName: 'EmptyState',
    propTypeName: 'EmptyStateProps',
    family: 'InfoState',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/state/InfoState.tsx',
    sharedSymbol: 'HappierInfoState',
    pluginOwner: { module: 'components/State.tsx', symbol: 'EmptyState' },
    coreConsumers: ['components/ui/empty/EmptyState.tsx'],
    devMountSymbols: ['EmptyState as PluginEmptyState'],
    declarative: { kind: 'node', node: 'state', rendererSymbol: 'HappierInfoState' },
  },
  {
    publicName: 'ErrorState',
    propTypeName: 'ErrorStateProps',
    family: 'InfoState',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/state/InfoState.tsx',
    sharedSymbol: 'HappierInfoState',
    pluginOwner: { module: 'components/State.tsx', symbol: 'ErrorState' },
    coreConsumers: ['components/ui/empty/EmptyState.tsx'],
    devMountSymbols: ['ErrorState as PluginErrorState'],
    declarative: { kind: 'node', node: 'state', rendererSymbol: 'HappierInfoState' },
  },
  {
    publicName: 'Button',
    propTypeName: 'ButtonProps',
    family: 'Pressable',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Button.tsx', symbol: 'Button' },
    coreConsumers: [
      'components/ui/buttons/IconButton.tsx',
      'components/ui/buttons/RoundButton.tsx',
    ],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Button as PluginButton'],
    declarative: { kind: 'node', node: 'action', rendererSymbol: 'renderActionAffordance' },
    // Before extraction, BOTH core buttons carried their own press→pending
    // machine: `IconButton` detected a thenable with a local `isPromiseLike` and
    // guarded reentry with a `busyRef`, while `RoundButton` ran a separate
    // `setLoading(true)` around its `action` prop. Two owners for one mechanism
    // is the split-brain this family exists to remove, so both names are
    // forbidden at their former sites.
    deletedCoreDuplicates: [
      { path: 'components/ui/buttons/IconButton.tsx', symbol: 'isPromiseLike' },
      { path: 'components/ui/buttons/RoundButton.tsx', symbol: 'setLoading' },
    ],
  },
  {
    publicName: 'IconButton',
    propTypeName: 'IconButtonProps',
    family: 'Pressable',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Button.tsx', symbol: 'IconButton' },
    coreConsumers: ['components/ui/buttons/IconButton.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['IconButton as PluginIconButton'],
    declarative: { kind: 'not-applicable', reason: 'Declarative actions carry semantic labels; arbitrary icon-only controls are not nodes.' },
  },
  {
    publicName: 'Action.Control',
    propTypeName: 'ActionControlProps',
    family: 'Hosted Action control',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    // This adapter registers with the host-owned Action slot; it draws no parallel button in the author tree.
    sharedModule: 'components/ActionControl.tsx',
    sharedSymbol: 'ActionControl',
    pluginOwner: { module: 'components/ActionControl.tsx', symbol: 'ActionControl' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/scm-github/src/ui/actions/local/LocalActRunFormView.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The mounted host owns preparation, approval and execution; V2 has no Action control node.' },
  },
  {
    publicName: 'Action.Execute',
    propTypeName: 'ActionExecuteProps',
    family: 'Action',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Action.tsx', symbol: 'ActionExecute' },
    coreConsumers: ['components/ui/buttons/IconButton.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Action as PluginAction'],
    declarative: { kind: 'node', node: 'action', rendererSymbol: 'renderActionAffordance' },
  },
  {
    publicName: 'Action.Copy',
    propTypeName: 'ActionCopyProps',
    family: 'Action',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Action.tsx', symbol: 'ActionCopy' },
    coreConsumers: ['components/ui/buttons/IconButton.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Action as PluginAction'],
    declarative: { kind: 'node', node: 'action', rendererSymbol: 'renderActionAffordance' },
  },
  {
    publicName: 'Action.Failure',
    propTypeName: 'ComponentProps<typeof ActionFailure>',
    family: 'Action failure',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ActionFailure.tsx',
    sharedSymbol: 'ActionFailure',
    pluginOwner: { module: 'components/ActionFailure.tsx', symbol: 'ActionFailure' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Mounted authors present a settled Action execution through the host; V2 has no Action failure node.' },
  },
  {
    publicName: 'Action.OpenExternal',
    propTypeName: 'ActionOpenExternalProps',
    family: 'Action',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Action.tsx', symbol: 'ActionOpenExternal' },
    coreConsumers: ['components/ui/buttons/IconButton.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Action as PluginAction'],
    declarative: { kind: 'node', node: 'action', rendererSymbol: 'renderActionAffordance' },
  },
  {
    publicName: 'Action.OpenSurface',
    propTypeName: 'ActionOpenSurfaceProps',
    family: 'Action',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Action.tsx', symbol: 'ActionOpenSurface' },
    coreConsumers: ['components/ui/buttons/IconButton.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Action as PluginAction'],
    declarative: { kind: 'node', node: 'action', rendererSymbol: 'renderActionAffordance' },
  },
  {
    publicName: 'Action.Refresh',
    propTypeName: 'ActionRefreshProps',
    family: 'Action',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Action.tsx', symbol: 'ActionRefresh' },
    coreConsumers: ['components/ui/buttons/IconButton.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Action as PluginAction'],
    declarative: { kind: 'node', node: 'action', rendererSymbol: 'renderActionAffordance' },
  },
  {
    publicName: 'ActionPanel',
    propTypeName: 'ActionPanelProps',
    family: 'ActionPanel',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/ActionPanel.tsx',
    sharedSymbol: 'HappierActionPanel',
    pluginOwner: { module: 'components/Action.tsx', symbol: 'ActionPanel' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['ActionPanel as PluginActionPanel'],
    declarative: { kind: 'node', node: 'actionPanel', rendererSymbol: 'HappierActionPanel' },
  },
  {
    publicName: 'ActionPanel.Section',
    propTypeName: 'ActionPanelSectionProps',
    family: 'ActionPanel section',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/ActionPanel.tsx',
    sharedSymbol: 'HappierActionPanelSection',
    pluginOwner: { module: 'components/Action.tsx', symbol: 'ActionPanelSection' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['ActionPanel as PluginActionPanel'],
    declarative: { kind: 'not-applicable', reason: 'The actionPanel node owns one toolbar; public sections are nested author composition.' },
  },
  {
    publicName: 'Surface',
    propTypeName: 'SurfaceProps',
    family: 'Surface',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Surface.tsx',
    sharedSymbol: 'HappierSurface',
    pluginOwner: { module: 'components/Surface.tsx', symbol: 'Surface' },
    coreConsumers: ['components/ui/cards/SurfaceCard.tsx'],
    corePresentationMechanism: { module: 'presentation/layout/Surface.tsx', symbol: 'HappierSurface' },
    devMountSymbols: ['Surface as PluginSurface'],
    declarative: { kind: 'not-applicable', reason: 'V2 has no generic surface node.' },
    deletedPackagePaths: ['components/Panel.tsx', 'components/primitiveElement.ts'],
  },
  {
    publicName: 'Card',
    propTypeName: 'CardProps',
    family: 'Surface',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Surface.tsx',
    sharedSymbol: 'HappierSurface',
    pluginOwner: { module: 'components/Surface.tsx', symbol: 'Card' },
    coreConsumers: ['components/ui/cards/SurfaceCard.tsx'],
    corePresentationMechanism: { module: 'presentation/layout/Surface.tsx', symbol: 'HappierSurface' },
    devMountSymbols: ['Card as PluginCard'],
    declarative: { kind: 'not-applicable', reason: 'V2 has no generic card node.' },
    deletedPackagePaths: ['components/Panel.tsx', 'components/primitiveElement.ts'],
  },
  {
    publicName: 'List',
    propTypeName: 'ListProps',
    // The public CollectionVirtualizer prop delegates only platform windowing;
    // components/List remains the focus/selection/viewport owner. Collection
    // feeds the same adapter to row and card Lists, with RN lists as fallback.
    family: 'List root',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/List.tsx',
    sharedSymbol: 'HappierList',
    pluginOwner: { module: 'components/List.tsx', symbol: 'List' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['List as PluginList'],
    declarative: { kind: 'node', node: 'list', rendererSymbol: 'HappierList' },
    deletedPackagePaths: ['components/primitiveElement.ts'],
  },
  {
    publicName: 'List.Section',
    propTypeName: 'ListSectionProps',
    family: 'List section',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/List.tsx',
    sharedSymbol: 'HappierListSection',
    pluginOwner: { module: 'components/List.tsx', symbol: 'ListSection' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['List as PluginList'],
    declarative: { kind: 'node', node: 'section', rendererSymbol: 'HappierListSection' },
    deletedPackagePaths: ['components/primitiveElement.ts'],
  },
  {
    publicName: 'List.Item',
    propTypeName: 'ListItemProps',
    family: 'List item',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/semantics.ts',
    sharedSymbol: 'resolveHappierItemBehavior',
    pluginOwner: { module: 'components/List.tsx', symbol: 'ListItem' },
    coreConsumers: ['components/ui/lists/Item.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/semanticSurface.tsx',
    },
    devMountSymbols: ['List as PluginList'],
    declarative: { kind: 'node', node: 'item', rendererSymbol: 'HappierListItem' },
    deletedPackagePaths: ['components/primitiveElement.ts'],
  },
  {
    publicName: 'Item',
    propTypeName: 'ListItemProps',
    family: 'List item',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/semantics.ts',
    sharedSymbol: 'resolveHappierItemBehavior',
    pluginOwner: { module: 'components/List.tsx', symbol: 'Item' },
    coreConsumers: ['components/ui/lists/Item.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Item as PluginItem'],
    declarative: { kind: 'node', node: 'item', rendererSymbol: 'HappierListItem' },
  },
  {
    publicName: 'ItemAddRow',
    propTypeName: 'ItemAddRowProps',
    family: 'Add row',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/ItemAddRow.tsx',
    sharedSymbol: 'HappierItemAddRow',
    pluginOwner: { module: 'components/ItemAddRow.tsx', symbol: 'ItemAddRow' },
    coreConsumers: ['components/ui/lists/ItemAddRow.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/semanticSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The add action owns a caller-controlled inline form; declarative sections retain their Action nodes.' },
  },
  {
    publicName: 'AgentActionButton',
    propTypeName: 'AgentActionButtonProps',
    family: 'Agent action split button',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // A plugin-ui composition of Button and Menu (owner ruling 2026-11-07); core feature pages adopt it next.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/AgentActionButton.tsx',
    sharedSymbol: 'AgentActionButton',
    pluginOwner: { module: 'components/AgentActionButton.tsx', symbol: 'AgentActionButton' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/header/entryActionControls.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The launch modes call back into the caller\'s launch owner; there is no declarative launch node.' },
  },
  {
    publicName: 'CountedDisclosureItem',
    propTypeName: 'CountedDisclosureItemProps',
    family: 'Counted disclosure',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CountedDisclosure.tsx',
    sharedSymbol: 'HappierCountedDisclosure',
    pluginOwner: { module: 'components/CountedDisclosureItem.tsx', symbol: 'CountedDisclosureItem' },
    coreConsumers: ['components/ui/lists/CountedDisclosureItem.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/semanticSurface.tsx',
    },
    devMountSymbols: ['CountedDisclosureItem as PluginCountedDisclosureItem'],
    declarative: { kind: 'not-applicable', reason: 'The fold carries executable React details; declarative documents retain their list/item composition.' },
  },
  {
    publicName: 'WorkflowRunFoldHeader',
    propTypeName: 'WorkflowRunFoldHeaderProps',
    family: 'Workflow Run fold header',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/work/WorkflowRunFoldHeader.tsx',
    sharedSymbol: 'HappierWorkflowRunFoldHeader',
    pluginOwner: { module: 'components/WorkflowRunFoldHeader.tsx', symbol: 'WorkflowRunFoldHeader' },
    coreConsumers: ['components/workflows/presentation/WorkflowRunFoldHeader.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/workflowPatternSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Run state, eligibility and navigation remain caller-owned; V2 has no workflow fold-header node.' },
  },
  {
    publicName: 'PropertyList',
    propTypeName: 'PropertyListProps',
    family: 'Task properties',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/PropertyList.tsx',
    sharedSymbol: 'PropertyList',
    pluginOwner: { module: 'components/PropertyList.tsx', symbol: 'PropertyList' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/taskFields.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Triage supplies controlled task properties and commit intents; V2 has no property editor node.' },
  },
  {
    publicName: 'RelationList',
    propTypeName: 'RelationListProps',
    family: 'Task relations',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/RelationList.tsx',
    sharedSymbol: 'RelationList',
    pluginOwner: { module: 'components/RelationList.tsx', symbol: 'RelationList' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/taskFields.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Triage owns relation reads, completeness and mutation intents; V2 has no task relation node.' },
  },
  {
    publicName: 'TechnicalDetailsDisclosure',
    propTypeName: 'TechnicalDetailsDisclosureProps',
    family: 'Technical details',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/TechnicalDetailsDisclosure.tsx',
    sharedSymbol: 'HappierTechnicalDetailsDisclosure',
    pluginOwner: { module: 'components/TechnicalDetailsDisclosure.tsx', symbol: 'TechnicalDetailsDisclosure' },
    coreConsumers: ['components/ui/lists/TechnicalDetailsDisclosure.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/semanticSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Exact references sit behind the readable outcome an executable surface composes; declarative documents keep their list/item composition.' },
  },
  {
    publicName: 'ItemGroup',
    propTypeName: 'ItemGroupProps',
    family: 'Item group',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/ItemGroup.tsx',
    sharedSymbol: 'HappierItemGroupBehavior',
    pluginOwner: { module: 'components/List.tsx', symbol: 'ItemGroup' },
    coreConsumers: ['components/ui/lists/ItemGroup.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['ItemGroup as PluginItemGroup'],
    declarative: { kind: 'not-applicable', reason: 'Declarative list/section own grouping without a standalone ItemGroup node.' },
  },
  /*
   * The List multi-selection capability (§6 List family, r0.31 `U-LIST-MULTISELECT`).
   *
   * Four public members, one shared owner: the keyed selection state machine in
   * `presentation/collection/multiSelection.ts`. The sessions list is the real
   * core adapter — it was EXTRACTED onto this owner, not copied beside it, and
   * `deletedCoreDuplicates` below is what keeps its local reducer, range,
   * pointer and snapshot implementations from coming back.
   *
   * The committed Triage bulk surface directly renders the compound action
   * bar below, proving that source-adoption half without falsely crediting its
   * sibling aliases. This family remains `in-progress` until the separate
   * packed-platform evidence exists.
   */
  {
    publicName: 'createListMultiSelectionStore',
    propTypeName: 'ListMultiSelectionStore',
    family: 'List multi-selection',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/multiSelection.ts',
    sharedSymbol: 'createHappierListMultiSelectionStore',
    pluginOwner: { module: 'components/ListMultiSelection.tsx', symbol: 'createListMultiSelectionStore' },
    coreConsumers: ['components/sessions/shell/selection/SessionListSelectionContext.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no bulk-selection node; a declarative list exposes no author-owned selection store.' },
    deletedCoreDuplicates: [
      { path: 'components/sessions/shell/selection/sessionListSelectionReducer.ts', symbol: 'pruneState' },
      { path: 'components/sessions/shell/selection/sessionListSelectionRange.ts', symbol: 'isEligible' },
      { path: 'components/sessions/shell/selection/sessionListSelectionPointer.ts', symbol: 'isApplePlatform' },
      { path: 'components/sessions/shell/selection/SessionListSelectionContext.tsx', symbol: 'createSnapshot' },
    ],
  },
  {
    publicName: 'ListMultiSelectionProvider',
    propTypeName: 'ListMultiSelectionProviderProps',
    family: 'List multi-selection',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/multiSelection.ts',
    sharedSymbol: 'createHappierListMultiSelectionStore',
    pluginOwner: { module: 'components/ListMultiSelection.tsx', symbol: 'ListMultiSelectionProvider' },
    coreConsumers: ['components/sessions/shell/selection/SessionListSelectionContext.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no bulk-selection node; the mounted List publishes the store itself.' },
  },
  {
    publicName: 'ListSelectionActionBar',
    propTypeName: 'ListSelectionActionBarProps',
    family: 'List multi-selection',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/multiSelection.ts',
    sharedSymbol: 'createHappierListMultiSelectionStore',
    pluginOwner: { module: 'components/ListMultiSelection.tsx', symbol: 'ListSelectionActionBar' },
    coreConsumers: ['components/sessions/shell/selection/SessionListSelectionContext.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no bulk-action node; a declarative surface reaches bulk work through Actions.' },
  },
  {
    publicName: 'List.SelectionActionBar',
    propTypeName: 'ListSelectionActionBarProps',
    family: 'List multi-selection',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/multiSelection.ts',
    sharedSymbol: 'createHappierListMultiSelectionStore',
    pluginOwner: { module: 'components/ListMultiSelection.tsx', symbol: 'ListSelectionActionBar' },
    coreConsumers: ['components/sessions/shell/selection/SessionListSelectionContext.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/list/BulkActionBar.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no bulk-action node; a declarative surface reaches bulk work through Actions.' },
  },
  {
    publicName: 'Heading',
    propTypeName: 'HeadingProps',
    family: 'Heading',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierHeading',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Heading' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['Heading as PluginHeading'],
    declarative: { kind: 'not-applicable', reason: 'V2 text/group nodes carry heading semantics without a heading node.' },
  },
  {
    publicName: 'Label',
    propTypeName: 'LabelProps',
    family: 'Label',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierLabel',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Label' },
    coreConsumers: ['components/sessions/actions/ActionInputFields.tsx'],
    coreAdapter: { module: 'presentation/form/Fields.tsx', symbol: 'HappierField' },
    corePresentationMechanism: { module: 'presentation/form/InputField.tsx', symbol: 'HappierInputField' },
    devMountSymbols: ['Label as PluginLabel'],
    declarative: { kind: 'not-applicable', reason: 'V2 field/group labels are projected by their owning adapters.' },
  },
  {
    publicName: 'Divider',
    propTypeName: 'DividerProps',
    family: 'Divider',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierDivider',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Divider' },
    coreConsumers: ['components/ui/lists/Item.tsx'],
    devMountSymbols: ['Divider as PluginDivider'],
    declarative: { kind: 'not-applicable', reason: 'V2 sections own row separation; there is no free divider node.' },
  },
  {
    publicName: 'Badge',
    propTypeName: 'BadgeProps',
    family: 'Badge',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierBadge',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Badge' },
    // StatusPill is core's semantic adapter over the one status-chrome geometry (plan 70 §3 CONSOLIDATE).
    coreConsumers: ['components/profiles/ProfileRequirementsBadge.tsx', 'components/ui/status/StatusPill.tsx'],
    devMountSymbols: ['Badge as PluginBadge'],
    declarative: { kind: 'not-applicable', reason: 'V2 has no badge node.' },
  },
  {
    publicName: 'Metadata',
    propTypeName: 'MetadataProps',
    family: 'Metadata',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierMetadata',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Metadata' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['Metadata as PluginMetadata'],
    declarative: { kind: 'node', node: 'metadata', rendererSymbol: 'HappierMetadata' },
  },
  {
    publicName: 'Metric',
    propTypeName: 'MetricProps',
    family: 'Data metric',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/data/Metric.tsx',
    sharedSymbol: 'HappierDataMetric',
    pluginOwner: { module: 'components/Data.tsx', symbol: 'Metric' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['Metric as PluginMetric'],
    declarative: { kind: 'node', node: 'metric', rendererSymbol: 'HappierDataMetric' },
  },
  {
    publicName: 'DataRows',
    propTypeName: 'DataRowsProps',
    family: 'Data rows',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/data/DataRows.tsx',
    sharedSymbol: 'HappierDataRows',
    pluginOwner: { module: 'components/Data.tsx', symbol: 'DataRows' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['DataRows as PluginDataRows'],
    declarative: { kind: 'node', node: 'rows', rendererSymbol: 'HappierDataRows' },
  },
  {
    publicName: 'DataTable',
    propTypeName: 'DataRowsProps',
    family: 'Data table',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/data/DataRows.tsx',
    sharedSymbol: 'HappierDataTable',
    pluginOwner: { module: 'components/Data.tsx', symbol: 'DataTable' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['DataTable as PluginDataTable'],
    declarative: { kind: 'node', node: 'table', rendererSymbol: 'HappierDataTable' },
  },
  {
    publicName: 'Chart',
    propTypeName: 'ChartProps',
    family: 'Data chart',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/data/Chart.tsx',
    sharedSymbol: 'HappierDataChart',
    pluginOwner: { module: 'components/Data.tsx', symbol: 'Chart' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    devMountSymbols: ['Chart as PluginChart'],
    declarative: { kind: 'node', node: 'chart', rendererSymbol: 'HappierDataChart' },
  },
  {
    publicName: 'Link',
    propTypeName: 'LinkProps',
    family: 'Link',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierLink',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Link' },
    coreConsumers: ['components/settings/providers/ProviderExternalLinkItem.tsx'],
    devMountSymbols: ['Link as PluginLink'],
    declarative: { kind: 'not-applicable', reason: 'External opening remains an Action/host capability, not declarative raw URL navigation.' },
  },
  {
    publicName: 'Progress',
    propTypeName: 'ProgressProps',
    family: 'Progress',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierProgress',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Progress' },
    coreConsumers: ['components/browser/BrowserLoadProgressBar.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Progress as PluginProgress'],
    declarative: { kind: 'not-applicable', reason: 'V2 status carries copy but has no numeric progress node.' },
  },
  {
    publicName: 'QRCode',
    propTypeName: 'QRCodeProps',
    family: 'Host-rendered QR code',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/Content.tsx', symbol: 'QRCode' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/channels/src/ui/renderSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'QR payloads stay on the mounted host renderer and always retain an accessible textual twin.' },
  },
  {
    publicName: 'Banner',
    propTypeName: 'BannerProps',
    family: 'Banner',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Foundation.tsx',
    sharedSymbol: 'HappierBanner',
    pluginOwner: { module: 'components/Foundation.tsx', symbol: 'Banner' },
    coreConsumers: ['components/sessions/shell/view/WarningActionBanner.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Banner as PluginBanner'],
    declarative: { kind: 'not-applicable', reason: 'V2 state/status nodes are adapted to banner semantics only where their host placement owns it.' },
  },
  {
    publicName: 'Icon',
    propTypeName: 'IconProps',
    family: 'Icon',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Icon.ts',
    sharedSymbol: 'resolveHappierIconSize',
    pluginOwner: { module: 'components/Icon.tsx', symbol: 'Icon' },
    coreConsumers: ['components/ui/icons/Icon.tsx'],
    devMountSymbols: ['Icon as PluginIcon'],
    declarative: { kind: 'not-applicable', reason: 'Declarative descriptors carry only host-owned semantic icon facts.' },
  },
  ...([
    ['Image', 'ImageProps'],
    ['BrandMark', 'BrandMarkProps'],
  ] as const).map(([publicName, propTypeName]) => ({
    publicName,
    propTypeName,
    family: `Image and brand ${publicName}`,
    disposition: 'required' as const,
    proofTier: 'behavior-owning' as const,
    phase: 'in-progress' as const,
    publiclyExported: true,
    sharedModule: 'presentation/content/Image.tsx',
    sharedSymbol: publicName === 'Image' ? 'resolveHappierImagePixels' : 'HappierBrandMark',
    pluginOwner: { module: 'components/Image.tsx', symbol: publicName },
    coreConsumers: publicName === 'Image'
      ? []
      : [
          'components/plugins/permissions/PluginPermissionGrantSheet.tsx',
          'components/ui/media/HappierBrandMark.tsx',
        ],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: publicName === 'Image' ? ['Image as PluginImage'] : ['BrandMark as PluginBrandMark'],
    declarative: { kind: 'not-applicable' as const, reason: 'Package images are admitted Resources, not arbitrary declarative URLs.' },
  })),
  {
    publicName: 'Markdown',
    propTypeName: 'MarkdownProps',
    family: 'Markdown',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/Markdown.tsx',
    sharedSymbol: 'HappierMarkdown',
    pluginOwner: { module: 'components/Content.tsx', symbol: 'Markdown' },
    coreConsumers: ['components/plugins/shared/declarativeNodes.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/scm-bitbucket/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['Markdown as PluginMarkdown'],
    declarative: { kind: 'node', node: 'markdown', rendererSymbol: 'HappierMarkdown' },
  },
  {
    publicName: 'StoredImage',
    propTypeName: 'StoredImageProps',
    family: 'Stored image',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/StoredImage.tsx',
    sharedSymbol: 'HappierStoredImage',
    pluginOwner: { module: 'components/StoredImage.tsx', symbol: 'StoredImage' },
    coreConsumers: [
      'components/sessions/media/SessionMediaInlineImages.tsx',
    ],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Session image reads require a mounted host; V2 has no stored-image node.' },
  },
  {
    publicName: 'CodeBlock',
    propTypeName: 'CodeBlockProps',
    family: 'Code',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/content/CodeBlock.ts',
    sharedSymbol: 'useHappierCodeBlockBehavior',
    pluginOwner: { module: 'components/Content.tsx', symbol: 'CodeBlock' },
    coreConsumers: ['components/ui/code/blocks/CodeBlockViewFrame.tsx'],
    corePresentationMechanism: { module: 'presentation/content/CodeBlock.ts', symbol: 'resolveHappierCodeBlockLayout' },
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: ['CodeBlock as PluginCodeBlock'],
    declarative: { kind: 'not-applicable', reason: 'Preview V2 has Markdown but no standalone code-block node.' },
  },
  {
    publicName: 'ContentPreview',
    propTypeName: 'ContentPreviewProps',
    family: 'Content preview',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/CollapsibleBody.tsx',
    sharedSymbol: 'HappierCollapsibleBody',
    pluginOwner: { module: 'components/ContentPreview.tsx', symbol: 'ContentPreview' },
    coreConsumers: [],
    // Actual author consumer: packages/triage-sources/src/ui/textPreview.tsx, reached by the installed
    // scm-github/scm-gitlab/sentry/posthog/jira detailStory/activityTimeline consumers. This shared
    // author module is not an exact direct plugin-surface render, so it does not claim graduation.
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The author supplies reading content and disclosure labels; V2 has no clipped-preview node.' },
  },
  {
    publicName: 'ReturnedArtifactPreview',
    propTypeName: 'ReturnedArtifactPreviewProps',
    family: 'Returned Artifact preview',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ReturnedArtifactPreview.tsx',
    sharedSymbol: 'ReturnedArtifactPreview',
    pluginOwner: { module: 'components/ReturnedArtifactPreview.tsx', symbol: 'ReturnedArtifactPreview' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The host opens each returned edition for the current reader; V2 has no such node.' },
  },
  {
    publicName: 'DiffViewer',
    propTypeName: 'DiffViewerProps',
    family: 'Read-only unified diff',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/DiffViewer.ts',
    sharedSymbol: 'resolveHappierDiffViewerRequest',
    pluginOwner: { module: 'components/Content.tsx', symbol: 'DiffViewer' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/scm-github/src/ui/detail/filesList.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Diff bodies are live provider content, not declarative document nodes.' },
  },
  {
    publicName: 'ChangedFilesReview',
    propTypeName: 'ChangedFilesReviewProps',
    family: 'Read-only changed-files review',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/ChangedFilesReview.ts',
    sharedSymbol: 'resolveHappierChangedFilesReviewRequest',
    pluginOwner: { module: 'components/ChangedFilesReview.tsx', symbol: 'ChangedFilesReview' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    // GitHub and the shared Triage file list now compose public List and DiffViewer.
    // This retained adapter has no maintained exact public consumer, so it stays in progress.
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Changed files and their diffs are live source content, not declarative document nodes.' },
  },
  {
    publicName: 'MarkdownEditor',
    propTypeName: 'MarkdownEditorProps',
    family: 'Markdown editor',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/MarkdownEditor.ts',
    sharedSymbol: 'resolveHappierMarkdownEditorRequest',
    pluginOwner: { module: 'components/MarkdownEditor.tsx', symbol: 'MarkdownEditor' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/taskFields.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Editable Markdown is live author state, not a declarative document node.' },
  },
  {
    publicName: 'MarkdownEditorModeToggle',
    propTypeName: 'MarkdownEditorModeToggleProps',
    family: 'Markdown editor',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/MarkdownEditor.ts',
    sharedSymbol: 'HappierMarkdownEditorModeControl',
    pluginOwner: { module: 'components/MarkdownEditor.tsx', symbol: 'MarkdownEditorModeToggle' },
    // The editor publishes its one mode state through the control; the host's toggle reads it there.
    coreConsumers: ['components/ui/markdown/editor/markdownEditModeControl.ts'],
    // The New task footer (Triage) is its first product consumer; until it lands the toggle stays in progress.
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The Rich / Raw choice belongs to a live editor, not a declarative document node.' },
  },
  {
    publicName: 'CodeEditor',
    propTypeName: 'CodeEditorProps',
    family: 'Code editor',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/CodeEditor.ts',
    sharedSymbol: 'CodeEditorProps',
    pluginOwner: { module: 'components/CodeEditor.tsx', symbol: 'CodeEditor' },
    coreConsumers: [],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderCodeEditor' },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: { module: 'components/ui/code/editor/CodeEditor.tsx', symbol: 'CodeEditor', callbackSymbol: 'renderCodeEditor' },
    },
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/database-workbench/src/ui/surface/DatabaseConsole.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The editor binds a live document and platform editor commands.' },
  },
  {
    publicName: 'ValueChange',
    propTypeName: 'ValueChangeProps',
    family: 'Value change',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // Only the Database Workbench draws it; no core screen does, so do not claim graduation.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ValueChange.tsx',
    sharedSymbol: 'ValueChange',
    pluginOwner: { module: 'components/ValueChange.tsx', symbol: 'ValueChange' },
    coreConsumers: [],
    devMountSymbols: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/database-workbench/src/ui/surface/StagedChanges.tsx' },
    declarative: { kind: 'not-applicable', reason: 'V2 has no value-change node.' },
  },
  {
    publicName: 'ValueChangeMark',
    propTypeName: 'ValueChangeMarkProps',
    family: 'Value change mark',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // Only the Database Workbench draws it; no core screen does, so do not claim graduation.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ValueChange.tsx',
    sharedSymbol: 'ValueChangeMark',
    pluginOwner: { module: 'components/ValueChange.tsx', symbol: 'ValueChangeMark' },
    coreConsumers: [],
    devMountSymbols: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/database-workbench/src/ui/surface/RelationData.tsx' },
    declarative: { kind: 'not-applicable', reason: 'V2 has no staged-cell node.' },
  },
  {
    publicName: 'FlowSheet',
    propTypeName: 'FlowSheetProps',
    family: 'Host-mediated flow sheet',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/FlowSheet.tsx', symbol: 'FlowSheet' },
    coreConsumers: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/design/src/ui/native/DesignCreateFolderSheet.tsx' },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: { module: 'components/plugins/surfaces/PluginFlowSheet.tsx', symbol: 'PluginFlowSheet', callbackSymbol: 'renderFlowSheet' },
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no flow-sheet node; the mounted surface owns its body and footer.' },
  },
  ...[
    {
      publicName: 'ShareConnectedPeoplePrompt',
      module: 'components/ShareConnectedPeoplePrompt.tsx',
      sharedModule: 'components/useShareSheetHost.ts',
      sharedSymbol: 'useShareSheetHost',
      coreConsumers: [],
    },
    {
      publicName: 'ShareGrantRow',
      module: 'components/ShareGrantRow.tsx',
      sharedModule: 'presentation/sharing/ShareGrantRow.tsx',
      sharedSymbol: 'HappierShareGrantRow',
      coreConsumers: ['components/sharing/machines/machineShareAdapter.tsx'],
    },
    {
      publicName: 'ShareHelp',
      module: 'components/buildShareSheetSelectionStep.tsx',
      sharedModule: 'presentation/sharing/ShareSheet.tsx',
      sharedSymbol: 'HappierShareHelp',
      coreConsumers: [],
    },
    {
      publicName: 'ShareLevelControl',
      module: 'components/ShareGrantRow.tsx',
      sharedModule: 'presentation/sharing/ShareGrantRow.tsx',
      sharedSymbol: 'HappierShareLevelControl',
      coreConsumers: ['components/sharing/machines/machineShareAdapter.tsx'],
    },
    {
      publicName: 'SharePrincipalVisual',
      module: 'components/buildShareSheetSelectionStep.tsx',
      sharedModule: 'components/useShareSheetHost.ts',
      sharedSymbol: 'useShareSheetHost',
      coreConsumers: ['components/sharing/machines/machineShareAdapter.tsx'],
    },
    {
      publicName: 'ShareRowAction',
      module: 'components/ShareGrantRow.tsx',
      sharedModule: 'presentation/sharing/ShareGrantRow.tsx',
      sharedSymbol: 'HappierShareRowAction',
      coreConsumers: ['components/sharing/machines/machineShareAdapter.tsx'],
    },
    {
      publicName: 'ShareSheet',
      module: 'components/ShareSheet.tsx',
      sharedModule: 'presentation/sharing/ShareSheet.tsx',
      sharedSymbol: 'HappierShareSheet',
      coreConsumers: ['components/sharing/secrets/SavedSecretShareSheet.tsx'],
    },
  ].map((entry): GraduatedFamily => ({
    publicName: entry.publicName,
    propTypeName: entry.publicName === 'ShareSheet' ? 'ShareSheetProps' : `ComponentProps<typeof ${entry.publicName}>`,
    family: 'Sharing',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: entry.sharedModule,
    sharedSymbol: entry.sharedSymbol,
    pluginOwner: { module: entry.module, symbol: entry.publicName },
    coreConsumers: entry.coreConsumers,
    ...(entry.coreConsumers.length === 0 ? {} : {
      coreAdapter: { module: entry.module, symbol: entry.publicName },
    }),
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Mounted sharing controls consume the caller’s live grant and directory state.' },
  })),
  ...(['Popover', 'Menu', 'Dropdown', 'ContextMenu'] as const).map((publicName) => ({
    publicName,
    propTypeName: publicName === 'Popover' ? 'PopoverProps' : 'MenuProps',
    family: publicName === 'Popover' ? 'Popover' : 'Menu',
    disposition: 'required' as const,
    proofTier: 'behavior-owning' as const,
    phase: 'graduated' as const,
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Menu.ts',
    sharedSymbol: publicName === 'Popover' ? 'resolveHappierPopoverPlacement' : 'useHappierMenuInteraction',
    pluginOwner: { module: 'components/Overlay.tsx', symbol: publicName },
    coreConsumers: [publicName === 'Popover'
      ? 'components/ui/popover/Popover.tsx'
      : 'components/ui/forms/dropdown/useSelectableMenu.ts'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx',
    },
    devMountSymbols: [`${publicName} as Plugin${publicName}`],
    declarative: { kind: 'not-applicable' as const, reason: 'Overlay nodes remain semantic ActionPanel/Select adapters, not arbitrary portal content.' },
  })),
  {
    publicName: 'HostedAnchoredMenu',
    propTypeName: 'HostedAnchoredMenuProps',
    family: 'Menu',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Menu.ts',
    sharedSymbol: 'useHappierMenuInteraction',
    pluginOwner: { module: 'components/Overlay.tsx', symbol: 'HostedAnchoredMenu' },
    // The hosted drag chooser consumes this adapter internally; that is not
    // an independent public product-consumer or loaded-platform graduation proof.
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The hosted drag chooser anchors a native dialog; MenuRows delegates choices to the existing Menu interaction owner.' },
  },
  {
    publicName: 'Checkbox',
    propTypeName: 'CheckboxProps',
    family: 'Checkbox',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Pressable.tsx',
    sharedSymbol: 'HappierPressable',
    pluginOwner: { module: 'components/Checkbox.tsx', symbol: 'Checkbox' },
    coreConsumers: [],
    devMountSymbols: [],
    // The real host lends SelectionCheckGlyph through renderCheckboxMark;
    // a public external-author vertical has not yet qualified graduation.
    declarative: { kind: 'not-applicable', reason: 'Checkbox is an author-controlled selection control; declarative field booleans use Toggle.' },
  },
  {
    publicName: 'Form',
    propTypeName: 'FormProps',
    family: 'Form root',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    // FormRoot owns the public callback-to-pending projection. Happier core's
    // Action form has a different producer, but consumes the same semantic
    // pending resolver rather than maintaining a parallel editability rule.
    sharedModule: 'presentation/form/Fields.tsx',
    sharedSymbol: 'resolveHappierFormPending',
    pluginOwner: { module: 'components/Form.tsx', symbol: 'FormRoot' },
    coreConsumers: ['components/plugins/actions/ActionInputFormModal.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx',
    },
    devMountSymbols: ['Form as PluginForm'],
    declarative: {
      kind: 'not-applicable',
      reason: 'Declarative settings fields consume the shared field controls; they do not own an author callback form root.',
    },
  },
  ...([
    ['Field', 'FieldProps', 'Field', 'field'],
    ['TextField', 'TextFieldProps', 'TextField', 'field'],
    ['Toggle', 'ToggleProps', 'Toggle', 'field'],
    ['Select', 'SelectProps', 'Select', 'field'],
    ['ValidationMessage', 'ValidationMessageProps', 'ValidationMessage', 'field'],
    ['Form.Field', 'FieldProps', 'Field', 'field'],
    ['Form.TextField', 'TextFieldProps', 'TextField', 'field'],
    ['Form.Toggle', 'ToggleProps', 'Toggle', 'field'],
    ['Form.Select', 'SelectProps', 'Select', 'field'],
    ['Form.ValidationMessage', 'ValidationMessageProps', 'ValidationMessage', 'field'],
    ['Form.Actions', 'FormActionsProps', 'FormActions', 'field'],
  ] as const).map(([publicName, propTypeName, symbol, node]) => ({
    publicName,
    propTypeName,
    family: `Form ${publicName}`,
    disposition: 'required' as const,
    proofTier: 'behavior-owning' as const,
    phase: 'graduated' as const,
    publiclyExported: true,
    // D6: a Toggle is the one shared switch that Happier core's Switch
    // adapters (web and native) render too; core's action/declarative forms
    // reach it through HappierToggle. Its former core-local web drawing is gone.
    sharedModule: symbol === 'Toggle' ? 'presentation/form/Switch.tsx' : 'presentation/form/Fields.tsx',
    sharedSymbol: symbol === 'FormActions'
        ? 'HappierFormActions'
        : symbol === 'Toggle' ? 'HappierSwitch' : `Happier${symbol}`,
    pluginOwner: { module: 'components/Form.tsx', symbol },
    coreConsumers: symbol === 'ValidationMessage'
      ? ['components/plugins/surfaces/DeclarativePluginSurface.tsx']
      : symbol === 'FormActions'
      ? ['components/plugins/surfaces/DeclarativePluginSurface.tsx', 'components/ui/lists/SectionButtonRow.tsx']
      : symbol === 'Toggle'
        ? ['components/ui/forms/Switch.web.tsx', 'components/ui/forms/Switch.tsx']
        : ['components/sessions/actions/ActionInputFields.tsx'],
    ...(['Field', 'TextField', 'Select'].includes(symbol)
      ? { coreAdapter: { module: 'presentation/form/InputField.tsx', symbol: 'HappierInputField' } }
      : {}),
    ...(symbol === 'Toggle'
      ? {
          deletedCoreDuplicates: [
            { path: 'components/ui/forms/Switch.web.tsx', symbol: 'TRACK_WIDTH' },
            { path: 'components/ui/forms/Switch.web.tsx', symbol: 'THUMB_TRANSITION' },
          ],
        }
      : {}),
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/browser.tsx',
    },
    devMountSymbols: ['Form as PluginForm'],
    declarative: { kind: 'node' as const, node, rendererSymbol: 'context.renderField' },
  })),
  {
    publicName: 'Tabs',
    propTypeName: 'TabsProps',
    family: 'Tabs',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/navigation/Tabs.tsx',
    sharedSymbol: 'resolveHappierTabKeySelection',
    pluginOwner: { module: 'components/Tabs.tsx', symbol: 'TabsRoot' },
    coreConsumers: ['components/ui/navigation/SegmentedTabBar.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/browser.tsx',
    },
    devMountSymbols: ['Tabs as PluginTabs'],
    declarative: { kind: 'not-applicable', reason: 'Preview has no declarative Tabs node without a positive document consumer.' },
  },
  {
    publicName: 'Tabs.Item',
    propTypeName: 'TabsItemProps',
    family: 'Tabs',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/navigation/Tabs.tsx',
    sharedSymbol: 'resolveHappierTabKeySelection',
    pluginOwner: { module: 'components/Tabs.tsx', symbol: 'TabsItem' },
    coreConsumers: ['components/ui/navigation/SegmentedTabBar.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/browser.tsx',
    },
    devMountSymbols: ['Tabs as PluginTabs'],
    declarative: { kind: 'not-applicable', reason: 'Preview has no declarative Tabs node without a positive document consumer.' },
  },
  {
    publicName: 'WidgetSurface',
    propTypeName: 'WidgetSurfaceProps',
    family: 'Host-mediated widget area',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/WidgetSurface.tsx', symbol: 'WidgetSurface' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'node', node: 'widgetArea', rendererSymbol: 'context.renderWidgetArea' },
  },
  {
    publicName: 'TargetedSurface',
    propTypeName: 'TargetedSurfaceProps',
    family: 'Targeted embedded surface',
    disposition: 'required',
    // Triage's source-detail region is the maintained consumer: the aggregate
    // owns the common header and lends the exact typed contribution handle plus
    // the published detail-role input to this component, and the source's own
    // renderer mounts beneath it. That closes the author half; graduation still
    // waits on the same packed-platform evidence Progress and BrandMark wait on.
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/TargetedSurface.tsx', symbol: 'TargetedSurface' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/region.tsx',
    },
    // A dev-gallery mount would have to invent an admitted contributor,
    // point/protocol epoch and renderer chain; §8.2 forbids crediting this
    // family from a gallery, so the real mount above is the only proof.
    devMountSymbols: [],
    declarative: { kind: 'mounted-node', node: 'targetedSurface', bridgeSymbol: 'renderTargetedSurface' },
    hostComposition: {
      adapter: {
        module: 'components/plugins/surfaces/TargetedPluginSurfaceHost.tsx',
        symbol: 'TargetedPluginSurfaceHost',
      },
      physicalHost: {
        module: 'components/plugins/surfaces/PluginSurfaceHost.tsx',
        symbol: 'PluginSurfaceHost',
        callbackSymbol: 'renderMountedTargetedSurface',
      },
    },
  },
  ...([
    ['SessionProvider', 'SessionProviderProps'],
    ['SessionTranscript', 'SessionPartProps'],
    ['SessionComposer', 'SessionPartProps'],
    ['SessionChat', 'SessionChatProps'],
  ] as const).map(([publicName, propTypeName]) => ({
    publicName,
    propTypeName,
    family: 'Host-mediated Session',
    disposition: 'required' as const,
    // The app's one Session implementation renders every part through the private
    // `renderSessionPart` bridge; plugin-ui never draws a transcript or composer. It graduates with
    // the loaded-platform proof, like the other host-mediated families.
    proofTier: 'behavior-owning' as const,
    phase: 'in-progress' as const,
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/Session.tsx', symbol: publicName },
    // The host implements the shared renderSessionPart contract rather than calling the plugin hook.
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderSessionPart' },
    positiveConsumer: publicName === 'SessionChat'
      ? { kind: 'plugin-surface' as const, pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/sessionPanel.tsx' }
      : {
        kind: 'external-author-reference' as const,
        pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx',
      },
    devMountSymbols: [],
    declarative: {
      kind: 'not-applicable' as const,
      reason: 'A live Session is host product composition; hosted and declarative realms use the embed route.',
    },
  })),
  {
    publicName: 'TaskPersonTop',
    propTypeName: 'TaskPersonTopProps',
    family: 'Host-mediated Task person',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/TaskPersonTop.tsx', symbol: 'TaskPersonTop' },
    // The App draws people, access and taking a Task; plugin-ui only shows what the page says instead without it.
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderTaskPersonTop' },
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/taskStory.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'People and access on a Task are host product composition.' },
  },
  {
    publicName: 'TaskWorkerScreens',
    propTypeName: 'TaskWorkerScreensProps',
    family: 'Host-mediated Task workers',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/TaskWorkerScreens.tsx', symbol: 'TaskWorkerScreens' },
    // The App draws each Session and what a reader may see of it; plugin-ui only shows what the page says instead without it.
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderTaskWorkerScreens' },
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/job/JobTop.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'A live Session is host product composition.' },
  },
  {
    publicName: 'ApprovalPendingNotice',
    propTypeName: 'ApprovalPendingNoticeProps',
    family: 'Approval pending notice',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/ApprovalPendingNotice.tsx',
    sharedSymbol: 'HappierApprovalPendingNotice',
    pluginOwner: { module: 'components/ApprovalPendingNotice.tsx', symbol: 'ApprovalPendingNotice' },
    coreConsumers: ['components/approvals/ActionApprovalPendingNotice.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Opening an approval is a host navigation; V2 has no approval-notice node.' },
  },
  {
    publicName: 'ApprovalPrompt',
    propTypeName: 'ApprovalPromptProps',
    family: 'Approval prompt',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/ApprovalPromptChrome.tsx',
    sharedSymbol: 'HappierApprovalPromptChrome',
    pluginOwner: { module: 'components/ApprovalPrompt.tsx', symbol: 'ApprovalPrompt' },
    coreConsumers: ['components/tools/shell/approvals/ApprovalPromptChrome.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Approval decisions require the host approval owner; V2 has no approval-prompt node.' },
  },
  {
    publicName: 'ApprovalFields',
    propTypeName: 'ApprovalFieldsProps',
    family: 'Approval fields',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/ApprovalFields.tsx',
    sharedSymbol: 'HappierApprovalFields',
    pluginOwner: { module: 'components/ApprovalFields.tsx', symbol: 'ApprovalFields' },
    coreConsumers: ['components/approvals/ActionApprovalFieldsCard.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/approvalFieldsSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Reviewed arguments and decision authority remain caller-owned; V2 has no approval-fields node.' },
  },
  {
    publicName: 'Timeline',
    propTypeName: 'TimelineProps',
    family: 'Timeline',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/Timeline.tsx',
    sharedSymbol: 'Timeline',
    pluginOwner: { module: 'components/Timeline.tsx', symbol: 'Timeline' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no timeline node; authors supply ordered executable row content.' },
  },
  {
    publicName: 'LogLine',
    propTypeName: 'LogLineProps',
    family: 'Log line',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/LogLine.tsx',
    sharedSymbol: 'LogLine',
    pluginOwner: { module: 'components/LogLine.tsx', symbol: 'LogLine' },
    // Captured lines reach it inside CapturedLogLines; the App's service logs render it directly.
    coreConsumers: ['components/machines/services/MachineServiceLogs.tsx'],
    coreAdapter: { module: 'components/LogLine.tsx', symbol: 'LogLine' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no log node; native and captured log sources own their lines and pass them as rows.' },
  },
  {
    publicName: 'WidgetPresentationProvider',
    propTypeName: 'WidgetPresentationProviderProps',
    family: 'Widget presentation context',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/WidgetPresentation.tsx',
    sharedSymbol: 'WidgetPresentationProvider',
    pluginOwner: { module: 'components/WidgetPresentation.tsx', symbol: 'WidgetPresentationProvider' },
    coreConsumers: ['components/widgets/frame/WidgetFrame.tsx'],
    coreAdapter: { module: 'components/WidgetPresentation.tsx', symbol: 'WidgetPresentationProvider' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The provider carries mounted widget geometry; V2 content consumes those facts rather than declaring them.' },
  },
  {
    publicName: 'Step',
    propTypeName: 'StepProps',
    family: 'Story step',
    disposition: 'required',
    // The Triage detail's story rail and every source's Overview panel draw
    // their numbered and checks-state steps through this one owner. No core
    // screen draws a story rail yet, so it stays short of graduation.
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/Step.tsx',
    sharedSymbol: 'HappierStep',
    pluginOwner: { module: 'components/Step.tsx', symbol: 'Step' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/storyRail.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no story-step node; a declarative surface has no story rail consumer.' },
  },
  {
    publicName: 'SelectionTiles',
    propTypeName: 'SelectionTilesProps',
    family: 'Selection tiles',
    disposition: 'required',
    // Card and visual choice tiles: selection, radio/checkbox semantics, the
    // roving keyboard and the selection ring live in one presentation owner
    // that Happier core's settings pickers and this adapter both render. It
    // stays short of graduation until a maintained plugin page consumes it.
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/form/SelectionTiles.tsx',
    sharedSymbol: 'HappierSelectionTiles',
    pluginOwner: { module: 'components/SelectionTiles.tsx', symbol: 'SelectionTiles' },
    coreConsumers: ['components/ui/forms/SelectionTiles.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no choice-tile node; a visual preview is an executable React element a declarative document cannot carry.' },
  },
  {
    publicName: 'ThemePalettePreview',
    propTypeName: 'ThemePalettePreviewProps',
    family: 'Theme preview',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/form/ThemePalettePreview.tsx',
    sharedSymbol: 'ThemePalettePreview',
    pluginOwner: { module: 'components/ThemePalettePreview.ts', symbol: 'ThemePalettePreview' },
    coreConsumers: ['components/settings/appearance/ThemeModePreview.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/themeSelectionTilesSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Theme palettes are supplied to executable React pickers, not a V2 node.' },
  },
  {
    publicName: 'Tree',
    propTypeName: 'TreeProps',
    family: 'Tree',
    disposition: 'required',
    // Plan 70 §5/§7: an author's own visible tree projection drawn with the shared tree row
    // (indent, the one turning disclosure chevron, mark/title/meta/trailing) and the shared tree
    // keyboard. Happier core's file trees (FilesystemBrowserRow and the repository/Git/path trees)
    // consume the same rhythm and disclosure owner. Short of graduation until a maintained plugin
    // page and the loaded-platform proof consume it.
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/navigation/TreeRow.tsx',
    sharedSymbol: 'HappierTreeRow',
    pluginOwner: { module: 'components/Tree.tsx', symbol: 'Tree' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no tree node; the tree is an executable author projection with its own keyboard.' },
  },
  {
    publicName: 'WidgetFrame',
    propTypeName: 'WidgetFrameProps',
    family: 'Widget frame',
    disposition: 'required',
    // Plan 70s2: the one widget frame (header grammar, body, footer, controlled viewer-local
    // disclosure) that Happier core's widget frame adapter also draws. Short of graduation until a
    // maintained plugin page and the loaded-platform proof consume it.
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/WidgetFrame.tsx',
    sharedSymbol: 'HappierWidgetFrame',
    pluginOwner: { module: 'components/WidgetFrame.tsx', symbol: 'WidgetFrame' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Declarative widgets render inside the host frame; there is no free frame node.' },
  },
  {
    publicName: 'SurfaceState',
    propTypeName: 'SurfaceStateProps',
    family: 'Surface state',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/state/SurfaceState.tsx',
    sharedSymbol: 'HappierSurfaceState',
    pluginOwner: { module: 'components/State.tsx', symbol: 'SurfaceState' },
    coreConsumers: ['components/ui/surfaces/SurfaceStateCard.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Declarative surfaces keep the V2 state node; the full composition is an RN author adapter.' },
  },
  {
    publicName: 'LinkDelivery',
    propTypeName: 'LinkDeliveryProps',
    family: 'Link delivery',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/sharing/LinkDelivery.tsx',
    sharedSymbol: 'HappierLinkDelivery',
    pluginOwner: { module: 'components/LinkDelivery.tsx', symbol: 'LinkDelivery' },
    coreConsumers: ['components/settings/teams/TeamLinkDelivery.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'A link handover needs host clipboard and QR ports; V2 has no link-delivery node.' },
  },
  ...(['SettingRow', 'SettingValueSlot', 'SettingStatusLine'] as const).map((publicName) => ({
    publicName,
    propTypeName: `${publicName}Props`,
    family: 'Setting row',
    disposition: 'required' as const,
    proofTier: 'simple' as const,
    phase: 'in-progress' as const,
    publiclyExported: true,
    sharedModule: 'presentation/form/SettingField.tsx',
    sharedSymbol: 'HappierSettingValueSlot',
    pluginOwner: { module: 'components/Setting.tsx', symbol: publicName },
    coreConsumers: ['components/settings/schemaFields/SchemaFieldRow.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable' as const, reason: 'Declared plugin settings render through the host settings renderer; these are custom-page anatomy.' },
  })),
  {
    publicName: 'EmptySlot',
    propTypeName: 'EmptySlotProps',
    family: 'Empty slot',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/state/EmptySlot.tsx',
    sharedSymbol: 'HappierEmptySlot',
    pluginOwner: { module: 'components/State.tsx', symbol: 'EmptySlot' },
    coreConsumers: ['components/ui/empty/EmptySlot.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'An empty layout slot belongs to its mounted widget area; V2 has no free slot node.' },
  },
  {
    publicName: 'FloatingFrame',
    propTypeName: 'FloatingFrameProps',
    family: 'Floating frame',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/FloatingFrame.tsx',
    sharedSymbol: 'FloatingFrame',
    pluginOwner: { module: 'components/FloatingFrame.tsx', symbol: 'FloatingFrame' },
    coreConsumers: ['components/sessions/viewer/SessionViewerHost.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/semanticSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The controlled frame contains executable author content; V2 has no free frame node.' },
  },
  {
    publicName: 'PageHeader',
    propTypeName: 'PageHeaderProps',
    family: 'Page header',
    disposition: 'required',
    // The title/purpose/meta/mark/actions layout, the gutter-or-title-row back
    // placement and the page type scale live in one presentation owner that
    // Happier core's PageHeader and this adapter both render. The Inspector page
    // is its maintained plugin consumer; packed/loaded platform proof is open.
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/PageHeader.tsx',
    sharedSymbol: 'HappierPageHeader',
    pluginOwner: { module: 'components/PageHeader.tsx', symbol: 'PageHeader' },
    coreConsumers: ['components/ui/layout/PageHeader.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no page-header node; host-rendered settings sit inside the host page chrome.' },
  },
  {
    publicName: 'ModalHeader',
    propTypeName: 'ModalHeaderProps',
    family: 'Modal header',
    disposition: 'required',
    // The title band and its phone rule (title keeps the close row, actions and subtitle move
    // beneath) live in one presentation owner that Happier core's ModalCardHeader also renders.
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/ModalHeader.tsx',
    sharedSymbol: 'HappierModalHeader',
    pluginOwner: { module: 'components/ModalHeader.tsx', symbol: 'ModalHeader' },
    coreConsumers: ['modal/components/card/ModalCardHeader.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no dialog-header node; host dialogs draw their own chrome.' },
  },
  {
    publicName: 'ListDetailLayout',
    propTypeName: 'ListDetailLayoutProps',
    family: 'List detail layout',
    disposition: 'required',
    // Measured list + detail geometry with retained pane identity; Happier
    // core's settings collections render the same owner.
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/ListDetailLayout.tsx',
    sharedSymbol: 'HappierListDetailLayout',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'ListDetailLayout' },
    coreConsumers: ['components/settings/shell/SettingsCollectionLayout.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no layout node beyond stack/group.' },
  },
  {
    publicName: 'Columns',
    propTypeName: 'ColumnsProps',
    family: 'Columns',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Columns.tsx',
    sharedSymbol: 'HappierColumns',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'Columns' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no layout node beyond stack/group.' },
  },
  {
    publicName: 'Column',
    propTypeName: 'ColumnProps',
    family: 'Columns',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/Columns.tsx',
    sharedSymbol: 'HappierColumn',
    pluginOwner: { module: 'components/Layout.tsx', symbol: 'Column' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no layout node beyond stack/group.' },
  },
  {
    publicName: 'Collection',
    propTypeName: 'CollectionProps',
    family: 'Collection',
    disposition: 'required',
    // One item anatomy drawn as table, list, board or grid. Its public virtualizer
    // prop feeds the existing List boundary, including card Lists; it does not
    // introduce another focus/selection/viewport owner. PRs & Issues and the
    // Plugins settings page consume the same public Collection adapter.
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/collection/collectionTable.ts',
    sharedSymbol: 'resolveHappierCollectionComposition',
    pluginOwner: { module: 'components/Collection.tsx', symbol: 'Collection' },
    coreConsumers: ['components/settings/plugins/collection/PluginsPageCollection.tsx'],
    coreAdapter: { module: 'components/Collection.tsx', symbol: 'Collection' },
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/shell/root.tsx',
    },
    devMountSymbols: ['CollectionPreviewSample'],
    declarative: { kind: 'not-applicable', reason: 'V2 has no collection node; a declarative surface uses List.' },
  },
  {
    publicName: 'CollectionAddMenu',
    propTypeName: 'CollectionAddMenuProps',
    family: 'Collection add menu',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // Core/author source mounts share one composition; loaded-platform and API gates remain separate.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionAddMenu.tsx',
    sharedSymbol: 'HappierCollectionAddMenu',
    pluginOwner: { module: 'components/CollectionAddMenu.tsx', symbol: 'CollectionAddMenu' },
    coreConsumers: ['components/ui/lists/collection/CollectionAddMenu.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/collectionAddMenuSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no collection-add-menu node; native and RNW authors supply held choices to the incumbent dropdown presenter.' },
  },
  {
    publicName: 'CollectionFilterMenu',
    propTypeName: 'CollectionFilterMenuProps',
    family: 'Collection filter menu',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // Core and plugin lists open the one filter menu; a maintained public product consumer is not yet recorded.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionConditionEditor.tsx',
    sharedSymbol: 'buildCollectionConditionMenu',
    pluginOwner: { module: 'components/CollectionConditionEditor.tsx', symbol: 'CollectionFilterMenu' },
    // Core lists open it through the same public adapter (`useCollectionConditionHeader`), not a core copy.
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no filter-menu node; controlled native surfaces consume the shared Collection condition model.' },
  },
  {
    publicName: 'CollectionLoadingRows',
    propTypeName: 'CollectionLoadingRowsProps',
    family: 'Collection loading rows',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/feedback/Skeleton.tsx',
    sharedSymbol: 'HappierSkeletonRows',
    pluginOwner: { module: 'components/Collection.tsx', symbol: 'CollectionLoadingRows' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Collection loading is composed by its mounted owner.' },
  },
  {
    publicName: 'CollectionToolbar',
    propTypeName: 'CollectionToolbarProps',
    family: 'Collection toolbar',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    // The public component owns composition; current core usage is dev-only.
    sharedModule: 'components/CollectionToolbar.tsx',
    sharedSymbol: 'CollectionToolbar',
    pluginOwner: { module: 'components/CollectionToolbar.tsx', symbol: 'CollectionToolbar' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no collection-toolbar node.' },
  },
  {
    publicName: 'FollowPolicyEditor',
    propTypeName: 'FollowPolicyEditorProps',
    family: 'Follow policy editor',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/FollowPolicyEditor.tsx',
    sharedSymbol: 'FollowPolicyEditor',
    pluginOwner: { module: 'components/FollowPolicyEditor.tsx', symbol: 'FollowPolicyEditor' },
    coreConsumers: ['components/sessions/follow/FollowPolicyEditorBinding.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Follow policy composition uses the public form and row owners.' },
  },
  {
    publicName: 'EndpointHeadersEditor',
    propTypeName: 'EndpointHeadersEditorProps',
    family: 'Endpoint headers editor',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/EndpointHeadersEditor.tsx',
    sharedSymbol: 'EndpointHeadersEditor',
    pluginOwner: { module: 'components/EndpointHeadersEditor.tsx', symbol: 'EndpointHeadersEditor' },
    coreConsumers: [
      'components/settings/providers/detail/ProviderConnectionDetailSections.tsx',
      'components/settings/providers/authoring/BuiltInProviderAuthoringView.tsx',
    ],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/endpointHeadersEditorSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Endpoint header layers compose the public row, field and disclosure owners.' },
  },
  {
    publicName: 'SheetMenu',
    propTypeName: 'SheetMenuProps',
    family: 'Sheet menu',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/Menu.ts',
    sharedSymbol: 'useHappierMenuInteraction',
    pluginOwner: { module: 'components/Overlay.tsx', symbol: 'SheetMenu' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no author-controlled sheet-menu node.' },
  },
  {
    publicName: 'TaskStatusGlyph',
    propTypeName: 'TaskStatusGlyphProps',
    family: 'Task status glyph',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/TaskStatusGlyph.tsx',
    sharedSymbol: 'TaskStatusGlyph',
    pluginOwner: { module: 'components/TaskStatusGlyph.tsx', symbol: 'TaskStatusGlyph' },
    coreConsumers: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/triage/src/ui/list/rows.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no task-status glyph node; Triage renders the public adapter.' },
  },
  {
    publicName: 'ProgressRing',
    propTypeName: 'ProgressRingProps',
    family: 'Progress ring',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/ProgressRing.tsx',
    sharedSymbol: 'ProgressRing',
    pluginOwner: { module: 'components/ProgressRing.tsx', symbol: 'ProgressRing' },
    coreConsumers: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/triage/src/ui/list/taskColumns.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no progress-ring node; Triage renders the public adapter.' },
  },
  {
    publicName: 'CheckStatusGlyph',
    propTypeName: 'CheckStatusGlyphProps',
    family: 'Check status glyph',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/status/StatusDot.tsx',
    sharedSymbol: 'HappierStatusDot',
    pluginOwner: { module: 'components/CheckStatusGlyph.tsx', symbol: 'CheckStatusGlyph' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no check-status node; forge CI surfaces render the public adapter.' },
  },
  {
    publicName: 'AnsiText',
    propTypeName: 'AnsiTextProps',
    family: 'ANSI text',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/ansiTokens.ts',
    sharedSymbol: 'tokenizeAnsiText',
    pluginOwner: { module: 'components/AnsiText.tsx', symbol: 'AnsiText' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no terminal-text node; the CI log viewer renders the public adapter.' },
  },
  ...[
    { name: 'HappierPublicProfile', consumer: 'PublicProfileEditor.tsx' },
    { name: 'HappierPublicProfileWidget', consumer: 'PublicProfileWidgetSurface.tsx' },
  ].map((entry): GraduatedFamily => ({
    publicName: entry.name,
    propTypeName: `ComponentProps<typeof ${entry.name}>`,
    family: entry.name,
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/account/PublicProfile.tsx',
    sharedSymbol: entry.name,
    pluginOwner: { module: 'components/PublicProfile.tsx', symbol: entry.name },
    coreConsumers: [`components/settings/account/publicProfile/${entry.consumer}`],
    coreAdapter: { module: 'components/PublicProfile.tsx', symbol: entry.name },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The public profile renderer consumes an admitted view, not a declarative page node.' },
  })),
  {
    publicName: 'HappierPublicProfileDataProvider',
    propTypeName: 'ComponentProps<typeof HappierPublicProfileDataProvider>',
    family: 'Public profile data projection',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/PublicProfile.tsx',
    sharedSymbol: 'HappierPublicProfileDataProvider',
    pluginOwner: { module: 'components/PublicProfile.tsx', symbol: 'HappierPublicProfileDataProvider' },
    coreConsumers: ['components/settings/account/publicProfile/PublicProfileWidgetSurface.tsx'],
    coreAdapter: { module: 'components/PublicProfile.tsx', symbol: 'HappierPublicProfileDataProvider' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The provider shares one admitted profile projection among mounted page/widget children; it has no declarative node or maintained exact public author consumer yet.' },
  },
  ...[
    { name: 'UsageMeterRow', module: 'data/UsageMeterRow.tsx', consumer: 'components/settings/connectedServices/usage/UsageMeterRow.tsx',
      publicConsumer: 'usageMeterSurface.tsx' },
    { name: 'OfferedChoices', module: 'interaction/OfferedChoices.tsx', consumer: 'components/tools/shell/permissions/PermissionFooterOfferedChoices.tsx',
      publicConsumer: 'offeredChoicesSurface.tsx' },
    { name: 'OfferedChoiceFeedbackInput', module: 'interaction/OfferedChoices.tsx', consumer: 'components/tools/shell/permissions/PermissionFeedbackInput.tsx' },
  ].map((entry): GraduatedFamily => ({
    publicName: entry.name,
    propTypeName: `${entry.name}Props`,
    family: entry.name,
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: `presentation/${entry.module}`,
    sharedSymbol: entry.name,
    pluginOwner: { module: `components/${entry.name === 'UsageMeterRow' ? 'UsageMeterRow' : 'OfferedChoices'}.tsx`, symbol: entry.name },
    coreConsumers: [entry.consumer],
    ...('publicConsumer' in entry ? { positiveConsumer: {
      kind: 'external-author-reference' as const,
      pathFromRepoRoot: `packages/plugin-ui/fixtures/external-authoring/src/${entry.publicConsumer}`,
    } } : {}),
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Callers supply admitted usage or permission-decision facts; these live controls are not declarative document nodes.' },
  })),
  // Theme adapters over the chart owners already consumed by core Usage. No
  // maintained plugin renders these exact public adapters yet, so they do not graduate.
  ...[
    { name: 'UsageDailyChart', module: 'UsageDailyChart.tsx', consumer: 'UsageDailyWidget.tsx' },
    { name: 'UsageRhythmChart', module: 'UsageRhythmChart.tsx', consumer: 'UsageRhythmWidget.tsx' },
    ...['UsagePeriodSummaryBody', 'UsageFootprintBody', 'UsageSourceCoverageBody'].map((name, index) => ({ name,
      module: 'UsageSummaryPanels.tsx', consumer: ['UsagePeriodSummaryWidget.tsx', 'UsageFootprintWidget.tsx', 'UsageSourcePanels.tsx'][index]! })),
    { name: 'UsageBreakdownsBody', module: 'UsageBreakdownsBody.tsx', consumer: 'UsageBreakdownsWidget.tsx' },
    { name: 'UsageOutcomesBody', module: 'UsageOutcomesBody.tsx', consumer: 'UsageOutcomesWidget.tsx' },
    { name: 'UsageRecapBody', module: 'UsageRecapBody.tsx', consumer: 'UsageRecapWidget.tsx' },
    ...['UsageNinetyPlanets', 'UsageStreakThread', 'UsageWeeksSkyline', 'UsageAroundThePeriod', 'UsageDaysOnSurface', 'UsageRingedByStreaks']
      .map(name => ({ name, module: 'UsageCalendarForms.tsx', consumer: 'UsagePlanetFamilyBodies.tsx' })),
    ...['UsageAgentMoons', 'UsageMachines', 'UsageProjects', 'UsageAtmosphere']
      .map(name => ({ name, module: 'UsagePlanetFamily.tsx', consumer: 'UsagePlanetFamilyBodies.tsx' })),
    { name: 'UsageSkyOfDays', module: 'UsageSkyOfDays.tsx' },
    { name: 'UsageWeekTide', module: 'UsageRhythmEncodings.tsx' },
    { name: 'UsageDaylight', module: 'UsageRhythmEncodings.tsx' },
    { name: 'UsageDayInAgents', module: 'UsageDayInAgents.tsx' },
    ...['UsageScore', 'UsageOrbit', 'UsageCrew', 'UsageAgentRiver', 'UsageShipped', 'UsageConstellation']
      .map(name => ({ name, module: 'UsageAgentsCharts.tsx' })),
    ...['UsagePlanetPortrait', 'UsagePersonalRecords', 'UsageSteeringTide', 'UsageRunLength']
      .map(name => ({ name, module: 'UsageWorkCharts.tsx' })),
  ].map((entry): GraduatedFamily => ({
    publicName: entry.name,
    propTypeName: `ComponentProps<typeof ${entry.name}>`,
    family: entry.name,
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: `presentation/usage/charts/${entry.module}`,
    sharedSymbol: entry.name,
    pluginOwner: { module: 'components/UsageCharts.tsx', symbol: entry.name },
    coreConsumers: [`components/settings/usage/widgets/${'consumer' in entry ? entry.consumer : 'UsageChartStyleBodies.tsx'}`],
    coreAdapter: { module: 'components/UsageCharts.tsx', symbol: entry.name },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Usage chart node; callers supply finite chart models and labels.' },
  })),
  {
    publicName: 'SocialNetworkMark',
    propTypeName: 'SocialNetworkMarkProps',
    family: 'Social network mark',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/SocialNetworkMark.tsx',
    sharedSymbol: 'HappierSocialNetworkMark',
    pluginOwner: { module: 'components/SocialNetworkMark.tsx', symbol: 'SocialNetworkMark' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'A brand glyph drawn in a row or byline slot; declarative documents name the network in text.' },
  },
  {
    publicName: 'SceneArt',
    propTypeName: 'SceneArtProps',
    family: 'Scene art',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/state/scenes.ts',
    sharedSymbol: 'resolveHappierScene',
    pluginOwner: { module: 'components/State.tsx', symbol: 'SceneArt' },
    coreConsumers: ['components/ui/empty/EmptyState.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Scene art requires the mounted host renderer; V2 has no standalone scene node.' },
  },
  {
    publicName: 'FreshnessLine',
    propTypeName: 'FreshnessLineProps',
    family: 'Freshness line',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/state/asOfTime.ts',
    sharedSymbol: 'resolveHappierFreshnessText',
    pluginOwner: { module: 'components/State.tsx', symbol: 'FreshnessLine' },
    coreConsumers: ['components/ui/surfaces/SurfaceFreshnessLine.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no retained-content freshness node.' },
  },
  {
    publicName: 'NavigationList',
    propTypeName: 'NavigationListProps',
    family: 'Navigation list',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionList.tsx',
    sharedSymbol: 'HappierCollectionList',
    pluginOwner: { module: 'components/NavigationList.tsx', symbol: 'NavigationListRoot' },
    coreConsumers: ['components/ui/lists/collection/CollectionList.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/channels/src/ui/glance/channelsGlance.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Navigation columns are mounted plugin surfaces; V2 has no navigation-list node.' },
  },
  {
    publicName: 'NavigationList.Group',
    propTypeName: 'NavigationListGroupProps',
    family: 'Navigation list group',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionList.tsx',
    sharedSymbol: 'HappierCollectionListGroupLabel',
    pluginOwner: { module: 'components/NavigationList.tsx', symbol: 'NavigationListGroup' },
    coreConsumers: ['components/ui/lists/collection/CollectionList.tsx'],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/channels/src/ui/glance/channelsGlance.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no navigation-list group node.' },
  },
  {
    publicName: 'NavigationList.Row',
    propTypeName: 'NavigationListRowProps',
    family: 'Navigation list row',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/List.tsx',
    sharedSymbol: 'HappierListItem',
    pluginOwner: { module: 'components/NavigationList.tsx', symbol: 'NavigationListRow' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/channels/src/ui/glance/channelsGlance.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no navigation-list row node.' },
  },
  // These adapters reach the host-owned carry/target lifecycle. Source adoption is proven;
  // loaded-platform graduation remains with the entity drag-and-drop integration boundary.
  ...[
    { publicName: 'DragSource', node: 'dragSource' as const },
    { publicName: 'DropTarget', node: 'dropTarget' as const },
  ].map((entry): GraduatedFamily => ({
    publicName: entry.publicName,
    propTypeName: `${entry.publicName}Props`,
    family: entry.publicName,
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/EntityDragDrop.tsx',
    sharedSymbol: entry.publicName,
    pluginOwner: { module: 'components/EntityDragDrop.tsx', symbol: entry.publicName },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/list/rows.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'node', node: entry.node, rendererSymbol: 'context.renderDragNode' },
  })),
  // Named exports are catalogued too. These record source ownership, not loaded-platform graduation.
  ...[
    { publicName: 'ReviewRunnerPicker', module: 'components/ReviewRunnerPicker.tsx', sharedModule: 'components/ReviewRunnerPicker.tsx', sharedSymbol: 'ReviewRunnerPicker' },
    { publicName: 'ConnectedAccountPurposeTargetChooser', module: 'components/ConnectedAccountPurposeTargetChooser.tsx', sharedModule: 'components/ConnectedAccountPurposeTargetChooser.tsx', sharedSymbol: 'ConnectedAccountPurposeTargetChooser' },
    { publicName: 'SessionQuestion', module: 'components/SessionQuestion.tsx', sharedModule: 'components/SessionQuestion.tsx', sharedSymbol: 'SessionQuestion' },
    { publicName: 'DetailPage', module: 'components/DetailsPane.tsx', sharedModule: 'components/DetailsPane.tsx', sharedSymbol: 'DetailPage' },
    { publicName: 'DetailsPane', module: 'components/DetailsPane.tsx', sharedModule: 'components/DetailsPane.tsx', sharedSymbol: 'DetailsPane' },
    { publicName: 'DetailsPaneFooter', module: 'components/DetailsPane.tsx', sharedModule: 'components/DetailsPane.tsx', sharedSymbol: 'DetailsPaneFooter' },
    { publicName: 'PaneHeaderContent', module: 'components/PaneHeaderContent.tsx', sharedModule: 'components/PaneHeaderContent.tsx', sharedSymbol: 'PaneHeaderContent' },
    { publicName: 'Avatar', module: 'components/Avatar.tsx', sharedModule: 'components/Avatar.tsx', sharedSymbol: 'Avatar' },
    { publicName: 'AgentCursor', module: 'components/Copresence.tsx', sharedModule: 'presentation/copresence/AgentCursor.tsx', sharedSymbol: 'HappierAgentCursor' },
    { publicName: 'PresenceCapsule', module: 'components/Copresence.tsx', sharedModule: 'presentation/copresence/PresenceCapsule.tsx', sharedSymbol: 'HappierPresenceCapsule' },
    { publicName: 'StatusCapsule', module: 'components/Copresence.tsx', sharedModule: 'presentation/status/StatusCapsule.tsx', sharedSymbol: 'HappierStatusCapsule' },
  ].map((entry): GraduatedFamily => ({
    publicName: entry.publicName,
    propTypeName: entry.publicName === 'DetailsPaneFooter'
      ? 'ComponentProps<typeof DetailsPaneFooter>' : `${entry.publicName}Props`,
    family: entry.publicName,
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: entry.sharedModule,
    sharedSymbol: entry.sharedSymbol,
    pluginOwner: { module: entry.module, symbol: entry.publicName },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'This mounted presentation uses the host binding; V2 has no corresponding node.' },
  })),
  {
    publicName: 'DetailsPaneOpenAsPageButton',
    propTypeName: 'DetailsPaneOpenAsPageButtonProps',
    family: 'Host-mediated details page action',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // The SDK author reference consumes this action; loaded Project and package gates remain pending.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/DetailsPaneOpenAsPageButton.tsx', symbol: 'DetailsPaneOpenAsPageButton' },
    coreConsumers: [
      'components/settings/plugins/PluginSettingsHomeScreen.tsx',
      'components/artifacts/ArtifactsBrowserScreen.tsx',
    ],
    coreAdapter: { module: 'components/DetailsPaneOpenAsPageButton.tsx', symbol: 'DetailsPaneOpenAsPageButton' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no page-expansion node; authored DetailsPane actions retain navigation through replacePageLocation.' },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationHost' },
      physicalHost: {
        module: 'components/ui/buttons/IconButton.tsx',
        symbol: 'IconButton',
        callbackSymbol: 'renderDetailsPaneOpenAsPageButton',
      },
    },
  },
  {
    publicName: 'SetupSteps',
    propTypeName: 'SetupStepsProps',
    family: 'Setup steps',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/SetupSteps.tsx',
    sharedSymbol: 'HappierSetupSteps',
    pluginOwner: { module: 'components/Setup.tsx', symbol: 'SetupSteps' },
    coreConsumers: ['components/ui/setupBlocks/SetupSteps.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no setup-steps node.' },
  },
  {
    publicName: 'LocalDateTimeField',
    propTypeName: 'LocalDateTimeFieldProps',
    family: 'Local date-time field',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/form/LocalDateTimeField.tsx',
    sharedSymbol: 'HappierLocalDateTimeField',
    pluginOwner: { module: 'components/Form.tsx', symbol: 'LocalDateTimeField' },
    coreConsumers: ['components/ui/dateTime/LocalDateTimeEditor.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no local date-time node.' },
  },
  {
    publicName: 'WidgetGlanceRow',
    propTypeName: 'WidgetGlanceRowProps',
    family: 'Widget glance row',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/WidgetGlanceRow.tsx',
    sharedSymbol: 'HappierWidgetGlanceRow',
    pluginOwner: { module: 'components/WidgetGlanceRow.tsx', symbol: 'WidgetGlanceRow' },
    coreConsumers: ['components/widgets/glance/WidgetGlanceRow.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no widget glance-row node.' },
  },
  {
    publicName: 'DiffStat',
    propTypeName: 'DiffStatProps',
    family: 'Diff stat',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/DiffStat.tsx',
    sharedSymbol: 'HappierDiffStat',
    pluginOwner: { module: 'components/DiffStat.tsx', symbol: 'DiffStat' },
    coreConsumers: ['components/workspaces/scm/DiffStat.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no diff-stat node.' },
  },
  {
    publicName: 'InlineCode',
    propTypeName: 'InlineCodeProps',
    family: 'Inline code',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/text/InlineCode.tsx',
    sharedSymbol: 'HappierInlineCode',
    pluginOwner: { module: 'components/InlineCode.tsx', symbol: 'InlineCode' },
    coreConsumers: ['components/ui/text/InlineCode.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 text nodes carry plain strings; inline code is composed by executable surfaces.' },
  },
  {
    publicName: 'ComposerStatusBadge',
    propTypeName: 'ComposerStatusBadgeProps',
    family: 'Composer status item',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/status/ComposerStatusBadge.tsx',
    sharedSymbol: 'HappierComposerStatusBadge',
    pluginOwner: { module: 'components/ComposerStatusBadge.tsx', symbol: 'ComposerStatusBadge' },
    coreConsumers: ['components/sessions/agentInput/status/AgentInputStatusBadge.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no composer status-item node.' },
  },
  {
    publicName: 'ThreadMessage',
    propTypeName: 'ThreadMessageProps',
    family: 'Authored thread message',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/ThreadMessage.tsx',
    sharedSymbol: 'HappierThreadMessage',
    pluginOwner: { module: 'components/ThreadMessage.tsx', symbol: 'ThreadMessage' },
    coreConsumers: ['components/discussions/DiscussionDetailsView.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/threadSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no authored thread-message node.' },
  },
  {
    publicName: 'ReplyQuote',
    propTypeName: 'ReplyQuoteProps',
    family: 'Reply source quote',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/ReplyQuote.tsx',
    sharedSymbol: 'HappierReplyQuote',
    pluginOwner: { module: 'components/ReplyQuote.tsx', symbol: 'ReplyQuote' },
    coreConsumers: ['components/ui/text/ReplyQuote.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/replyQuoteSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no reply-quote node; source admission is caller-owned.' },
  },
  {
    publicName: 'RowStatusLine',
    propTypeName: 'RowStatusLineProps',
    family: 'Row status line',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/status/RowStatusLine.tsx',
    sharedSymbol: 'HappierRowStatusLine',
    pluginOwner: { module: 'components/RowStatusLine.tsx', symbol: 'RowStatusLine' },
    coreConsumers: ['components/ui/status/RowStatusLine.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/rowStatusLineSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no row status node; the caller holds the operation state.' },
  },
  {
    publicName: 'HappierRequesterDisclosureContent',
    propTypeName: 'HappierRequesterDisclosureContentProps',
    family: 'Requester disclosure',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/RequesterDisclosureContent.tsx',
    sharedSymbol: 'HappierRequesterDisclosureContent',
    pluginOwner: { module: 'components/RequesterDisclosureContent.tsx', symbol: 'HappierRequesterDisclosureContent' },
    coreConsumers: ['components/machines/managed/RequesterDisclosure.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/requesterDisclosureSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no requester disclosure node; the caller supplies the model.' },
  },
  {
    publicName: 'SessionCard',
    propTypeName: 'SessionCardProps',
    family: 'Session card',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/SessionCard.tsx',
    sharedSymbol: 'SessionCard',
    pluginOwner: { module: 'components/SessionCard.tsx', symbol: 'SessionCard' },
    coreConsumers: [],
    positiveConsumer: {
      kind: 'plugin-surface',
      pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/linkedSessions.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Session card node; it reads a live Session through the mounted host.' },
  },
  {
    publicName: 'WorkerUpdateCard',
    propTypeName: 'WorkerUpdateCardProps',
    family: 'Run report card',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/WorkerUpdateCard.tsx', symbol: 'WorkerUpdateCard' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderWorkerUpdateCard' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Run report node; the host reads the retained report and draws its one card.' },
  },
  {
    publicName: 'AnchoredDiscussionThread',
    propTypeName: 'AnchoredDiscussionThreadProps',
    family: 'Anchored Discussion thread',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/AnchoredDiscussionThread.tsx', symbol: 'AnchoredDiscussionThread' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderAnchoredDiscussionThread' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Discussion node; keys, decryption and admission stay with the host Discussions owner.' },
  },
  {
    publicName: 'CommentWalk',
    propTypeName: 'CommentWalkProps',
    family: 'Comment walk',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/CommentWalk.tsx', symbol: 'CommentWalk' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderCommentWalk' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no walk node; the host draws its own one-by-one walk.' },
  },
  {
    publicName: 'BotFace',
    propTypeName: 'BotFaceProps',
    family: 'Bot face',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/BotFace.tsx', symbol: 'BotFace' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderBotFace' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Bot face node; the host draws the face and its motion.' },
  },
  {
    publicName: 'PageAsideColumns',
    propTypeName: 'PageAsideColumnsProps',
    family: 'Page layout',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/PageLayout.tsx', symbol: 'PageAsideColumns' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderPageAsideColumns' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no page column node; the host owns page geometry.' },
  },
  {
    publicName: 'PagePinnedBar',
    propTypeName: 'PagePinnedBarProps',
    family: 'Page layout',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/PageLayout.tsx', symbol: 'PagePinnedBar' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderPagePinnedBar' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no pinned bar node; the host owns page geometry.' },
  },
  {
    publicName: 'KeyboardStickyFooter',
    propTypeName: 'KeyboardStickyFooterProps',
    family: 'Page layout',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/PageLayout.tsx', symbol: 'KeyboardStickyFooter' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderKeyboardStickyFooter' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no keyboard footer node; the host owns keyboard avoidance.' },
  },
  {
    publicName: 'widgetFootprintBodyRows',
    propTypeName: 'ComponentProps<typeof widgetFootprintBodyRows>',
    family: 'Widget presentation',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/WidgetPresentation.tsx',
    sharedSymbol: 'widgetFootprintBodyRows',
    pluginOwner: { module: 'components/WidgetPresentation.tsx', symbol: 'widgetFootprintBodyRows' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'A pure size helper, not a node: it has no declarative form.' },
  },
  {
    publicName: 'CollectionSavedViewsStrip',
    propTypeName: 'CollectionSavedViewsStripProps',
    family: 'Collection spaces strip',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionSpacesStrip.tsx',
    sharedSymbol: 'HappierCollectionSpacesStrip',
    pluginOwner: { module: 'components/CollectionSavedViewsStrip.tsx', symbol: 'CollectionSavedViewsStrip' },
    coreConsumers: ['components/ui/lists/collection/CollectionSpacesStrip.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no saved-view node; selection, catalog and persistence stay with the caller.' },
  },
  {
    publicName: 'CollectionRowNeedsYouHighlight',
    propTypeName: 'CollectionRowNeedsYouHighlightProps',
    family: 'Collection row needs-you highlight',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionRowNeedsYouLayer.tsx',
    sharedSymbol: 'HappierCollectionRowNeedsYouLayer',
    pluginOwner: { module: 'components/CollectionRowNeedsYouHighlight.tsx', symbol: 'CollectionRowNeedsYouHighlight' },
    coreConsumers: ['components/ui/lists/collection/CollectionRowNeedsYouHighlight.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no row highlight node; the preference and motion facts stay with the host.' },
  },
  {
    publicName: 'AccountByline',
    propTypeName: 'AccountBylineProps',
    family: 'Account byline',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/account/AccountByline.tsx',
    sharedSymbol: 'HappierAccountByline',
    pluginOwner: { module: 'components/AccountByline.tsx', symbol: 'AccountByline' },
    coreConsumers: ['components/sessions/transcript/SessionMessageAccountByline.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/accountBylineSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no byline node; Account classification and access stay with Protocol and the host.' },
  },
  {
    publicName: 'ReturnedAnswerQuote',
    propTypeName: 'ReturnedAnswerQuoteProps',
    family: 'Returned answer quote',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/ReturnedAnswerQuote.tsx',
    sharedSymbol: 'HappierReturnedAnswerQuote',
    pluginOwner: { module: 'components/ReturnedAnswerQuote.tsx', symbol: 'ReturnedAnswerQuote' },
    coreConsumers: ['components/sessions/transcript/returnedAnswer/ReturnedAnswerQuote.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/returnedAnswerQuoteSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no returned-answer node; answer admission and the question read are caller-owned.' },
  },
  {
    publicName: 'MemoryDuplicateChoice',
    propTypeName: 'MemoryDuplicateChoiceProps',
    family: 'Memory duplicate choice',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/MemoryDuplicateChoice.tsx',
    sharedSymbol: 'HappierMemoryDuplicateChoice',
    pluginOwner: { module: 'components/MemoryDuplicateChoice.tsx', symbol: 'MemoryDuplicateChoice' },
    coreConsumers: ['components/memory/MemoryDocumentBody.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/memoryDuplicateChoiceSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no duplicate-choice node; the review, the write and its effect are caller-owned Actions.' },
    deletedCoreDuplicates: [{ path: 'components/memory/MemoryDocumentBody.tsx', symbol: 'compareRowChosen' }],
  },
  {
    publicName: 'CapabilityStatusChip',
    propTypeName: 'CapabilityStatusChipProps',
    family: 'Capability status chip',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/CapabilityStatusChip.tsx',
    sharedSymbol: 'HappierCapabilityStatusChip',
    pluginOwner: { module: 'components/Capabilities.tsx', symbol: 'CapabilityStatusChip' },
    coreConsumers: ['components/capabilities/status/CapabilityStatusChip.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Statuses carry handlers (their fix); the author composes the chip in a mounted surface.' },
  },
  {
    publicName: 'CapabilityFacts',
    propTypeName: 'CapabilityFactsProps',
    family: 'Capability facts line',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/capabilityFacts.tsx',
    sharedSymbol: 'HappierCapabilityFacts',
    pluginOwner: { module: 'components/Capabilities.tsx', symbol: 'CapabilityFacts' },
    coreConsumers: ['components/capabilities/facts/CapabilityFacts.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has metadata nodes; the capability facts vocabulary is a mounted composition.' },
    deletedCoreDuplicates: [{ path: 'components/capabilities/facts/CapabilityFacts.tsx', symbol: 'sourceFact' }],
  },
  {
    publicName: 'CapabilityDetailHeader',
    propTypeName: 'CapabilityDetailHeaderProps',
    family: 'Capability detail header',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/capabilityFacts.tsx',
    sharedSymbol: 'buildHappierCapabilityHeaderFacts',
    pluginOwner: { module: 'components/Capabilities.tsx', symbol: 'CapabilityDetailHeader' },
    coreConsumers: ['components/capabilities/detail/CapabilityDetailHeader.tsx'],
    corePresentationMechanism: { module: 'presentation/capabilities/capabilityStatus.ts', symbol: 'doesHappierCapabilityStatusSpeak' },
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'A detail header with a status fix is a mounted page composition.' },
  },
  {
    publicName: 'CapabilityBlockingBanner',
    propTypeName: 'CapabilityBlockingBannerProps',
    family: 'Capability blocking notice',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/capabilityStatus.ts',
    sharedSymbol: 'resolveHappierCapabilityBlockingNotice',
    pluginOwner: { module: 'components/Capabilities.tsx', symbol: 'CapabilityBlockingBanner' },
    coreConsumers: ['components/capabilities/detail/CapabilityBlockingBanner.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The notice carries the status fix handler; the author composes it in a mounted surface.' },
    deletedCoreDuplicates: [{ path: 'components/capabilities/status/capabilityStatusPresentation.ts', symbol: 'SPECS' }],
  },
  {
    publicName: 'WhereItsOnControl',
    propTypeName: 'WhereItsOnControlProps',
    family: 'Capability where it is on',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/WhereItsOnControl.tsx',
    sharedSymbol: 'HappierWhereItsOnControl',
    pluginOwner: { module: 'components/Capabilities.tsx', symbol: 'WhereItsOnControl' },
    coreConsumers: ['components/capabilities/where/WhereItsOnControl.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The control returns the person\'s choice as an intent to the author\'s own handler; no document node carries it.' },
  },
  {
    publicName: 'CapabilityAddBody',
    propTypeName: 'CapabilityAddBodyProps',
    family: 'Capability Add body',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'graduated',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/CapabilityAddBody.tsx',
    sharedSymbol: 'HappierCapabilityAddBody',
    pluginOwner: { module: 'components/CapabilityAddBody.tsx', symbol: 'CapabilityAddBody' },
    coreConsumers: ['components/capabilities/add/CapabilityAddModal.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The body carries the author\'s install handlers and detail renderers; it is a mounted composition.' },
  },
  {
    publicName: 'CapabilityAddDetailAction',
    propTypeName: 'ComponentProps<typeof CapabilityAddDetailAction>',
    family: 'Capability Add detail action',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/CapabilityAddBody.tsx',
    sharedSymbol: 'HappierCapabilityAddDetailAction',
    pluginOwner: { module: 'components/CapabilityAddBody.tsx', symbol: 'CapabilityAddDetailAction' },
    coreConsumers: ['components/capabilities/add/CapabilityAddModal.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The mounted Add detail places its context-owned primary operation after the item identity.' },
  },
  {
    publicName: 'CapabilityListingSections',
    propTypeName: 'CapabilityListingSectionsProps',
    family: 'Capability listing sections',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/CapabilityListingSections.tsx',
    sharedSymbol: 'HappierCapabilityListingSections',
    pluginOwner: { module: 'components/CapabilityListingSections.tsx', symbol: 'CapabilityListingSections' },
    coreConsumers: ['components/capabilities/add/CapabilityListingSections.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/capabilityKitSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Held listing facts rendered through a mounted composition, not a new document node.' },
  },
  {
    publicName: 'capabilityCollectionAnatomy',
    propTypeName: 'CapabilityCollectionAnatomyInput',
    family: 'Capability collection row anatomy',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/capabilityCollectionAnatomy.tsx',
    sharedSymbol: 'buildHappierCapabilityCollectionAnatomy',
    pluginOwner: { module: 'components/Capabilities.tsx', symbol: 'capabilityCollectionAnatomy' },
    coreConsumers: ['components/capabilities/row/buildCapabilityCollectionAnatomy.tsx'],
    // A function export: the JSX-only consumer audit cannot credit its call in capabilityKitSurface.tsx
    // (exercised by Capabilities.rnw.test.tsx), so it stays in-progress like createListMultiSelectionStore.
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'An anatomy for the mounted public Collection, not a document node.' },
  },
  {
    publicName: 'DocEditProposal',
    propTypeName: 'DocEditProposalProps',
    family: 'Doc suggested edit',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/DocEditProposal.tsx',
    sharedSymbol: 'HappierDocEditProposal',
    pluginOwner: { module: 'components/DocEditProposal.tsx', symbol: 'DocEditProposal' },
    coreConsumers: ['components/artifacts/ArtifactEditProposal.tsx'],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/docEditProposalSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no suggested-edit node; currency reads and the person-only Accept/Decline stay in the Doc Actions.' },
    deletedCoreDuplicates: [{ path: 'components/artifacts/ArtifactEditProposal.tsx', symbol: 'Settled' }],
  },
  {
    publicName: 'ExecutableParticipantPicker',
    propTypeName: 'ExecutableParticipantPickerProps',
    family: 'Host-mediated executable participant picker',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // Source core/author mounts are proven; public declaration and loaded-platform gates remain separate.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/ExecutableParticipantPicker.tsx', symbol: 'ExecutableParticipantPicker' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    coreAdapter: { module: 'components/ExecutableParticipantPicker.tsx', symbol: 'ExecutableParticipantPicker' },
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/executableParticipantPickerSurface.tsx',
    },
    devMountSymbols: [],
    declarative: {
      kind: 'not-applicable',
      reason: 'V2 has no participant-picker node; native and RNW surfaces bind the same host SelectionList presenter, without inventory or setup authority.',
    },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: {
        module: 'components/sessions/authoring/ExecutableParticipantPickerPresentation.tsx',
        symbol: 'ExecutableParticipantPickerPresentation',
        callbackSymbol: 'renderExecutableParticipantPicker',
      },
    },
  },
  {
    publicName: 'SecretValueText',
    propTypeName: 'SecretValueTextProps',
    family: 'Host-mediated secret value disclosure',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // The author passes its own value and callbacks; the host's one secret value presenter draws it.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/SecretValueDisclosure.tsx', symbol: 'SecretValueText' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    coreAdapter: { module: 'components/SecretValueDisclosure.tsx', symbol: 'SecretValueText' },
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/secretValueDisclosureSurface.tsx',
    },
    devMountSymbols: [],
    declarative: {
      kind: 'not-applicable',
      reason: 'V2 has no secret value node; no Happier-held secret crosses this seam, only the author\'s own value and callbacks.',
    },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: {
        module: 'components/ui/copy/SecretValueDisclosure.tsx',
        symbol: 'SecretValueText',
        callbackSymbol: 'renderSecretValueText',
      },
    },
  },
  {
    publicName: 'SecretValueControls',
    propTypeName: 'SecretValueControlsProps',
    family: 'Host-mediated secret value disclosure',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // The author passes its own value and callbacks; the host's one secret value presenter draws it.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/SecretValueDisclosure.tsx', symbol: 'SecretValueControls' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    coreAdapter: { module: 'components/SecretValueDisclosure.tsx', symbol: 'SecretValueControls' },
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/secretValueDisclosureSurface.tsx',
    },
    devMountSymbols: [],
    declarative: {
      kind: 'not-applicable',
      reason: 'V2 has no secret value node; no Happier-held secret crosses this seam, only the author\'s own value and callbacks.',
    },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: {
        module: 'components/ui/copy/SecretValueDisclosure.tsx',
        symbol: 'SecretValueControls',
        callbackSymbol: 'renderSecretValueControls',
      },
    },
  },
  {
    publicName: 'HostedConnectedAccountCredential',
    propTypeName: 'ComponentProps<typeof HostedConnectedAccountCredential>',
    family: 'Hosted connected-account credential choice',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/HostedConnectedAccountCredential.tsx',
    sharedSymbol: 'HostedConnectedAccountCredential',
    pluginOwner: { module: 'components/HostedConnectedAccountCredential.tsx', symbol: 'HostedConnectedAccountCredential' },
    coreConsumers: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/seo/src/ui/SiteForm.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no hosted credential choice node; the mounted component invokes the credential Actions.' },
  },
  {
    publicName: 'SavedSecretChoiceList',
    propTypeName: 'SavedSecretChoiceListProps',
    family: 'Host-mediated saved secret choice',
    disposition: 'required',
    proofTier: 'behavior-owning',
    // The host loads its saved-secret catalog and draws its one choice list; the author gets the chosen reference.
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/SavedSecretChoiceList.tsx', symbol: 'SavedSecretChoiceList' },
    // The App draws its own list; it supplies this one only through the mounted plugin host below.
    coreConsumers: [],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/savedSecretChoiceSurface.tsx',
    },
    devMountSymbols: [],
    declarative: {
      kind: 'not-applicable',
      reason: 'V2 has no saved-secret choice node; the host reads its own catalog and returns a reference, never the value.',
    },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/mountedPluginUiPresentationHost.tsx', symbol: 'createMountedPluginUiPresentationHost' },
      physicalHost: {
        module: 'components/ui/forms/valueRefs/SavedSecretPickerModal.tsx',
        symbol: 'SavedSecretReferenceChoice',
        callbackSymbol: 'renderSavedSecretChoiceList',
      },
    },
  },
  {
    publicName: 'AutomationsSection',
    propTypeName: 'AutomationsSectionProps',
    family: 'Resource automations',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/Automations.tsx', symbol: 'AutomationsSection' },
    // The bound core controller is live; shared-presentation graduation remains separate.
    coreConsumers: [],
    positiveConsumer: {
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/ticketAutomationsSection.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable',
      reason: 'The mounted resource controller owns subject reads and trigger authoring; V2 has no resource automation node.' },
  },
  ...(['AutomationSubjectPicker'] as const).map((publicName) => ({
    publicName,
    propTypeName: `${publicName}Props`,
    family: 'Resource automations',
    disposition: 'required' as const,
    proofTier: 'behavior-owning' as const,
    phase: 'in-progress' as const,
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/Automations.tsx', symbol: publicName },
    // The public contract is available; the one core resource controller supplies the host binding.
    coreConsumers: [],
    positiveConsumer: {
      kind: 'external-author-reference' as const,
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/ticketAutomationSurface.tsx',
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable' as const,
      reason: 'The mounted resource controller owns subject reads and trigger authoring; V2 has no resource automation node.' },
  })),
  // Source ownership evidence only: none of these rows asserts loaded-platform graduation.
  {
    publicName: 'AvatarStack',
    propTypeName: 'AvatarStackProps',
    family: 'Avatar stack',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/content/AvatarStack.tsx',
    sharedSymbol: 'HappierAvatarStack',
    pluginOwner: { module: 'components/AvatarStack.tsx', symbol: 'AvatarStack' },
    coreConsumers: ['components/ui/avatar/AvatarStack.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no avatar-stack node; executable surfaces supply the identity marks.' },
  },
  {
    publicName: 'CollectionConditionTokens',
    propTypeName: 'CollectionConditionTokensProps',
    family: 'Collection condition tokens',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionConditionTokens.tsx',
    sharedSymbol: 'HappierCollectionConditionTokens',
    pluginOwner: { module: 'components/CollectionConditionTokens.tsx', symbol: 'CollectionConditionTokens' },
    // Core lists draw it through the same public adapter (`useCollectionConditionHeader`), not a core copy.
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no condition-token node; each token edits its condition through the shared filter. No maintained exact public consumer is recorded yet.' },
  },
  {
    publicName: 'CollectionSpaceIcon',
    propTypeName: 'CollectionSpaceIconProps',
    family: 'Collection space icon',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionSpaceIcon.tsx',
    sharedSymbol: 'HappierCollectionSpaceIcon',
    pluginOwner: { module: 'components/CollectionSpaceIcon.tsx', symbol: 'CollectionSpaceIcon' },
    coreConsumers: ['components/ui/lists/collection/CollectionSpaceIcon.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Space-mark node; callers supply already-held icon and favicon facts.' },
  },
  {
    publicName: 'CollectionTitleButton',
    propTypeName: 'CollectionTitleButtonProps',
    family: 'Collection title trigger',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/collection/CollectionTitleButton.tsx',
    sharedSymbol: 'HappierCollectionTitleButton',
    pluginOwner: { module: 'components/CollectionTitleButton.tsx', symbol: 'CollectionTitleButton' },
    coreConsumers: ['components/ui/lists/collection/CollectionTitleButton.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no collection-title trigger node; the caller owns the scope menu and selection.' },
  },
  {
    publicName: 'EntityFlatReorderList',
    propTypeName: 'EntityFlatReorderListProps',
    family: 'Entity flat reorder list',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/EntityFlatReorderList.tsx', symbol: 'EntityFlatReorderList' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderEntityFlatReorderList' },
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/scm-github/src/ui/detail/subIssueOrder.tsx' },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: { module: 'components/ui/lists/collection/collectionSpacesStripHost.tsx', symbol: 'PluginEntityFlatReorderList', callbackSymbol: 'renderEntityFlatReorderList' },
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no flat-reorder node; the existing Entity reorder host presents moves and the caller Action settles them.' },
  },
  {
    publicName: 'HorizontalScrollEdgeMask',
    propTypeName: 'HorizontalScrollEdgeMaskProps',
    family: 'Horizontal scroll edge mask',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/HorizontalScrollEdgeMask.tsx',
    sharedSymbol: 'HappierHorizontalScrollEdgeMask',
    pluginOwner: { module: 'components/HorizontalScrollEdgeMask.tsx', symbol: 'HorizontalScrollEdgeMask' },
    coreConsumers: ['components/ui/scroll/HorizontalScrollEdgeMask.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no scroll-mask node; the host supplies native alpha-mask leaves while the shared owner supplies geometry.' },
  },
  {
    publicName: 'ModalCardFooterActions',
    propTypeName: 'ModalCardFooterActionsProps',
    family: 'Modal card footer actions',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/interaction/ModalCardFooterActions.tsx',
    sharedSymbol: 'HappierModalCardFooterActions',
    pluginOwner: { module: 'components/ModalCardFooterActions.tsx', symbol: 'ModalCardFooterActions' },
    coreConsumers: ['modal/components/card/ModalCardFooterActions.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no short-card footer node; the containing host owns sheet dismissal and callers own effects.' },
  },
  {
    publicName: 'PageLoadingRows',
    propTypeName: 'PageLoadingRowsProps',
    family: 'Page loading rows',
    disposition: 'required',
    proofTier: 'simple',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/PageLoadingRows.tsx',
    sharedSymbol: 'HappierPageLoadingRows',
    pluginOwner: { module: 'components/PageLoadingRows.tsx', symbol: 'PageLoadingRows' },
    coreConsumers: ['components/ui/layout/PageLoadingRows.tsx'],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/triage/src/ui/comparisonPicker.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no page-loading node; the mounted page and host supply header and column geometry.' },
  },
  {
    publicName: 'PlanChecklistCard',
    propTypeName: 'PlanChecklistCardProps',
    family: 'Plan checklist card',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/PlanChecklistCard.tsx', symbol: 'PlanChecklistCard' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderPlanChecklistCard' },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: { module: 'components/systemTasks/planChecklist/PlanChecklistCard.tsx', symbol: 'PlanChecklistCard', callbackSymbol: 'renderPlanChecklistCard' },
    },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no plan-checklist node; the existing deployment/onboarding host renders caller-held execution and selection. No maintained exact public consumer is recorded yet.' },
  },
  {
    publicName: 'RegistryShelf',
    propTypeName: 'RegistryShelfProps',
    family: 'Registry shelf',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/RegistryShelf.tsx',
    sharedSymbol: 'HappierRegistryShelf',
    pluginOwner: { module: 'components/RegistryShelf.tsx', symbol: 'RegistryShelf' },
    coreConsumers: ['components/capabilities/add/RegistryShelf.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no registry-shelf node; callers own acquisition, projection and registry Actions.' },
  },
  {
    publicName: 'RegistryShelfAddControl',
    propTypeName: 'RegistryShelfAddControlProps',
    family: 'Registry shelf add control',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/RegistryShelfAddControl.tsx',
    sharedSymbol: 'HappierRegistryShelfAddControl',
    pluginOwner: { module: 'components/RegistryShelf.tsx', symbol: 'RegistryShelfAddControl' },
    coreConsumers: ['components/capabilities/add/RegistryShelf.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no registry-add control node; callers publish operation state and execute the add Action.' },
  },
  {
    publicName: 'RegistrySourcesUnavailable',
    propTypeName: 'RegistrySourcesUnavailableProps',
    family: 'Registry sources unavailable',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/capabilities/RegistrySourcesUnavailable.tsx',
    sharedSymbol: 'HappierRegistrySourcesUnavailable',
    pluginOwner: { module: 'components/RegistryShelf.tsx', symbol: 'RegistrySourcesUnavailable' },
    coreConsumers: ['components/capabilities/add/RegistrySourcesUnavailable.tsx'],
    positiveConsumer: { kind: 'external-author-reference', pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/builtInParitySurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no registry-outage node; callers provide classified read failures and their retry operation.' },
  },
  // These public adapters request the existing physical host. They do not duplicate its
  // presentation or lifecycle and are source-present, not loaded-platform graduated.
  ...[
    { publicName: 'SetupBlockTile', module: 'components/Setup.tsx', callback: 'renderSetupBlockTile',
      hostModule: 'components/ui/setupBlocks/SetupBlockTile.tsx', hostSymbol: 'SetupBlockTile' },
    { publicName: 'SetupBlockGrid', module: 'components/Setup.tsx', callback: 'renderSetupBlockGrid',
      hostModule: 'components/ui/setupBlocks/SetupBlockGrid.tsx', hostSymbol: 'SetupBlockGrid' },
    { publicName: 'VoiceMarkArt', module: 'components/Voice.tsx', callback: 'renderVoiceMarkArt',
      hostModule: 'components/voice/presence/VoiceMark.tsx', hostSymbol: 'VoiceMarkArt' },
    { publicName: 'VoicePresence', module: 'components/Voice.tsx', callback: 'renderVoicePresence',
      hostModule: 'components/plugins/surfaces/PluginVoicePresence.tsx', hostSymbol: 'PluginVoicePresence' },
    { publicName: 'VoiceMark', module: 'components/Voice.tsx', callback: 'renderVoiceMark',
      hostModule: 'components/plugins/surfaces/PluginVoicePresence.tsx', hostSymbol: 'PluginVoiceMark' },
    { publicName: 'VoiceStatusLine', module: 'components/Voice.tsx', callback: 'renderVoiceStatusLine',
      hostModule: 'components/plugins/surfaces/PluginVoicePresence.tsx', hostSymbol: 'PluginVoiceStatusLine' },
    { publicName: 'VoiceTransport', module: 'components/Voice.tsx', callback: 'renderVoiceTransport',
      hostModule: 'components/plugins/surfaces/PluginVoicePresence.tsx', hostSymbol: 'PluginVoiceTransport' },
    { publicName: 'VoiceCompactTranscript', module: 'components/Voice.tsx', callback: 'renderVoiceCompactTranscript',
      hostModule: 'components/plugins/surfaces/PluginVoicePresence.tsx', hostSymbol: 'PluginVoiceCompactTranscript' },
    { publicName: 'StatusCell', module: 'components/Voice.tsx', callback: 'renderStatusCell',
      hostModule: 'components/voice/presence/VoiceStatusCell.tsx', hostSymbol: 'VoiceStatusCell' },
    { publicName: 'DictationButton', module: 'components/Voice.tsx', callback: 'renderDictationButton',
      hostModule: 'components/plugins/surfaces/PluginDictationButton.tsx', hostSymbol: 'PluginDictationButton' },
  ].map((entry): GraduatedFamily => ({
    publicName: entry.publicName,
    propTypeName: `${entry.publicName}Props`,
    family: entry.publicName,
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: entry.module, symbol: entry.publicName },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no corresponding node; this mounted adapter delegates to the existing host.' },
    hostComposition: {
      adapter: { module: 'components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx', symbol: 'createPluginUiPrivatePresentationRenderers' },
      physicalHost: { module: entry.hostModule, symbol: entry.hostSymbol, callbackSymbol: entry.callback },
    },
  })),
  {
    publicName: 'HappierDisclosureCaret',
    propTypeName: 'ComponentProps<typeof HappierDisclosureCaret>',
    family: 'Disclosure caret',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/DisclosureCaret.tsx', symbol: 'HappierDisclosureCaret' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderDisclosureCaret' },
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/channels/src/ui/renderSurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no caret node; the row that folds draws it.' },
  },
  {
    publicName: 'HappierReviewRoundChanges',
    propTypeName: 'HappierReviewRoundChangesProps',
    family: 'Host-mediated Review round changes',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/ReviewRoundChanges.tsx', symbol: 'HappierReviewRoundChanges' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderReviewRoundChanges' },
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/scm-github/src/ui/renderSurface.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Review changes node; the host reads the admitted round.' },
  },
  {
    publicName: 'PassiveDocument',
    propTypeName: 'PassiveDocumentProps',
    family: 'Host-mediated passive document',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/PassiveDocument.tsx', symbol: 'PassiveDocument' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderPassiveDocument' },
    // document-previews draws it as the default of its `DocumentPage` prop, which this catalog can't read as a tag.
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no document node; the Files host owns the passive frame.' },
  },
  {
    publicName: 'PropertyListRow',
    propTypeName: 'ComponentProps<typeof PropertyListRow>',
    family: 'Property row',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/PropertyList.tsx',
    sharedSymbol: 'PropertyListRow',
    pluginOwner: { module: 'components/PropertyList.tsx', symbol: 'PropertyListRow' },
    coreConsumers: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/database-workbench/src/ui/surface/RelationData.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no property row node; the caller supplies the value and its editor.' },
  },
  {
    publicName: 'PullRequestPreviewSection',
    propTypeName: 'PullRequestPreviewSectionProps',
    family: 'Pull request previews',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'components/PullRequestPreviewSection.tsx',
    sharedSymbol: 'PullRequestPreviewSection',
    pluginOwner: { module: 'components/PullRequestPreviewSection.tsx', symbol: 'PullRequestPreviewSection' },
    coreConsumers: [],
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/scm-github/src/ui/pullRequestPreview.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no pull request preview node; the source plugin supplies the admitted previews.' },
  },
  {
    publicName: 'WidgetSummary',
    propTypeName: 'WidgetSummaryProps',
    family: 'Widget summary',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentation/layout/WidgetSummary.tsx',
    sharedSymbol: 'HappierWidgetSummary',
    pluginOwner: { module: 'components/WidgetSummary.tsx', symbol: 'WidgetSummary' },
    coreConsumers: ['components/widgets/frame/WidgetSummary.tsx'],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no widget-summary node.' },
  },
  {
    publicName: 'WorkflowRunsForSubject',
    propTypeName: 'WorkflowRunsForSubjectProps',
    family: 'Host-mediated Workflow runs of a subject',
    disposition: 'required',
    proofTier: 'behavior-owning',
    phase: 'in-progress',
    publiclyExported: true,
    sharedModule: 'presentationHost/context.ts',
    sharedSymbol: 'useOptionalPluginUiPresentationHost',
    pluginOwner: { module: 'components/WorkflowRunsForSubject.tsx', symbol: 'WorkflowRunsForSubject' },
    coreConsumers: ['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx'],
    corePresentationMechanism: { module: 'presentationHost/context.ts', symbol: 'renderWorkflowRunsForSubject' },
    positiveConsumer: { kind: 'plugin-surface', pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/region.tsx' },
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'V2 has no Workflow runs node; the host owns the reads and navigation.' },
  },
  {
    publicName: 'PluginNavigation',
    propTypeName: 'never',
    family: 'Plugin-local navigation',
    disposition: 'deferred',
    proofTier: 'behavior-owning',
    phase: 'absent',
    publiclyExported: false,
    sharedModule: '(absent)',
    sharedSymbol: '(absent)',
    pluginOwner: { module: '(absent)', symbol: '(absent)' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'Preview defers a plugin-local navigation root.' },
  },
  {
    publicName: 'Dialog',
    propTypeName: 'never',
    family: 'Dialog',
    disposition: 'host-mediated',
    proofTier: 'behavior-owning',
    phase: 'absent',
    publiclyExported: false,
    sharedModule: '(absent)',
    sharedSymbol: '(absent)',
    pluginOwner: { module: '(absent)', symbol: '(absent)' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable', reason: 'The canonical interaction/modal owner mediates dialog outcomes.' },
  },
  ...(['Tooltip', 'Grid', 'Skeleton', 'KeyHint'] as const).map((publicName) => ({
    publicName,
    propTypeName: 'never',
    family: publicName,
    disposition: 'deferred' as const,
    proofTier: 'behavior-owning' as const,
    phase: 'absent' as const,
    publiclyExported: false,
    sharedModule: '(absent)',
    sharedSymbol: '(absent)',
    pluginOwner: { module: '(absent)', symbol: '(absent)' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable' as const, reason: `${publicName} has no accepted Preview consumer.` },
  })),
  ...(['Sheet', 'Drawer'] as const).map((publicName) => ({
    publicName,
    propTypeName: 'never',
    family: publicName,
    disposition: 'host-mediated' as const,
    proofTier: 'behavior-owning' as const,
    phase: 'absent' as const,
    publiclyExported: false,
    sharedModule: '(absent)',
    sharedSymbol: '(absent)',
    pluginOwner: { module: '(absent)', symbol: '(absent)' },
    coreConsumers: [],
    devMountSymbols: [],
    declarative: { kind: 'not-applicable' as const, reason: `${publicName} remains host-owned responsive presentation.` },
  })),
] as const;

const packageSourceRoot = resolve(new URL('.', import.meta.url).pathname);
const repoRoot = resolve(packageSourceRoot, '../../..');
const appSourceRoot = resolve(packageSourceRoot, '../../../apps/ui/sources');
const devMountPath = join(appSourceRoot, 'app/(app)/dev/plugin-ui.tsx');
const declarativeNodeRendererPath = 'components/plugins/shared/declarativeNodes.tsx';
const portableDeclarativeNodeRendererPath = 'declarative/declarativeNodes.tsx';
const declarativeSurfacePath = 'components/plugins/surfaces/DeclarativePluginSurface.tsx';
const sourceCache = new Map<string, string>();

function read(filePath: string): string {
  const cached = sourceCache.get(filePath);
  if (cached !== undefined) return cached;
  expect(existsSync(filePath), `${filePath} does not exist`).toBe(true);
  const source = readFileSync(filePath, 'utf8');
  sourceCache.set(filePath, source);
  return source;
}

/**
 * Drop comment prose before auditing for a deleted implementation.
 *
 * An adapter is REQUIRED to name the mechanism it no longer owns — that is how a
 * later reader learns where the behaviour went (§3.10.3). Scanning raw text
 * would turn "this used to carry its own `isPromiseLike`" into a violation, so
 * the audit reads code only. Same rule as `packageBoundary.test.ts`: a prose
 * mention is not an implementation.
 */
function withoutCommentProse(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|\*)/u.test(line))
    .join('\n');
}

function sourceForDeclarativeNodeRenderer(source: string, node: string): string | null {
  const file = ts.createSourceFile('declarative-renderers.tsx', withoutCommentProse(source), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = file.statements.flatMap((statement) => ts.isVariableStatement(statement)
    ? [...statement.declarationList.declarations] : []);
  const table = declarations.find((entry) => ts.isIdentifier(entry.name) && entry.name.text === 'DECLARATIVE_NODE_RENDERERS')?.initializer;
  const object = table && ts.isCallExpression(table) ? table.arguments[0] : table;
  const tableObject = object && ts.isSatisfiesExpression(object) ? object.expression : object;
  if (!tableObject || !ts.isObjectLiteralExpression(tableObject)) return null;
  const entry = tableObject.properties.find((property) => ts.isPropertyAssignment(property)
    && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === node);
  if (!entry || !ts.isPropertyAssignment(entry)) return null;
  const initializer = entry.initializer;
  const renderer = ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression)
    && initializer.expression.text === 'declarativeNode' ? initializer.arguments[1] : initializer;
  if (!renderer) return null;
  const resolveLocal = (name: string) => declarations.find((candidate) =>
    ts.isIdentifier(candidate.name) && candidate.name.text === name)?.initializer
    ?? file.statements.find((statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  const root = ts.isIdentifier(renderer) ? resolveLocal(renderer.text) : renderer;
  if (!root) return null;

  // A registered adapter can return a local renderer, including on one side of a conditional.
  // Follow returned calls only, so another node's renderer or a side-effect call earns no credit.
  const reached = new Set<ts.Node>();
  const collect = (implementation: ts.Node): void => {
    if (reached.has(implementation)) return;
    reached.add(implementation);
    const followResult = (expression: ts.Expression): void => {
      if (ts.isConditionalExpression(expression)) {
        followResult(expression.whenTrue);
        followResult(expression.whenFalse);
      } else if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) {
        const target = resolveLocal(expression.expression.text);
        if (target) collect(target);
      }
    };
    const visitReturn = (node: ts.Node): void => {
      if (ts.isReturnStatement(node) && node.expression) followResult(node.expression);
      else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visitReturn);
    };
    if (ts.isArrowFunction(implementation) && !ts.isBlock(implementation.body)) followResult(implementation.body);
    else ts.forEachChild(implementation, visitReturn);
  };
  collect(root);
  return [...reached].map((implementation) => implementation.getText(file)).join('\n');
}

function groupByFamily(entries: readonly GraduatedFamily[]): Map<string, readonly GraduatedFamily[]> {
  const groups = new Map<string, GraduatedFamily[]>();
  for (const entry of entries) {
    const current = groups.get(entry.family) ?? [];
    current.push(entry);
    groups.set(entry.family, current);
  }
  return groups;
}

function sourceDeclaresSymbol(source: string, symbol: string): boolean {
  return new RegExp(`(?:export\\s+)?(?:const|function)\\s+${symbol}\\b`, 'u').test(source);
}

function sourceDeclaresExportedType(
  source: string,
  typeName: string,
  sharedOwner?: Readonly<{ importPath: string; symbol: string; source: string }>,
): boolean {
  const component = /^ComponentProps<typeof (\w+)>$/u.exec(typeName)?.[1];
  if (component) {
    const file = ts.createSourceFile('public-owner.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    if (file.statements.some(statement => ts.isFunctionDeclaration(statement)
      && statement.name?.text === component
      && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
      && statement.parameters.length === 1 && statement.parameters[0]?.type !== undefined)) return true;
    if (!sharedOwner) return false;
    // A prop-free public alias has no local props declaration: verify the exact
    // import and its zero-argument shared function instead of accepting any alias.
    const alias = file.statements.flatMap(statement => ts.isVariableStatement(statement)
      && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
      ? [...statement.declarationList.declarations] : [])
      .find(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === component);
    const target = alias?.initializer;
    // Recognize the exact typed component inside the public React.memo adapter.
    if (target && ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression)
      && ts.isIdentifier(target.expression.expression) && target.expression.expression.text === 'React'
      && target.expression.name.text === 'memo') {
      const memoized = target.arguments[0];
      return memoized !== undefined && ts.isFunctionExpression(memoized)
        && memoized.name?.text === component && memoized.parameters.length === 1
        && memoized.parameters[0]?.type !== undefined;
    }
    if (!target || !ts.isIdentifier(target)) return false;
    const imported = file.statements.some(statement => {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || statement.moduleSpecifier.text !== sharedOwner.importPath || statement.importClause?.isTypeOnly) return false;
      const bindings = statement.importClause?.namedBindings;
      return bindings && ts.isNamedImports(bindings) && bindings.elements.some(element => !element.isTypeOnly
        && element.name.text === target.text && (element.propertyName?.text ?? element.name.text) === sharedOwner.symbol);
    });
    const shared = ts.createSourceFile('shared-owner.tsx', sharedOwner.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return imported && shared.statements.some(statement => ts.isFunctionDeclaration(statement)
      && statement.name?.text === sharedOwner.symbol
      && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
      && statement.parameters.length === 0 && statement.type !== undefined);
  }
  if (new RegExp(`export\\s+(?:type|interface)\\s+${typeName}\\b`, 'u').test(source)) return true;
  if (!sharedOwner) return false;
  const file = ts.createSourceFile('public-owner.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return file.statements.some(statement => {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier
      || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== sharedOwner.importPath
      || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) return false;
    return statement.exportClause.elements.some(entry => entry.name.text === typeName
      && sourceDeclaresExportedType(sharedOwner.source, entry.propertyName?.text ?? entry.name.text));
  });
}

function coreConsumerReachabilitySource(consumer: string, source: string): string {
  if (consumer !== declarativeNodeRendererPath) return source;

  const portableOwner = read(join(packageSourceRoot, portableDeclarativeNodeRendererPath));
  const declarativeSurface = read(join(appSourceRoot, declarativeSurfacePath));
  const reachesPortableOwner = source.includes("from '@happier-dev/plugin-ui/declarative'")
    && source.includes('renderDeclarativeNode as renderPortableDeclarativeNode');
  const reachesAppAdapter = declarativeSurface.includes("from '@/components/plugins/shared/declarativeNodes'")
    && declarativeSurface.includes('renderDeclarativeNode');
  return reachesPortableOwner && reachesAppAdapter
    ? `${source}\n${portableOwner}\n${declarativeSurface}`
    : source;
}

function declarativeRendererReachesSymbol(
  rendererSource: string | null,
  rendererSymbol: string,
): boolean {
  if (!rendererSource) return false;
  if (rendererSymbol === 'renderActionAffordance') {
    const appAdapter = read(join(appSourceRoot, declarativeNodeRendererPath));
    return rendererSource.includes('context.host.renderAction')
      && appAdapter.includes('renderAction:')
      && appAdapter.includes('renderActionAffordance');
  }
  return rendererSymbol.includes('.')
    ? rendererSource.includes(rendererSymbol)
    : new RegExp(`\\b${rendererSymbol}\\b`, 'u').test(rendererSource);
}

/**
 * A maintained product consumer must import and render the exact public
 * component. Raw source text is not enough: a comment, a sibling component,
 * or a private implementation import can otherwise falsely credit a family.
 */
function sourceRendersPublicPluginUiComponent(source: string, publicName: string): boolean {
  const [rootExport, memberExport] = publicName.split('.');
  if (!rootExport || publicName.split('.').length > 2) return false;
  const sourceFile = ts.createSourceFile(
    `positive-consumer-${publicName}.tsx`,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const importedRoots = new Set<string>();
  const isPublicPluginUiEntry = (specifier: string): boolean => (
    specifier === '@happier-dev/plugin-ui' || specifier === '@happier-dev/plugin-ui/components'
  );

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || !isPublicPluginUiEntry(statement.moduleSpecifier.text)) {
      continue;
    }
    const importClause = statement.importClause;
    if (!importClause || importClause.isTypeOnly) continue;
    const bindings = importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const imported of bindings.elements) {
      if (imported.isTypeOnly) continue;
      const importedName = imported.propertyName?.text ?? imported.name.text;
      if (importedName === rootExport) importedRoots.add(imported.name.text);
    }
  }

  const isExactTag = (tagName: ts.JsxTagNameExpression): boolean => {
    if (memberExport === undefined) {
      return ts.isIdentifier(tagName) && importedRoots.has(tagName.text);
    }
    return ts.isPropertyAccessExpression(tagName)
      && ts.isIdentifier(tagName.expression)
      && importedRoots.has(tagName.expression.text)
      && tagName.name.text === memberExport;
  };

  let rendered = false;
  const visit = (node: ts.Node): void => {
    if (rendered) return;
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && isExactTag(node.tagName)) {
      rendered = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return rendered;
}

function isMaintainedPublicConsumerSource(consumer: PositiveConsumer): boolean {
  if (consumer.kind === 'plugin-surface') {
    // Public UI consumers may live beside their domain (for example Session cockpit rows).
    // The triage source kit is the one body the forge plugins render through.
    // The catalog separately verifies the runtime public import and rendered component.
    return /^packages\/(?:plugins\/[^/]+|triage-sources)\/src\/.+\.(?:ts|tsx)$/u.test(consumer.pathFromRepoRoot);
  }
  return /^packages\/plugin-ui\/fixtures\/external-authoring\/src\/.+\.(?:ts|tsx)$/u
    .test(consumer.pathFromRepoRoot);
}

function catalogProblems(
  entries: readonly GraduatedFamily[],
  sourceFor: (path: string) => string,
): string[] {
  const problems: string[] = [];
  const declarativeNodeRendererSource = read(join(packageSourceRoot, portableDeclarativeNodeRendererPath));
  const publicEntries = entries.filter((entry) => entry.publiclyExported);
  const publicNames = publicEntries.map((entry) => entry.publicName);
  if (new Set(publicNames).size !== publicNames.length) {
    problems.push('a public presentation export has more than one catalog entry');
  }

  for (const entry of entries) {
    if (entry.disposition === 'required' && !entry.publiclyExported) {
      problems.push(`${entry.publicName} is required but not exported`);
    }
    if (entry.disposition !== 'required' && entry.publiclyExported) {
      problems.push(`${entry.publicName} is ${entry.disposition} but exported`);
    }
    if (entry.publiclyExported && entry.propTypeName === 'never') {
      problems.push(`${entry.publicName} has no exact prop type`);
    }
    if (entry.publiclyExported && entry.phase !== 'absent') {
      const ownerSource = sourceFor(entry.pluginOwner.module);
      if (!sourceDeclaresSymbol(ownerSource, entry.pluginOwner.symbol)) {
        problems.push(`${entry.publicName} does not resolve its declared plugin owner`);
      }
      const relativeSharedModule = posix.relative(posix.dirname(entry.pluginOwner.module), entry.sharedModule).replace(/\.tsx?$/u, '.js');
      if (!sourceDeclaresExportedType(ownerSource, entry.propTypeName, {
        importPath: relativeSharedModule.startsWith('.') ? relativeSharedModule : `./${relativeSharedModule}`,
        symbol: entry.sharedSymbol,
        source: sourceFor(entry.sharedModule),
      })) {
        problems.push(`${entry.publicName} does not resolve its declared prop type ${entry.propTypeName}`);
      }
      if (/createElement\(\s*['"][^'"]+['"]/u.test(withoutCommentProse(ownerSource))) {
        problems.push(`${entry.publicName} emits an unregistered native host string`);
      }
    }

    if (entry.phase === 'graduated' && entry.proofTier === 'behavior-owning' && !entry.positiveConsumer) {
      problems.push(`${entry.publicName} has no maintained public product consumer`);
    }
    if (entry.positiveConsumer) {
      if (!isMaintainedPublicConsumerSource(entry.positiveConsumer)) {
        problems.push(`${entry.publicName} positive consumer must be a maintained public plugin or external-author source`);
      }
      if (entry.positiveConsumer.pathFromRepoRoot.includes('/dev/')) {
        problems.push(`${entry.publicName} positive consumer cannot be a dev gallery`);
      }
      if (isMaintainedPublicConsumerSource(entry.positiveConsumer)) {
        const consumerSource = read(join(repoRoot, entry.positiveConsumer.pathFromRepoRoot));
        if (!sourceRendersPublicPluginUiComponent(consumerSource, entry.publicName)) {
          problems.push(`${entry.publicName} positive consumer must render public ${entry.publicName} through a public import`);
        }
      }
    }

    const expectedCoreConsumerSymbol = entry.corePresentationMechanism?.symbol
      ?? entry.coreAdapter?.symbol
      ?? entry.sharedSymbol;
    for (const consumer of entry.coreConsumers) {
      const consumerSource = coreConsumerReachabilitySource(
        consumer,
        read(join(appSourceRoot, consumer)),
      );
      const reachesPublicAdapter = entry.coreAdapter?.symbol === entry.publicName
        && sourceRendersPublicPluginUiComponent(consumerSource, entry.publicName);
      const reachesPublicSharedOwner = sourceRendersPublicPluginUiComponent(consumerSource, expectedCoreConsumerSymbol);
      if (!reachesPublicAdapter && !reachesPublicSharedOwner && (!consumerSource.includes('@happier-dev/plugin-ui/presentation')
        || !consumerSource.includes(expectedCoreConsumerSymbol))) {
        problems.push(`${entry.publicName} core consumer ${consumer} does not reach ${expectedCoreConsumerSymbol}`);
      }
    }
    if (entry.phase === 'graduated' && entry.coreAdapter) {
      const adapter = sourceFor(entry.coreAdapter.module);
      if (!adapter.includes(entry.sharedSymbol)) {
        problems.push(`${entry.publicName} core adapter ${entry.coreAdapter.module} does not consume ${entry.sharedSymbol}`);
      }
    }
    if (entry.phase === 'graduated' && entry.corePresentationMechanism) {
      const mechanism = sourceFor(entry.corePresentationMechanism.module);
      if (!mechanism.includes(entry.corePresentationMechanism.symbol)) {
        problems.push(
          `${entry.publicName} core presentation mechanism ${entry.corePresentationMechanism.module} does not declare ${entry.corePresentationMechanism.symbol}`,
        );
      }
    }

    if (entry.declarative.kind === 'node') {
      const rendererSource = sourceForDeclarativeNodeRenderer(
        declarativeNodeRendererSource,
        entry.declarative.node,
      );
      const reachesRendererSymbol = declarativeRendererReachesSymbol(
        rendererSource,
        entry.declarative.rendererSymbol,
      );
      if (!reachesRendererSymbol) {
        problems.push(`${entry.publicName} declarative node ${entry.declarative.node} does not reach ${entry.declarative.rendererSymbol}`);
      }
    }

    if (entry.declarative.kind === 'mounted-node') {
      if (entry.proofTier !== 'behavior-owning') {
        problems.push(`${entry.publicName} mounted declarative node requires behavior-owning proof`);
      }
      const rendererSource = sourceForDeclarativeNodeRenderer(
        declarativeNodeRendererSource,
        entry.declarative.node,
      );
      if (!rendererSource || !new RegExp(`\\b${entry.declarative.bridgeSymbol}\\b`, 'u').test(rendererSource)) {
        problems.push(`${entry.publicName} mounted declarative node does not reach ${entry.declarative.bridgeSymbol}`);
      }

      const composition = entry.hostComposition;
      if (!composition) {
        problems.push(`${entry.publicName} mounted declarative node has no consumed physical-host path`);
      } else {
        const adapterSource = read(join(appSourceRoot, composition.adapter.module));
        const physicalHostSource = read(join(appSourceRoot, composition.physicalHost.module));
        const callbackStart = physicalHostSource.indexOf(`const ${composition.physicalHost.callbackSymbol}`);
        const callbackEnd = callbackStart < 0
          ? -1
          : physicalHostSource.indexOf('const renderTargetedSurface', callbackStart);
        const callbackSource = callbackStart < 0
          ? ''
          : physicalHostSource.slice(callbackStart, callbackEnd < 0 ? undefined : callbackEnd);

        if (!sourceDeclaresSymbol(adapterSource, composition.adapter.symbol)
          || !adapterSource.includes('props.renderMountedSurface')
          || !sourceDeclaresSymbol(physicalHostSource, composition.physicalHost.symbol)
          || !physicalHostSource.includes(`<${composition.adapter.symbol}`)
          || !physicalHostSource.includes(`renderMountedSurface={${composition.physicalHost.callbackSymbol}}`)
          || !callbackSource.includes(`<${composition.physicalHost.symbol}`)
          || !callbackSource.includes('targetedMount={{')) {
          problems.push(`${entry.publicName} mounted declarative node does not reach the declared physical host`);
        }
      }
    }
  }

  for (const [family, familyEntries] of groupByFamily(entries.filter((entry) => entry.phase === 'graduated'))) {
    const owners = new Set(familyEntries.map((entry) => `${entry.sharedModule}#${entry.sharedSymbol}`));
    if (owners.size !== 1) {
      problems.push(`${family} has more than one shared implementation owner`);
    }
  }

  return problems;
}

function collectPackageSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectPackageSources(entryPath);
    return /\.(?:ts|tsx)$/u.test(entry.name) && !/\.(?:test|spec)\.tsx?$/u.test(entry.name)
      ? [entryPath]
      : [];
  });
}

/**
 * Compare the author barrel's runtime presentation exports with the component
 * catalog and the explicit vocabulary for supporting values.
 */
function publicPresentationExportPaths(): readonly string[] {
  const componentIndex = read(join(packageSourceRoot, 'components/index.public.ts'));
  const barrel = ts.createSourceFile('index.public.ts', componentIndex, ts.ScriptTarget.Latest, true);
  const exports = barrel.statements.flatMap((statement) => {
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly
      || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const moduleName = /^\.\/([^/]+)\.js$/u.exec(statement.moduleSpecifier.text)?.[1];
    if (!moduleName || moduleName === 'PluginUiProvider') return [];
    const clause = statement.exportClause;
    return [{ moduleName, names: clause && ts.isNamedExports(clause)
      ? new Set(clause.elements.filter((entry) => !entry.isTypeOnly).map((entry) => entry.propertyName?.text ?? entry.name.text))
      : null }];
  });

  return exports.flatMap(({ moduleName, names }) => {
    const moduleBase = join(packageSourceRoot, 'components', moduleName);
    const modulePath = [`${moduleBase}.tsx`, `${moduleBase}.ts`]
      .find((candidate) => existsSync(candidate));
    if (modulePath === undefined) {
      throw new Error(`Expected public component module ${moduleName} to exist`);
    }
    const source = read(modulePath);
    const roots = [...source.matchAll(/^export\s+(?:const|function)\s+([A-Za-z][A-Za-z0-9_]*)\b/gmu)]
      .map((match) => match[1]);
    const sourceFile = ts.createSourceFile(modulePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const namedReexports = sourceFile.statements.flatMap((statement) => {
      if (!ts.isExportDeclaration(statement) || statement.isTypeOnly
        || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)
        || !statement.moduleSpecifier.text.startsWith('./')
        || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) return [];
      const targetBase = join(dirname(modulePath), statement.moduleSpecifier.text.replace(/\.js$/u, ''));
      const targetPath = [`${targetBase}.tsx`, `${targetBase}.ts`].find((candidate) => existsSync(candidate));
      if (!targetPath) throw new Error(`Expected public re-export module ${statement.moduleSpecifier.text} to exist`);
      const targetSource = read(targetPath);
      return statement.exportClause.elements.filter((entry) => !entry.isTypeOnly
        && new RegExp(`export\\s+(?:const|function)\\s+${entry.propertyName?.text ?? entry.name.text}\\b`, 'u').test(targetSource))
        .map((entry) => entry.name.text);
    });
    const namespaceRoots = new Set(
      [...source.matchAll(/export\s+const\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*Object\.freeze\(/gu)]
        .map((match) => match[1]),
    );
    const compoundMembers = [...source.matchAll(
      /export\s+const\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*Object\.(?:freeze|assign)\([\s\S]*?\{([\s\S]*?)\}\);/gu,
    )].flatMap((match) => (
      [...match[2].matchAll(/^\s*([A-Za-z][A-Za-z0-9_]*)\s*:/gmu)]
        .map((member) => `${match[1]}.${member[1]}`)
    ));

    return [
      ...[...roots, ...namedReexports].filter((root) => !namespaceRoots.has(root) && !root.startsWith('use') && (names === null || names.has(root))),
      ...compoundMembers.filter((member) => names === null || names.has(member.split('.')[0]!)),
    ];
  });
}

const graduatedEntries = GRADUATED_FAMILIES.filter((entry) => entry.phase === 'graduated');

describe('graduated shared presentation families (§8.2)', () => {
  it('records the Session host renderer relationship through the shared bridge mechanism', () => {
    const sessions = GRADUATED_FAMILIES.filter((entry) => entry.family === 'Host-mediated Session');
    expect(sessions.map((entry) => entry.publicName)).toEqual(['SessionProvider', 'SessionTranscript', 'SessionComposer', 'SessionChat']);
    for (const entry of sessions) {
      expect(entry.coreConsumers).toEqual(['components/plugins/surfaces/pluginUiPrivatePresentationHost.tsx']);
      expect(entry.corePresentationMechanism).toEqual({ module: 'presentationHost/context.ts', symbol: 'renderSessionPart' });
    }
    expect(catalogProblems(sessions, (path) => read(join(packageSourceRoot, path)))).toEqual([]);
  });
  it('maps the public FloatingFrame adapter and Session viewer to the same neutral owner', () => {
    expect(GRADUATED_FAMILIES.find((entry) => entry.publicName === 'FloatingFrame')).toMatchObject({
      propTypeName: 'FloatingFrameProps',
      sharedModule: 'presentation/layout/FloatingFrame.tsx',
      sharedSymbol: 'FloatingFrame',
      pluginOwner: { module: 'components/FloatingFrame.tsx', symbol: 'FloatingFrame' },
      coreConsumers: ['components/sessions/viewer/SessionViewerHost.tsx'],
      positiveConsumer: {
        kind: 'external-author-reference',
        pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/semanticSurface.tsx',
      },
    });
  });
  it('follows a named declarativeNode renderer without crediting unrelated source', () => {
    const source = [
      'function renderStack() { return <HappierStack />; }',
      'const unrelated = () => <HappierList />;',
      'const renderContainer = () => { unrelated(); return ready ? renderStack() : null; };',
      'const DECLARATIVE_NODE_RENDERERS = Object.freeze({',
      '    stack: declarativeNode(noDisplayText, renderContainer, true),',
      '    list: declarativeNode(noDisplayText, () => <HappierList />),',
      '} satisfies Readonly<Record<string, unknown>>);',
    ].join('\n');
    const renderer = sourceForDeclarativeNodeRenderer(source, 'stack');
    expect(renderer).toContain('HappierStack');
    expect(renderer).not.toContain('HappierList');
    expect(sourceForDeclarativeNodeRenderer(source.replace('ready ? renderStack() : null', 'null'), 'stack'))
      .not.toContain('HappierStack');
    expect(sourceForDeclarativeNodeRenderer(source.replace('renderContainer, true', 'missingRenderer, true'), 'stack'))
      .toBeNull();
  });

  it('keeps List multi-selection React Context module-local', async () => {
    const source = await read(join(repoRoot, 'packages/plugin-ui/src/components/ListMultiSelection.tsx'));
    expect(source).not.toContain('globalThis');
    expect(source).not.toContain('LIST_MULTI_SELECTION_CONTEXT_GLOBAL_KEY');
  });

  it('resolves the Happier core source tree it audits', () => {
    // Not a skip: an audit that silently passes when it cannot see core would
    // be worse than no audit (§7 forbids silently skipping on a missing input).
    expect(existsSync(appSourceRoot)).toBe(true);
    expect(existsSync(devMountPath)).toBe(true);
  });

  it('is one per-export catalog with an explicit disposition, proof tier and declarative status', () => {
    const problems = catalogProblems(GRADUATED_FAMILIES, (path) => (
      path === '(absent)' ? '' : read(join(packageSourceRoot, path))
    ));

    expect(problems).toEqual([]);
    expect(new Set(GRADUATED_FAMILIES.map((entry) => entry.disposition))).toEqual(new Set([
      'required',
      'deferred',
      'host-mediated',
    ]));
  });

  it('rejects a graduated behavior-owning export when its maintained public consumer is removed', () => {
    const missingTabsConsumer: readonly GraduatedFamily[] = GRADUATED_FAMILIES.map((entry): GraduatedFamily => (
      entry.publicName === 'Tabs'
        ? { ...entry, positiveConsumer: undefined }
        : entry
    ));

    const problems = catalogProblems(missingTabsConsumer, (path) => (
      path === '(absent)' ? '' : read(join(packageSourceRoot, path))
    ));

    expect(problems).toContain('Tabs has no maintained public product consumer');
  });

  it('rejects a declared core mechanism that cannot reach its shared symbol even when a public consumer exists', () => {
    const button = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'Button');
    expect(button?.positiveConsumer).toBeDefined();
    if (!button) return;

    const misboundCoreMechanism = {
      ...button,
      corePresentationMechanism: {
        module: 'presentation/layout/Layout.tsx',
        symbol: 'HappierPressable',
      },
    } satisfies GraduatedFamily;
    const problems = catalogProblems([misboundCoreMechanism], (path) => (
      path === '(absent)' ? '' : read(join(packageSourceRoot, path))
    ));

    expect(problems).toContain(
      'Button core presentation mechanism presentation/layout/Layout.tsx does not declare HappierPressable',
    );
  });

  it('does not let one compound member credit a sibling public symbol', () => {
    const listRootOnlyConsumer = [
      "import { List } from '@happier-dev/plugin-ui';",
      'export function Consumer() { return <List accessibilityLabel="Inventory" />; }',
    ].join('\n');

    expect(sourceRendersPublicPluginUiComponent(listRootOnlyConsumer, 'List')).toBe(true);
    expect(sourceRendersPublicPluginUiComponent(listRootOnlyConsumer, 'List.Section')).toBe(false);
  });

  it('rejects a declarative node mapping that cannot reach its shared owner', () => {
    const wrongTextMapping: readonly GraduatedFamily[] = GRADUATED_FAMILIES.map((entry): GraduatedFamily => (
      entry.publicName === 'Text'
        ? {
            ...entry,
            declarative: { kind: 'node', node: 'metadata', rendererSymbol: 'Text' },
          }
        : entry
    ));

    const problems = catalogProblems(wrongTextMapping, (path) => (
      path === '(absent)' ? '' : read(join(packageSourceRoot, path))
    ));

    // Text's unrelated core consumer is `components/ui/text/Text.tsx`, so this
    // proves declarative ownership cannot disappear behind consumer bookkeeping.
    expect(problems).toContain('Text declarative node metadata does not reach Text');
  });

  it('does not let a maintained public non-Image consumer credit Image', () => {
    const imageCreditedByAnotherPublicSurface: readonly GraduatedFamily[] = GRADUATED_FAMILIES.map((entry): GraduatedFamily => (
      entry.publicName === 'Image'
        ? {
            ...entry,
            phase: 'graduated',
            positiveConsumer: {
              kind: 'external-author-reference',
              pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx',
            },
          }
        : entry
    ));

    const problems = catalogProblems(imageCreditedByAnotherPublicSurface, (path) => (
      path === '(absent)' ? '' : read(join(packageSourceRoot, path))
    ));

    expect(problems).toContain('Image positive consumer must render public Image through a public import');
  });

  it('records Inspector generic Image adoption without claiming graduation', () => {
    const image = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'Image');

    expect(image).toMatchObject({
      phase: 'in-progress',
      coreConsumers: [],
      positiveConsumer: {
        kind: 'plugin-surface',
        pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
      },
    });
  });

  it('records BrandMark source adoption while retaining its packed-platform graduation requirement', () => {
    const brandMark = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'BrandMark');

    expect(brandMark).toMatchObject({
      phase: 'in-progress',
      coreConsumers: [
        'components/plugins/permissions/PluginPermissionGrantSheet.tsx',
        'components/ui/media/HappierBrandMark.tsx',
      ],
      positiveConsumer: {
        kind: 'plugin-surface',
        pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
      },
    });
  });

  it('does not let the dev gallery satisfy an in-progress family\'s product-consumer proof', () => {
    const imageCreditedByDevGallery: readonly GraduatedFamily[] = GRADUATED_FAMILIES.map((entry): GraduatedFamily => (
      entry.publicName === 'Image'
        ? {
            ...entry,
            phase: 'graduated',
            positiveConsumer: {
              kind: 'plugin-surface',
              pathFromRepoRoot: 'apps/ui/sources/app/(app)/dev/plugin-ui.tsx',
            },
          }
        : entry
    ));

    const problems = catalogProblems(imageCreditedByDevGallery, (path) => (
      path === '(absent)' ? '' : read(join(packageSourceRoot, path))
    ));

    expect(problems).toContain('Image positive consumer cannot be a dev gallery');
  });

  it('does not let a generated Progress artifact stand in for a maintained public consumer', () => {
    const progressCreditedByGeneratedArtifact: readonly GraduatedFamily[] = GRADUATED_FAMILIES.map((entry): GraduatedFamily => (
      entry.publicName === 'Progress'
        ? {
            ...entry,
            phase: 'graduated',
            positiveConsumer: {
              kind: 'plugin-surface',
              pathFromRepoRoot: 'packages/plugins/inspector/dist/ui/renderSurface.js',
            },
          }
        : entry
    ));

    const problems = catalogProblems(progressCreditedByGeneratedArtifact, (path) => (
      path === '(absent)' ? '' : read(join(packageSourceRoot, path))
    ));

    expect(problems).toContain('Progress positive consumer must be a maintained public plugin or external-author source');
  });

  it('requires a runtime named public import before crediting Progress', () => {
    const genericFamilyImport = [
      "import * as PluginUi from '@happier-dev/plugin-ui';",
      'export function Consumer() { return <PluginUi.Progress label="Refreshing" />; }',
    ].join('\n');
    const typeOnlyImport = [
      "import type { Progress } from '@happier-dev/plugin-ui';",
      'export function Consumer() { return <Progress label="Refreshing" />; }',
    ].join('\n');

    expect(sourceRendersPublicPluginUiComponent(genericFamilyImport, 'Progress')).toBe(false);
    expect(sourceRendersPublicPluginUiComponent(typeOnlyImport, 'Progress')).toBe(false);
  });

  it('lists each required public source API held short of product graduation', () => {
    const unfinished = GRADUATED_FAMILIES
      .filter((entry) => entry.disposition === 'required' && entry.publiclyExported && entry.phase !== 'graduated')
      .map((entry) => entry.publicName);

    expect(unfinished).toEqual([
      'ContentInset',
      'HappierReviewFinding',
      'HappierReviewFindingBody',
      'HappierReviewSummaryHost',
      'ReviewPublicationSummaryPreview',
      'ReviewPublicationSheet',
      'ReviewPublicationEntry',
      'Action.Control',
      'Action.Failure',
      'ItemAddRow',
      'AgentActionButton',
      'WorkflowRunFoldHeader',
      'PropertyList',
      'RelationList',
      'createListMultiSelectionStore',
      'ListMultiSelectionProvider',
      'ListSelectionActionBar',
      'List.SelectionActionBar',
      'Progress',
      'QRCode',
      'Image',
      'BrandMark',
      'StoredImage',
      'ContentPreview',
      'ReturnedArtifactPreview',
      'DiffViewer',
      'ChangedFilesReview',
      'MarkdownEditor',
      'MarkdownEditorModeToggle',
      'CodeEditor',
      'ValueChange',
      'ValueChangeMark',
      'FlowSheet',
      'ShareConnectedPeoplePrompt',
      'ShareGrantRow',
      'ShareHelp',
      'ShareLevelControl',
      'SharePrincipalVisual',
      'ShareRowAction',
      'ShareSheet',
      'HostedAnchoredMenu',
      'Checkbox',
      'WidgetSurface',
      'TargetedSurface',
      'SessionProvider',
      'SessionTranscript',
      'SessionComposer',
      'SessionChat',
      'TaskPersonTop',
      'TaskWorkerScreens',
      'ApprovalPendingNotice',
      'ApprovalPrompt',
      'ApprovalFields',
      'Timeline',
      'LogLine',
      'WidgetPresentationProvider',
      'Step',
      'SelectionTiles',
      'ThemePalettePreview',
      'Tree',
      'WidgetFrame',
      'SurfaceState',
      'LinkDelivery',
      'SettingRow',
      'SettingValueSlot',
      'SettingStatusLine',
      'EmptySlot',
      'FloatingFrame',
      'PageHeader',
      'ModalHeader',
      'ListDetailLayout',
      'Columns',
      'Column',
      'CollectionAddMenu',
      'CollectionFilterMenu',
      'CollectionLoadingRows',
      'CollectionToolbar',
      'FollowPolicyEditor',
      'EndpointHeadersEditor',
      'SheetMenu',
      'TaskStatusGlyph',
      'ProgressRing',
      'CheckStatusGlyph',
      'AnsiText',
      'HappierPublicProfile', 'HappierPublicProfileWidget', 'HappierPublicProfileDataProvider',
      'UsageMeterRow', 'OfferedChoices', 'OfferedChoiceFeedbackInput',
      'UsageDailyChart', 'UsageRhythmChart', 'UsagePeriodSummaryBody', 'UsageFootprintBody', 'UsageSourceCoverageBody',
      'UsageBreakdownsBody', 'UsageOutcomesBody', 'UsageRecapBody',
      'UsageNinetyPlanets', 'UsageStreakThread', 'UsageWeeksSkyline', 'UsageAroundThePeriod', 'UsageDaysOnSurface', 'UsageRingedByStreaks',
      'UsageAgentMoons', 'UsageMachines', 'UsageProjects', 'UsageAtmosphere',
      'UsageSkyOfDays', 'UsageWeekTide', 'UsageDaylight', 'UsageDayInAgents', 'UsageScore', 'UsageOrbit', 'UsageCrew',
      'UsageAgentRiver', 'UsageShipped', 'UsageConstellation', 'UsagePlanetPortrait', 'UsagePersonalRecords', 'UsageSteeringTide', 'UsageRunLength',
      'SocialNetworkMark',
      'SceneArt',
      'FreshnessLine',
      'NavigationList',
      'NavigationList.Group',
      'NavigationList.Row',
      'DragSource', 'DropTarget',
      'ReviewRunnerPicker', 'ConnectedAccountPurposeTargetChooser', 'SessionQuestion',
      'DetailPage', 'DetailsPane', 'DetailsPaneFooter', 'PaneHeaderContent', 'Avatar', 'AgentCursor', 'PresenceCapsule', 'StatusCapsule',
      'DetailsPaneOpenAsPageButton',
      'SetupSteps', 'LocalDateTimeField', 'WidgetGlanceRow', 'DiffStat', 'InlineCode', 'ComposerStatusBadge', 'ThreadMessage', 'ReplyQuote',
      'RowStatusLine', 'HappierRequesterDisclosureContent', 'SessionCard', 'WorkerUpdateCard', 'AnchoredDiscussionThread', 'CommentWalk', 'BotFace', 'PageAsideColumns', 'PagePinnedBar', 'KeyboardStickyFooter', 'widgetFootprintBodyRows',
      'CollectionSavedViewsStrip', 'CollectionRowNeedsYouHighlight', 'AccountByline', 'ReturnedAnswerQuote', 'MemoryDuplicateChoice', 'CapabilityAddDetailAction', 'CapabilityListingSections', 'capabilityCollectionAnatomy', 'DocEditProposal', 'ExecutableParticipantPicker',
      'SecretValueText', 'SecretValueControls', 'HostedConnectedAccountCredential', 'SavedSecretChoiceList', 'AutomationsSection', 'AutomationSubjectPicker',
      'AvatarStack', 'CollectionConditionTokens', 'CollectionSpaceIcon', 'CollectionTitleButton',
      'EntityFlatReorderList', 'HorizontalScrollEdgeMask', 'ModalCardFooterActions', 'PageLoadingRows',
      'PlanChecklistCard', 'RegistryShelf', 'RegistryShelfAddControl', 'RegistrySourcesUnavailable',
      'SetupBlockTile', 'SetupBlockGrid', 'VoiceMarkArt',
      'VoicePresence', 'VoiceMark', 'VoiceStatusLine', 'VoiceTransport', 'VoiceCompactTranscript', 'StatusCell', 'DictationButton',
      'HappierDisclosureCaret', 'HappierReviewRoundChanges', 'PassiveDocument', 'PropertyListRow',
      'PullRequestPreviewSection', 'WidgetSummary', 'WorkflowRunsForSubject',
    ]);
  });

  it('records the current app surface adoption that graduates Screen', () => {
    const screen = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'Screen');

    expect(screen).toMatchObject({
      phase: 'graduated',
      coreConsumers: ['components/plugins/surfaces/DeclarativePluginSurface.tsx'],
    });
    expect(read(join(appSourceRoot, 'components/plugins/surfaces/DeclarativePluginSurface.tsx')))
      .toContain('<HappierScreen');
  });

  it('records Progress source evidence while retaining its packed-platform graduation requirement', () => {
    const progress = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'Progress');

    expect(progress).toMatchObject({
      phase: 'in-progress',
      coreConsumers: ['components/browser/BrowserLoadProgressBar.tsx'],
      positiveConsumer: {
        kind: 'plugin-surface',
        pathFromRepoRoot: 'packages/plugins/inspector/src/ui/renderSurface.tsx',
      },
    });
    expect(read(join(appSourceRoot, 'components/browser/BrowserLoadProgressBar.tsx')))
      .toContain('<HappierProgress');
    expect(sourceRendersPublicPluginUiComponent(
      read(join(repoRoot, 'packages/plugins/inspector/src/ui/renderSurface.tsx')),
      'Progress',
    )).toBe(true);
  });

  it('records the Triage source-detail adoption that gives TargetedSurface its maintained consumer', () => {
    const targetedSurface = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'TargetedSurface');

    expect(targetedSurface).toMatchObject({
      disposition: 'required',
      publiclyExported: true,
      // Still short of graduation for the same reason Progress and BrandMark
      // are: packed-platform evidence is owned by 03g. The consumer half is no
      // longer the gap.
      phase: 'in-progress',
      positiveConsumer: {
        kind: 'plugin-surface',
        pathFromRepoRoot: 'packages/plugins/triage/src/ui/detail/region.tsx',
      },
    });
    // The deciding half. The catalog row alone would keep passing if Triage
    // stopped mounting the source's own detail body and went back to rendering
    // its own facts, which is exactly the state this family was stuck in.
    expect(sourceRendersPublicPluginUiComponent(
      read(join(repoRoot, 'packages/plugins/triage/src/ui/detail/region.tsx')),
      'TargetedSurface',
    )).toBe(true);
  });

  it('records WidgetSurface as a host-mediated adapter over the existing widget area composition', () => {
    const widget = GRADUATED_FAMILIES.find(entry => entry.publicName === 'WidgetSurface');
    expect(widget).toMatchObject({ phase: 'in-progress', proofTier: 'behavior-owning',
      sharedModule: 'presentationHost/context.ts', sharedSymbol: 'useOptionalPluginUiPresentationHost',
      declarative: { kind: 'node', node: 'widgetArea', rendererSymbol: 'context.renderWidgetArea' } });
    const adapter = read(join(packageSourceRoot, 'components/WidgetSurface.tsx'));
    expect(adapter).toContain('useWidgetAreaPort(area)');
    expect(adapter).toContain('renderWidgetArea(request)');
    const host = read(join(appSourceRoot, 'components/plugins/surfaces/PluginSurfaceHost.tsx'));
    expect(host).toContain('createDeclarativeWidgetAreaRender({ dispatch: controller.widgetArea');
    expect(host).toContain('renderWidgetArea: renderDeclarativeWidgetArea');
    const bridge = read(join(appSourceRoot, 'components/plugins/surfaces/declarativeWidgetArea.tsx'));
    expect(bridge).toContain('<PluginPageWidgetArea');
    const area = read(join(appSourceRoot, 'components/widgets/area/PluginPageWidgetArea.tsx'));
    expect(area).toContain('<WidgetArea');
    expect(area).toContain('pagePort.execute(operation, pageContext');
  });

  it('records Triage bulk source adoption for List.SelectionActionBar', () => {
    const actionBar = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'List.SelectionActionBar');

    expect(actionBar).toMatchObject({
      disposition: 'required',
      publiclyExported: true,
      phase: 'in-progress',
      positiveConsumer: {
        kind: 'plugin-surface',
        pathFromRepoRoot: 'packages/plugins/triage/src/ui/list/BulkActionBar.tsx',
      },
    });
    expect(sourceRendersPublicPluginUiComponent(
      read(join(repoRoot, 'packages/plugins/triage/src/ui/list/BulkActionBar.tsx')),
      'List.SelectionActionBar',
    )).toBe(true);
  });

  it('proves the public Action Form lifecycle through an external author consumer', () => {
    const form = GRADUATED_FAMILIES.find((entry) => entry.publicName === 'Form');
    expect(form?.positiveConsumer).toEqual({
      kind: 'external-author-reference',
      pathFromRepoRoot: 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx',
    });
  });

  it('keeps every public overlay in the controlled external-author fixture', () => {
    const source = read(join(repoRoot, 'packages/plugin-ui/fixtures/external-authoring/src/Surface.tsx'));
    for (const [component, state] of [
      ['Popover', 'popover'],
      ['Menu', 'menu'],
      ['Dropdown', 'dropdown'],
      ['ContextMenu', 'contextMenu'],
    ] as const) {
      expect(source, `${component} must be imported by an out-of-package author`).toMatch(
        new RegExp(`\\b${component}\\b`, 'u'),
      );
      expect(source, `${component} must be rendered by an out-of-package author`).toContain(`<${component}`);
      expect(source, `${component} must retain author-controlled open state`).toContain(`open={${state}Open}`);
      expect(source, `${component} must publish its close/open requests to the author`).toContain(
        `onOpenChange={set${component}Open}`,
      );
    }
    expect(source).not.toContain('presentationHost');
    expect(source).not.toContain('renderPopover');
  });

  it('classifies every public presentation export from the author barrel', () => {
    const catalogedComponents = new Set(
      GRADUATED_FAMILIES
        .filter((entry) => entry.publiclyExported)
        .map((entry) => entry.publicName),
    );

    expect([...catalogedComponents, ...APPROVED_PRESENTATION_SUPPORT_EXPORTS].sort())
      .toEqual([...publicPresentationExportPaths()].sort());
  });

  it('matches the approved §6 vocabulary rather than deriving expected families from the barrel', () => {
    expect(GRADUATED_FAMILIES.map((entry) => entry.publicName).sort())
      .toEqual([...APPROVED_CATALOG_VOCABULARY].sort());
  });

  it('has one shared implementation per graduated family and both real adapters', () => {
    for (const [family, entries] of groupByFamily(graduatedEntries)) {
      const owners = new Set(entries.map((entry) => `${entry.sharedModule}#${entry.sharedSymbol}`));
      expect(owners.size, `${family} has more than one shared owner`).toBe(1);
    }

    for (const entry of graduatedEntries) {
      const shared = read(join(packageSourceRoot, entry.sharedModule));
      expect(shared, `${entry.sharedModule} must export ${entry.sharedSymbol}`)
        .toMatch(new RegExp(`export\\s+(?:const|function)\\s+${entry.sharedSymbol}\\b`, 'u'));

      expect(
        entry.coreConsumers.length + (entry.hostComposition ? 1 : 0),
        `${entry.family} has no core consumer or consumed physical-host path`,
      ).toBeGreaterThan(0);

      for (const consumer of entry.coreConsumers) {
        expect(consumer, `${entry.family} cannot graduate through a dev-only gallery`).not.toContain('/dev/');
        expect(consumer, `${entry.family} cannot graduate through the private surface carrier`).not.toContain('PluginSurfaceHost');
        const source = coreConsumerReachabilitySource(
          consumer,
          read(join(appSourceRoot, consumer)),
        );
        const reachesPublicAdapter = entry.coreAdapter?.symbol === entry.publicName
          && sourceRendersPublicPluginUiComponent(source, entry.publicName);
        expect(reachesPublicAdapter || source.includes('@happier-dev/plugin-ui/presentation'),
          `${consumer} must reach the shared presentation owner`).toBe(true);
        const expectedConsumerSymbol = entry.corePresentationMechanism?.symbol ?? entry.coreAdapter?.symbol ?? entry.sharedSymbol;
        expect(source, `${consumer} must consume ${expectedConsumerSymbol}, not merely import the presentation barrel`)
          .toContain(expectedConsumerSymbol);
        if (entry.coreAdapter) {
          const adapter = read(join(packageSourceRoot, entry.coreAdapter.module));
          expect(adapter, `${entry.coreAdapter.module} must consume ${entry.sharedSymbol}`)
            .toContain(entry.sharedSymbol);
        }
        if (entry.corePresentationMechanism) {
          const mechanism = read(join(packageSourceRoot, entry.corePresentationMechanism.module));
          expect(mechanism, `${entry.corePresentationMechanism.module} must declare ${entry.corePresentationMechanism.symbol}`)
            .toContain(entry.corePresentationMechanism.symbol);
        }
      }

      if (entry.positiveConsumer) {
        const source = read(join(repoRoot, entry.positiveConsumer.pathFromRepoRoot));
        expect(
          sourceRendersPublicPluginUiComponent(source, entry.publicName),
          `${entry.publicName} lacks an exact public production consumer`,
        ).toBe(true);
      }

      const pluginSource = read(join(packageSourceRoot, entry.pluginOwner.module));
      const consumesSharedPresentation = /from '\.\.\/presentation\//u.test(pluginSource)
        || /from '\.\.\/presentationHost\/context\.js'/u.test(pluginSource)
        // Action members intentionally compose the one public Button adapter;
        // Button is the direct HappierPressable adapter. Re-importing the
        // pressable in Action would create two chrome/pending paths.
        || (entry.sharedSymbol === 'HappierPressable' && /from '\.\/Button\.js'/u.test(pluginSource));
      expect(consumesSharedPresentation, `${entry.publicName} must render its shared presentation owner`).toBe(true);
    }
  });

  it('keeps the D6 select-trigger and segmented visuals on one presentation owner for core and plugin', () => {
    // Select's catalog owner stays the inline HappierSelect; its `field` and
    // `segmented` presentations draw shared visuals that core also consumes.
    const consumers = [
      { app: 'components/ui/forms/fieldBox.ts', symbol: 'HAPPIER_FIELD_BOX_METRICS' },
      { app: 'components/ui/forms/dropdown/renderDropdownItemTriggerRightElement.tsx', symbol: 'HappierFieldBoxTrigger' },
      { app: 'components/ui/navigation/SegmentedTabBar.tsx', symbol: 'HAPPIER_SEGMENTED_METRICS' },
      // The slider's geometry: core's Slider and the hosted HTML kit's slider draw the same numbers.
      { app: 'components/ui/forms/Slider.tsx', symbol: 'HAPPIER_SLIDER_METRICS' },
      { app: 'components/ui/motion/motionTokens.ts', symbol: 'HAPPIER_MOTION_V1' },
    ] as const;
    for (const consumer of consumers) {
      const source = read(join(appSourceRoot, consumer.app));
      expect(source, `${consumer.app} must consume ${consumer.symbol}`).toContain(consumer.symbol);
      expect(source).toContain('@happier-dev/plugin-ui/presentation');
    }
    expect(read(join(packageSourceRoot, 'components/Overlay.tsx'))).toContain('HappierFieldBoxTrigger');
    expect(read(join(packageSourceRoot, 'components/Form.tsx'))).toContain('HappierSegmentedChoice');
    // The field box's numbers live only in the shared owner.
    expect(withoutCommentProse(read(join(appSourceRoot, 'components/ui/forms/fieldBox.ts')))).not.toMatch(/minHeightPx:\s*\d/u);
  });

  it('keeps the page field row (text field box and typed-in-place draft) on one presentation owner for core and plugin', () => {
    // r0.14: TextField's `field` presentation and Happier core's page text
    // fields draw the same box, and a value typed in place commits through one
    // draft owner. Core keeps its own text input host; the box, the input
    // metrics and the draft rule are shared.
    const consumers = [
      { app: 'components/ui/forms/FieldTextInput.tsx', symbol: 'HappierFieldTextBox' },
      { app: 'components/ui/forms/FieldTextInput.tsx', symbol: 'resolveHappierFieldTextInputMetrics' },
      { app: 'components/ui/forms/FieldValueItem.tsx', symbol: 'useHappierFieldValueDraft' },
    ] as const;
    for (const consumer of consumers) {
      const source = read(join(appSourceRoot, consumer.app));
      expect(source, `${consumer.app} must consume ${consumer.symbol}`).toContain(consumer.symbol);
      expect(source).toContain('@happier-dev/plugin-ui/presentation');
    }
    expect(read(join(packageSourceRoot, 'presentation/form/Fields.tsx'))).toContain('HappierFieldTextBox');
    expect(read(join(packageSourceRoot, 'components/Form.tsx'))).toContain('useHappierFieldValueDraft');
    // The draft filter lives only in the shared owner.
    expect(withoutCommentProse(read(join(appSourceRoot, 'components/ui/forms/FieldValueItem.tsx')))).not.toContain('replace(/[^0-9');
  });

  it('keeps the real Popover placement algorithm shared instead of retaining a core-local resolver', () => {
    expect(resolveHappierPopoverPlacement({
      placement: 'auto-horizontal',
      preferredMinAvailable: 240,
      available: { top: 100, bottom: 100, left: 320, right: 24 },
    })).toBe('left');

    const corePopover = read(join(appSourceRoot, 'components/ui/popover/Popover.tsx'));
    expect(corePopover).toContain('resolveHappierPopoverPlacement({');
    expect(corePopover).not.toContain("from './positioning'");
    expect(existsSync(join(appSourceRoot, 'components/ui/popover/positioning.ts'))).toBe(false);
  });

  it('renders every graduated family from the existing dev demo-surface owner', () => {
    const devMount = read(devMountPath);
    for (const entry of graduatedEntries) {
      for (const symbol of entry.devMountSymbols) {
        expect(devMount, `${entry.family} is not mounted at dev/plugin-ui`).toContain(symbol);
      }
    }
  });

  it('keeps the dev overlay examples controlled and reachable instead of permanently inert', () => {
    const devMount = read(devMountPath);
    for (const overlay of ['Menu', 'Dropdown', 'ContextMenu'] as const) {
      expect(devMount).toContain(`const [${overlay[0].toLowerCase()}${overlay.slice(1)}Open, set${overlay}Open]`);
      expect(devMount).toContain(`<Plugin${overlay}\n                        open={${overlay[0].toLowerCase()}${overlay.slice(1)}Open}`);
      expect(devMount).toContain(`onOpenChange={set${overlay}Open}`);
    }
    expect(devMount).not.toContain('open={false}');
    expect(devMount).not.toContain('onOpenChange={() => undefined}');
  });

  it('keeps every listed marker predecessor deleted and no production marker emission reachable', () => {
    const deletedPaths = new Set(graduatedEntries.flatMap((entry) => entry.deletedPackagePaths ?? []));
    for (const path of deletedPaths) {
      expect(existsSync(join(packageSourceRoot, path)), `${path} must be deleted with its replacement`).toBe(false);
    }

    const markers = collectPackageSources(packageSourceRoot)
      .filter((path) => /happier-plugin-[a-z0-9-]+/u.test(withoutCommentProse(read(path))))
      .map((path) => path.slice(packageSourceRoot.length + 1));
    expect(markers).toEqual([]);
  });

  it('leaves no Happier core module implementing a cataloged mechanism locally', () => {
    // Every family whose shared owner is real, not only the graduated ones: an
    // in-progress family that has already replaced a core-local implementation
    // must not silently regain one while it waits for its public consumer.
    const survivors = GRADUATED_FAMILIES
      .filter((entry) => entry.phase !== 'absent')
      .flatMap((entry) => (
        (entry.deletedCoreDuplicates ?? [])
          .filter((duplicate) => (
            new RegExp(`\\b${duplicate.symbol}\\b`, 'u')
              .test(withoutCommentProse(read(join(appSourceRoot, duplicate.path))))
          ))
          .map((duplicate) => `${duplicate.path} still implements ${entry.family} locally (${duplicate.symbol})`)
      ));

    expect(survivors).toEqual([]);
  });

  it('renders the cataloged core Link through HappierLink instead of a local pressable path', () => {
    const source = withoutCommentProse(
      read(join(appSourceRoot, 'components/settings/providers/ProviderExternalLinkItem.tsx')),
    );

    // An import alone would make the general catalog guard pass while retaining
    // a separate focus/pending/link-accessibility owner in this core consumer.
    expect(source).toContain('<HappierLink');
    expect(source).not.toMatch(/<Pressable\b/u);
  });

  it('would reject an exported unregistered native host string in a fixture', () => {
    const fixture = {
      ...GRADUATED_FAMILIES[0],
      publicName: 'MarkerFixture',
      propTypeName: 'MarkerFixtureProps',
      family: 'MarkerFixture',
      sharedModule: 'presentation/fixture/Marker.tsx',
      sharedSymbol: 'HappierMarkerFixture',
      pluginOwner: { module: 'components/MarkerFixture.tsx', symbol: 'MarkerFixture' },
      coreConsumers: [],
      devMountSymbols: [],
      phase: 'in-progress' as const,
    } satisfies GraduatedFamily;

    const problems = catalogProblems([fixture], (path) => (
      path === 'components/MarkerFixture.tsx'
        ? "export type MarkerFixtureProps = {}; export function MarkerFixture() { return createElement('unregistered-view'); }"
        : ''
    ));

    expect(problems).toContain('MarkerFixture emits an unregistered native host string');
  });

  it('would reject a catalog row whose exact public prop type is not exported by its owner', () => {
    const [surface] = GRADUATED_FAMILIES.filter((entry) => entry.publicName === 'Surface');
    const fixture = {
      ...surface,
      propTypeName: 'MissingSurfaceProps',
    } satisfies GraduatedFamily;

    const problems = catalogProblems([fixture], () => 'export type SurfaceProps = {}; export function Surface() {}');

    expect(problems).toContain('Surface does not resolve its declared prop type MissingSurfaceProps');
  });

  it('validates prop-free aliases only against their exact shared import and function', () => {
    const source = "import { Shared } from './shared.js'; export const Public = Shared;";
    const typeName = 'ComponentProps<typeof Public>';
    const owner = { importPath: './shared.js', symbol: 'Shared',
      source: 'export function Shared(): React.ReactElement | null { return null; }' };
    expect(sourceDeclaresExportedType(source, typeName, owner)).toBe(true);
    expect(sourceDeclaresExportedType(source.replace('= Shared;', '= Other;'), typeName, owner)).toBe(false);
    expect(sourceDeclaresExportedType(source.replace('./shared.js', './other.js'), typeName, owner)).toBe(false);
    expect(sourceDeclaresExportedType(source, typeName, {
      ...owner, source: 'export function Shared(props: { label: string }): React.ReactElement | null { return null; }',
    })).toBe(false);
  });

  it('validates public prop re-exports against their exact declared shared owner', () => {
    const source = "export type { SharedProps as PublicProps } from './shared.js';";
    const owner = { importPath: './shared.js', symbol: 'Shared', source: 'export type SharedProps = { label: string };' };
    expect(sourceDeclaresExportedType(source, 'PublicProps', owner)).toBe(true);
    expect(sourceDeclaresExportedType(source.replace('./shared.js', './other.js'), 'PublicProps', owner)).toBe(false);
    expect(sourceDeclaresExportedType(source, 'MissingProps', owner)).toBe(false);
    expect(sourceDeclaresExportedType(source, 'PublicProps', { ...owner, source: 'export type OtherProps = {};' })).toBe(false);
  });

  it('would reject a duplicate shared implementation owner in a fixture', () => {
    const [surface] = GRADUATED_FAMILIES.filter((entry) => entry.publicName === 'Surface');
    const duplicate = {
      ...surface,
      publicName: 'SurfaceDuplicate',
      propTypeName: 'SurfaceDuplicateProps',
      sharedModule: 'presentation/layout/SecondSurface.tsx',
      sharedSymbol: 'HappierSecondSurface',
      pluginOwner: { module: 'components/SecondSurface.tsx', symbol: 'SecondSurface' },
    } satisfies GraduatedFamily;

    const problems = catalogProblems([surface, duplicate], () => 'export function SecondSurface() {}');
    expect(problems).toContain('Surface has more than one shared implementation owner');
  });

  it('rejects a catalog-only mounted surface row without a real host consumer or its behavior-owning proof tier', () => {
    const [surface] = GRADUATED_FAMILIES.filter((entry) => entry.publicName === 'Surface');
    const catalogOnlyTargetedSurface = {
      ...surface,
      publicName: 'TargetedSurface',
      propTypeName: 'TargetedSurfaceProps',
      family: 'Targeted embedded surface',
      proofTier: 'simple',
      sharedModule: 'presentationHost/context.ts',
      sharedSymbol: 'useOptionalPluginUiPresentationHost',
      pluginOwner: { module: 'components/TargetedSurface.tsx', symbol: 'TargetedSurface' },
      coreConsumers: [],
      devMountSymbols: [],
      declarative: { kind: 'mounted-node', node: 'targetedSurface', bridgeSymbol: 'renderTargetedSurface' },
    } satisfies GraduatedFamily;

    const problems = catalogProblems([catalogOnlyTargetedSurface], (path) => (
      read(join(packageSourceRoot, path))
    ));

    expect(problems).toContain('TargetedSurface mounted declarative node has no consumed physical-host path');
    expect(problems).toContain('TargetedSurface mounted declarative node requires behavior-owning proof');
  });
});
