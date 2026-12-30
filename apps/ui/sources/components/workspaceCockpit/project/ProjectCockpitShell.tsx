import * as React from 'react';
import { View } from 'react-native';

import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { ProjectDetailsMainPanel } from '@/components/projects/detail/ProjectDetailsMainPanel';
import { ProjectOverviewWidgets } from '@/components/projects/detail/ProjectOverviewWidgets';
import { ProjectBrowseFilesSurface } from '@/components/projects/detail/surfaces/ProjectBrowseFilesSurface';
import { ProjectGitSurface } from '@/components/projects/detail/surfaces/ProjectGitSurface';
import { WorkspaceSourceControlView } from '@/components/projects/scm/WorkspaceSourceControlView';
import { useDestinationParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { ProjectTerminalSurface } from '@/components/projects/detail/surfaces/ProjectTerminalSurface';
import { ProjectRightPanelBrowserView } from '@/components/projects/detail/browser/ProjectRightPanelBrowserView';
import { ProjectRightPanelServicesView } from '@/components/projects/detail/services/ProjectRightPanelServicesView';
import { ServerFolderUnavailableState } from '@/components/projects/ServerFolderUnavailableState';
import { ProjectScriptsBody, resolveProjectScriptsWorkspace } from '@/components/projects/projectSetup/ProjectScriptsBody';
import { ProjectContextBody } from '@/components/projects/context/ProjectContextBody';
import { ProjectExperimentsBody } from '@/components/projects/experiments/ProjectExperimentsBody';
import { ProjectMemoryBody } from '@/components/projects/memory/ProjectMemoryBody';
import { ProjectSessionDefaultsBody } from '@/components/projects/sessionDefaults/ProjectSessionDefaultsBody';
import { ProjectDeploymentsBody } from '@/components/projects/deployments/ProjectDeploymentsBody';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { presentPageEditorOpening } from '@/components/projects/deployments/versions/presentPageEditorOpening';
import { workspaceScopeFromAddress, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { readPageEditorOpening, useOpenAddressedPage } from '@/components/browser/pageEditor/openPageEditor';
import { useOpenBrowserTargetInWorkspace } from '@/components/browser/surfaces/useOpenBrowserTargetInWorkspace';
import { resolveBrowserSurfacePlatform } from '@/components/browser/surfaces/useBrowserSurfaceHostProps';
import { useDeviceType } from '@/utils/platform/responsive';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { usePresentedValue } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServicesOpenInBrowser } from '@/components/sessions/localServices/useServicesOpenInBrowser';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useProjectSurfaceActions } from '@/components/projects/detail/useProjectSurfaceActions';
import { useProjectSurfaceController } from '@/components/projects/detail/useProjectSurfaceController';
import { useProjectRouteSurfaceSync } from '@/components/projects/detail/useProjectRouteSurfaceSync';
import type { ProjectMobileSurface, ProjectAttachedDashboardSelection, ProjectPageSelection } from './projectCockpitState';
import { PluginProjectPageBody } from '@/components/projects/detail/PluginProjectPageBody';
import { projectPageActionsKey } from '@/components/projects/shell/ProjectShellHeader';
import { PageActionsLendScope } from '@/components/navigation/stackHeaderActions';
import { normalizeProjectPage } from './projectCockpitState';
import { usePublishProjectUiContext } from '@/components/projects/navigation/useProjectPageCatalog';

type ProjectCockpitShellProps = Readonly<{
    workspaceRef: WorkspaceRefV1;
    scopeId: string;
    activeRootPath: string;
    activeWorktreeId?: string | null;
    layoutId?: string;
    attachedDashboard?: ProjectAttachedDashboardSelection;
    surface: ProjectMobileSurface;
    selection?: ProjectPageSelection;
    isFocused: boolean;
    onSelectRootPath: (path: string) => void;
}>;

/**
 * The Project's page under its header. The Project screen owns checkout announcements. The cockpit
 * resolves its Home's credential once and lends it to every reader below, as a Session's destination
 * scope does: a page that returns from hiding (Code) keeps that resolution instead of reading it again.
 */
export const ProjectCockpitShell = React.memo(function ProjectCockpitShell(props: ProjectCockpitShellProps) {
    return <ProjectCredentialScope serverId={props.workspaceRef.serverId}>
        <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <ProjectCockpitSurface {...props} />
        </View>
    </ProjectCredentialScope>;
});

