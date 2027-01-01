import type { HappierCodeEditorRequest } from '../presentation/content/CodeEditor.js';
import type { ShareSheetHost } from '../components/shareSheetHost.js';
import type { ShareGrantRowPresentation } from '../components/ShareGrantRow.js';
import type { PluginUiActionBindingCommit } from './actionBindingPresentation.js';
import type { WorkflowRunsForSubjectProps } from '../components/WorkflowRunsForSubject.js';
import type { AutomationsSectionProps, AutomationSubjectPickerProps } from '../components/Automations.js';
import type { IconButtonProps } from '../components/Button.js';
import type { ToggleProps } from '../components/Form.js';
import type { FormProps } from '../components/Form.js';
import type { PropertyListProps } from '../components/PropertyList.js';
import { createContext, createElement, useContext, type ComponentType, type ReactElement, type ReactNode, type RefObject } from 'react';
import type { ArtifactCoverPresenter } from './artifactCoverPresentation.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';
import type { ScmFileViewedRequest, ScmFileViewedSource } from '@happier-dev/plugin-sdk/scm';
import type { PluginUiActionControl, PluginUiActionControlPresentation, PluginUiActionFailureV1, PluginUiHostApi, PluginUiTargetedContributionSurfaceV1 } from '@happier-dev/plugin-sdk/ui';
import type { ResourceAccessGrantRowV1 } from '@happier-dev/protocol/teams';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { NavigationListDestination } from '../components/NavigationList.js';
import type { ItemProps } from '../components/List.js';
import type { HappierUiPalette, HappierUiTypography } from '../environment/types.js';
import type { HappierFocusable, HappierStyleProp } from '../presentation/portableTypes.js';
import type { HappierMaterialRole } from '../presentation/layout/material.js';
import type { HappierDiffViewerRequest } from '../presentation/content/DiffViewer.js';
import type { HappierChangedFilesReviewRequest } from '../presentation/content/ChangedFilesReview.js';
import type { HappierMarkdownEditorModeControl, HappierMarkdownEditorRequest } from '../presentation/content/MarkdownEditor.js';
import type { HappierMarkdownRenderInput } from '../presentation/content/Markdown.js';
import type { HappierPageChromeInternal } from '../presentation/layout/pageChrome.js';
import type { HappierCollectionMotionDriver } from '../presentation/collection/collectionMotion.js';
import type { CollectionVirtualizer } from '../presentation/collection/collectionVirtualizer.js';
import type { HappierDisclosureMotionDriver } from '../presentation/collection/Disclosure.js';
import type { HappierDisclosureCaretDensity } from '../presentation/collection/DisclosureToggle.js';
import type { HappierStateSize } from '../presentation/state/InfoState.js';
import type { HappierSceneRenderRequest } from '../presentation/state/scenes.js';
import type { HappierCapsuleHost } from '../presentation/status/capsuleHost.js';
import type { HappierAgentCursorMotionDriver } from '../presentation/copresence/AgentCursor.js';
import type { HappierLiveStreamProps } from '../presentation/media/LiveStream.js';
import type { HappierFloatingFramePointerBinding, HappierFloatingFrameNativeBindingProps } from '../presentation/layout/FloatingFrame.js';
import type { HappierStoredImageHost } from '../presentation/content/StoredImage.js';
import type { DragSourceProps, DropTargetProps } from '../components/EntityDragDrop.js';
import type { EntityFlatReorderListProps } from '../components/EntityFlatReorderList.js';
import type { PluginUiWidgetAreaPortV1 } from '../hostApi/widgetArea.public.js';
import type { HostSessionStartMachine, HostSessionStartReadiness, HostSessionStartSetup, HostSessionStartSetupBlock } from '../hostApi/sessionStartReadiness.public.js';
import type { HostTaskOwnWork } from '../hostApi/taskOwnWork.public.js';
import type { HostTaskShareSheet } from '../hostApi/taskShareSheet.public.js';
import type { HostPeopleDirectory, HostPeopleDirectoryRequest } from '../hostApi/peopleDirectory.public.js';
import type { HostChangedFilesDisplay } from '../hostApi/changedFilesDisplay.public.js';
import type { HostDatabaseWorkbench } from '../hostApi/databaseWorkbench.public.js';
import type { DeploymentInsightsPresentation } from '../hostApi/deploymentInsights.public.js';
import type { SetupBlockGridProps, SetupBlockTileProps } from '../components/Setup.js';
import type { DictationButtonProps, StatusCellProps, VoiceMarkArtProps } from '../components/Voice.js';
import type { VoicePresenceProps, VoiceMarkProps, VoiceStatusLineProps, VoiceTransportProps, VoiceCompactTranscriptProps, VoiceReadAloudPhase } from '../components/Voice.js';
import type { VoiceAttemptPresentation } from '@happier-dev/plugin-sdk/voice';
import type { PluginUiScrollActivityTracker } from './scrollActivity.js';
import type { FindSurfaceRegistrationHost } from '../presentation/find/useFindSurfaceRegistration.js';
import type { ExecutableParticipantPickerProps } from '../components/ExecutableParticipantPicker.js';
import type { ReviewRunnerPickerProps } from '../components/ReviewRunnerPicker.js';
import type { ConnectedAccountPurposeTargetChooserProps } from '../components/ConnectedAccountPurposeTargetChooser.js';
import type { SecretValueControlsProps, SecretValueTextProps } from '../components/SecretValueDisclosure.js';
import type { SavedSecretChoiceListProps } from '../components/SavedSecretChoiceList.js';
import type { DetailsPaneOpenAsPageButtonProps } from '../components/DetailsPaneOpenAsPageButton.js';
import type { HappierCollectionAddMenuHost } from '../presentation/collection/CollectionAddMenu.js';
import type { BotFaceProps } from '../components/BotFace.js';
import type { PlanChecklistCardProps } from '../components/PlanChecklistCard.js';
import type { PageAsideColumnsProps, PagePinnedBarProps, KeyboardStickyFooterProps } from '../components/PageLayout.js';
import type { MenuProps } from '../components/Overlay.js';
import type { HappierReviewNewCommitsProps } from '../components/ReviewNewCommits.js';

/** Submenu trees project through the host's existing menu navigation and phone-sheet owner. */
export type PluginUiMenuPresentation = Pick<MenuProps, 'items' | 'groups' | 'radioGroups' | 'showGroupLabels' | 'search' | 'onSelect'> & Readonly<{
  accessibilityLabel: string;
  /** Captured on selection from the author Menu lifetime, which survives popup closure. */
  getPreparationSignal?(): AbortSignal;
}>;

export type PluginUiPopoverPresentation = 'popover' | 'menu' | 'dropdown' | 'context';

/** Optional positioning context for an action that opens another anchored surface. */
export type PluginUiMenuSelection = Readonly<{ anchorRef?: RefObject<unknown> }>;

/**
 * Minimal Popover facts exposed to plugin-owned content. Pointer dismissal and
 * the viewport calculation remain inside the incumbent app Popover.
 */
