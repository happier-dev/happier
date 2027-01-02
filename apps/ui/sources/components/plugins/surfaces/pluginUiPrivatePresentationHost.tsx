import { SelectionBarVerbStrip } from '@/components/ui/selection/SelectionBarVerbStrip';
import { useCollectionShownFieldKeys } from '@/components/ui/lists/collection/useCollectionColumnPreferences';
import type { HappierCodeEditorRequest } from '@happier-dev/plugin-ui/presentation';
import { PluginModalCardFooterSlotContext } from './pluginModalCardFooterSlot';
import { PluginFlowSheet } from './PluginFlowSheet';
import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import type { PluginSurfaceActionControls } from './pluginSurfaceActionControls';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeAcknowledgedWorkspaceWrites } from '@/sync/domains/workspaces/files/workspaceFileAcknowledgements';
import { subscribeWorkspaceRepositoryDirectoryRevision } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectoryRevision';
import { tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { normalizeRelativeLocalPath } from '@/utils/path/resolvePathRelativeToRoot';
import type { PluginSurfaceTarget } from '@happier-dev/plugin-sdk/ui';
import type { WorkflowActionCallerContext } from '@/sync/domains/workflows/callWorkflowAction';
import { PluginPageHostSection } from '../shared/PluginPageHostSection';
import { createPluginUiActionBindingPresentation } from '@happier-dev/plugin-ui/advanced';
import {
    PluginUiMarkdown, PluginUiPrivateDiffViewer, PluginUiPrivateChangedFilesReview, PluginUiPrivateMarkdownEditor, MarkdownEditModeToggle, CodeBlockView, ProseDiffViewer, QRCode,
    PluginVoicePresence, PluginVoiceMark, PluginVoiceStatusLine, PluginVoiceTransport, PluginVoiceCompactTranscript,
    PluginDictationButton, VoiceMarkArt, VoiceStatusCell, SceneArt, SessionBotFace, SessionBotMark,
    ExecutableParticipantPickerPresentation,
} from './pluginUiPrivateContent';
import { PierreScrollRootVirtualizerProvider } from '@/components/ui/code/diff/pierre/PierreScrollRootVirtualizerProvider';
import type { PluginMarkdownWorkspace } from './PluginUiMarkdown';
import { usePluginVoiceAttempt, usePluginVoiceReadAloudPhase } from './PluginVoicePresence';
import { useCollectionRowNeedsYouHostFacts } from '@/components/ui/lists/collection/CollectionRowNeedsYouHighlight';
import { createCollectionSpacesStripHost, PluginEntityFlatReorderList } from '@/components/ui/lists/collection/collectionSpacesStripHost';
import * as React from 'react';
import { PlanChecklistCard } from '@/components/systemTasks/planChecklist/PlanChecklistCard';
import { useScmFileViewed } from '@/components/sessions/files/comparison/useScmFileViewed';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { usePluginUiPeopleDirectory } from './usePluginUiPeopleDirectory';
import { usePluginUiChangedFilesDisplay } from './usePluginUiChangedFilesDisplay';
import { isUiAccountActionForeignMachine } from '@/sync/ops/actions/accountActionDeps';
import { storage, useServerScopedMachine } from '@/sync/domains/state/storage';
import { resolveServerScopedMachine, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readMachineInventoryRowReadiness } from '@/sync/domains/machines/resolveServerScopedMachines';
import { readContributedActionMachineAccess } from '@/sync/domains/machines/readContributedActionMachineAccess';
import { DESIGN_REPO_LIST_LOCAL_IDS_V1, DESIGN_SCREENSHOT_ACTION_REF_V1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildActionIdsV1';
import { useMachineRoleOff } from '@/components/machines/security/useMachineRoleOff';
import { useHomeChannelApps } from '@/components/plugins/homeChannelApps/useHomeChannelApps';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useResourceGrantGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { createDatabaseActivityController } from '@/hooks/databases/activityController';
import { useWorktreeDatabaseTargetChanges } from '@/hooks/databases/useWorktreeDatabaseTargetChanges';
import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { createDatabaseStatsLastLook } from '@/sync/domains/databases/lastLook';
import type { HostDatabaseWorkbench, HostTaskOwnWork, HostTaskShareSheet } from '@happier-dev/plugin-ui/hostApi';
import { TaskPersonTop } from '@/components/sharing/tasks/TaskPersonTop';
import { TaskWorkerScreens } from '@/components/sharing/tasks/TaskWorkerScreens';
import { showTaskOwnWork } from '@/components/sharing/tasks/showTaskOwnWork';
import { showTaskShareSheet } from '@/components/sharing/tasks/showTaskShareSheet';
import { PluginUiMenuPresentation } from './pluginUiMenuPresentation';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { ListSelectionMark, SelectionCheckGlyph, type SelectionCheckSize, type SelectionCheckState } from '@/components/ui/selection/SelectionCheckGlyph';
import { HeaderLogo } from '@/components/ui/navigation/HeaderLogo';
import type { VoicePresenceProps, VoiceMarkProps, VoiceStatusLineProps, VoiceTransportProps, VoiceCompactTranscriptProps } from '@happier-dev/plugin-ui';
import { PaneHeaderScrollScope, PaneHeaderShade, usePaneHeaderScrollSink } from '@/components/appShell/panes/paneHeaderScroll';
import { COMPANION_WEB_POINTER_BINDING } from '@/components/companion/interaction/useCompanionPointerDragSession';
import { NativeFloatingFrame } from '@/components/companion/interaction/NativeFloatingFrame';
import type { PluginProjectionInstalledPackageV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type {
    PluginUiInstanceKeyV1,
    PluginUiJsonValueV1,
    PluginUiTargetedContributionSurfaceV1,
} from '@happier-dev/protocol/plugins/ui';
import {
    AccessibilityInfo,
    findNodeHandle,
    Platform,
    StyleSheet,
    View,
    type StyleProp,
    type ViewStyle,
} from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
    normalizeHappierCodeLanguage,
    resolveHappierDiffViewerRequest,
    type HappierDiffViewerRequest,
    resolveHappierChangedFilesReviewRequest,
    type HappierChangedFilesReviewRequest,
    resolveHappierMarkdownEditorRequest,
    type HappierMarkdownEditorRequest,
    type HappierImageSize,
    type HappierMarkdownRenderInput,
    type HappierMaterialRole,
    type HappierSceneRenderRequest,
    type HappierSurfaceProps,
} from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { CORE_COLLECTION_ADD_MENU_HOST } from '@/components/ui/lists/collection/CollectionAddMenu';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { useHomeAccountProfiles } from '@/components/account/useHomeAccountProfiles';
import { resolveAccountActorAvatar } from '@/sync/domains/account/accountActorPresentation';
import { useSurfaceContext } from '@happier-dev/plugin-ui';
import { SetupBlockTile } from '@/components/ui/setupBlocks/SetupBlockTile';
import { SetupBlockGrid } from '@/components/ui/setupBlocks/SetupBlockGrid';
import type { DictationButtonProps, StatusCellProps, VoiceMarkArtProps, SetupBlockTileProps, SetupBlockGridProps } from '@happier-dev/plugin-ui';
import { STORED_IMAGE_HOST } from '@/components/ui/media/StoredImagePicture';
import type {
    HappierAgentCursorMotionDriver,
    HappierCapsuleHost,
    HappierDisclosureMotionDriver,
} from '@happier-dev/plugin-ui/presentation';
import { reanimatedAgentCursorMotion } from '@/components/ui/motion/reanimatedAgentCursorMotion';
import { CORE_CAPSULE_HOST } from '@/components/ui/status/capsuleHost';
import { useSidePaneTextEdgePx } from '@/components/ui/lists/listPresentation';
import { reanimatedDisclosureMotion } from '@/components/ui/lists/ExpandableItem';
import { reanimatedCollectionMotion } from '@/components/ui/motion/reanimatedCollectionMotion';
import { Popover } from '@/components/ui/popover/Popover';
import { DeferredAnchoredTooltip } from '@/components/ui/overlays/DeferredAnchoredTooltip';
import { withShortcut } from '@/keyboard/withShortcut';
import { renderThemeMaterialSurface } from '@/components/ui/glass/GlassSurface';
import { CoreSelectionBarOverflowMenu, CoreSelectionBarActionHint } from '@/components/ui/selection/selectionBarPresentation';
import { renderSelectionBarMaterialSurface } from '@/components/ui/selection/selectionBarMaterialSurface';
import { HostedSelectionActionBarFrame } from '@/components/ui/selection/SelectionActionBarPinnedFrame';
import { useClaimPhoneBottomForPageBar } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS } from '@/components/ui/popover/modalAwareFloatingPopoverPortalOptions';
import { POPOVER_PREFERRED_ROOM_PX } from '@/components/ui/popover/popoverPreferredRoom';
import { Text } from '@/components/ui/text/Text';
import {
    resolvePluginUiIconName,
    type PluginUiIconDirection,
} from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import type { HappierUiPalette } from '@happier-dev/plugin-ui/environment';
import type { PluginUiSessionPartPresentation, PluginUiWidgetAreaPresentation } from '@happier-dev/plugin-ui/advanced';
import type { FindSurfaceRegistrationHost } from '@happier-dev/plugin-ui/advanced';
import { createPluginUiPrivateFocusPresentation } from './pluginUiPrivateFocusPresentation';
import type { DragSourceProps, DropTargetProps, ItemProps, NavigationListDestination } from '@happier-dev/plugin-ui';
import type { HappierDisclosureCaretDensity, HappierStateSize, HappierLiveStreamProps } from '@happier-dev/plugin-ui/presentation';
import type { DetailsPaneSlotBinding } from '@/components/appShell/panes/details/DetailsPaneSlot';
import type { usePaneHeaderSlotBinding } from '@/components/appShell/panes/paneHeaderSlot';
import { readPluginUiHostTypography } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useCollectionRailWidth } from '@/components/ui/lists/collection/useCollectionRailWidth';
import { createScrollViewNearViewportTracker } from '@/components/widgets/nearViewport';
import { resolveAppLocalDateTimePicker } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { PageAsideColumns } from '@/components/ui/layout/PageAsideColumns';
import { PagePinnedBar, usePageFieldOpen } from '@/components/ui/layout/PagePinnedBar';
import { HorizontalScrollEdgeMask } from '@/components/ui/scroll/HorizontalScrollEdgeMask';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { BotFaceProps, PageAsideColumnsProps, PagePinnedBarProps, KeyboardStickyFooterProps } from '@happier-dev/plugin-ui/components';
import type { ExecutableParticipantPickerProps, SecretValueControlsProps, SecretValueTextProps } from '@happier-dev/plugin-ui/components';
import type { ConnectedAccountPurposeTargetChooserProps } from '@happier-dev/plugin-ui/components';
import { SecretValueControls, SecretValueText } from '@/components/ui/copy/SecretValueDisclosure';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { projectAccountDeclaredPluginSettingsGroups } from '@/sync/domains/plugins/settings/accountDeclaredPluginSettings';
import { resolveScopedPluginSettingsTarget } from '@/sync/domains/plugins/settings/scopedPluginSettingsAdapter';
import {
    projectScopedPluginSettingsField,
    readScopedPluginSettingsDeclaredFieldValue,
    useScopedPluginSettingsProjection,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsProjection';
import {
    resolveScopedPluginSettingsServerIdentity,
    scopedPluginSettingsAdapter,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import type { PluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import {
    useInstalledPluginBrandPresentation,
    type InstalledPluginBrandPresentation,
    type InstalledPluginBrandPresentationInput,
} from '@/components/plugins/shared/installedPluginBrandPresentation';

// Item comments and Run reports load their Discussion and transcript owners only where a plugin draws one.
const LazySessionQuestion = retryableLazy(async () => ({
    default: (await import('./PluginSessionQuestion')).PluginSessionQuestion,
}));
const LazyItemDiscussionThread = retryableLazy(async () => ({
    default: (await import('@/components/discussions/ItemDiscussionThread')).ItemDiscussionThread,
}));
const LazyReturnedArtifactPreview = retryableLazy(async () => ({
    default: (await import('@/components/artifacts/ArtifactCardPreview')).ReturnedArtifactPreview,
}));
const LazyReturnedArtifactGallery = retryableLazy(async () => ({
    default: (await import('@/components/artifacts/ReturnedArtifactGallery')).ReturnedArtifactGallery,
}));
const LazyRunReportCard = retryableLazy(async () => ({
    default: (await import('@/components/sessions/work/RunReportCard')).RunReportCard,
}));

const LazyWorkflowSubjectRuns = retryableLazy(async () => ({
    default: (await import('@/components/workflows/run/WorkflowSubjectRunsHost')).WorkflowSubjectRunsHost,
}));

// A database workbench's backup and write-setup reviews load where a Deployment page draws one.
const LazyDeploymentWorkbenchProductionBackup = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/DeploymentWorkbenchReview')).DeploymentWorkbenchProductionBackup,
}));
const LazyDeploymentWorkbenchReadAccessSetup = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/DeploymentWorkbenchReview')).DeploymentWorkbenchReadAccessSetup,
}));
const LazyDeploymentWorkbenchProviderReadSetup = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/DeploymentWorkbenchReview')).DeploymentWorkbenchProviderReadSetup,
}));
const LazyDeploymentWorkbenchWriteSetup = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/DeploymentWorkbenchReview')).DeploymentWorkbenchWriteSetup,
}));
const LazyDeploymentInsights = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/DeploymentInsights')).DeploymentInsights,
}));

