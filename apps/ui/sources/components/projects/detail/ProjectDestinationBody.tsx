import * as React from 'react';
import { Stack, useIsFocused, useLocalSearchParams, usePathname } from '@/components/appShell/workspace/destinationRoute';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { AppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { ProjectDetailScreen } from '@/components/projects/ProjectDetailScreen';
import { acceptProjectWorktreeCheckout } from './acceptProjectWorktreeCheckout';
import { buildProjectPaneScopeId } from './projectPaneScope';
import { useProjectInitialResource } from './useProjectInitialResource';
import { useProjectRouteActions } from './useProjectRouteActions';
import { ProjectPageBackProvider, useProjectPageBackRegistration } from './projectPageBack';
import { useProjectRouteHeaderOptions } from './useProjectRouteHeaderOptions';
import { PROJECT_ROUTE_ROOT_SENTINEL, readProjectAttachedDashboardSelection, readProjectRouteCheckoutRootPath, readProjectRouteStringParam, readProjectRouteWorktreeSelection, readProjectSelectedRouteResource, replaceProjectRouteSelection } from './projectRouteState';
import { ProjectCheckoutSelectionContext, useAddressedWorkspaceRefResolutionById } from './useWorkspaceRefById';
import { resolveProjectCockpitRouteFromPathname } from '@/components/workspaceCockpit/project/projectCockpitState';
import { useProjectRouteRouterRef } from './useProjectRouteRouterRef';
import { useResolvedRepoWorktreeSelection } from '@/components/workspaces/scm/worktrees/useResolvedRepoWorktreeSelection';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { findVisibleRepoWorktreeByPath } from '@/components/workspaces/scm/worktrees/repoWorktreeIdentity';
import { useProjectLastMobileSurface } from '@/sync/domains/state/storage';
import { persistProjectSelectionUiState, useProjectSelectionUiState } from '@/sync/domains/state/projectSelectionUiState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SourceControlUnavailableState } from '@/components/workspaces/scm/states/SourceControlUnavailableState';
import { ProjectPhoneHead } from '@/components/projects/shell/ProjectShellHeaderHost';
import type { ProjectHeaderActionsProps } from './ProjectHeaderActions';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';

export const ProjectDestinationBody = React.memo(() => {
    const routerRef = useProjectRouteRouterRef();
    const isFocused = useIsFocused();
    const pathname = usePathname();
    const params = useLocalSearchParams<Record<string, string | string[]>>();
    const workspaceRefId = readProjectRouteStringParam(params.workspaceRefId) ?? '';
    const serverId = readProjectRouteStringParam(params.serverId);
    const workspaceResolution = useAddressedWorkspaceRefResolutionById(workspaceRefId, serverId);
    const workspaceRef = workspaceResolution.kind === 'resolved' ? workspaceResolution.ref : null;
    const checkoutSelection = workspaceResolution.kind === 'resolved' ? workspaceResolution.checkoutSelection : null;
    const preferenceKeys = checkoutSelection?.preferenceKeys ?? null;
    const rememberedPage = useProjectLastMobileSurface(workspaceRefId, workspaceRef?.serverId ?? serverId);
    const surfaceHint = readProjectRouteStringParam(params.mobileSurface);
    const pageRoute = React.useMemo(() => resolveProjectCockpitRouteFromPathname(pathname, rememberedPage, surfaceHint),
        [pathname, rememberedPage, surfaceHint]);
    const page = pageRoute?.page ?? 'overview';
    const pageSelection = pageRoute?.selection;
    const surface = pageRoute?.surface ?? page;
    const showWorktrees = readProjectRouteStringParam(params.showWorktrees) === '1';
    const scopeId = useDestinationPaneScopeId(buildProjectPaneScopeId(workspaceRefId, workspaceRef?.serverId ?? serverId));
    const pane = useAppPaneScope(scopeId, () => null);
    const paneContext = React.useContext(AppPaneContext);
    const { resourcePending, backToStash } = useProjectInitialResource(pane, workspaceRef);
    const { activeRootPath: persistedActiveRootPath, worktreeId: persistedWorktreeId } = useProjectSelectionUiState(preferenceKeys);
    const fallbackRootPath = workspaceRef?.rootPath ?? readProjectRouteStringParam(params.activeRootPath) ?? '';
    const selectionInput = {
        rawWorktreeId: params.worktreeId,
        rawLegacyActiveRootPath: params.activeRootPath,
        defaultRootPath: fallbackRootPath,
        persistedActiveRootPath,
        persistedWorktreeId,
    };
    const selection = readProjectRouteWorktreeSelection(selectionInput);
    const pluginNeedsCheckoutDiscovery = pageSelection?.kind === 'plugin' && readProjectRouteCheckoutRootPath(selectionInput) === null;
    const worktreeScope = React.useMemo(() => workspaceRef ? workspaceScopeFromProject(workspaceRef, fallbackRootPath) : null, [workspaceRef, fallbackRootPath]);
    const checkout = useResolvedRepoWorktreeSelection({
        scope: worktreeScope,
        defaultRootPath: fallbackRootPath,
        requestedRootPath: selection.requestedRootPath,
        requestedWorktreeId: selection.requestedWorktreeId,
        refreshOnMount: pageSelection?.kind !== 'plugin' || pluginNeedsCheckoutDiscovery,
    });
    const { requestedRootPath, didRecoverMissingWorktree, resolvedRootPath: activeRootPath, resolvedWorktreeId: activeWorktreeId, availableWorktrees, discoveryError, refreshDiscovery } = checkout;
    const waitingForCheckout = workspaceRef !== null && pluginNeedsCheckoutDiscovery && availableWorktrees === null;
    const replaceSelection = React.useCallback((path: string, worktreeId: string | null, nextShowWorktrees = showWorktrees) => {
        if (!workspaceRef || !path.trim()) return;
        const details = paneContext?.getSnapshot().state.scopes[scopeId]?.details;
        return replaceProjectRouteSelection({
            router: routerRef.current,
            workspaceRefId,
            serverId: workspaceRef.serverId,
            segment: page,
            selection: pageSelection,
            surface,
            routeParams: params,
            initialResource: readProjectSelectedRouteResource(details ? buildDetailsWorkspaceStateView(details) : null) ?? (resourcePending ? undefined : null),
            activeRootPath: path,
            defaultRootPath: workspaceRef.rootPath,
            activeWorktreeId: worktreeId,
            showWorktrees: nextShowWorktrees,
        });
    }, [page, pageSelection, paneContext, scopeId, params, resourcePending, routerRef, showWorktrees, surface, workspaceRef, workspaceRefId]);
    const selectRootPath = React.useCallback(async (path: string) => {
        const worktree = path === fallbackRootPath ? null : findVisibleRepoWorktreeByPath(availableWorktrees, path);
        if (workspaceRef && worktree && !await acceptProjectWorktreeCheckout(workspaceRef, worktree)) return false;
        return replaceSelection(path, worktree?.id ?? null) ?? false;
    }, [availableWorktrees, fallbackRootPath, replaceSelection, workspaceRef]);
    React.useEffect(() => {
        if (!isFocused || !workspaceRef || !preferenceKeys || waitingForCheckout) return;
        const worktreeId = activeWorktreeId ?? PROJECT_ROUTE_ROOT_SENTINEL;
        persistProjectSelectionUiState(preferenceKeys, activeRootPath, worktreeId);
    }, [activeRootPath, activeWorktreeId, isFocused, preferenceKeys, waitingForCheckout, workspaceRef]);
    React.useEffect(() => {
        if (isFocused && pageRoute && didRecoverMissingWorktree) {
            void replaceSelection(activeRootPath, activeWorktreeId);
        }
    }, [activeRootPath, activeWorktreeId, didRecoverMissingWorktree, isFocused, pageRoute, replaceSelection]);
    const setShowWorktrees = React.useCallback((value: boolean) => replaceSelection(activeRootPath, activeWorktreeId, value),
        [activeRootPath, activeWorktreeId, replaceSelection]);
    const actions = useProjectRouteActions({ workspaceRef, activeRootPath, activeWorktreeId, showWorktrees, pane });
    const { onBack: pageBack, ownBar, register: registerPageBack } = useProjectPageBackRegistration();
    // A page's own surface (not a file or detail pushed inside it) leads with the Project's name under the bar.
    const pageHead = surface === page && workspaceRef !== null;
    const { navigateToSegment } = actions;
    const selectWorkspace = React.useCallback((next: WorkspaceRefV1) => { void navigateToSegment({ workspaceRef: next }); }, [navigateToSegment]);
    const phoneHead = React.useCallback((launchers: ProjectHeaderActionsProps) => workspaceRef ? (
        <ProjectCheckoutSelectionContext.Provider value={checkoutSelection}>
        <ProjectPhoneHead workspaceRef={workspaceRef} activeRootPath={activeRootPath} activeWorktreeId={activeWorktreeId}
            selection={pageSelection} onSelectRootPath={selectRootPath} onSelectWorkspace={selectWorkspace} launchers={launchers} />
        </ProjectCheckoutSelectionContext.Provider>
    ) : null, [activeRootPath, activeWorktreeId, checkoutSelection, pageSelection, selectRootPath, selectWorkspace, workspaceRef]);
    const screenOptions = useProjectRouteHeaderOptions({
        workspaceRef,
        activeRootPath,
        testIdPrefix: 'project-header',
        showWorktreesButton: true,
        beforeBack: backToStash,
        ...(pageBack ? { onBack: pageBack } : {}),
        ownBar,
        ...(pageHead ? { phoneHead } : {}),
        onToggleWorktrees: () => actions.replaceOverviewVisibility({ visible: !showWorktrees }),
        onOpenBrowser: actions.openBrowser,
        onOpenTerminal: () => actions.openTerminal({ exitOverview: true }),
    });
    if (pageRoute === null && pathname.includes('/plugins/')) {
        return <><Stack.Screen options={screenOptions} /><SurfaceStateCard replacesContent kind="unavailable" title={t('common.unavailable')} /></>;
    }
    if (waitingForCheckout) {
        return <>
            <Stack.Screen options={screenOptions} />
            {discoveryError
                ? <SourceControlUnavailableState details={discoveryError.message} errorCode={discoveryError.errorCode}
                    workspaceScope={worktreeScope} onRetry={() => { void refreshDiscovery(); }} />
                : <SurfaceStateCard replacesContent kind="loading" title={t('common.loading')} />}
        </>;
    }
    return <ProjectPageBackProvider value={registerPageBack}>
        <Stack.Screen options={screenOptions} />
        <ProjectDetailScreen
            workspaceRefId={workspaceRefId}
            serverId={serverId}
            workspaceResolution={workspaceResolution}
            layoutId={readProjectRouteStringParam(params.layoutId) ?? undefined}
            attachedDashboard={readProjectAttachedDashboardSelection(params)}
            recoveryToastKey={didRecoverMissingWorktree ? `${workspaceRefId}:${requestedRootPath}` : null}
            page={page}
            selection={pageSelection}
            surface={surface}
            resolvedRouteCheckout={checkout}
            isFocused={isFocused}
            showWorktrees={showWorktrees}
            onSelectRootPath={selectRootPath}
            onSetShowWorktrees={setShowWorktrees}
        />
    </ProjectPageBackProvider>;
});