export type PluginUiPopoverContentControls = PluginUiMenuSelection & Readonly<{
  requestClose(reason: 'selection' | 'escape'): void;
  /** Host-only physical Menu row commit; never supplied to author callbacks. */
  commitActionBinding?: PluginUiActionBindingCommit;
  /** Current viewport height computed by the incumbent host Popover. */
  maxHeight: number;
  /**
   * `sheet`: the host drew the content as its phone bottom sheet (a requested `sheet`), which is the surface,
   * scrolls the rows and pins the requested footer. Absent, the content is anchored and draws its own surface.
   */
  presentation?: 'sheet';
}>;

/**
 * One bounded request to render a QR code for a plugin-supplied payload such
 * as a pairing deep link. Encoding, quiet zone, error correction, and the
 * platform renderer stay with the incumbent host implementation; the payload
 * is rendered verbatim and is never interpreted, stored, or transformed.
 */
export type PluginUiQRCodePresentation = Readonly<{
  data: string;
  size: number;
  testID?: string;
}>;

/** One host-owned brand target; no package inventory or Resource reference escapes this seam. */
export type PluginUiTargetBrandMarkInput = Readonly<{
  pluginId: string;
  size?: 'small' | 'medium' | 'large';
  pixelSize?: number;
  showName?: boolean;
  /** An adjacent host-owned label already supplies the one canonical name. */
  externallyLabelled?: boolean;
  testID?: string;
}>;

/**
 * One semantic request to render an already-admitted target-local contributor
 * surface. The bridge intentionally receives the public handle unchanged: host
 * rematching, input validation, identity namespacing, and every physical mount
 * lifetime remain with the incumbent PluginSurfaceHost.
 */
export type PluginUiTargetedSurfacePresentation = Readonly<{
  surface: PluginUiTargetedContributionSurfaceV1;
  input: JsonValue;
  instanceKey?: string;
  fallback?: ReactNode;
  /** The placement the child is mounted into (`TargetedSurfaceProps.size`). */
  size?: 'line';
}>;

/**
 * One part of a host-owned Account Session (plan 05 §4.2). `provider` mounts the one Session
 * controller, resolved inside the mounted surface's own account scope; `transcript` and `composer`
 * render slots of the nearest host controller; `chat` is provider plus parts in the host's standard
 * layout. Authors receive no renderer, state, or callback: only the Session id and the read-only
 * choice cross this seam.
 */
export type PluginUiSessionPartPresentation =
  | Readonly<{ part: 'provider'; sessionId: string; readOnly: boolean; presented?: boolean; children: ReactNode }>
  | Readonly<{ part: 'transcript'; testID?: string }>
  | Readonly<{ part: 'composer'; testID?: string }>
  | Readonly<{ part: 'chat'; sessionId: string; readOnly: boolean; presented?: boolean; testID?: string }>;

/**
 * One request to present a page's declared widget area (`WidgetSurface area="pinned"`). The
 * operation port is the mounted Host API's `widgetArea`, already bound by the host to this page's
 * plugin, Account and declared area; the context is the page's readable input, admitted against the
 * area's declared schema on every operation. The host owns everything drawn inside: catalog,
 * gallery, Set up, frames, layout and access.
 */
export type PluginUiWidgetAreaPresentation = Readonly<{
  area: string;
  context: Readonly<Record<string, JsonValue>>;
  port: PluginUiWidgetAreaPortV1;
  title?: string;
  description?: string;
  testID?: string;
}>;

/**
 * A fact on the line under a detail's title; one with `onPress` leads to the thing it names ("Part of New checkout").
 * `prefix` holds plain words before the link ("From" before a conversation's name), so only the name is the link.
 * `place` marks what the item stands inside ("Part of New checkout"): where a bar above names it, the way there is the bar's.
 */
export type PluginUiDetailFact = string | Readonly<{ key: string; text: string; prefix?: string; place?: true; onPress: () => void }>;

/**
 * Why an item is asking for its reader, said once as the first fact of its header's line: one word in the attention
 * ink (needs you) or the danger ink (failed), with its dot. Absent when the reason is already said by another fact.
 */
export type PluginUiDetailAttentionFact = Readonly<{ text: string; tone: 'attention' | 'danger' }>;

/** How a details band draws its title: the page's title (default), or the last crumb after its `leading` control. */
export type PluginUiDetailTitlePresentation = 'title' | 'crumb';

/**
 * What a plugin's `DetailsPane` asks the host to show in the page's app details pane: the pane's header
 * band (title, subtitle, actions, close) and the detail itself. The host owns the pane's geometry,
 * persisted width, docked/overlay decision, Escape and focus return.
 */
export type PluginUiDetailsPanePresentation = Readonly<{
  open: boolean;
  /** The header band's title; omitted, the detail draws its own heading and close control. */
  title?: string;
  /** Private semantic binding to the incumbent pane header, never an author DOM/native-ref API. */
  headingRef?: (target: HappierFocusable | null) => void;
  /**
   * The line under the title. Separate facts (where it lives, who opened it, its branches) go as segments: the
   * header joins them and wraps whole facts, never inside one.
   */
  subtitle?: string | readonly PluginUiDetailFact[];
  /** Where the item lives, outermost first: the band draws it above the title, with its actions on that row. */
  breadcrumb?: readonly string[];
  /** The item's identity mark beside the title (a kind glyph); it stands on its own, with no tile. */
  leading?: ReactNode;
  /** A mark leading the subtitle line (the source's brand mark). */
  subtitleLeading?: ReactNode;
  /** The one fact that needs the reader, leading the line before its mark (a detail's "Review requested"). */
  subtitleAttention?: PluginUiDetailAttentionFact;
  /** `crumb`: the title is the last crumb after `leading`, at the line's size in secondary ink. */
  titlePresentation?: PluginUiDetailTitlePresentation;
  actions?: ReactNode;
  onClose(): void;
  children?: ReactNode;
  testID?: string;
}>;

/**
 * The page's app details pane, when the host placed this surface in a pane host (app and plugin pages).
 * Package-private: authors use the public `DetailsPane` (and `Collection`, which opens its items there).
 */
export type PluginUiDetailsPaneHost = Readonly<{
  /**
   * Whether the pane sits beside the page right now. False on phones and with side panes turned off:
   * the detail is then pushed inside the page. A hook: call it unconditionally from a component.
   */
  useAvailable(): boolean;
  /** Whether the mounted pane still contains web focus, including while its content is leaving. */
  isFocusWithin?(): boolean;
  /** Publishes the pane from where the detail is declared; renders nothing in place. */
  renderDetailsPane(input: PluginUiDetailsPanePresentation): ReactNode;
}>;

/**
 * What a plugin tab asks the host to show in the pane header it already draws for that tab (the
 * session sidebar band, a phone surface's large title): the one live line under the title and the
 * trailing actions, before ⋯. The host owns the header's layout, its title and what fits.
 */