// The finding host mounts PluginSurfaceHost, which supplies this presentation host.
const LazyReviewFindingPluginContent = retryableLazy(async () => ({
    default: (await import('@/components/reviews/plugins/ReviewPluginContent')).ReviewFindingPluginContent,
}));

const LazyCommentWalk = retryableLazy(async () => ({
    default: (await import('@/components/reviews/comments/CommentWalk')).CommentWalk,
}));
const LazyReviewRoundChanges = retryableLazy(async () => ({
    default: (await import('@/components/reviews/ReviewRoundChanges')).ReviewRoundChanges,
}));
const LazyReviewDetailHost = retryableLazy(async () => ({
    default: (await import('@/components/reviews/detail/ReviewDetailHost')).ReviewDetailHost,
}));

// Heavy workflow/trigger, picker, and service-start presenters stay off cold-boot entry until rendered.
const LazySubjectTriggersSection = retryableLazy(async () => ({
    default: (await import('@/components/workflows/triggers/SubjectTriggersSection')).SubjectTriggersSection,
}));
const LazyPluginAutomationSubjectPicker = retryableLazy(async () => ({
    default: (await import('./PluginAutomationSubjectPicker')).PluginAutomationSubjectPicker,
}));
const LazyPluginConnectedAccountPurposeTargetChooser = retryableLazy(async () => ({
    default: (await import('./PluginConnectedAccountPurposeTargetChooser')).PluginConnectedAccountPurposeTargetChooser,
}));
const LazyReviewRunnerPickerPresentation = retryableLazy(async () => ({
    default: (await import('@/components/sessions/runs/launcher/ReviewRunnerPickerPresentation')).ReviewRunnerPickerPresentation,
}));
const LazyWorktreeServiceStart = retryableLazy(async () => ({
    default: (await import('@/components/sessions/localServices/WorktreeServiceStart')).WorktreeServiceStart,
}));
const LazyCodeEditor = retryableLazy(async () => ({
    default: (await import('@/components/ui/code/editor/CodeEditor')).CodeEditor,
}));

// Named, because the mounted host's own type is written out from this one and plugin-ui doesn't export its parts.
export interface PluginUiPrivatePageChrome extends NonNullable<PluginUiPresentationHost['pageChrome']> {}

const MATCHING_PLUGIN_POPOVER_PORTAL_OPTIONS = Object.freeze({
    web: true,
    native: true,
    matchAnchorWidth: true,
    anchorAlign: 'start',
});

const CONTENT_SIZED_PLUGIN_POPOVER_PORTAL_OPTIONS = Object.freeze({
    ...MATCHING_PLUGIN_POPOVER_PORTAL_OPTIONS,
    sizeToContent: true,
});

function resolvePluginUiPopoverPresentation(input: Readonly<{
    presentation?: 'popover' | 'menu' | 'dropdown' | 'context';
    width?: 'anchor' | 'content';
}>) {
    // A trigger that is not a field box (a toolbar control, a column title, a text link) is only where the
    // choice opens: its width is the popover's minimum, not its width (a 60 px Views button must not make
    // a 60 px menu that wraps one letter per line).
    if (input.width === 'content' && (input.presentation === 'dropdown' || input.presentation === 'popover' || input.presentation === undefined)) {
        return { portal: CONTENT_SIZED_PLUGIN_POPOVER_PORTAL_OPTIONS, maxWidthCap: 1024,
            ...(input.presentation === 'dropdown' ? { placementMinSpace: POPOVER_PREFERRED_ROOM_PX } : {}) } as const;
    }
    switch (input.presentation) {
        case 'menu':
        case 'context':
            // Match the incumbent ContextMenu disposition: readable rows stay
            // independent of a compact trigger, with the established 320px cap.
            return {
                portal: MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
                maxWidthCap: 320,
                placementMinSpace: POPOVER_PREFERRED_ROOM_PX,
            } as const;
        case 'dropdown':
            // Preserve the existing DropdownMenu matching-width contract, cap and the room at which it
            // still opens below its trigger (a field in a short dialog keeps its label in view).
            return {
                portal: MATCHING_PLUGIN_POPOVER_PORTAL_OPTIONS,
                maxWidthCap: 1024,
                placementMinSpace: POPOVER_PREFERRED_ROOM_PX,
            } as const;
        case 'popover':
        default:
            return { portal: MATCHING_PLUGIN_POPOVER_PORTAL_OPTIONS } as const;
    }
}

export type PluginUiPresentationBrand = Readonly<{
    displayName: string;
    monochrome?: boolean;
    resource?: Readonly<{ pluginId: string; localId: string }>;
}>;

/** One exact package fact closed over by the app host, never published to an artifact. */
export type PluginUiPrivateBrandTarget = Readonly<{
    displayName: string;
    installedPackage: PluginProjectionInstalledPackageV2;
}>;

/**
 * The private bridge carries the exact public target surface identity to the one app
 * mount owner. It intentionally holds no selected renderer, artifact, origin,
 * controller, cache, or currentness state.
 */
