import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/action-ids';
import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { DEFAULT_CODE_EDITOR_CHANGE_DEBOUNCE_MS } from '@/components/ui/code/editor/codeEditorTypes';
import { FILE_PREVIEW_MAX_BYTES } from '@/components/ui/media/imagePreviewCache';
import * as React from 'react';
import { ReviewFileComments, type FileReviewCommentsBinding } from './ReviewFileComments';
import type { CapturedFileReviewContext } from '@/utils/url/sessionFileDeepLink';
import { recordWorkspaceFileOpen } from '@/sync/store/files/recentWorkspaceFiles';
import { recentWorkspaceFilesKey } from '@/sync/domains/workspaces/files/recentWorkspaceFiles';
import { Platform, ScrollView, View } from 'react-native';

import { buildFilePageMenuActions, FilePageHeader, FilePageToolbar, useRetainedMenuActions } from '@/components/workspaces/files/file/FilePageHeader';
import { FilePagePluginViewerHeader } from '@/components/workspaces/files/file/FilePagePluginViewerHeader';
import { OfficeComputerAwayState } from '@/components/workspaces/files/file/OfficeComputerAway';
import { WorkspaceConnectedEditor } from '@/components/workspaces/files/file/connectedEditor/WorkspaceConnectedEditor';
import { OfficeFileActivity } from '@/components/workspaces/files/file/OfficeFileActivity';
import { resolveFilePageEditControl } from '@/components/workspaces/files/file/filePageModel';
import { FileCodeSkeleton, FilePartialFooter, FileReadingLine, FileTooLargeState, formatFilePageBytes } from '@/components/workspaces/files/file/FilePageStates';
import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { useFloatingChromeClearance, usePageBodyBottomCover, useReportPageBottomBar } from '@/components/ui/layout/useFloatingChromeClearance';
import { resolveFilePageMediaFacts, type FilePageMediaInfo } from '@/components/workspaces/files/file/filePageMediaFacts';
import type { FileDisplayMode } from '@/components/workspaces/files/file/filePageModel';
import type { FileMenuContext } from '@/components/workspaces/files/file/fileMenus';
import { useFilePageCodeIntelligence } from '@/components/workspaces/files/intelligence/useFilePageCodeIntelligence';
import { useFilePageSharing } from '@/components/workspaces/files/file/useFilePageSharing';
import { workspaceFileDetailsTabKey } from '@/components/appShell/panes/details/fileDetailsTab';
import { useFilePageDetailsActions } from '@/components/workspaces/files/file/useFilePageDetailsActions';
import { reconstructWorkspaceFileTextBytes } from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { retryMachineReachability } from '@/components/workspaces/reachability/checkoutReachability';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useWorkspaceFileLiveMoment } from './workspaceFileDetails/useWorkspaceFileLiveMoment';
import { useFileEditorNavigationAnchor } from './workspaceFileDetails/useFileEditorNavigationAnchor';
import { useFileViewCommands } from '../file/useFileViewCommands';
import { FileErrorState, FileLoadingState } from '@/components/workspaces/files/file/FileScreenState';
import { FileViewerBody, type FileViewerStageHandle } from '@/components/workspaces/files/file/FileViewerBody';
import type { ImageWellInfo } from '@/components/ui/media/ImageWell';
import { PdfZoomMenu } from '@/components/ui/media/pdf/PdfZoomMenu';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { PdfPageInfo } from '@/components/ui/media/pdf/PdfViewerStates';
import type { PdfViewPosition } from '@/components/ui/media/pdf/pdfViewPosition';
import type { PdfZoom } from '@/components/ui/media/pdf/pdfZoom';
import { CheckoutUnreachableState, describeCheckoutUnreachable, useCheckoutReachability } from '@/components/workspaces/reachability/checkoutReachability';
import { FileContentPanel, resolveFileCodeGeometry } from '@/components/workspaces/files/file/FileContentPanel';
import { FileChangesSection, type FileChangesDiffSurface } from '@/components/workspaces/files/file/changes/FileChangesRegions';
import { useFileChangesReview } from '@/components/workspaces/files/file/changes/useFileChangesReview';
import { createSessionCommitDetailsTab, type SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { createProjectCommitDetailsTab } from '@/components/projects/detail/projectDetailsTabBuilders';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { sync } from '@/sync/sync';
import { FileViewerFindSurface } from './FileViewerFindSurface';
import type { FileViewerFindMemory } from './useFileViewerFind';
import { useFindSurfaceRuntime } from '@/keyboard/KeyboardShortcutProvider';
import { FileEditorPanel, FileMarkdownEditorPanel, type FileEditorPanelProps } from '@/components/workspaces/files/file/editor/FileEditorPanel';
import { FileEditorAskControls } from '@/components/workspaces/files/file/editor/FileEditorAskControls';
import { PopoverBoundaryProvider } from '@/components/ui/popover';
import { useFileEditorInlineComment } from '@/components/workspaces/files/file/editor/FileEditorInlineComment';
import { FileReadAskControls } from '@/components/workspaces/files/file/FileReadAskControls';
import { useNativeLineRangeSelection } from '@/components/ui/code/selection/nativeLineRangeSelection';
import { readDomCodeSelectionRange } from '@/components/ui/code/selection/useDomTextSelection';
import { useAskSelectionTargetContext } from '@/components/ui/code/selection/useAskSelection';
import { FileEditorNoticeLine } from '@/components/workspaces/files/file/editor/FileEditorNoticeLine';
import { buildEditorChangeMarkers } from '@/components/ui/code/editor/editorChangeMarkers';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { FileEditorCompareBody } from '@/components/workspaces/files/file/editor/FileEditorCompareBody';
import { resolveFilePageSettledAttribution, useFilePageAttribution } from '@/components/workspaces/files/file/useFilePageAttribution';
import { FileBlameNote, useFileBlameRegion } from '@/components/workspaces/files/file/blame/FileBlameRegion';
import type { FileFindSeed } from '@/components/appShell/panes/fileFindSeedHandoff';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useInPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';

import { useUnistyles, StyleSheet } from 'react-native-unistyles';
import { layout } from '@/components/ui/layout/layout';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useDetailsTabChrome } from '@/components/appShell/panes/details/workspace/detailsTabChrome';
import type { ScmEntryKind } from '@happier-dev/protocol/scm/workingSnapshot';
import { getPreferredLanguage, t } from '@/text';

