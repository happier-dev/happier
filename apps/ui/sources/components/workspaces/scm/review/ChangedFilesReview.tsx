import type { CodeLinesExternalScrollView } from '@/components/ui/code/view/CodeLinesViewCore';
import * as React from 'react';
import { Platform, Pressable, View, type ScrollViewProps } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import {
    ChangedFileEvidenceDisclosure,
    checkpointAttributionDescription,
    sessionAttributedFileAccessibilityQualification,
} from '@/components/workspaces/scm/changes/ChangedFileEvidenceDisclosure';
import { Text } from '@/components/ui/text/Text';
import { ChangedFilesReviewNavigation } from './ChangedFilesReviewNavigation';
import { useChangedFilesReviewLineScroll } from './useChangedFilesReviewLineScroll';
import { Typography } from '@/constants/Typography';
import {
    filterPresentableSessionAttributedFiles,
    resolveChangedFilesEmptyStateTranslationKey,
    type SessionAttributedFile,
    type ChangedFilesViewMode,
} from '@/scm/scmAttribution';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import { t } from '@/text';
import { scmUiBackendRegistry } from '@/scm/registry/scmUiBackendRegistry';
import type { RepositoryCheckpointTurnMetadata} from '@happier-dev/protocol/sessions/changes/types';
import type { ScmDiffArea } from '@happier-dev/protocol/scm/workingSnapshot';
import { useChangedFilesReviewDiffLoading } from '@/components/workspaces/scm/review/useChangedFilesReviewDiffLoading';
import { type ChangedFilesReviewRow } from '@/components/workspaces/scm/review/buildChangedFilesReviewRows';
import { useChangedFilesReviewPrefetch } from '@/components/workspaces/scm/review/useChangedFilesReviewPrefetch';
import { useChangedFilesReviewFocusPath } from '@/components/workspaces/scm/review/useChangedFilesReviewFocusPath';
import { indexScmEntriesByPath, fileHasDeltaForArea, toAreaFileStatus, totalsChangedLines } from '@/components/workspaces/scm/review/scmEntryDelta';
import { ChangedFilesSectionHeader } from '@/components/workspaces/scm/review/ChangedFilesSectionHeader';
import { HorizontalScrollableRow } from '@/components/ui/scroll/HorizontalScrollableRow';
import { ChangedFilesReviewDiffAreaSelector } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffAreaSelector';
import { useChangedFilesReviewDiffBlockRenderer } from '@/components/workspaces/scm/review/useChangedFilesReviewDiffBlockRenderer';
import type { ReviewBlockHunkReview } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffBlock';
import { ScmComparisonBar, SCM_COMPARISON_ACTIONS_GAP_PX } from '@/components/sessions/files/comparison/ScmComparisonBar';
import { useInitialScrollRestore } from '@/components/workspaces/scm/review/useInitialScrollRestore';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { ScmChangeRow } from '@/components/workspaces/scm/changes/ScmChangeRow';
import { buildSnapshotSignature } from '@/scm/statusSync/projectState';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import type { ChangedFilesReviewDiffBlockProps } from './ChangedFilesReviewDiffBlock';
import { buildScmDiffSnapshotSignature, buildScmFileDiffSnapshotSignature } from '@/scm/diffCache/scmDiffCacheKey';
import { scmDiffCache } from '@/scm/diffCache/scmDiffCacheSingleton';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { resolveDefaultDiffModeForFile } from '@/scm/diff/defaultMode';
import { useSetting } from '@/sync/domains/state/storage';
import { deferOnWeb } from '@/utils/platform/deferOnWeb';
import { filterDirectoryLikeScmFileStatuses, isDirectoryLikeScmFileStatus } from '@/scm/isDirectoryLikeScmFileStatus';
import { DiffFilesListView, type DiffFilesListViewHandle, type DiffFilesListViewProps } from '@/components/ui/code/diff/DiffFilesListView';
import type { DiffFileEntry } from '@/components/ui/code/model/diff/diffViewModel';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { WrapLinesToggleButton } from '@/components/ui/code/WrapLinesToggleButton';
import { useScmDiffExpandedKeys, type ScmDiffReveal } from '@/components/workspaces/scm/review/useScmDiffExpandedKeys';
import { useScmReviewViewabilityConfig } from '@/scm/review/useScmReviewViewabilityConfig';
import { resolveWebScrollableElement } from '@/components/ui/scroll/resolveWebScrollableElement';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import type { ScmReviewUnifiedDiffFetcher } from '@/components/workspaces/scm/review/scmReviewDiffFetcher';
import type { Theme } from '@/theme';
import { Icon } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { preserveWebScrollAnchorAfterToggle } from './preserveWebScrollAnchorAfterToggle';
import { ChangedFilesReviewIndex, ChangedFilesReviewIndexRowsScope, useChangedFilesReviewIndexLeadingRows } from './ChangedFilesReviewIndex';
import { buildChangedFilesReviewFileIndex, ChangedFilesReviewPhoneFileControl } from './ChangedFilesReviewPhoneFileControl';
import { ChangedFilesReviewFileWidget } from './ChangedFilesReviewFileWidget';
import { ReviewKeyboardBindings } from './hunkReview/ReviewKeyboardBindings';
import { useHunkReviewController } from './hunkReview/useHunkReviewController';
import { buildLiveReviewFiles, type LiveReviewFile } from './hunkReview/hunkReviewModel';
import { useCapturedFileByPath } from '@/components/sessions/files/comparison/useCapturedFileByPath';
import { buildDiffHunkTable } from '@/components/ui/code/diff/hunks/buildDiffHunkTable';
import { buildScmFileReviewUnits } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { ChangedFilesReviewMoreMenu, useChangedFilesReviewDisplayMenu } from './ChangedFilesReviewMoreMenu';
import type { ScmComparisonMenuSection } from '@/components/sessions/files/comparison/ScmComparisonPhoneHeader';
import { useLentHeaderMenuSection } from '@/components/sessions/files/comparison/ScmComparisonMoreMenu';
import { ScmFileViewedFact, ScmFileViewedMark, ScmFilesViewedCount } from '@/components/sessions/files/comparison/ScmFileViewedMark';
import { ScmComparisonHeaderEdge, ScmComparisonNotShownFact } from '@/components/sessions/files/comparison/ScmComparisonHeader';
import { useScmFileViewed } from '@/components/sessions/files/comparison/useScmFileViewed';
import type { ScmFileViewedProgress, ScmFileViewedSource } from '@/sync/domains/scm/fileViewed';
import { useFindSurfaceRuntime } from '@/keyboard/KeyboardShortcutProvider';
import { DiffFileActionsMenu, type DiffFileSourceLink } from '@/components/ui/code/diff/DiffFileActionsMenu';
import { useHunkReviewSource, useChangedFilesReviewPathFileReview, type ChangedFilesReviewHunkReviewSource } from './changedFilesReviewHunkReviewSource';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { resolveScmChangePathTag } from '@/scm/scmChangePathTag';
import { publishActiveReviewFile, useActiveReviewFileRequest } from './activeReviewFile';
import { DetailsTabHeader, type DetailsTabHeaderMetaFact } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { DiffPresentationStyleToggleButton } from '@/components/ui/code/diff/DiffPresentationStyleToggleButton';
import { SelectionListFilterChip } from '@/components/ui/selectionList';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { resolveScmDiffAreaLabels, resolveScmDiffAreaNotShownLabel } from '@/scm/diff/diffAreaLabels';
import { useChangedFilesReviewFind, type ReviewFindTarget } from './useChangedFilesReviewFind';
import { resolveReviewDiffDemandPaths } from './resolveReviewPrefetchWindow';
import { useIntraLineWordDiffConfig } from '@/components/ui/code/diff/useIntraLineWordDiffConfig';
import { useFindBarPresentation } from '@/components/ui/find/FindBarPlacement';
import { ChangedFilesReviewFindSurface, ChangedFilesReviewFindButton, ChangedFilesReviewFindCount } from './ChangedFilesReviewFind';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { scmSnapshotLineTotals } from '@/scm/scmLineDelta';

const ViewWithClick = View as unknown as React.ComponentType<
    React.ComponentPropsWithRef<typeof View> & { onClick?: any; onKeyDown?: any; tabIndex?: number }
>;

const REVIEW_DIFF_LIST_DRAW_DISTANCE_MULTIPLIER = 0.75;
const NO_INDEX_FILES: readonly ScmFileStatus[] = [];
const NO_ATTRIBUTED_FILES: SessionAttributedFile[] = [];

export function resolveChangedFilesReviewCurrentWebScrollRoot<T>(params: Readonly<{
    resolveCurrent: () => T | null;
    retained: T | null;
}>): T | null {
    return params.resolveCurrent() ?? params.retained;
}

type ChangedFilesReviewTheme = Theme;

type ReviewListFile = DiffFileEntry & Readonly<{
    reviewFile: ScmFileStatus;
    showDivider: boolean;
    sectionTitle: string | undefined;
    attribution: SessionAttributedFile | undefined;
    imageCompare: ChangedFilesReviewDiffBlockProps['imageCompare'];
    snapshotSignature: string | null;
}>;

function ReviewFileActionsMenu(props: React.ComponentProps<typeof DiffFileActionsMenu> & Readonly<{ reviewSource?: ChangedFilesReviewHunkReviewSource }>) {
    const { reviewSource, ...menu } = props;
    const fileReview = useChangedFilesReviewPathFileReview(reviewSource, props.filePath);
    return <DiffFileActionsMenu {...menu} fileReview={fileReview} />;
}

/**
 * Whether the Viewed marks and count observe their source. Hiding and showing the Review changes only this, so
 * it reaches them through context rather than the row renderer and list header, which would redraw every
 * mounted row and remount the header.
 */
const ReviewFileViewedActiveContext = React.createContext(true);

function ReviewRowFileViewedMark(props: Omit<React.ComponentProps<typeof ScmFileViewedMark>, 'active'>) {
    return <ScmFileViewedMark {...props} active={React.useContext(ReviewFileViewedActiveContext)} />;
}

function ReviewFileViewedFact(props: Omit<React.ComponentProps<typeof ScmFileViewedFact>, 'active'>) {
    return <ScmFileViewedFact {...props} active={React.useContext(ReviewFileViewedActiveContext)} />;
}

function ReviewListDiff(props: Readonly<{
    file: ReviewListFile;
    render: ReturnType<typeof useChangedFilesReviewDiffBlockRenderer>;
    presentationStyleOverride: ChangedFilesReviewDiffBlockProps['presentationStyleOverride'];
    onFilePress: ((file: ScmFileStatus) => void) | undefined;
}>) {
    const { file, render, onFilePress } = props;
    const openFile = React.useCallback(() => deferOnWeb(() => onFilePress?.(file.reviewFile)), [file.reviewFile, onFilePress]);
    const added = Number.isFinite(file.added) ? Math.max(0, file.added) : 0;
    const removed = Number.isFinite(file.removed) ? Math.max(0, file.removed) : 0;
    return <>{render(file.filePath ?? file.key, {
        isBinaryContent: file.reviewFile.isBinary === true,
        estimatedChangedLines: added + removed,
        presentationStyleOverride: props.presentationStyleOverride,
        onOpenFile: onFilePress ? openFile : undefined,
        imageCompare: file.imageCompare,
        snapshotSignature: file.snapshotSignature,
    })}</>;
}

/** The source coverage of the files Review lists: how many, and their line totals when every file has them. */
export type ChangedFilesReviewCoverage = Readonly<{
    fileCount: number;
    added: number;
    removed: number;
    linesKnown: boolean;
}>;

/** Facts only Review's controller knows, offered to the caller's header. */
export type ChangedFilesReviewHeaderFacts = Readonly<{ viewed: React.ReactNode | null; viewedFilter?: React.ReactNode; changedSinceViewedCount: number;
    /** What the shown diff area leaves out, and the press that shows it. */
    notShown?: React.ReactNode }>;