function ProjectCredentialScope(props: React.PropsWithChildren<Readonly<{ serverId: string }>>) {
    const credentialScope = useServerCredentialAccountScopeBinding(props.serverId);
    return <ServerCredentialAccountScopeBindingProvider serverId={props.serverId} state={credentialScope}>
        {props.children}
    </ServerCredentialAccountScopeBindingProvider>;
}

const selectNoPaneScopeState = () => null;

const ProjectCockpitSurface = React.memo((props: ProjectCockpitShellProps) => {
    usePublishProjectUiContext(props.workspaceRef, props.activeWorktreeId);
    const { navigateToSurface, navigateToPage, selectDashboard, checkoutWorkspace, workspaceScope, codeLocation, navigateCodeLocation, openCodeHistory, openRepositoryCommit } = useProjectSurfaceController({
        scopeId: props.scopeId,
        workspaceRef: props.workspaceRef,
        activeRootPath: props.activeRootPath,
        activeWorktreeId: props.activeWorktreeId,
    });
    const isPhone = useDeviceType() === 'phone';
    const { binding: accountLifetime } = useServerCredentialAccountScopeBinding(props.workspaceRef.serverId);
    const browserPane = useAppPaneScope(isPhone ? `${props.scopeId}:browser` : props.scopeId, selectNoPaneScopeState);
    const checkoutScope = checkoutWorkspace ? workspaceScopeFromAddress(checkoutWorkspace) : workspaceScope;
    useOpenBrowserTargetInWorkspace({
        scopeId: props.scopeId,
        scope: isPhone ? 'sessionMobile' : 'workspaceDetails',
        accountLifetime,
        platform: resolveBrowserSurfacePlatform(),
        openDetailsTab: (tab, options) => {
            browserPane.openDetailsTab(tab, options);
            if (isPhone) navigateToSurface('browser');
        },
        localServiceAddressScope: { machineId: checkoutScope.machineId, scope: 'workspace', workspaceRoot: checkoutScope.rootPath },
    });
    const openPage = useDestinationParamsSelector(readPageEditorOpening);
    const dispatchPane = useAppPaneContext(value => value.dispatch);
    const { requestApproval } = useActionApprovalContinuation({ scopeKey: `${props.scopeId}:open-page`,
        serverId: props.workspaceRef.serverId, onExecuted: () => {} });
    useOpenAddressedPage({ scopeId: props.scopeId, lifetime: accountLifetime, token: openPage,
        onSettled: result => {
            // The person came for the page, not for the Project beside it; closing the page brings the Project back.
            if (result.kind === 'ok' && !isPhone) dispatchPane({ type: 'setMainHidden', scopeId: props.scopeId, hidden: true });
            presentPageEditorOpening(result, requestApproval);
        } });
    useProjectRouteSurfaceSync({
        scopeId: props.scopeId,
        workspaceRef: props.workspaceRef,
        activeRootPath: props.activeRootPath,
        activeWorktreeId: props.activeWorktreeId,
        isFocused: props.isFocused,
        surface: props.surface,
    });

    const navigateToBrowse = React.useCallback(() => {
        navigateToSurface('browse');
    }, [navigateToSurface]);

    const actions = useProjectSurfaceActions({
        scopeId: props.scopeId,
        workspaceRef: props.workspaceRef,
        activeRootPath: props.activeRootPath,
        onRevealInFilesTreeNavigate: navigateToBrowse,
    });

    const pluginPage = props.selection?.kind === 'plugin' && normalizeProjectPage(props.surface) ? props.selection : null;
    const showCode = !pluginPage && props.surface === 'code';
    const showChanges = !pluginPage && isChangesSurface(props.surface);

    // Code, once opened, stays built while another page shows (as the Machine page's tabs do): hidden, it
    // withdraws its effects and keeps the props it last presented, so a return draws the same tree.
    return <>
        <RetainedPanelSurface isActive={showCode} hiddenMode="activity">
            <PresentedProjectFilesScreen
                workspaceRef={props.workspaceRef}
                activeWorktreeId={props.activeWorktreeId}
                scopeId={props.scopeId}
                scope={workspaceScope}
                onOpenFile={actions.openFileInDetails}
                onOpenFilePinned={actions.openFileInDetailsPinned}
                location={codeLocation}
                onNavigate={navigateCodeLocation}
                onOpenHistory={openCodeHistory}
            />
        </RetainedPanelSurface>
        {/* Changes, once opened, stays built too, as the side pane's Git tab does: hidden, its Review keeps its rows
            (and the large-repository model behind them) without reading, so a return draws the same list. */}
        <RetainedPanelSurface isActive={showChanges}>
            <ProjectChangesScreen scopeId={props.scopeId} workspaceScope={workspaceScope}
                onSelectRootPath={props.onSelectRootPath} actions={actions} onShowAllChanges={openRepositoryCommit} />
        </RetainedPanelSurface>
        {pluginPage && <PageActionsLendScope scopeKey={projectPageActionsKey(props.scopeId)}>
            <PluginProjectPageBody selection={pluginPage} />
        </PageActionsLendScope>}
        {!pluginPage && !showCode && !showChanges && <ProjectCockpitPage {...props} workspaceScope={workspaceScope}
            checkoutWorkspace={checkoutWorkspace} navigateToPage={navigateToPage}
            selectDashboard={selectDashboard} actions={actions} />}
    </>;
});