export type PluginUiPrivateTargetedSurfacePresentation = Readonly<{
    surface: PluginUiTargetedContributionSurfaceV1;
    input: PluginUiJsonValueV1;
    instanceKey?: PluginUiInstanceKeyV1;
    fallback?: React.ReactNode;
    /** The placement the child is mounted into; its host's loading and failure states take that size. */
    size?: 'line';
}>;

type PluginUiPrivateBrandPresentationInput = Omit<InstalledPluginBrandPresentationInput, 'installedPackage'>;

export type PluginDestinationRowInput = NavigationListDestination & Readonly<{
    title?: string;
    children: React.ReactNode;
    renderWithSecondaryActions?(actions: Readonly<{
        secondaryActions: NonNullable<ItemProps['secondaryActions']>;
        onSecondaryAction: NonNullable<ItemProps['onSecondaryAction']>;
    }>): React.ReactNode;
}>;

/** A plugin row that needs the person reads the same highlight facts as a core row. */
const PLUGIN_UI_COLLECTION_ROW_NEEDS_YOU = { useFacts: useCollectionRowNeedsYouHostFacts };

export type PluginUiAutomationPresentationScope = Readonly<{
    accountLifetime: ServerAccountScopeLifetime | null;
    target: PluginSurfaceTarget;
    context?: WorkflowActionCallerContext;
    isCurrent(): boolean;
}>;

export type PluginUiPrivatePresentationHostOptions = Readonly<{
    supporterRingsEnabled?: boolean;
    readMachineResourceRecovery?: PluginUiPresentationHost['readMachineResourceRecovery'];
    renderActionFailureRecovery?: PluginUiPresentationHost['renderActionFailureRecovery'];
    /** Borrow the physical mount's identity; an empty selection cannot capture the focused Account. */
    automations?: PluginUiAutomationPresentationScope;
    typography?: ReturnType<typeof readPluginUiHostTypography>;
    actionControls?: PluginSurfaceActionControls;
    runPress?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['runPress'];
    /** Canonical mounted plugin identity, supplied by the physical host. */
    pluginId?: string;
    openableSqliteTarget?: HostDatabaseWorkbench['openableSqliteTarget'];
    readWorkbenchBackLocation?: HostDatabaseWorkbench['readBackLocation'];
    /** Workspace image bytes stay bound to the physical mount's already admitted target. */
    markdownWorkspace?: PluginMarkdownWorkspace;
    renderDragSource?: (input: DragSourceProps) => React.ReactNode;
    renderDropTarget?: (input: DropTargetProps) => React.ReactNode;
    renderLiveStream?: NonNullable<PluginUiPrivatePresentationHost['renderLiveStream']>;
    /** Same-realm bridge to the incumbent Media stage, supplied by the mounted host. */
    mediaStage?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['mediaStage'];
    renderPassiveDocument?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['renderPassiveDocument'];
    renderDestinationRow?: (input: PluginDestinationRowInput) => React.ReactNode;
    /** Exact mounted direction for logical icon tokens. */
    direction?: PluginUiIconDirection;
    /** Exact-key lookup only; no enumeration, search, or caller-controlled Resource reference. */
    resolveBrandTarget?: (pluginId: string) => PluginUiPrivateBrandTarget | undefined;
    /** Localized host fallback for an absent exact target or unavailable optional mark. */
    fallbackBrandDisplayName?: string;
    /** Captured mount currentness for the incumbent installed-package brand resolver. */
    brandPresentationInput?: PluginUiPrivateBrandPresentationInput;
    /** The one target-local route through the incumbent physical surface host. */
    renderTargetedSurface?: (input: PluginUiPrivateTargetedSurfacePresentation) => React.ReactNode;
    /** A targeted child falls back locally rather than becoming another parent bridge. */
    targetedSurfaceUnavailableReason?: 'unsupported_nested_targeted_surface';
    /**
     * Renders plugin session parts through the app's one Session implementation. Installed only
     * for same-realm RN/RNW mounts; hosted-web and declarative adapters never receive it.
     */
    renderSessionPart?: (input: PluginUiSessionPartPresentation) => React.ReactNode;
    /**
     * Renders a page's declared widget area through the app's one area owner. Installed only for
     * same-realm RN/RNW mounts; declarative documents reach the same owner through their node.
     */
    renderWidgetArea?: (input: PluginUiWidgetAreaPresentation) => React.ReactNode;
    /**
     * The containing layout/route's current presentation fact. The physical
     * mount and availability are necessary but insufficient for focus.
     */
    isFocusEligible?: () => boolean;
    find?: FindSurfaceRegistrationHost;
    /** The host's configuration-page colour roles for the current theme (`projectPluginUiHostPalette`). */
    palette?: HappierUiPalette;
    resolveMaterialColor?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['resolveMaterialColor'];
    /** The navigation chrome the mount sits in (title shown, back control, content column). */
    pageChrome?: PluginUiPrivatePageChrome;
    /** The container's state size (`SurfaceStateSizeProvider`): a plugin's unsized states take it. */
    stateSize?: HappierStateSize | 'line';
    /** The container's state actions (`SurfaceStateSizeProvider`): `quiet` in a widget card. */
    stateActions?: 'quiet';
    /** The page's app details pane, when the mount sits in a page that has one (`DetailsPaneSlotHost`). */
    detailsPane?: DetailsPaneSlotBinding;
    /** The pane header of the tab the mount fills (the session sidebar, a phone surface), when it has one. */
    paneHeader?: NonNullable<ReturnType<typeof usePaneHeaderSlotBinding>>;
}>;

type PluginUiPrivateTargetBrandMarkInput = Readonly<{
    target: PluginUiPrivateBrandTarget | undefined;
    fallbackBrandDisplayName: string;
    brandPresentationInput?: PluginUiPrivateBrandPresentationInput;
    size?: HappierImageSize;
    pixelSize?: number;
    showName: boolean;
    externallyLabelled: boolean;
    testID?: string;
}>;

function renderPluginUiPrivateBrandMark(input: Readonly<{
    brand: InstalledPluginBrandPresentation;
    size?: HappierImageSize;
    pixelSize?: number;
    showName: boolean;
    externallyLabelled: boolean;
    testID?: string;
}>): React.ReactElement {
    return (
        <HappierBrandMark
            brand={input.brand}
            size={input.size}
            pixelSize={input.pixelSize}
            showName={input.showName}
            externallyLabelled={input.externallyLabelled}
            testID={input.testID}
        />
    );
}

function ResolvedPluginUiPrivateTargetBrandMark(props: PluginUiPrivateTargetBrandMarkInput & Readonly<{
    target: PluginUiPrivateBrandTarget;
    brandPresentationInput: PluginUiPrivateBrandPresentationInput;
}>): React.ReactElement {
    const resolved = useInstalledPluginBrandPresentation({
        ...props.brandPresentationInput,
        installedPackage: props.target.installedPackage,
    });
    return renderPluginUiPrivateBrandMark({
        brand: resolved ?? { displayName: props.target.displayName },
        size: props.size,
        pixelSize: props.pixelSize,
        showName: props.showName,
        externallyLabelled: props.externallyLabelled,
        testID: props.testID,
    });
}

/**
 * The host-private target branch delegates byte acquisition to the incumbent
 * installed-package resolver. No target Resource, raw bytes, cache, or package
 * map becomes visible to the bundled plugin surface.
 */
function PluginUiPrivateTargetBrandMark(props: PluginUiPrivateTargetBrandMarkInput): React.ReactElement {
    if (props.target && props.brandPresentationInput) {
        return <ResolvedPluginUiPrivateTargetBrandMark {...props} target={props.target} brandPresentationInput={props.brandPresentationInput} />;
    }
    return renderPluginUiPrivateBrandMark({
        brand: { displayName: props.target?.displayName ?? props.fallbackBrandDisplayName },
        size: props.size,
        pixelSize: props.pixelSize,
        showName: props.showName,
        externallyLabelled: props.externallyLabelled,
        testID: props.testID,
    });
}


/**
 * Thin plugin-surface adapter over the incumbent app QR renderer. Encoding,
 * error correction, theme colors, and the platform renderer
 * (Skia on native, SVG on web) stay with `@/components/qr`; the adapter owns
 * only the theme projection.
 */
function PluginUiPrivateQRCode(props: Readonly<{ data: string; size: number; testID?: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <View testID={props.testID} collapsable={false}>
            {/* On a light page the page itself is the code's paper, and its edge lines up with the text. A dark page
                gets the code on its own white paper with its margin: scanners read dark on light. */}
            {theme.dark ? (
                <View style={{ alignSelf: 'flex-start', overflow: 'hidden', borderRadius: theme.borderRadius.md }}>
                    <QRCode data={props.data} size={props.size} />
                </View>
            ) : <QRCode data={props.data} size={props.size} quietZone={false} bleed={1} backgroundColor="transparent" />}
        </View>
    );
}

/**
 * A details pane's "Open as page". Where no pane fits beside the page (a phone, panes off) the detail is already shown
 * as the page, behind Back, so there is nothing to open.
 */
function DetailsPaneOpenAsPageIconButton(input: import('@happier-dev/plugin-ui/components').DetailsPaneOpenAsPageButtonProps) {
    const besidePage = useDetailsPaneAvailable();
    if (!besidePage) return null;
    const label = input.accessibilityLabel ?? t('settingsPlugins.surfaces.openAsPage');
    return <IconButton testID={input.testID} iconName="arrow-square-out"
        accessibilityLabel={label} tooltip={label} variant="plain"
        disabled={input.disabled} onPress={input.onPress} />;
}