type ChangedFilesReviewProps = {
    /** Captured endpoints: diffs remain evidence-backed; admitted review controls are supplied separately. */
    evidenceOnly?: boolean;
    toolbarLeading?: React.ReactNode;
    /** The source's unavailable state can replace the empty card while preserving Review's chrome. */
    emptyState?: React.ReactNode;
    /**
     * Drawn as a Details tab (details lab 2, R1): the Review header with one honest count, then the
     * file list first, then the stream. Absent, the compact toolbar of an embedded list stays.
     */
    detailsHeader?: Readonly<{
        /** Whether a file goes in the next commit, when the Review owner has a commit selection. */
        isSelectedForCommit?: ((file: ScmFileStatus) => boolean) | null;
    }> | null;
    /** Room kept under the stream for a tray floating over its foot. */
    bottomInsetPx?: number;
    /**
     * The tray floating over the stream's foot. On a phone the open Find bar is seated in the tray's place
     * (as it takes the composer's), so the tray is told to `yield` until Done gives the foot back.
     */
    renderBottomTray?: (state: Readonly<{ yielded: boolean }>) => React.ReactNode;
    /**
     * A comparison view's chrome (Walkthrough lab WT8) in place of the Details header: one bar (the
     * caller's scope and actions around Review's own controls), an editorial header heading the
     * stream, and the file list as a left rail when there is room for it.
     */
    comparisonChrome?: Readonly<{
        /** Drawn from Review's own coverage, so the scope's count and the header's count are one number. */
        renderBarLeading: (coverage: ChangedFilesReviewCoverage) => React.ReactNode;
        barTrailing?: React.ReactNode;
        /** A region the bar's own toggle opens (review comments), directly under the bar and above the files. */
        belowBar?: React.ReactNode;
        /** The caller's rows, leading the bar's ⋯ menu before Review's display choices. */
        menuSections?: readonly ScmComparisonMenuSection[];
        /** Narrow screens recompose the same toolbar into their standard navigation header. */
        renderBar?: (coverage: ChangedFilesReviewCoverage, displayActions: React.ReactNode, sections?: readonly ScmComparisonMenuSection[]) => React.ReactNode;
        /** `facts.viewed`: the source's own Viewed count (GitHub), drawn beside the header's other coverage facts. */
        renderHeader: (coverage: ChangedFilesReviewCoverage, facts?: ChangedFilesReviewHeaderFacts) => React.ReactNode;
        indexPlacement: 'rail' | 'stream' | 'phone';
        /** A captured file's phone destination; other layouts keep the review stream. */
        onPhoneFilePress?: (path: string) => void;
        /** Where the files live, for the rail's tree (no listing is read). */
        rootPath?: string | null;
        /**
         * Files' Explain (lab WT8-F2): notes for a file's hunks, beside its diff when the rail has room and
         * above it otherwise. Null (or a null result) draws the diff alone.
         */
        renderFileNotes?: ((path: string, placement: 'column' | 'inline') => React.ReactNode) | null;
        /** Hunk-anchored Explain notes. File notes remain for evidence-availability notices. */
        renderHunkNotes?: ((path: string, hunkIndex: number, placement: 'column' | 'inline') => React.ReactNode) | null;
        /** Explain's line captions, drawn in the code beside the hunk notes (`ChangedFilesReviewDiffBlock` `hunkNotes.lineCaptions`). */
        renderLineCaptions?: NonNullable<NonNullable<ChangedFilesReviewDiffBlockProps['hunkNotes']>['lineCaptions']> | null;
        presentFileEvidence?: (path: string) => void;
        matchesHunkEvidence?: (path: string, unifiedDiff: string) => boolean;
        hunkNotesColumnWidth?: number;
        /** Beside a file's name in the file list (Explain: the stops that explain it). */
        renderIndexAccessory?: ((path: string) => React.ReactNode) | null;
    }> | null;
    /**
     * The shared active-file scope (`activeReviewFile`): while `presented`, Review reports the file it
     * is on and brings a file a changed-files list asks for into view.
     */
    activeReviewFile?: Readonly<{ key: string; navigationKey?: string; presented: boolean; externalLifecycle?: boolean }> | null;
    /** Keep / Discard rows on each file's changes (the live checkout; `useReviewListHunkReview`). */
    hunkReview?: ReviewBlockHunkReview | null;
    /** A source's Viewed facts without Keep / Discard (a plugin's pull request); `hunkReview.fileViewed` otherwise. */
    fileViewed?: ScmFileViewedSource | null;
    hideViewed?: boolean;
    localViewedPaths?: ReadonlySet<string>;
    /** The local Viewed owner's coverage fact for the header count (`projectCapturedScmViewed`). */
    localViewedProgress?: ScmFileViewedProgress;
    localChangedSinceViewedCount?: number;
    viewedFilter?: React.ReactNode;
    /** Show the viewed files again: the hidden line's Show (the host's own Hide viewed path). */
    onShowViewed?: () => void;
    /** The comparison's whole file count when the host knows more than it loaded (a captured page's total): the count,
     *  the index's "10 / 6004" and the viewed total all read it. */
    fileViewedTotal?: number;
    /** A file on its source (a pull request's file on GitHub), offered in the file's ⋯ beside Copy path. */
    fileSourceLink?: ((path: string) => DiffFileSourceLink | null) | null;
    theme: ChangedFilesReviewTheme;
    sessionId?: string;
    /** Presentation/cache identity only. Workspace hosts always supply their Machine diff reader. */
    reviewScopeKey?: string;
    snapshot: ScmWorkingSnapshot | null;
    onLoadMore?: () => Promise<void>;
    onLoadFile?: (path: string) => Promise<void>;
    loadingMore?: boolean;
    changedFilesViewMode: ChangedFilesViewMode;
    allRepositoryChangedFiles: ScmFileStatus[];
    turnAttributedFiles?: SessionAttributedFile[];
    turnAgentReportedFiles?: SessionAttributedFile[];
    turnCheckpointFiles?: SessionAttributedFile[];
    turnCheckpointMetadata?: RepositoryCheckpointTurnMetadata | null;
    turnRepositoryOnlyFiles?: ScmFileStatus[];
    sessionAttributedFiles: SessionAttributedFile[];
    repositoryOnlyFiles: ScmFileStatus[];
    maxFiles: number;
    maxChangedLines: number;
    onFilePress: (file: ScmFileStatus) => void;
    onFilePressPinned?: (file: ScmFileStatus) => void;
    onToggleSelectionForFile?: (file: ScmFileStatus) => void;
    renderFileActions?: (file: ScmFileStatus) => React.ReactNode;
    renderFileTrailingActions?: (file: ScmFileStatus) => React.ReactNode;
    focusPath?: string | null;
    rowDensity?: 'comfortable' | 'compact';
    initialCollapsedPaths?: readonly string[] | null;
    onCollapsedPathsChange?: (paths: string[]) => void;
    /** Where Review resumes when shown. A change of this prop alone does not render Review (it echoes the reader's own scroll). */
    initialScrollTop?: number | null;
    onScrollTopChange?: (top: number) => void;
    diffAutoRefreshIntervalMs?: number;
    diffRefreshToken?: number;
    providerDiffByPath?: ReadonlyMap<string, string | null> | null;
    comparisonFiles?: readonly import('@happier-dev/protocol/scm/comparison').ScmComparisonFile[];
    reviewCommentsEnabled?: boolean;
    reviewCommentDrafts?: readonly ReviewCommentDraft[];
    reviewComments?: readonly import('@happier-dev/protocol/reviews/comments/v1').ReviewCommentV1[];
    onUpsertReviewCommentDraft?: (draft: ReviewCommentDraft) => void | Promise<void>;
    onDeleteReviewCommentDraft?: (commentId: string) => void;
    onReviewCommentError?: (message: string) => void;
    onScroll?: ScrollViewProps['onScroll'];
    onLayout?: ScrollViewProps['onLayout'];
    onContentSizeChange?: ScrollViewProps['onContentSizeChange'];
    workspaceScope?: WorkspaceScopeBase | null;
    keyboardContainsFocus?: () => boolean;
    fetchUnifiedDiffForPath?: ScmReviewUnifiedDiffFetcher;
} & (Readonly<{ sessionId: string }> | Readonly<{ reviewScopeKey: string; fetchUnifiedDiffForPath: ScmReviewUnifiedDiffFetcher }>);

function areChangedFilesReviewThemesEqual(
    a: ChangedFilesReviewTheme | null | undefined,
    b: ChangedFilesReviewTheme | null | undefined,
): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
        a.colors.surface.inset === b.colors.surface.inset &&
        a.colors.border.default === b.colors.border.default &&
        a.colors.text.secondary === b.colors.text.secondary &&
        Object.entries(a.space).every(([key, value]) => Object.is(value, b.space[key as keyof Theme['space']]))
    );
}

export function areChangedFilesReviewPropsEqual(
    previous: ChangedFilesReviewProps,
    next: ChangedFilesReviewProps,
): boolean {
    const previousKeys = Object.keys(previous) as Array<keyof ChangedFilesReviewProps>;
    const nextKeys = Object.keys(next) as Array<keyof ChangedFilesReviewProps>;
    if (previousKeys.length !== nextKeys.length) return false;
    for (const key of previousKeys) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
        if (key === 'theme') {
            if (!areChangedFilesReviewThemesEqual(previous.theme, next.theme)) return false;
            continue;
        }
        // The restore seed is read when Review shows (mount, or a retained body presented again with other props);
        // alone it is the pane echoing the reader's own scroll back, which is no reason to render.
        if (key === 'initialScrollTop') continue;
        if (!Object.is(previous[key], next[key])) return false;
    }
    return true;
}