type ProjectFilesScreenProps = React.ComponentProps<typeof ProjectBrowseFilesSurface>;

function ProjectFilesScreen(props: ProjectFilesScreenProps) {
    return (
        <View testID="project-files-screen" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <React.Suspense fallback={<PaneLoadingFallback />}>
                <ProjectBrowseFilesSurface {...props} />
            </React.Suspense>
        </View>
    );
}

/** The retained Code body keeps the props it was last presented with until it shows again. */
function PresentedProjectFilesScreen(props: ProjectFilesScreenProps) {
    return <ProjectFilesScreen {...usePresentedValue(props)} />;
}

const isChangesSurface = (surface: ProjectMobileSurface) => surface === 'changes' || surface === 'git';

const selectCommitFolder = (params: Readonly<Record<string, string | string[] | undefined>>): string | undefined =>
    Array.isArray(params.commitFolder) ? params.commitFolder[0] : params.commitFolder;

function ProjectChangesScreen(props: Readonly<{
    scopeId: string;
    workspaceScope: WorkspaceScopeBase;
    onSelectRootPath: (path: string) => void;
    actions: ReturnType<typeof useProjectSurfaceActions>;
    onShowAllChanges: ProjectSurfaceController['openRepositoryCommit'];
}>) {
    const commitFolder = useDestinationParamsSelector(selectCommitFolder);
    const { openFileInDetails, openFileInDetailsPinned, openReviewAllChanges, openStashDetails, openCreateWorktreeFlow,
        openCommitInDetails, revealInFilesTree } = props.actions;
    return (
        <View testID="project-git-screen" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <React.Suspense fallback={<PaneLoadingFallback />}>
                {commitFolder !== undefined ? (
                    <WorkspaceSourceControlView
                        key={commitFolder}
                        {...props.workspaceScope}
                        commitFolder={commitFolder}
                        onShowAllChanges={props.onShowAllChanges}
                        onOpenFile={openFileInDetails}
                        onOpenFilePinned={openFileInDetailsPinned}
                        onRevealInFilesTree={revealInFilesTree}
                    />
                ) : <ProjectGitSurface
                    scopeId={props.scopeId}
                    {...props.workspaceScope}
                    onOpenFile={openFileInDetails}
                    onOpenFilePinned={openFileInDetailsPinned}
                    onOpenReviewAllChanges={openReviewAllChanges}
                    onOpenStashDetails={openStashDetails}
                    onOpenCommit={openCommitInDetails}
                    onSelectWorkspacePath={props.onSelectRootPath}
                    onRequestCreateWorktreeFromAnotherBranch={openCreateWorktreeFlow}
                    onRevealInFilesTree={revealInFilesTree}
                />}
            </React.Suspense>
        </View>
    );
}

type ProjectSurfaceController = ReturnType<typeof useProjectSurfaceController>;