// The workbench keeps its resources for the mounted page. Rebuilding icon or
// navigation presentation must preserve these direction-independent services.
const sameActivityMachineReachability = (left: MachinePresenceSummary, right: MachinePresenceSummary) =>
    left.reachability === right.reachability;
function useWorkbenchActivityRefreshInterval(
    pluginId: string,
    accountLifetime: ServerAccountScopeLifetime | null,
    presented: boolean,
): number | null {
    const reader = usePluginAccountAvailabilityReader(accountLifetime?.scope ?? null, pluginId, { enabled: presented });
    const admission = presented ? reader?.readCurrentSettingsDeclaration({ pluginId }) : undefined;
    const declaration = admission?.kind === 'available' ? admission.declaration : null;
    const field = React.useMemo(() => projectAccountDeclaredPluginSettingsGroups({ pluginId, declaration })
        .flatMap(group => group.fields)
        .find(candidate => candidate.key === 'activityRefreshIntervalMs'), [pluginId, declaration]);
    const fields = React.useMemo(() => field ? [projectScopedPluginSettingsField(field)] : [], [field]);
    const serverId = accountLifetime?.scope.serverId;
    const target = React.useMemo(() => resolveScopedPluginSettingsTarget({
        scope: { kind: 'account' }, serverIdentityId: resolveScopedPluginSettingsServerIdentity(serverId),
    }), [serverId]);
    const { state } = useScopedPluginSettingsProjection({
        pluginId,
        scope: { kind: 'account' },
        target,
        accountLifetime,
        fields,
        perActiveServerIdentityId: null,
        enabled: presented,
        observe: 'values',
        adapter: scopedPluginSettingsAdapter,
    });
    if (!presented || !field) return 0;
    if (!state.settled) return null;
    if (!state.ready) return 0;
    const value = readScopedPluginSettingsDeclaredFieldValue({ field, values: state.values, serverIdentityId: null });
    return typeof value === 'number' ? value : 0;
}

const DATABASE_WORKBENCH_HOST = Object.freeze<HostDatabaseWorkbench>({
    useWorktreeTargetChanges: useWorktreeDatabaseTargetChanges,
    renderWorktreeServiceStart: target => <React.Suspense fallback={null}><LazyWorktreeServiceStart target={target} /></React.Suspense>,
    useActivityMachineOffline: function useActivityMachineOffline(serverId, machineId) {
        return useMachinePresenceSummary(serverId, machineId, undefined, sameActivityMachineReachability).reachability === 'unreachable';
    },
    activityResource: createDatabaseActivityController,
    lastLook: createDatabaseStatsLastLook,
});

/** The face of the Bot one of this Account's Sessions is. */
function PluginSessionBotMark(props: Extract<BotFaceProps, { sessionId: string }>) {
    const { accountScope } = useSurfaceContext();
    return accountScope
        ? <SessionBotMark serverId={accountScope.serverId} sessionId={props.sessionId} size={props.size} visible={props.visible} fallback={props.fallback} />
        : <>{props.fallback}</>;
}

type PluginAvatarPresentation = Parameters<NonNullable<PluginUiPresentationHost['renderAvatar']>>[0];

function PluginAccountAvatar({ accountId, ...input }: PluginAvatarPresentation & { accountId: string }) {
    const { accountScope } = useSurfaceContext();
    const accountIds = React.useMemo(() => accountScope ? [accountId] : [], [accountScope, accountId]);
    const actors = useHomeAccountProfiles(accountScope?.serverId, accountIds, accountScope?.accountId);
    const avatar = resolveAccountActorAvatar(
        { serverId: accountScope?.serverId ?? '', accountId }, actors.get(accountId), accountScope ?? null,
    );
    return <Avatar id={avatar.id} imageUrl={avatar.imageUrl ?? null} size={input.size} accessibilityLabel={input.name}
        supporter={('supporter' in avatar && avatar.supporter) || input.supporter} testID={input.testID} />;
}