export type PluginUiPaneHeaderPresentation = Readonly<{
  /** The live line's facts, joined by " · " ("1 needs you"); `null` for none. */
  line: readonly PluginUiPaneHeaderLineSegment[] | null;
  /** The trailing actions (a "+" and its menu), rendered in the header with this plugin's context. */
  actions: ReactNode | null;
  /** A widget frame's name for what this body shows, in place of the widget's generic name; tab headers ignore it. */
  title?: string | null;
  /** A widget frame's quiet source beside its title, in place of the plugin's name; tab headers ignore it. */
  caption?: string | null;
  /** A widget frame's footer link, "Open <caption>": the page the glance comes from. Tab headers ignore it. */
  open?: (() => void) | null;
  /** Attention fact inside the widget’s Open link. Tab headers ignore it. */
  openAttention?: string | null;
}>;

/** Bounded presentation facts: attention styles the fact, never grants authority. */
export type PluginUiPaneHeaderLineSegment = string | Readonly<{ text: string; attention: true }>;

/**
 * The pane header of the tab the host mounted this surface in, or the header of its widget frame;
 * absent where the surface has no such header (a page). Package-private: authors use the public
 * `PaneHeaderContent`.
 */
export type PluginUiPaneHeaderHost = Readonly<{
  /** Publishes the header content from where it is declared; renders nothing in place. */
  renderPaneHeader(input: PluginUiPaneHeaderPresentation): ReactNode;
}>;

/** A Machine that is off while something waits for it, with the app's own way to start it. */
export type PluginUiWaitingMachine = Readonly<{
  /** The machine as a sentence names it, for content that says more than "waiting"; absent from older hosts. */
  machineName?: string;
  /** "Waiting for MacBook Pro", or "Starting MacBook Pro" once a start was asked for. */
  title: string;
  /** Why it is still off, when that is known: a refused start, or one waiting for approval. */
  reason?: string;
  tone: 'neutral' | 'warning';
  action?: Readonly<{ label: string; onPress(): void }>;
}>;

/** A role a Machine doesn't run, which something on this page needs there. */
export type PluginUiMachineRoleOff = Readonly<{
  machineName: string;
  /** Switches it on through the app's own roles owner; false when that didn't happen. Absent with `reason`. */
  turnOn?(): Promise<boolean>;
  busy: boolean;
  /** Why this person can't switch it now: the machine is off, or somebody else manages it. */
  reason?: string;
}>;

/** `'page'` is the Machine this page runs on. */
export type PluginUiMachineTarget = string | 'page' | null;

export type PluginUiHomeChannelAppPlace = Readonly<
  | { kind: 'directMessage' }
  | { kind: 'guildChannel'; guildId: string; channelId: string }>;

/** Channel apps this Home runs itself: a person adds one to their workspace instead of creating their own. */
export type PluginUiHomeChannelApps = Readonly<{
  pluginIds: readonly string[];
  /** The ones of them approved for one place instead of a whole workspace: `add` needs that place. */
  placePluginIds: readonly string[];
  /** Plugins whose setup starts with webhooks here: only a webhook can wake the computer this page works with. */
  webhookFirstPluginIds: readonly string[];
  progress: Readonly<
    | { kind: 'idle' }
    | { kind: 'opening' | 'approving' | 'finishing'; pluginId: string }
    /** `reason` is the app's own words for a failure that isn't the provider's or the Home's. */
    | { kind: 'failed'; pluginId: string; code: string; reason?: string; retry?: () => void }
    /** Approved: all the provider's setup needs, and the approval creating a connection uses once. */
    | { kind: 'added'; pluginId: string; setupInput: Readonly<Record<string, JsonValue>>; installationAuthorizationRef: string }>;
  /** Opens the provider's approval; the person comes back to this page. */
  add(pluginId: string, place?: PluginUiHomeChannelAppPlace): void;
  /** The channel a pasted link names, or null when it names none. */
  readPlaceLink(link: string): PluginUiHomeChannelAppPlace | null;
  /** Forgets the last answer, once it is used or no longer wanted. */
  reset(): void;
}>;

/**
 * Host-owned product renderers that a bundled plugin surface may delegate to.
 *
 * This is deliberately package-internal. Authors get semantic components such
 * as `Markdown` and `CodeBlock`; they never receive Happier's renderer objects,
 * navigation roots, or modal/portal infrastructure.
 */
type PluginUiChannelEmailEndpoint = Readonly<{
  endpointId: string;
  mailbox: string;
  receivingAddress: string;
  credentialRef: QualifiedConnectedAccountRef;
}>;

