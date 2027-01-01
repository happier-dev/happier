import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';

import { ChangedFilesReview } from '@/components/workspaces/scm/review/ChangedFilesReview';
import { ScmComparisonHeader } from './ScmComparisonHeader';
import { ScmComparisonHeaderToggle } from './ScmComparisonBar';
import { buildCapturedComparisonFiles } from './capturedComparisonFiles';
import { describeCapturedInventoryUnavailable, resolveFilesComparisonLabel } from './filesComparison';
import { scmReviewComparisonOfCaptured } from '@/sync/domains/scm/diffSummary/selection';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { useScmReviewedMarks, type ScmReviewedMarks } from './useScmReviewedMarks';
import { projectCapturedScmViewed } from './useCapturedScmComparison';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { useReviewListHunkReview } from '@/components/workspaces/scm/review/hunkReview/useReviewListHunkReview';
import type { ScmComparisonReadHost } from '@/sync/ops/scmDiffSummary/generate';
import type { CapturedScmRead } from '@/sync/domains/scm/diffSummary/state';
import { useCapturedComparisonEvidence } from './useCapturedComparisonEvidence';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { projectChangedFilesAttribution } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';
import { qualifySessionAttributedFile } from '@/scm/scmAttribution';
import { useDerivedSessionChangeSet } from '@/sync/domains/session/changes/hooks/useDerivedSessionChangeSet';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';

type ReviewProps = React.ComponentProps<typeof ChangedFilesReview>;
type ViewedControls = Pick<ReviewProps, 'localViewedPaths' | 'localViewedProgress' | 'localChangedSinceViewedCount' | 'viewedFilter' | 'hideViewed' | 'onShowViewed'>;
const HIDE_VIEWED_COMMAND = 'review.detail.hide_viewed';
const NO_ATTRIBUTED_FILES: ReviewProps['sessionAttributedFiles'] = [];
const NO_FILES: ReviewProps['repositoryOnlyFiles'] = [];
const NO_DRAFTS: NonNullable<ReviewProps['reviewCommentDrafts']> = [];
const doNotOpenWorkingFile = () => {};