function createPluginUiPrivatePresentationRenderers(direction?: PluginUiIconDirection) {
    return Object.freeze({
    useScmFileViewed,
    useChangedFilesDisplay: usePluginUiChangedFilesDisplay,
    useScmIncludeCoAuthoredBy: function useScmIncludeCoAuthoredBy() {
        return useSetting('scmIncludeCoAuthoredBy') === true;
    },
    usePeopleDirectory: usePluginUiPeopleDirectory,
    databaseWorkbench: DATABASE_WORKBENCH_HOST,
    renderCodeEditor({ editorRef, ...props }: HappierCodeEditorRequest) {
        return <React.Suspense fallback={null}><LazyCodeEditor {...props} ref={editorRef} /></React.Suspense>;
    },
    useShareGrantRowPresentation,
    taskShareSheet: {
        open({ taskRef, anchor }) {
            showTaskShareSheet({ ...taskRef,
                anchor: resolvePressTriggerAnchor({ currentTarget: anchor?.current }),
            });
        },
    } satisfies HostTaskShareSheet,
    taskOwnWork: {
        open(input) { void showTaskOwnWork(input); },
    } satisfies HostTaskOwnWork,
    collectionAddMenu: CORE_COLLECTION_ADD_MENU_HOST,
    collectionColumns: { useShownFieldKeys: useCollectionShownFieldKeys },
    renderPassiveControlTooltip(input: Parameters<NonNullable<PluginUiPresentationHost['renderPassiveControlTooltip']>>[0]) {
        return (
            <DeferredAnchoredTooltip hovered={input.hovered} focused={input.focused}
                anchorRef={input.anchorRef as React.RefObject<View | null>}
                label={withShortcut(input.label, input.shortcut)}
                activationKey={input.activationKey}
            />
        );
    },
    renderExecutableParticipantPicker(input: ExecutableParticipantPickerProps) {
        return <ExecutableParticipantPickerPresentation {...input} />;
    },
    renderReviewRunnerPicker(input: import('@happier-dev/plugin-ui/components').ReviewRunnerPickerProps) {
        return <React.Suspense fallback={null}><LazyReviewRunnerPickerPresentation {...input} /></React.Suspense>;
    },
    renderConnectedAccountPurposeTargetChooser(input: ConnectedAccountPurposeTargetChooserProps) {
        return <React.Suspense fallback={null}><LazyPluginConnectedAccountPurposeTargetChooser {...input} /></React.Suspense>;
    },
    renderSecretValueText({ unavailableLabel: _unavailable, ...input }: SecretValueTextProps) {
        return <SecretValueText {...input} />;
    },
    renderSecretValueControls({ unavailableLabel: _unavailable, ...input }: SecretValueControlsProps) {
        return <SecretValueControls {...input} />;
    },
    renderVoiceMarkArt(input: Omit<VoiceMarkArtProps, 'fallback'>) {
        // Only explicit art props: no live energy acquisition or attempt data.
        return <VoiceMarkArt {...input} still={input.still ?? true} presentationOnly />;
    },
    renderVoicePresence: (input: VoicePresenceProps) => <PluginVoicePresence {...input} />,
    useVoiceAttempt: usePluginVoiceAttempt,
    useVoiceReadAloudPhase: usePluginVoiceReadAloudPhase,
    renderVoiceMark: (input: VoiceMarkProps) => <PluginVoiceMark {...input} />,
    renderVoiceStatusLine: (input: VoiceStatusLineProps) => <PluginVoiceStatusLine {...input} />,
    renderVoiceTransport: (input: VoiceTransportProps) => <PluginVoiceTransport {...input} />,
    renderVoiceCompactTranscript: (input: VoiceCompactTranscriptProps) => <PluginVoiceCompactTranscript {...input} />,
    renderScene(input: HappierSceneRenderRequest) {
        return <SceneArt {...input} />;
    },
    renderStatusCell(input: Omit<StatusCellProps, 'label' | 'fallback'> & Readonly<{ presented: boolean }>) {
        return <VoiceStatusCell {...input} />;
    },
    renderSetupBlockTile(input: Omit<SetupBlockTileProps, 'fallback'>) {
        const { icon, ...props } = input;
        return <SetupBlockTile {...props} icon={icon ? resolvePluginUiIconName(icon, direction) : undefined} />;
    },
    renderSetupBlockGrid(input: Omit<SetupBlockGridProps, 'fallback'>) {
        return <SetupBlockGrid {...input} />;
    },
    renderDictationButton(input: Omit<DictationButtonProps, 'fallback'> & Readonly<{ presented: boolean }>) {
        return <PluginDictationButton {...input} />;
    },
    storedImageHost: STORED_IMAGE_HOST,
    renderKeyboardStickyFooter(input: KeyboardStickyFooterProps) {
        return <KeyboardStickyFooter {...input} style={input.style as StyleProp<ViewStyle>} />;
    },
    renderBotFace(props: BotFaceProps) {
        if (props.sessionId !== undefined) return <PluginSessionBotMark {...props} />;
        const { seed, face, sessionId: _session, fallback: _fallback, ...input } = props;
        return <SessionBotFace facts={{ seed, face: face ?? null }} {...input} />;
    },
    renderPlanChecklistCard(input: Omit<import('@happier-dev/plugin-ui/components').PlanChecklistCardProps, 'fallback'>) {
        return <PlanChecklistCard {...input} style={input.style as StyleProp<ViewStyle>} />;
    },
    renderPageAsideColumns(input: Omit<PageAsideColumnsProps, 'fallback'>) {
        return <PageAsideColumns {...input} />;
    },
    usePageFieldOpen,
    renderPagePinnedBar(input: Omit<PagePinnedBarProps, 'fallback'>) {
        return <PagePinnedBar {...input} style={input.style as StyleProp<ViewStyle>} />;
    },
    renderHorizontalScrollEdgeMask(input: import('@happier-dev/plugin-ui/components').HorizontalScrollEdgeMaskProps) {
        return <HorizontalScrollEdgeMask {...input} />;
    },
    useModalCardPhoneSheet() {
        return useIsBottomSheet();
    },
    renderFlowSheet(input: import('@happier-dev/plugin-ui/components').FlowSheetProps) {
        return <PluginFlowSheet {...input} />;
    },
    renderCommentWalk(input: import('@happier-dev/plugin-ui/components').CommentWalkProps) {
        return <React.Suspense fallback={null}><LazyCommentWalk {...input} /></React.Suspense>;
    },
    useModalCardFooterSlot() {
        return React.useContext(PluginModalCardFooterSlotContext);
    },
    // The web picker reaches this host through shared collection controls while
    // its module is still loading. Resolve its binding when a host is consumed.
    get localDateTimePicker() { return resolveAppLocalDateTimePicker(); },
    renderMaterialSurface: renderThemeMaterialSurface,
    selectionBarHost: {
        VerbStrip: SelectionBarVerbStrip, OverflowMenu: CoreSelectionBarOverflowMenu, ActionHint: CoreSelectionBarActionHint,
        useClaimsPhoneBottom: useClaimPhoneBottomForPageBar, BarFrame: HostedSelectionActionBarFrame },
    // A plugin's selection bar floats on core's own bar material: one surface, not a second edgeless one.
    renderSelectionBarMaterialSurface,
    renderMarkdown(input: HappierMarkdownRenderInput) {
        // Plugin Markdown sits inside interface chrome (a detail step, a page section): the document scale.
        return <PluginUiMarkdown input={input} />;
    },
    renderCodeBlock(input: Readonly<{ code: string; language?: string; markedLines?: readonly number[]; selectable: boolean; wrap?: boolean; testID?: string }>) {
        return (
            <CodeBlockView
                code={input.code}
                markedLines={input.markedLines}
                language={normalizeHappierCodeLanguage(input.language) ?? null}
                selectable={input.selectable}
                wrap={input.wrap}
                showCopyButton={false}
                scrollTestID={input.testID}
            />
        );
    },
    renderDiffViewer(input: HappierDiffViewerRequest) {
        const request = resolveHappierDiffViewerRequest(input);
        // A prose passage is the same viewer's prose face, as core's own proposal card draws it.
        return 'before' in request
            ? <ProseDiffViewer mode="text" testID={request.testID} oldText={request.before} newText={request.after} contextLines={0}
                prose={{ oldLabel: request.beforeLabel, newLabel: request.afterLabel }} />
            : <PluginUiPrivateDiffViewer {...request} />;
    },
    renderCollectionScrollRoot({ getScrollNode, children }: Readonly<{ getScrollNode(): unknown; children: React.ReactNode }>) {
        // A List's own scroller is the one its disclosed diffs window against (QB-81).
        return <PierreScrollRootVirtualizerProvider getScrollRoot={getScrollNode} unframed>{children}</PierreScrollRootVirtualizerProvider>;
    },
    renderChangedFilesReview(input: HappierChangedFilesReviewRequest) {
        return <PluginUiPrivateChangedFilesReview {...resolveHappierChangedFilesReviewRequest(input)} />;
    },
    renderMarkdownEditor(input: HappierMarkdownEditorRequest) {
        return <PluginUiPrivateMarkdownEditor {...resolveHappierMarkdownEditorRequest(input)} />;
    },
    renderMarkdownEditorModeToggle(input: Parameters<NonNullable<PluginUiPresentationHost['renderMarkdownEditorModeToggle']>>[0]) {
        return <MarkdownEditModeToggle control={input.control} testID={input.testID} />;
    },
    renderPopover(input: Parameters<PluginUiPresentationHost['renderPopover']>[0]) {
        if (input.menu) return <PluginUiMenuPresentation input={{ ...input, menu: input.menu }} />;
        const presentation = resolvePluginUiPopoverPresentation(input);
        return (
            <Popover
                open={input.open}
                anchorRef={input.anchorRef as React.RefObject<any>}
                followScrollRef={input.followScrollRef as React.RefObject<any> | undefined}
                focusReturnRef={input.focusReturnRef as React.RefObject<any> | undefined}
                initialFocusRef={input.initialFocusRef as React.RefObject<any> | undefined}
                placement={input.placement ?? 'auto'}
                autoFocusOnOpen={input.autoFocusOnOpen === true}
                // Portal target selection stays inside the incumbent Popover
                // owner, including its modal-aware web target and native host.
                portal={presentation.portal}
                maxWidthCap={presentation.maxWidthCap}
                {...('placementMinSpace' in presentation ? { placementMinSpace: presentation.placementMinSpace } : {})}
                onRequestClose={input.onRequestClose}
                // A requested sheet is the shared phone bottom sheet (its title, close and pinned footer).
                {...(input.sheet === undefined ? {} : {
                    phonePresentation: 'sheet' as const,
                    accessibilityLabel: input.sheet.title,
                    sheetFooter: input.sheet.footer,
                    // Content that leads with its own title (a condition editor) draws no band over it.
                    ...(input.sheet.header === 'none' ? { sheetHeader: 'none' as const } : {}),
                })}
            >
                {(render) => input.content({
                    requestClose: render.requestClose,
                    maxHeight: render.maxHeight,
                    ...(render.presentation === 'sheet' ? { presentation: 'sheet' as const } : {}),
                })}
            </Popover>
        );
    },
    renderIcon(input: Readonly<{
        name: string;
        size: number;
        color?: string;
        accessibilityLabel?: string;
        testID?: string;
    }>) {
        return (
            <Icon
                name={resolvePluginUiIconName(input.name, direction)}
                size={input.size}
                color={input.color}
                accessibilityLabel={input.accessibilityLabel}
                testID={input.testID}
            />
        );
    },
    /** The disclosure caret of core's own rows: the app's caret icon on the shared turn, at the asked density. */
    renderDisclosureCaret(input: Readonly<{ expanded: boolean; density?: HappierDisclosureCaretDensity }>) {
        return <DisclosureCaret expanded={input.expanded} density={input.density ?? 'row'} />;
    },
    /** The checkbox mark of core's own list and tree rows, so a plugin checkbox is the same mark. */
    renderCheckboxMark(input: Readonly<{ state: SelectionCheckState; size: SelectionCheckSize }>) {
        return <SelectionCheckGlyph state={input.state} size={input.size} />;
    },
    /** The mark core's own lists lead each row with in selection mode, so a plugin collection's chosen rows read the same. */
    renderListSelectionMark(input: Readonly<{ selected: boolean }>) {
        return <ListSelectionMark selected={input.selected} />;
    },
    /** Happier's own mark (the app's logo, light and dark), for content Happier holds itself, such as a personal task. */
    renderHostMark(input: Readonly<{ pixelSize: number; testID?: string }>) {
        return <View testID={input.testID}><HeaderLogo size={input.pixelSize} inset={0} /></View>;
    },
    renderQRCode(input: Readonly<{ data: string; size: number; testID?: string }>) {
        return <PluginUiPrivateQRCode data={input.data} size={input.size} testID={input.testID} />;
    },
    /** The App's Account face or its name-based mark. */
    renderAvatar(input: PluginAvatarPresentation) {
        if (input.accountId !== undefined) return <PluginAccountAvatar {...input} accountId={input.accountId} />;
        return <Avatar id={input.name} title size={input.size} accessibilityLabel={input.name} supporter={input.supporter} testID={input.testID} />;
    },
    });
}

const PLUGIN_UI_PRIVATE_PRESENTATION_RENDERERS = createPluginUiPrivatePresentationRenderers();

/** A plugin surface's primary scroll area reports to the containing pane header's shade, when there is one. */
const PLUGIN_UI_PANE_HEADER_SCROLL = Object.freeze({
    useReporter: (): ((distancePx: number) => void) | null => usePaneHeaderScrollSink()?.reportTopDistance ?? null,
    /** A plugin's fixed band (a tab strip over its panels) pairs with the scrollers beneath it, as a pane header does. */
    renderBandScope: (input: Readonly<{ passThrough: boolean; children: React.ReactNode }>): React.ReactNode => (
        <PaneHeaderScrollScope passThrough={input.passThrough}>{input.children}</PaneHeaderScrollScope>
    ),
    renderBandShade: (): React.ReactNode => <PaneHeaderShade />,
});