export type PluginUiPresentationHost = Readonly<{
  /** Same-realm checkout events for the mounted Project's repository catalog. */
  subscribeProjectRepositoryCatalog?(
    catalog: Readonly<{ directory: string; manifest: string }>,
    onChange: () => void,
  ): () => void;
  /** Presentation and recovery of a Machine prerequisite already classified by the Resource owner. */
  readMachineResourceRecovery?(): Readonly<{
    description: string;
    action?: Readonly<{ label: string; onPress(): void; testID?: string }>;
  }> | undefined;
  /** A host recovery for this settled Action's typed refusal. */
  renderActionFailureRecovery?(failure: PluginUiActionFailureV1): ReactElement | undefined;
  /** The same selected-subject controller core resource pages use; no plugin-only attachment owner. */
  renderAutomationsSection?(props: AutomationsSectionProps): ReactNode;
  /** The selected subject uses the same mounted Run window owner as core Workflows. */
  renderWorkflowRunsForSubject?(props: WorkflowRunsForSubjectProps): ReactNode;
  /** The incumbent picker owns demand and contributed list reads. */
  renderAutomationSubjectPicker?(props: AutomationSubjectPickerProps): ReactNode;
  /** Host-created editors retain the package's existing drafts and notice owner. Absent in hosted HTML. */
  renderActionPropertyList?(props: PropertyListProps): ReactElement;
  renderActionIconButton?(props: IconButtonProps): ReactElement;
  renderActionForm?(props: FormProps): ReactElement;
  renderActionToggle?(props: ToggleProps): ReactElement;
  /**
   * Same-realm hosts draw an `Action.Control` where the author declared it, so it stays inside the
   * presentation (dialog, sheet or pane) that hosts it. `control` is the bound registration, `null`
   * until the host admits it; the host button keeps the only physical gesture. Absent where the
   * author tree is framed: the control stays in the mount's slot.
   */
  renderActionControl?(input: Readonly<{
    control: PluginUiActionControl | null;
    presentation: PluginUiActionControlPresentation;
    reviewedInput?: JsonValue;
    /** The height of the Buttons it stands beside; the host's page control height when absent. */
    size?: 'normal' | 'small' | 'sheet';
  }>): ReactElement | null;
  /** Host-private synchronous press scope; never carried by public Host API requests. */
  runPress?(event: unknown, invoke: () => unknown): unknown;
  /** Same-realm presentation capability; task reads and grants remain with the incumbent ShareSheet. */
  taskShareSheet?: HostTaskShareSheet;
  /** Same-realm way into the person's own private composer; the Task gets only the note they write. */
  taskOwnWork?: HostTaskOwnWork;
  /** Same-realm hook: a Machine this content waits for, in the app's words; null once it answers or is unknown. */
  useWaitingMachine?(machine: PluginUiMachineTarget): PluginUiWaitingMachine | null;
  /** Same-realm hook: what the start window says about a Machine now. */
  useSessionStartReadiness?(machine: HostSessionStartMachine): HostSessionStartReadiness | null;
  useSessionStartSetupReadiness?(setup: HostSessionStartSetup | null): readonly HostSessionStartSetupBlock[];
  artifactCovers?: ArtifactCoverPresenter;
  /** Renders the Home’s wake steps for the opened connection. */
  renderChannelWake?(input: Readonly<{
    sourceInstanceId: string;
    channelTitle: string;
    waiting: PluginUiWaitingMachine | null;
    waitingBanner: ReactElement | null;
    wakeFailureBanner: ReactElement | null;
    email?: PluginUiChannelEmailEndpoint;
    registerEmailSave?: (renew: (saved: PluginUiChannelEmailEndpoint) => Promise<void>) => () => void;
  }>): ReactElement;
  /** Same-realm hook: a role this content needs on a Machine that doesn't run it; null once it does or is unknown. */
  useMachineRoleOff?(machine: PluginUiMachineTarget, roleId: string): PluginUiMachineRoleOff | null;
  /** Same-realm hook: the channel apps this Home runs, and adding one to the person's workspace. */
  useHomeChannelApps?(): PluginUiHomeChannelApps;
  usePluginSettingsLink?(): Readonly<{ title: string; onPress: () => void }>;
  /** Same-realm hook: the app retains source acquisition, Action lifetime and per-path observation. */
  useScmFileViewed?(params: ScmFileViewedRequest, executeAction?: PluginUiHostApi['executeAction']): ScmFileViewedSource | null;
  /** Same-realm hook: the list | tree choice, folders and tree row lead of the app's own change lists. */
  useChangedFilesDisplay?(): HostChangedFilesDisplay;
  /** Existing Account preference, read through the host's Setting owner. */
  useScmIncludeCoAuthoredBy?(): boolean;
  /** Same-realm hook: the app's collaboration people directory (the share sheet's), read only while demanded. */
  useShareGrantRowPresentation?(): ShareGrantRowPresentation;
  shareSheet?: ShareSheetHost;
  renderCodeEditor?(request: HappierCodeEditorRequest): ReactNode;
  usePeopleDirectory?(request: HostPeopleDirectoryRequest): HostPeopleDirectory | null;
  /** Group display names from already-admitted Project folder grant rows. */
  useProjectFolderAudienceGroupNames?(
    grants: readonly Pick<ResourceAccessGrantRowV1, 'principal' | 'groupName'>[],
  ): ReadonlyMap<string, string | null>;
  /** Same-realm factories reuse the app's Activity and viewer-device last-look owners. */
  databaseWorkbench?: HostDatabaseWorkbench;
  renderDeploymentInsights?(input: DeploymentInsightsPresentation): ReactNode;
  /** Device-local collection widths, already scoped to this plugin by the host. */
  panelSizing?: Readonly<{
    useWidth(resizeKey: string): Readonly<{
      widthPx: number | undefined;
      commit(widthPx: number): void;
      reset(): void;
    }>;
  }>;
  /** Same-realm surfaces join the incumbent mounted Find owner. */
  find?: FindSurfaceRegistrationHost;
  /** The incumbent host viewport policy, carried by a same-realm physical scroller. */
  createScrollActivityTracker?(scrollRef: RefObject<unknown>, horizontal: boolean): PluginUiScrollActivityTracker;
  /** Same-realm page List rows forward the window owner’s presentation fact to their contents. */
  renderCollectionRowPresentation?(presented: boolean, content: ReactNode): ReactNode;
  /**
   * The containing pane header's scroll-linked shade. A surface's primary vertical scroller reports its
   * distance from the top through the hook's reporter; nested and horizontal scrollers never do. The hook
   * is stable for the host's life and returns null outside a header-owning pane. Presentation only.
   */
  paneHeaderScroll?: Readonly<{
    useReporter(): ((distancePx: number) => void) | null;
    /**
     * A fixed band inside the pane that bounded scrollers sit beneath (a tab strip over its panels): the primary
     * scrollers under it report to the band's own shade instead of the pane header's. `passThrough` keeps the
     * enclosing scope (the band is not standing over its panels now); toggling it keeps the tree.
     */
    renderBandScope?(input: Readonly<{ passThrough: boolean; children: ReactNode }>): ReactNode;
    /** The scroll-linked shade beneath that band, drawn at the top edge of what scrolls under it. */
    renderBandShade?(): ReactNode;
  }>;
  renderVoiceMarkArt?(input: Omit<VoiceMarkArtProps, 'fallback'>): ReactNode;
  renderVoicePresence?(input: Omit<VoicePresenceProps, 'fallback' | 'presented'>): ReactNode;
  useVoiceAttempt?(): VoiceAttemptPresentation | null;
  useVoiceReadAloudPhase?(): VoiceReadAloudPhase | null;
  renderVoiceMark?(input: Omit<VoiceMarkProps, 'fallback'>): ReactNode;
  renderVoiceStatusLine?(input: Omit<VoiceStatusLineProps, 'fallback'>): ReactNode;
  renderVoiceTransport?(input: Omit<VoiceTransportProps, 'fallback'>): ReactNode;
  renderVoiceCompactTranscript?(input: Omit<VoiceCompactTranscriptProps, 'fallback'>): ReactNode;
  /**
   * Draw one Daybreak empty-state scene through the host's scene renderer, which owns the ink, line
   * widths, the planet, motion and theme. Absent, a state keeps its glyph.
   */
  renderScene?(input: HappierSceneRenderRequest): ReactNode;
  renderStatusCell?(input: Omit<StatusCellProps, 'label' | 'fallback'> & Readonly<{ presented: boolean }>): ReactNode;
  renderSetupBlockTile?(input: Omit<SetupBlockTileProps, 'fallback'>): ReactNode;
  renderSetupBlockGrid?(input: Omit<SetupBlockGridProps, 'fallback'>): ReactNode;
  renderDictationButton?(input: Omit<DictationButtonProps, 'fallback'> & Readonly<{ presented: boolean }>): ReactNode;
  /**
   * The host's leaves for `CollectionSavedViewsStrip`, so a plugin's strip is the host's strip. Absent (a hosted-web
   * realm), the public page tabs draw it and the gestures and digit shortcuts have no host owner to reach.
   */
  collectionSpacesStrip?: Readonly<{
    renderTabs: (input: import('../presentation/collection/CollectionSpacesStrip.js').HappierCollectionSpacesStripTabsInput) => ReactNode;
    useEdgeMask: () => import('../presentation/collection/CollectionSpacesStrip.js').HappierCollectionSpacesStripEdgeMask;
    useReducedMotion?: () => boolean;
    useOrdinalLabel?: () => (ordinal: number) => string | undefined;
    useOrdinalCommands?: (input: Readonly<{ enabled: boolean; selectOrdinal: (ordinal: number) => boolean }>) => void;
    useReorder?: (input: Readonly<{
      testID: string;
      items: readonly Readonly<{ id: string; name: string }>[];
      onReorder?: (id: string, beforeId: string | null) => Promise<boolean>;
    }>) => Readonly<{ wrapList: (tabs: ReactNode) => ReactNode; wrapTab: (id: string, tab: import('react').ReactElement) => ReactNode }>;
    SwipeZone?: import('react').ComponentType<Readonly<{
      testID: string;
      canPrevious: boolean;
      canNext: boolean;
      onCommit: (direction: -1 | 1) => void;
      children: ReactNode;
    }>>;
  }>;
  /**
   * The person's Columns choice for a Collection that opts in (`CollectionProps.columns`): the field keys it draws,
   * in order, read from the host's one column-preference owner. `null` while the person has made no choice (or the
   * host cannot read it): the Collection draws its declared default. Absent (a hosted-web realm), the same default.
   */
  collectionColumns?: Readonly<{
    useShownFieldKeys(input: Readonly<{
      collectionId: string;
      fields: readonly Readonly<{ key: string; defaultHidden: boolean }>[];
    }>): Readonly<{ shownKeys: readonly string[]; pinnedKeys: readonly string[]; hiddenKeys: readonly string[] }> | null;
  }>;
  /** The person's needs-you highlight facts for `CollectionRowNeedsYouHighlight`; read only by a row that needs them. */
  collectionRowNeedsYou?: Readonly<{ useFacts(): Readonly<{ preference: import('../presentation/collection/needsYouHighlight.js').HappierNeedsYouHighlightPreference; reducedMotion: boolean; presented: boolean }> }>;
  /** Thin presentation requests; the existing mounted host owns identity, gestures and Actions. */
  renderDragSource?(input: DragSourceProps): ReactNode;
  renderDropTarget?(input: DropTargetProps): ReactNode;
  /** Same flat-list gestures and chooser as core; callers retain membership and the receiving write. */
  renderEntityFlatReorderList?(input: EntityFlatReorderListProps): ReactNode;
  /** The incumbent host material owner; no settings or platform policy enters the author API. */
  renderMaterialSurface?: import('../presentation/layout/Surface.js').HappierMaterialSurfaceRender;
  /** Same-realm app menu and hints, shared with the app's own selection bars. */
  selectionBarHost?: Pick<import('../presentation/interaction/SelectionActionBar.js').HappierSelectionActionBarHost, 'OverflowMenu' | 'ActionHint' | 'VerbStrip'> & Readonly<{
    /** The shell's existing page-bar claim; its result also selects the phone capsule. */
    useClaimsPhoneBottom?(shown: boolean): boolean;
    /**
     * Where the bar stands, as a core page bar does: the phone's bottom slot while `active` (claimed), else pinned over
     * the enclosing page bar frame on a wide layout, its seat keeping room under the list while `shown`.
     */
    BarFrame?: ComponentType<Readonly<{ active: boolean; shown: boolean; testID?: string; children: ReactNode }>>;
  }>;
  /**
   * The material the one selection bar floats on over its page (the floating edge and lift), the same the host hands
   * its own bars, so a plugin's bar and core's are one surface. Absent, the bar paints `renderMaterialSurface`.
   */
  renderSelectionBarMaterialSurface?: import('../presentation/layout/Surface.js').HappierMaterialSurfaceRender;
  /** Concrete paint from the same host material owner, for native secondary controls. */
  resolveMaterialColor?(input: Readonly<{ color: string; role?: HappierMaterialRole; nested: boolean; translucentColor?: string }>): string;
  /** Incumbent platform image decoder; Session-media acquisition remains in the mounted host API. */
  storedImageHost?: HappierStoredImageHost;
  /** Mounted Files presenter for a by-value document. Carries no file-read or host bridge. */
  renderPassiveDocument?(input: import('../components/PassiveDocument.js').PassiveDocumentProps): ReactNode;
  /** Same-realm presentation of an already admitted image; no read or modal authority crosses this port. */
  mediaStage?: Readonly<{
    open(items: readonly Readonly<{ kind: 'image'; uri: string; title: string; mimeType?: string }>[], index: number): void;
  }>;
  /**
   * Keep a pushed detail's pinned footer above the on-screen keyboard through the host's keyboard
   * owner. `offset` is how much of the footer's bottom padding (its home-indicator inset) may
   * tuck under the open keyboard. Absent (web, a hosted frame), the footer stays at the page's foot.
   */
  renderKeyboardStickyFooter?(input: KeyboardStickyFooterProps): ReactNode;
  /** Existing app presentation owners; no Session read or layout policy crosses these ports. */
  renderBotFace?(input: Omit<BotFaceProps, 'fallback'>): ReactNode;
  /**
   * The app's one Run report card for an exact Run in the mount's Account. The host reads the retained report;
   * `fallback` is drawn while it has none. No report content crosses this port.
   */
  renderReturnedArtifactPreview?(input: import('../components/ReturnedArtifactPreview.js').ReturnedArtifactPreviewProps): ReactNode;
  renderWorkerUpdateCard?(input: import('../components/WorkerUpdateCard.js').WorkerUpdateCardProps): ReactNode;
  /**
   * The app's one Discussion timeline and composer for an item-anchored thread in the mount's Account.
   * Keys, decryption, audience and admission stay with the Discussions owner.
   */
  renderAnchoredDiscussionThread?(input: Omit<import('../components/AnchoredDiscussionThread.js').AnchoredDiscussionThreadProps, 'fallback'>): ReactNode;
  /** The app's one-by-one walk over comments from elsewhere: its lead, its cards and the message at the end. */
  renderCommentWalk?(input: import('../components/CommentWalk.js').CommentWalkProps): ReactNode;
  renderTaskPersonTop?(input: import('../components/TaskPersonTop.js').TaskPersonTopProps): ReactNode;
  renderTaskWorkerScreens?(input: import('../components/TaskWorkerScreens.js').TaskWorkerScreensProps): ReactNode;
  /** The first readable question a Session waits with, answered through the Session's own card and grants. */
  renderSessionQuestion?(input: import('../components/SessionQuestion.js').SessionQuestionProps): ReactNode;
  /** One incumbent checklist owns selection, disclosure and log-body presentation. */
  renderPlanChecklistCard?(input: Omit<PlanChecklistCardProps, 'fallback'>): ReactNode;
  renderPageAsideColumns?(input: Omit<PageAsideColumnsProps, 'fallback'>): ReactNode;
  /** Hook: whether the message field this page opened stands over it. */
  usePageFieldOpen?(): boolean;
  renderPagePinnedBar?(input: Omit<PagePinnedBarProps, 'fallback'>): ReactNode;
  /** The existing native alpha-mask leaf; web uses the shared CSS mask directly. */
  renderHorizontalScrollEdgeMask?(input: import('../components/HorizontalScrollEdgeMask.js').HorizontalScrollEdgeMaskProps): ReactNode;
  /** Hook into the containing card's existing phone-sheet binding. */
  useModalCardPhoneSheet?(): boolean;
  /** The incumbent host modal; absent, FlowSheet renders its open content in place. */
  renderFlowSheet?(input: import('../components/FlowSheet.js').FlowSheetProps): ReactElement | null;
  /**
   * The containing host card's footer, when that card hosts a plugin form: footer actions placed here stay pinned
   * beside the card's edge instead of scrolling with the form. Null where the card keeps its own footer.
   */
  useModalCardFooterSlot?(): ((footer: ReactNode | null, captureDraft?: () => unknown) => void) | null;
  /** The host's own date and time picker for `LocalDateTimeField`; absent, the field is typed alone. */
  localDateTimePicker?: import('../presentation/form/LocalDateTimeField.js').HappierLocalDateTimePickerHost;
  /** Qualified row destinations use the incumbent workspace owner; absent hosts keep ordinary activation. */
  renderDestinationRow?(input: NavigationListDestination & Readonly<{
    /** The row's own title: what the carried card and a composer mention call it. */
    title?: string;
    children: ReactNode;
    /** Collection rows retain their List.Item menu owner and merge the host's destination actions there. */
    renderWithSecondaryActions?(actions: Readonly<{
      secondaryActions: NonNullable<ItemProps['secondaryActions']>;
      onSecondaryAction: NonNullable<ItemProps['onSecondaryAction']>;
    }>): ReactNode;
  }>): ReactNode;
  /**
   * The host's motion drivers for the Collection's table ⇄ split transition and its peek disclosure
   * (COLLECTION.md §8). Durations and easings are the host's motion tokens; the animation library stays
   * host-private. Absent (a hosted-web realm), the Collection's changes land at once.
   */
  collectionMotion?: HappierCollectionMotionDriver;
  /** Same-realm platform rendering only; List/Collection retain their state and semantics. */
  collectionVirtualizer?: CollectionVirtualizer;
  /**
   * Same-realm: a List that owns its scroller offers it to what its rows disclose (a diff), so that content windows
   * its lines against the List's one vertical scroller instead of nesting a capped scroller of its own (QB-81).
   * `getScrollNode` returns the platform scroll node; the binding stays host-private.
   */
  renderCollectionScrollRoot?(input: Readonly<{ getScrollNode(): unknown; children: ReactNode }>): ReactNode;
  /**
   * The container the surface is mounted in, as Happier's own states size themselves (`pane` in a
   * session sidebar tab, `phone` on a phone surface, `details` in a details drawer). A plugin state
   * that passes no `size` takes this one, so a plugin tab's empty and loading states match the host's
   * without every author passing it. `line` is a column whose states are one quiet line among its rows
   * (a section of an inspector such as Session Info, a narrow companion column).
   */
  stateSize?: HappierStateSize | 'line';
  /**
   * `quiet`: the container never owns its page's one primary action (a widget card among cards), so every state
   * inside it offers its way forward quiet, as Happier's own states there do. Absent, a state's step keeps its tone.
   */
  stateActions?: 'quiet';
  /** The page's app details pane; absent where the surface is not placed in a pane host. */
  detailsPane?: PluginUiDetailsPaneHost;
  /** The pane header of the tab this surface fills; absent where it has none. */
  paneHeader?: PluginUiPaneHeaderHost;
  /**
   * The page's own scroller, for a page-sized Collection (`scroll="page"`) on a same-realm host page: the host's
   * page scroller with its page anatomy. Absent, the Collection scrolls in a plain scroll view.
   */
  renderPageScroller?(children: ReactNode): ReactNode;
  disclosureMotion?: HappierDisclosureMotionDriver;
  /**
   * A hook: the text edge a plain `List` keeps where it stands (a side pane's, the inset of its title), or nothing where
   * its rows keep their own inset. The host answers per place, so a list in a popover opened from the pane keeps its own.
   */
  usePlainListTextEdgePx?(): number | undefined;
  /**
   * The host's leaves for the floating capsules a plugin draws (`StatusCapsule`, `PresenceCapsule`): its
   * floating material, row type roles, small button, spinner, icon pack, step morph and dock motion, so
   * a plugin's capsule is the host's capsule. Absent (a hosted-web realm), they draw a plain solid
   * capsule whose changes land at once.
   */
  capsuleHost?: HappierCapsuleHost;
  /**
   * The host's platform pointer boundary for the shared companion drag session, so a public
   * `FloatingFrame` drags with the same listener/coordinate owner as Happier's own companions.
   * Absent, web frames move through their keyboard and menu controls; native uses companionNativeFrame.
   */
  companionPointer?: HappierFloatingFramePointerBinding;
  /** Same-realm native pan/animation adapter; native dependencies remain app-owned. */
  companionNativeFrame?: import('react').ComponentType<HappierFloatingFrameNativeBindingProps>;
  /** Each mounted read-only viewer is admitted and disposed by the app's capture owner. */
  renderLiveStream?(input: HappierLiveStreamProps): ReactNode;
  /** The host's motion for the agent cursor (`AgentCursor`). Absent, the hand lands at once. */
  agentCursorMotion?: HappierAgentCursorMotionDriver;
  /**
   * The host's real type-role styles (family, tracking, tabular figures and a
   * heading step) for same-realm surfaces. The public theme snapshot carries
   * only metrics; this is the same-realm host fact every shared text owner
   * reads when present (`presentation/text/typeRole.ts`).
   */
  typography?: HappierUiTypography;
  /**
   * The host's configuration-page colour roles (sheets, row seams, field boxes,
   * switches, segmented choices, tiles) for same-realm surfaces. The public
   * theme snapshot carries no such roles; without this fact shared components
   * resolve them from the snapshot. A new value accompanies a theme change.
   */
  palette?: HappierUiPalette;
  /**
   * The navigation chrome the plugin page is mounted in (title shown by the
   * chrome, the back control, the content column), so the public `PageHeader`
   * and page sections place themselves exactly as Happier's own pages do.
   */
  pageChrome?: HappierPageChromeInternal;
  /** Manifest-owned brand fact for the mounted plugin; authors cannot replace it. */
  brand?: Readonly<{
    displayName: string;
    monochrome?: boolean;
    resource?: Readonly<{ pluginId: string; localId: string }>;
  }>;
  /**
   * Resolve one exact installed package name inside the host. The plugin never
   * receives the installed-package projection, a catalog, or a lookup map.
   */
  resolveBrandDisplayName?(pluginId: string): string | undefined;
  /**
   * Render one exact installed package mark through the host's private Resource
   * lifecycle. This never grants cross-plugin `readResource` authority.
   */
  renderBrandMark?(input: PluginUiTargetBrandMarkInput): ReactElement | undefined;
  /**
   * Render one target-local embedded contributor through the incumbent physical
   * host. This stays package-private: authors receive only `TargetedSurface`,
   * never a renderer, portal, catalog, artifact, or lifecycle control.
   */
  renderTargetedSurface?(input: PluginUiTargetedSurfacePresentation): ReactNode;
  /**
   * A mounted targeted child cannot become a second targeted-surface parent.
   * The host keeps the supplied fallback local and names that deliberate
   * refusal so the author primitive can report it through its installed Host
   * API diagnostic method.
   */
  targetedSurfaceUnavailableReason?: 'unsupported_nested_targeted_surface';
  /**
   * Render one part of a host-owned Account Session (`SessionProvider`, `SessionTranscript`,
   * `SessionComposer`, `SessionChat`). The host's one Session implementation renders it; the plugin
   * never renders a transcript or composer itself. Absent where the host cannot present a Session
   * (isolated tests, hosted-web realms): the author's fallback renders instead.
   */
  renderSessionPart?(input: PluginUiSessionPartPresentation): ReactNode;
  /** One controlled choice/search presenter; no participant inventory or execution authority. */
  renderExecutableParticipantPicker?(input: ExecutableParticipantPickerProps): ReactNode;
  /** Shared Review runner rows; admission and the selected model/account controls stay with their owners. */
  renderReviewRunnerPicker?(input: ReviewRunnerPickerProps): ReactNode;
  /** Open the host's shared changes and walkthrough for an admitted Review. */
  renderReviewRoundChanges?(input: Readonly<{ reviewId: string; roundOrdinal?: number; observedHead?: string }>): ReactNode;
  /**
   * An admitted Review's findings through the host's one Review findings owner (the Review page's rows, decisions,
   * questions and paging), pinned to a round when given. Absent where the host cannot read Reviews: the caller keeps
   * its read-only summary rows. `onSettled` says that the findings, or the state that stands in for them, are drawn,
   * so what the caller draws under them can arrive with them.
   */
  renderReviewRoundFindings?(input: Readonly<{ reviewId: string; roundOrdinal?: number; observedHead?: string; onSettled?: () => void;
    renderNewRoundOffer?: (offer: Pick<HappierReviewNewCommitsProps, 'reviewedHead' | 'refusal' | 'pending' | 'onReview'>) => ReactNode }>): ReactNode;
  renderReviewFindingExtensions?(input: Readonly<{
    reviewId: string;
    commentId: string;
    extensions: NonNullable<ReviewFinding['extensions']>;
  }>): ReactNode;
  /** The existing purpose-target chooser returns references, never credentials. */
  renderConnectedAccountPurposeTargetChooser?(input: ConnectedAccountPurposeTargetChooserProps): ReactNode;
  /** The one secret value text and its reveal/Copy controls; the author's own value and callbacks, no host secret. */
  renderSecretValueText?(input: SecretValueTextProps): ReactNode;
  renderSecretValueControls?(input: SecretValueControlsProps): ReactNode;
  /** The one saved-secret choice list over the host's own catalog; the author receives the chosen reference, never a value. */
  renderSavedSecretChoiceList?(input: SavedSecretChoiceListProps): ReactNode;
  /** Incumbent collection menu primitives; the shared presentation owns the composition. */
  collectionAddMenu?: HappierCollectionAddMenuHost;
  /**
   * Render one declared widget area of this page through the host's one widget area owner (the
   * public `WidgetSurface`). Absent where the host cannot present widgets (isolated tests, a
   * hosted-web realm): the author's fallback renders instead.
   */
  renderWidgetArea?(input: PluginUiWidgetAreaPresentation): ReactNode;
  /**
   * Transfer an opaque public control target through the mounted app host.
   * The app retains layout currentness and platform-specific physical focus;
   * plugin code never receives either owner.
   */
  focusTarget?(target: HappierFocusable): boolean;
  renderMarkdown(input: HappierMarkdownRenderInput): ReactNode;
  renderCodeBlock(input: Readonly<{
    code: string;
    language?: string;
    /** 1-based lines drawn on a failure band (the line that threw). */
    markedLines?: readonly number[];
    selectable: boolean;
    /** Wrap long lines instead of scrolling sideways. */
    wrap?: boolean;
    testID?: string;
  }>): ReactNode;
  /**
   * Render one read-only unified diff through the incumbent product renderer.
   * Parsing, syntax highlighting, settings, and virtualization remain host-owned.
   */
  renderDiffViewer?(input: HappierDiffViewerRequest): ReactNode;
  /**
   * Render a source's changed files through the product's one changed-files review (Session review tab):
   * file index, tree/list modes, continuous diffs, prefetch and find. The host decides which diffs to read.
   */
  renderChangedFilesReview?(input: HappierChangedFilesReviewRequest): ReactNode;
  /**
   * Render editable Markdown through the product's one Markdown editor (Documents, Prompts, Skills, Board notes):
   * its Raw/Rich modes and formatting. The host decides whether Rich is offered.
   */
  renderMarkdownEditor?(input: HappierMarkdownEditorRequest): ReactNode;
  /** The Rich / Raw toggle of the Markdown editor that holds the same control, drawn where its author places it. */
  renderMarkdownEditorModeToggle?(input: Readonly<{ control: HappierMarkdownEditorModeControl; testID?: string }>): ReactNode;
  /** Draw the host's passive tooltip for a projected control and its optional shortcut. */
  renderPassiveControlTooltip?(input: Readonly<{
    anchorRef: React.RefObject<unknown>;
    label: string;
    shortcut?: string;
    activationKey: string;
    hovered?: boolean;
    focused?: boolean;
  }>): ReactNode;
  renderPopover(input: Readonly<{
    open: boolean;
    anchorRef: RefObject<unknown>;
    /** Optional physical ScrollArea source for the incumbent Popover to track. */
    followScrollRef?: RefObject<unknown>;
    /** Focus return stays separate from the measurable positioning anchor. */
    focusReturnRef?: RefObject<unknown>;
    /** Menu rows nominate the physical initial target; the app Popover owns focusing it. */
    initialFocusRef?: RefObject<unknown>;
    placement?: 'auto' | 'top' | 'bottom' | 'left' | 'right';
    /** Semantic disposition selects the host's established portal sizing contract. */
    presentation?: PluginUiPopoverPresentation;
    /**
     * A menu's semantic rows (every Menu, Dropdown and ContextMenu): the host draws them through its one menu
     * (material, rows, search, keyboard, phone panel) rather than `content`, which stays for a host without a menu.
     */
    menu?: PluginUiMenuPresentation;
    /**
     * `anchor` (a field box's choice list) matches the trigger's width. `content` (every other trigger)
     * sizes to the content, with the trigger's width only as a minimum. Hosts that do not size by content
     * ignore it.
     */
    width?: 'anchor' | 'content';
    /** Menu-like content asks the incumbent host Popover to move focus on open. */
    autoFocusOnOpen?: boolean;
    /**
     * On a phone, present the content as the host's bottom sheet under `title`, with `footer` pinned below the
     * scrolling rows (the content then receives `presentation: 'sheet'`). Wider viewports, and hosts without a
     * sheet, keep the anchored popover.
     */
    sheet?: Readonly<{
      title: string;
      footer?: ReactNode;
      /** `none`: the content leads with its own title, so the sheet draws no title band; `title` only names it. */
      header?: 'none';
    }>;
    onRequestClose(): void;
    content(controls: PluginUiPopoverContentControls): ReactNode;
  }>): ReactNode;
  renderIcon(input: Readonly<{
    name: string;
    size: number;
    color?: string;
    accessibilityLabel?: string;
    testID?: string;
  }>): ReactNode;
  /**
   * The caret the host's own disclosure rows end on (it turns down while open), so a package row that folds a body
   * reads like the host's. `density` is `row` (the default) at the end of a row and `compact` beside a meta label.
   * Absent, the package draws its shared chevron.
   */
  renderDisclosureCaret?(input: Readonly<{ expanded: boolean; density?: HappierDisclosureCaretDensity }>): ReactNode;
  /**
   * The checkbox mark the host's own list and tree rows draw (checked, unchecked, or a partly checked group), so a
   * package checkbox reads like the host's. Decorative: the package control owns the press and checked state.
   * Absent, the package draws its own box.
   */
  renderCheckboxMark?(input: Readonly<{ state: 'checked' | 'unchecked' | 'mixed'; size: 'regular' | 'compact' }>): ReactNode;
  /**
   * The mark the host's own lists lead every row with while they are in selection mode (checked for a chosen row), so
   * a package collection in selection mode reads like the host's. Decorative: the row owns the press and the state.
   * Absent, the package draws its checkbox mark.
   */
  renderListSelectionMark?(input: Readonly<{ selected: boolean }>): ReactNode;
  /**
   * The host product's own mark (Happier), for content the host itself holds rather than a package's source (a
   * personal task). Decorative: an adjacent label names the content. Absent, `BrandMark host` draws the mounted
   * plugin's brand.
   */
  renderHostMark?(input: Readonly<{ pixelSize: number; testID?: string }>): ReactNode;
  /** The incumbent pane action; navigation stays with the caller. */
  renderDetailsPaneOpenAsPageButton?(input: DetailsPaneOpenAsPageButtonProps): ReactNode;
  /**
   * Render one QR code through the incumbent app QR renderer. Optional on
   * hosts without that capability; authors must keep a non-visual twin of any
   * QR payload (copyable token or link) because a QR never becomes the only
   * accessible representation of the data it carries.
   */
  renderQRCode?(input: PluginUiQRCodePresentation): ReactNode;
  /**
   * Render one person's mark through the host's avatar owner (the same generated mark and monogram
   * Happier draws for people), sized in points. Absent, the public `Avatar` draws a plain monogram.
   */
  renderAvatar?(input: Readonly<{ name: string; accountId?: string; size: number; supporter?: boolean; testID?: string }>): ReactNode;
  /** Whether the mounted Account's Home presents Supporter rings. */
  supporterRingsEnabled?: boolean;
}>;