function ChangedFilesReviewInner(props: ChangedFilesReviewProps) {
    const {
        theme,
        sessionId = '',
        snapshot,
        changedFilesViewMode,
            allRepositoryChangedFiles,
        turnAttributedFiles = NO_ATTRIBUTED_FILES,
        turnAgentReportedFiles = NO_ATTRIBUTED_FILES,
        turnCheckpointFiles = NO_ATTRIBUTED_FILES,
        turnCheckpointMetadata = null,
        sessionAttributedFiles,
            maxFiles,
        maxChangedLines,
        onFilePress,
        rowDensity = 'comfortable',
    } = props;
    const workspaceScope = props.workspaceScope ?? null;
    const reviewScopeKey = props.reviewScopeKey ?? sessionId;

    const plugin = React.useMemo(() => scmUiBackendRegistry.getPluginForSnapshot(snapshot), [snapshot]);
    const diffConfig = React.useMemo(() => plugin.diffModeConfig(snapshot), [plugin, snapshot]);
    const offersIncludedArea = diffConfig.availableModes.includes('included');
    const diffAreaLabels = React.useMemo(() => resolveScmDiffAreaLabels(offersIncludedArea), [offersIncludedArea]);
    const scmDefaultDiffModeByBackend = useSetting('scmDefaultDiffModeByBackend');
    const wrapLinesInDiffs = useSetting('wrapLinesInDiffs');
    const showLineNumbers = useSetting('showLineNumbers');
    const reviewCommentsEnabled = props.reviewCommentsEnabled === true;
    const reviewCommentDrafts = props.reviewCommentDrafts ?? [];
    const diffAutoRefreshIntervalMs =
        typeof props.diffAutoRefreshIntervalMs === 'number' && Number.isFinite(props.diffAutoRefreshIntervalMs)
            ? Math.max(0, props.diffAutoRefreshIntervalMs)
            : 60_000;
    const diffRefreshToken =
        typeof props.diffRefreshToken === 'number' && Number.isFinite(props.diffRefreshToken)
            ? props.diffRefreshToken
            : 0;
    const effectiveWrapLines = wrapLinesInDiffs !== false;
    const effectiveShowLineNumbers = showLineNumbers !== false;

    const userSelectedDiffAreaRef = React.useRef(false);
    const hasIncludedDelta = Number(snapshot?.totals?.includedFiles ?? 0) > 0;
    const hasPendingDelta = Number(snapshot?.totals?.pendingFiles ?? 0) > 0;
    const [selectedDiffArea, setDiffAreaRaw] = React.useState<ScmDiffArea>(() => {
        return resolveDefaultDiffModeForFile({
            snapshot,
            backendOverrides: scmDefaultDiffModeByBackend as Record<string, ScmDiffArea> | undefined,
            hasIncludedDelta,
            hasPendingDelta,
        });
    });
    const diffArea: ScmDiffArea = props.evidenceOnly ? 'both' : selectedDiffArea;
    const setDiffArea = React.useCallback((next: ScmDiffArea) => {
        userSelectedDiffAreaRef.current = true;
        setDiffAreaRaw(next);
    }, []);
    React.useEffect(() => {
        const available = new Set<ScmDiffArea>(diffConfig.availableModes);
        const fallback = available.has(diffConfig.defaultMode)
            ? diffConfig.defaultMode
            : (diffConfig.availableModes[0] ?? 'pending');
        setDiffAreaRaw((prev) => (available.has(prev) ? prev : fallback));
    }, [diffConfig.availableModes, diffConfig.defaultMode]);

    React.useEffect(() => {
        if (userSelectedDiffAreaRef.current) return;
        const available = new Set<ScmDiffArea>(diffConfig.availableModes);

        if (hasIncludedDelta && !hasPendingDelta && available.has('included')) {
            setDiffAreaRaw((prev) => (prev === 'included' ? prev : 'included'));
            return;
        }
        if (hasPendingDelta && !hasIncludedDelta && available.has('pending')) {
            setDiffAreaRaw((prev) => (prev === 'pending' ? prev : 'pending'));
        }
    }, [diffConfig.availableModes, hasIncludedDelta, hasPendingDelta]);

    // Review opens on one area on purpose (Keep moves a change out of it), so it says what that area leaves out.
    const notShownArea = props.evidenceOnly || changedFilesViewMode !== 'repository' || diffArea === 'both' ? null
        : diffArea === 'pending' ? 'included' : 'pending';
    const notShownCount = Number((notShownArea === 'included' ? snapshot?.totals?.includedFiles : snapshot?.totals?.pendingFiles) ?? 0);
    const canShowBothAreas = diffConfig.availableModes.includes('both');
    const notShownLine = React.useMemo(() => notShownArea && notShownCount > 0 ? <ScmComparisonNotShownFact
        sentence={resolveScmDiffAreaNotShownLabel(notShownArea, notShownCount)} count={notShownCount}
        action={canShowBothAreas ? { label: t('detailsSurface.file.showAllAreas'), onPress: () => setDiffArea('both') } : null} /> : null, [notShownArea, notShownCount, canShowBothAreas, setDiffArea]);

    const entryDeltaByPath = React.useMemo(() => indexScmEntriesByPath(snapshot?.entries ?? []), [snapshot?.entries]);

    const baseSections = React.useMemo(() => {
        const repositoryChangedFiles = filterDirectoryLikeScmFileStatuses(allRepositoryChangedFiles);
        const latestTurnFiles = filterPresentableSessionAttributedFiles(turnAttributedFiles)
            .map((entry) => entry.file);
        const agentReportedTurnFiles = filterPresentableSessionAttributedFiles(turnAgentReportedFiles)
            .map((entry) => entry.file);
        const checkpointTurnFiles = filterPresentableSessionAttributedFiles(turnCheckpointFiles)
            .map((entry) => entry.file);
        const sessionChangedFiles = filterPresentableSessionAttributedFiles(sessionAttributedFiles)
            .map((entry) => entry.file);

        if (changedFilesViewMode === 'repository') {
            return [
                {
                    key: 'repository',
                    kind: 'repository',
                    files: repositoryChangedFiles,
                },
            ] as const;
        }

        if (changedFilesViewMode === 'turn') {
            return [
                {
                    key: 'turn',
                    kind: 'turn',
                    files: latestTurnFiles,
                },
            ] as const;
        }

        if (changedFilesViewMode === 'turn_agent_reported') {
            return [
                {
                    key: 'turn_agent_reported',
                    kind: 'turn_agent_reported',
                    files: agentReportedTurnFiles,
                },
            ] as const;
        }

        if (changedFilesViewMode === 'turn_checkpoint') {
            return [
                {
                    key: 'turn_checkpoint',
                    kind: 'turn_checkpoint',
                    files: checkpointTurnFiles,
                },
            ] as const;
        }

        return [
            {
                key: 'session',
                kind: 'session',
                files: sessionChangedFiles,
            },
        ] as const;
    }, [
        allRepositoryChangedFiles,
        changedFilesViewMode,
        sessionAttributedFiles,
        turnAgentReportedFiles,
        turnAttributedFiles,
        turnCheckpointFiles,
    ]);

    const sections = React.useMemo(() => {
        const out: { key: string; title: string; files: ScmFileStatus[] }[] = [];
        for (const section of baseSections) {
            const files: ScmFileStatus[] = [];
            const seen = new Set<string>();
            for (const file of section.files) {
                if (!file?.fullPath) continue;
                if (seen.has(file.fullPath)) continue;
                seen.add(file.fullPath);

                const delta = entryDeltaByPath.get(file.fullPath) ?? null;
                const isUnmatchedAttributedEvidence = delta === null
                    && (
                        section.kind === 'turn'
                        || section.kind === 'turn_agent_reported'
                        || section.kind === 'turn_checkpoint'
                        || section.kind === 'session'
                    );
                if (!isUnmatchedAttributedEvidence && !fileHasDeltaForArea(file, delta, diffArea)) continue;
                files.push(isUnmatchedAttributedEvidence ? file : toAreaFileStatus(file, delta, diffArea));
            }

            if (section.kind === 'repository') {
                out.push({
                    key: section.key,
                    title: t('files.repositoryChangedFiles', { count: files.length }),
                    files,
                });
                continue;
            }
            if (section.kind === 'turn') {
                out.push({
                    key: section.key,
                    title: t('files.latestTurnChanges', { count: files.length }),
                    files,
                });
                continue;
            }
            if (section.kind === 'turn_agent_reported') {
                out.push({
                    key: section.key,
                    title: t('files.agentReportedTurnChanges', { count: files.length }),
                    files,
                });
                continue;
            }
            if (section.kind === 'turn_checkpoint') {
                out.push({
                    key: section.key,
                    title: t('files.checkpointTurnChanges', { count: files.length }),
                    files,
                });
                continue;
            }
            if (section.kind === 'session') {
                out.push({
                    key: section.key,
                    title: t('files.sessionAttributedChanges', { count: files.length }),
                    files,
                });
            }
        }
        return out;
    }, [baseSections, diffArea, entryDeltaByPath]);

    const { files: reviewFiles, coverage } = React.useMemo(() => {
        const out: ScmFileStatus[] = [];
        const seen = new Set<string>();
        let added = 0;
        let removed = 0;
        let linesKnown = true;
        for (const section of sections) {
            for (const file of section.files) {
                if (!file?.fullPath) continue;
                if (seen.has(file.fullPath)) continue;
                seen.add(file.fullPath);
                out.push(file);
                added += Math.max(0, file.linesAdded ?? 0);
                removed += Math.max(0, file.linesRemoved ?? 0);
                if (file.isComplete === false) linesKnown = false;
            }
        }
        if (changedFilesViewMode === 'repository' && snapshot?.entriesPage) {
            const totals = scmSnapshotLineTotals(snapshot);
            return { files: out, coverage: {
                // A captured comparison's total comes from its host page (6,004), not the files loaded so far (10).
                fileCount: diffArea === 'both' ? props.fileViewedTotal ?? snapshot.entriesPage.totalFiles
                    : diffArea === 'included' ? snapshot.totals.includedFiles : snapshot.totals.pendingFiles,
                added: (diffArea !== 'pending' ? totals.includedAdded : 0) + (diffArea !== 'included' ? totals.pendingAdded : 0),
                removed: (diffArea !== 'pending' ? totals.includedRemoved : 0) + (diffArea !== 'included' ? totals.pendingRemoved : 0),
                linesKnown,
            } satisfies ChangedFilesReviewCoverage };
        }
        return { files: out, coverage: { fileCount: props.fileViewedTotal ?? out.length, added, removed, linesKnown } satisfies ChangedFilesReviewCoverage };
    }, [sections, changedFilesViewMode, snapshot, diffArea, props.fileViewedTotal]);

    const hasMoreFiles = snapshot?.entriesPage?.nextCursor != null && Boolean(props.onLoadMore);
    const loadMoreFiles = React.useCallback(() => { if (hasMoreFiles && !props.loadingMore) void props.onLoadMore?.(); }, [hasMoreFiles, props.loadingMore, props.onLoadMore]);
    const pagingFooter = hasMoreFiles ? <View style={{ padding: theme.space.s12, alignItems: 'center' }}>
        <Text style={{ ...Typography.variant('meta'), color: theme.colors.text.secondary }}>{allRepositoryChangedFiles.length} / {snapshot?.entriesPage?.totalFiles}</Text>
        <SectionActionButton testID="scm-review-load-more" title={t('common.more')} icon="caret-down" onPress={loadMoreFiles} loading={props.loadingMore} disabled={props.loadingMore} />
    </View> : null;
    const pageAtScrollEnd = React.useCallback((top: number, previousTop: number, height: number, contentHeight: number) => {
        if (top > previousTop && height > 0 && contentHeight > height && Math.ceil(top + height) >= contentHeight) loadMoreFiles();
    }, [loadMoreFiles]);
    const indexScrollTopRef = React.useRef(0);
    const handleIndexScroll = React.useCallback<NonNullable<ScrollViewProps['onScroll']>>((event) => {
        const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
        pageAtScrollEnd(contentOffset.y, indexScrollTopRef.current, layoutMeasurement.height, contentSize.height);
        indexScrollTopRef.current = contentOffset.y;
    }, [pageAtScrollEnd]);

    const tooLarge = reviewFiles.length > maxFiles || totalsChangedLines(snapshot, diffArea) > maxChangedLines;

    const capturedComparison = props.hunkReview?.source.kind === 'captured' ? props.hunkReview.source.comparison : null;
    const capturedFileByPath = useCapturedFileByPath(capturedComparison, undefined, props.comparisonFiles);
    const reviewEnabled = Boolean(props.hunkReview);
    const fileViewedActive = props.hunkReview?.active !== false && props.activeReviewFile?.presented !== false;
    const suppliedFileViewed = props.fileViewed === undefined ? props.hunkReview?.fileViewed : props.fileViewed;
    const ownedFileViewed = useScmFileViewed({ comparison: capturedComparison, host: props.hunkReview?.host ?? null,
        serverId: props.hunkReview?.serverId ?? null, enabled: suppliedFileViewed === undefined && reviewEnabled,
        active: reviewEnabled && fileViewedActive, refreshToken: capturedComparison?.id ?? null });
    const fileViewed = suppliedFileViewed === undefined ? ownedFileViewed : suppliedFileViewed;
    const filterViewed = props.hideViewed && fileViewedActive && fileViewed?.getViewedPathsRevision ? fileViewed : null;
    const localViewedPaths = props.hideViewed && fileViewedActive ? props.localViewedPaths : undefined;
    const viewedRevision = React.useSyncExternalStore(
        React.useCallback(listener => filterViewed?.subscribeChanges(listener) ?? (() => {}), [filterViewed]),
        React.useCallback(() => filterViewed?.getViewedPathsRevision?.() ?? 0, [filterViewed]),
        () => 0,
    );

    const { entries: reviewFileEntries, hiddenViewedCount } = React.useMemo(() => {
        const viewed = filterViewed?.getViewedPaths() ?? localViewedPaths;
        let hidden = 0;
        const out: Array<{
            key: string;
            sectionKey: string;
            sectionTitle: string;
            indexInSection: number;
            fileIndex: number;
            file: ScmFileStatus;
        }> = [];
        const seen = new Set<string>();
        let fileIndex = 0;
        for (const section of sections) {
            if (!section || section.files.length === 0) continue;
            let indexInSection = 0;
            for (const file of section.files) {
                const path = file?.fullPath;
                if (!path) continue;
                if (seen.has(path)) continue;
                seen.add(path);
                if (viewed?.has(path)) { hidden += 1; continue; }
                out.push({
                    key: path,
                    sectionKey: section.key,
                    sectionTitle: section.title,
                    indexInSection,
                    fileIndex,
                    file,
                });
                fileIndex += 1;
                indexInSection += 1;
            }
        }
        return { entries: out, hiddenViewedCount: hidden };
    }, [sections, filterViewed, viewedRevision, localViewedPaths]);
    // Hide viewed says what it hid, with Show, so a list it emptied never reads as "no changes".
    const onShowViewed = props.onShowViewed;
    const hiddenViewedLine = React.useMemo(() => hiddenViewedCount > 0 ? <SurfaceStateCard testID="scm-review-viewed-hidden"
        kind="empty" size="line" lineLayout="after" iconName="eye-slash" title={t('hunkReview.viewedHidden', { count: hiddenViewedCount })}
        action={onShowViewed ? { label: t('hunkReview.viewedShow'), onPress: onShowViewed, testID: 'scm-review-viewed-show' } : undefined} />
        : null, [hiddenViewedCount, onShowViewed]);

    const { reviewListFiles, reviewFileIndex } = React.useMemo(() => {
        const files = reviewFileEntries.map((entry) => entry.file);
        return {
            reviewListFiles: files,
            reviewFileIndex: buildChangedFilesReviewFileIndex(files,
                props.hunkReview?.source.kind === 'captured' ? props.hunkReview.source.comparison.inventory.files : undefined),
        };
    }, [reviewFileEntries, props.hunkReview?.source.kind === 'captured' ? props.hunkReview.source.comparison.inventory.files : null]);

    const publishedKeys = React.useRef<readonly string[]>([]);
    const allKeys = React.useMemo(() => publishedKeys.current = retainDeep(
        publishedKeys.current, reviewFileEntries.map(entry => entry.key),
    ), [reviewFileEntries]);
    const binaryReviewPaths = React.useMemo(() => new Set(reviewFiles.filter((file) => file.isBinary === true).map((file) => file.fullPath)), [reviewFiles]);
    const reviewFind = useChangedFilesReviewFind();
    const intraLineDiff = useIntraLineWordDiffConfig();
    const findOpen = React.useSyncExternalStore(reviewFind.subscribe, () => reviewFind.getSnapshot().open);
    const findSeated = useFindBarPresentation() === 'keyboardSeated';
    const [findTarget, setFindTarget] = React.useState<ReviewFindTarget | null>(null);
    const findSurfaceRef = React.useRef<View | null>(null);
    const findSurfaceInstance = React.useId();
    const findSurfaceId = `review:${reviewScopeKey}:${findSurfaceInstance}`;
    const pathToRowIndex = reviewFileIndex.indexById;

    const listRef = React.useRef<DiffFilesListViewHandle | null>(null);
    // One list owns the scroll. The phone control follows its measured editorial header, then pins;
    // shared values keep scroll frames out of React and preserve this viewport across layout changes.
    const phoneScrollTop = useSharedValue(0);
    const phoneHeaderHeight = useSharedValue(0);
    const phoneControlHeight = useSharedValue(0);
    const phoneControlStyle = useAnimatedStyle(() => ({ transform: [{ translateY: Math.max(0, phoneHeaderHeight.value - phoneScrollTop.value) }] }));
    const phoneControlSpace = useAnimatedStyle(() => ({ height: phoneControlHeight.value }));
    const onPhoneHeaderLayout = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ height: number }> }> }>) => {
        phoneHeaderHeight.value = event.nativeEvent.layout.height;
    }, [phoneHeaderHeight]);
    const onPhoneControlLayout = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ height: number }> }> }>) => {
        phoneControlHeight.value = event.nativeEvent.layout.height;
    }, [phoneControlHeight]);
    const initialScrollTop = typeof props.initialScrollTop === 'number' ? props.initialScrollTop : null;
    const lastScrollTopRef = React.useRef<number>(initialScrollTop ?? 0);
    const [reviewListLoaded, setReviewListLoaded] = React.useState(Platform.OS !== 'web');
    const [viewableExpansionEnabled, setViewableExpansionEnabled] = React.useState(() => {
        return initialScrollTop !== null && initialScrollTop > 2;
    });

    const snapshotShapeSignature = React.useMemo(() => snapshot ? buildSnapshotSignature(snapshot) : null, [snapshot]);
    const snapshotSignature = React.useMemo(() => {
        if (!snapshot) return null;
        // Captured bytes must never enter the working-copy diff cache under a status-only signature.
        if (props.evidenceOnly) return `comparison:${snapshot.projectKey}`;
        return buildScmDiffSnapshotSignature(snapshot, snapshotShapeSignature ?? undefined);
    }, [snapshot, snapshotShapeSignature, props.evidenceOnly]);

    const collapsedKeysRef = React.useRef<ReadonlySet<string>>(new Set());
    const isCollapsed = React.useCallback((path: string) => collapsedKeysRef.current.has(path), []);

    const fallbackError = t('files.reviewDiffRequestFailed');
    const viewabilityConfig = useScmReviewViewabilityConfig();
    const tooLargeForExpansion = tooLarge && viewabilityConfig.enabled;

    const initialRequestedPaths = React.useMemo(() => {
        const count = tooLargeForExpansion
            ? Math.max(1, Math.min(
                reviewListFiles.length,
                viewabilityConfig.aheadCount + viewabilityConfig.behindCount + 1,
            ))
            : (tooLarge ? 1 : Math.max(1, Math.min(maxFiles, reviewListFiles.length)));
        const out: string[] = [];
        for (const file of reviewListFiles.slice(0, count)) {
            if (file?.fullPath) out.push(file.fullPath);
        }
        return out;
    }, [maxFiles, reviewListFiles, tooLarge, tooLargeForExpansion, viewabilityConfig.aheadCount, viewabilityConfig.behindCount]);

    const prefetchRows = React.useMemo(() => {
        return reviewFileEntries.map((entry) => ({
            kind: 'file',
            key: `file:${entry.key}`,
            sectionKey: entry.sectionKey,
            indexInSection: entry.indexInSection,
            fileIndex: entry.fileIndex,
            file: entry.file,
        } satisfies ChangedFilesReviewRow));
    }, [reviewFileEntries]);

    const diffDemandActive = props.activeReviewFile?.presented !== false;
    const prefetch = useChangedFilesReviewPrefetch({
        active: diffDemandActive,
        sessionId,
        snapshotSignature,
        diffArea,
        rows: prefetchRows,
        reviewFiles: reviewListFiles,
        isCollapsed,
        normalizeError: plugin.errorNormalizer,
        fallbackError,
        initialRequestedPaths,
        fetchUnifiedDiffForPath: props.fetchUnifiedDiffForPath,
    });

    // A comparison opens with lockfiles and generated output folded (lab WT8): listed and tagged, one tap
    // from their diff, never hidden. A person's own folding, once stored, wins.
    const comparisonDefaultCollapsedPaths = props.comparisonChrome ? reviewFileIndex.defaultCollapsedPaths : null;
    const [reveal, setReveal] = React.useState<ScmDiffReveal | null>(null);
    const { expandedKeys, collapsedKeys, toggleCollapsed } = useScmDiffExpandedKeys({
        allKeys,
        viewableIndices: prefetch.viewableRowIndices,
        tooLarge: tooLargeForExpansion,
        aheadCount: viewabilityConfig.aheadCount,
        behindCount: viewabilityConfig.behindCount,
        resetKey: `${reviewScopeKey}:${diffArea}`,
        initialCollapsedKeys: props.initialCollapsedPaths ?? comparisonDefaultCollapsedPaths,
        onCollapsedKeysChange: props.onCollapsedPathsChange,
        viewableExpansionEnabled,
        reveal,
    });

    React.useEffect(() => {
        collapsedKeysRef.current = new Set(allKeys.filter(path => !expandedKeys.has(path)));
    }, [allKeys, expandedKeys]);

    const reportScrollTop = React.useCallback((nextTop: number) => {
        if (!Number.isFinite(nextTop)) return;
        lastScrollTopRef.current = nextTop;
        if (nextTop > 2) {
            setViewableExpansionEnabled((prev) => (prev ? prev : true));
        }
        props.onScrollTopChange?.(nextTop);
    }, [props.onScrollTopChange]);

    const scheduleWebFrame = React.useCallback((cb: FrameRequestCallback) => {
        if (typeof globalThis.requestAnimationFrame === 'function') {
            globalThis.requestAnimationFrame(cb);
            return;
        }
        globalThis.setTimeout(() => cb(Date.now()), 0);
    }, []);

    const webScrollRootRef = React.useRef<HTMLElement | null>(null);
    const resolveWebAnchorRow = React.useCallback((path: string): HTMLElement | null => {
        if (Platform.OS !== 'web') return null;
        const win = (globalThis as any).window as Window | undefined;
        const doc = win?.document as Document | undefined;
        if (!doc?.querySelector) return null;
        const safePath = toTestIdSafeValue(path);
        return (doc.querySelector(`[data-testid="scm-change-row-${safePath}"]`) as HTMLElement | null) ?? null;
    }, []);
    const readWebAnchorTop = React.useCallback((path: string): number | null => {
        const row = resolveWebAnchorRow(path) as any;
        const top = row?.getBoundingClientRect?.()?.top;
        return typeof top === 'number' && Number.isFinite(top) ? Number(top) : null;
    }, [resolveWebAnchorRow]);
    const resolveWebScrollRoot = React.useCallback((): HTMLElement | null => {
        if (Platform.OS !== 'web') return null;
        const rawList: any = listRef.current as any;
        // In the UI app we compile shared RN code without DOM typings; `HTMLElement` can be `never`.
        // Treat DOM nodes as `any` within the web-only branch.
        const host = (rawList?.getScrollableNode?.() as any) ?? null;

        const win = (globalThis as any).window as Window | undefined;
        if (!win) return null;
        const doc = win.document as Document | undefined;
        const listHost = (doc?.querySelector?.('[data-testid="scm-review-list"]') as Element | null) ?? null;
        const rootCandidate: Element | null = (host as Element | null) ?? listHost;
        if (!rootCandidate) return null;

        const disableOverflowAnchor = (el: any) => {
            try {
                el?.style?.setProperty?.('overflow-anchor', 'none');
            } catch {
                // ignore
            }
        };

        // Match our Playwright e2e helper semantics:
        // 1) Prefer host itself if scrollable.
        // 2) Otherwise prefer a nested scroll container inside the host.
        // 3) Fall back to ancestors.
        const resolved = resolveWebScrollableElement(rootCandidate as any, {
            win,
            pick: 'first',
            maxDescendants: 1200,
            maxAncestors: 40,
        });
        const fallback =
            host && typeof host.scrollTop === 'number'
                ? host
                : listHost && typeof (listHost as any).scrollTop === 'number'
                    ? listHost
                    : null;
        const scrollRoot = (resolved as any) ?? fallback;
        if (!scrollRoot) return null;

        disableOverflowAnchor(scrollRoot);
        webScrollRootRef.current = scrollRoot as any;
        return scrollRoot as any;
    }, []);

    const toggleCollapsedPreservingWebScroll = React.useCallback((path: string) => {
        if (Platform.OS !== 'web') {
            toggleCollapsed(path);
            return;
        }

        const scrollRoot = resolveChangedFilesReviewCurrentWebScrollRoot({
            resolveCurrent: resolveWebScrollRoot,
            retained: webScrollRootRef.current,
        });
        const beforeTop =
            scrollRoot && typeof (scrollRoot as any).scrollTop === 'number'
                ? Number((scrollRoot as any).scrollTop)
                : null;
        const beforeAnchorTop = readWebAnchorTop(path);

        toggleCollapsed(path);

        if ((beforeTop === null || !Number.isFinite(beforeTop)) && beforeAnchorTop === null) return;

        const anchorY = beforeAnchorTop ?? (beforeTop === null ? null : -beforeTop);
        if (anchorY === null || !Number.isFinite(anchorY)) return;
        preserveWebScrollAnchorAfterToggle({
            anchorY,
            anchorScrollTop: beforeAnchorTop === null ? null : beforeTop,
            requestFrame: scheduleWebFrame,
            readCurrentAnchor: () => {
                const currentRoot = resolveChangedFilesReviewCurrentWebScrollRoot({
                    resolveCurrent: resolveWebScrollRoot,
                    retained: webScrollRootRef.current,
                });
                if (!currentRoot || typeof (currentRoot as any).scrollTop !== 'number') return null;
                const currentAnchorTop = beforeAnchorTop === null ? null : readWebAnchorTop(path);
                const currentY = beforeAnchorTop === null ? -Number((currentRoot as any).scrollTop) : currentAnchorTop;
                return typeof currentY === 'number' && Number.isFinite(currentY)
                    ? { scrollRoot: currentRoot, anchorY: currentY }
                    : null;
            },
            onRestored: reportScrollTop,
        });
    }, [readWebAnchorTop, reportScrollTop, resolveWebScrollRoot, scheduleWebFrame, toggleCollapsed]);

    const expandPath = React.useCallback((path: string) => {
        if (!collapsedKeys.has(path)) return;
        toggleCollapsed(path);
    }, [collapsedKeys, toggleCollapsed]);

    React.useEffect(() => () => { webScrollRootRef.current = null; }, []);

    // Once the file list has scrolled away, the header offers the jump menu in its place (SG).
    const indexHeightRef = React.useRef<number | null>(null);
    const [scrolledPastIndex, setScrolledPastIndex] = React.useState(false);
    const onIndexLayout = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ height: number }> }> }>) => {
        indexHeightRef.current = event.nativeEvent.layout.height;
    }, []);
    const trackIndexScroll = React.useCallback((top: number) => {
        const indexHeight = indexHeightRef.current;
        const past = indexHeight !== null && top > indexHeight;
        setScrolledPastIndex((current) => (current === past ? current : past));
    }, []);

    const handleScroll = React.useCallback((event: any) => {
        // Some virtualized-list implementations can invoke onScroll with non-standard shapes on web,
        // while scroll-edge consumers assume `event.nativeEvent` exists.
        if (event?.nativeEvent) {
            props.onScroll?.(event);
        }

        if (Platform.OS === 'web') {
            // Prefer DOM scrollTop over RN-web's sometimes-unreliable `contentOffset.y`.
            const scrollRoot = resolveChangedFilesReviewCurrentWebScrollRoot({
                resolveCurrent: resolveWebScrollRoot,
                retained: webScrollRootRef.current,
            });
            const current = scrollRoot && typeof (scrollRoot as any).scrollTop === 'number' ? (scrollRoot as any).scrollTop : null;
            if (typeof current === 'number') {
                // Initial recycler scroll events are not reader movement before its layout is ready.
                if (!reviewListLoaded && current === 0 && lastScrollTopRef.current > 0) return;
                const geometry = scrollRoot as { clientHeight: number; scrollHeight: number } | null;
                pageAtScrollEnd(current, lastScrollTopRef.current, geometry?.clientHeight ?? 0, geometry?.scrollHeight ?? 0);
                phoneScrollTop.value = current;
                reportScrollTop(current);
                trackIndexScroll(current);
                return;
            }
        }

        const y = event?.nativeEvent?.contentOffset?.y;
        if (typeof y === 'number') {
            pageAtScrollEnd(y, lastScrollTopRef.current, event.nativeEvent.layoutMeasurement?.height ?? 0, event.nativeEvent.contentSize?.height ?? 0);
            phoneScrollTop.value = y;
            reportScrollTop(y);
            trackIndexScroll(y);
        }
    }, [props.onScroll, reportScrollTop, resolveWebScrollRoot, trackIndexScroll, phoneScrollTop, reviewListLoaded, pageAtScrollEnd]);

    const { cancelRestore: cancelInitialScrollRestore, requestRestore: requestInitialScrollRestore } = useInitialScrollRestore({
        initialScrollTop,
        latestScrollTopRef: lastScrollTopRef,
        ready: reviewListLoaded,
        applyInitialScrollTop: React.useCallback((initial) => {
            const scrollRoot = (Platform.OS === 'web' ? resolveWebScrollRoot() : null) as {
                scrollTop: number; scrollHeight: number; clientHeight: number;
            } | null;
            if (Platform.OS === 'web' && !scrollRoot) return false;
            if (Platform.OS === 'web') {
                const currentTop =
                    scrollRoot && typeof scrollRoot.scrollTop === 'number' ? Number(scrollRoot.scrollTop) : null;
                const trackedTop = Number.isFinite(lastScrollTopRef.current) ? lastScrollTopRef.current : 0;
                // If the user has already scrolled but we haven't yet observed a stable scrollTop via
                // virtualized-list events during early mount on web, do not override their position.
                if (typeof currentTop === 'number' && currentTop > 0 && trackedTop <= 0) {
                    return true;
                }
            }

            const rawList: any = listRef.current as any;
            if (!rawList || typeof rawList.scrollToOffset !== 'function') return false;
            try {
                rawList.scrollToOffset({ offset: initial, animated: false });
            } catch {
                return false;
            }

            if (Platform.OS === 'web') {
                if (scrollRoot && typeof scrollRoot.scrollTop === 'number') {
                    try {
                        scrollRoot.scrollTop = initial;
                        const reachableTop = Math.min(initial, Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight));
                        return Math.abs(Number(scrollRoot.scrollTop) - reachableTop) <= 1;
                    } catch {
                        return false;
                    }
                }
                return false;
            }

            return true;
        }, [resolveWebScrollRoot]),
    });
    const onReviewListLoad = React.useCallback(() => {
        resolveWebScrollRoot();
        setReviewListLoaded(true);
        requestInitialScrollRestore();
    }, [resolveWebScrollRoot, requestInitialScrollRestore]);
    const onReviewListLayout = React.useCallback<NonNullable<ScrollViewProps['onLayout']>>((event) => {
        resolveWebScrollRoot();
        requestInitialScrollRestore();
        props.onLayout?.(event);
    }, [resolveWebScrollRoot, requestInitialScrollRestore, props.onLayout]);
    const onReviewListContentSizeChange = React.useCallback<NonNullable<ScrollViewProps['onContentSizeChange']>>((width, height) => {
        resolveWebScrollRoot();
        requestInitialScrollRestore();
        props.onContentSizeChange?.(width, height);
    }, [resolveWebScrollRoot, requestInitialScrollRestore, props.onContentSizeChange]);

    React.useEffect(() => {
        return () => {
            props.onScrollTopChange?.(lastScrollTopRef.current);
        };
    }, [props.onScrollTopChange]);

    const requestedDiffPaths = React.useMemo(() => resolveReviewDiffDemandPaths({
        findOpen, allKeys, expandedKeys, requestedPaths: prefetch.requestedPaths,
    }), [findOpen, allKeys, expandedKeys, prefetch.requestedPaths]);

    const { diffStateSource, retryDiff } = useChangedFilesReviewDiffLoading({
        active: diffDemandActive,
        sessionId,
        reviewScopeKey,
        isRepo: Boolean(snapshot?.repo.isRepo),
        reviewFiles: reviewListFiles,
        diffArea,
        tooLarge,
        selectedPath: '',
        snapshotSignature,
        diffCache: scmDiffCache,
        requestedPaths: requestedDiffPaths,
        maxConcurrency: prefetch.maxDiffLoadConcurrency,
        minRefetchMs: diffAutoRefreshIntervalMs,
        refreshToken: diffRefreshToken,
        providerDiffByPath: props.providerDiffByPath,
        fetchUnifiedDiffForPath: props.fetchUnifiedDiffForPath,
        normalizeError: plugin.errorNormalizer,
        fallbackError,
        findContext: findOpen,
        workspaceScope,
        capturedFileByPath,
    });

    const scrollToPath = React.useCallback((path: string) => {
        const index = pathToRowIndex.get(path);
        if (typeof index !== 'number') return;
        cancelInitialScrollRestore();
        setReveal({ key: path, index });
        // On web, animated programmatic scrolls can trigger subtle event/restore-state glitches in
        // some browsers / RN-web stacks. Focus navigation should be deterministic, so keep it
        // non-animated on web.
        listRef.current?.scrollToIndex({ index, animated: Platform.OS !== 'web', viewPosition: 0,
            ...(props.comparisonChrome?.indexPlacement === 'phone' ? { viewOffset: phoneControlHeight.value } : null) });
    }, [pathToRowIndex, phoneControlHeight, props.comparisonChrome?.indexPlacement, cancelInitialScrollRestore]);

    const navigationPaths = allKeys;
    const revealFindTarget = React.useCallback((target: ReviewFindTarget | null) => {
        setFindTarget((previous) => previous?.filePath === target?.filePath && previous?.lineId === target?.lineId ? previous : target);
        if (target) scrollToPath(target.filePath);
    }, [scrollToPath]);
    React.useEffect(() => reviewFind.connect({ paths: allKeys, binaryPaths: binaryReviewPaths, intraLineDiff, diffStateSource, reveal: revealFindTarget }),
        [reviewFind, allKeys, binaryReviewPaths, intraLineDiff, diffStateSource, revealFindTarget]);
    React.useEffect(() => { reviewFind.close(); }, [reviewFind, sessionId, changedFilesViewMode, diffArea]);
    React.useEffect(() => { if (props.activeReviewFile?.presented === false) reviewFind.close(); }, [reviewFind, props.activeReviewFile?.presented]);
    const findExpandedKeys = React.useMemo(() => findTarget && findOpen
        ? new Set([...expandedKeys, findTarget.filePath]) : expandedKeys, [expandedKeys, findTarget, findOpen]);
    const { highlightedPath, focus: focusReviewPath } = useChangedFilesReviewFocusPath({
        focusPath: props.focusPath ?? null,
        reviewFiles: reviewListFiles,
        expandPath,
        scrollToPath,
    });
    const [lineTarget, setLineTarget] = React.useState<Readonly<{ filePath: string; lineId: string }> | null>(null);
    React.useEffect(() => { setLineTarget(null); }, [sessionId, changedFilesViewMode, diffArea]);
    const visibleReviewPaths = React.useMemo(() => prefetch.viewableRowIndices.flatMap((index) => {
        const file = reviewListFiles[index];
        return file ? [file.fullPath] : [];
    }), [prefetch.viewableRowIndices, reviewListFiles]);
    const presentFileEvidence = props.comparisonChrome?.presentFileEvidence;
    React.useEffect(() => {
        if (!presentFileEvidence || props.activeReviewFile?.presented === false) return;
        for (const path of visibleReviewPaths) {
            if (expandedKeys.has(path)) presentFileEvidence(path);
        }
    }, [expandedKeys, presentFileEvidence, props.activeReviewFile?.presented, visibleReviewPaths]);
    const preferredReviewPath = findTarget?.filePath ?? lineTarget?.filePath ?? highlightedPath ?? props.focusPath ?? null;
    const activeReviewPath = preferredReviewPath && pathToRowIndex.has(preferredReviewPath) && (visibleReviewPaths.length === 0 || visibleReviewPaths.includes(preferredReviewPath))
        ? preferredReviewPath
        : (visibleReviewPaths[0] ?? navigationPaths[0] ?? null);
    const expandReviewPathRef = React.useRef(expandPath);
    expandReviewPathRef.current = expandPath;
    const focusLine = React.useCallback((target: Readonly<{ filePath: string; lineId: string }> | null) => {
        if (target) {
            setFindTarget(null);
            expandReviewPathRef.current(target.filePath);
        }
        setLineTarget(target);
    }, []);
    const focusFile = React.useCallback((path: string) => {
        setFindTarget(null);
        setLineTarget(null);
        focusReviewPath(path);
    }, [focusReviewPath]);

    React.useEffect(() => {
        setLineTarget((current) => current && current.filePath !== activeReviewPath ? null : current);
    }, [activeReviewPath]);

    const activeReviewFileKey = props.activeReviewFile?.key ?? null;
    const reviewNavigationKey = props.activeReviewFile?.navigationKey ?? null;
    const reviewPresenterId = React.useId();
    const activeReviewFilePresented = props.activeReviewFile?.presented === true;
    const canFocusPath = React.useCallback((path: string) => pathToRowIndex.has(path)
        || Boolean(snapshot && props.onLoadFile && diffArea === 'both' && !props.hideViewed),
    [pathToRowIndex, snapshot, props.onLoadFile, diffArea, props.hideViewed]);
    React.useEffect(() => {
        // The file owner publishes one selection, projected to the tab and its Git list. Restores
        // stay on the tab's comparison channel and never become scope-wide navigation requests.
        for (const key of [activeReviewFileKey, reviewNavigationKey]) {
            if (key) publishActiveReviewFile(key, { presented: activeReviewFilePresented, activePath: activeReviewPath, presenterId: reviewPresenterId, canFocusPath });
        }
    }, [activeReviewFileKey, reviewNavigationKey, activeReviewFilePresented, activeReviewPath, reviewPresenterId, canFocusPath]);
    React.useEffect(() => () => {
        for (const key of [activeReviewFileKey, reviewNavigationKey]) {
            if (key) publishActiveReviewFile(key, { presented: false, activePath: null, presenterId: reviewPresenterId });
        }
    }, [activeReviewFileKey, reviewNavigationKey, reviewPresenterId]);
    const activeReviewFileRequest = useActiveReviewFileRequest(activeReviewFileKey);
    const handledRequestNonceRef = React.useRef<number | null>(props.activeReviewFile?.externalLifecycle ? null : activeReviewFileRequest?.nonce ?? null);
    const requestedMissingPathRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        const path = activeReviewFileRequest?.comparison ? activeReviewPath : activeReviewFileRequest?.path ?? activeReviewPath;
        if (path && pathToRowIndex.has(path)) requestedMissingPathRef.current = null;
        else if (path && activeReviewFilePresented && snapshot && props.onLoadFile && requestedMissingPathRef.current !== path) {
            requestedMissingPathRef.current = path;
            void props.onLoadFile(path);
        }
        // The shared body first promotes a qualified request to its exact comparison.
        if (!activeReviewFileRequest || activeReviewFileRequest.comparison || !activeReviewFilePresented
            || handledRequestNonceRef.current === activeReviewFileRequest.nonce
            || !pathToRowIndex.has(activeReviewFileRequest.path)) return;
        handledRequestNonceRef.current = activeReviewFileRequest.nonce;
        if (activeReviewFileRequest.returning && initialScrollTop !== null) return;
        focusFile(activeReviewFileRequest.path);
    }, [activeReviewFileRequest, activeReviewFilePresented, activeReviewPath, focusFile, initialScrollTop, pathToRowIndex, snapshot, props.onLoadFile]);

    // Prefetch scheduling + viewability windowing is handled by useChangedFilesReviewPrefetch.

    const reviewViewportRef = React.useRef<View | null>(null);
    const onScrollToLine = useChangedFilesReviewLineScroll({
        viewportRef: reviewViewportRef,
        listRef,
        scrollTopRef: lastScrollTopRef,
    });

    const externalScrollView = React.useMemo<CodeLinesExternalScrollView>(() => ({
        viewportRef: reviewViewportRef,
        offsetRef: lastScrollTopRef,
        scrollRef: { current: { scrollTo: ({ y, animated }) => {
            listRef.current?.scrollToOffset({ offset: y ?? 0, animated });
        } } },
    }), []);

    const hunkNotes = React.useMemo(() => props.comparisonChrome?.renderHunkNotes ? {
        placement: props.comparisonChrome.indexPlacement === 'rail' ? 'column' as const : 'inline' as const,
        columnWidth: props.comparisonChrome.hunkNotesColumnWidth ?? 0,
        render: props.comparisonChrome.renderHunkNotes,
        matches: props.comparisonChrome.matchesHunkEvidence,
        lineCaptions: props.comparisonChrome.renderLineCaptions ?? undefined,
    } : null, [props.comparisonChrome?.matchesHunkEvidence, props.comparisonChrome?.renderHunkNotes, props.comparisonChrome?.renderLineCaptions, props.comparisonChrome?.indexPlacement,
        props.comparisonChrome?.hunkNotesColumnWidth]);
    const reviewDiffs = React.useSyncExternalStore(
        React.useCallback(listener => reviewEnabled ? diffStateSource.subscribeAll(listener) : () => {}, [reviewEnabled, diffStateSource]),
        React.useCallback(() => reviewEnabled ? diffStateSource.getSnapshot() : null, [reviewEnabled, diffStateSource]),
        () => null,
    );
    const activeReadOnlyDiff = React.useSyncExternalStore(
        React.useCallback(listener => !reviewEnabled && activeReviewPath ? diffStateSource.subscribe(activeReviewPath, listener) : () => {},
            [reviewEnabled, activeReviewPath, diffStateSource]),
        React.useCallback(() => !reviewEnabled && activeReviewPath ? diffStateSource.getDiffState(activeReviewPath) : null,
            [reviewEnabled, activeReviewPath, diffStateSource]),
        () => null,
    );
    const publishedControllerFiles = React.useRef<readonly LiveReviewFile[] | undefined>(undefined);
    const reviewControllerFiles = React.useMemo(() => publishedControllerFiles.current = buildLiveReviewFiles(
        publishedControllerFiles.current, navigationPaths, reviewDiffs), [navigationPaths, reviewDiffs]);
    const activeDiff = activeReviewPath ? capturedComparison
        ? capturedFileByPath?.get(activeReviewPath)?.evidence
        : reviewDiffs?.get(activeReviewPath)?.diff ?? activeReadOnlyDiff?.diff : null;
    const activeUnifiedDiff = typeof activeDiff === 'string' ? activeDiff
        : activeDiff?.state === 'available' ? activeDiff.unifiedDiff : '';
    const controller = useHunkReviewController({
        ...props.hunkReview,
        fileViewed,
        enabled: reviewEnabled,
        active: props.hunkReview?.active !== false && props.activeReviewFile?.presented !== false,
        source: props.hunkReview?.source ?? { kind: 'live', root: workspaceScope?.rootPath ?? '' },
        host: props.hunkReview?.host ?? null, serverId: props.hunkReview?.serverId ?? null,
        path: activeReviewPath ?? '', unifiedDiff: activeUnifiedDiff, liveFiles: reviewControllerFiles, fileIndex: reviewFileIndex,
        liveEntries: snapshot?.entries,
        capturedFileByPath,
        onNavigate: cursor => {
            const file = capturedFileByPath?.get(cursor.path);
            const diff = file ? file.evidence : diffStateSource.getDiffState(cursor.path).diff;
            const unifiedDiff = typeof diff === 'string' ? diff : diff?.state === 'available' ? diff.unifiedDiff : '';
            const destination = buildDiffHunkTable({ mode: 'unified', filePath: cursor.path, unifiedDiff,
                ...(file ? { reviewUnits: buildScmFileReviewUnits({ ...file, evidence: { state: 'available', unifiedDiff } }) } : {}) }).hunks
                .find(hunk => hunk.key === cursor.key);
            if (cursor.path !== activeReviewPath) focusFile(cursor.path);
            if (destination) focusLine({ filePath: cursor.path, lineId: destination.revealLineId });
        },
    });
    const { hunksForPath, reviewUnitsForPath, fileReviewForPath } = controller;
    const capturedReview = capturedComparison !== null;
    const hunkReviewModels = React.useMemo(() => reviewEnabled
        ? { hunksForPath, reviewUnitsForPath: capturedReview ? reviewUnitsForPath : undefined, fileReviewForPath } : undefined,
    [reviewEnabled, capturedReview, hunksForPath, reviewUnitsForPath, fileReviewForPath]);
    const hunkReviewSource = useHunkReviewSource(hunkReviewModels);
    const renderDiffBlock = useChangedFilesReviewDiffBlockRenderer({
        hunkNotes,
        evidenceOnly: props.evidenceOnly,
        externalScrollView: Platform.OS === 'web' ? undefined : externalScrollView,
        onScrollToLine,
        lineTarget: findTarget ?? lineTarget,
        findModel: reviewFind,
        findActive: findOpen,
        theme,
        sessionId,
        workspaceScope,
        diffStateSource,
        onRetryDiff: retryDiff,
        reviewCommentsEnabled,
        reviewCommentDrafts,
        reviewComments: props.reviewComments,
        capturedFileByPath,
        onUpsertReviewCommentDraft: props.onUpsertReviewCommentDraft,
        onDeleteReviewCommentDraft: props.onDeleteReviewCommentDraft,
        onReviewCommentError: props.onReviewCommentError,
        flat: Boolean(props.comparisonChrome),
        hunkReviewSource,
    });

    const onFilePressPinned = props.onFilePressPinned;
    const fileSourceLink = props.fileSourceLink ?? null;
    const onToggleSelectionForFile = props.onToggleSelectionForFile;
    const renderFileActions = props.renderFileActions;
    const renderFileTrailingActions = props.renderFileTrailingActions;

    const detailsHeader = props.detailsHeader ?? null;
    // A large change needs its file list most: diffs open on demand past maxFiles, but every file stays listed.
    // A comparison view lists them in its own rail or stream whether or not it is a Details tab (captured comparisons never are).
    const showIndex = (detailsHeader !== null || props.comparisonChrome != null) && reviewListFiles.length > 0;
    // Only the index reads these, so a review drawn without it keeps a stable list header.
    const indexFiles = showIndex ? reviewListFiles : NO_INDEX_FILES;
    const indexDrafts = showIndex ? props.reviewCommentDrafts : undefined;
    const commentCountByPath = React.useMemo(() => {
        const counts = new Map<string, number>();
        for (const draft of indexDrafts ?? []) {
            counts.set(draft.filePath, (counts.get(draft.filePath) ?? 0) + 1);
        }
        for (const comment of props.reviewComments ?? []) {
            if (comment.parentCommentId || !('filePath' in comment.anchor)) continue;
            const path = comment.anchor.filePath;
            counts.set(path, (counts.get(path) ?? 0) + 1);
        }
        return counts;
    }, [indexDrafts, props.reviewComments]);
    const indexRenderCommitToggle = showIndex ? props.renderFileActions ?? null : null;
    const onIndexFocusPath = focusFile;

    const comparisonChrome = props.comparisonChrome ?? null;
    const indexInRail = comparisonChrome?.indexPlacement === 'rail';
    // Hide viewed says what it hid: under the rail's list, or at the head of the list where there is no rail or
    // where it emptied the list, never only inside a file dropdown that may be closed.
    const railIndexFooter = indexInRail && hiddenViewedLine && reviewFileEntries.length > 0 ? <>{hiddenViewedLine}{pagingFooter}</> : pagingFooter;
    const headerHiddenViewedLine = hiddenViewedLine && (!indexInRail || reviewFileEntries.length === 0) ? hiddenViewedLine : null;
    const phoneFileControl = comparisonChrome?.indexPlacement === 'phone' && reviewListFiles.length > 0;
    // A stream comparison is its own list: the files float in a widget over the diffs instead of heading them.
    const indexFloating = comparisonChrome?.indexPlacement === 'stream' && showIndex;
    const phoneHeaderSpaceStyle = phoneFileControl ? phoneControlSpace : null;
    const renderComparisonHeader = comparisonChrome?.renderHeader ?? null;
    // The line belongs beside the count it qualifies; a header with no files to count draws none, so the list says it.
    const notShownInHeader = renderComparisonHeader !== null && coverage.fileCount > 0;
    const listNotShownLine = notShownInHeader ? null : notShownLine;
    // The source's Viewed facts (GitHub): one count in the header, one mark per file header row.
    const setFileViewed = controller.setFileViewed;
    const viewedTotal = props.fileViewedTotal ?? coverage.fileCount;
    const localViewedProgress = props.localViewedProgress;
    const viewedFilter = props.viewedFilter;
    const forgeChangeCount = React.useSyncExternalStore(
        React.useCallback(listener => {
            if (!fileViewed?.getChangedSinceViewedCount || !fileViewedActive) return () => {};
            const releaseChanges = fileViewed.subscribeChanges(listener);
            const releaseStatus = fileViewed.subscribeStatus(listener);
            return () => { releaseChanges(); releaseStatus(); };
        }, [fileViewed, fileViewedActive]),
        React.useCallback(() => fileViewed?.getChangedSinceViewedCount?.() ?? 0, [fileViewed]),
        () => 0,
    );
    const changedSinceViewedCount = props.localChangedSinceViewedCount ?? forgeChangeCount;
    const streamHeader = React.useMemo(
        () => (renderComparisonHeader ? renderComparisonHeader(coverage, { viewed: fileViewed
            ? <ReviewFileViewedFact source={fileViewed} total={viewedTotal} />
            : localViewedProgress === undefined ? null : <ScmFilesViewedCount progress={localViewedProgress} />,
            viewedFilter, changedSinceViewedCount, notShown: notShownInHeader ? notShownLine : null }) : null),
        [coverage, renderComparisonHeader, fileViewed, viewedTotal, localViewedProgress, viewedFilter, changedSinceViewedCount, notShownInHeader, notShownLine],
    );
    // The stream's index rows are the list's own leading rows (one scroll; only rows on screen mount).
    // While any of them is on screen the index is still in view; the jump menu takes over past it.
    const [indexRowsViewable, setIndexRowsViewable] = React.useState(true);
    const streamIndexRows = useChangedFilesReviewIndexLeadingRows({
        enabled: showIndex && !indexInRail && !phoneFileControl && !indexFloating,
        renderRowAccessory: comparisonChrome?.renderIndexAccessory ?? null,
        findModel: reviewFind,
        files: indexFiles,
        activePath: null,
        commentCountByPath,
        onFocusPath: onIndexFocusPath,
        activeReviewFileKey: props.activeReviewFile?.key ?? null,
        renderCommitToggle: indexRenderCommitToggle,
        placement: comparisonChrome ? 'comparisonStream' : 'stream',
        onViewableChange: setIndexRowsViewable,
    });
    const indexRowsInList = streamIndexRows.leadingRows != null;
    const ListHeaderComponent = React.useCallback(() => {
        return (
            <View>
                {phoneFileControl ? <><View onLayout={onPhoneHeaderLayout}>{streamHeader}</View><Animated.View style={phoneHeaderSpaceStyle} /></> : streamHeader}
                {showIndex && !indexInRail && !phoneFileControl && !indexFloating ? (
                    <ChangedFilesReviewIndex
                        renderRowAccessory={comparisonChrome?.renderIndexAccessory ?? null}
                        findModel={reviewFind}
                        files={indexFiles}
                        totalFiles={coverage.fileCount}
                        activePath={null}
                        commentCountByPath={commentCountByPath}
                        onFocusPath={onIndexFocusPath}
                        activeReviewFileKey={props.activeReviewFile?.key ?? null}
                        renderCommitToggle={indexRenderCommitToggle}
                        onLayout={onIndexLayout}
                        {...(comparisonChrome ? { placement: 'comparisonStream' as const, rootPath: comparisonChrome.rootPath ?? snapshot?.repo.rootPath ?? null } : null)}
                    />
                ) : null}
                {listNotShownLine ? <ScmComparisonHeaderEdge stacked={comparisonChrome?.indexPlacement === 'phone'}>
                    <View style={{ paddingVertical: theme.space.s8 }}>{listNotShownLine}</View></ScmComparisonHeaderEdge> : null}
                {headerHiddenViewedLine ? <ScmComparisonHeaderEdge stacked={phoneFileControl || comparisonChrome?.indexPlacement === 'phone'}>
                    {headerHiddenViewedLine}</ScmComparisonHeaderEdge> : null}
                {reviewFiles.length === 0 && !hasMoreFiles && !(changedFilesViewMode === 'turn_checkpoint' && turnCheckpointMetadata?.contentConfidence === 'unavailable') && (
                    // Nothing to review is one calm state, like the pane's other empty states, not a caption under a header.
                    props.emptyState ?? <SurfaceStateCard testID="changed-files-review-empty" kind="empty" iconName="git-diff"
                        title={t(resolveChangedFilesEmptyStateTranslationKey(changedFilesViewMode))}
                        reason={t('files.noChangesPurpose')} />
                )}

                {(props.evidenceOnly || changedFilesViewMode === 'turn' || changedFilesViewMode === 'turn_checkpoint') && turnCheckpointMetadata && (
                    <View
                        style={{
                            backgroundColor: theme.colors.surface.inset,
                            paddingHorizontal: theme.space.s16,
                            paddingVertical: theme.space.s12,
                            borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
                            borderBottomColor: theme.colors.border.default,
                        }}
                    >
                        <Text style={{ ...Typography.variant('meta'), color: theme.colors.text.secondary,  }}>
                            {checkpointAttributionDescription(turnCheckpointMetadata)}
                        </Text>
                    </View>
                )}


            </View>
        );
    }, [
        changedFilesViewMode,
        diffArea,
        diffConfig.availableModes,
        diffAreaLabels,
        reviewFiles.length,
        coverage.fileCount,
        hasMoreFiles,
        props.emptyState,
        props.evidenceOnly,
        headerHiddenViewedLine,
        listNotShownLine,
        setDiffArea,
        theme.colors.border.default,
        theme.colors.surface.inset,
        theme.colors.text.secondary,
        tooLarge,
        turnCheckpointMetadata,
        showIndex,
        indexFiles,
        commentCountByPath,
        showIndex ? onIndexFocusPath : null,
        indexRenderCommitToggle,
        onIndexLayout,
        props.activeReviewFile?.key,
        streamHeader,
        indexInRail,
        indexFloating,
        phoneFileControl,
        onPhoneHeaderLayout,
        phoneHeaderSpaceStyle,
        comparisonChrome,
        snapshot?.repo.rootPath,
    ]);

    const hasComparisonChrome = comparisonChrome !== null;
    const showSectionHeaders = changedFilesViewMode !== 'repository'
        && !((props.toolbarLeading || hasComparisonChrome) && sections.length === 1);
    const renderBeforeFileRow = React.useCallback<NonNullable<DiffFilesListViewProps<ReviewListFile>['renderBeforeFileRow']>>(({ file }) => {
        if (!showSectionHeaders || !file.sectionTitle) return null;
        return (
            <ChangedFilesSectionHeader theme={theme} color={theme.colors.text.secondary}>
                {file.sectionTitle}
            </ChangedFilesSectionHeader>
        );
    }, [showSectionHeaders, theme]);

    const attributedEntriesByPath = React.useMemo(() => {
        const entries = changedFilesViewMode === 'session' ? sessionAttributedFiles
            : changedFilesViewMode === 'turn_agent_reported' ? turnAgentReportedFiles
            : changedFilesViewMode === 'turn_checkpoint' ? turnCheckpointFiles
            : changedFilesViewMode === 'turn' || props.evidenceOnly ? turnAttributedFiles : [];
        return new Map(entries.map((entry) => [entry.file.fullPath, entry]));
    }, [changedFilesViewMode, sessionAttributedFiles, turnAgentReportedFiles, turnCheckpointFiles, turnAttributedFiles, props.evidenceOnly]);

    // The list consumes each file's facts directly. A repository update replaces only changed
    // entries rather than making a renderer close over the entire metadata/attribution inventory.
    const publishedFiles = React.useRef<readonly ReviewListFile[]>([]);
    const diffFiles = React.useMemo(() => {
        const incoming: ReviewListFile[] = reviewFileEntries.map((entry, index) => {
            // Only image previews consume a revision identity. Text diffs update through the diff store.
            const viewer = resolveFileViewerKind({ path: entry.key, isBinaryContent: entry.file.isBinary });
            const hasPreview = viewer.kind === 'image' || viewer.kind === 'svg' || viewer.kind === 'pdf';
            const hasMediaFacts = hasPreview || viewer.kind === 'audio' || viewer.kind === 'video';
            const capturedFile = hasMediaFacts ? capturedFileByPath?.get(entry.key) : undefined;
            const workingEntry = hasMediaFacts ? entryDeltaByPath.get(entry.key) : undefined;
            const imageSignature = hasPreview ? workingEntry && snapshot
                ? buildScmFileDiffSnapshotSignature(snapshot, workingEntry) : snapshotSignature : null;
            const imageCompare: ReviewListFile['imageCompare'] = capturedComparison
                ? capturedFile ? { kind: 'captured', file: capturedFile, comparisonId: capturedComparison.id } : null
                : workingEntry ? { kind: 'workingTree', changeKind: workingEntry.kind, previousPath: workingEntry.previousPath, area: diffArea, signature: imageSignature } : null;
            return {
                key: entry.key,
                filePath: entry.key,
                isComplete: entry.file.isComplete,
                added: entry.file.linesAdded,
                removed: entry.file.linesRemoved,
                kind: entry.file.status === 'added' || entry.file.status === 'untracked' ? 'new'
                    : entry.file.status === 'deleted' ? 'deleted' : entry.file.status === 'renamed' ? 'renamed' : undefined,
                reviewFile: entry.file,
                showDivider: reviewFileEntries[index + 1]?.sectionKey === entry.sectionKey,
                sectionTitle: showSectionHeaders && entry.indexInSection === 0 ? entry.sectionTitle : undefined,
                attribution: attributedEntriesByPath.get(entry.file.fullPath),
                imageCompare,
                snapshotSignature: imageSignature,
            };
        });
        return publishedFiles.current = retainKeyedRows(publishedFiles.current, incoming, file => file.key);
    }, [reviewFileEntries, attributedEntriesByPath, showSectionHeaders,
        capturedComparison, capturedFileByPath, entryDeltaByPath, snapshot, snapshotSignature, diffArea]);

    const renderFileRow = React.useCallback<NonNullable<DiffFilesListViewProps<ReviewListFile>['renderFileRow']>>((params) => {
        const file = params.file.reviewFile;
        const attributed = params.file.attribution;
        const safePath = toTestIdSafeValue(file.fullPath);
        const collapseControl = (
            <HappierPressable
                testID={`scm-change-collapse-${safePath}`}
                accessibilityRole="button"
                accessibilityLabel={`${t(params.expanded ? 'common.collapse' : 'common.expand')}: ${file.fullPath}`}
                expanded={params.expanded}
                onPress={params.onToggleExpanded}
            >
                <DisclosureCaret expanded={params.expanded} size={12} />
            </HappierPressable>
        );

        const stopPropagationIfPossible = (event: unknown) => {
            const maybeEvent: any = event as any;
            try { maybeEvent?.stopPropagation?.(); } catch {}
            try { maybeEvent?.nativeEvent?.stopPropagation?.(); } catch {}
        };

        const openFileTestId = `scm-change-open-file-${safePath}`;
        const onOpenFile = (event: unknown) => {
            stopPropagationIfPossible(event);
            deferOnWeb(() => onFilePress(file));
        };
        const openFileButton = props.evidenceOnly ? null :
            Platform.OS === 'web'
                ? (
                    <ViewWithClick
                        testID={openFileTestId}
                        accessibilityRole="button"
                        accessibilityLabel={t('common.open')}
                        onClick={onOpenFile}
                        onKeyDown={(event: any) => {
                            const key = String(event?.key ?? '');
                            if (key !== 'Enter' && key !== ' ') return;
                            onOpenFile(event);
                        }}
                        tabIndex={0}
                        style={{ paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s6 }}
                    >
                        <Icon name="arrow-square-out" size={14} color={theme.colors.text.secondary} />
                    </ViewWithClick>
                )
                : (
                    <Pressable
                        testID={openFileTestId}
                        onPress={onOpenFile as any}
                        style={{ paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s6 }}
                        accessibilityRole="button"
                        accessibilityLabel={t('common.open')}
                    >
                        <Icon name="arrow-square-out" size={14} color={theme.colors.text.secondary} />
                    </Pressable>
                );

        const rightElement = (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 }}>
                <ChangedFilesReviewFindCount model={reviewFind} path={file.fullPath} />
                {renderFileActions ? renderFileActions(file) : null}
                {renderFileTrailingActions ? renderFileTrailingActions(file) : null}
                {openFileButton}
                <ReviewFileActionsMenu filePath={file.fullPath} sourceLink={fileSourceLink?.(file.fullPath) ?? null}
                    reviewSource={hunkReviewSource}
                    onOpenFile={props.evidenceOnly ? undefined : () => deferOnWeb(() => onFilePress(file))} />
            </View>
        );

        if (hasComparisonChrome) {
            // The comparison stream's file header (lab WT8): chevron, file icon, folder and name, counts,
            // then the file's controls and evidence disclosure.
            const qualification = attributed ? sessionAttributedFileAccessibilityQualification(attributed) : undefined;
            return (
                <ScmChangeRow
                    theme={theme}
                    file={file}
                    layout="inline"
                    density="compact"
                    showChangeMark={false}
                    tag={resolveScmChangePathTag(file.fullPath)}
                    accessibilityQualification={qualification}
                    highlighted={highlightedPath === file.fullPath}
                    leadingElement={(
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 }}>
                            {collapseControl}
                            <FileIcon fileName={file.fileName} size={16} />
                        </View>
                    )}
                    trailingElement={(
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 }}>
                            <ChangedFilesReviewFindCount model={reviewFind} path={file.fullPath} />
                            {attributed ? <ChangedFileEvidenceDisclosure
                                entry={attributed} triggerTestID={`scm-review-attribution-${safePath}`}
                                triggerIcon={<Icon name="info" size={14} color={theme.colors.text.tertiary} />}
                            /> : null}
                            {renderFileActions ? renderFileActions(file) : null}
                            {renderFileTrailingActions ? renderFileTrailingActions(file) : null}
                            <ReviewFileActionsMenu filePath={file.fullPath} sourceLink={fileSourceLink?.(file.fullPath) ?? null}
                                reviewSource={hunkReviewSource}
                                onOpenFile={props.evidenceOnly ? undefined : () => deferOnWeb(() => onFilePress(file))} />
                            {fileViewed ? <ReviewRowFileViewedMark source={fileViewed} path={file.fullPath} setFileViewed={setFileViewed} /> : null}
                        </View>
                    )}
                    onPressPinned={onFilePressPinned ? () => deferOnWeb(() => onFilePressPinned(file)) : undefined}
                    onToggleSelection={onToggleSelectionForFile ? () => onToggleSelectionForFile(file) : undefined}
                    showDivider={false}
                    onPress={params.onToggleExpanded}
                />
            );
        }

        return (
            <View>
            <ScmChangeRow
                theme={theme}
                file={file}
                layout="inline"
                showChangeMark={false}
                leadingElement={(
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 }}>
                        {collapseControl}
                        <FileIcon fileName={file.fileName} size={16} appearance="line" />
                    </View>
                )}
                accessibilityQualification={attributed
                    ? sessionAttributedFileAccessibilityQualification(attributed)
                    : undefined}
                density={rowDensity}
                highlighted={highlightedPath === file.fullPath}
                onPressPinned={
                    onFilePressPinned
                        ? () => deferOnWeb(() => onFilePressPinned(file))
                        : undefined
                }
                onToggleSelection={onToggleSelectionForFile ? () => onToggleSelectionForFile(file) : undefined}
                trailingElement={rightElement}
                showDivider={params.file.showDivider}
                onPress={params.onToggleExpanded}
            />
            {attributed ? <ChangedFileEvidenceDisclosure entry={attributed} /> : null}
            </View>
        );
    }, [
        onFilePressPinned,
        onFilePress,
        onToggleSelectionForFile,
        renderFileActions,
        renderFileTrailingActions,
        rowDensity,
        theme,
        hasComparisonChrome,
        props.evidenceOnly,
        highlightedPath,
        fileViewed,
        setFileViewed,
        hunkReviewSource,
        fileSourceLink,
    ]);

    const renderFileNotes = props.comparisonChrome?.renderFileNotes ?? null;
    const notesPlacement = props.comparisonChrome?.indexPlacement === 'rail' ? 'column' as const : 'inline' as const;
    const renderInlineUnifiedDiff = React.useCallback<NonNullable<DiffFilesListViewProps<ReviewListFile>['renderInlineUnifiedDiff']>>(({ file, presentationStyleOverride }) => {
        const path = typeof file.filePath === 'string' ? file.filePath : String(file.key ?? '');
        const block = <ReviewListDiff file={file} render={renderDiffBlock} presentationStyleOverride={presentationStyleOverride}
            onFilePress={props.evidenceOnly ? undefined : onFilePress} />;
        const notes = renderFileNotes ? renderFileNotes(path, notesPlacement) : null;
        if (!notes) return block;
        if (notesPlacement === 'inline') return <View>{notes}{block}</View>;
        return (
            <View style={{ flexDirection: 'row' }}>
                <View style={{ flex: 1, minWidth: 0 }}>{block}</View>
                {notes}
            </View>
        );
    }, [notesPlacement, renderDiffBlock, renderFileNotes, onFilePress, props.evidenceOnly]);

    const reviewMeta: DetailsTabHeaderMetaFact[] = [
        { key: 'files', text: t('detailsSurface.review.files', { count: coverage.fileCount }), testID: 'scm-review-count-files' },
    ];
    if (coverage.added > 0 || coverage.removed > 0) {
        reviewMeta.push({ key: 'stat', kind: 'diffStat', added: coverage.added, removed: coverage.removed });
    }
    const isSelectedForCommit = detailsHeader?.isSelectedForCommit ?? null;
    const nextCommitCount = isSelectedForCommit ? reviewListFiles.filter((file) => isSelectedForCommit(file)).length : 0;
    if (nextCommitCount > 0) {
        reviewMeta.push({ key: 'commit', text: t('detailsSurface.review.nextCommit', { count: nextCommitCount }), testID: 'scm-review-count-commit' });
    }
    if (snapshot && typeof snapshot.fetchedAt === 'number' && snapshot.fetchedAt > 0) {
        reviewMeta.push({ key: 'asOf', text: t('surfaceState.asOf', { time: formatAsOfTime(snapshot.fetchedAt) }), tone: 'muted' });
    }
    const activeIndex = activeReviewPath ? pathToRowIndex.get(activeReviewPath) ?? -1 : -1;
    // Comparison chrome has its own file control; only the Details header consumes this jump menu.
    const showJump = navigationPaths.length > 1 && (!showIndex || (!indexInRail && !indexFloating && (indexRowsInList ? !indexRowsViewable : scrolledPastIndex)));
    const jumpItems = !comparisonChrome && detailsHeader && showJump ? navigationPaths.map((path, index) => ({
        id: path,
        label: `${index + 1} / ${navigationPaths.length}  ${path.split('/').pop() ?? path}`,
    })) : [];
    const chromeStyles = changedFilesReviewChromeStyles(theme);
    // With the file list in a rail it never scrolls away, so the jump menu is only for the stream list.

    const reviewDisplayActions = (
        <>
            <ChangedFilesReviewFindButton surfaceId={findSurfaceId} />
            {Platform.OS === 'web' ? <DiffPresentationStyleToggleButton size={16} presentation="segmented" /> : null}
            <WrapLinesToggleButton />
            {tooLarge && reviewFiles.length > 0 ? (
                <Tooltip label={t('files.reviewLargeDiffOneAtATime')} testID="scm-review-large-diff-info" style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="info" size={16} color={theme.colors.text.secondary} />
                </Tooltip>
            ) : null}
        </>
    );
    const reviewNavigationControls = (
        <>
            {props.evidenceOnly ? null : <ChangedFilesReviewDiffAreaSelector
                theme={theme}
                diffArea={diffArea}
                availableModes={diffConfig.availableModes}
                labels={diffAreaLabels}
                onChange={setDiffArea}
                inline
            />}
            {showJump ? (
                <SelectionListFilterChip filter={{
                    id: 'scm-review-jump',
                    testID: 'scm-review-jump',
                    label: t('detailsSurface.review.jumpA11y'),
                    options: jumpItems,
                    selectedId: activeIndex >= 0 ? navigationPaths[activeIndex] : navigationPaths[0] ?? null,
                    onChange: focusFile,
                }} />
            ) : null}
            <ChangedFilesReviewNavigation
                paths={navigationPaths}
                activePath={activeReviewPath}
                controller={controller}
            />
        </>
    );

    // The comparison bar holds only the lab's controls (WT8): the scope, its actions and a ⋯ with Review's
    // display choices; J / K moves changes and Shift moves files (hinted in the rail).
    const comparisonDisplayActions = <><ChangedFilesReviewFindButton surfaceId={findSurfaceId} interactiveTargetGapPx={SCM_COMPARISON_ACTIONS_GAP_PX} /><ChangedFilesReviewMoreMenu interactiveTargetGapPx={SCM_COMPARISON_ACTIONS_GAP_PX} diffArea={diffArea} availableDiffAreas={diffConfig.availableModes}
        diffAreaLabels={diffAreaLabels} onDiffArea={setDiffArea} leadingSections={comparisonChrome?.menuSections} /></>;
    const comparisonKeyboardShortcuts = <ReviewKeyboardBindings enabled={props.activeReviewFile?.presented !== false}
        controller={props.hunkReview ? controller : {
            next: controller.next, previous: controller.previous, nextFile: controller.nextFile, previousFile: controller.previousFile,
        }} containsFocus={props.keyboardContainsFocus} />;
    // A phone has one comparison menu: Find and the display choices are rows of it, not a row of buttons in it.
    const findRuntime = useFindSurfaceRuntime();
    const displayMenu = useChangedFilesReviewDisplayMenu({ diffArea, availableDiffAreas: diffConfig.availableModes,
        diffAreaLabels, onDiffArea: setDiffArea });
    // The review header's `⋯` also carries what its pane lends (a phone group's other pages, close).
    const lentMenuSection = useLentHeaderMenuSection();
    const comparisonMenuSections: readonly ScmComparisonMenuSection[] = [
        { id: 'find', items: [{ id: 'open', testID: 'scm-review-find', title: t('find.surface.changes'),
            icon: <Icon name="magnifying-glass" size={16} color={theme.colors.text.secondary} /> }],
            onSelect: () => { findRuntime.open(findSurfaceId); } },
        { id: 'display', title: t('settingsAppearance.display'), items: displayMenu.items, onSelect: displayMenu.select },
    ];
    // A bar that would hold only Review's own Find and display menu folds into the floating file widget's ⋯.
    const comparisonBarLeading = comparisonChrome && !comparisonChrome.renderBar ? comparisonChrome.renderBarLeading(coverage) : null;
    const barFoldsIntoWidget = indexFloating && comparisonChrome !== null && !comparisonChrome.renderBar
        && comparisonBarLeading == null && comparisonChrome.barTrailing == null;
    const detailsHeaderElement = comparisonChrome?.renderBar ? <>
        {comparisonChrome.renderBar(coverage, null, comparisonMenuSections)}
    </> : barFoldsIntoWidget ? <></> : comparisonChrome ? (
        <ScmComparisonBar
            leading={comparisonBarLeading}
            trailing={(
                <>
                    {comparisonChrome.barTrailing ?? null}
                    {comparisonDisplayActions}
                </>
            )}
        />
    ) : detailsHeader ? (
        <DetailsTabHeader
            testID="scm-review-header"
            title={t('detailsSurface.review.title')}
            leading={<Icon name="file-text" size={20} color={theme.colors.text.secondary} />}
            meta={reviewMeta}
            actions={(
                <View testID="scm-review-toolbar" style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 }}>
                    {props.toolbarLeading}
                    {reviewDisplayActions}
                </View>
            )}
            controls={reviewNavigationControls}
            menu={<ChangedFilesReviewMoreMenu diffArea={diffArea} availableDiffAreas={diffConfig.availableModes} diffAreaLabels={diffAreaLabels} onDiffArea={setDiffArea}
                trailingSections={lentMenuSection ? [lentMenuSection] : undefined} />}
        />
    ) : null;

    return (
        <View ref={findSurfaceRef} collapsable={false} style={{ flex: 1, minHeight: 0 }}>
            {comparisonKeyboardShortcuts}
            {detailsHeaderElement ?? (
            <HorizontalScrollableRow testID="scm-review-toolbar" fadeColor={theme.colors.surface.base ?? theme.colors.surface.inset} indicatorColor={theme.colors.text.secondary} containerStyle={{ flexGrow: 0, flexShrink: 0 }} contentStyle={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s4 }}>
                {props.toolbarLeading}
                <ChangedFilesReviewFindButton surfaceId={findSurfaceId} />
                {props.evidenceOnly ? null : <ChangedFilesReviewDiffAreaSelector
                    theme={theme}
                    diffArea={diffArea}
                    availableModes={diffConfig.availableModes}
                    labels={diffAreaLabels}
                    onChange={setDiffArea}
                    inline
                />}

            <ChangedFilesReviewNavigation
                paths={navigationPaths}
                activePath={activeReviewPath}
                controller={controller}
            />
                <WrapLinesToggleButton />
                {tooLarge && reviewFiles.length > 0 ? (
                    <Tooltip label={t('files.reviewLargeDiffOneAtATime')} testID="scm-review-large-diff-info" style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="info" size={16} color={theme.colors.text.secondary} />
                    </Tooltip>
                ) : null}
            </HorizontalScrollableRow>
            )}
            {comparisonChrome?.belowBar ?? null}
            <View style={{ flex: 1, minHeight: 0, flexDirection: indexInRail && showIndex ? 'row' : 'column' }}>
            {indexInRail && showIndex ? (
                <View testID="scm-comparison-rail" style={chromeStyles.rail}>
                    <ChangedFilesReviewIndex
                        renderRowAccessory={comparisonChrome?.renderIndexAccessory ?? null}
                        findModel={reviewFind}
                        files={indexFiles}
                        totalFiles={coverage.fileCount}
                        onScroll={handleIndexScroll}
                        listFooter={railIndexFooter}
                        activePath={null}
                        commentCountByPath={commentCountByPath}
                        onFocusPath={onIndexFocusPath}
                        activeReviewFileKey={props.activeReviewFile?.key ?? null}
                        renderCommitToggle={indexRenderCommitToggle}
                        placement="rail"
                        rootPath={comparisonChrome?.rootPath ?? snapshot?.repo.rootPath ?? null}
                    />
                </View>
            ) : null}
            <View ref={reviewViewportRef} collapsable={false} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
                <ChangedFilesReviewIndexRowsScope rows={streamIndexRows.rows}>
                <ReviewFileViewedActiveContext.Provider value={fileViewedActive}>
                <DiffFilesListView
                    ref={listRef as any}
                    testID="scm-review-list"
                    files={diffFiles}
                    expandedKeys={findExpandedKeys}
                    onToggleExpanded={toggleCollapsedPreservingWebScroll}
                    canRenderInlineDiffs={true}
                    wrapLines={effectiveWrapLines}
                    showLineNumbers={effectiveShowLineNumbers}
                    showPrefix={effectiveShowLineNumbers}
                    virtualizeFileList
                    drawDistanceMultiplier={REVIEW_DIFF_LIST_DRAW_DISTANCE_MULTIPLIER}
                    inlineDiffContainerVariant="none"
                    renderBeforeFileRow={renderBeforeFileRow as any}
                    renderFileRow={renderFileRow}
                    renderInlineUnifiedDiff={renderInlineUnifiedDiff as any}
                    ListHeaderComponent={ListHeaderComponent as any}
                    leadingRows={streamIndexRows.leadingRows}
                    ListFooterComponent={pagingFooter || props.bottomInsetPx ? <View>{pagingFooter}<View style={{ height: props.bottomInsetPx ?? 0 }} /></View> : undefined}
                    onScroll={handleScroll}
                    onLayout={onReviewListLayout}
                    onLoad={onReviewListLoad}
                    onContentSizeChange={onReviewListContentSizeChange}
                    onViewableItemsChanged={prefetch.onViewableItemsChanged as any}
                    scrollEventThrottle={16}
                />
                </ReviewFileViewedActiveContext.Provider>
                </ChangedFilesReviewIndexRowsScope>
                {indexFloating ? (
                    <ChangedFilesReviewFileWidget
                        files={indexFiles}
                        totalFiles={coverage.fileCount}
                        maxWidthPx={CHANGED_FILES_REVIEW_RAIL_WIDTH_PX}
                        findModel={reviewFind}
                        activeReviewFileKey={props.activeReviewFile?.key ?? null}
                        commentCountByPath={commentCountByPath}
                        onFocusPath={onIndexFocusPath}
                        renderCommitToggle={indexRenderCommitToggle}
                        renderRowAccessory={comparisonChrome?.renderIndexAccessory ?? null}
                        rootPath={comparisonChrome?.rootPath ?? snapshot?.repo.rootPath ?? null}
                        listFooter={pagingFooter}
                        menu={barFoldsIntoWidget ? <ChangedFilesReviewMoreMenu interactiveTargetGapPx={SCM_COMPARISON_ACTIONS_GAP_PX}
                            diffArea={diffArea} availableDiffAreas={diffConfig.availableModes} diffAreaLabels={diffAreaLabels}
                            onDiffArea={setDiffArea} leadingSections={comparisonMenuSections.filter((section) => section.id === 'find')} /> : null}
                    />
                ) : null}
                {phoneFileControl ? <Animated.View testID="scm-comparison-file-sticky" onLayout={onPhoneControlLayout}
                    style={[{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 }, phoneControlStyle]}>
                    <ChangedFilesReviewPhoneFileControl fileIndex={reviewFileIndex} activePath={activeReviewPath}
                        totalFiles={coverage.fileCount} listFooter={pagingFooter}
                        findModel={reviewFind}
                        rootPath={comparisonChrome?.rootPath ?? snapshot?.repo.rootPath ?? null}
                        commentCountByPath={commentCountByPath} onFocusPath={comparisonChrome?.onPhoneFilePress ?? focusFile} />
                </Animated.View> : null}
            </View>
            {/* Find floats over the review body, under the comparison header (Find lab F1d), never behind it. */}
            <ChangedFilesReviewFindSurface model={reviewFind} surfaceId={findSurfaceId} surfaceRef={findSurfaceRef}
                presented={props.activeReviewFile?.presented !== false} />
            {props.renderBottomTray?.({ yielded: findOpen && findSeated })}
            </View>
        </View>
    );
}

/** The comparison chrome's geometry; colours come from the theme. */
function changedFilesReviewChromeStyles(theme: ChangedFilesReviewTheme) {
    return {
        rail: {
            width: CHANGED_FILES_REVIEW_RAIL_WIDTH_PX,
            borderRightWidth: Platform.select({ ios: 0.33, default: 1 }),
            borderRightColor: theme.colors.border.default,
        },
    };
}

/** The comparison view's file rail (lab WT8: about a third of a desktop details column). */
export const CHANGED_FILES_REVIEW_RAIL_WIDTH_PX = 300;

export const ChangedFilesReview = React.memo(ChangedFilesReviewInner, areChangedFilesReviewPropsEqual);