export type PluginUiPrivatePresentationHost = Readonly<
    typeof PLUGIN_UI_PRIVATE_PRESENTATION_RENDERERS & {
        supporterRingsEnabled: boolean;
        readMachineResourceRecovery?: PluginUiPresentationHost['readMachineResourceRecovery'];
        renderActionFailureRecovery?: PluginUiPresentationHost['renderActionFailureRecovery'];
        subscribeProjectRepositoryCatalog?: PluginUiPresentationHost['subscribeProjectRepositoryCatalog'];
        useMachineRoleOff: NonNullable<PluginUiPresentationHost['useMachineRoleOff']>;
        useHomeChannelApps: NonNullable<PluginUiPresentationHost['useHomeChannelApps']>;
        usePluginSettingsLink: NonNullable<PluginUiPresentationHost['usePluginSettingsLink']>;
        useProjectFolderAudienceGroupNames: NonNullable<PluginUiPresentationHost['useProjectFolderAudienceGroupNames']>;
        renderActionPropertyList?: PluginUiPresentationHost['renderActionPropertyList'];
        renderActionIconButton?: PluginUiPresentationHost['renderActionIconButton'];
        renderActionForm?: PluginUiPresentationHost['renderActionForm'];
        renderActionToggle?: PluginUiPresentationHost['renderActionToggle'];
        runPress?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['runPress'];
        createScrollActivityTracker(scrollRef: React.RefObject<unknown>, horizontal: boolean): PluginUiScrollActivityTracker;
        paneHeaderScroll: typeof PLUGIN_UI_PANE_HEADER_SCROLL;
        /** The host's real type-role styles for same-realm plugin text. */
        typography: ReturnType<typeof readPluginUiHostTypography>;
        /** The host's configuration-page colour roles, when the mount supplies its theme. */
        palette?: HappierUiPalette;
        panelSizing?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['panelSizing'];
        find?: FindSurfaceRegistrationHost;
        pageChrome?: PluginUiPrivatePageChrome;
        stateSize?: HappierStateSize | 'line';
        stateActions?: 'quiet';
        detailsPane?: DetailsPaneSlotBinding;
        paneHeader?: NonNullable<ReturnType<typeof usePaneHeaderSlotBinding>>;
        renderDestinationRow?: (input: PluginDestinationRowInput) => React.ReactNode;
        renderDragSource?: (input: DragSourceProps) => React.ReactNode;
        renderDropTarget?: (input: DropTargetProps) => React.ReactNode;
        renderLiveStream?: (input: HappierLiveStreamProps) => React.ReactNode;
        mediaStage?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['mediaStage'];
        renderPassiveDocument?: import('@happier-dev/plugin-ui/advanced').PluginUiPresentationHost['renderPassiveDocument'];
        /** The Collection transition and peek motion, from the app's motion tokens. */
        collectionMotion: typeof reanimatedCollectionMotion;
        disclosureMotion: HappierDisclosureMotionDriver;
        usePlainListTextEdgePx: () => number | undefined;
        /** The floating capsules' leaves and the agent cursor's motion: a plugin's capsule is the app's. */
        capsuleHost: HappierCapsuleHost;
        agentCursorMotion: HappierAgentCursorMotionDriver;
        brand?: PluginUiPresentationBrand;
        /** Private exact target lookup; intentionally not part of RenderContext or HostApi. */
        resolveBrandDisplayName?(pluginId: string): string | undefined;
        /** Private exact target renderer; Resource scope remains inside this app host. */
        renderBrandMark?(input: Readonly<{
            pluginId: string;
            size?: HappierImageSize;
            pixelSize?: number;
            showName?: boolean;
            externallyLabelled?: boolean;
            testID?: string;
        }>): React.ReactElement | undefined;
        /** Private target-local composition bridge; never exposed through RenderContext. */
        renderTargetedSurface?(input: PluginUiPrivateTargetedSurfacePresentation): React.ReactNode;
        /** Private reason for a deliberate local targeted-surface fallback. */
        targetedSurfaceUnavailableReason?: 'unsupported_nested_targeted_surface';
        /** Private Session part renderer; the app's one Session implementation draws every part. */
        renderSessionPart?(input: PluginUiSessionPartPresentation): React.ReactNode;
        /** Private widget area renderer; the app's one widget area owner draws everything inside. */
        renderWidgetArea?(input: PluginUiWidgetAreaPresentation): React.ReactNode;
        /** Private physical focus transfer; never part of RenderContext or Host API. */
        focusTarget?(target: unknown): boolean;
    }
>;


type FocusablePresentationTarget = Readonly<{
    focus?: (options?: Readonly<{ preventScroll?: boolean }>) => void;
}>;

function focusPluginUiPrivatePresentationTarget(target: unknown): boolean {
    if (!target || (typeof target !== 'object' && typeof target !== 'function')) return false;
    const focus = (target as FocusablePresentationTarget).focus;
    if (typeof focus !== 'function') return false;

    if (Platform.OS === 'web') {
        try {
            focus.call(target, { preventScroll: true });
        } catch {
            try {
                focus.call(target);
            } catch {
                return false;
            }
        }
        // HTMLElement.focus() is allowed to return without throwing when the
        // browser refuses the transfer (for example, a retained subtree hidden
        // with display:none). Only DOM targets have an observable acceptance
        // signal; host/test focusables that are not Nodes keep the structural
        // success contract above.
        if (typeof document !== 'undefined'
            && typeof Node !== 'undefined'
            && target instanceof Node) {
            const activeElement = document.activeElement;
            const accepted = activeElement === target
                || (typeof Element !== 'undefined'
                    && target instanceof Element
                    && activeElement !== null
                    && target.contains(activeElement));
            if (!accepted) return false;
        }
    } else {
        try {
            focus.call(target);
        } catch {
            return false;
        }
    }

    if (Platform.OS !== 'web') {
        try {
            const node = findNodeHandle(target as never);
            if (typeof node === 'number') {
                AccessibilityInfo.setAccessibilityFocus(node);
            }
        } catch {
            // Physical focus already succeeded. A non-native test double or a
            // platform handle that cannot be resolved must not turn that into
            // a second public failure channel.
        }
    }
    return true;
}

/**
 * Build the host-only presentation bindings for one mounted artifact entry.
 *
 * These values are applied to the entry provider only after arbitrary plugin
 * `renderSurface` code returns. They must never be attached to `RenderContext`:
 * an unwrapped raw export is still allowed to render, but is not a portal or
 * renderer owner.
 */