const PluginUiPresentationHostContext = createContext<PluginUiPresentationHost | null>(null);

/** @internal The surface bridge re-provides this across the host's details pane (`components/surfaceBridge.tsx`). */
export const PLUGIN_UI_PRESENTATION_HOST_CONTEXT_INTERNAL = PluginUiPresentationHostContext;

/**
 * Physical scroll identity for a plugin-owned ScrollArea. This is private
 * composition data only: the app Popover still owns listener registration,
 * positioning, and currentness.
 */
const PluginUiPopoverScrollSourceContext = createContext<RefObject<unknown> | null>(null);

export function PluginUiPresentationHostProviderInternal(props: Readonly<{
  host: PluginUiPresentationHost;
  children?: ReactNode;
}>) {
  return createElement(PluginUiPresentationHostContext.Provider, { value: props.host }, props.children);
}

export function PluginUiPopoverScrollSourceProvider(props: Readonly<{
  scrollSourceRef: RefObject<unknown>;
  children?: ReactNode;
}>) {
  return createElement(
    PluginUiPopoverScrollSourceContext.Provider,
    { value: props.scrollSourceRef },
    props.children,
  );
}

export function useOptionalPluginUiPresentationHost(): PluginUiPresentationHost | null {
  return useContext(PluginUiPresentationHostContext);
}