/** Every page other than Code and Changes, drawn for the current page only. */
function ProjectCockpitPage(props: ProjectCockpitShellProps & Pick<ProjectSurfaceController,
    'checkoutWorkspace' | 'navigateToPage' | 'selectDashboard'> & Readonly<{
    workspaceScope: WorkspaceScopeBase;
    actions: ReturnType<typeof useProjectSurfaceActions>;
}>) {
    const { workspaceScope, checkoutWorkspace, navigateToPage, selectDashboard } = props;
    const { openFileInDetails, openFileInDetailsPinned } = props.actions;
    if (props.surface === 'browse') {
        return <ProjectFilesScreen workspaceRef={props.workspaceRef} activeWorktreeId={props.activeWorktreeId}
            scopeId={props.scopeId} scope={workspaceScope} onOpenFile={openFileInDetails} onOpenFilePinned={openFileInDetailsPinned} />;
    }

    if (props.surface === 'terminal') {
        return (
            <View testID="project-terminal-screen" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
                <React.Suspense fallback={<PaneLoadingFallback />}>
                    <ProjectTerminalSurface
                        scopeId={props.scopeId}
                        workspaceRefId={props.workspaceRef.id}
                        machineId={workspaceScope.machineId}
                        rootPath={props.activeRootPath}
                        serverId={props.workspaceRef.serverId}
                        workspace={checkoutWorkspace}
                        presentation="page"
                        onHideWorkspace={() => navigateToPage('overview')}
                    />
                </React.Suspense>
            </View>
        );
    }

    if (props.surface === 'browser') {
        return (
            <View testID="project-browser-screen" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
                <React.Suspense fallback={<PaneLoadingFallback />}>
                    <ProjectRightPanelBrowserView workspaceRefId={props.workspaceRef.id} scopeId={`${props.scopeId}:browser`} workspaceScope={workspaceScope} />
                </React.Suspense>
            </View>
        );
    }

    if (props.surface === 'services') {
        return <ProjectServicesSurface {...props} />;
    }

    if (props.surface === 'overview') {
        return <ProjectOverviewWidgets workspaceRef={props.workspaceRef} activeRootPath={props.activeRootPath} activeWorktreeId={props.activeWorktreeId} layoutId={props.layoutId}
            attachedDashboard={props.attachedDashboard}
            onSelectDashboard={selectDashboard} />;
    }

    const openServices = () => navigateToPage('services');
    if (props.surface === 'scripts') {
        const scriptsWorkspace = checkoutWorkspace ? resolveProjectScriptsWorkspace(checkoutWorkspace) : null;
        return scriptsWorkspace ? <ProjectScriptsBody workspace={scriptsWorkspace} testID="project-scripts-screen" onOpenServices={openServices} outputScopeId={props.scopeId} />
            : <ServerFolderUnavailableState addressUnknown={!checkoutWorkspace} />;
    }

    if (props.surface === 'context') {
        return <ProjectContextBody workspaceRef={props.workspaceRef} testID="project-context-screen" />;
    }

    if (props.surface === 'deployments') {
        return <ProjectDeploymentsBody workspaceRef={props.workspaceRef} isFocused={props.isFocused} />;
    }

    if (props.surface === 'memory') {
        return <ProjectMemoryBody workspaceRef={props.workspaceRef} testID="project-memory-screen" />;
    }

    if (props.surface === 'experiments') {
        return <ProjectExperimentsBody workspaceRef={props.workspaceRef} isFocused={props.isFocused} />;
    }

    if (props.surface === 'defaults') {
        return <ProjectSessionDefaultsBody workspaceRef={props.workspaceRef} testID="project-session-defaults-screen" />;
    }

    return (
        <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <ProjectDetailsMainPanel
                workspaceRef={props.workspaceRef}
                scopeId={props.scopeId}
                activeRootPath={props.activeRootPath}
                activeWorktreeId={props.activeWorktreeId}
                onSelectRootPath={props.onSelectRootPath}
            />
        </View>
    );
}

const ProjectServicesSurface = React.memo((props: ProjectCockpitShellProps & Readonly<{
    navigateToPage: ProjectSurfaceController['navigateToPage'];
}>) => {
    const isPhone = useDeviceType() === 'phone';
    const addService = React.useCallback(() => {
        props.navigateToPage('scripts');
    }, [props.navigateToPage]);
    const { binding: accountLifetime } = useServerCredentialAccountScopeBinding(props.workspaceRef.serverId);
    const openServiceInBrowser = useServicesOpenInBrowser({
        scopeId: props.scopeId,
        scope: isPhone ? 'sessionMobile' : 'workspaceDetails',
        accountLifetime,
        machineId: props.workspaceRef.machineId,
        serverId: props.workspaceRef.serverId,
        register: false,
    });

    return (
        <View testID="project-services-screen" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <React.Suspense fallback={<PaneLoadingFallback />}>
                <ProjectRightPanelServicesView
                    outputScopeId={props.scopeId}
                    machineId={props.workspaceRef.machineId}
                    workspaceRefId={props.workspaceRef.id}
                    serverId={props.workspaceRef.serverId}
                    workspaceRoot={props.activeRootPath}
                    onOpenServiceInBrowser={openServiceInBrowser}
                    presentation="page"
                    onAddService={addService}
                    testID="project-services-page"
                />
            </React.Suspense>
        </View>
    );
});