/** The Files renderer for immutable captured evidence, shared by PR, branch, commit and pinned routes. */
export function CapturedComparisonFilesView(props: Readonly<{
    comparison: ScmComparison;
    active?: boolean;
    sessionId?: string;
    reviewScopeKey?: string;
    comparisonChrome?: ReviewProps['comparisonChrome'];
    onOpenFile?: (path: string) => void;
    maxFiles: number;
    maxChangedLines: number;
    initialCollapsedPaths?: readonly string[] | null;
    onCollapsedPathsChange?: (paths: string[]) => void;
    initialScrollTop?: number | null;
    onScrollTopChange?: (top: number) => void;
    activeReviewFile?: ReviewProps['activeReviewFile'];
    workspaceScope?: WorkspaceScopeBase | null;
    marks?: ScmReviewedMarks;
    discardEnabled?: boolean;
    onRefresh?: () => void;
    /** Hosts with a scope picker: the scopes a Session without a saved start can point to. */
    scopeChoice?: Readonly<{ latestTurnId: string | null }>;
    serverId?: string | null;
    host?: ScmComparisonReadHost;
    comparisonSessionId?: string;
    page?: CapturedScmRead['page'];
    onLoadMore?: () => Promise<void>;
    loadingMore?: boolean;
    error?: string | null;
    reviewComments?: ReviewProps['reviewComments'];
    onUpsertReviewCommentDraft?: ReviewProps['onUpsertReviewCommentDraft'];
    onReviewCommentError?: ReviewProps['onReviewCommentError'];
}>) {
    const { theme } = useUnistyles();
    const host = props.host ?? (props.sessionId ? { sessionId: props.sessionId }
        : props.workspaceScope ? { machineId: props.workspaceScope.machineId, workspace: props.workspaceScope.workspace } : null);
    const evidence = useCapturedComparisonEvidence(props.comparison, {
        host,
        serverId: props.serverId ?? props.workspaceScope?.serverId, comparisonSessionId: props.comparisonSessionId,
    });
    const comparison = evidence.comparison ?? props.comparison;
    const evidenceKey = evidence.key;
    const previousProjection = React.useRef<ReturnType<typeof buildCapturedComparisonFiles> | undefined>(undefined);
    const projected = React.useMemo(() => {
        const next = buildCapturedComparisonFiles(comparison);
        // Captured and working-copy lists share the Review's scroll/paging owner.
        // The transport cursor is independent of the capture's evidence completeness.
        if (props.page) next.snapshot.entriesPage = props.page;
        next.files = retainDeep(previousProjection.current?.files, next.files);
        next.snapshot = retainDeep(previousProjection.current?.snapshot, next.snapshot);
        previousProjection.current = next;
        return next;
    }, [comparison, props.page]);
    const turnSource = comparison.source.kind === 'turnCheckpoint' ? comparison.source : null;
    const turnAddress = props.active !== false && turnSource?.turnId ? normalizeSessionAddress(
        props.serverId ?? props.workspaceScope?.serverId, turnSource.sessionId ?? props.comparisonSessionId ?? props.sessionId,
    ) : null;
    const { latestTurnChangeSet: turn } = useDerivedSessionChangeSet(turnAddress, comparison.repository.rootPath, {
        presentedTurnId: turnSource?.turnId, presentedTurnOnly: true, includeDiffs: false,
    });
    const turnFileEvidence = React.useMemo(() => {
        if (!turn || !turnSource) return null;
        const { changeSet, evidenceByFilePath } = projectChangedFilesAttribution({
            sessionId: turn.sessionId,
            turns: [turn],
            repoRootPath: comparison.repository.rootPath,
            evidenceScope: turnSource.evidenceMode === 'checkpoint' ? 'checkpoint'
                : turnSource.evidenceMode === 'agent_reported' ? 'agent_reported' : 'all',
        });
        return new Map(changeSet.files.map(file => [file.filePath, qualifySessionAttributedFile(
            file, evidenceByFilePath.get(file.filePath) ?? [],
        )]));
    }, [turn, turnSource?.evidenceMode, comparison.repository.rootPath]);
    const turnAttributedFiles = React.useMemo(() => turnFileEvidence ? projected.files.flatMap(file => {
        const qualification = turnFileEvidence.get(file.fullPath);
        return qualification ? [{ file, ...qualification }] : [];
    }) : undefined, [projected.files, turnFileEvidence]);

    const initiallyCollapsed = React.useMemo(() => props.initialCollapsedPaths ?? props.comparison.inventory.files
        .filter((file) => file.generated || file.lockfile).map((file) => file.path), [props.initialCollapsedPaths, props.comparison]);
    const resolvingEvidence = evidence.resolution.kind === 'resolving'
        && comparison.inventory.files.some(file => file.evidence.state === 'deferred');
    const providedNotes = props.comparisonChrome?.renderFileNotes;
    const renderFileNotes = React.useCallback((path: string, placement: 'column' | 'inline') => {
        const reason = projected.unavailableByPath.get(path);
        const notes = providedNotes?.(path, placement);
        return reason || notes ? <View>
            {reason ? <Text testID={`captured-file-unavailable-${path}`} style={{ color: theme.colors.text.secondary, ...Typography.default(), padding: theme.space.s12 }}>
                {t('walkthrough.evidence.unavailable', { reason })}
            </Text> : null}
            {notes}
        </View> : null;
    }, [projected.unavailableByPath, providedNotes, theme.colors.text.secondary]);
    const chrome = React.useMemo<NonNullable<ReviewProps['comparisonChrome']>>(() => {
        const source = scmReviewComparisonOfCaptured(props.comparison);
        const scopeLabel = source ? resolveFilesComparisonLabel(source, null) : t('scmComparison.view.files');
        const renderHeader: NonNullable<ReviewProps['comparisonChrome']>['renderHeader'] = props.comparisonChrome?.renderHeader
            ?? ((coverage, facts) => <ScmComparisonHeader viewLabel={t('scmComparison.view.files')} scopeLabel={scopeLabel} coverage={coverage}
                reviewed={facts?.viewed ?? null} accessory={facts?.viewedFilter ?? null} accessoryPlacement="below"
                changedSinceViewedCount={facts?.changedSinceViewedCount} />);
        return { renderBarLeading: () => null,
            indexPlacement: 'stream', ...props.comparisonChrome, rootPath: props.comparison.repository.rootPath, renderFileNotes,
            renderHeader, onPhoneFilePress: props.onOpenFile ?? props.comparisonChrome?.onPhoneFilePress };
    }, [props.comparison, props.comparisonChrome, props.onOpenFile, renderFileNotes, theme.colors.text.secondary]);
    const readEvidence = evidence.read;
    const fetchCapturedDiff = React.useCallback<NonNullable<ReviewProps['fetchUnifiedDiffForPath']>>(async ({ path }) => {
        const response = await readEvidence(path);
        return response.success && typeof response.diff === 'string' ? { success: true, diff: response.diff }
            : { success: false, errorCode: response.errorCode ?? 'invalid_action_output', error: response.error ?? t('scmComparison.unsupportedReason') };
    }, [readEvidence]);
    const unavailableEmpty = comparison.inventory.state !== 'complete' && comparison.inventory.files.length === 0;
    const emptyState = comparison.inventory.unavailableCode === 'session_start_not_saved' ? <SurfaceStateCard
        testID="captured-comparison-no-session-start" kind="empty" title={t('hunkReview.noSessionStart')}
        reason={props.scopeChoice ? t('hunkReview.noSessionStartNext', {
            turn: props.scopeChoice.latestTurnId ? resolveFilesComparisonLabel({ kind: 'turnCheckpoint',
                turnId: props.scopeChoice.latestTurnId }, props.scopeChoice.latestTurnId) : null,
            uncommitted: resolveFilesComparisonLabel({ kind: 'workingTree' }, null),
        }) : null} /> : unavailableEmpty ? <SurfaceStateCard testID="captured-comparison-unavailable" kind="error"
        title={describeCapturedInventoryUnavailable(comparison.inventory)}
        action={props.onRefresh ? { label: t('common.retry'), onPress: props.onRefresh } : undefined} /> : undefined;
    const renderReview = (hunkReview?: ReviewProps['hunkReview'], viewed?: ViewedControls) => <ChangedFilesReview activeReviewFile={props.activeReviewFile} theme={theme} sessionId={props.sessionId} fileViewedTotal={props.page?.totalFiles}
            {...viewed}
            reviewScopeKey={JSON.stringify([props.reviewScopeKey ?? props.sessionId, evidenceKey])}
            snapshot={projected.snapshot} changedFilesViewMode="repository"
            onLoadMore={props.onLoadMore} loadingMore={props.loadingMore}
            emptyState={emptyState}
            allRepositoryChangedFiles={projected.files} sessionAttributedFiles={NO_ATTRIBUTED_FILES} repositoryOnlyFiles={NO_FILES}
            turnAttributedFiles={turnAttributedFiles} turnCheckpointMetadata={turn?.repositoryCheckpoint}
            maxFiles={props.maxFiles} maxChangedLines={props.maxChangedLines} onFilePress={doNotOpenWorkingFile}
            evidenceOnly workspaceScope={props.workspaceScope} hunkReview={hunkReview}
            reviewCommentsEnabled={!!props.onUpsertReviewCommentDraft} reviewCommentDrafts={NO_DRAFTS}
            reviewComments={props.reviewComments}
            onUpsertReviewCommentDraft={props.onUpsertReviewCommentDraft} onReviewCommentError={props.onReviewCommentError}
            comparisonChrome={chrome} providerDiffByPath={projected.diffByPath} fetchUnifiedDiffForPath={fetchCapturedDiff}
            comparisonFiles={comparison.inventory.files}
            initialCollapsedPaths={initiallyCollapsed} onCollapsedPathsChange={props.onCollapsedPathsChange}
            initialScrollTop={props.initialScrollTop} onScrollTopChange={props.onScrollTopChange} rowDensity="compact" />;
    return <View testID="captured-comparison-files" style={{ flex: 1, minHeight: 0 }}>
        {props.error ? <SurfaceFreshnessLine testID="captured-comparison-refresh-error" tone="warning" reason={props.error}
            action={props.onRefresh ? { label: t('common.retry'), onPress: props.onRefresh } : undefined} /> : null}
        {props.comparison.inventory.state !== 'complete' && !unavailableEmpty ? <AttentionBanner presentation="strip" testID="captured-inventory-incomplete" tone="warning"
            title={t('walkthrough.evidence.unavailable', { reason: props.comparison.inventory.reasons.join(' · ') })} /> : null}
        {!unavailableEmpty && (props.comparison.freshness === 'stale' || props.comparison.freshness === 'unknown') ? <SurfaceFreshnessLine testID="captured-comparison-freshness" tone="warning"
            reason={t(props.comparison.freshness === 'stale' ? 'scmComparison.capturedStale' : 'scmComparison.capturedFreshnessUnknown')} /> : null}
        {resolvingEvidence ? <SurfaceStateCard kind="loading" title={t('common.loading')} />
            : props.workspaceScope ? <CapturedReviewControls key={JSON.stringify([evidenceKey, comparison.endpoints.after])} scope={props.workspaceScope} comparison={comparison}
            active={props.active !== false}
            sessionId={props.sessionId} host={host ?? undefined} comparisonSessionId={props.comparisonSessionId}
            marks={props.marks} page={props.page} discard={props.discardEnabled === true}
            refresh={props.onRefresh ?? doNotOpenWorkingFile}>{renderReview}</CapturedReviewControls> : renderReview()}
    </View>;
}