const EMPTY_PROJECT_FOLDER_GROUP_NAMES: ReadonlyMap<string, string | null> = new Map();

export function useProjectFolderAudienceGroupNames(
  grants: readonly Pick<ResourceAccessGrantRowV1, 'principal' | 'groupName'>[],
): ReadonlyMap<string, string | null> {
  const host = useOptionalPluginUiPresentationHost();
  return host?.useProjectFolderAudienceGroupNames?.(grants) ?? EMPTY_PROJECT_FOLDER_GROUP_NAMES;
}

export function useOptionalArtifactCoverPresenter(): ArtifactCoverPresenter | undefined {
  return useOptionalPluginUiPresentationHost()?.artifactCovers;
}

/** Returns the mounted host’s renderer for a channel wake. */
export function useChannelWakeRenderer(): PluginUiPresentationHost['renderChannelWake'] {
  return useOptionalPluginUiPresentationHost()?.renderChannelWake;
}

/** The Machine this content waits for, while it is off. `null` asks nothing; a host without the reader says nothing. */
export function useWaitingMachine(machine: PluginUiMachineTarget): PluginUiWaitingMachine | null {
  return useOptionalPluginUiPresentationHost()?.useWaitingMachine?.(machine) ?? null;
}

/** The role this content needs, while that Machine doesn't run it. `null` asks nothing. */
export function useMachineRoleOff(machine: PluginUiMachineTarget, roleId: string): PluginUiMachineRoleOff | null {
  return useOptionalPluginUiPresentationHost()?.useMachineRoleOff?.(machine, roleId) ?? null;
}