import { buildFileLineSelectionFingerprint, canStartLineSelection, canUseLineSelection } from '@/scm/scmLineSelection';
import { getFileLanguageFromPath } from '@/utils/code/fileLanguage';
import { hasRenderedTextPreview, resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { allowsLiveStaging, isAtomicCommitStrategy } from '@/scm/settings/commitStrategy';
import { useFileDetailsDiffMode } from '@/scm/diff/useFileDetailsDiffMode';
import { buildScmFileDiffSnapshotSignature } from '@/scm/diffCache/scmDiffCacheKey';
import type { ScmDiffArea } from '@happier-dev/protocol/scm/workingSnapshot';
import type { ReviewCommentAnchor, ReviewCommentSource, ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { ScrollEdgeIndicators } from '@/components/ui/scroll/ScrollEdgeIndicators';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { AppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { readPaneScopeInstanceKey } from '@/components/appShell/panes/paneScopeIdentity';
import { useDestinationInstanceIdentity } from '@/components/appShell/workspace/destinationInstanceContext';
import { useDestinationFocus } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import {
    DEFAULT_WORKSPACE_FILE_VIEWER_PREFERENCES_V1,
    WorkspaceFileViewerPreferencesV1Schema,
} from '@happier-dev/protocol/account/settings/workspaceFileViewerPreferencesV1';
import { ScopeActionOutputSchemas } from '@happier-dev/protocol/actions/scopeActionFamily';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { OpenableContentStatResultV1 } from '@happier-dev/protocol/plugins/openableContent';

import { useWorkspaceFileDetailsLoading } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceFileDetailsLoading';
import { tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { useWorkspaceFileEditorState, type WorkspaceFileEditStart } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceFileEditorState';
import { readCodeViewReadingLine } from '@/components/ui/code/view/readCodeViewReadingLine';
import { readWorkspaceFileEditorDraft, type WorkspaceFileEditorDraft } from '@/components/workspaces/files/details/workspaceFileDetails/workspaceFileEditorDraft';
import { useWorkspaceFileEditorCommands } from './workspaceFileDetails/useWorkspaceFileEditorCommands';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import {
    storage,
    useActiveServerAccountScope,
    useProjectForSession,
    useSessionListPreferredMetadata,
    useSetting,
    useSettingsReady,
    useWorkspaceReviewCommentsDrafts,
    useWorkspaceScmCommitSelectionPatches,
    useWorkspaceScmCommitSelectionPaths,
    useWorkspaceScmInFlightOperation,
    useWorkspaceScmFileSnapshot,
} from '@/sync/domains/state/storage';
import { useWorkspaceReviewCommentDraftHandlers } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceReviewCommentDraftHandlers';
import { selectScmChangedFiles, selectScmChangedPaths, type ScmFileStatus } from '@/scm/scmStatusFiles';
import { useFileScmStageActions } from '@/hooks/session/files/useFileScmStageActions';
import { useWorkspaceFileScmStageActions } from '@/hooks/workspaces/scm/useWorkspaceFileScmStageActions';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useCodeLinesSyntaxHighlighting } from '@/components/ui/code/highlighting/useCodeLinesSyntaxHighlighting';
import { resolveSessionWorkspacePath } from '@/sync/domains/session/resolveSessionWorkspacePath';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveFileDetailsDisplayMode } from './workspaceFileDetails/resolveFileDetailsDisplayMode';
import { resolveFileDetailsRenderableDiff } from './workspaceFileDetails/resolveFileDetailsRenderableDiff';
import { selectWorkspaceFilePaneFacts, useWorkspaceFileView } from './workspaceFileDetails/useWorkspaceFileView';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';
import { resolveFilePageHeaderModel } from '../file/filePageModel';
import { registerFileViewActionOwner, type FileViewActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { readWorkspaceFileLinkView, type WorkspaceFileLinkView } from '@/utils/url/sessionFileDeepLink';
import type { UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { buildWorkspacePreviewIdentity } from '@/components/ui/media/buildWorkspacePreviewIdentity';
import { buildWorkspaceFileReferenceAnchorKey } from '@/utils/workspaceFileReferences/resolveWorkspaceFileReference';
import { extractSelectedDiffLineKeysFromPatch } from '@/scm/scmPatchSelection';
import type { DetailsSurfaceRenderInputV1 } from '@/components/appShell/panes/details/surfaces';
import type { DetailsTab, DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import {
    createPluginDetailsDestinationTab,
    usePluginDetailsDestinationLaunchStaging,
    type PluginDetailsFilePageRender,
    type PluginDetailsViewerChoiceModel,
} from '@/components/appShell/panes/details/surfaces/pluginDetailsDestination';
import { usePluginDetailsViewerChoiceMenu } from '@/components/appShell/panes/details/surfaces/pluginDetailsViewerChoice';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { createWorkspaceFileOpenableContentBinding, deriveWorkspaceFileOpenableContentKind, readMountedDatabaseWorkbenchOpenableTarget, type PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { resolvePluginSurfaceTarget, usePluginSurfaceInstallationId, usePluginSurfaceProjectContext } from '@/components/plugins/surfaces/pluginSurfaceContext';
import type { ProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import { resolvePluginSurfaceDestinationLabel } from '@/components/plugins/surfaces/pluginSurfaceDestinations';
import type { PluginSurfaceScopedLaunchFacts } from '@/components/plugins/surfaces/pluginSurfaceLaunchAuthority';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import {
    usePluginLocalizedTextResolver,
    type PluginLocalizedTextResolver,
} from '@/sync/domains/plugins/ui/i18n';
import type { LocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/url';
import { resolveTrackPresenceLines, useTrackPresenceForPath } from '@/components/sessions/files/track/TrackPauseSignal';
import { FileEditorAgentPresence } from '@/components/workspaces/files/file/editor/FileEditorAgentPresence';
import { resolvePluginUiRuntimeFormFactor } from '@/components/appShell/panes/layout/resolveMultiPaneDeviceType';
import { useDeviceType } from '@/utils/platform/responsive';
import {
    resolveWorkspaceFileViewerCandidates,
    resolveWorkspaceFileViewerChoiceModel,
    resolveWorkspaceFilePathViewerMatches,
    isWorkspaceFileViewerExtensionDefault,
    isWorkspaceFileOpenableContentViewerEligible,
    type WorkspaceFileViewerCandidate,
    type WorkspaceFileViewerChoice,
    type WorkspaceFileViewerChoiceModel,
    type WorkspaceFileViewerMatch,
} from './workspaceFileDetails/resolveWorkspaceFileViewer';
import { usePhoneAskSheet } from '@/components/sessions/composer/phoneAsk/phoneAskSheetState';


/** How long a jump target stays highlighted (a deep link, or Track's scroll to the agent's region). */
const executeFileViewerPreferenceAction = createFrontDoorActionExecute();
const EMPTY_WORKSPACE_FILE_VIEWER_CANDIDATES: readonly WorkspaceFileViewerCandidate[] = [];
const EMPTY_WORKSPACE_FILE_VIEWER_MATCHES: readonly WorkspaceFileViewerMatch[] = [];
export type WorkspaceFileDeepLinkAnchor = Readonly<{
    source: ReviewCommentSource;
    anchor: ReviewCommentAnchor;
}>;

/**
 * The details renderer contributes its current scoped host facts; this shared
 * file-details owner remains responsible for selecting and launching an
 * openable-content viewer.
 */
export type WorkspaceFileOpenableContentViewerHost = Readonly<{
    targetKind: 'session' | 'project';
    projection: PluginUiProjectionModel | null | undefined;
    /** The mounted details host's current platform, not an authored viewer capability. */
    platform: LocalServicePreviewPlatform;
    details: DetailsSurfaceRenderInputV1;
    scopedLaunchFacts: PluginSurfaceScopedLaunchFacts;
    projectContext?: ProjectWidgetAreaContextV1 | null;
}>;

export type WorkspaceFileDetailsViewProps = Readonly<{
    scopeId: string;
    scope: WorkspaceScopeBase | null;
    requiresManagedTarget?: true;
    filePath: string;
    initialView?: WorkspaceFileLinkView;
    /** The comparison the rendered tab was opened on (its link or opener). */
    initialChanges?: SessionScmReviewComparison;
    /** A captured comparison page reads retained evidence without opening the working copy. */
    evidenceOnly?: boolean;
    review?: CapturedFileReviewContext;
    deepLinkAnchor?: WorkspaceFileDeepLinkAnchor | null;
    findSeed?: FileFindSeed | null;
    onFindSeedConsumed?: () => void;
    sessionIdForAugmentation?: string | null;
    workspaceRefId?: string | null;
    /** The real host owns link/publication identity; augmentation never selects it. */
    targetKind?: 'session' | 'project';
    presentation?: 'screen' | 'panel';
    /** A visible widget can host the viewer without owning a Details tab. */
    embeddedActive?: boolean;
    /** The host names the repository (the Code page): its root leads the header's breadcrumb. */
    breadcrumbRoot?: string | null;
    /** A breadcrumb folder opens here (the Code page's own listing); otherwise it reveals the folder in Files. */
    onOpenFolder?: (folderPath: string) => void;
    onStartEditingFile?: () => void;
    onRevealInFilesTree?: (path: string) => void;
    onOpenChanges?: () => void;
    openableContentViewer?: WorkspaceFileOpenableContentViewerHost;
}>;

function toBuiltinDetailsTab(tab: DetailsTabState): DetailsTab {
    return {
        key: tab.key,
        kind: tab.kind,
        title: tab.title,
        ...(tab.subtitle === undefined ? {} : { subtitle: tab.subtitle }),
        resource: tab.resource,
    };
}

function detailsTabIntent(tab: DetailsTabState): 'pinned' | 'preview' {
    return tab.isPreview ? 'preview' : 'pinned';
}

function resolveFileStatusLabel(kind: ScmEntryKind): string {
    switch (kind) {
        case 'added': return t('detailsSurface.file.statusAdded');
        case 'deleted': return t('detailsSurface.file.statusDeleted');
        case 'renamed': return t('detailsSurface.file.statusRenamed');
        case 'copied': return t('detailsSurface.file.statusCopied');
        case 'untracked': return t('detailsSurface.file.statusUntracked');
        case 'conflicted': return t('detailsSurface.file.statusConflicted');
        default: return t('detailsSurface.file.statusModified');
    }
}

function unavailableViewerChoiceId(choice: Extract<WorkspaceFileViewerChoice, { kind: 'unavailable' }>): string {
    return `unavailable:${choice.preference.pluginId}:${choice.preference.contributionLocalId}`;
}

function findWorkspaceFileViewerChoice(
    model: WorkspaceFileViewerChoiceModel,
    candidateId: string,
): WorkspaceFileViewerChoice | null {
    for (const choice of model.choices) {
        if (choice.kind === 'builtin' && candidateId === 'builtin') return choice;
        if (choice.kind === 'text' && candidateId === 'text') return choice;
        if (choice.kind === 'plugin' && candidateId === choice.candidate.candidate.entry.id) return choice;
        if (choice.kind === 'unavailable' && candidateId === unavailableViewerChoiceId(choice)) return choice;
    }
    return null;
}

function readWorkspaceFileViewerPreferences(value: unknown) {
    const parsed = WorkspaceFileViewerPreferencesV1Schema.safeParse(value);
    return parsed.success ? parsed.data : DEFAULT_WORKSPACE_FILE_VIEWER_PREFERENCES_V1;
}

/**
 * A plugin viewer's second line names the plugin that provides it, by the display name its manifest declares
 * (`installedPackagesById`, the one display-name owner). A name the viewer's own label already says adds nothing,
 * and a raw plugin id is never shown.
 */
function resolveViewerPluginDetail(label: string, displayName: string | undefined): string | undefined {
    const name = displayName?.trim();
    if (!name) return undefined;
    return label.toLocaleLowerCase().includes(name.toLocaleLowerCase()) ? undefined : name;
}

function createWorkspaceFileViewerChoiceMenuModel(input: Readonly<{
    model: WorkspaceFileViewerChoiceModel;
    projection: PluginUiProjectionModel | null | undefined;
    selectedPluginViewerId: string | null;
    canSelect: boolean;
    selectCandidate: (candidateId: string, details: DetailsSurfaceRenderInputV1) => Promise<void>;
    details: DetailsSurfaceRenderInputV1;
    localizePluginText: PluginLocalizedTextResolver;
}>): PluginDetailsViewerChoiceModel {
    return Object.freeze({
        candidates: Object.freeze(input.model.choices.map((choice) => {
            if (choice.kind === 'builtin') {
                const selected = input.selectedPluginViewerId === null && input.model.selected.kind !== 'text';
                return Object.freeze({
                    id: 'builtin',
                    label: t('common.default'),
                    selected,
                    ...(input.canSelect || selected ? {} : { disabled: true }),
                });
            }
            if (choice.kind === 'text') {
                return Object.freeze({ id: 'text', label: t('files.viewer.openAsText'), selected: input.model.selected.kind === 'text' });
            }
            if (choice.kind === 'plugin') {
                const selected = choice.candidate.candidate.entry.id === input.selectedPluginViewerId;
                const label = resolvePluginSurfaceDestinationLabel(
                    choice.candidate.candidate.placement,
                    input.localizePluginText,
                );
                const detail = resolveViewerPluginDetail(label,
                    resolveInstalledPluginText(choice.candidate.identity.pluginId, 'displayName',
                        input.projection?.installedPackagesById[choice.candidate.identity.pluginId]?.displayName));
                return Object.freeze({
                    id: choice.candidate.candidate.entry.id,
                    label,
                    ...(detail === undefined ? {} : { detail }),
                    selected,
                    ...(input.canSelect || selected ? {} : { disabled: true }),
                });
            }
            return Object.freeze({
                id: unavailableViewerChoiceId(choice),
                label: `${choice.preference.pluginId}/${choice.preference.contributionLocalId}`,
                detail: t('common.unavailable'),
                selected: false,
                disabled: true,
            });
        })),
        selectCandidate: async (candidateId) => {
            await input.selectCandidate(candidateId, input.details);
        },
    });
}

function stageWorkspaceFilePluginViewer(input: Readonly<{
    stage: ReturnType<typeof usePluginDetailsDestinationLaunchStaging>;
    host: WorkspaceFileOpenableContentViewerHost;
    binding: PluginSurfaceOpenableContentBinding | null;
    scope: WorkspaceScopeBase;
    filePath: string;
    selected: WorkspaceFileViewerMatch;
    model: WorkspaceFileViewerChoiceModel;
    currentDetails: DetailsSurfaceRenderInputV1;
    originalBuiltinTab: DetailsTab;
    originalBuiltinTabState: DetailsTabState;
    canSelect: boolean;
    selectCandidate: (candidateId: string, details: DetailsSurfaceRenderInputV1) => Promise<void>;
    localizePluginText: PluginLocalizedTextResolver;
    renderFrame: (context: Readonly<{ details: DetailsSurfaceRenderInputV1 }>, selected: WorkspaceFileViewerMatch, render: PluginDetailsFilePageRender) => React.ReactNode;
}>): boolean {
    const replaceTab = input.currentDetails.callbacks.replaceTab;
    if (!replaceTab) return false;
    const pathSelected = input.selected.match.selector === 'relativePath';
    if (!pathSelected && !input.binding) return false;
    const selectedPluginViewerId = input.selected.candidate.entry.id;
    const filePosition = readWorkspaceFileLinkView(input.originalBuiltinTab.resource).filePosition;
    const selectedPosition = filePosition?.pluginId === input.selected.candidate.placement.pluginId
        ? filePosition.position : undefined;
    const receipt = input.stage({
        placement: input.selected.candidate.placement,
        targetKind: input.host.targetKind,
        // Each file keeps its own tab: a singleton viewer would otherwise replace the one already open.
        tabKey: input.originalBuiltinTab.key,
        scopedLaunchFacts: input.host.scopedLaunchFacts,
        input: pathSelected ? undefined : input.binding?.ref,
        binding: pathSelected ? Object.freeze({ openableWorkspaceFile: Object.freeze({
            target: workspaceFileSystemTargetFromScope(input.scope), path: input.filePath.replaceAll('\\', '/'),
        }) }) : Object.freeze({
            openableContent: input.binding ?? undefined,
            ...(selectedPosition === undefined ? {} : { fileViewerPosition: selectedPosition }),
        }),
        viewerChoice: (context) => createWorkspaceFileViewerChoiceMenuModel({
            model: input.model,
            projection: input.host.projection,
            selectedPluginViewerId,
            canSelect: input.canSelect,
            selectCandidate: input.selectCandidate,
            details: context.details,
            localizePluginText: input.localizePluginText,
        }),
        renderFrame: (context, render) => input.renderFrame(context, input.selected, render),
        unavailableFallback: (fallback) => {
            fallback.details.callbacks.replaceTab?.(
                fallback.details.tab.key,
                input.originalBuiltinTab,
                { intent: detailsTabIntent(input.originalBuiltinTabState) },
            );
        },
    });
    if (!receipt) return false;
    replaceTab(
        input.currentDetails.tab.key,
        createPluginDetailsDestinationTab({
            destination: receipt.resource.destination,
            ...(receipt.resource.instanceKey === undefined ? {} : { instanceKey: receipt.resource.instanceKey }),
            tabKey: receipt.tabKey,
            // The tab names its file; the viewer switch in the header names the viewer.
            title: input.originalBuiltinTab.title,
        }),
        {
            intent: detailsTabIntent(input.originalBuiltinTabState),
            restoreSourceOnRehydrate: true,
        },
    );
    return true;
}

function WorkspaceFileOpenableContentViewerControls(props: Readonly<{
    scope: WorkspaceScopeBase | null;
    filePath: string;
    fileRootPath?: string;
    breadcrumbRoot?: string | null;
    onOpenFolder?: (folderPath: string) => void;
    sessionId?: string | null;
    workspaceRefId?: string | null;
    host: WorkspaceFileOpenableContentViewerHost | undefined;
    writable: boolean;
    /** The built-in editor holds the body (or is about to): the selected plugin viewer waits until it is done. */
    builtinBodyRequired?: boolean;
    /** Ask the built-in tab to open straight into its editor (Edit in the plugin viewer's header). */
    requestEdit?: () => void;
    builtinViewer?: 'default' | 'text';
    isBinaryContent?: boolean;
    candidates: readonly WorkspaceFileViewerCandidate[];
    excludedViewerPluginId?: string;
    pathMatches: readonly WorkspaceFileViewerMatch[];
    onPathViewerUnavailable: () => void;
    selectBuiltinViewer: (viewer: 'default' | 'text') => void;
    onRevealInFilesTree?: (path: string) => void;
    renderHeader: (viewerMenu?: readonly PageHeaderMenuAction[]) => React.ReactElement;
}>): React.ReactElement {
    const viewerPreferences = useSetting('workspaceFileViewerPreferencesV1');
    const settingsReady = useSettingsReady();
    const accountScope = useActiveServerAccountScope(props.scope?.serverId ?? null);
    const stage = usePluginDetailsDestinationLaunchStaging();
    const host = props.host;
    const pluginLocale = getPreferredLanguage();
    const localizePluginText = usePluginLocalizedTextResolver({
            projection: host?.projection,
            locale: pluginLocale,
    });
    const { candidates, excludedViewerPluginId, pathMatches, onPathViewerUnavailable } = props;
    const pathSelected = pathMatches.length > 0;
    const preferences = React.useMemo(() => {
        const saved = readWorkspaceFileViewerPreferences(viewerPreferences);
        if (!excludedViewerPluginId) return saved;
        // A viewer that cannot address this file should stay out of this tab, including when it was saved elsewhere.
        return { ...saved, selections: Object.fromEntries(Object.entries(saved.selections).filter(([, choice]) => (
            choice.kind !== 'plugin' || choice.pluginId !== excludedViewerPluginId
        ))) };
    }, [excludedViewerPluginId, viewerPreferences]);
    const filenameMetadata = React.useMemo(() => deriveWorkspaceFileOpenableContentKind(props.filePath, undefined, props.isBinaryContent),
        [props.filePath, props.isBinaryContent]);
    const extension = filenameMetadata.extension;
    const hasExtensionDefault = !pathSelected && candidates.some(candidate => isWorkspaceFileViewerExtensionDefault(candidate, extension));
    const hasSnapshotDemand = !pathSelected && (candidates.some(candidate => {
        const viewer = candidate.entry.viewer;
        return viewer.relativePathPattern === undefined && !isWorkspaceFileViewerExtensionDefault(candidate, extension)
            && (viewer.mimeTypes !== undefined || viewer.extensions === undefined
                || (extension !== undefined && viewer.extensions.includes(extension)));
    }) || (!hasExtensionDefault && Object.keys(preferences.selections).length > 0));
    const hasViewerDemand = hasExtensionDefault || hasSnapshotDemand;
    const binding = React.useMemo(() => (
        props.scope && host && hasViewerDemand
            ? createWorkspaceFileOpenableContentBinding({
                target: workspaceFileSystemTargetFromScope(props.scope), filePath: props.filePath,
                writable: props.writable && accountScope !== null, accountId: accountScope?.accountId,
                retainOpenedEdition: resolveFileViewerKind({ path: props.filePath }).labelKey === 'files.kind.office',
            })
            : null
    ), [accountScope?.accountId, hasViewerDemand, host?.targetKind, props.filePath, props.scope, props.writable]);
    const [stat, setStat] = React.useState<OpenableContentStatResultV1 | null>(null);

    React.useEffect(() => {
        if (!binding || !hasSnapshotDemand) {
            setStat(null);
            return;
        }
        const controller = new AbortController();
        let current = true;
        void binding.stat({ signal: controller.signal }).then((next) => {
            if (current) setStat(next);
        });
        return () => {
            current = false;
            controller.abort();
        };
    }, [binding, hasSnapshotDemand]);

    const viewerMetadata = stat?.status === 'ready' ? stat : filenameMetadata;
    const metadataSource = stat?.status === 'ready' ? 'snapshot' : 'filename';
    const viewerCandidates = hasSnapshotDemand && stat === null ? EMPTY_WORKSPACE_FILE_VIEWER_CANDIDATES : candidates;
    const originalBuiltinTabState = host?.details.tab ?? null;
    const originalBuiltinTab = React.useMemo(() => (
        originalBuiltinTabState ? toBuiltinDetailsTab(originalBuiltinTabState) : null
    ), [originalBuiltinTabState]);
    const filePosition = React.useMemo(() => readWorkspaceFileLinkView(originalBuiltinTab?.resource).filePosition, [originalBuiltinTab]);
    const choiceModel = React.useMemo(() => (
            resolveWorkspaceFileViewerChoiceModel({
                metadata: viewerMetadata,
                metadataSource,
                preferences,
                availablePluginViewers: viewerCandidates,
                projection: host?.projection,
                pathMatches,
                builtinViewer: props.builtinViewer,
                filePosition,
            })
    ), [filePosition, host?.projection, metadataSource, pathMatches, preferences, props.builtinViewer, viewerCandidates, viewerMetadata]);
    const scope = props.scope;
    const textContent = stat?.status === 'ready' && stat.contentClass === 'text';
    const { requestEdit, onRevealInFilesTree, filePath, fileRootPath, breadcrumbRoot, onOpenFolder } = props;
    const renderFrame = React.useCallback((context: Readonly<{ details: DetailsSurfaceRenderInputV1 }>,
        selected: WorkspaceFileViewerMatch, render: PluginDetailsFilePageRender) => {
        if (!scope) return render.frame(null, render.viewer());
        const office = selected.identity.pluginId === OFFICE_ACTION_REFS.inspect.pluginId;
        const connectedOffice = office && selected.match.selector !== 'relativePath';
        const renderPage = (activityFact?: React.ReactNode, notice?: React.ReactNode) => (
            <FilePagePluginViewerHeader scope={scope} filePath={filePath} fileRootPath={fileRootPath}
            breadcrumbRoot={breadcrumbRoot} onOpenFolder={onOpenFolder}
            knownSize={binding?.knownSize} active={context.details.active}
            activityFact={activityFact} notice={notice} head={render.head}
            viewerChoiceMenu={render.viewerChoiceMenu}
            renderPage={chrome => connectedOffice && binding && host ? <WorkspaceConnectedEditor
                key={context.details.tab.key}
                binding={binding} scope={scope} host={host} sessionId={props.sessionId}
                workspaceRefId={props.workspaceRefId} filePath={filePath} render={render} chrome={chrome}
                onLeave={context.details.callbacks.closeTab ? () => context.details.callbacks.closeTab?.(context.details.tab.key) : undefined} />
                : render.frame(chrome.header([]), render.viewer(undefined, undefined, true))}
            sessionId={props.sessionId} workspaceRefId={props.workspaceRefId} targetKind={host?.targetKind}
            onRevealInFilesTree={onRevealInFilesTree}
            readOpenedEdition={binding?.readOpenedEdition}
            watchOpenedEdition={binding?.watchOpenedEdition}
            inspectDeckForSave={office && selected.candidate.placement.renderer.kind === 'hostedWeb' && /\.ppt[xm]$/i.test(filePath)}
            onOpenLatest={binding?.readOpenedEdition && originalBuiltinTab && originalBuiltinTabState ? () => {
                context.details.callbacks.replaceTab?.(context.details.tab.key, originalBuiltinTab,
                    { intent: detailsTabIntent(originalBuiltinTabState) });
            } : undefined}
            onEdit={textContent && requestEdit && originalBuiltinTab && originalBuiltinTabState ? () => {
                context.details.callbacks.replaceTab?.(context.details.tab.key, originalBuiltinTab,
                    { intent: detailsTabIntent(originalBuiltinTabState) });
                requestEdit();
            } : undefined} />
        );
        return office && host?.targetKind === 'session' && props.sessionId
            ? <OfficeFileActivity scope={scope} sessionId={props.sessionId} path={filePath} active={context.details.active}
                edition={binding ?? undefined}>{renderPage}</OfficeFileActivity>
            : renderPage();
    }, [binding, scope, filePath, fileRootPath, breadcrumbRoot, onOpenFolder, textContent, requestEdit, onRevealInFilesTree,
        originalBuiltinTab, originalBuiltinTabState, props.sessionId, props.workspaceRefId, host]);

    const selectCandidate = React.useCallback(async (
        candidateId: string,
        currentDetails: DetailsSurfaceRenderInputV1,
    ) => {
        if (candidateId === 'text') {
            if (originalBuiltinTab && originalBuiltinTabState) currentDetails.callbacks.replaceTab?.(currentDetails.tab.key, originalBuiltinTab,
                    { intent: detailsTabIntent(originalBuiltinTabState) });
            props.selectBuiltinViewer('text');
            return;
        }
        if (pathSelected) {
            const choice = findWorkspaceFileViewerChoice(choiceModel, candidateId);
            if (!host || !scope || !originalBuiltinTab || !originalBuiltinTabState || !choice) return;
            if (choice.kind === 'builtin') {
                currentDetails.callbacks.replaceTab?.(currentDetails.tab.key, originalBuiltinTab,
                    { intent: detailsTabIntent(originalBuiltinTabState) });
                props.selectBuiltinViewer('default');
            } else if (choice.kind === 'plugin') {
                if (!stageWorkspaceFilePluginViewer({ stage, host, binding: null, scope, filePath, selected: choice.candidate,
                    model: choiceModel, currentDetails, originalBuiltinTab, originalBuiltinTabState, canSelect: true,
                    selectCandidate, localizePluginText, renderFrame })) onPathViewerUnavailable();
            }
            return;
        }
        if (candidateId === 'builtin' && !hasViewerDemand) {
            props.selectBuiltinViewer('default');
            return;
        }
        if (!host || !scope || !binding || !originalBuiltinTab || !originalBuiltinTabState) return;
        const currentSettingsState = storage.getState();
        if (currentSettingsState.settingsVersion === null || !accountScope
            || !areAccountSettingsScopesEqual(currentSettingsState.settingsScope, accountScope)) return;
        const currentChoiceModel = resolveWorkspaceFileViewerChoiceModel({
            metadata: viewerMetadata,
            metadataSource,
            preferences: readWorkspaceFileViewerPreferences(
                currentSettingsState.settings.workspaceFileViewerPreferencesV1,
            ),
            availablePluginViewers: viewerCandidates,
            projection: host.projection,
        });
        const choice = findWorkspaceFileViewerChoice(currentChoiceModel, candidateId);
        if (!choice || choice.kind === 'unavailable' || choice.kind === 'text') return;
        const viewer = choice.kind === 'builtin'
            ? { kind: 'builtin' as const }
            : {
                kind: 'plugin' as const,
                pluginId: choice.candidate.identity.pluginId,
                contributionLocalId: choice.candidate.identity.localId,
            };
        try {
            const result = await executeFileViewerPreferenceAction('file.view.preference.set', {
                expectedSettingsVersion: currentSettingsState.settingsVersion,
                mutation: { kind: 'select', selector: currentChoiceModel.preferenceSelector, viewer },
            }, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: accountScope.serverId, expectedAccountId: accountScope.accountId,
            });
            if (!result.ok || !ScopeActionOutputSchemas['file.view.preference.set'].safeParse(result.result).success
                || !areAccountSettingsScopesEqual(storage.getState().settingsScope, accountScope)) return;
        } catch {
            return;
        }

        if (choice.kind === 'builtin') {
            currentDetails.callbacks.replaceTab?.(
                currentDetails.tab.key,
                originalBuiltinTab,
                { intent: detailsTabIntent(originalBuiltinTabState) },
            );
            props.selectBuiltinViewer('default');
            return;
        }
        props.selectBuiltinViewer('default');
        stageWorkspaceFilePluginViewer({
            stage,
            host,
            binding, scope, filePath,
            selected: choice.candidate,
            model: currentChoiceModel,
            currentDetails,
            originalBuiltinTab,
            originalBuiltinTabState,
            canSelect: true,
            selectCandidate,
            localizePluginText,
            renderFrame,
        });
    }, [
        accountScope,
        binding,
        choiceModel,
        filePath,
        host,
        renderFrame,
        localizePluginText,
        originalBuiltinTab,
        originalBuiltinTabState,
        stage,
        metadataSource,
        onPathViewerUnavailable,
        pathSelected,
        scope,
        viewerCandidates,
        viewerMetadata,
        hasViewerDemand,
        props.selectBuiltinViewer,
    ]);

    React.useEffect(() => {
        if (
            !host
            || (!pathSelected && !settingsReady)
            || props.builtinBodyRequired === true
            || (!pathSelected && !binding)
            || !scope
            || choiceModel.selected.kind !== 'plugin'
            || !originalBuiltinTab
            || !originalBuiltinTabState
        ) {
            return;
        }
        const staged = stageWorkspaceFilePluginViewer({
            stage,
            host,
            binding, scope, filePath,
            selected: choiceModel.selected.candidate,
            model: choiceModel,
            currentDetails: host.details,
            originalBuiltinTab,
            originalBuiltinTabState,
            canSelect: pathSelected || settingsReady,
            selectCandidate,
            localizePluginText,
            renderFrame,
        });
        if (pathSelected && !staged) onPathViewerUnavailable();
    }, [
        renderFrame,
        binding,
        choiceModel,
        filePath,
        host,
        localizePluginText,
        onPathViewerUnavailable,
        originalBuiltinTab,
        originalBuiltinTabState,
        props.builtinBodyRequired,
        pathSelected,
        scope,
        selectCandidate,
        settingsReady,
        stage,
    ]);

    const viewerChoice = host && choiceModel.selected.kind !== 'plugin' && choiceModel.choices.length > 1
        ? createWorkspaceFileViewerChoiceMenuModel({
            model: choiceModel,
            projection: host.projection,
            selectedPluginViewerId: null,
            // Default only writes the Account preference when a plugin viewer could own the file; otherwise it is the tab's.
            canSelect: settingsReady || !hasViewerDemand,
            selectCandidate,
            details: host.details,
            localizePluginText,
        }) : null;
    const viewerMenu = usePluginDetailsViewerChoiceMenu(viewerChoice);
    return props.renderHeader(viewerMenu);
}

type WorkspaceFileDetailsPersistedDraft = WorkspaceFileEditorDraft;

function FileDetailsUnavailableState({ testID }: Readonly<{ testID: string }>) {
    return <SurfaceStateCard
        testID={testID}
        kind="unavailable"
        title={t('common.unavailable')}
        reason={t('errors.daemonUnavailableBody')}
    />;
}

export function WorkspaceFileDetailsView(props: WorkspaceFileDetailsViewProps) {
    if (!props.scope) return <FileDetailsUnavailableState testID="file-details-scope-unavailable" />;
    const scope = props.scope;
    return props.review ? <ReviewFileComments serverId={scope.serverId} review={props.review}>
        {binding => <WorkspaceFileDetailsPage {...props} scope={scope} reviewCommentsBinding={binding} />}
    </ReviewFileComments> : <WorkspaceFileDetailsPage {...props} scope={scope} />;
}

const NO_REVIEW_COMMENT_DRAFTS: readonly ReviewCommentDraft[] = Object.freeze([]);

function WorkspaceFileDetailsPage(props: WorkspaceFileDetailsViewProps & Readonly<{ scope: WorkspaceScopeBase; reviewCommentsBinding?: FileReviewCommentsBinding }>) {
    const { theme } = useUnistyles();
    const mountedRef = useMountedRef();
    const presentation = props.presentation ?? 'screen';
    const checkoutReachability = useCheckoutReachability(props.scope);
    const constrainWidth = presentation === 'screen';
    const tabKey = workspaceFileDetailsTabKey(props.filePath, props.initialView?.rootPath, props.scopeId);
    const pane = useAppPaneScope(props.scopeId, React.useCallback((scopeState: PaneScopeState | null) => selectWorkspaceFilePaneFacts(scopeState, tabKey), [tabKey]));
    const paneFacts = pane.scopeState;
    const paneContext = React.useContext(AppPaneContext);
    const destinationFocused = useDestinationFocus();
    const getAskTargetContext = useAskSelectionTargetContext(React.useCallback(() => ({ openDetailsTab: pane.openDetailsTab }), [pane.openDetailsTab]));
    const editorAccountScope = useActiveServerAccountScope(props.scope?.serverId ?? null);
    const writeClipboard = useClipboardWrite(editorAccountScope);
    const patchDetailsTabState = pane.patchDetailsTabState;
    const filePath = props.filePath;
    const scope = props.scope;
    const evidenceOnly = props.evidenceOnly === true;
    const findSurfaceId = `file:${props.scopeId}:${filePath}`;
    const findRuntime = useFindSurfaceRuntime();
    const findFocusRoot = React.useRef<View | null>(null);

    const sessionId = (props.sessionIdForAugmentation ?? '').trim();
    const sessionAddress = normalizeSessionAddress(scope?.serverId, sessionId);
    const ownerMetadata = useSessionListPreferredMetadata(sessionAddress ?? sessionId);
    const project = useProjectForSession(sessionId, scope?.serverId);
    const sessionPath = resolveSessionWorkspacePath({
        sessionPath: typeof ownerMetadata?.path === 'string' ? ownerMetadata.path : null,
        projectPath: project?.key?.rootPath ?? (scope?.rootPath ?? null),
    });
    const [copyContentBusy, setCopyContentBusy] = React.useState(false);

    const { view: fileView, initialChanges, patchView: patchFileView } = useWorkspaceFileView(pane, tabKey, props.initialChanges);
    const embedded = props.embeddedActive !== undefined;
    const isActive = props.embeddedActive ?? props.openableContentViewer?.details.active
        ?? (presentation === 'screen' || (paneFacts?.detailsOpen === true && paneFacts.activeTabKey === tabKey));
    const machineReachable = !checkoutReachability.unreachable;
    const canAcquireFile = isActive && machineReachable;
    // Edit takes over the reader's open Find: the query, its options and the current match travel to the
    // editor's own Find once, as a launch seed, the same input a Find launch into Edit gives it.
    const editorSelectedRef = React.useRef(false);
    const [editorFindSeed, setEditorFindSeed] = React.useState<FileFindSeed | null>(null);
    const rememberFind = React.useCallback((find: FileViewerFindMemory) => {
        patchFileView({ findQuery: find.query, findOpen: find.open });
        if (!editorSelectedRef.current || !find.open || !find.query) return;
        setEditorFindSeed({ query: find.query, options: find.options ?? { matchCase: false, regex: false },
            target: { kind: 'file', path: filePath, ...(typeof find.line === 'number' ? { anchor: { kind: 'fileLine', startLine: find.line } } : {}) } });
    }, [filePath, patchFileView]);
    const rememberReadingLine = React.useCallback((scrollLine: number) => patchFileView({ scrollLine }), [patchFileView]);
    const readingMemory = React.useMemo(() => ({ identity: `${props.scopeId}:${tabKey}`, line: fileView.scrollLine, active: isActive, remember: rememberReadingLine }), [props.scopeId, tabKey, fileView.scrollLine, isActive, rememberReadingLine]);
    const persistedDraft = evidenceOnly ? null : readWorkspaceFileEditorDraft(paneFacts?.tabState, editorAccountScope?.accountId ?? null);
    const readPersistedDraft = React.useCallback(() => paneContext?.getSnapshot().getReadState().scopes[props.scopeId]?.details.tabState[tabKey],
        [paneContext, props.scopeId, tabKey]);
    // Mirrors the editor state (declared below, after the content it needs) for the loader's diff request.
    const [diffWhileEditing, setDiffWhileEditing] = React.useState(persistedDraft?.isEditingFile === true);
    const destination = useDestinationInstanceIdentity();
    const persistDraftPreview = destination && destination.tabId === readPaneScopeInstanceKey(props.scopeId)
        ? destination.navigation?.persistDraftPreview : undefined;
    const persistDraft = React.useCallback((draft: WorkspaceFileDetailsPersistedDraft | null, options?: Readonly<{ persist?: boolean }>) => {
        patchDetailsTabState(tabKey, draft ?? {
            accountId: null, isEditingFile: false, editorOriginalText: undefined,
            editorOriginalHash: undefined, editorText: undefined,
        }, options);
        // A browser reload needs the preview identity to find this pane's saved draft.
        if (draft && options?.persist !== false) persistDraftPreview?.();
    }, [patchDetailsTabState, persistDraftPreview, tabKey]);

    const deepLinkAnchor = props.deepLinkAnchor ?? null;
    const deepLinkKey = React.useMemo(() => {
        if (!deepLinkAnchor) return '';
        return buildWorkspaceFileReferenceAnchorKey({
            filePath,
            source: deepLinkAnchor.source,
            anchor: deepLinkAnchor.anchor,
        });
    }, [deepLinkAnchor, filePath]);

    const scmCommitStrategy = useSetting('scmCommitStrategy');
    const scmDefaultDiffModeByBackend = useSetting('scmDefaultDiffModeByBackend');
    const scmWriteFeatureEnabled = useFeatureEnabled('scm.writeOperations');
    const scmWriteEnabled = scmWriteFeatureEnabled && !evidenceOnly;
    const reviewCommentsEnabled = useFeatureEnabled('files.reviewComments');
    const fileEditorFeatureEnabled = useFeatureEnabled('files.editor');
    const showLineNumbers = useSetting('showLineNumbers');
    const wrapLinesInDiffs = useSetting('wrapLinesInDiffs');
    const filesEditorAutoSave = useSetting('filesEditorAutoSave');
    const filesEditorFormatOnSave = useSetting('filesEditorFormatOnSave');
    const filesEditorWebMonacoEnabled = useSetting('filesEditorWebMonacoEnabled');
    const filesEditorNativeCodeMirrorEnabled = useSetting('filesEditorNativeCodeMirrorEnabled');
    const filesImagePreviewMaxBytes = FILE_PREVIEW_MAX_BYTES;

    const scrollFades = useScrollEdgeFades({
        enabledEdges: { top: true, bottom: true },
        overflowThreshold: 1,
        edgeThreshold: 1,
    });

    // This file's own change row and the checkout's facts; never the whole changed-file list (QA-BREADTH B3).
    const { snapshot: scmSnapshot, fetchedAt: scmFetchedAt, entry: fileEntry, entryKnown: fileEntryKnown, loadNextChangedPath } =
        useWorkspaceScmFileSnapshot(scope, filePath, isActive && !evidenceOnly, machineReachable);
    const commitSelectionPaths = useWorkspaceScmCommitSelectionPaths(scope);
    const commitSelectionPatches = useWorkspaceScmCommitSelectionPatches(scope);
    const inFlightScmOperation = useWorkspaceScmInFlightOperation(scope);
    const hasConflicts = scmSnapshot?.hasConflicts === true;
    // The Review list's order, so a reviewed file's Next file is the one the list shows after it.
    const changedPaths = React.useMemo(() => scmSnapshot ? selectScmChangedPaths(scmSnapshot) : undefined, [scmSnapshot]);
    const snapshotSignature = React.useMemo(() => scmSnapshot
        ? buildScmFileDiffSnapshotSignature({ ...scmSnapshot, fetchedAt: scmFetchedAt ?? scmSnapshot.fetchedAt }, fileEntry)
        : null, [scmSnapshot, scmFetchedAt, fileEntry]);

    const initialViewKey = JSON.stringify([filePath, props.initialView?.view, props.initialView?.viewer, props.initialView?.blame, props.deepLinkAnchor]);
    const launchViewPending = React.useRef(true);
    const appliedInitialView = React.useRef({ key: initialViewKey, view: false, blame: false, blameRequest: props.initialView?.blameRequest });
    const builtinViewer = fileView.viewer ?? props.initialView?.viewer;
    // A restored editor first flushes through the mounted Action owner; other launches choose their first body here.
    const launchView = launchViewPending.current && persistedDraft?.isEditingFile !== true ? props.initialView?.view : undefined;
    const launchModes = launchView ? resolveFilePageHeaderModel({
        kind: resolveFileViewerKind({ path: filePath }).kind,
        hasRenderableDiff: fileEntry !== null, deleted: fileEntry?.kind === 'deleted',
        hasText: false, writeSupported: false,
    }).modes : null;
    const launchDisplayMode = launchView === 'changes' ? 'diff'
        : launchModes?.find(mode => mode.displayMode === 'file')?.displayMode ?? launchModes?.[0]?.displayMode ?? null;
    const requestedDisplayMode = launchDisplayMode ?? fileView.mode ?? null;
    const [displayMode, setDisplayMode] = React.useState<FileDisplayMode>(() => evidenceOnly ? 'diff' : resolveFileDetailsDisplayMode({
        requestedMode: requestedDisplayMode,
        persistedEditing: persistedDraft?.isEditingFile === true,
        deepLinkSource: deepLinkAnchor?.source ?? null,
        hasRenderableDiff: false,
        hasFileContent: false,
        previewAvailable: false,
        knownChanged: fileEntry !== null,
        previewKind: hasRenderedTextPreview(resolveFileViewerKind({ path: filePath }).kind),
    }));
    const selectBuiltinViewer = React.useCallback((viewer: 'default' | 'text') => {
        patchFileView({ viewer, mode: 'file' });
        setDisplayMode('file');
    }, [patchFileView]);
    const openAsText = React.useCallback(() => selectBuiltinViewer('text'), [selectBuiltinViewer]);
    const [diffMode, setDiffMode] = useFileDetailsDiffMode({
        fileKey: `${scope?.serverId}:${scope?.machineId}:${scope?.rootPath}:${filePath}`,
        snapshot: scmSnapshot,
        backendOverrides: scmDefaultDiffModeByBackend as Record<string, ScmDiffArea> | undefined,
        hasIncludedDelta: fileEntry?.hasIncludedDelta === true,
        hasPendingDelta: fileEntry?.hasPendingDelta === true,
    });
    const [selectedLineKeys, setSelectedLineKeys] = React.useState<Set<string>>(new Set());
    const [commitSelectionModeActive, setCommitSelectionModeActive] = React.useState(false);
    const [rangeSelectionActive, setRangeSelectionActive] = React.useState(false);
    // Touch reading: the rows a long-press and taps select feed the same Ask controls the web DOM selection does.
    const nativeLineRange = useNativeLineRangeSelection();
    const lineRangeAsk = Platform.OS === 'web' ? undefined : nativeLineRange;
    const [reviewCommentModeActive, setReviewCommentModeActive] = React.useState(false);
    const [jumpToAnchor, setJumpToAnchor] = React.useState<ReviewCommentAnchor | null>(deepLinkAnchor?.anchor ?? null);
    const [highlightJumpToAnchor, setHighlightJumpToAnchor] = React.useState(deepLinkAnchor !== null);

    const hasIncludedDelta = fileEntry?.hasIncludedDelta === true;
    const hasPendingDelta = fileEntry?.hasPendingDelta === true;
    const includeExcludeEnabled = allowsLiveStaging({
        strategy: scmCommitStrategy,
        snapshot: scmSnapshot,
    });
    const virtualSelectionEnabled = isAtomicCommitStrategy(scmCommitStrategy)
        && scmSnapshot?.capabilities?.writeCommitPathSelection === true;
    const virtualLineSelectionEnabled = isAtomicCommitStrategy(scmCommitStrategy)
        && scmSnapshot?.capabilities?.writeCommitLineSelection === true;
    const isSelectedForCommit = commitSelectionPaths.includes(filePath)
        || commitSelectionPatches.some((p) => p.path === filePath);
    const appliedSelectedLineKeys = React.useMemo(() => {
        const keys = new Set<string>();
        for (const patchSelection of commitSelectionPatches) {
            if (patchSelection.path !== filePath) continue;
            for (const key of extractSelectedDiffLineKeysFromPatch(patchSelection.patch)) {
                keys.add(key);
            }
        }
        return keys;
    }, [commitSelectionPatches, filePath]);
    const lineSelectionFingerprint = React.useMemo(
        () => buildFileLineSelectionFingerprint(fileEntry),
        [fileEntry]
    );
    const viewerHost = props.openableContentViewer;
    const formFactor = resolvePluginUiRuntimeFormFactor({ deviceType: useDeviceType() });
    const projectedViewers = React.useMemo(() => isActive && viewerHost?.projection
        ? resolveWorkspaceFileViewerCandidates({
            projection: viewerHost.projection, platform: viewerHost.platform, targetKind: viewerHost.targetKind, formFactor,
        })
        : EMPTY_WORKSPACE_FILE_VIEWER_CANDIDATES,
    [formFactor, isActive, viewerHost?.platform, viewerHost?.projection, viewerHost?.targetKind]);
    const databaseViewer = React.useMemo(() => {
        const { extension } = deriveWorkspaceFileOpenableContentKind(filePath);
        return projectedViewers.find(candidate => candidate.entry.identity.pluginId === DATABASE_PLUGIN_ID_V1
            && isWorkspaceFileViewerExtensionDefault(candidate, extension));
    }, [filePath, projectedViewers]);
    const viewerServerId = viewerHost?.scopedLaunchFacts.serverId;
    const viewerSessionId = viewerHost?.targetKind === 'session' ? props.sessionIdForAugmentation : undefined;
    const viewerProject = usePluginSurfaceProjectContext({ serverId: viewerServerId, sessionId: viewerSessionId,
        projectRefId: viewerHost?.targetKind === 'project' ? props.workspaceRefId : null,
        projectContext: viewerHost?.projectContext, enabled: databaseViewer !== undefined })?.target;
    const checkout = viewerProject?.checkout;
    const viewerInstallationId = usePluginSurfaceInstallationId(checkout?.serverId ?? viewerServerId,
        databaseViewer ? checkout?.machineId ?? viewerHost?.scopedLaunchFacts.machineId : null);
    const viewerKind = viewerHost?.targetKind ?? null;
    const viewerCandidates = React.useMemo(() => {
        if (!databaseViewer) return projectedViewers;
        const resolution = resolvePluginSurfaceTarget({ targetKind: viewerKind, sessionId: viewerSessionId,
            project: viewerProject, installationId: viewerInstallationId });
        const canMount = resolution.resolved && readMountedDatabaseWorkbenchOpenableTarget({
            pluginId: DATABASE_PLUGIN_ID_V1, target: resolution.target, account: editorAccountScope ?? undefined,
            file: { target: workspaceFileSystemTargetFromScope(scope), path: filePath },
            requiresManagedTarget: props.requiresManagedTarget,
        });
        return canMount ? projectedViewers : projectedViewers.filter(candidate => candidate !== databaseViewer);
    }, [databaseViewer, editorAccountScope, filePath, projectedViewers, props.requiresManagedTarget, scope, viewerInstallationId, viewerKind, viewerProject, viewerSessionId]);
    const [unavailablePathViewer, setUnavailablePathViewer] = React.useState<string | null>(null);
    const onPathViewerUnavailable = React.useCallback(() => setUnavailablePathViewer(filePath), [filePath]);
    const requestedView = props.initialView?.view;
    const canOpenPathViewer = scope !== null && !evidenceOnly && unavailablePathViewer !== filePath
        && builtinViewer !== 'text' && !persistedDraft?.isEditingFile && fileView.startEditing !== true
        && requestedView !== 'changes' && requestedView !== 'edit' && fileView.mode !== 'diff' && fileView.mode !== 'edit';
    const pathMatches = React.useMemo(() => canOpenPathViewer && viewerCandidates.length > 0
        ? resolveWorkspaceFilePathViewerMatches(viewerCandidates, {
            ...deriveWorkspaceFileOpenableContentKind(filePath, undefined, fileEntry?.stats.isBinary),
            relativePath: filePath.replaceAll('\\', '/'),
        })
        : EMPTY_WORKSPACE_FILE_VIEWER_MATCHES,
    [canOpenPathViewer, fileEntry?.stats.isBinary, filePath, viewerCandidates]);
    const readForEdit = fileView.mode === 'edit' && !evidenceOnly;
    const clearPreviewSlice = React.useCallback(() => patchFileView({ previewSlice: undefined }), [patchFileView]);
    const { fileContent, diffContent, isLoading, isDiffLoading, error, fileWriteSupported, setFileWriteSupported, staleSince, lastOwnWriteHash, tooLarge, refreshAll, readFileForSave, publishSavedFile } = useWorkspaceFileDetailsLoading({
        scope, filePath, diffMode,
        accountId: editorAccountScope?.accountId ?? null,
        fileEntryKind: fileEntry?.kind ?? null,
        filePreviousPath: fileEntry?.previousPath,
        isBinaryContent: fileEntry?.stats.isBinary,
        fileHasIncludedDelta: fileEntry?.hasIncludedDelta,
        previewSlice: fileView.previewSlice,
        onCompletePreview: clearPreviewSlice,
        readForEdit,
        readAsText: builtinViewer === 'text',
        maxImagePreviewBytes: typeof filesImagePreviewMaxBytes === 'number' ? filesImagePreviewMaxBytes : null,
        // The shared data owner also acquires current after-text for Changes' document holder.
        // Editing a changed file reads the diff for its gutter marks (P4-R9).
        includeDiff: (displayMode === 'diff' && (scmSnapshot == null || fileEntry != null)) || (diffWhileEditing && fileEntry != null),
        includeFile: displayMode !== 'diff',
        snapshotSignature,
        isActive: canAcquireFile && !evidenceOnly && (builtinViewer !== undefined || pathMatches.length === 0),
        refreshFingerprint: `${lineSelectionFingerprint ?? 'none'}:${scmFetchedAt ?? 'none'}`,
    });
    const canLoadEditableText = builtinViewer !== 'text' && fileEntry?.stats.isBinary !== true
        && fileContent?.isBinary !== true && Boolean(tooLarge || fileContent?.partial);
    const recentActivation = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!isActive || embedded) { recentActivation.current = null; return; }
        if (!scope || !editorAccountScope || isLoading || isDiffLoading || error || (!fileContent && diffContent === null)) return;
        const workspaceKey = tryBuildWorkspaceCacheKey(scope);
        if (!workspaceKey) return;
        const activation = JSON.stringify([recentWorkspaceFilesKey(editorAccountScope, workspaceKey), filePath]);
        if (recentActivation.current === activation) return;
        recentActivation.current = activation;
        recordWorkspaceFileOpen(editorAccountScope, workspaceKey, filePath);
    }, [diffContent, editorAccountScope, embedded, error, fileContent, filePath, isActive, isDiffLoading, isLoading, scope]);
    const copyFileContent = React.useCallback(async () => {
        if (!fileContent || fileContent.isBinary || copyContentBusy) return;
        setCopyContentBusy(true);
        try {
            const copied = await writeClipboard(fileContent.content);
            if (!copied && mountedRef.current) Modal.alert(t('common.error'), t('items.failedToCopyToClipboard'));
        } finally {
            if (mountedRef.current) setCopyContentBusy(false);
        }
    }, [copyContentBusy, fileContent, mountedRef, writeClipboard]);
    const lineSelectionEnabled = !fileContent?.partial && canUseLineSelection({
        scmWriteEnabled,
        includeExcludeEnabled,
        virtualLineSelectionEnabled,
        hasConflicts,
        isBinary: fileEntry?.stats.isBinary === true,
        diffMode,
        diffContent,
    });
    const lineSelectionCanStart = !fileContent?.partial && canStartLineSelection({
        scmWriteEnabled,
        includeExcludeEnabled,
        virtualLineSelectionEnabled,
        hasConflicts,
        isBinary: fileEntry?.stats.isBinary === true,
        hasPendingDelta,
        hasIncludedDelta,
        diffContent,
    });
    const effectiveLineSelectionEnabled = lineSelectionEnabled && commitSelectionModeActive;
    const displayedSelectedLineKeys = commitSelectionModeActive ? selectedLineKeys : appliedSelectedLineKeys;

    const previousSelectionDiff = React.useRef<{
        mode: typeof diffMode;
        content: typeof diffContent;
        fingerprint: typeof lineSelectionFingerprint;
    } | null>(null);
    React.useEffect(() => {
        const previous = previousSelectionDiff.current;
        previousSelectionDiff.current = { mode: diffMode, content: diffContent, fingerprint: lineSelectionFingerprint };
        if (previous === null || (
            previous.mode === diffMode && previous.fingerprint === lineSelectionFingerprint
            && (previous.content === null || previous.content === diffContent)
        )) return;
        setSelectedLineKeys(new Set());
        setCommitSelectionModeActive(false);
        setRangeSelectionActive(false);
        setReviewCommentModeActive(false);
    }, [diffContent, diffMode, lineSelectionFingerprint]);

    React.useEffect(() => {
        if (!lineSelectionCanStart && !(isDiffLoading && diffContent === null)) {
            setSelectedLineKeys(new Set());
            setCommitSelectionModeActive(false);
            setRangeSelectionActive(false);
            setReviewCommentModeActive(false);
        }
    }, [diffContent, isDiffLoading, lineSelectionCanStart]);

    const language = getFileLanguageFromPath(filePath);
    // Binary bytes under a text-looking name (`firmware.bin`) are a binary file, not a "Text file" (FV2b).
    const fileViewer = resolveFileViewerKind({ path: filePath, mimeType: fileContent?.binaryMime,
        isBinaryContent: fileEntry?.stats.isBinary === true || fileContent?.isBinary === true });
    // Markdown, SVG and HTML open in Preview (P3 §5 modes; PROGRAM D-F1: an SVG renders as an image), Source one tap away.
    const previewKind = hasRenderedTextPreview(fileViewer.kind);
    const previewAvailable = fileContent?.isBinary !== true && previewKind && typeof fileContent?.content === 'string';
    const hasRenderableDiff = React.useMemo(
        () => resolveFileDetailsRenderableDiff({ diffContent }),
        [diffContent],
    );

    React.useEffect(() => {
        if (!deepLinkAnchor) {
            setJumpToAnchor(null);
            setHighlightJumpToAnchor(false);
            return;
        }

        // The landed line keeps the current-line band until the reader takes over (the code view ends it on
        // a press or when the line scrolls away); the renderer lands it once its target row is measured.
        setJumpToAnchor(deepLinkAnchor.anchor);
        setHighlightJumpToAnchor(true);
    }, [deepLinkKey]);

    const sessionStageActions = useFileScmStageActions({
        sessionId,
        serverId: sessionAddress?.serverId,
        sessionPath,
        filePath,
        scmSnapshot,
        scmWriteEnabled,
        scmCommitStrategy,
        diffMode,
        diffContent,
        lineSelectionEnabled: effectiveLineSelectionEnabled,
        includeExcludeEnabled,
        selectedLineKeys,
        refreshAll,
        setSelectedLineKeys,
    });

    const workspaceStageActions = useWorkspaceFileScmStageActions({
        scope,
        filePath,
        scmSnapshot,
        scmWriteEnabled,
        scmCommitStrategy,
        diffMode,
        diffContent,
        lineSelectionEnabled: effectiveLineSelectionEnabled,
        includeExcludeEnabled,
        selectedLineKeys,
        refreshAll,
        setSelectedLineKeys,
    });

    const { isApplyingStage, handleStage, applySelectedLines } = sessionId ? sessionStageActions : workspaceStageActions;
    const applySelectedLinesRef = React.useRef(applySelectedLines);
    applySelectedLinesRef.current = applySelectedLines;

    const toggleSelectedLine = React.useCallback((key: string) => {
        if (!effectiveLineSelectionEnabled) return;
        setRangeSelectionActive(false);
        setSelectedLineKeys((previous) => {
            const next = new Set(previous);
            if (next.has(key)) {
                next.delete(key);
            } else {
                next.add(key);
            }
            return next;
        });
    }, [effectiveLineSelectionEnabled]);

    const fileName = filePath.split('/').pop() || filePath;
    const filePathDir = filePath.split('/').slice(0, -1).join('/');
    const syntaxHighlighting = useCodeLinesSyntaxHighlighting(filePath);
    const reviewCommentDrafts = useWorkspaceReviewCommentsDrafts(props.reviewCommentsBinding ? null : scope);
    const reviewDraftHandlers = useWorkspaceReviewCommentDraftHandlers(props.reviewCommentsBinding ? null : scope);

    // The writing agent's name for the editor's conflict and Undo copy; "the version on disk" when unknown.
    const editorAttribution = useFilePageAttribution({ address: sessionAddress, filePath, workspaceRoot: scope?.rootPath ?? null, active: isActive,
        content: fileContent?.isBinary ? null : fileContent?.content });
    const approval = useActionApprovalContinuation({
        scopeKey: JSON.stringify([scope?.serverId, editorAccountScope?.accountId, props.scopeId, filePath]),
        serverId: scope?.serverId ?? '', onExecuted: refreshAll,
    });
    const stopEditing = React.useCallback(() => {
        if (fileView.mode === 'edit') patchFileView({ mode: 'file' });
    }, [fileView.mode, patchFileView]);
    const editorState = useWorkspaceFileEditorState({
        scope: scope ?? { serverId: 'unknown', machineId: 'unknown', rootPath: '/' },
        accountId: editorAccountScope?.accountId ?? null, filePath, displayMode, active: isActive && destinationFocused && !evidenceOnly,
        fileText: fileContent?.isBinary || fileContent?.partial ? null : (fileContent?.content ?? null),
        fileHash: fileContent?.isBinary || fileContent?.partial ? null : (fileContent?.contentHash ?? null),
        encoding: fileContent?.encoding, unreachable: checkoutReachability.unreachable,
        fileWriteSupported: fileWriteSupported || canLoadEditableText, setFileWriteSupported,
        fileEditorFeatureEnabled: fileEditorFeatureEnabled === true && !evidenceOnly,
        filesEditorWebMonacoEnabled: filesEditorWebMonacoEnabled === true,
        filesEditorNativeCodeMirrorEnabled: filesEditorNativeCodeMirrorEnabled === true,
        filesEditorAutoSave: filesEditorAutoSave === true,
        filesEditorFormatOnSave,
        filesEditorChangeDebounceMs: DEFAULT_CODE_EDITOR_CHANGE_DEBOUNCE_MS,
        mountedRef, refreshAll, readFileForSave, publishSavedFile, persistedDraft, persistDraft,
        readPersistedDraft: !evidenceOnly && paneContext ? readPersistedDraft : undefined,
        initialEditing: !evidenceOnly && fileView.mode === 'edit', onStopEditing: stopEditing,
        panePersistenceFailed: pane.persistenceFailed, agentName: editorAttribution.agentName,
        requestApproval: approval.requestApproval,
    });
    const approvalRouter = useRouter();
    // An explicit Ask on Save is reviewed over the editor, never by leaving the Session.
    const editorApprovalReview = useInPlaceApprovalReview({ approvalId: approval.approvalId,
        approvalPending: approval.approvalPending, serverId: scope?.serverId ?? null });
    const openEditorApproval = approval.approvalPending && approval.approvalId ? editorApprovalReview.reopen : null;
    const { editorSurfaceEnabled, isEditingFile, editorResetKey, editorSeedText, editorHandleRef,
        onEditorChange, editorDirty, saveFileEdits, cancelEditingFile, startEditingFile,
        liveValue, initialLine, onEditorReady } = editorState;
    const isEditorSelected = isEditingFile && (fileView.mode === 'edit' || fileView.mode === undefined);
    editorSelectedRef.current = isEditorSelected;
    // A launch seed addressed to this page wins; otherwise the editor takes the reader's Find it replaced.
    const editorSeed = props.findSeed ?? (isEditorSelected ? editorFindSeed : null);
    const consumeEditorSeed = React.useCallback(() => {
        if (props.findSeed) props.onFindSeedConsumed?.();
        else setEditorFindSeed(null);
    }, [props.findSeed, props.onFindSeedConsumed]);
    React.useEffect(() => { if (!isEditorSelected) setEditorFindSeed(null); }, [isEditorSelected]);
    const applyDisplayMode = React.useCallback(async (mode: FileDisplayMode) => {
        if (isEditingFile) {
            if (!await editorState.flushEditor()) return false;
            if (!mountedRef.current || !editorState.readSnapshot().isEditingFile) return false;
        }
        patchFileView({ mode });
        setDisplayMode(mode);
        return true;
    }, [editorState.flushEditor, editorState.readSnapshot, isEditingFile, mountedRef, patchFileView]);
    React.useEffect(() => { setDiffWhileEditing(isEditingFile); }, [isEditingFile]);
    // Ask reads the mounted editor's selection; the handle exists once the engine reports ready.
    const [readyEditorHandle, setReadyEditorHandle] = React.useState<typeof editorHandleRef.current>(null);
    const bindCodeIntelligenceEditor = React.useRef<() => void>(() => undefined);
    const onCodeEditorReady = React.useCallback(() => {
        onEditorReady();
        setReadyEditorHandle(editorHandleRef.current);
        bindCodeIntelligenceEditor.current();
    }, [editorHandleRef, onEditorReady]);
    // The selection toolbar's Comment in Edit: the page's inline composer under the selected lines.
    const editorComment = useFileEditorInlineComment({ enabled: reviewCommentsEnabled === true && isEditingFile, scope: scope ?? null,
        filePath, handle: readyEditorHandle, savedText: fileContent?.isBinary ? undefined : fileContent?.content,
        onError: reviewDraftHandlers.onReviewCommentError });
    // View → Edit swaps in one frame once the engine reports ready (P4 §3.5): until then the editor mounts unseen beneath
    // the read view, so a cold engine load never shows a half-made editor. A remounted engine reports ready again.
    const rawEditorMounted = displayMode === 'file' && isEditorSelected;
    useFileEditorNavigationAnchor({ filePath, anchorKey: deepLinkKey, anchor: deepLinkAnchor?.anchor ?? null,
        source: deepLinkAnchor?.source ?? null, active: isActive && destinationFocused, editing: rawEditorMounted,
        enteringEdit: props.initialView?.view === 'edit', editor: readyEditorHandle });
    React.useEffect(() => { if (!rawEditorMounted) setReadyEditorHandle(null); }, [rawEditorMounted]);
    // Markdown keeps its own mount: its Rich surface never reports a code-engine ready, so it is never held unseen.
    // A restored draft can paint and accept edits through the editor's fallback while its engine starts.
    const codeEditorWarming = rawEditorMounted && !persistedDraft && fileViewer.kind !== 'markdown' && readyEditorHandle === null;
    // Raw Markdown shares the code editor's ready handle; switching to Rich replaces that engine, so the page lets go of it
    // (and its language binding) until Raw reports ready again. The handle is only ever the raw engine's, and the field
    // reports the same engine again while it re-publishes, so only a handle the editor ref no longer holds is dropped.
    const readyEditorHandleRef = React.useRef(readyEditorHandle);
    readyEditorHandleRef.current = readyEditorHandle;
    const onRawMarkdownHandleChange = React.useCallback(() => {
        const ready = readyEditorHandleRef.current;
        if (ready === null || ready === editorHandleRef.current) return;
        setReadyEditorHandle(null);
        bindCodeIntelligenceEditor.current();
    }, [editorHandleRef]);
    const codeGeometryText = fileContent?.isBinary ? editorSeedText : fileContent?.content ?? editorSeedText;
    const codeGeometry = React.useMemo(() => resolveFileCodeGeometry({ text: codeGeometryText, reviewCommentsEnabled, reviewCommentModeActive }), [codeGeometryText, reviewCommentsEnabled, reviewCommentModeActive]);
    // The tab strip shows this tab's unsaved dot; the editor state is the only owner of that fact.
    const detailsTabChrome = useDetailsTabChrome();
    React.useEffect(() => {
        detailsTabChrome.setUnsaved(editorDirty);
    }, [detailsTabChrome, editorDirty]);
    React.useEffect(() => () => detailsTabChrome.setUnsaved(false), [detailsTabChrome]);
    const openableContentViewerEligible = isWorkspaceFileOpenableContentViewerEligible({
        isEditingFile,
        hasPersistedEditingDraft: persistedDraft?.isEditingFile === true,
    });

    const isMarkdownFile = fileViewer.kind === 'markdown';

    React.useEffect(() => {
        // Remember the launch body before content arrives; Edit still waits for its editor input below.
        if (launchViewPending.current) {
            launchViewPending.current = false;
            if (!evidenceOnly && launchDisplayMode) {
                patchFileView({ mode: launchDisplayMode });
                if (launchView !== 'edit') appliedInitialView.current.view = true;
            }
        }
        setDisplayMode(evidenceOnly ? 'diff' : resolveFileDetailsDisplayMode({
            requestedMode: requestedDisplayMode,
            persistedEditing: isEditingFile || persistedDraft?.isEditingFile === true,
            deepLinkSource: deepLinkAnchor?.source ?? null,
            hasRenderableDiff,
            hasFileContent: Boolean(fileContent),
            previewAvailable,
            knownChanged: fileEntry !== null,
            previewKind,
        }));
    }, [evidenceOnly, launchDisplayMode, launchView, patchFileView, requestedDisplayMode, deepLinkAnchor?.source, fileContent, hasRenderableDiff, isEditingFile, previewAvailable, persistedDraft?.isEditingFile, fileEntry, previewKind]);

    const readBodyRef = React.useRef<View | null>(null);
    const changesBodyRef = React.useRef<View | null>(null);
    // Edit opens where the person is (P4-R10): from View on the same top row with the caret on the selection,
    // from Changes at the change in focus. Press events and menu entries pass no position.
    const changesEditLineRef = React.useRef<number | null>(null);
    const handleStartEditingFile = React.useCallback((at?: WorkspaceFileEditStart) => {
        const requested = typeof at?.line === 'number' ? at : undefined;
        const reading = requested ?? (displayMode === 'file' ? readCodeViewReadingLine(readBodyRef.current) ?? undefined
            : displayMode === 'diff' && changesEditLineRef.current !== null ? { line: changesEditLineRef.current } : undefined);
        patchFileView({ mode: 'edit' }); setDisplayMode('file');
        props.onStartEditingFile?.(); startEditingFile(reading);
    }, [displayMode, patchFileView, props.onStartEditingFile, startEditingFile]);
    // Edit from a plugin viewer's header lands here with a one-shot request: open the built-in editor once the
    // text is held (the request is cleared first, so a reload never re-enters editing by itself).
    const requestEditFromViewer = React.useCallback(() => patchFileView({ startEditing: true }), [patchFileView]);
    const editRequested = fileView.startEditing === true;
    React.useEffect(() => {
        if (!editRequested || (fileContent?.isBinary !== false && !canLoadEditableText)) return;
        patchFileView({ startEditing: undefined });
        handleStartEditingFile();
    }, [editRequested, fileContent, canLoadEditableText, handleStartEditingFile, patchFileView]);
    // Changes is offered from the moment the tree / SCM knows the file changed (its diff may still be on the way,
    // so the segment never appears late), and for changed images whose Changes is the visual compare (P5 U8).
    const changesOffered = initialChanges !== undefined || hasRenderableDiff || (fileEntry !== null
        && (diffContent === null || fileViewer.kind === 'image' || fileViewer.kind === 'svg'));
    const headerModelKind = fileViewer.kind;
    const headerModelDeleted = fileEntry?.kind === 'deleted';
    const headerModelPartial = Boolean(fileContent?.partial);
    // Changes opened first holds only the text diff; the file is text all the same, so Edit is offered there
    // and opens at the change in focus once the file's text arrives (P4-R10).
    const headerModelHasText = (fileContent?.isBinary === false && typeof fileContent.content === 'string') || persistedDraft?.isEditingFile === true
        || (typeof diffContent === 'string' && diffContent.length > 0 && fileEntry?.stats.isBinary !== true && fileContent?.isBinary !== true);
    const headerModelWriteSupported = fileWriteSupported || persistedDraft?.isEditingFile === true;
    // The model is a function of these facts alone; its modes feed the header and the view commands, which keep
    // one identity while the facts hold, so a render that changes none of them redraws neither.
    const headerModel = React.useMemo(() => {
        const model = resolveFilePageHeaderModel({
            kind: headerModelKind,
            hasRenderableDiff: changesOffered, deleted: headerModelDeleted,
            partial: headerModelPartial,
            hasText: headerModelHasText,
            writeSupported: headerModelWriteSupported,
            editorAvailable: editorSurfaceEnabled,
            canLoadEditableText,
        });
        return evidenceOnly ? { ...model, modes: model.modes.filter(mode => mode.id === 'changes') } : model;
    }, [evidenceOnly, headerModelKind, changesOffered, headerModelDeleted, headerModelPartial, headerModelHasText, headerModelWriteSupported, editorSurfaceEnabled, canLoadEditableText]);
    const fileViewActionOwner = React.useRef<FileViewActionOwner | null>(null);
    const presentedDetailsFilePath = paneFacts?.presentedFilePath ?? null;
    const isDetailsFileSurface = props.openableContentViewer !== undefined || presentation === 'panel';
    // Main Code and Details can hold the same path independently; closing one
    // must leave the other surface's existing registration in place.
    const fileViewSurface = isDetailsFileSurface ? 'details' : 'screen';
    React.useEffect(() => registerFileViewActionOwner(JSON.stringify([props.scopeId, tabKey, fileViewSurface]), () => fileViewActionOwner.current!), [props.scopeId, tabKey, fileViewSurface]);
    const { onDisplayMode, onChangesScopeChange, toggleBlame, set: requestFileView } = useFileViewCommands({
        scope: editorAccountScope, owner: fileViewActionOwner, modes: headerModel.modes,
    });
    const requestStartEditingFile = React.useCallback(() => requestFileView({ mode: 'edit' }), [requestFileView]);
    const editorHeader = useWorkspaceFileEditorCommands({
        editor: editorState, tabKey, onStart: requestStartEditingFile, unreachable: checkoutReachability.unreachable,
        file: scope ? { scope, path: filePath } : undefined,
        serverId: scope?.serverId ?? null, accountId: editorAccountScope?.accountId ?? null,
        focused: isActive && isEditorSelected && (presentation === 'screen' || paneFacts?.focusedGroupActiveTabKey === tabKey),
    });
    const surfaceSize = useSurfaceStateSize();
    const editorAccessory = React.useMemo(() => (Platform.OS !== 'web' || surfaceSize === 'phone') ? {
        save: {
            visible: editorHeader.status !== 'conflict',
            enabled: editorHeader.status === 'dirty' || editorHeader.status === 'saving',
            busy: editorHeader.status === 'saving',
            tone: editorHeader.refusal ? 'default' as const : 'primary' as const,
            onPress: editorHeader.onSave,
        },
    } : null, [editorHeader.status, editorHeader.refusal, editorHeader.onSave, surfaceSize]);

    // Later navigation, initial Edit and blame apply through the mounted page owner.
    React.useEffect(() => {
        const requested = props.initialView;
        // Changes reads its selected comparison, which does not require current working-tree text.
        if (!isActive || (requested?.view !== 'changes' && !fileContent && !hasRenderableDiff && persistedDraft?.isEditingFile !== true)) return;
        const owner = fileViewActionOwner.current;
        if (appliedInitialView.current.key !== initialViewKey) {
            appliedInitialView.current = { key: initialViewKey, view: false, blame: false, blameRequest: requested?.blameRequest };
        } else if (appliedInitialView.current.blameRequest !== requested?.blameRequest) {
            // An explicit reopen can request the same blame setting after the person changed the tab's view.
            appliedInitialView.current.blameRequest = requested?.blameRequest;
            appliedInitialView.current.blame = false;
        }
        if (!owner || (!requested?.view && requested?.blame === undefined)) return;
        // References name file coordinates; Markdown/SVG therefore open their Source mode.
        const mode = requested.view === 'view' && !owner.availableModes.includes('view')
            ? headerModel.modes.find(option => option.displayMode === 'file')?.id ?? headerModel.modes[0]?.id : requested.view;
        let current = true;
        void (async () => {
            try {
                if (!appliedInitialView.current.view && mode && owner.availableModes.includes(mode)) {
                    // Remember an explicit Changes launch even when it matches the temporary default;
                    // a later live-text response must not switch that comparison back to View.
                    const applied = (mode !== 'changes' && owner.mode === mode) || await owner.set({ mode });
                    if (!current) return;
                    appliedInitialView.current.view = applied;
                }
                if (!appliedInitialView.current.blame && requested.blame !== undefined && (owner.blameAvailable || requested.blame === false)) {
                    const applied = owner.blame === requested.blame || await owner.set({ blame: requested.blame });
                    if (current) appliedInitialView.current.blame = applied;
                }
            } catch (error) {
                if (current) Modal.alert(t('common.error'), error instanceof Error ? error.message : t('errors.operationFailed'));
            }
        })();
        return () => { current = false; };
    }, [initialViewKey, props.initialView?.blameRequest, isActive, fileContent, hasRenderableDiff, persistedDraft?.isEditingFile,
        headerModel.editUnavailableReason, scmSnapshot?.capabilities?.readBlame]);

    const onStageFile = useEventCallback(() => {
        void handleStage(true);
    });

    const onUnstageFile = useEventCallback(() => {
        void handleStage(false);
    });

    const onApplySelectedLines = React.useCallback(async () => {
        setRangeSelectionActive(false);
        const applied = await applySelectedLinesRef.current();
        if (applied === true) {
            setCommitSelectionModeActive(false);
        }
    }, []);

    const onClearSelection = React.useCallback(() => {
        setSelectedLineKeys(new Set());
        setCommitSelectionModeActive(false);
        setRangeSelectionActive(false);
    }, []);

    const onStartLineSelection = React.useCallback(() => {
        if (!lineSelectionCanStart) return;
        setReviewCommentModeActive(false);
        patchFileView({ mode: 'diff' });
        setDisplayMode('diff');
        if (!lineSelectionEnabled) {
            const side = hasPendingDelta ? 'pending' : 'included';
            // The chosen side's first diff takes over this selection as soon as it loads.
            previousSelectionDiff.current = { mode: side, content: null, fingerprint: lineSelectionFingerprint };
            setDiffMode(side);
        }
        setSelectedLineKeys(new Set(appliedSelectedLineKeys));
        setCommitSelectionModeActive(true);
        setRangeSelectionActive(false);
    }, [appliedSelectedLineKeys, hasPendingDelta, lineSelectionCanStart, lineSelectionEnabled, lineSelectionFingerprint, patchFileView, setDiffMode]);

    const onStartRangeSelection = React.useCallback(() => {
        if (!lineSelectionEnabled || !commitSelectionModeActive) return;
        setRangeSelectionActive(true);
    }, [commitSelectionModeActive, lineSelectionEnabled]);

    const onToggleReviewCommentMode = React.useCallback((active: boolean) => {
        setReviewCommentModeActive(active);
        if (!active) return;
        setCommitSelectionModeActive(false);
        setRangeSelectionActive(false);
        setSelectedLineKeys(new Set());
    }, []);
    // The selection toolbar's Comment: comment mode on, the inline composer on the selected lines.
    const [commentRangeRequest, setCommentRangeRequest] = React.useState<React.ComponentProps<typeof FileContentPanel>['commentRangeRequest']>(null);
    const onCommentSelectedRange = React.useCallback((range: Readonly<{ startLine: number; endLine: number; side?: 'before' | 'after' }>) => {
        onToggleReviewCommentMode(true);
        setCommentRangeRequest((previous) => ({ startLine: range.startLine, endLine: range.endLine, side: range.side, key: (previous?.key ?? 0) + 1 }));
    }, [onToggleReviewCommentMode]);

    const onRefresh = React.useCallback(() => {
        void refreshAll();
    }, [refreshAll]);

    const fileStatusForHeaderActions = React.useMemo<ScmFileStatus | null>(() => {
        if (!fileEntry) return null;
        const segments = fileEntry.path.split('/');
        const statusFileName = segments[segments.length - 1] || fileEntry.path;
        const statusFilePath = segments.slice(0, -1).join('/');
        const useIncludedStats = fileEntry.hasIncludedDelta && !fileEntry.hasPendingDelta;
        return {
            fileName: statusFileName,
            filePath: statusFilePath,
            fullPath: fileEntry.path,
            status: fileEntry.kind,
            isIncluded: useIncludedStats,
            hasIncludedDelta: fileEntry.hasIncludedDelta,
            linesAdded: useIncludedStats ? fileEntry.stats.includedAdded : fileEntry.stats.pendingAdded,
            linesRemoved: useIncludedStats ? fileEntry.stats.includedRemoved : fileEntry.stats.pendingRemoved,
            oldPath: fileEntry.previousPath ?? undefined,
            isBinary: fileEntry.stats.isBinary,
            isComplete: fileEntry.stats.isComplete,
        };
    }, [fileEntry]);

    // The agent's write landing while you read (P3-R8, FV1m): the content updates in place, its new lines
    // tint once, and the attribution reads "Updated by {agent} just now".
    const reducedMotion = useReducedMotionPreference();
    const liveMoment = useWorkspaceFileLiveMoment({
        resourceKey: JSON.stringify([scope?.serverId, scope?.machineId, scope?.rootPath, filePath]),
        content: fileContent,
        isActive,
        isEditing: isEditingFile,
        hasDraft: persistedDraft?.isEditingFile === true,
        ownWriteHash: lastOwnWriteHash,
        reducedMotion,
    });
    // Track's agent caret and wash (P5 §3.10): where this Session's agent writes in this file now.
    const trackPresence = useTrackPresenceForPath(filePath, scope.rootPath);
    const trackPresenceText = trackPresence && !trackPresence.region && !fileContent?.isBinary ? fileContent?.content : undefined;
    const agentPresence = React.useMemo(() => {
        if (!trackPresence) return null;
        const lines = resolveTrackPresenceLines(trackPresence, trackPresenceText);
        return lines ? { ...lines, agentId: trackPresence.agentId, agentName: trackPresence.agentName, reducedMotion } : null;
    }, [reducedMotion, trackPresence, trackPresenceText]);
    // Track's scroll (P5 §3.10): Track decides when, this page resolves where — the same lines the caret uses.
    const trackRevealSeq = trackPresence?.reveal?.seq ?? null;
    const trackRevealLine = agentPresence?.startLine ?? null;
    const trackJumpToAnchor = React.useMemo<ReviewCommentAnchor | null>(() => {
        if (trackRevealSeq === null || trackRevealLine === null) return null;
        return { kind: 'line', filePath, line: trackRevealLine,
            ...(displayMode === 'diff' ? { side: 'after' as const } : {}) };
    }, [displayMode, filePath, trackRevealLine, trackRevealSeq]);
    const appliedTrackReveal = React.useRef<{ seq: number; handle: typeof readyEditorHandle } | null>(null);
    React.useEffect(() => {
        if (!isActive || !isEditorSelected || displayMode !== 'file' || !readyEditorHandle?.revealLine
            || trackRevealSeq === null || trackRevealLine === null) return;
        if (appliedTrackReveal.current?.seq === trackRevealSeq && appliedTrackReveal.current.handle === readyEditorHandle) return;
        readyEditorHandle.revealLine(trackRevealLine, { focus: false, behavior: trackPresence?.reveal?.behavior });
        appliedTrackReveal.current = { seq: trackRevealSeq, handle: readyEditorHandle };
    }, [displayMode, isActive, isEditorSelected, readyEditorHandle, trackPresence?.reveal?.behavior, trackRevealLine, trackRevealSeq]);
    const [liveMomentAt, setLiveMomentAt] = React.useState<number | null>(null);
    React.useEffect(() => { if (liveMoment) setLiveMomentAt(Date.now()); }, [liveMoment]);

    // ── The page's chrome: one header, one `⋯` list, one share owner (P3 §3.2, §3.3) ──
    const phonePage = surfaceSize === 'phone';
    const safeAreaInsets = useSafeAreaInsets();
    const unavailableReason = describeCheckoutUnreachable(checkoutReachability);
    const heldText = fileContent && !fileContent.isBinary && !fileContent.partial ? fileContent.content : null;
    const cachedContent = React.useMemo(() => {
        if (!fileContent) return null;
        const bytes = reconstructWorkspaceFileTextBytes({ text: fileContent.content,
            complete: !fileContent.isBinary && !fileContent.partial, encoding: fileContent.encoding });
        return bytes ? { bytes, fileName, mimeType: fileContent.binaryMime ?? fileViewer.mimeType ?? 'text/plain' } : null;
    }, [fileContent, fileName, fileViewer.mimeType]);
    const fileDetails = useFilePageDetailsActions({ path: filePath, kind: fileViewer.kind, kindLabel: t(fileViewer.labelKey as never) as string, language, content: fileContent });
    const effectiveWrapLines = fileView.wrap ?? wrapLinesInDiffs;
    const isBinaryContent = fileContent?.isBinary === true;
    // P5's Changes owner, once per page: the Changes body draws it, and its comparison arm is the only
    // whole-file Discard / Restore (View, Changes and the deleted tab alike; no HEAD-arm fallback, RV-B M8).
    const changesReview = useFileChangesReview({
        scope, sessionId: sessionId || null, filePath,
        liveDiff: diffContent, refreshLiveDiff: onRefresh, view: fileView, onChangesScopeChange,
        liveDiffLoading: isDiffLoading || isLoading, liveDiffError: error,
        initialChanges,
        review: props.review,
        readOnly: evidenceOnly,
        liveEntry: fileEntry,
        contentHash: fileContent?.contentHash ?? null,
        active: canAcquireFile && (displayMode === 'diff' || Boolean(fileEntry)),
        agentName: editorAttribution.agentName,
        hasUnsavedEdits: () => editorDirty,
        onReplacedUnsavedEdits: cancelEditingFile,
        rollbackAddress: isActive ? sessionAddress : null,
        accountId: editorAccountScope?.accountId,
        workspaceRefId: props.workspaceRefId,
        getAskTargetContext,
        changedPaths,
        loadNextChangedPath,
    });
    const writeReviewComment = props.reviewCommentsBinding?.save;
    const capturedComparison = changesReview.comparison;
    const saveCapturedReviewComment = React.useCallback((draft: ReviewCommentDraft) => writeReviewComment?.(draft, capturedComparison ?? undefined),
        [writeReviewComment, capturedComparison]);
    const share = useFilePageSharing({
        scope, filePath, accountScope: editorAccountScope, sessionId, fileRootPath: props.initialView?.rootPath,
        workspaceRefId: props.workspaceRefId, targetKind: props.targetKind ?? props.openableContentViewer?.targetKind,
        ...(displayMode === 'diff' ? { changesScope: changesReview.changesScope, view: 'changes' } : {}),
        machineReachable,
        unavailableReason,
        cachedContent,
        sourceFacts: [filePathDir.split('/').filter(Boolean).join(' › '),
            typeof fileContent?.binarySizeBytes === 'number' ? formatFilePageBytes(fileContent.binarySizeBytes) : null,
            checkoutReachability.machineName ? t('files.pane.page.fromMachine', { machine: checkoutReachability.machineName }) : null,
        ].filter(Boolean).join(' · '),
    });
    const openInDefaultApp = share.originalFile?.open ?? share.openInDefaultApp;
    // The peek names who made the change: the agent, and its turn when the marks come from one turn (ED3 "Claude, turn 3").
    const peekTurnNumber = changesReview.scopeKind === 'turn' ? changesReview.turnNumber : null;
    const peekAttribution = editorAttribution.agentName
        ? peekTurnNumber !== null ? `${editorAttribution.agentName}, ${t('hunkReview.turn', { turn: peekTurnNumber })}` : editorAttribution.agentName
        : null;
    const editorPeek = React.useMemo<FileEditorPanelProps['peek']>(() => ({
        dirty: editorDirty,
        attribution: peekAttribution,
        resolveChangeActions: (marker, context) => changesReview.controller.changeActionsForKey(marker.key,
            context.dirty ? { discardInDraft: () => context.revertInDraft(marker) } : undefined),
    }), [editorDirty, peekAttribution, changesReview.controller.changeActionsForKey]);
    // P7: one controller per File page; regions handed to this page (header fact, note, card, ⋯ commands).
    const codeIntelligence = useFilePageCodeIntelligence({
        scopeId: props.scopeId, scope, filePath, language,
        enabled: (fileViewer.kind === 'code' || (fileViewer.kind === 'html' && displayMode === 'file')) && !fileContent?.isBinary
            && !fileContent?.partial && fileEntry?.kind !== 'deleted' && Boolean(fileContent),
        outlineEnabled: (fileViewer.kind === 'code' || fileViewer.kind === 'markdown' || (fileViewer.kind === 'html' && displayMode === 'file')) && !fileContent?.isBinary
            && !fileContent?.partial && fileEntry?.kind !== 'deleted' && Boolean(fileContent),
        active: isActive, editing: isEditorSelected, liveValue, getUnsaved: () => editorState.readSnapshot().dirty, editorHandleRef,
        displayedText: isEditorSelected ? undefined : fileContent?.content,
        getReadSelectionRange: () => readDomCodeSelectionRange(displayMode === 'diff' ? changesBodyRef.current : readBodyRef.current),
        sessionId: sessionId || null, accountId: editorAccountScope?.accountId ?? null,
        machineName: checkoutReachability.machineName, machineUnreachable: checkoutReachability.unreachable,
        agentName: editorAttribution.agentName,
        revealLine: (line) => {
            setJumpToAnchor(line === null ? null : { kind: 'line', filePath, line });
            setHighlightJumpToAnchor(line !== null);
        },
    });
    bindCodeIntelligenceEditor.current = codeIntelligence.bindEditor;
    fileViewActionOwner.current = {
        // A retained destination keeps its local File tab selected, but cannot own current-File commands.
        // A Project can show a Code reader and a Details file together. The
        // active Details file owns current-file commands, as it does in Sessions.
        tabId: editorState.documentId, legacyTabId: tabKey, active: isActive && destinationFocused
            && (presentedDetailsFilePath === null || (isDetailsFileSurface && presentedDetailsFilePath === filePath)), serverId: scope?.serverId ?? null,
        accountId: editorAccountScope?.accountId ?? null,
        mode: isEditorSelected ? 'edit' : headerModel.modes.find(option => option.displayMode === displayMode)?.id ?? 'view',
        changesScope: evidenceOnly ? undefined : changesReview.changesScope, blame: fileView.blame ?? false,
        availableModes: [...headerModel.modes.map(option => option.id), ...(headerModel.editUnavailableReason === null ? ['edit' as const] : [])],
        blameAvailable: !evidenceOnly && scmSnapshot?.capabilities?.readBlame === true,
        changesScopeAvailable: !evidenceOnly && scope !== null,
        get search() { return codeIntelligence.search; },
        set: async patch => {
            if (evidenceOnly && ((patch.mode !== undefined && patch.mode !== 'changes') || patch.changesScope !== undefined || patch.blame === true)) return false;
            if (patch.mode === 'edit') handleStartEditingFile();
            else if (patch.mode) {
                const option = headerModel.modes.find(option => option.id === patch.mode);
                if (!option) return false;
                if (!await applyDisplayMode(option.displayMode)) return false;
            }
            const { mode: _mode, ...viewPatch } = patch;
            if (Object.keys(viewPatch).length > 0) patchFileView(viewPatch);
            return true;
        },
    };
    // Gutter marks come from the diff of the Changes scope the person selected (this turn, the session or
    // uncommitted), the same one the Changes body shows, seeded once per saved version and scope; the engine
    // then carries them through the person's edits (P4-R9).
    const changeMarkerSeedKey = JSON.stringify([fileContent?.contentHash ?? null, changesReview.changesScope, diffMode, editorResetKey]);
    const changeMarkerDiff = isEditingFile && typeof changesReview.unifiedDiff === 'string' && changesReview.unifiedDiff.length > 0
        ? changesReview.unifiedDiff : null;
    const changeMarkerDiffRef = React.useRef(changeMarkerDiff);
    changeMarkerDiffRef.current = changeMarkerDiff;
    const changeMarkerUnitsRef = React.useRef(changesReview.reviewUnits);
    changeMarkerUnitsRef.current = changesReview.reviewUnits;
    // Seeded per saved version: a refreshed diff for the same version does not move marks under the caret.
    const changeMarkers = React.useMemo(() => changeMarkerDiffRef.current
        ? { key: changeMarkerSeedKey, text: fileContent?.isBinary === false ? fileContent.content : '', items: buildEditorChangeMarkers(filePath, null, changeMarkerDiffRef.current, changeMarkerUnitsRef.current) } : undefined,
    [changeMarkerSeedKey, changeMarkerDiff !== null, filePath, fileContent?.content]);
    const changesFocusHunk = changesReview.controller.currentHunk;
    changesEditLineRef.current = changesFocusHunk ? (changesFocusHunk.rangeSide === 'new' ? changesFocusHunk.rangeStart : changesFocusHunk.newStart) : null;
    const menuContext: FileMenuContext = {
        machineReachable,
        unavailableReason,
        hasCachedContent: cachedContent !== null,
        platform: Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : desktopHostKind() === 'tauri' ? 'tauri' : 'web',
        partial: Boolean(fileContent?.partial),
        blame: fileView.blame === true,
        readBlame: !evidenceOnly && scmSnapshot?.capabilities?.readBlame === true,
        toggleWrap: !isBinaryContent && displayMode !== 'markdown' ? () => patchFileView({ wrap: !effectiveWrapLines }) : undefined,
        showInfo: fileDetails.showInfo,
        chooseBackground: fileDetails.chooseBackground,
        copyContents: heldText !== null ? () => { void copyFileContent(); } : undefined,
        selectLines: scmWriteEnabled && (includeExcludeEnabled || virtualSelectionEnabled) && (lineSelectionCanStart || lineSelectionEnabled) && !commitSelectionModeActive
            ? () => onStartLineSelection() : undefined,
        revealInFiles: props.onRevealInFilesTree ? () => props.onRevealInFilesTree?.(filePath) : undefined,
        // Only a file the shown scope changed has Changes to open (the same predicate as Discard all changes).
        openChanges: changesReview.changed ? props.onOpenChanges : undefined,
        discardEdits: isEditingFile && editorDirty ? cancelEditingFile : undefined,
        toggleBlame: !evidenceOnly && scmSnapshot?.capabilities?.readBlame === true ? toggleBlame : undefined,
        changes: fileEntry?.kind === 'deleted' ? undefined : changesReview.menuChanges,
        copyPath: share.copyPath ? intent => share.copyPath?.({ absolute: intent?.altKey === true }) : undefined,
        copyAbsolutePath: share.copyAbsolutePath,
        // These actions operate on the current file; a captured page only holds its comparison evidence.
        ...(!evidenceOnly ? {
            copyLink: share.copyLink,
            mentionInComposer: share.mentionInComposer,
            saveAsArtifact: share.saveAsArtifact,
            download: fileEntry?.kind !== 'deleted' ? share.download : undefined,
            shareFile: share.shareFile,
            openInDefaultApp: share.openInDefaultApp,
            originalFile: share.originalFile,
        } : {}),
        commands: codeIntelligence.menuCommands,
    };
    const menuActions = useRetainedMenuActions(buildFilePageMenuActions(menuContext, phonePage ? 'phone' : 'page',
        { details: fileDetails, wrapChecked: effectiveWrapLines, downloadBusy: share.busy }));
    // The selected editor already owns a document, including a restored draft whose base is still loading.
    const loadingEditorText = readForEdit && !isEditorSelected && isLoading && (!fileContent || Boolean(fileContent.partial));
    const filePageEditEnabled = editorSurfaceEnabled && !loadingEditorText && !isBinaryContent && headerModel.editUnavailableReason === null;
    // Only a mounted key row carries Save: both editor bodies (code and Markdown) mount it in Edit (B1-PE-03).
    const keyRowCarriesSave = editorAccessory !== null && displayMode === 'file' && isEditorSelected;
    const machineUnreachable = checkoutReachability.unreachable;
    const pageEditControl = React.useMemo(() => resolveFilePageEditControl({
        fileEditorEnabled: filePageEditEnabled,
        isEditingFile: isEditorSelected,
        editor: editorHeader,
        onStart: requestStartEditingFile,
        onSave: saveFileEdits,
        onCancel: cancelEditingFile,
        machineUnreachable,
        keyRowCarriesSave,
    }), [filePageEditEnabled, isEditorSelected, editorHeader, requestStartEditingFile, saveFileEdits, cancelEditingFile, machineUnreachable, keyRowCarriesSave]);
    // A PDF (lab FV5): the viewer owns its pages, scale and Find; the page remembers zoom and place per file
    // and shows the facts the viewer reports (page count, the phone's "3 of 14").
    const pdfBody = displayMode === 'file' && fileContent?.isBinary === true && fileViewer.kind === 'pdf';
    const [pdfPageInfo, setPdfPageInfo] = React.useState<Readonly<{ path: string; info: PdfPageInfo }> | null>(null);
    const shownPdfPageInfo = pdfPageInfo?.path === filePath ? pdfPageInfo.info : null;
    // The file whose Find bar is showing, as its owner reports it (the PDF viewer, or the text surface).
    const [findOpenPath, setFindOpenPath] = React.useState<string | null>(null);
    const reportFindOpen = React.useCallback((open: boolean) => setFindOpenPath(current => open ? filePath : current === filePath ? null : current), [filePath]);
    // The phone's bottom toolbar steps aside while something else holds the bottom edge: the editor's key row
    // (ED1p), the review bar in Changes (rvp P1) or Find's bar. The header then carries the view choice
    // and Done itself.
    const findHoldsBottom = findOpenPath === filePath;
    // A selection's bar (Ask · Comment · Copy) holds the bottom edge while it shows, as Find's bar does.
    const [selectionBarPath, setSelectionBarPath] = React.useState<string | null>(null);
    const reportSelectionBarShown = React.useCallback((shown: boolean) => setSelectionBarPath(current => shown ? filePath : current === filePath ? null : current), [filePath]);
    const toolbarSeat = phonePage && !isEditorSelected && !(displayMode === 'diff' && changesReview.controller.strip.total > 0);
    // After a phone Ask is sent, the working capsule holds the bottom edge until the turn settles.
    const askCapsuleHoldsBottom = usePhoneAskSheet()?.phase === 'working';
    // A phone's body runs under what floats over the page, and ends clear of it: the toolbar keeps its room while another
    // bar stands in for it, so the text holds still. In Edit and while reviewing, a bar in flow ends the body instead.
    const chromeClearance = useFloatingChromeClearance();
    const onToolbarSeatLayout = useReportPageBottomBar(toolbarSeat && isActive, chromeClearance, 'floating');
    const bodyCover = usePageBodyBottomCover(!toolbarSeat);
    const bodyBottomInset = phonePage ? Math.max(bodyCover, codeIntelligence.phoneSheetInset) : 0;
    const phoneToolbar = toolbarSeat && !findHoldsBottom && selectionBarPath !== filePath && !askCapsuleHoldsBottom;
    const pdfZoom = fileView.pdfZoom ?? 'fit-width';
    const pdfPosition = fileView.pdfPosition ?? null;
    const pdfControl = React.useMemo(() => ({
        zoom: pdfZoom,
        onZoomChange: (zoom: PdfZoom) => patchFileView({ pdfZoom: zoom }),
        position: pdfPosition,
        onPositionChange: (position: PdfViewPosition) => patchFileView({ pdfPosition: position }),
        onPageInfo: (info: PdfPageInfo) => setPdfPageInfo({ path: filePath, info }),
        onFindOpenChange: reportFindOpen,
        // Phones show the page in the bottom toolbar, so only one thing floats.
        showPagePill: !phonePage,
    }), [filePath, patchFileView, pdfPosition, pdfZoom, phonePage, reportFindOpen]);
    // An SVG or HTML preview draws a picture of the text, with nothing to search in it; its Source has Find.
    const showsTextPreview = displayMode === 'markdown' && (fileViewer.kind === 'svg' || fileViewer.kind === 'html') && heldText !== null;
    const pageFindAvailable = !showsTextPreview && (displayMode === 'diff' ? typeof changesReview.unifiedDiff === 'string' : pdfBody || (typeof fileContent?.content === 'string' && !isBinaryContent))
        && headerModel.findAvailable !== false;
    const pageFind = React.useMemo(
        () => pageFindAvailable ? { onOpen: () => findRuntime.open(findSurfaceId) } : null,
        [pageFindAvailable, findRuntime, findSurfaceId],
    );
    const editorAccessoryWithLanguage = React.useMemo(
        () => editorAccessory ? { ...editorAccessory, onFind: pageFind?.onOpen, languageIntelligence: codeIntelligence.controller, status: codeIntelligence.aiFooter } : null,
        [editorAccessory, pageFind, codeIntelligence.controller, codeIntelligence.aiFooter],
    );

    const previewTooLarge = error === t('files.fileTooLargeToPreview');
    // Captured Changes owns its loading/error states; current working-tree reads serve other views.
    const showingCapturedChanges = displayMode === 'diff' && !changesReview.live;
    const fatalError = !showingCapturedChanges && Boolean(error) && !previewTooLarge && !diffContent && !fileContent && !tooLarge;
    const waitingForMachine = !machineReachable && !isEditingFile && !tooLarge && !previewTooLarge
        && (showingCapturedChanges ? !changesReview.comparison : !fileContent && (displayMode !== 'diff' || !diffContent));
    const machineAwayState = fileViewer.labelKey === 'files.kind.office'
        ? <OfficeComputerAwayState reachability={checkoutReachability} />
        : props.targetKind === 'session'
            ? <FileDetailsUnavailableState testID="file-details-unreachable" />
            : <CheckoutUnreachableState reachability={checkoutReachability} testID="file-details-unreachable" />;

    // One preview identity for the body and the Media stage it opens (P2 §3.3): the stage reuses these bytes.
    // SVG is held text on this page. Its stage consumes those same bytes through the preview owner,
    // rather than starting a second workspace download when the person expands the picture.
    const svgPreviewBytes = React.useMemo(() => fileViewer.kind === 'svg' && heldText !== null
        ? new TextEncoder().encode(heldText) : null, [fileViewer.kind, heldText]);
    const viewerPreviewIdentity = scope && fileViewer.previewable ? buildWorkspacePreviewIdentity(scope, filePath, fileContent?.binarySizeBytes,
        fileViewer.kind === 'svg' ? fileContent?.contentHash ?? null
            : JSON.stringify([snapshotSignature ?? lineSelectionFingerprint ?? null, fileContent?.binaryPreviewRevision ?? null])) : null;
    const viewerPreviewInput = React.useMemo<UseFilePreviewSourceInput>(() => ({
        source: svgPreviewBytes ? { kind: 'bytes', bytes: svgPreviewBytes, name: filePath }
            : scope ? { kind: 'workspace', scope, filePath } : { kind: 'uri', uri: '' },
        enabled: fileViewer.previewable && (svgPreviewBytes !== null || (Boolean(scope) && fileViewer.kind !== 'svg')),
        ...viewerPreviewIdentity,
        mimeType: fileViewer.mimeType,
        sizeBytes: fileContent?.binarySizeBytes ?? null,
        // Video admission is the transfer's own; every other kind uses the image-preview budget.
        ...(fileViewer.kind === 'video' ? { maxBytes: null } : {}),
    }), [scope, filePath, fileViewer.previewable, fileViewer.kind, fileViewer.mimeType, svgPreviewBytes, viewerPreviewIdentity?.cacheScopeId, viewerPreviewIdentity?.cacheKey, fileContent?.binarySizeBytes]);

    // Blame (P8 U5): a region the page places. Its run column rides the reading surface's leading lane in
    // View and Changes; the card and its one note sit beside it.
    const blameScope = React.useMemo(() => scope && editorAccountScope?.accountId ? { ...scope, accountId: editorAccountScope.accountId } : null,
        [editorAccountScope?.accountId, scope]);
    const blameContent = React.useMemo(() => fileContent && !fileContent.isBinary && !fileContent.partial
        && typeof fileContent.content === 'string' && fileContent.contentHash ? { text: fileContent.content, hash: fileContent.contentHash } : null,
    [fileContent]);
    const blameRegion = useFileBlameRegion({
        scope: blameScope, path: filePath, content: blameContent,
        enabled: fileView.blame === true && !showingCapturedChanges,
        active: isActive,
        readBlame: scmSnapshot?.capabilities?.readBlame === true,
        sessionAddress, compact: phonePage,
        revision: scmSnapshot?.branch.headOid ?? null,
        refreshContent: refreshAll,
        editor: isEditingFile ? readyEditorHandle : null,
        onOpenCommit: (sha) => {
            const tab = sessionAddress ? createSessionCommitDetailsTab(sha) : createProjectCommitDetailsTab(sha);
            if (tab) pane.openDetailsTab(tab, { intent: 'pinned' });
        },
        onOpenTurn: sessionAddress ? (turn) => {
            if (turn.sessionId !== sessionAddress.sessionId) return;
            const readStartSeq = () => selectHomeQualifiedSession(
                storage.getState(), turn.sessionId, sessionAddress.serverId, getActiveServerSnapshot().serverId,
            )?.sessionTurns?.turns.find((entry) => entry.turnId === turn.turnId)?.transcriptAnchors?.startUserMessageSeq;
            const openSeq = (seq: number) => approvalRouter.pushRetainingCurrent(
                buildScopedSessionRouteHref({ sessionId: turn.sessionId, serverId: sessionAddress.serverId, query: { jumpSeq: seq } }),
            );
            const seq = readStartSeq();
            if (typeof seq === 'number') {
                openSeq(seq);
                return;
            }
            void Promise.resolve(sync?.ensureSessionTurnsByIds?.(turn.sessionId, [turn.turnId], sessionAddress.serverId)).then(() => {
                const resolvedSeq = readStartSeq();
                if (typeof resolvedSeq === 'number') openSeq(resolvedSeq);
            }).catch(() => {});
        } : undefined,
    });


    const isBinaryFile = fileContent?.isBinary === true;
    const [imageInfo, setImageInfo] = React.useState<Readonly<{ path: string; info: ImageWellInfo }> | null>(null);
    const onImageInfo = React.useCallback((info: ImageWellInfo) => setImageInfo({ path: filePath, info }), [filePath]);
    const [mediaInfo, setMediaInfo] = React.useState<Readonly<{ path: string; info: FilePageMediaInfo }> | null>(null);
    const onMediaInfo = React.useCallback((info: FilePageMediaInfo) => setMediaInfo({ path: filePath, info }), [filePath]);
    // The non-code body (image, SVG preview, PDF, media, binary identity) and its "View full screen" control.
    const showsViewerBody = (displayMode === 'file' && isBinaryFile)
        || showsTextPreview;
    const viewerStageRef = React.useRef<FileViewerStageHandle | null>(null);
    const stageViewable = showsViewerBody && (fileViewer.kind === 'image' || fileViewer.kind === 'svg' || fileViewer.kind === 'pdf' || fileViewer.kind === 'video');
    const pageExpand = React.useMemo(() => stageViewable ? { onOpen: () => viewerStageRef.current?.open() } : null, [stageViewable]);
    const deleted = fileEntry?.kind === 'deleted';
    // The header's facts (details lab 2): how the file changed and by how much, or, for an unchanged
    // file, that nothing changed and how long it is; a partial view says which part it holds.
    const headerStatusLabel = fileEntry && !deleted ? resolveFileStatusLabel(fileEntry.kind) : null;
    const headerDiffAdded = fileStatusForHeaderActions && !deleted ? fileStatusForHeaderActions.linesAdded : null;
    const headerDiffRemoved = fileStatusForHeaderActions && !deleted ? fileStatusForHeaderActions.linesRemoved : null;
    const headerDiffStat = React.useMemo(
        () => headerDiffAdded !== null && headerDiffRemoved !== null ? { added: headerDiffAdded, removed: headerDiffRemoved } : null,
        [headerDiffAdded, headerDiffRemoved],
    );
    const onRevealInFilesTree = props.onRevealInFilesTree;
    const revealFolder = useEventCallback((folder: string) => onRevealInFilesTree?.(folder));
    const openFolder = props.onOpenFolder ?? (onRevealInFilesTree ? revealFolder : undefined);
    const partial = fileContent?.partial ?? null;
    // Media: size and kind are written once, here in the meta row, never under the picture (lab FV4–FV6, delta 3).
    // A plain binary file says what it is on its identity card instead (FV2b).
    // An SVG's Preview is a picture too (FV4s): its facts are the picture's, not its XML's line count.
    const shownImageInfo = imageInfo?.path === filePath ? imageInfo.info : null;
    const shownMediaInfo = mediaInfo?.path === filePath ? mediaInfo.info : null;
    const svgPreviewShown = showsViewerBody && fileViewer.kind === 'svg';
    const mediaFacts = (isBinaryFile && fileViewer.kind !== 'binary') || svgPreviewShown ? resolveFilePageMediaFacts({
        viewer: fileViewer,
        sizeBytes: svgPreviewShown ? svgPreviewBytes?.byteLength ?? null : fileContent?.binarySizeBytes ?? null,
        image: shownImageInfo,
        // A PDF says how long it is once the viewer knows (FV5 "14 pages · 1.8 MB"); its mark already names the kind.
        pdfPageCount: pdfBody && shownPdfPageInfo ? shownPdfPageInfo.total : null,
        media: shownMediaInfo,
    }) : null;
    // Text with no language says so, so an unhighlighted body reads as a fact rather than a fault (lab FV2t).
    const plainTextFact = (language === null || language === 'text') && typeof fileContent?.content === 'string' && !isBinaryFile && !mediaFacts
        ? [t('files.pane.page.plainText')] : [];
    // A part of a file ends with its own line in flow: that line stands clear of the page's bars, and the text above it needs no room.
    const partialFooter = partial !== null && displayMode !== 'diff';
    const textBottomInset = partialFooter && phoneToolbar ? 0 : bodyBottomInset;
    const summaryFacts = partial
        ? [t('files.pane.page.partialFact', { slice: formatFilePageBytes(partial.length), size: formatFilePageBytes(partial.totalBytes) }), ...plainTextFact]
        : tooLarge && !fileContent ? [formatFilePageBytes(tooLarge.sizeBytes)]
        : mediaFacts ? mediaFacts
        : !fileEntry && !hasPendingDelta && !hasIncludedDelta && typeof fileContent?.content === 'string' && !isBinaryFile
            // "No changes" only once source control has answered, and never beside an unsaved buffer (QA-PROJECTS D7).
            ? [...(scmSnapshot && fileEntryKnown && !editorDirty ? [t('detailsSurface.file.noChanges')] : []), t('detailsSurface.file.lines', { count: fileDetails.info.lineCount ?? 0 }), ...plainTextFact]
            : null;
    const summaryFactsKey = summaryFacts ? JSON.stringify(summaryFacts) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the facts are a function of their serialized text
    const headerSummaryFacts = React.useMemo(() => summaryFacts, [summaryFactsKey]);
    // Offline or behind: the content we hold stays at full strength under one line (FV1o, OR-1); editing
    // is never blocked. One cause, one line: a page above that already says it is not repeated here.
    const stale = Boolean(fileContent || diffContent !== null) && (checkoutReachability.unreachable || staleSince !== null);
    const editingNoticeShown = isEditorSelected && !editorState.comparison;
    const editorAnnouncesOutage = editingNoticeShown && !editorHeader.conflict && editorHeader.refusal?.kind !== 'awaitingApproval';
    const freshnessShown = stale && !checkoutReachability.announced && !(checkoutReachability.unreachable && editorAnnouncesOutage);
    const retryFreshness = React.useCallback(() => { void retryMachineReachability(); onRefresh(); }, [onRefresh]);
    const errorShown = Boolean(error) && !stale && !previewTooLarge && !fatalError;
    // The lines under the header, kept as one element while none of their facts change so the memoized header
    // does not redraw for a render that did not touch them.
    const headerNotice = React.useMemo(() => (
        <>
            {freshnessShown ? (
                <SurfaceFreshnessLine
                    testID="file-details-freshness"
                    asOf={staleSince ?? checkoutReachability.runtime.lastSeenAt}
                    reason={checkoutReachability.unreachable ? '' : (error ?? unavailableReason)}
                    machineUnreachable={checkoutReachability.unreachable
                        ? { name: checkoutReachability.machineName, retry: retryFreshness } : undefined}
                    action={checkoutReachability.unreachable ? undefined : { label: t('common.retry'), onPress: retryFreshness }}
                />
            ) : null}
            {errorShown && error ? (
                <SurfaceFreshnessLine
                    testID="file-preview-unavailable-banner"
                    tone="warning"
                    reason={error}
                    action={{ label: t('common.retry'), onPress: onRefresh }}
                />
            ) : null}
            {codeIntelligence.notice}
            <FileEditorNoticeLine editor={editorHeader} editing={editingNoticeShown}
                reachability={checkoutReachability} agentName={editorAttribution.agentName}
                onOpenApproval={openEditorApproval} />
        </>
    ), [freshnessShown, errorShown, staleSince, checkoutReachability, unavailableReason, error, retryFreshness,
        codeIntelligence.notice, editorHeader, editingNoticeShown, editorAttribution.agentName, openEditorApproval]);
    const textKind = fileViewer.kind === 'markdown' || fileViewer.kind === 'code' || fileViewer.kind === 'html';
    const bodyLoading = loadingEditorText || (!showingCapturedChanges && !isEditingFile && !tooLarge && (
        (displayMode === 'diff' && !diffContent && (isDiffLoading || isLoading))
        || (displayMode !== 'diff' && !fileContent && !error && !previewTooLarge)
    ));

    // The launch's selected surface owns Find, including while Edit prepares or its engine warms.
    // The painted reading view must not consume a seed destined for the native editor.
    const enteringEditor = props.initialView?.view === 'edit'
        && (appliedInitialView.current.key !== initialViewKey || !appliedInitialView.current.view);
    const readingFindActive = isActive && !isEditorSelected && !enteringEditor;
    // The reading surface (find, comments, line selection) is one; Changes feeds it the scope's diff and rows.
    const renderFindPanel = (surface: FileChangesDiffSurface | null) => (
                    <>
                    {blameRegion.note ? <FileBlameNote note={blameRegion.note} /> : null}
                    {blameRegion.card}
                    <FileViewerFindSurface key={readingMemory.identity} surfaceId={findSurfaceId} active={readingFindActive} focusRootRef={findFocusRoot}
                        initialFind={{ query: fileView.findQuery ?? '', open: fileView.findOpen === true }} onRememberFind={rememberFind}
                        onOpenChange={reportFindOpen}
                        content={{
                            path: filePath, mode: displayMode,
                            text: displayMode === 'diff' ? (surface ? surface.unifiedDiff : diffContent) : fileContent?.isBinary ? null : fileContent?.content ?? null,
                            partial: displayMode === 'diff' ? null : partial,
                        }}
                        findSeed={props.findSeed} onFindSeedConsumed={props.onFindSeedConsumed}>
                    {(find) => (
                    <FileContentPanel
                        readingMemory={displayMode === 'diff' ? undefined : readingMemory}
                        workspaceScope={scope}
                        fileLinkTarget={evidenceOnly ? undefined : share.linkTarget}
                        find={find}
                        liveMoment={displayMode === 'file' ? liveMoment : null}
                        agentPresence={agentPresence}
                        intelligence={displayMode === 'file' || displayMode === 'diff' ? codeIntelligence.viewBinding : null}
                        bottomInset={textBottomInset}
                        theme={theme}
                        displayMode={displayMode}
                        sessionId={sessionId}
                        filePath={filePath}
                        diffContent={surface ? surface.unifiedDiff : diffContent}
                        hunks={surface?.hunks}
                        reviewUnits={surface?.reviewUnits}
                        reviewScrollToLineId={surface?.scrollToLineId}
                        diffLeadingContent={surface?.leadingContent}
                        fileContent={fileContent?.isBinary ? null : (fileContent?.content ?? null)}
                        language={language}
                        syntaxHighlighting={syntaxHighlighting}
                        selectedLineKeys={displayedSelectedLineKeys}
                        lineSelectionEnabled={effectiveLineSelectionEnabled && Boolean(scope)}
                        onToggleLine={toggleSelectedLine}
                        commentRangeRequest={commentRangeRequest}
                        rangeSelectionActive={rangeSelectionActive}
                        lineRangeAsk={lineRangeAsk}
                        wrapLines={effectiveWrapLines}
                        showLineNumbers={showLineNumbers}
                        showPrefix={showLineNumbers}
                        reviewCommentsEnabled={reviewCommentsEnabled}
                        reviewCommentModeActive={reviewCommentModeActive}
                        reviewComments={props.reviewCommentsBinding?.comments}
                        previousFilePath={changesReview.capturedFile?.previousPath}
                        reviewCommentDrafts={props.reviewCommentsBinding ? NO_REVIEW_COMMENT_DRAFTS : reviewCommentDrafts}
                        onUpsertReviewCommentDraft={writeReviewComment ? saveCapturedReviewComment : reviewDraftHandlers.onUpsertReviewCommentDraft}
                        onDeleteReviewCommentDraft={props.reviewCommentsBinding ? undefined : reviewDraftHandlers.onDeleteReviewCommentDraft}
                        onReviewCommentError={reviewDraftHandlers.onReviewCommentError}
                        jumpToAnchor={trackJumpToAnchor ?? jumpToAnchor}
                        highlightJumpToAnchor={trackJumpToAnchor ? true : highlightJumpToAnchor}
                        jumpToAnchorRequestId={trackJumpToAnchor ? trackRevealSeq ?? undefined : undefined}
                        scrollTestID="file-details-scroll"
                        onLayout={scrollFades.onViewportLayout}
                        onContentSizeChange={scrollFades.onContentSizeChange}
                        onScroll={surface?.onScroll ? (event: Parameters<typeof scrollFades.onScroll>[0]) => {
                            scrollFades.onScroll(event);
                            surface.onScroll?.();
                        } : scrollFades.onScroll}
                        renderLeadingLane={blameRegion.renderLeadingLane}
                        emphasizedLines={blameRegion.emphasizedLines}
                    />
                    )}
                    </FileViewerFindSurface>
                    </>
    );

    // The read bodies (code view, Markdown preview) are one selection source for Ask (lab AS1).
    const readBody = (
        <View ref={readBodyRef} collapsable={false} style={{ flex: 1, minHeight: 0 }}>
            {renderFindPanel(null)}
            {heldText !== null && (displayMode === 'file' || (displayMode === 'markdown' && Platform.OS === 'web')) ? (
                <FileReadAskControls rootRef={readBodyRef} mode={displayMode === 'markdown' ? 'markdown' : 'code'} lineRange={lineRangeAsk}
                    scopeId={props.scopeId} scope={scope} filePath={filePath} text={heldText}
                    sessionId={sessionId || null} active={isActive && !reviewCommentModeActive}
                    onCommentRange={reviewCommentsEnabled && displayMode === 'file' ? onCommentSelectedRange : undefined}
                    onPhoneBarShownChange={reportSelectionBarShown} />
            ) : null}
        </View>
    );
    const renderHeader = (viewerMenu?: readonly PageHeaderMenuAction[]) => (
        <FilePageHeader
            // The Code page's own bar already names the file and its folders (until it hosts this header).
            fileName={fileName}
            filePath={filePath}
            breadcrumbRoot={props.breadcrumbRoot}
            onOpenFolder={openFolder}
            writing={deleted ? null : editorAttribution.writing}
            attribution={deleted ? null : resolveFilePageSettledAttribution(editorAttribution, liveMomentAt)}
            deletion={deleted ? {
                agentName: editorAttribution.agentName,
                at: editorAttribution.updatedAt,
                onRestore: changesReview.menuChanges.discardAll,
            } : null}
            statusPill={deleted ? { label: t('detailsSurface.file.statusDeleted') } : null}
            modes={headerModel.modes}
            find={pageFind}
            expand={pageExpand}
            accessory={pdfBody && !phonePage ? (
                <PdfZoomMenu testID="file-pdf-zoom" zoom={pdfZoom} percent={null} onZoomChange={pdfControl.onZoomChange} />
            ) : null}
            edit={pageEditControl}
            menuActions={viewerMenu?.length ? [...menuActions, ...viewerMenu] : menuActions}
            // PDF Find only borrows the toolbar's edge, so the header stays as it was (lab FV5fp: ⋯ only).
            toolbarBelow={toolbarSeat}
            displayMode={displayMode}
            onDisplayMode={onDisplayMode}
            diffMode={diffMode}
            onDiffMode={setDiffMode}
            hasPendingDelta={hasPendingDelta}
            hasIncludedDelta={hasIncludedDelta}
            isUntrackedFile={fileEntry?.kind === 'untracked'}
            scmWriteEnabled={scmWriteEnabled && Boolean(scope)}
            includeExcludeEnabled={includeExcludeEnabled && Boolean(scope)}
            virtualSelectionEnabled={virtualSelectionEnabled && Boolean(scope)}
            isSelectedForCommit={isSelectedForCommit}
            lineSelectionEnabled={lineSelectionEnabled && Boolean(scope)}
            lineSelectionActive={commitSelectionModeActive}
            rangeSelectionActive={rangeSelectionActive}
            // Review comments land on lines: a picture or a PDF body has none to comment on.
            reviewCommentsEnabled={reviewCommentsEnabled && !showsViewerBody}
            commentModeActive={reviewCommentModeActive}
            selectedLineCount={commitSelectionModeActive ? selectedLineKeys.size : 0}
            isApplyingStage={isApplyingStage}
            inFlightScmOperation={inFlightScmOperation}
            onStageFile={onStageFile}
            onUnstageFile={onUnstageFile}
            onApplySelectedLines={onApplySelectedLines}
            onClearSelection={onClearSelection}
            onStartRangeSelection={onStartRangeSelection}
            onToggleCommentMode={onToggleReviewCommentMode}
            fileEditorEnabled={editorSurfaceEnabled && !isBinaryFile && !deleted}
            isEditingFile={isEditorSelected}
            editor={editorHeader}
            onStartEditingFile={requestStartEditingFile}
            onCancelEditingFile={cancelEditingFile}
            onSaveEditingFile={saveFileEdits}
            statusLabel={headerStatusLabel}
            diffStat={headerDiffStat}
            summaryFacts={headerSummaryFacts}
            providerFacts={codeIntelligence.headerFacts}
            notice={headerNotice}
        />
    );
    return (
        <FloatingChromeClearedFrame
            ref={findFocusRoot}
            style={styles.container}
            enabled={Platform.OS === 'web' && !phonePage && partial !== null && displayMode !== 'diff'}
        >
            <View
                style={{
                    width: '100%',
                    ...(constrainWidth ? { maxWidth: layout.maxWidth, alignSelf: 'center' } : { maxWidth: '100%' }),
                }}
            >
                {canAcquireFile && props.openableContentViewer && openableContentViewerEligible ? (
                    <WorkspaceFileOpenableContentViewerControls
                        renderHeader={renderHeader}
                        sessionId={sessionId} workspaceRefId={props.workspaceRefId}
                        scope={scope}
                        filePath={filePath}
                        fileRootPath={props.initialView?.rootPath}
                        breadcrumbRoot={props.breadcrumbRoot}
                        onOpenFolder={openFolder}
                        host={props.openableContentViewer}
                        writable={!evidenceOnly}
                        builtinViewer={builtinViewer}
                        isBinaryContent={fileContent?.isBinary ?? fileEntry?.stats.isBinary}
                        candidates={viewerCandidates}
                        excludedViewerPluginId={viewerCandidates !== projectedViewers ? DATABASE_PLUGIN_ID_V1 : undefined}
                        pathMatches={pathMatches}
                        onPathViewerUnavailable={onPathViewerUnavailable}
                        selectBuiltinViewer={selectBuiltinViewer}
                        builtinBodyRequired={isEditingFile || fileView.startEditing === true}
                        requestEdit={requestEditFromViewer}
                        onRevealInFilesTree={props.onRevealInFilesTree}
                    />
                ) : renderHeader()}
                {props.reviewCommentsBinding?.notice}
            </View>

            <View
                style={{
                    flex: 1,
                    minHeight: 0,
                    position: 'relative',
                    width: '100%',
                    ...(constrainWidth ? { maxWidth: layout.maxWidth, alignSelf: 'center' } : { maxWidth: '100%' }),
                }}
            >
                {waitingForMachine ? machineAwayState : fatalError && !isEditingFile ? (
                    <FileErrorState filePath={filePath} error={error} onRetry={onRefresh} />
                ) : tooLarge && !fileContent && !isEditingFile && !bodyLoading && displayMode !== 'diff' ? (
                    <FileTooLargeState
                        sizeBytes={tooLarge.sizeBytes}
                        sliceBytes={tooLarge.maxPreviewBytes}
                        onShowFirst={() => patchFileView({ previewSlice: 'head' })}
                        onShowLast={() => patchFileView({ previewSlice: 'tail' })}
                        onDownload={share.download}
                    />
                ) : previewTooLarge && !fileContent && !isEditingFile && displayMode !== 'diff' ? (
                    // Over the budget and not readable as text: the whole file goes through Download.
                    <FileTooLargeState sizeBytes={null} onDownload={share.download} />
                ) : bodyLoading ? (
                    textKind && displayMode !== 'markdown' ? (
                        <View style={{ flex: 1 }}>
                            <FileReadingLine machineName={checkoutReachability.machineName} />
                            <FileCodeSkeleton active={isActive} />
                        </View>
                    ) : <FileLoadingState filePath={filePath} />
                ) : displayMode === 'file' && isEditorSelected ? (
                    <>
                    {codeEditorWarming ? readBody : null}
                    <View testID={codeEditorWarming ? 'file-details-editor-warming' : undefined} pointerEvents={codeEditorWarming ? 'none' : 'auto'}
                        aria-hidden={codeEditorWarming || undefined}
                        style={codeEditorWarming ? { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0 } : { flex: 1, minHeight: 0 }}>
                    {isMarkdownFile ? (
                        <FileMarkdownEditorPanel
                            peek={editorPeek}
                            {...codeGeometry}
                            value={editorSeedText} resetKey={String(editorResetKey)} filePath={filePath} language={language}
                            onChange={onEditorChange} editorRef={editorHandleRef} liveValue={liveValue} history={editorState.history}
                            findSurfaceId={findSurfaceId} active={isActive} focusRootRef={findFocusRoot}
                            findSeed={editorSeed} onFindSeedConsumed={consumeEditorSeed}
                            changeMarkers={changeMarkers}
                            accessory={editorAccessoryWithLanguage}
                            inlineComment={editorComment.comment}
                            wrapLines={effectiveWrapLines} showLineNumbers={showLineNumbers}
                            onReady={onCodeEditorReady} onEditorHandleChange={onRawMarkdownHandleChange} initialLine={initialLine}
                        />
                    ) : (
                    <FileEditorPanel
                        {...codeGeometry}
                        onReady={onCodeEditorReady}
                        initialLine={initialLine}
                        surfaceId={findSurfaceId}
                        active={isActive}
                        filePath={filePath}
                        focusRootRef={findFocusRoot}
                        findSeed={editorSeed}
                        onFindSeedConsumed={consumeEditorSeed}
                        theme={theme}
                        resetKey={String(editorResetKey)}
                        editorRef={editorHandleRef}
                        value={editorSeedText}
                        language={language}
                        onChange={onEditorChange}
                        history={editorState.history}
                        wrapLines={effectiveWrapLines}
                        showLineNumbers={showLineNumbers}
                        changeMarkers={changeMarkers}
                        accessory={editorAccessoryWithLanguage}
                        peek={editorPeek}
                        inlineComment={editorComment.comment}
                    />
                    )}
                    <FileEditorAgentPresence handle={readyEditorHandle} presence={agentPresence} />
                    {scope ? (
                        <PopoverBoundaryProvider axis="horizontal" boundaryRef={findFocusRoot}>
                            <FileEditorAskControls handle={readyEditorHandle} scopeId={props.scopeId} scope={scope} filePath={filePath}
                                savedText={fileContent?.isBinary ? undefined : fileContent?.content} sessionId={sessionId || null} active={isActive}
                                onCommentSelection={editorComment.onCommentSelection} />
                        </PopoverBoundaryProvider>
                    ) : null}
                    {/* Blame in Edit: the gutter markers open the same run card (a portal popover at the run's line). */}
                    {blameRegion.card}
                    </View>
                    </>
                ) : showsViewerBody ? (
                    <FileViewerBody
                        viewer={fileViewer}
                        title={filePath.split(/[\\/]/).at(-1) || filePath}
                        source={viewerPreviewInput}
                        heldText={fileViewer.kind === 'svg' || fileViewer.kind === 'html' ? heldText : null}
                        sizeBytes={fileContent?.binarySizeBytes ?? null}
                        isActive={isActive}
                        findSurfaceId={findSurfaceId}
                        onDownload={share.download}
                        onOpenAsText={openAsText}
                        {...(openInDefaultApp ? { onOpenInDefaultApp: openInDefaultApp } : {})}
                        onImageInfo={onImageInfo}
                        onMediaInfo={onMediaInfo}
                        stageRef={viewerStageRef}
                        bottomInset={bodyBottomInset}
                        {...(fileViewer.kind === 'pdf' ? { pdf: pdfControl } : {})}
                        testID="file-viewer-body"
                    />
                ) : displayMode === 'diff' && scope ? (
                    <FileChangesSection review={changesReview} scope={scope} filePath={filePath} bottomInset={bodyBottomInset}
                        keyboardActive={isActive} area={diffMode} signature={snapshotSignature} previousPath={fileEntry?.previousPath} liveChangeKind={fileEntry?.kind ?? null}
                        ask={{ scopeId: props.scopeId, sessionId: sessionId || null, active: isActive, rootRef: changesBodyRef, lineRange: lineRangeAsk,
                            onCommentRange: reviewCommentsEnabled ? onCommentSelectedRange : undefined,
                            onPhoneBarShownChange: reportSelectionBarShown }}>
                        {(surface) => renderFindPanel(surface)}
                    </FileChangesSection>
                ) : readBody}

                {/* With a key row, the status line rides in that foot. */}
                {displayMode === 'file' && isEditorSelected && !editorAccessory ? codeIntelligence.aiFooter : null}
                {displayMode === 'file' && isEditorSelected && editorState.comparison ? (
                    // Compare covers the editor without unmounting it, so the engine keeps its buffer, caret and undo.
                    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: theme.colors.surface.base }}>
                        <FileEditorCompareBody comparison={editorState.comparison} agentName={editorAttribution.agentName}
                            filePath={filePath} showLineNumbers={showLineNumbers}
                            onUsePlaceMine={editorState.usePlaceMine} onUsePlaceTheirs={editorState.usePlaceTheirs}
                            onUseAllMine={editorState.useAllMine} onUseAllTheirs={editorState.useAllTheirs}
                            onBackToEditing={editorState.backToEditing} />
                    </View>
                ) : null}
                {isEditorSelected ? null : (
                    <>
                        <ScrollEdgeFades color={theme.colors.surface.base} size={18} edges={scrollFades.visibility} />
                        <ScrollEdgeIndicators
                            edges={scrollFades.visibility}
                            color={theme.colors.text.secondary}
                            size={14}
                            opacity={0.35}
                        />
                    </>
                )}
                {/* Rename / quick-fix review takes this body region like Changes do (P7 U7). */}
                {codeIntelligence.editSetLayer}
            </View>
            {partial && partialFooter ? (
                <FilePartialFooter slice={partial.slice} sliceBytes={partial.length} totalBytes={partial.totalBytes}
                    bottomInset={bodyBottomInset} onDownload={share.download} />
            ) : null}
            {codeIntelligence.layer}
            {phoneToolbar ? (
                <FilePageToolbar
                    modes={headerModel.modes}
                    displayMode={displayMode}
                    onDisplayMode={onDisplayMode}
                    find={pageFind}
                    edit={pageEditControl}
                    accessory={pdfBody && shownPdfPageInfo ? (
                        <Text testID="file-page-toolbar-pdf-page" variant="body" style={[{ color: theme.colors.text.primary, paddingHorizontal: theme.space.s8 }, Typography.tabular()]}>
                            {t('files.viewer.stageCounter', { current: shownPdfPageInfo.page, total: shownPdfPageInfo.total })}
                        </Text>
                    ) : null}
                    overPicture={showsViewerBody}
                    bottomInset={safeAreaInsets.bottom}
                    onLayout={onToolbarSeatLayout}
                />
            ) : null}
        </FloatingChromeClearedFrame>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        minHeight: 0,
    },
}));