export function createPluginUiPrivatePresentationHost(
    brand: PluginUiPresentationBrand | undefined,
    options?: PluginUiPrivatePresentationHostOptions,
): PluginUiPrivatePresentationHost {
    const presentationRenderers = options?.direction === undefined
        ? PLUGIN_UI_PRIVATE_PRESENTATION_RENDERERS
        : createPluginUiPrivatePresentationRenderers(options.direction);
    const fallbackBrandDisplayName = options?.fallbackBrandDisplayName?.trim();
    const resolveBrandTarget = options?.resolveBrandTarget;
    const targetBrandPresentation = fallbackBrandDisplayName && resolveBrandTarget
        ? {
            resolveBrandDisplayName(pluginId: string): string {
                const normalizedPluginId = pluginId.trim();
                return normalizedPluginId
                    ? resolveBrandTarget(normalizedPluginId)?.displayName ?? fallbackBrandDisplayName
                    : fallbackBrandDisplayName;
            },
            renderBrandMark(input: Readonly<{
                pluginId: string;
                size?: HappierImageSize;
                pixelSize?: number;
                showName?: boolean;
                externallyLabelled?: boolean;
                testID?: string;
            }>): React.ReactElement {
                const normalizedPluginId = input.pluginId.trim();
                const target = normalizedPluginId ? resolveBrandTarget(normalizedPluginId) : undefined;
                return (
                    <PluginUiPrivateTargetBrandMark
                        target={target}
                        fallbackBrandDisplayName={fallbackBrandDisplayName}
                        {...(options?.brandPresentationInput === undefined
                            ? {}
                            : { brandPresentationInput: options.brandPresentationInput })}
                        size={input.size}
                        pixelSize={input.pixelSize}
                        showName={input.showName === true}
                        externallyLabelled={input.externallyLabelled === true}
                        testID={input.testID}
                    />
                );
            },
        }
        : undefined;
    const focusPresentation = createPluginUiPrivateFocusPresentation({
        isFocusEligible: options?.isFocusEligible,
        focusTarget: focusPluginUiPrivatePresentationTarget,
        find: options?.find,
    });
    const pluginId = options?.pluginId;
    const automations = options?.automations;
    const checkout = automations?.target.kind === 'project' ? automations.target.checkout : undefined;
    const lifetime = automations?.accountLifetime;
    const projectAudienceLifetime = automations?.target.kind === 'project' ? lifetime : undefined;
    const subscribeProjectAudienceScope = (notify: () => void) => {
        const retirement = projectAudienceLifetime?.onRetire(notify);
        return () => retirement?.dispose();
    };
    const readProjectAudienceScope = () => projectAudienceLifetime?.isCurrent() && automations?.isCurrent()
        ? projectAudienceLifetime.scope : null;
    const markdownWorkspace = options?.markdownWorkspace;
    const openableSqliteTarget = options?.openableSqliteTarget;
    const readWorkbenchBackLocation = options?.readWorkbenchBackLocation;
    const pageActionTarget = automations?.context?.externalActionTarget;
    const pageMachineId = pageActionTarget?.kind === 'machine' ? pageActionTarget.machineId : undefined;
    return Object.freeze({
        ...presentationRenderers,
        supporterRingsEnabled: options?.supporterRingsEnabled === true,
        useProjectFolderAudienceGroupNames(grants) {
            const scope = React.useSyncExternalStore(subscribeProjectAudienceScope, readProjectAudienceScope, readProjectAudienceScope);
            return useResourceGrantGroupDisplayNames({ scope, grants });
        },
        useMachineRoleOff(machine, roleId) {
            const page = automations?.context?.externalActionTarget;
            return useMachineRoleOff(lifetime?.scope.serverId ?? null,
                machine !== 'page' ? machine : page?.kind === 'machine' ? page.machineId : null, roleId);
        },
        usePluginSettingsLink() {
            const router = useRouter();
            const title = t('settingsPlugins.surfaces.navigationTitle');
            return React.useMemo(() => ({ title, onPress: () => router.push(buildPluginsHomeRoute('settings')) }), [router, title]);
        },
        useHomeChannelApps() {
            const target = automations?.context?.externalActionTarget;
            return useHomeChannelApps(lifetime ?? null, target?.kind === 'machine' ? target.machineId : null);
        },
        ...(options?.readMachineResourceRecovery ? { readMachineResourceRecovery: options.readMachineResourceRecovery } : {}),
        ...(options?.renderActionFailureRecovery ? { renderActionFailureRecovery: options.renderActionFailureRecovery } : {}),
        ...(automations && checkout && lifetime && areServerProfileIdentifiersEquivalent(checkout.serverId, lifetime.scope.serverId) ? {
            subscribeProjectRepositoryCatalog({ directory, manifest }, onChange) {
                const isCurrent = () => lifetime.isCurrent() && automations.isCurrent();
                if (!isCurrent()) return () => {};
                const scope = { ...lifetime.scope, machineId: checkout.machineId, rootPath: checkout.rootPath };
                const prefix = `${directory}/`;
                const entry = (path: string) => path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
                const stopDirectories = subscribeWorkspaceRepositoryDirectoryRevision(tryBuildWorkspaceCacheKey(scope), ({ directoryPath }) => {
                    const path = normalizeRelativeLocalPath(directoryPath ?? '').replace(/\/+$/, '');
                    const subdirectory = entry(path);
                    if (isCurrent() && (!path || path === '.' || path === directory || directory.startsWith(`${path}/`)
                        || (subdirectory !== undefined && !subdirectory.includes('/')))) onChange();
                });
                const stopWrites = subscribeAcknowledgedWorkspaceWrites(scope, (paths) => {
                    if (isCurrent() && paths.some(path => {
                        const [folder, filename, ...tail] = entry(normalizeRelativeLocalPath(path))?.split('/') ?? [];
                        return Boolean(folder) && filename === manifest && tail.length === 0;
                    })) onChange();
                });
                const target = { serverId: checkout.serverId, machineId: checkout.machineId };
                const designPluginId = options?.pluginId === DESIGN_SCREENSHOT_ACTION_REF_V1.pluginId ? options.pluginId : undefined;
                const readAvailability = () => {
                    const machine = resolveServerScopedMachine(storage.getState(), target.serverId, target.machineId);
                    const access = designPluginId
                        ? readContributedActionMachineAccess({ pluginId: designPluginId, localId: DESIGN_REPO_LIST_LOCAL_IDS_V1.onCheckout },
                            machine, scope.accountId) : undefined;
                    return { readable: machine !== null && readMachineInventoryRowReadiness(machine) === 'available',
                        restriction: typeof access === 'object' ? access.message : undefined,
                        full: designPluginId !== undefined && machine?.accessClass === 'full' };
                };
                let previous = readAvailability();
                const stopMachine = subscribeServerScopedMachineTargets(storage.getState, [target], () => {
                    if (!isCurrent()) return;
                    const next = readAvailability();
                    const changed = (next.readable && !previous.readable) || next.restriction !== previous.restriction
                        || (next.full && !previous.full);
                    previous = next;
                    if (changed) onChange();
                });
                const stop = () => { stopDirectories(); stopWrites(); stopMachine(); };
                const retirement = lifetime.onRetire(stop);
                return () => { stop(); retirement.dispose(); };
            },
        } satisfies Pick<PluginUiPresentationHost, 'subscribeProjectRepositoryCatalog'> : {}),
        ...(automations ? {
            renderDeploymentInsights: (input: Parameters<NonNullable<PluginUiPresentationHost['renderDeploymentInsights']>>[0]) => <React.Suspense fallback={null}>
                <LazyDeploymentInsights {...input} lifetime={automations.isCurrent() ? automations.accountLifetime : null} />
            </React.Suspense>,
            databaseWorkbench: {
                ...DATABASE_WORKBENCH_HOST,
                async readShareGroupGuests(teamId, groupId, signal) {
                    const scope = automations.accountLifetime?.scope;
                    if (!scope || !automations.isCurrent()) return undefined;
                    const principal = { kind: 'group', teamId, groupId } as const;
                    const [{ readShareGroupGuests }, { sharePrincipalKey }] = await Promise.all([
                        import('@/components/sharing/sharePrincipalNames'), import('@/components/sharing/sharePrincipalPresentation'),
                    ]);
                    const guests = await readShareGroupGuests([principal], scope, signal);
                    return automations.isCurrent() ? guests.get(sharePrincipalKey(principal)) : undefined;
                },
                async readShareGroups(teamId, signal) {
                    const scope = automations.accountLifetime?.scope;
                    if (!scope || !automations.isCurrent()) throw new Error('account_scope_unavailable');
                    const [{ listTeamGroups }, { createPrivateLabelClient }, { openTeamGroupNameProjection }] = await Promise.all([
                        import('@/sync/ops/teams/teamGroupOperations'), import('@/sync/ops/privateLabels/privateLabelClient'),
                        import('@/sync/ops/teams/teamGroupLabels'),
                    ]);
                    const client = createPrivateLabelClient(scope);
                    const groups: { id: string; name: string }[] = [];
                    const address = { serverId: scope.serverId, teamId };
                    let cursor: string | null = null;
                    do {
                        const reply = await listTeamGroups({ scope, address, archived: 'active', cursor, signal });
                        if (reply.kind !== 'succeeded') throw reply.failure;
                        const names = await Promise.all(reply.value.items.map(async group => ({
                            id: group.id,
                            name: await openTeamGroupNameProjection({ client, groupId: group.id, name: group.name, signal }),
                        })));
                        for (const group of names) if (group.name) groups.push({ id: group.id, name: group.name });
                        cursor = reply.value.nextCursor;
                    } while (cursor && !signal.aborted && automations.isCurrent());
                    signal.throwIfAborted();
                    if (!automations.isCurrent()) throw new Error('account_scope_unavailable');
                    return groups;
                },
                ...(readWorkbenchBackLocation ? { readBackLocation: readWorkbenchBackLocation } : {}),
                ...(pageMachineId ? { pageMachineId } : {}),
                ...(openableSqliteTarget ? { openableSqliteTarget } : {}),
                ...(pluginId ? {
                    useActivityRefreshIntervalMs: function useActivityRefreshIntervalMs(presented: boolean) {
                        return useWorkbenchActivityRefreshInterval(pluginId, automations.accountLifetime, presented);
                    },
                } : {}),
                useSomebodyElsesComputer: function useSomebodyElsesComputer(machine) {
                    const machineId = machine !== 'page' ? machine : pageMachineId ?? '';
                    const scope = automations.accountLifetime?.scope;
                    return useServerScopedMachine(scope?.serverId, machineId, () => scope !== undefined && isUiAccountActionForeignMachine(scope, machineId));
                },
                renderProductionBackup: target => <React.Suspense fallback={null}>
                    <LazyDeploymentWorkbenchProductionBackup target={target} scope={automations} />
                </React.Suspense>,
                renderReadAccessSetup: input => <React.Suspense fallback={null}>
                    <LazyDeploymentWorkbenchReadAccessSetup {...input} scope={automations} />
                </React.Suspense>,
                renderProviderReadSetup: input => <React.Suspense fallback={null}>
                    <LazyDeploymentWorkbenchProviderReadSetup {...input} scope={automations} />
                </React.Suspense>,
                renderWriteSetup: input => <React.Suspense fallback={null}>
                    <LazyDeploymentWorkbenchWriteSetup {...input} scope={automations} />
                </React.Suspense>,
            } satisfies HostDatabaseWorkbench,
            renderAutomationsSection(input: import('@happier-dev/plugin-ui/components').AutomationsSectionProps) {
                const target = automations.context?.externalActionTarget;
                return <PluginPageHostSection><React.Suspense fallback={null}>
                    <LazySubjectTriggersSection machineId={target?.kind === 'machine' ? target.machineId : undefined} subject={input.subject} subjectName={input.subjectName ?? ''} testID={input.testID}
                        accountLifetime={automations.isCurrent() ? automations.accountLifetime : null} pullRequestScope={input.pullRequestScope} />
                </React.Suspense></PluginPageHostSection>;
            },
            renderWorkflowRunsForSubject(input: import('@happier-dev/plugin-ui/components').WorkflowRunsForSubjectProps) {
                const lifetime = automations.isCurrent() ? automations.accountLifetime : null;
                if (!lifetime) return null;
                return <PluginPageHostSection><React.Suspense fallback={null}>
                    <LazyWorkflowSubjectRuns {...input} accountLifetime={lifetime} />
                </React.Suspense></PluginPageHostSection>;
            },
            renderAutomationSubjectPicker(input: import('@happier-dev/plugin-ui/components').AutomationSubjectPickerProps) {
                return <React.Suspense fallback={null}>
                    <LazyPluginAutomationSubjectPicker {...input} {...automations} />
                </React.Suspense>;
            },
            renderReturnedArtifactPreview(input: import('@happier-dev/plugin-ui/components').ReturnedArtifactPreviewProps) {
                const lifetime = automations.isCurrent() ? automations.accountLifetime : null;
                if (!lifetime) return input.fallback ?? null;
                const { gallery, ...preview } = input;
                return <React.Suspense fallback={null}>
                    {gallery === undefined ? <LazyReturnedArtifactPreview {...preview} lifetime={lifetime} />
                        : <LazyReturnedArtifactGallery key={JSON.stringify([lifetime.scope, input.results])} results={input.results}
                            gallery={gallery} fallback={input.fallback} lifetime={lifetime} />}
                </React.Suspense>;
            },
            renderWorkerUpdateCard(input: import('@happier-dev/plugin-ui/components').WorkerUpdateCardProps) {
                const lifetime = automations.isCurrent() ? automations.accountLifetime : null;
                if (!lifetime) return input.fallback ?? null;
                return <React.Suspense fallback={input.fallback ?? null}>
                    <LazyRunReportCard serverId={lifetime.scope.serverId} accountLifetime={lifetime}
                        run={input.run} fallback={input.fallback} taskResult={input.taskResult} />
                </React.Suspense>;
            },
            renderSessionQuestion(input: Parameters<NonNullable<PluginUiPresentationHost['renderSessionQuestion']>>[0]) {
                const lifetime = automations.isCurrent() ? automations.accountLifetime : null;
                if (!lifetime || input.candidates.length === 0) return null;
                return <React.Suspense fallback={null}><LazySessionQuestion {...input} lifetime={lifetime} /></React.Suspense>;
            },
            renderTaskPersonTop(input: import('@happier-dev/plugin-ui/components').TaskPersonTopProps) {
                const lifetime = automations.isCurrent() ? automations.accountLifetime : null;
                if (!lifetime || lifetime.scope.serverId !== input.taskRef.scope.serverId
                    || lifetime.scope.accountId !== input.taskRef.scope.accountId) return input.otherwise;
                return <TaskPersonTop {...input} accountLifetime={lifetime} />;
            },
            renderTaskWorkerScreens({ workers, otherwise }: import('@happier-dev/plugin-ui/components').TaskWorkerScreensProps) {
                const lifetime = automations.isCurrent() ? automations.accountLifetime : null;
                return lifetime ? <TaskWorkerScreens workers={workers} scope={lifetime.scope} /> : otherwise;
            },
            renderAnchoredDiscussionThread(input: Parameters<NonNullable<PluginUiPresentationHost['renderAnchoredDiscussionThread']>>[0]) {
                const lifetime = automations.isCurrent() ? automations.accountLifetime : null;
                if (!lifetime) return null;
                return <React.Suspense fallback={input.itemActivity?.fallback ?? null}>
                    <LazyItemDiscussionThread serverId={lifetime.scope.serverId} {...input} />
                </React.Suspense>;
            },
        } : {}),
        renderDetailsPaneOpenAsPageButton(input: import('@happier-dev/plugin-ui/components').DetailsPaneOpenAsPageButtonProps) {
            return <DetailsPaneOpenAsPageIconButton {...input} />;
        },
        ...(markdownWorkspace ? {
            renderMarkdown(input: HappierMarkdownRenderInput) {
                return <PluginUiMarkdown input={input} workspace={markdownWorkspace} />;
            },
            renderReviewFindingExtensions(input: Parameters<NonNullable<PluginUiPresentationHost['renderReviewFindingExtensions']>>[0]) {
                return <React.Suspense fallback={null}>
                    <LazyReviewFindingPluginContent {...input} serverId={markdownWorkspace.serverId} />
                </React.Suspense>;
            },
            renderReviewRoundChanges(input: Parameters<NonNullable<PluginUiPresentationHost['renderReviewRoundChanges']>>[0]) {
                return <React.Suspense fallback={<SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />}>
                    <LazyReviewRoundChanges {...input} serverId={markdownWorkspace.serverId} />
                </React.Suspense>;
            },
            // The Review page's own findings (decisions, questions, paging), embedded in the plugin's page (FINALISE B3).
            renderReviewRoundFindings(input: Parameters<NonNullable<PluginUiPresentationHost['renderReviewRoundFindings']>>[0]) {
                return <React.Suspense fallback={<SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />}>
                    <LazyReviewDetailHost reviewId={input.reviewId} serverId={markdownWorkspace.serverId} presentation="embedded"
                        observedHead={input.observedHead} renderNewRoundOffer={input.renderNewRoundOffer} onSettled={input.onSettled}
                        {...(input.roundOrdinal === undefined ? {} : { roundOrdinal: input.roundOrdinal })} />
                </React.Suspense>;
            },
        } : {}),
        ...(pluginId === undefined ? {} : { panelSizing: {
            useWidth(resizeKey: string) {
                return useCollectionRailWidth(`plugin:${JSON.stringify([pluginId, resizeKey])}`);
            },
        } }),
        createScrollActivityTracker: createScrollViewNearViewportTracker,
        paneHeaderScroll: PLUGIN_UI_PANE_HEADER_SCROLL,
        collectionRowNeedsYou: PLUGIN_UI_COLLECTION_ROW_NEEDS_YOU,
        collectionSpacesStrip: createCollectionSpacesStripHost(pluginId),
        ...(pluginId === undefined ? {} : { renderEntityFlatReorderList(input: Parameters<NonNullable<PluginUiPresentationHost['renderEntityFlatReorderList']>>[0]) {
            return <PluginEntityFlatReorderList pluginId={pluginId} input={input} />;
        } }),
        ...(options?.renderDragSource === undefined ? {} : { renderDragSource: options.renderDragSource }),
        ...(options?.renderDropTarget === undefined ? {} : { renderDropTarget: options.renderDropTarget }),
        ...(options?.renderLiveStream ? { renderLiveStream: options.renderLiveStream } : {}),
        ...(options?.mediaStage ? { mediaStage: options.mediaStage } : {}),
        ...(options?.renderPassiveDocument ? { renderPassiveDocument: options.renderPassiveDocument } : {}),
        ...(options?.runPress ? { runPress: options.runPress } : {}),
        ...(options?.actionControls ? {
            ...createPluginUiActionBindingPresentation(options.actionControls.commit),
            renderPopover: (input: Parameters<PluginUiPresentationHost['renderPopover']>[0]) => input.menu
                ? <PluginUiMenuPresentation input={{ ...input, menu: input.menu }} controls={options.actionControls} />
                : PLUGIN_UI_PRIVATE_PRESENTATION_RENDERERS.renderPopover(input),
        } : {}),
        typography: options?.typography ?? readPluginUiHostTypography(),
        ...(options?.palette === undefined ? {} : { palette: options.palette }),
        ...(options?.resolveMaterialColor === undefined ? {} : { resolveMaterialColor: options.resolveMaterialColor }),
        ...(options?.pageChrome === undefined ? {} : { pageChrome: options.pageChrome }),
        ...(options?.stateSize === undefined ? {} : { stateSize: options.stateSize }),
        ...(options?.stateActions === undefined ? {} : { stateActions: options.stateActions }),
        ...(options?.detailsPane === undefined ? {} : { detailsPane: options.detailsPane }),
        ...(options?.paneHeader === undefined ? {} : { paneHeader: options.paneHeader }),
        ...(options?.renderDestinationRow === undefined ? {} : { renderDestinationRow: options.renderDestinationRow }),
        // The same-realm motion drivers for the Collection's transition and its peek disclosure.
        collectionMotion: reanimatedCollectionMotion,
        // Widened to the contract's driver type: the Disclosure hands `Body` only the motion its own
        // `useMotion` created, so the Reanimated pair stays consistent.
        disclosureMotion: reanimatedDisclosureMotion as unknown as HappierDisclosureMotionDriver,
        usePlainListTextEdgePx: useSidePaneTextEdgePx,
        capsuleHost: CORE_CAPSULE_HOST,
        // A public FloatingFrame drags through the same web pointer boundary as Happier's companions.
        ...(Platform.OS === 'web' ? { companionPointer: COMPANION_WEB_POINTER_BINDING } : {}),
        ...(Platform.OS !== 'web' ? { companionNativeFrame: NativeFloatingFrame } : {}),
        // Widened like the disclosure: the cursor hands `Pointer`/`Ring` only the motion its own
        // `useMotion` created.
        agentCursorMotion: reanimatedAgentCursorMotion as unknown as HappierAgentCursorMotionDriver,
        ...(brand ? { brand } : {}),
        ...(targetBrandPresentation ?? {}),
        ...(focusPresentation ?? {}),
        ...(options?.renderTargetedSurface === undefined
            ? {}
            : { renderTargetedSurface: options.renderTargetedSurface }),
        ...(options?.targetedSurfaceUnavailableReason === undefined
            ? {}
            : { targetedSurfaceUnavailableReason: options.targetedSurfaceUnavailableReason }),
        ...(options?.renderSessionPart === undefined
            ? {}
            : { renderSessionPart: options.renderSessionPart }),
        ...(options?.renderWidgetArea === undefined
            ? {}
            : { renderWidgetArea: options.renderWidgetArea }),
    });
}
