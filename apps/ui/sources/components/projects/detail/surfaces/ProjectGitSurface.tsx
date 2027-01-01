import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useWorkspaceScmTabState } from '@/components/workspaces/scm/useWorkspaceScmTabState';
import * as React from 'react';
import { Modal } from '@/modal';
import type { SelectedCommitReview } from '@/components/sessions/files/comparison/filesComparison';
import { captureScmComparisonForSession } from '@/sync/ops/scmDiffSummary/generate';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { View } from 'react-native';

import { WorkspaceRightPanelGitView } from '@/components/projects/scm/WorkspaceRightPanelGitView';
import { WorkspaceScmReviewDetailsView, workspaceScmReviewRouteKey, type WorkspaceScmReviewDetailsViewProps } from '@/components/projects/panes/details/views/WorkspaceScmReviewDetailsView';
import { SessionListQueryHomeIdentityRefusal } from '@/components/sessions/shell/SessionListQueryHomeIdentityRefusal';
import { useScmReviewTabState } from '@/components/sessions/files/comparison/useSessionScmReviewTabState';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';
import { useDestinationParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { parseSessionPaneUrlState, serializeSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { useProjectSessions, useSessionListRowRenderablesForItems, useWorkspaceRefs } from '@/sync/domains/state/storage';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { projectReviewEvidenceSessions, type ProjectReviewEvidenceSession } from './projectReviewEvidenceSessions';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SESSION_DETAILS_SCM_REVIEW_TAB_KEY } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';

const selectReviewRoute = (params: Readonly<Record<string, string | string[] | undefined>>) => {
    const details = parseSessionPaneUrlState(params)?.details;
    return details?.kind === 'scmReview' ? details : null;
};

/** Only the presented review demands the canonical, separately admitted Project roster; a retained hidden pane does not. */
function ProjectReviewSurface(props: WorkspaceScmReviewDetailsViewProps) {
    const refs = useWorkspaceRefs();
    const checkout = findWorkspaceRefByScope(refs, props);
    const project = React.useMemo(() => checkout ? projectWorkspaceRefV1(checkout) : null,
        [checkout?.serverId, checkout?.projectKey, checkout?.id]);
    const presented = useLayoutPresentationActive();
    const roster = useProjectSessions(presented ? project : null);
    const rows = useSessionListRowRenderablesForItems(roster.items);
    const publishedEvidence = React.useRef<readonly ProjectReviewEvidenceSession[] | undefined>(undefined);
    const evidenceSessions = React.useMemo(() => {
        const next = projectReviewEvidenceSessions(roster.items, rows, props, publishedEvidence.current);
        publishedEvidence.current = next;
        return next;
    }, [roster.items, rows, props.machineId, props.rootPath]);
    return <>
        {roster.identityConflictServerId ? <SessionListQueryHomeIdentityRefusal
            serverId={roster.identityConflictServerId} testID="project-review-evidence.home-identity" /> : null}
        <WorkspaceScmReviewDetailsView {...props} evidenceSessions={evidenceSessions} onLoadMoreEvidenceSessions={roster.loadMore} />
    </>;
}

export const ProjectGitSurface = React.memo((props: WorkspaceScopeBase & Readonly<{
    scopeId: string;
    onOpenFile: (fullPath: string, rootPath?: string) => void;
    onOpenFilePinned: (fullPath: string, rootPath?: string) => void;
    onOpenReviewAllChanges: () => void;
    onOpenStashDetails: () => void;
    onOpenCommit: (sha: string) => void;
    onSelectWorkspacePath: (path: string) => void;
    onRequestCreateWorktreeFromAnotherBranch: () => void;
    onRevealInFilesTree: (fullPath: string) => void;
}>) => {
    const pane = useAppPaneScope(props.scopeId, scope => ({
        gitTabState: scope?.right.tabState.git,
        reviewTabState: scope?.details.tabState[SESSION_DETAILS_SCM_REVIEW_TAB_KEY],
    }));
    const router = useRouter();
    const routeResource = useDestinationParamsSelector(selectReviewRoute, areSnapshotProjectionsEquivalent);
    const { activeGitSubTab, setActiveGitSubTab } = useWorkspaceScmTabState({
        scopeState: { right: { tabState: { git: pane.scopeState.gitTabState } } }, setRightTabState: pane.setRightTabState,
    });
    const reviewHost = props.workspace ? tryBuildWorkspaceCacheKey(props) ?? '' : JSON.stringify([props.serverId, props.machineId, props.rootPath]);
    const { persistedReviewTabState, setPersistedReviewTabState } = useScmReviewTabState(
        reviewHost, { patchDetailsTabState: pane.patchDetailsTabState },
        SESSION_DETAILS_SCM_REVIEW_TAB_KEY, pane.scopeState.reviewTabState);
    const mode = !routeResource?.originRunId && persistedReviewTabState?.projectChangesMode === 'git' ? 'git' : 'review';
    const selectMode = React.useCallback((next: string) => {
        if (next === 'git' && routeResource?.originRunId) {
            const params = serializeSessionPaneUrlState({ details: routeResource });
            router.setParams(Object.fromEntries(Object.keys(params).map(key => [key, undefined])));
        }
        setPersistedReviewTabState({ projectChangesMode: next });
    }, [routeResource, router, setPersistedReviewTabState]);
    // Review | Git leads the review's own comparison bar (one line of chrome); in Git it heads Git's pane.
    const reviewLabel = t('files.toolbar.review');
    const gitLabel = t('session.rightPanel.tabs.git');
    const modeSwitch = React.useMemo(() => <SegmentedTabBar tabs={[{ id: 'review', label: reviewLabel }, { id: 'git', label: gitLabel }]}
        activeTabId={mode} onSelectTab={selectMode}
        testIDPrefix="project-changes-mode" segmentSizing="content" />, [gitLabel, mode, reviewLabel, selectMode]);
    const showInGit = React.useCallback(() => { selectMode('git'); setActiveGitSubTab('commit'); },
        [selectMode, setActiveGitSubTab]);
    const { binding: reviewBinding } = useServerCredentialAccountScopeBinding(props.serverId);
    const reviewRouteKey = workspaceScmReviewRouteKey(routeResource);
    const openReviewAllChanges = props.onOpenReviewAllChanges;
    const openVisibleReview = React.useCallback((selected?: SelectedCommitReview) => {
        const open = (comparison: { kind: 'workingTree'; area?: 'included'; comparisonId?: string }) => {
            setPersistedReviewTabState({
                workspaceReviewHost: reviewHost,
                workspaceReviewRouteKey: reviewRouteKey,
                workspaceReviewTarget: { comparison, view: 'files' },
            });
            openReviewAllChanges();
        };
        if (!selected) {
            open({ kind: 'workingTree' });
            return;
        }
        if (!reviewBinding?.isCurrent()) {
            Modal.alert(t('common.error'), t('scmComparison.unsupportedReason'));
            return;
        }
        const { commitSelection, ...source } = selected;
        const capture = async () => {
            const result = await captureScmComparisonForSession({
                machineId: props.machineId,
                workspace: props.workspace,
                scope: reviewBinding.scope,
                shouldContinue: reviewBinding.isCurrent,
                input: { cwd: props.rootPath, source, ...(commitSelection ? { commitSelection } : {}) },
            });
            if (!reviewBinding.isCurrent()) return;
            if (!result.success || result.comparison.inventory.state !== 'complete') {
                const error = result.success ? result.comparison.inventory.reasons[0] : result.error;
                Modal.alert(t('common.error'), error || t('scmComparison.unsupportedReason'));
                return;
            }
            open({ ...source, comparisonId: result.comparison.id });
        };
        fireAndForget(capture(), { tag: 'ProjectGitSurface.captureSelectedReview' });
    }, [props.machineId, props.rootPath, props.workspace, openReviewAllChanges, reviewBinding, reviewHost, reviewRouteKey, setPersistedReviewTabState]);
    return (
        <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            {mode === 'git' ? modeSwitch : null}
            {mode === 'review' ? <ProjectReviewSurface scopeId={props.scopeId} hostSwitch={modeSwitch}
                {...(routeResource?.kind === 'scmReview' ? routeResource : {})}
                serverId={props.serverId} machineId={props.machineId} rootPath={props.rootPath}
                workspace={props.workspace}
                onOpenFile={props.onOpenFile} onOpenFilePinned={props.onOpenFilePinned}
                onShowInGit={showInGit} /> : <WorkspaceRightPanelGitView
            activeSubTabId={activeGitSubTab}
            onActiveSubTabChange={setActiveGitSubTab}
            serverId={props.serverId}
            machineId={props.machineId}
            rootPath={props.rootPath}
            workspace={props.workspace}
            onOpenFile={props.onOpenFile}
            onOpenFilePinned={props.onOpenFilePinned}
            onOpenReviewAllChanges={openVisibleReview}
            onOpenStashDetails={props.onOpenStashDetails}
            onOpenCommit={props.onOpenCommit}
            onSelectWorkspacePath={props.onSelectWorkspacePath}
            onRequestCreateWorktreeFromAnotherBranch={props.onRequestCreateWorktreeFromAnotherBranch}
            onRevealInFilesTree={props.onRevealInFilesTree}
        />}
        </View>
    );
});
