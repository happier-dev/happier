import * as React from 'react';
import { View } from 'react-native';
import type { BuiltinWidgetIdV1, ProjectSurfaceBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';
import type { ProjectSurfaceTargetV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { ProjectReadinessWidgetBody } from './ProjectReadinessWidgetBody';
import { ProjectAutomationsWidgetBody } from './ProjectAutomationsWidgetBody';
import { ProjectSinceYouWereHereWidgetBody } from './ProjectSinceYouWereHereWidgetBody';
import type { WorkspaceAddressV2, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useLocalSearchParams, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationPaneScopeId, useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import { acceptProjectWorktreeCheckout } from '@/components/projects/detail/acceptProjectWorktreeCheckout';
import { buildProjectPaneScopeId } from '@/components/projects/detail/projectPaneScope';
import { buildProjectCheckoutOpenRoute } from '@/components/projects/activation/projectOpenRoute.mjs';
import { useNavigateToProjectOpen } from '@/components/projects/activation/projectOpenPresentation';
import { ProjectScriptsBody, resolveProjectScriptsWorkspace } from '@/components/projects/projectSetup/ProjectScriptsBody';
import { buildProjectRouteHref, readProjectRouteStringParam } from '@/components/projects/detail/projectRouteState';
import { resolveProjectCockpitRouteFromPathname } from '@/components/workspaceCockpit/project/projectCockpitState';
import { useOptionalProjectPageCatalog } from '@/components/projects/navigation/useProjectPageCatalog';
import { useOpenProject } from '@/components/projects/useOpenProject';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { WorkspaceCodeBrowserView, type WorkspaceCodeLocation } from '@/components/projects/files/code/WorkspaceCodeBrowserView';
import { useRepositoryTreeBrowserState } from '@/hooks/workspaces/files/repositoryTreeBrowserState';
import { useWorkspaceRepositoryDirectoryRevision } from '@/hooks/workspaces/files/useWorkspaceRepositoryDirectoryRevision';
import type { SessionPaneUrlDetailsTarget } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ServerFolderUnavailableState } from '@/components/projects/ServerFolderUnavailableState';
import { UnavailableInstalledWidget } from '@/components/widgets/InstalledWidgetSurface';
import { WorkspaceFileDetailsView } from '@/components/workspaces/files/details/WorkspaceFileDetailsView';
import { filterVisibleRepoWorktreeRows } from '@/components/workspaces/scm/worktrees/filterVisibleRepoWorktreeRows';
import { sortRepoWorktreeRows } from '@/components/workspaces/scm/worktrees/sortRepoWorktreeRows';
import { findVisibleRepoWorktreeByPath } from '@/components/workspaces/scm/worktrees/repoWorktreeIdentity';
import { useWorkspaceScmSnapshotController } from '@/hooks/workspaces/scm/useWorkspaceScmSnapshotController';
import { useActiveServerAccountScope, useWorkspaceRefs, useWorkspaceScmSummarySnapshot, useActiveMachineFacts } from '@/sync/domains/state/storage';
import { sameWorkspaceProject, resolveProjectCheckoutWorkspaceRef } from '@/sync/domains/workspaces/workspaceRefs';
import { resolveWorkspaceRefDisplayName, resolveWorkspaceRefDisplayNames } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { warmWorkspaceRepositoryDirectoryCache } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';
import { normalizeWorkspaceRootPath, tryBuildWorkspaceCacheKey, workspaceScopeFromProject, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { CheckoutUnreachableState, resolveCheckoutReadPresence, useCheckoutReachability } from '@/components/workspaces/reachability/checkoutReachability';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { readProjectReadmePath } from './projectReadmePath';
import { WidgetGlanceRow } from '@/components/widgets/glance/WidgetGlanceRow';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
import { readSourceTeamId } from '@/components/projects/sources/projectSourceGroups';
import { formatProjectSourceAddress } from '@/components/projects/sources/projectSourceAddress';
import { useProjectsTreeCheckoutFacts } from '@/components/projects/useProjectsTreeCheckoutFacts';
import { labelProjectCheckouts, projectsTreeCheckoutKey } from '@/components/projects/projectsTreeRows';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { useProjectAccountLifetime } from '@/components/projects/useProjectContext';
import { WorkspaceLocalChangesBody } from '@/components/projects/scm/WorkspaceLocalChangesBody';
import { activeReviewFileKeyForWorkspace, requestActiveReviewFileForComparison } from '@/components/workspaces/scm/review/activeReviewFile';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { ProjectSessionsWidgetBody } from './ProjectSessionsWidgetBody';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { buildWorkspaceFileLink } from '@/utils/url/sessionFileDeepLink';

type Props = Readonly<{ id: Exclude<BuiltinWidgetIdV1, ProjectSurfaceBuiltinWidgetIdV1>; workspace: WorkspaceAddressV2; checkout: WorkspaceRefV1; testID: string }>;

/** Native Project bodies consume only the generic binder's admitted exact checkout, or the Project surface itself. */
export function ProjectBuiltinWidgetBody(props: Props | Readonly<{ id: ProjectSurfaceBuiltinWidgetIdV1; target: ProjectSurfaceTargetV1; serverId: string; testID: string }>): React.ReactElement {
    if ('target' in props) {
        switch (props.id) {
            case 'project_readiness':
                return <ProjectReadinessWidgetBody target={props.target} serverId={props.serverId} testID={props.testID} />;
            case 'project_automations':
                return <ProjectAutomationsWidgetBody target={props.target} serverId={props.serverId} />;
            case 'project_since_you_were_here':
                return <ProjectSinceYouWereHereWidgetBody target={props.target} serverId={props.serverId} testID={props.testID} />;
        }
    }
    if (props.id === 'project_about') return <AboutBody {...props} />;
    if (props.id === 'project_code') return <CodeBody {...props} />;
    if (props.id === 'project_readme') return <ReadmeBody {...props} />;
    if (props.id === 'project_checkouts') return <CheckoutsBody {...props} />;
    if (props.id === 'project_changes') return <ChangesBody {...props} />;
    if (props.id === 'project_scripts') return <ScriptsBody {...props} />;
    return <ProjectSessionsWidgetBody checkout={props.checkout} testID={props.testID} />;
}

function useScope(checkout: WorkspaceRefV1): WorkspaceScopeBase {
    const workspace = workspaceAddressFromRefV2(checkout);
    // Enrichment of the accepted row does not change its filesystem subscription.
    return React.useMemo(() => workspaceScopeFromProject(checkout, checkout.rootPath),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [workspace.serverId, workspace.workspaceId, workspace.rootPath,
            workspace.kind === 'managed' ? workspace.managedId : workspace.machineId,
            workspace.kind === 'managed' ? workspace.controller.machineId : null,
            workspace.kind === 'managed' ? workspace.controller.installationId : null]);
}

function useProjectNavigation(workspace: WorkspaceAddressV2, checkout: WorkspaceRefV1) {
    const router = useRouter();
    const { open: openWorkspaceFile } = useWorkspaceFileOpener();
    const routeParams = useLocalSearchParams<Record<string, string | string[] | undefined>>();
    const currentRoute = resolveProjectCockpitRouteFromPathname(usePathname());
    const routeWorkspaceRefId = readProjectRouteStringParam(routeParams.workspaceRefId) ?? currentRoute?.workspaceRefId ?? '';
    const routeServerId = readProjectRouteStringParam(routeParams.serverId);
    const routeCheckout = useOptionalProjectPageCatalog()?.workspaceRef;
    const routeIsExactCheckout = routeWorkspaceRefId === checkout.id
        && routeServerId !== null
        && areServerProfileIdentifiersEquivalent(routeServerId, checkout.serverId);
    const routeIsSameProject = routeCheckout?.id === routeWorkspaceRefId
        && sameWorkspaceProject(routeCheckout, checkout);
    const admittedRouteParams = routeIsExactCheckout || routeIsSameProject ? routeParams : undefined;
    const scope = useScope(checkout);
    const snapshot = useWorkspaceScmSummarySnapshot(scope);
    const defaultRootPath = checkout.rootPath;
    const href = React.useCallback((segment: 'overview' | 'code' | 'changes' | 'scripts', filePath?: string, rootPath = workspace.rootPath, worktreeId?: string | null, details?: SessionPaneUrlDetailsTarget, codeLocation?: WorkspaceCodeLocation) => filePath !== undefined
        ? buildWorkspaceFileLink({ target: { kind: 'project', workspaceRefId: workspace.workspaceId, serverId: workspace.serverId,
            rootPath }, path: filePath }) : buildProjectRouteHref({
        workspaceRefId: workspace.workspaceId, serverId: workspace.serverId, segment,
        routeParams: admittedRouteParams,
        activeRootPath: rootPath, defaultRootPath,
        activeWorktreeId: worktreeId ?? findVisibleRepoWorktreeByPath(snapshot?.repo.worktrees ?? [], rootPath)?.id,
        ...(codeLocation ? { initialResource: null, codeLocation } : {}),
        ...(details ? { details } : {}),
    }), [workspace.workspaceId, workspace.serverId, workspace.rootPath, defaultRootPath, snapshot?.repo.worktrees, admittedRouteParams]);
    const openFile = React.useCallback((path: string) => { void openWorkspaceFile({ kind: 'project', workspaceRefId: workspace.workspaceId,
        serverId: workspace.serverId, rootPath: workspace.rootPath, path }); },
    [openWorkspaceFile, workspace.workspaceId, workspace.serverId, workspace.rootPath]);
    return { href, openFile, router };
}

/**
 * About (plan 12, lab p-overview HOME `aboutW`): what this Project is, in the facts that are really
 * known — its repository, its Source's default branch and who it is shared with. The checkout's own
 * machine, path and branch are the header chip's, not repeated here.
 */
function AboutBody(props: Props): React.ReactElement {
    const scope = useScope(props.checkout);
    const phone = useDeviceType() === 'phone';
    const viewer = useActiveServerAccountScope();
    const lifetime = React.useMemo(() => captureActiveServerAccountScopeLifetime(), [viewer?.serverId, viewer?.accountId]);
    const admitted = lifetime?.isCurrent() && selectActiveServerAccountScopeForServer(viewer, scope.serverId) ? lifetime : null;
    const source = useProjectSource(admitted, props.checkout.source?.sourceId ?? null).source?.source ?? null;
    const teamId = source ? readSourceTeamId(source) : null;
    const teamServerIds = React.useMemo(() => (teamId ? [scope.serverId] : []), [scope.serverId, teamId]);
    const teams = useTeamsDirectory({ serverIds: teamServerIds, enabled: teamId != null });
    const teamName = teamId ? teams.rows.find(row => row.team.id === teamId)?.team.name ?? null : null;
    const checkoutRepository = props.checkout.repositoryIdentity?.repository ?? null;
    const repository = source ? (source.repository ? formatProjectSourceAddress(source.repository) : null) : checkoutRepository;
    const snapshot = useWorkspaceScmSummarySnapshot(scope);
    // The folder's own default branch counts only while it is a checkout of the repository named above.
    const defaultBranch = (source?.repository ? source.defaultRef : null)
        ?? (!source || (checkoutRepository !== null && source.repository?.repository.nameWithOwner === checkoutRepository) ? snapshot?.repo.defaultBranch : null) ?? null;
    // A folder without a repository is named where it lives, home-relative on its own machine (`~/code/x`).
    const machine = useMachinePresenceSummary(scope.serverId, scope.machineId);
    const folder = formatPathRelativeToHome(scope.rootPath, machine.homeDir ?? undefined);
    const defaultBranchLabel = defaultBranch ? t('projects.open.defaultRef', { ref: defaultBranch }) : null;
    const teamLabel = teamName ? t('projects.sources.sharedWithTeam', { team: teamName }) : null;
    // A phone reads the Overview as one column (plan 12 HOMEp "About inline"): the repository and its
    // default branch on one quiet line (the branch keeps its width, a long address truncates), and the
    // Team beneath only when the Source is shared, so About never costs the screen three rows.
    if (phone) {
        return <View testID={props.testID}>
            <WidgetGlanceRow testID={`${props.testID}.inline`} variant="fact" mark={repository ? 'book-bookmark' : 'folder'}
                title={repository ?? source?.name ?? folder} tag={defaultBranchLabel} fact={teamLabel} />
        </View>;
    }
    return <View testID={props.testID}>
        {repository
            ? <WidgetGlanceRow testID={`${props.testID}.repository`} variant="fact" mark="book-bookmark" title={repository} />
            : <WidgetGlanceRow testID={`${props.testID}.folder`} variant="fact" mark="folder" title={source?.name ?? folder} />}
        {defaultBranchLabel ? <WidgetGlanceRow testID={`${props.testID}.default-branch`} variant="fact" mark="git-branch"
            title={defaultBranchLabel} /> : null}
        {teamLabel ? <WidgetGlanceRow testID={`${props.testID}.team`} variant="fact" mark="users" title={teamLabel} /> : null}
    </View>;
}

/** Scripts (lab p-overview HOME / HIDDEN): the widget's Review opens this checkout's Scripts page. */
function ScriptsBody(props: Props): React.ReactElement {
    const navigation = useProjectNavigation(props.workspace, props.checkout);
    const { href, router } = navigation;
    const openScripts = React.useCallback(() => router.push(href('scripts') as Parameters<typeof router.push>[0]), [href, router]);
    const workspace = resolveProjectScriptsWorkspace(props.workspace);
    if (!workspace) return <ServerFolderUnavailableState size="line" />;
    return <ProjectScriptsBody workspace={workspace} presentation="widget" onOpenScripts={openScripts} testID={props.testID} />;
}

function CodeBody(props: Props): React.ReactElement {
    const scope = useScope(props.checkout);
    const navigation = useProjectNavigation(props.workspace, props.checkout);
    const scopeId = useDestinationPaneScopeId(buildProjectPaneScopeId(props.workspace.workspaceId, props.workspace.serverId));
    const browser = useRepositoryTreeBrowserState(tryBuildWorkspaceCacheKey(scope) ?? '');
    const location = browser.location.kind === 'folder' ? browser.location
        : { path: browser.location.path.slice(0, Math.max(0, browser.location.path.lastIndexOf('/'))), kind: 'folder' as const };
    const openCode = (target: WorkspaceCodeLocation) => target.kind === 'file' ? navigation.openFile(target.path)
        : navigation.router.push(navigation.href('code', undefined, props.workspace.rootPath, undefined, undefined, target) as Parameters<typeof navigation.router.push>[0]);
    return <WorkspaceCodeBrowserView testID={props.testID} scope={scope} paneScopeId={scopeId}
        rootLabel={resolveWorkspaceRefDisplayName(props.checkout)} presentation="widget" location={location}
        onNavigate={target => target.kind === 'folder' ? browser.setLocation(target) : navigation.openFile(target.path)}
        onOpenFile={navigation.openFile}
        onOpenInCode={openCode} onOpenFilePinned={navigation.openFile} fileHref={path => navigation.href('code', path)} />;
}

function ReadmeBody(props: Props): React.ReactElement {
    const scope = useScope(props.checkout);
    const visible = useDestinationVisibility();
    const scopeId = useDestinationPaneScopeId(buildProjectPaneScopeId(props.workspace.workspaceId, props.workspace.serverId));
    const key = tryBuildWorkspaceCacheKey(scope);
    const directoryRevision = useWorkspaceRepositoryDirectoryRevision(key);
    const reachability = useCheckoutReachability(scope);
    // Presence first, as Files and a Review diff row: a read that failed before the Machine answered reads again once it has.
    const presence = resolveCheckoutReadPresence(reachability, true);
    const presenceSettled = presence === null;
    const [read, setRead] = React.useState<Readonly<{ key: string | null; kind: 'ready'; path: string | null }> | Readonly<{ key: string | null; kind: 'error' }> | null>(null);
    const [refresh, setRefresh] = React.useState(0);
    React.useEffect(() => {
        let current = true;
        void warmWorkspaceRepositoryDirectoryCache({ scope, directoryPath: '' }).then(result => {
            if (!current) return;
            setRead(result.ok ? { key, kind: 'ready', path: readProjectReadmePath(result.entries) } : { key, kind: 'error' });
        }).catch(() => { if (current) setRead({ key, kind: 'error' }); });
        return () => { current = false; };
    }, [scope, key, refresh, directoryRevision, presenceSettled]);
    // The README waits for its machine (lab p-code STATES 4); the page above says why.
    if (presence === 'unreachable' && read?.kind !== 'ready') return <CheckoutUnreachableState reachability={reachability} testID={`${props.testID}-unreachable`} />;
    if (!read || read.key !== key || (presence === 'pending' && read.kind === 'error')) return <UnavailableInstalledWidget unresolved={{ state: 'loading', reasonCode: 'widget_project_readme_loading' }} testID={props.testID} />;
    if (read.kind === 'error') return <SurfaceStateCard testID={props.testID} replacesContent kind="error"
        title={t('projects.code.readUnavailable')} action={{ label: t('common.retry'), onPress: () => setRefresh(value => value + 1) }} />;
    if (!read.path) return <SurfaceStateCard testID={props.testID} replacesContent kind="empty" title={t('projects.widgets.readmeMissing')} />;
    return <View testID={props.testID}><WorkspaceFileDetailsView scopeId={scopeId} scope={scope} filePath={read.path} presentation="panel"
        embeddedActive={visible} targetKind="project" workspaceRefId={props.workspace.workspaceId} /></View>;
}

/**
 * Checkouts (plan 12, lab p-overview HOME `checkoutsW`): one list of where this Project is checked
 * out — this checkout, this repository's other worktrees, and its accepted checkouts on other
 * machines — each with its machine and what is happening there. The status is the Projects tree's
 * own summary (`projectsTreeCheckoutFacts`), so the tree and the widget never disagree.
 */
const CHECKOUTS_GLANCE_OTHERS = 2;

function CheckoutsBody(props: Props): React.ReactElement {
    const scope = useScope(props.checkout);
    // Branch and worktrees only.
    const { snapshot } = useWorkspaceScmSnapshotController(scope, { detail: 'summary' });
    const navigation = useProjectNavigation(props.workspace, props.checkout);
    const navigateToOpen = useNavigateToProjectOpen();
    const checkout = props.checkout;
    const refs = useWorkspaceRefs();
    const machines = useActiveMachineFacts();
    const activeAccountScope = useActiveServerAccountScope();
    const accountScope = selectActiveServerAccountScopeForServer(activeAccountScope, scope.serverId);
    useMachineReachabilityRevision(accountScope != null, accountScope ?? undefined);
    const presenceNowMs = useMachinePresenceNowMs(machines);
    const openProject = useOpenProject();
    const projectRefs = React.useMemo(() => refs.filter(ref => sameWorkspaceProject(ref, checkout)), [refs, checkout]);
    const facts = useProjectsTreeCheckoutFacts(projectRefs);
    const machineOf = (machineId: string) => machines.find(machine => machine.id === machineId) ?? null;
    // Named like the picker names it (same-named machines tell themselves apart); a machine the inventory does not list is
    // "unlisted", never its raw id.
    const machineName = (machineId: string) => getMachineDisplayName(machineOf(machineId) ?? { id: machineId, absence: 'unlisted' }, machines);
    const refAt = (rootPath: string) => resolveProjectCheckoutWorkspaceRef(projectRefs, checkout, rootPath);
    const status = (ref: WorkspaceRefV1 | null) => (ref
        ? facts.get(projectsTreeCheckoutKey({ refId: ref.id, workspaceAddress: workspaceAddressFromRefV2(ref) })) ?? null : null);
    // An offline machine's checkout stays listed and says so (lab p-projects: dimmed, last-known).
    const isOffline = (machineId: string) => {
        const machine = machineOf(machineId);
        return machine != null && resolveMachineReachability(accountScope, machine, presenceNowMs) === 'unreachable';
    };
    const fact = (machineId: string, ref: WorkspaceRefV1 | null) => {
        const attention = status(ref)?.attention ?? null;
        const offline = isOffline(machineId);
        return {
            fact: [machineName(machineId), offline ? t('projects.checkouts.offline') : attention === 'needs-you' ? t('projects.checkouts.needsYou')
                : attention === 'working' ? t('projects.checkouts.working') : null].filter(Boolean).join(' · '),
            factTone: attention === 'needs-you' ? 'attention' as const : 'quiet' as const,
        };
    };
    const here = refAt(scope.rootPath);
    const worktrees = sortRepoWorktreeRows(filterVisibleRepoWorktreeRows(snapshot?.repo.worktrees ?? []))
        .filter(worktree => normalizeWorkspaceRootPath(worktree.path) !== normalizeWorkspaceRootPath(scope.rootPath));
    const listed = new Set([here, ...worktrees.map(worktree => refAt(worktree.path))]);
    const others = projectRefs.filter(ref => !listed.has(ref));
    const [showAll, setShowAll] = React.useState(false);
    const needsYou = (ref: WorkspaceRefV1 | null) => status(ref)?.attention === 'needs-you' ? 0 : 1;
    // Beside the page's main column this is a glance: this checkout, then the two that matter most (who needs
    // the person first), and the rest one press away. Array.sort is stable, so ties keep their listed order.
    // One label rule across this checkout, its worktrees and its other checkouts (QA-PROJECTS D19).
    const displayNames = resolveWorkspaceRefDisplayNames(projectRefs);
    const namesByRef = new Map(projectRefs.map((ref, index) => [ref, displayNames[index]!]));
    const labels = labelProjectCheckouts([
        { branch: snapshot?.branch.head ?? status(here)?.branch ?? null, folder: resolveWorkspaceRefDisplayName(checkout) },
        ...worktrees.map(worktree => ({ branch: worktree.branch ?? null, folder: resolveWorkspacePathBasenameV1(worktree.path) ?? worktree.path })),
        ...others.map(ref => ({ branch: status(ref)?.branch ?? null, folder: namesByRef.get(ref)! })),
    ]);
    const rows = [
        ...worktrees.map(worktree => ({ rank: needsYou(refAt(worktree.path)), row: <WidgetGlanceRow key={worktree.path} testID={`${props.testID}.worktree:${worktree.id ?? worktree.path}`} mark="desktop"
            title={labels[1 + worktrees.indexOf(worktree)]!} {...fact(scope.machineId, refAt(worktree.path))}
            onPress={async () => {
                if (await acceptProjectWorktreeCheckout(checkout, worktree)) {
                    navigation.router.push(navigation.href('overview', undefined, worktree.path, worktree.id) as Parameters<typeof navigation.router.push>[0]);
                }
            }} /> })),
        ...others.map(ref => ({ rank: needsYou(ref), row: <WidgetGlanceRow key={projectsTreeCheckoutKey({ refId: ref.id, workspaceAddress: workspaceAddressFromRefV2(ref) })} testID={`${props.testID}.checkout:${ref.id}`} mark="desktop"
            title={labels[1 + worktrees.length + others.indexOf(ref)]!} {...fact(workspaceScopeFromProject(ref, ref.rootPath).machineId, ref)}
            onPress={() => fireAndForget(openProject(ref.id, { serverId: ref.serverId }), { tag: 'ProjectWidget.openCheckout' })} /> })),
    ].sort((left, right) => left.rank - right.rank);
    const hidden = showAll ? 0 : Math.max(0, rows.length - CHECKOUTS_GLANCE_OTHERS);
    return <View testID={props.testID}>
        <WidgetGlanceRow testID={`${props.testID}.here`} mark="desktop" {...(isOffline(scope.machineId) ? {} : { tag: t('projects.checkouts.here') })}
            title={labels[0]!}
            {...fact(scope.machineId, here)} />
        {(hidden > 0 ? rows.slice(0, CHECKOUTS_GLANCE_OTHERS) : rows).map(entry => entry.row)}
        {hidden > 0 ? <WidgetGlanceRow testID={`${props.testID}.more`} variant="fact" mark="caret-down"
            title={t('projects.checkouts.more', { count: hidden })} onPress={() => setShowAll(true)} /> : null}
        <WidgetGlanceRow testID={`${props.testID}.open-elsewhere`} variant="fact" mark="plus" title={t('projects.checkouts.openElsewhere')}
            onPress={() => navigateToOpen(buildProjectCheckoutOpenRoute(props.workspace, snapshot?.branch.head))} />
    </View>;
}

function ChangesBody(props: Props): React.ReactElement {
    const scope = useScope(props.checkout);
    const navigation = useProjectNavigation(props.workspace, props.checkout);
    const { lifetime } = useProjectAccountLifetime(props.checkout.serverId);
    const scopeKey = tryBuildWorkspaceCacheKey(scope);
    const currentScopeKey = React.useRef(scopeKey);
    currentScopeKey.current = scopeKey;
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const isCurrent = () => Boolean(lifetime?.isCurrent()) && currentScopeKey.current === scopeKey;
    const openReview = (path?: string) => {
        if (!mounted.current || !isCurrent()) return;
        const href = navigation.href('changes', undefined, scope.rootPath, undefined,
            { kind: 'scmReview', comparison: { kind: 'workingTree' }, view: 'files' });
        navigation.router.push(href as Parameters<typeof navigation.router.push>[0]);
        // The source widget unmounts during this intended route promotion; changing its scope still retires the request.
        if (path) requestActiveReviewFileForComparison(activeReviewFileKeyForWorkspace(scope), path, { kind: 'workingTree' }, isCurrent);
    };
    return <WorkspaceLocalChangesBody key={tryBuildWorkspaceCacheKey(scope)} scope={scope} onOpenReview={path => openReview(path)}
        testID={props.testID} />;
}
