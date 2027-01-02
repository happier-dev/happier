import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { ReviewCommentsSessionSurface } from '@/components/reviews/ReviewCommentsSessionSurface';
import { ReviewCommentsHeaderButton, useReviewCommentsMenuSection } from '@/components/reviews/ReviewCommentsHeaderButton';
import { buildReviewCommentsHeaderLabels } from '@/components/reviews/sessionSurfaceLabels';
import { buildWorkspaceChangedFilesData } from '@/hooks/workspaces/scm/buildWorkspaceChangedFilesData';
import { useWorkspaceScmSnapshotController } from '@/hooks/workspaces/scm/useWorkspaceScmSnapshotController';
import { NotSourceControlRepositoryState } from '@/components/workspaces/scm/states/NotSourceControlRepositoryState';
import { SourceControlUnavailableState } from '@/components/workspaces/scm/states/SourceControlUnavailableState';
import { SourceControlStaleSnapshotNotice } from '@/components/workspaces/scm/states/SourceControlStaleSnapshotNotice';
import { scmComparisonSourceMatches } from '@happier-dev/protocol/scm/comparison';
import { MANAGED_POWER_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { SCM_REVIEW_LIMITS } from '@/scm/review/scmReviewLimits';
import { useSessionSelector, useSetting, useWorkspaceRefs, useWorkspaceReviewCommentsDrafts, useWorkspaceScmCommitSelectionPatches, useWorkspaceScmCommitSelectionPaths } from '@/sync/domains/state/storage';
import { ChangedFilesReview } from '@/components/workspaces/scm/review/ChangedFilesReview';
import { fetchWorkspaceUnifiedDiffForPath } from '@/scm/diff/fetchWorkspaceUnifiedDiffForPath';
import type { ScmReviewUnifiedDiffFetcher } from '@/components/workspaces/scm/review/scmReviewDiffFetcher';
import { useWorkspaceReviewCommentDraftHandlers } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceReviewCommentDraftHandlers';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { CheckoutUnreachableState, useCheckoutReachability } from '@/components/workspaces/reachability/checkoutReachability';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { selectScmChangedFileCount, type ScmFileStatus } from '@/scm/scmStatusFiles';
import type { SessionAttributedFile } from '@/scm/scmAttribution';
import { SCM_COMMIT_STRATEGIES, type ScmCommitStrategy } from '@/scm/settings/commitStrategy';
import { buildCommitSelectionPathHints, isFileSelectedForCommit } from '@/scm/operations/commitSelectionHints';
import { isDirectoryLikeScmFileStatus } from '@/scm/isDirectoryLikeScmFileStatus';
import { WorkspaceScmCommitSelectionToggleButton } from '@/components/projects/scm/WorkspaceScmCommitSelectionToggleButton';
import { activeReviewFileKeyForWorkspace } from '@/components/workspaces/scm/review/activeReviewFile';
import { useLayoutPresentationActive, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { WorkspaceScmReviewBody } from '@/components/projects/scm/WorkspaceScmReviewBody';
import { InputTypePickerHostProvider } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { useWorkspaceScmDiffSummaryBinding } from '@/components/projects/scm/useWorkspaceScmDiffSummaryBinding';
import { ScmWalkthroughEntry } from '@/components/sessions/files/walkthrough/ScmWalkthroughEntry';
import { useCapturedScmComparison } from '@/components/sessions/files/comparison/useCapturedScmComparison';
import type { ScmComparisonReadHost } from '@/sync/ops/scmDiffSummary/generate';
import { CapturedComparisonFilesView } from '@/components/sessions/files/comparison/CapturedComparisonFilesView';
import { listFilesComparisonScopeOptions, resolveFilesComparisonLabel } from '@/components/sessions/files/comparison/filesComparison';
import { useCapturedComparisonEvidence } from '@/components/sessions/files/comparison/useCapturedComparisonEvidence';
import { useWalkthroughReading, useWalkthroughReadingSummary } from '@/components/sessions/files/walkthrough/useWalkthroughReading';
import { useScmReviewedMarks } from '@/components/sessions/files/comparison/useScmReviewedMarks';
import { createSessionScmReviewDetailsTab, SESSION_DETAILS_SCM_REVIEW_TAB_KEY, type SessionScmReviewComparison, type SessionScmReviewView } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { t, usePreferredLanguage } from '@/text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useScmReviewActiveFileSelection, useScmReviewTabState } from '@/components/sessions/files/comparison/useSessionScmReviewTabState';
import type { ScmComparison, ScmDiffSummaryResult } from '@happier-dev/protocol/scm';
import type { WalkthroughStop } from '@/components/sessions/files/walkthrough/walkthroughReading';
import { captureScmComparisonForSession } from '@/sync/ops/scmDiffSummary/generate';
import { scmComparisonSourceOf } from '@/sync/domains/scm/diffSummary/selection';
import { Modal } from '@/modal';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useSessionScmDiffSummaryBinding } from '@/components/sessions/files/comparison/useSessionScmDiffSummaryBinding';
import { createComparisonReviewExecutionRunDraftDetailsTab } from '@/components/sessions/runs/launcher/executionRunLauncherModel';
import type { ComparisonReviewDraftInput } from '@/components/sessions/runs/launcher/useComparisonReviewDraft';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { reviewQaStartSeed } from '@/components/reviews/reviewQaStartSeed';
import { WorkspaceCommitsView } from '@/components/projects/scm/WorkspaceCommitsView';
import { ScmComparisonProposeCommits } from '@/components/sessions/files/comparison/ScmComparisonBar';
import { readSessionScmReviewTarget } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { openWorkspaceScmAuthoringDraft } from '@/components/projects/scm/workspaceScmAuthoring';
import { useScmWalkthrough } from '@/components/sessions/files/walkthrough/useSessionScmWalkthrough';
import { normalizeWorkspaceRootPath, tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useReviewListHunkReview } from '@/components/workspaces/scm/review/hunkReview/useReviewListHunkReview';

/** The same comparison body serves Changes and explicit review Details destinations. */
const WORKSPACE_REVIEW_DETAILS_HEADER = Object.freeze({});
const NO_WORKSPACE_SESSION_ATTRIBUTION: SessionAttributedFile[] = [];
const PENDING_REVIEW_VIEWS: readonly SessionScmReviewView[] = ['files', 'walkthrough', 'commits'];
const CAPTURED_REVIEW_VIEWS: readonly SessionScmReviewView[] = ['files', 'walkthrough'];
const MANAGED_REVIEW_VIEWS: readonly SessionScmReviewView[] = ['files'];
const hasSessionRecord = (session: unknown): boolean => Boolean(session);

export type WorkspaceScmReviewDetailsViewProps = WorkspaceScopeBase & Readonly<{
    scopeId: string;
    onOpenFile?: (path: string, rootPath?: string) => void;
    onOpenFilePinned?: (path: string, rootPath?: string) => void;
    comparison?: SessionScmReviewComparison;
    view?: SessionScmReviewView;
    explain?: boolean;
    /** Independently authorized Session evidence; never inferred from Machine/Project access. */
    evidenceSessionId?: string;
    originRunId?: string;
    evidenceSessions?: readonly Readonly<{ sessionId: string; label: string; latestTurnId?: string | null }>[];
    onLoadMoreEvidenceSessions?: () => void;
    onShowInGit?: () => void;
    /** The host's own mode control (the Project page's Review | Git), led into the comparison bar. */
    hostSwitch?: React.ReactNode;
    onSelectTarget?: (target: WorkspaceReviewTarget) => void;
    onAsk?: (input: Readonly<{ comparison: ScmComparison; result: ScmDiffSummaryResult | null; stop: WalkthroughStop; question?: string; isCurrent: () => boolean }>) => void;
    onExplain?: (input: Readonly<{ comparison: ScmComparison; result: ScmDiffSummaryResult | null; isCurrent: () => boolean }>) => void;
}>;

type WorkspaceReviewTarget = Readonly<{ comparison: SessionScmReviewComparison; view: SessionScmReviewView; explain: boolean; evidenceSessionId?: string; originRunId?: string }>;

/** The branch a working-tree review is on; other comparisons name their own endpoints. */
function pendingComparisonBranch(comparison: Readonly<{ kind: string }>, snapshot: Readonly<{ branch: Readonly<{ head?: string | null; detached?: boolean }> }> | null | undefined): string | null {
    if (comparison.kind !== 'workingTree' || !snapshot || snapshot.branch.detached) return null;
    return snapshot.branch.head?.trim() || null;
}

export function workspaceScmReviewRouteKey(target?: Partial<WorkspaceReviewTarget> | null): string {
    return JSON.stringify([target?.comparison, target?.view, target?.explain, target?.evidenceSessionId,
        ...(target?.originRunId ? [target.originRunId] : [])]);
}

export const WorkspaceScmReviewDetailsView = React.memo((props: WorkspaceScmReviewDetailsViewProps) => {
    const pane = useAppPaneScope(props.scopeId, scope => scope?.details.tabState[SESSION_DETAILS_SCM_REVIEW_TAB_KEY]);
    const hostKey = props.workspace ? tryBuildWorkspaceCacheKey(props) ?? '' : JSON.stringify([props.serverId, props.machineId, props.rootPath]);
    const { persistedReviewTabState, setPersistedReviewTabState } = useScmReviewTabState(hostKey,
        { patchDetailsTabState: pane.patchDetailsTabState }, SESSION_DETAILS_SCM_REVIEW_TAB_KEY, pane.scopeState);
    const routeKey = workspaceScmReviewRouteKey(props);
    const target = React.useMemo<WorkspaceReviewTarget>(() => {
        const saved = !props.onSelectTarget && persistedReviewTabState?.workspaceReviewHost === hostKey
            && persistedReviewTabState.workspaceReviewRouteKey === routeKey
            ? readSessionScmReviewTarget(persistedReviewTabState.workspaceReviewTarget) : undefined;
        return { comparison: saved?.comparison ?? props.comparison ?? { kind: 'workingTree' },
            view: saved?.view ?? props.view ?? 'files', explain: saved?.explain ?? props.explain === true,
            evidenceSessionId: saved?.evidenceSessionId ?? props.evidenceSessionId,
            originRunId: saved ? saved.originRunId : props.originRunId };
    }, [hostKey, routeKey, props.onSelectTarget, props.comparison, props.view, props.explain, props.evidenceSessionId, props.originRunId,
        persistedReviewTabState?.workspaceReviewHost, persistedReviewTabState?.workspaceReviewRouteKey, persistedReviewTabState?.workspaceReviewTarget]);
    const selectTarget = React.useCallback((next: WorkspaceReviewTarget) => {
        setPersistedReviewTabState({ workspaceReviewHost: hostKey, workspaceReviewRouteKey: routeKey, workspaceReviewTarget: next });
        props.onSelectTarget?.(next);
    }, [hostKey, routeKey, props.onSelectTarget, setPersistedReviewTabState]);
    const hasEvidenceSession = useSessionSelector(
        props.evidenceSessions ? '' : (target.evidenceSessionId ?? ''),
        props.serverId ?? undefined,
        hasSessionRecord,
    );
    const sessionMachine = useSessionMachineTarget(target.evidenceSessionId ?? null, props.serverId);
    const privateEvidence = target.comparison.kind === 'session' || target.comparison.kind === 'turnCheckpoint';
    const admittedChoice = props.evidenceSessions?.some(choice => choice.sessionId === target.evidenceSessionId);
    const evidenceSessionId = (props.evidenceSessions ? admittedChoice : hasEvidenceSession) && sessionMachine?.machineId === props.machineId
        && normalizeWorkspaceRootPath(sessionMachine.basePath) === normalizeWorkspaceRootPath(props.rootPath) ? target.evidenceSessionId : undefined;
    if (props.workspace) return <MachineBoundWorkspaceReview {...props}
        comparison={target.comparison.kind === 'workingTree' && target.comparison.area === 'included' && target.comparison.comparisonId
            ? target.comparison : { kind: 'workingTree' }} view="files" evidenceSessionId={undefined} evidenceSessions={undefined}
        onLoadMoreEvidenceSessions={undefined} />;
    const boundProps = { ...props, ...target, evidenceSessionId, onSelectTarget: selectTarget };
    return privateEvidence && evidenceSessionId ? <SessionBoundWorkspaceReview {...boundProps} evidenceSessionId={evidenceSessionId} />
        : <MachineBoundWorkspaceReview {...boundProps} />;
});

function MachineBoundWorkspaceReview(props: WorkspaceScmReviewDetailsViewProps) {
    const comparison: SessionScmReviewComparison = props.comparison ?? { kind: 'workingTree' };
    const bound = useWorkspaceScmDiffSummaryBinding({ machineId: props.machineId, rootPath: props.rootPath,
        serverId: props.serverId, paneScopeId: props.scopeId, comparison: props.workspace ? null : comparison, output: 'walkthrough',
        restoreSelections: props.workspace ? undefined
            : [{ comparison: comparison.kind === 'workingTree' ? comparison : null, output: 'commitPlan' }] });
    return <WorkspaceReviewBody {...props} bound={bound} host={{ machineId: props.machineId, workspace: props.workspace }} />;
}

function SessionBoundWorkspaceReview(props: WorkspaceScmReviewDetailsViewProps & Readonly<{ evidenceSessionId: string }>) {
    const bound = useSessionScmDiffSummaryBinding({ sessionId: props.evidenceSessionId, serverId: props.serverId,
        comparison: props.comparison ?? null, output: 'walkthrough', paneScopeId: props.scopeId });
    return <WorkspaceReviewBody {...props} bound={bound} host={{ sessionId: props.evidenceSessionId }} />;
}

const WorkspaceReviewBody = React.memo((props: WorkspaceScmReviewDetailsViewProps & Readonly<{
    bound: ReturnType<typeof useWorkspaceScmDiffSummaryBinding>; host: ScmComparisonReadHost;
}>) => {
    const { theme } = useUnistyles();
    const language = usePreferredLanguage();
    const pane = useAppPaneScope(props.scopeId, scope => ({
        reviewTabState: scope?.details.tabState[SESSION_DETAILS_SCM_REVIEW_TAB_KEY],
        activeFileSelection: scope?.details.tabState[`${SESSION_DETAILS_SCM_REVIEW_TAB_KEY}:activeFile`],
    }));
    const { persistedReviewTabState, mountedInitialReviewState, onScrollTopChange, onCollapsedPathsChange } = useScmReviewTabState(
        props.workspace ? tryBuildWorkspaceCacheKey(props) ?? '' : JSON.stringify([props.serverId, props.machineId, props.rootPath]),
        { patchDetailsTabState: pane.patchDetailsTabState },
        SESSION_DETAILS_SCM_REVIEW_TAB_KEY, pane.scopeState.reviewTabState);
    const { maxFiles, maxChangedLines } = SCM_REVIEW_LIMITS;
    const scmCommitStrategySetting = useSetting('scmCommitStrategy');
    const scmCommitStrategy: ScmCommitStrategy = React.useMemo(() => {
        if (typeof scmCommitStrategySetting !== 'string') return 'atomic';
        return SCM_COMMIT_STRATEGIES.includes(scmCommitStrategySetting as ScmCommitStrategy)
            ? (scmCommitStrategySetting as ScmCommitStrategy)
            : 'atomic';
    }, [scmCommitStrategySetting]);
    const scope = React.useMemo(() => ({
        serverId: props.serverId,
        machineId: props.machineId,
        rootPath: props.rootPath,
        ...(props.workspace ? { workspace: props.workspace } : {}),
    }), [props.machineId, props.rootPath, props.serverId, props.workspace]);
    const presented = useLayoutPresentationActive();
    const activeReviewFileKey = activeReviewFileKeyForWorkspace(scope);
    const reviewCommentsEnabled = useFeatureEnabled('files.reviewComments') === true;
    // Review comments open from the Files menu (the bar's ⋯ or the phone menu); while some are unresolved,
    // or the panel is open, the bar also carries them as one action. Their panel opens under the bar.
    const [commentsOpen, setCommentsOpen] = React.useState(false);
    const [commentsCount, setCommentsCount] = React.useState<number | null>(null);
    const commentsLabels = React.useMemo(() => buildReviewCommentsHeaderLabels(), [language]);
    const scmWriteEnabled = useFeatureEnabled('scm.writeOperations') === true;
    const toggleComments = React.useCallback(() => setCommentsOpen((open) => !open), []);
    const commentsMenuSection = useReviewCommentsMenuSection({ enabled: reviewCommentsEnabled, labels: commentsLabels,
        unresolvedCount: commentsCount, expanded: commentsOpen, onToggle: toggleComments, testID: 'workspace-review-comments-menu' });
    const reviewCommentDrafts = useWorkspaceReviewCommentsDrafts(scope);
    const reviewDraftHandlers = useWorkspaceReviewCommentDraftHandlers(scope);
    const comparison = props.comparison ?? { kind: 'workingTree' };
    const view = props.view ?? 'files';
    const liveFiles = comparison.kind === 'workingTree' && !comparison.comparisonId && view === 'files';
    const [indexPageSize, setIndexPageSize] = React.useState<number | null>(null);
    const { snapshot, loading, error, refresh, loadMore, loadFile, loadingMore } = useWorkspaceScmSnapshotController(scope,
        { entriesPageSize: liveFiles ? indexPageSize : undefined, detail: liveFiles ? undefined : 'summary' });
    // The checkout's machine isn't answering: the review waits with it, in the one shared state, rather than loading without end.
    const reachability = useCheckoutReachability(scope);
    // Keep / Discard on each file's changes in the Uncommitted list (P5); Discard needs the checkout's write capability.
    const hunkReview = useReviewListHunkReview({ scope, discard: scmWriteEnabled && snapshot?.capabilities?.writeDiscard === true,
        refresh, active: presented });
    const explain = props.explain === true;
    const openReviewFile = (open: WorkspaceScmReviewDetailsViewProps['onOpenFile'], path: string, rootPath?: string | null) => {
        if (rootPath && normalizeWorkspaceRootPath(rootPath) !== normalizeWorkspaceRootPath(props.rootPath)) open?.(path, rootPath);
        else open?.(path);
    };
    const onFilePress = useEventCallback((file: ScmFileStatus) => openReviewFile(props.onOpenFile, file.fullPath, snapshot?.repo.rootPath));
    const onFilePressPinned = useEventCallback((file: ScmFileStatus) => openReviewFile(props.onOpenFilePinned, file.fullPath, snapshot?.repo.rootPath));
    const selectTarget = useEventCallback((patch: Partial<WorkspaceReviewTarget>) => {
        const next = { comparison, view, explain, evidenceSessionId: props.evidenceSessionId, originRunId: props.originRunId, ...patch };
        if (next.originRunId && patch.comparison && !scmComparisonSourceMatches(
            scmComparisonSourceOf(comparison, ''), scmComparisonSourceOf(patch.comparison, ''),
        )) {
            next.originRunId = undefined;
        }
        if ((next.comparison.kind === 'session' || next.comparison.kind === 'turnCheckpoint')
            && (!next.evidenceSessionId || (props.evidenceSessions
                && !props.evidenceSessions.some(choice => choice.sessionId === next.evidenceSessionId)))) return;
        if (patch.comparison && patch.comparison.kind !== 'workingTree' && next.view === 'commits') next.view = 'files';
        props.onSelectTarget?.(next);
    });
    const onSelectComparison = React.useCallback((next: SessionScmReviewComparison, evidenceSessionId?: string) => selectTarget({
        comparison: next, ...(evidenceSessionId ? { evidenceSessionId } : {}),
    }), [selectTarget]);
    const onSelectView = React.useCallback((next: SessionScmReviewView) => selectTarget({ view: next }), [selectTarget]);
    const onExplainChange = React.useCallback((next: boolean) => selectTarget({ explain: next }), [selectTarget]);
    const onProposeCommits = React.useCallback(() => selectTarget({ view: 'commits' }), [selectTarget]);
    const bound = props.bound;
    const activeReviewFile = useScmReviewActiveFileSelection({ pane: { setDetailsTabState: pane.setDetailsTabState }, persistedSelection: pane.scopeState.activeFileSelection,
        hostKey: JSON.stringify([props.serverId, bound.scope?.accountId, props.machineId, props.rootPath, props.host.sessionId]),
        activeFileKey: activeReviewFileKey, comparison, view, presented: presented && Boolean(bound.scope), isCurrent: bound.isCurrent });
    const readingIdentity = JSON.stringify([bound.capturedComparison?.id, bound.viewModel?.resultId, bound.viewModel?.revision]);
    const currentReadingIdentity = React.useRef(readingIdentity);
    currentReadingIdentity.current = readingIdentity;
    const readingIsCurrent = React.useCallback(() => bound.isCurrent() && currentReadingIdentity.current === readingIdentity,
        [bound.isCurrent, readingIdentity]);
    const { executeValue } = useMountedActionExecution(bound.scope);
    const frontDoorActionExecutor = React.useMemo(() => {
        return ((...args: Parameters<typeof executeValue>) => {
            if (!bound.isCurrent()) return Promise.reject(new Error('action_account_scope_unavailable'));
            return executeValue(...args);
        });
    }, [bound.isCurrent, executeValue]);
    const capture = useCapturedScmComparison({ host: props.host, machine: bound.machine,
        indexPageSize,
        identity: { machineId: props.machineId, basePath: props.rootPath }, serverId: props.serverId, comparison,
        active: presented && (comparison.kind !== 'workingTree' || Boolean(comparison.comparisonId)) && bound.restoreState !== 'restoring',
        knownComparison: bound.capturedComparison });
    const displayedComparison = view === 'walkthrough' ? bound.capturedComparison
        : comparison.kind !== 'workingTree' || comparison.comparisonId ? capture.comparison : null;
    const displayedSelector = displayedComparison ? { ...comparison, comparisonId: displayedComparison.id } : comparison;
    const capturedFileCount = displayedComparison
        ? (displayedComparison.id === capture.comparison?.id ? capture.page?.totalFiles : undefined)
            ?? displayedComparison.inventory.files.length
        : null;
    const fileCount = capturedFileCount ?? (snapshot ? selectScmChangedFileCount(snapshot) : null);
    const { openCaptured } = useWorkspaceFileOpener();
    const openCapturedFile = useEventCallback((path: string) => {
        if (!displayedComparison) return;
        const comparisonSessionId = props.evidenceSessionId ?? props.host.sessionId;
        void openCaptured({ scope: { ...scope, rootPath: displayedComparison.repository.rootPath }, path,
            comparison: displayedSelector,
            ...(comparisonSessionId ? { comparisonSessionId } : {}) });
    });
    const displayedResult = displayedComparison?.id === bound.capturedComparison?.id ? bound.viewModel?.savedResult ?? null : null;
    const displayedIdentity = JSON.stringify([displayedComparison?.id, displayedResult?.resultId, displayedResult?.revision]);
    const currentDisplayedIdentity = React.useRef(displayedIdentity);
    currentDisplayedIdentity.current = displayedIdentity;
    const displayedIsCurrent = React.useCallback(() => bound.isCurrent() && currentDisplayedIdentity.current === displayedIdentity,
        [bound.isCurrent, displayedIdentity]);
    const router = useRouter();
    const authoringApproval = useActionApprovalContinuation({
        scopeKey: JSON.stringify([bound.scope?.serverId, bound.scope?.accountId, props.machineId, props.rootPath, displayedIdentity]),
        serverId: props.serverId, onExecuted: () => {},
    });
    const authoringDraft = (basis: Parameters<typeof openWorkspaceScmAuthoringDraft>[0]) => {
        void openWorkspaceScmAuthoringDraft(basis).then((outcome) => {
            if (basis.isCurrent() && outcome.kind === 'approval_request_created') authoringApproval.requestApproval(outcome.artifactId);
            if (basis.isCurrent() && outcome.kind === 'unavailable') Modal.alert(t('common.error'), t('common.unavailable'));
        });
    };
    const onExplain = props.onExplain ?? ((basis: Parameters<NonNullable<WorkspaceScmReviewDetailsViewProps['onExplain']>>[0]) => authoringDraft({ ...basis, scope }));
    const onAsk = props.onAsk ?? ((basis: Parameters<NonNullable<WorkspaceScmReviewDetailsViewProps['onAsk']>>[0]) => authoringDraft({ ...basis, scope }));
    const explainFiles = useEventCallback(async () => {
        if (props.workspace || !bound.scope || !bound.machine || !displayedIsCurrent()) return;
        if (displayedComparison) {
            onExplain({ comparison: displayedComparison, result: displayedResult, isCurrent: displayedIsCurrent });
            return;
        }
        // An ordinary draft from live Files needs an actual immutable reading,
        // not a saved walkthrough or a fabricated snapshot comparison.
        try {
            const result = await captureScmComparisonForSession({ ...props.host,
                scope: bound.scope, shouldContinue: displayedIsCurrent,
                input: { cwd: props.rootPath, source: scmComparisonSourceOf(comparison, props.host.sessionId ?? ''),
                    ...(comparison.comparisonId ? { comparisonId: comparison.comparisonId } : {}) } });
            if (!displayedIsCurrent()) return;
            if (result.success) onExplain({ comparison: result.comparison, result: null, isCurrent: displayedIsCurrent });
            else Modal.alert(t('common.error'), t('common.unavailable'));
        } catch {
            if (displayedIsCurrent()) Modal.alert(t('common.error'), t('common.unavailable'));
        }
    });
    const onExplainDraft = React.useCallback(() => { void explainFiles(); }, [explainFiles]);
    const marksReadDemand = useLayoutPresentationSignal();
    const marks = useScmReviewedMarks({ comparison: bound.capturedComparison, serverId: props.serverId, host: props.host,
        readDemand: marksReadDemand });
    const filesPresented = presented && view === 'files';
    const explainPresented = filesPresented && explain;
    const filesReadingInput = filesPresented && bound.capturedComparison ? { comparison: bound.capturedComparison,
        walkthrough: bound.viewModel?.outputs?.walkthrough ?? null, analysis: bound.viewModel?.analysis ?? null,
        reviewed: marks.record, provenance: bound.viewModel?.savedResult?.walkthroughProvenance } : null;
    const evidence = useCapturedComparisonEvidence(explainPresented ? filesReadingInput?.comparison ?? null : null,
        { host: props.host, serverId: props.serverId, presented: liveFiles && explainPresented });
    const reading = useWalkthroughReading(filesReadingInput
        ? { ...filesReadingInput, comparison: evidence.comparison ?? filesReadingInput.comparison } : null, undefined, explainPresented);
    const readingSummary = useWalkthroughReadingSummary(reading ? null : filesReadingInput);
    const chosenEvidence = props.evidenceSessions?.find(choice => choice.sessionId === props.evidenceSessionId);
    const latestTurnId = chosenEvidence?.latestTurnId ?? null;
    const scopeLabel = comparison.kind === 'session' && chosenEvidence ? chosenEvidence.label : resolveFilesComparisonLabel(comparison, latestTurnId);
    // Where these changes live, by name ("on fix-settings-modal"); the checkout path is already the page.
    const scopeBranch = pendingComparisonBranch(comparison, snapshot);
    const scopeDetail = scopeBranch ? t('scmComparison.onBranch', { branch: scopeBranch }) : null;
    const scopeOptions = React.useMemo(() => {
        const options = listFilesComparisonScopeOptions({ showTurnViewToggle: Boolean(latestTurnId), showTurnAgentReportedViewToggle: false,
        showTurnCheckpointViewToggle: false, showSessionViewToggle: Boolean(props.evidenceSessionId) }, latestTurnId, comparison,
        { pendingFileCount: snapshot ? selectScmChangedFileCount(snapshot) : undefined }).filter((option) =>
            (option.sourceKind !== 'turnCheckpoint' || Boolean(props.evidenceSessionId))
            && (option.sourceKind !== 'session' || (!props.evidenceSessions && Boolean(props.evidenceSessionId))))
        .map(option => option.sourceKind === 'turnCheckpoint' && props.evidenceSessionId ? { ...option, evidenceSessionId: props.evidenceSessionId } : option);
        for (const choice of props.evidenceSessions ?? []) options.push({ comparison: { kind: 'session' }, evidenceSessionId: choice.sessionId,
        sourceKind: 'session', group: 'explainOnly', label: choice.label, subtitle: t('scmComparison.scopePicker.sessionDescription'), fileCount: null });
        return options;
    }, [latestTurnId, comparison, snapshot, props.evidenceSessionId, props.evidenceSessions, language]);
    const pendingComparison = comparison.kind === 'workingTree';
    const reviewDisabled = Boolean(props.workspace) || !bound.scope || !bound.machine || !bound.canControl
        || ((comparison.kind === 'session' || comparison.kind === 'turnCheckpoint') && !props.host.sessionId);
    // A Review started here runs without a Session, and such a Run has no address for a folder in a remote workspace.
    const reviewDisabledReason = !reviewDisabled ? null : props.workspace ? t('scmComparison.reviewFromRemoteSession')
        : reachability.unreachable ? t('walkthrough.notice.offlineA11y') : t('common.unavailable');
    const commitPlan = useScmWalkthrough(props.host.sessionId ? { sessionId: props.host.sessionId }
        : { machineId: props.machineId, cwd: props.rootPath }, pendingComparison && !props.workspace ? comparison : null, 'commitPlan', props.serverId, bound.restoration);
    const startedReviewRunIds = Array.isArray(persistedReviewTabState?.reviewRunIds)
        ? persistedReviewTabState.reviewRunIds.filter((id): id is string => typeof id === 'string') : null;
    // What both starts from this page read: exactly the comparison it shows.
    const readShownComparison = (): ComparisonReviewDraftInput => ({
        originRunId: displayedSelector.kind === 'revisionRange' && !props.host.sessionId ? props.originRunId : undefined,
        cwd: props.rootPath, comparison: displayedSelector, scopeLabel,
        scopeDetail: capturedFileCount === null ? scopeDetail : t('scmComparison.fileCount', { count: capturedFileCount }),
        defaultWalkthrough: Boolean(props.host.sessionId),
    });
    const openStart = useOpenExecutionRunLauncherDraft();
    const startRunQa = useEventCallback(() => {
        if (props.workspace || !bound.scope || !bound.machine || !bound.isCurrent()) return;
        void openStart(reviewQaStartSeed({ scope: bound.scope, sessionId: null,
            workspace: { machineId: props.machineId, cwd: props.rootPath }, comparisonReview: readShownComparison() }));
    });
    const startReview = useEventCallback(() => {
        if (props.workspace || !bound.scope || !bound.machine || !bound.isCurrent()) return;
        const shown = readShownComparison();
        pane.openDetailsTab(createComparisonReviewExecutionRunDraftDetailsTab({
            ...shown,
            origin: { scopeId: props.scopeId, tab: createSessionScmReviewDetailsTab({ comparison, view, explain, evidenceSessionId: props.evidenceSessionId, originRunId: shown.originRunId }) },
        }, props.host.sessionId ? undefined : { machineId: props.machineId, cwd: props.rootPath },
        props.host.sessionId ?? undefined), { intent: 'preview', start: true });
    });
    const commitSelectionPaths = useWorkspaceScmCommitSelectionPaths(scope);
    const commitSelectionPatches = useWorkspaceScmCommitSelectionPatches(scope);
    const workspaceRefs = useWorkspaceRefs();
    const checkoutRef = React.useMemo(() => findWorkspaceRefByScope(workspaceRefs, scope), [workspaceRefs, scope]);
    const changedFiles = React.useMemo(() => buildWorkspaceChangedFilesData({ scmSnapshot: snapshot }), [snapshot]);
    const fetchUnifiedDiffForPath = React.useCallback<ScmReviewUnifiedDiffFetcher>(async (input) => {
        return await fetchWorkspaceUnifiedDiffForPath({
            scope,
            ...input,
        });
    }, [scope]);
    const atomicSelectionPathSet = React.useMemo(() => new Set(buildCommitSelectionPathHints({
        commitSelectionPaths,
        commitSelectionPatches,
    })), [commitSelectionPatches, commitSelectionPaths]);
    const renderReviewFileActions = React.useMemo(() => {
        if (!scmWriteEnabled) return undefined;
        return (file: ScmFileStatus) => {
            if (isDirectoryLikeScmFileStatus(file)) return null;
            const selectedForCommit = isFileSelectedForCommit({
                commitStrategy: scmCommitStrategy,
                file,
                atomicSelectionPaths: atomicSelectionPathSet,
            });
            const capability = selectedForCommit
                ? snapshot?.capabilities?.writeExclude
                : snapshot?.capabilities?.writeInclude;
            const actionSupported = scmCommitStrategy === 'atomic'
                ? snapshot?.capabilities?.writeCommit === true
                : capability === true;
            if (!actionSupported) return null;
            return (
                <WorkspaceScmCommitSelectionToggleButton
                    scope={scope}
                    snapshot={snapshot ?? null}
                    scmWriteEnabled={scmWriteEnabled}
                    commitStrategy={scmCommitStrategy}
                    file={file}
                    selectedForCommit={selectedForCommit}
                    onAfterToggle={refresh}
                />
            );
        };
    }, [
        atomicSelectionPathSet,
        refresh,
        scmCommitStrategy,
        scmWriteEnabled,
        scope,
        snapshot,
    ]);

    // The comments the Files bar's toggle opens: drawn by Review under that bar, above the files.
    const reviewCommentsPanel = React.useMemo(() => reviewCommentsEnabled ? (
        <ReviewCommentsSessionSurface
            scope={bound.scope ?? undefined}
            workspaceId={checkoutRef?.id}
            workspace={{ machineId: props.machineId, path: props.rootPath }}
            execute={frontDoorActionExecutor}








            header="external"
            open={view === 'files' && commentsOpen}
            onUnresolvedCountChange={setCommentsCount}
            testID="workspace-review-comments"
                />
    ) : null, [reviewCommentsEnabled, bound.scope, checkoutRef?.id, props.machineId, props.rootPath,
        frontDoorActionExecutor,
        view, commentsOpen]);
    const barActions = React.useMemo(() => reviewCommentsEnabled && (commentsOpen || (commentsCount ?? 0) > 0)
        ? <ReviewCommentsHeaderButton compact labels={commentsLabels} unresolvedCount={commentsCount}
            expanded={commentsOpen} onPress={toggleComments} testID="workspace-review-comments-trigger" /> : null,
    [reviewCommentsEnabled, commentsOpen, commentsCount, commentsLabels, toggleComments]);
    const showProposeCommits = !props.workspace && pendingComparison && view !== 'commits' && !commitPlan?.outputs?.commitPlan;
    const proposeCommits = React.useMemo(() => showProposeCommits
        ? <ScmComparisonProposeCommits onPress={onProposeCommits} /> : undefined, [showProposeCommits, onProposeCommits]);

    // A stopped workspace whose last read had no changes keeps nothing worth marking stale: "No changes" would read as a
    // clean tree it can't vouch for, so the body says it is stopped, as a cold open does (lab project-stoppedCold).
    const stoppedWithNothingKept = error?.errorCode === MANAGED_POWER_REQUIRED && snapshot != null && selectScmChangedFileCount(snapshot) === 0;

    return (
        <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            {authoringApproval.approvalId ? <ActionApprovalPendingNotice message={t('approvals.status.open')} summary={authoringApproval.approvalSummary}
                testID="workspace-review-authoring-approval" onOpenApproval={() => router.push(
                    buildApprovalHref(authoringApproval.approvalId!, props.serverId),
                )} /> : null}
            {snapshot && !stoppedWithNothingKept ? <SourceControlStaleSnapshotNotice error={error} workspaceScope={scope} onRetry={() => { void refresh(); }} testID="workspace-review-stale" /> : null}
            <InputTypePickerHostProvider enabled={presented} requiresPluginTypes={false} machineId={props.machineId} serverId={props.serverId}
                contextKey={JSON.stringify([props.serverId, props.machineId, props.rootPath])}>
            <WorkspaceScmReviewBody onVisibleFileRowCountChange={setIndexPageSize} activeReviewFile={activeReviewFile} comparison={comparison} view={view} scopeLabel={scopeLabel} scopeDetail={scopeDetail}
                hostSwitch={props.hostSwitch}
                barMenuSection={commentsMenuSection}
                barPanel={reviewCommentsPanel}
                barActions={barActions}
                views={props.workspace ? MANAGED_REVIEW_VIEWS : pendingComparison ? PENDING_REVIEW_VIEWS : CAPTURED_REVIEW_VIEWS}
                commitsCount={commitPlan?.outputs?.commitPlan?.value?.groups.length ?? null}
                onStartReview={startReview} reviewDisabled={reviewDisabled}
                // A Session's comparison is tried from that Session, whose menu has its own Run QA.
                onRunQa={props.host.sessionId ? undefined : startRunQa}
                reviewDisabledReason={reviewDisabledReason}
                onProposeCommits={!props.workspace && pendingComparison ? onProposeCommits : undefined}
                proposeCommits={proposeCommits}
                renderCommits={({ layout, renderBar }) => <WorkspaceCommitsView scope={scope} scopeId={props.scopeId}
                    {...bound.restoration}
                    comparison={comparison} branch={snapshot?.branch.detached ? null : snapshot?.branch.head ?? null} layout={layout === 'phone' ? 'phone' : 'wide'}
                    active={presented} renderBar={() => renderBar()} onShowInGit={props.onShowInGit} />}
                filesState={comparison.kind === 'workingTree' && !comparison.comparisonId
                    ? (loading || (liveFiles && indexPageSize === null)) && !snapshot ? (reachability.unreachable ? <CheckoutUnreachableState reachability={reachability} testID="scm-review-unreachable" /> : <PaneLoadingFallback />)
                        : error && (!snapshot || stoppedWithNothingKept) ? <SourceControlUnavailableState details={error.message} errorCode={error.errorCode} failure={error.failure} workspaceScope={scope} onRetry={() => { void refresh(); }} />
                            : snapshot?.repo.isRepo === false ? <NotSourceControlRepositoryState /> : null
                    : !capture.comparison ? capture.loading ? <PaneLoadingFallback />
                        : <SourceControlUnavailableState details={capture.error ?? t('scmComparison.unsupportedReason')}
                            failure={capture.failure ?? undefined} onRetry={capture.retry} /> : null}
                scopeOptions={scopeOptions} evidenceSessionId={props.evidenceSessionId} onLoadMoreEvidenceSessions={props.onLoadMoreEvidenceSessions}
                onSelectComparison={onSelectComparison}
                onSelectView={onSelectView} rootPath={props.rootPath}
                fileCount={fileCount}
                reading={reading} readingSummary={readingSummary} explainEvidence={explainPresented ? evidence : undefined}
                marksAvailable={marks.unavailableReason === null && marks.record !== null} marksPending={marks.pending}
                modelLabel={bound.viewModel?.producer?.modelId} explain={explain} onExplainChange={onExplainChange}
                onExplainDraft={!props.workspace && bound.scope && bound.machine && comparison.kind !== 'session' && comparison.kind !== 'turnCheckpoint'
                    ? onExplainDraft : undefined}
                renderWalkthrough={({ layout, renderBar, onShowFiles, initialStopId }) => <View testID="workspace-walkthrough" style={{ flex: 1, minHeight: 0 }}>
                    <ScmWalkthroughEntry bound={bound} displayMachineId={props.machineId} serverId={props.serverId}
                        sessionId={props.host.sessionId} startedReviewRunIds={props.host.sessionId ? startedReviewRunIds : null}
                        comparison={comparison} scopeLabel={scopeLabel} scopeDetail={scopeDetail} layout={layout} initialStopId={initialStopId}
                        reviewedMarks={marks}
                        renderBar={renderBar} onShowFiles={onShowFiles}
                        onOpenFile={layout === 'phone' ? openCapturedFile : (path) => openReviewFile(props.onOpenFile, path, displayedComparison?.repository.rootPath)}
                        onAskStop={bound.capturedComparison ? (stop, question) => {
                            if (!readingIsCurrent() || !bound.capturedComparison) return;
                            onAsk({ comparison: bound.capturedComparison, result: bound.viewModel?.savedResult ?? null, stop,
                                ...(question ? { question } : {}), isCurrent: readingIsCurrent });
                        } : undefined} />
                </View>}
                renderFiles={(comparisonChrome) => comparison.kind !== 'workingTree' || comparison.comparisonId
                    ? capture.comparison ? <CapturedComparisonFilesView activeReviewFile={activeReviewFile} comparison={capture.comparison} reviewScopeKey={activeReviewFileKey}
                        onOpenFile={openCapturedFile}
                        error={capture.error}
                        active={presented && view === 'files'}
                        workspaceScope={scope} discardEnabled={scmWriteEnabled && snapshot?.capabilities?.writeDiscard === true}
                        sessionId={props.evidenceSessionId ?? props.host.sessionId ?? undefined}
                        marks={bound.capturedComparison?.id === capture.comparison.id ? marks : undefined} onRefresh={capture.retry}
                        scopeChoice={{ latestTurnId }}
                        host={props.host} serverId={props.serverId} page={capture.page} onLoadMore={capture.loadMore} loadingMore={capture.loading}
                        comparisonChrome={comparisonChrome} maxFiles={maxFiles} maxChangedLines={maxChangedLines}
                        initialScrollTop={mountedInitialReviewState.scrollTop} onScrollTopChange={onScrollTopChange}
                        initialCollapsedPaths={mountedInitialReviewState.collapsedPaths} onCollapsedPathsChange={onCollapsedPathsChange} />
                        : capture.loading ? <PaneLoadingFallback /> : <SourceControlUnavailableState details={capture.error ?? t('scmComparison.unsupportedReason')}
                            failure={capture.failure ?? undefined} onRetry={capture.retry} />
                    : <ChangedFilesReview
                activeReviewFile={activeReviewFile}
                detailsHeader={WORKSPACE_REVIEW_DETAILS_HEADER}
                theme={theme}
                reviewScopeKey={activeReviewFileKey}
                snapshot={snapshot ?? null}
                onLoadMore={loadMore}
                onLoadFile={loadFile}
                loadingMore={loadingMore}
                changedFilesViewMode="repository"

                allRepositoryChangedFiles={changedFiles.allRepositoryChangedFiles}
                sessionAttributedFiles={NO_WORKSPACE_SESSION_ATTRIBUTION}
                repositoryOnlyFiles={changedFiles.allRepositoryChangedFiles}

                maxFiles={maxFiles}
                maxChangedLines={maxChangedLines}
                onFilePress={onFilePress}
                onFilePressPinned={onFilePressPinned}
                renderFileActions={renderReviewFileActions}
                rowDensity="compact"
                reviewCommentsEnabled={reviewCommentsEnabled}
                reviewCommentDrafts={reviewCommentDrafts}
                onUpsertReviewCommentDraft={reviewDraftHandlers.onUpsertReviewCommentDraft}
                onDeleteReviewCommentDraft={reviewDraftHandlers.onDeleteReviewCommentDraft}
                onReviewCommentError={reviewDraftHandlers.onReviewCommentError}
                workspaceScope={scope}
                hunkReview={hunkReview}
                fetchUnifiedDiffForPath={fetchUnifiedDiffForPath}
                comparisonChrome={comparisonChrome}
                initialScrollTop={mountedInitialReviewState.scrollTop} onScrollTopChange={onScrollTopChange}
                initialCollapsedPaths={mountedInitialReviewState.collapsedPaths} onCollapsedPathsChange={onCollapsedPathsChange}
            />} />
            </InputTypePickerHostProvider>
        </View>
    );
});