function CapturedReviewControls(props: Readonly<{
    scope: WorkspaceScopeBase; comparison: ScmComparison; sessionId?: string; marks?: ScmReviewedMarks;
    host?: ScmComparisonReadHost; comparisonSessionId?: string;
    active?: boolean;
    page?: CapturedScmRead['page'];
    discard: boolean; refresh: () => void;
    children: (review: NonNullable<ReviewProps['hunkReview']>, viewed?: ViewedControls) => React.ReactNode;
}>) {
    const local = props.comparison.source.kind !== 'pullRequest';
    const ownedMarks = useScmReviewedMarks({
        comparison: local && !props.marks && props.active !== false ? props.comparison : null,
        serverId: props.scope.serverId ?? null,
        host: props.host ?? null,
        comparisonSessionId: props.comparisonSessionId,
        observation: 'keyed',
    });
    const marks = props.marks ?? (local ? ownedMarks : undefined);
    const review = useReviewListHunkReview({ ...props, marks });
    const source = local && props.active !== false ? marks?.recordSource : undefined;
    const getRecord = React.useCallback(() => source ? source.getSnapshot() : local ? marks?.record ?? null : null,
        [source, local, marks]);
    const record = React.useSyncExternalStore(source?.subscribe ?? doNotSubscribe, getRecord, getRecord);
    const pending = marks?.pending ?? false;
    const unavailableReason = marks ? marks.unavailableReason : 'reviewed_marks_unavailable';
    const localViewed = React.useMemo(() => local ? projectCapturedScmViewed(props.comparison, props.page, {
        record, pending, unavailableReason,
    }) : undefined, [local, props.comparison, props.page, record, pending, unavailableReason]);
    const [hideViewed, setHideViewed] = React.useState(false);
    const viewedActions = props.comparison.source.kind === 'pullRequest' ? props.comparison.source.locator.fileViewedActions : undefined;
    const available = props.active !== false && (local ? !props.host?.workspace
        : props.comparison.freshness !== 'stale' && viewedActions !== undefined);
    const commands = useCurrentUiContextLocalCommands(available ? [{
        key: HIDE_VIEWED_COMMAND,
        title: t('hunkReview.hideViewed'),
        description: 'Hide or show the viewed files in this captured comparison with {value: boolean}.',
        invoke(input) {
            if (!isJsonObject(input) || typeof input.value !== 'boolean') return false;
            setHideViewed(input.value);
        },
    }] : [], { unbound: 'local' });
    const onChange = React.useCallback((value: boolean) => {
        void commands.invoke(HIDE_VIEWED_COMMAND, { value });
    }, [commands]);
    const onShow = React.useCallback(() => onChange(false), [onChange]);
    const filter = React.useMemo(() => available ? <ScmComparisonHeaderToggle testID={local ? "scm-comparison:hide-viewed" : "review-changes:hide-viewed"}
        icon="eye-slash" label={t('hunkReview.hideViewed')} value={hideViewed} onChange={onChange} /> : null,
    [available, hideViewed, local, onChange]);
    return props.children(review, available ? {
        localViewedPaths: localViewed?.viewedPaths, localViewedProgress: localViewed?.progress,
        localChangedSinceViewedCount: localViewed?.changedSinceViewedCount,
        viewedFilter: filter, hideViewed, onShowViewed: onShow,
    } : undefined);
}

const doNotSubscribe = () => () => {};