const NO_HOME_CHANNEL_APPS: PluginUiHomeChannelApps = Object.freeze({
  pluginIds: Object.freeze([]), placePluginIds: Object.freeze([]), webhookFirstPluginIds: Object.freeze([]), progress: Object.freeze({ kind: 'idle' }),
  add: () => {}, readPlaceLink: () => null, reset: () => {},
});

/** The channel apps this Home runs itself; none where the host doesn't offer them. */
export function useHomeChannelApps(): PluginUiHomeChannelApps {
  return useOptionalPluginUiPresentationHost()?.useHomeChannelApps?.() ?? NO_HOME_CHANNEL_APPS;
}

/** Whether the message field this page opened stands over it; the page then leaves acting to the field. */
export function usePageFieldOpen(): boolean {
  return useOptionalPluginUiPresentationHost()?.usePageFieldOpen?.() ?? false;
}

/** Native plugin surfaces use the app's Settings destination owner. */
export function usePluginSettingsLink(): ReturnType<NonNullable<PluginUiPresentationHost['usePluginSettingsLink']>> | undefined {
  return useOptionalPluginUiPresentationHost()?.usePluginSettingsLink?.();
}

export function useOptionalPluginUiPopoverScrollSource(): RefObject<unknown> | null {
  return useContext(PluginUiPopoverScrollSourceContext);
}
