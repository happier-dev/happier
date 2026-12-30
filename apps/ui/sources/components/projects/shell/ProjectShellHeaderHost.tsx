import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { selectScmChangedFileCount } from '@/scm/scmStatusFiles';
import { useMountedScopeActionCommand } from '@/components/approvals/useMountedScopeActionCommand';
import * as React from 'react';
import { filterVisibleRepoWorktreeRows } from '@/components/workspaces/scm/worktrees/filterVisibleRepoWorktreeRows';
import { useDeploymentNewWorkEnabled } from '@/hooks/server/useFeatureDecision';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { seedAndOpenProjectDraft } from '@/components/projects/activation/projectOpenDraftSeed';
import { ProjectAtmosphereLookChip, ProjectLookPopover } from '@/components/atmosphere/ProjectAtmosphereFrame';
import { ProjectHeaderActions, type ProjectHeaderActionsProps } from '@/components/projects/detail/ProjectHeaderActions';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { useNavigateToProjectOpen } from '@/components/projects/activation/projectOpenPresentation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { useProjectNewSessionAction } from '@/components/projects/useProjectNewSessionAction';
import { type ProjectPageV1, type ProjectPageSelection } from '@/components/workspaceCockpit/project/projectCockpitState';
import { ProjectPageCatalogProvider, useOptionalProjectPageCatalog, useProjectPageCatalog } from '../navigation/useProjectPageCatalog';
import { ProjectPageChromeCounts } from '../navigation/ProjectPageChromeCounts';
import { resolveProjectNavigationCustomizer } from '../navigation/projectNavigationCustomizer';
import { resolveNavigationPlacements } from '@/sync/domains/settings/navigationPlacement';
import { useNavigationSurfacePlacement, useNavigationSurfacePlacementActionWriter } from '@/components/ui/navigation/useNavigationSurfacePlacement';
import { Modal } from '@/modal';
import { useWorkspaceScmSnapshotController } from '@/hooks/workspaces/scm/useWorkspaceScmSnapshotController';
import { useWorkspaceStartPresentation } from '@/components/workspaces/reachability/ManagedWorkspaceStartScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveMachineFacts, useMachineListForServer } from '@/sync/domains/state/storage';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { resolveProjectCheckoutWorkspaceRef, resolveWorkspaceRefById, sameWorkspaceProject } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';
import { resolveMachineDisplayNameParts, resolveSettledMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { useProjectMachineDisplays } from '../useProjectMachineDisplays';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { readManagedLaunchName, readManagedProviderPluginId, useManagedMachineIdentity } from '@/components/approvals/approvalReferenceReading';
import {
  checkoutPlaceKey,
  describeLocalManagedCheckoutItem,
  describeManagedCheckoutPlace,
  describeSiblingCheckoutPlace,
} from './projectCheckoutPlace';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';

import { ProjectCheckoutSelectionContext, useProjectCheckoutWorkspaceRefs } from '../detail/useWorkspaceRefById';
import { resolveWorkspaceRefDisplayName } from '../resolveWorkspaceRefDisplayName';
import { useOpenProject } from '../useOpenProject';
import { useProjectRouteActions } from '../detail/useProjectRouteActions';
import { readProjectRouteCheckoutRootPath } from '../detail/projectRouteState';
import { useProjectSource } from '../sources/useProjectSources';
import { projectPageLabel } from '../navigation/projectPageDisplay';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { formatDeploymentLiveAddress } from '../deployments/deploymentLiveAddressFacts';
import { deploymentEnvironmentRoute } from '../deployments/deploymentNavigation';
import { useDeploymentPresentationDemand } from '../deployments/useDeploymentPresentationDemand';
import { useDeploymentProjectRoute } from '../deployments/useDeploymentProject';
import { useDeploymentCollection } from '../deployments/useDeploymentReads';
import { prefetchNewAppScreen, useOpenNewApp, type NewAppProjectCheckoutContext } from '../starters/newAppPresentation';
import {
  orderProjectHeaderMenuActions,
  ProjectCheckoutChip,
  ProjectShellHeader,
  type ProjectShellCheckout,
  type ProjectShellHeaderLiveAddress,
  type ProjectShellHeaderPublish,
  type ProjectShellPage,
} from './ProjectShellHeader';

export { orderProjectHeaderMenuActions } from './ProjectShellHeader';

const OPEN_ELSEWHERE = '\u0000open-elsewhere';
const SOURCE_HEADER_PAGES: readonly ProjectShellPage[] = [];
const SOURCE_HEADER_MENU: readonly PageHeaderMenuAction[] = [];
const EMPTY_MENU_ACTIONS: readonly PageHeaderMenuAction[] = Object.freeze([]);
const keepSourcePage = () => {};

type DeploymentEnvironmentItem = DeploymentEnvironmentCollectionV1['items'][number];

export type ProjectHeaderProductionLiveAddressFact = Readonly<{
  url: string;
  displayAddress: string;
  environmentId: string;
  serverId: string;
  projectSourceId: string;
}>;

/**
 * Selects the Project's authoritative live Production address from its Environment collection
 * (Plan 60 P60-R7). Ignores removed Environments and PR previews.
 */
export function selectProjectHeaderProductionLiveAddress(
  items: readonly DeploymentEnvironmentItem[] | null | undefined,
): ProjectHeaderProductionLiveAddressFact | null {
  if (!items || items.length === 0) return null;
  for (const item of items) {
    if (item.environment.deletedAtMs !== undefined) continue;
    if (item.environment.purpose === 'preview') continue;
    if (item.environment.protection !== 'production') continue;
    if (typeof item.liveAddress !== 'string' || item.liveAddress.length === 0) continue;
    return {
      url: item.liveAddress,
      displayAddress: formatDeploymentLiveAddress(item.liveAddress),
      environmentId: item.environment.id,
      serverId: item.environment.serverId,
      projectSourceId: item.environment.projectSourceId,
    };
  }
  return null;
}

/**
 * Project-header Publish / live-address controller (Plan 60 P60-R7, Nov 6 owner ruling):
 * reuses the Project's scoped deployment collection when a Source exists (zero reads without one)
 * and routes Publish to the existing New app / Create & Deploy flow.
 */
function useProjectHeaderPublish(
  serverId: string | null,
  projectSourceId: string | null,
  presented: boolean,
  projectCheckout?: NewAppProjectCheckoutContext | null,
): ProjectShellHeaderPublish {
  const demand = useDeploymentPresentationDemand(presented);
  const { controller, scope } = useDeploymentProjectRoute(serverId, projectSourceId, demand);
  const collection = useDeploymentCollection(controller, demand);
  const canPublish = useDeploymentNewWorkEnabled(serverId);
  const openNewApp = useOpenNewApp();
  React.useEffect(() => {
    if (presented && canPublish) prefetchNewAppScreen();
  }, [canPublish, presented]);
  const router = useRouter();
  const items = collection.snapshot.value?.items;
  const previousFact = React.useRef<ProjectHeaderProductionLiveAddressFact | null>(null);
  const liveFact = React.useMemo(() => {
    const next = selectProjectHeaderProductionLiveAddress(items);
    const retained = next === null ? null : retainShallow(previousFact.current ?? undefined, next);
    previousFact.current = retained;
    return retained;
  }, [items]);
  const writeClipboard = useClipboardWrite(serverId, { enabled: liveFact !== null });
  const onPublish = React.useCallback(() => {
    openNewApp(null, null, {
      ...(projectSourceId ? { projectSourceId } : {}),
      ...(serverId ? { projectSourceServerId: serverId } : {}),
      ...(!projectSourceId && projectCheckout ? { projectCheckout } : {}),
    });
  }, [openNewApp, projectCheckout, projectSourceId, serverId]);
  const accountId = scope?.accountId ?? null;
  const liveAddress = React.useMemo((): ProjectShellHeaderLiveAddress | null => {
    if (!liveFact) return null;
    return {
      url: liveFact.url,
      displayAddress: liveFact.displayAddress,
      onOpen: () => {
        void requestOpenExternalUrl(liveFact.url, {
          serverId: liveFact.serverId,
          ...(accountId ? { expectedAccountId: accountId } : {}),
        });
      },
      onCopy: () => {
        void writeClipboard(liveFact.url);
      },
      onOpenDeployments: () => {
        router.push(deploymentEnvironmentRoute({
          serverId: liveFact.serverId,
          projectSourceId: liveFact.projectSourceId,
          environmentId: liveFact.environmentId,
        }));
      },
    };
  }, [accountId, liveFact, router, writeClipboard]);
  return React.useMemo((): ProjectShellHeaderPublish => ({ onPublish: canPublish ? onPublish : null, liveAddress }), [canPublish, onPublish, liveAddress]);
}

/** A stored Project's header uses its exact admitted Source; it has no checkout or checkout-only destinations. */
export const ProjectSourceShellHeaderHost = React.memo(function ProjectSourceShellHeaderHost(props: Readonly<{
  serverId: string | null;
  sourceId: string | null;
  presented: boolean;
}>) {
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  const { source } = useProjectSource(props.presented ? binding : null, props.sourceId);
  const publish = useProjectHeaderPublish(props.serverId, props.sourceId, props.presented);
  return <ProjectShellHeader projectName={source?.source.name ?? projectPageLabel('deployments')}
    checkout={null} pages={SOURCE_HEADER_PAGES} activePage="deployments" onSelectPage={keepSourcePage}
    onNewSession={null} publish={publish} menuActions={SOURCE_HEADER_MENU} />;
});

function lastPathSegment(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).pop() ?? path;
}

const EMPTY_MACHINES = Object.freeze([]);

type ProjectShellScope = Readonly<{
  workspaceRef: WorkspaceRefV1;
  activeRootPath: string;
  activeWorktreeId?: string | null;
  selection?: ProjectPageSelection;
  onSelectRootPath: (path: string) => void;
  onSelectWorkspace?: (workspaceRef: WorkspaceRefV1) => void;
}>;

/**
 * The checkout chip's projection (desktop chip and phone row are one model): the machine and branch
 * the page follows, every exact checkout of this Project the viewer knows, and "Open this branch on
 * another machine" into 11's Open dialog. A choice routes through the existing owners only.
 */
export function useProjectShellCheckout(
  props: ProjectShellScope,
): Readonly<{
  checkout: ProjectShellCheckout;
  changeCount: number;
  branch: string | null;
}> {
  const { theme } = useUnistyles();
  const navigateToOpen = useNavigateToProjectOpen();
  const openProject = useOpenProject();
  const addressedLifetime = React.useContext(ProjectCheckoutSelectionContext)?.addressedLifetime ?? null;
  const activeMachines = useActiveMachineFacts(!addressedLifetime);
  const addressedMachines = useMachineListForServer(props.workspaceRef.serverId, addressedLifetime !== null);
  const machines = addressedLifetime ? addressedMachines ?? EMPTY_MACHINES : activeMachines;
  const refs = useProjectCheckoutWorkspaceRefs();
  // An attached workspace reads its branch from the workspace itself, through its controller (remote workspaces U1).
  const scope = React.useMemo(
    () => workspaceScopeFromProject(props.workspaceRef, props.activeRootPath),
    [props.activeRootPath, props.workspaceRef],
  );
  const managedRef = isManagedWorkspaceRefV2(props.workspaceRef) ? props.workspaceRef : null;
  const managedIdentity = useManagedMachineIdentity(managedRef ? props.workspaceRef.serverId : null, managedRef?.managedId ?? null);
  const managedName = managedIdentity.name;
  const managedProviderPluginId = managedIdentity.providerPluginId;
  // Changes owns its measured read. Its header observes the same branch, worktrees and full counts.
  const changesPresented = props.selection?.kind === 'builtin' && props.selection.page === 'changes';
  const power = useWorkspaceStartPresentation(scope);
  const { snapshot } = useWorkspaceScmSnapshotController(power?.stopped ? null : scope,
    { refreshOnMount: props.selection?.kind !== 'plugin' && !changesPresented, detail: 'summary' });
  // The Projects tree's naming: a Machine whose name is still resolving has none yet, never its id or a placeholder.
  const machineDisplays = useProjectMachineDisplays(machines);
  const names = React.useMemo(() => ({
    settled: resolveSettledMachineDisplayNames(machineDisplays),
    parts: resolveMachineDisplayNameParts(machineDisplays),
  }), [machineDisplays]);
  const machineName = React.useCallback((machineId: string) => names.settled.get(machineId) ?? '', [names]);
  const ownMachineId = isManagedWorkspaceRefV2(props.workspaceRef) ? null : props.workspaceRef.machineId;
  const machineNameParts = (ownMachineId && names.settled.has(ownMachineId) ? names.parts.get(ownMachineId) : null)
    ?? RESOLVING_MACHINE_NAME;
  // Only a branch the checkout reported: a folder name is not a branch (an unread checkout shows its machine).
  const branch = snapshot?.branch.head ?? null;
  const worktrees = snapshot?.repo.worktrees;
  const { onSelectRootPath } = props;
  // Other checkouts of this Project at another place (a Machine or an attached workspace), from their exact addresses.
  const placeKey = checkoutPlaceKey(workspaceAddressFromRefV2(props.workspaceRef));
  const siblings = React.useMemo(() => (Array.isArray(refs) ? refs : []).filter((ref) =>
    ref.id !== props.workspaceRef.id &&
    areServerProfileIdentifiersEquivalent(ref.serverId, props.workspaceRef.serverId) &&
    checkoutPlaceKey(workspaceAddressFromRefV2(ref)) !== placeKey &&
    sameWorkspaceProject(ref, props.workspaceRef)), [placeKey, props.workspaceRef, refs]);
  // An attached sibling is named by its managed resource; read only while one exists.
  const siblingInventory = useManagedMachineInventory(siblings.some(isManagedWorkspaceRefV2) ? [props.workspaceRef.serverId] : []);
  const siblingManagedRow = React.useCallback((managedId: string) => (
    Object.values(siblingInventory.machinesByServerId).flat().find(machine => machine?.id === managedId)
  ), [siblingInventory.machinesByServerId]);
  const siblingManagedName = React.useCallback((managedId: string) => readManagedLaunchName(siblingManagedRow(managedId)) ?? null, [siblingManagedRow]);
  const siblingManagedProviderPluginId = React.useCallback((managedId: string) => readManagedProviderPluginId(siblingManagedRow(managedId)), [siblingManagedRow]);

  const place = React.useMemo(() => (
    managedRef
      ? describeManagedCheckoutPlace({
          controllerMachineId: managedRef.controller.machineId,
          machineNameParts: (id) => (names.settled.has(id) ? names.parts.get(id) ?? null : null),
          managedName,
          providerPluginId: managedProviderPluginId,
        })
      : { machineName: ownMachineId ? machineName(ownMachineId) : '', machineNameParts, machineIcon: 'desktop' as const }
  ), [machineName, machineNameParts, managedName, managedProviderPluginId, managedRef, names, ownMachineId]);

  const choices = React.useMemo((): DropdownMenuItem[] => {
    const glyph = (name: IconName) => (
      <Icon
        name={name}
        size={ICON_SIZE.sm}
        color={theme.colors.text.secondary}
      />
    );
    const localItem = (itemPath: string, itemBranch: string | null, checked: boolean): DropdownMenuItem => {
      const fallbackTitle = lastPathSegment(itemPath);
      if (managedRef) {
        const managedItem = describeLocalManagedCheckoutItem({
          place,
          branch: itemBranch,
          path: itemPath,
          fallbackTitle,
        });
        return {
          id: `path:${itemPath}`,
          title: managedItem.title,
          subtitle: managedItem.subtitle,
          category: t('projects.checkouts.thisMachine'),
          icon: glyph(managedItem.icon),
          checked,
        };
      }
      return {
        id: `path:${itemPath}`,
        title: itemBranch ?? fallbackTitle,
        subtitle: itemPath,
        category: t('projects.checkouts.thisMachine'),
        icon: glyph('git-branch'),
        checked,
      };
    };
    const visibleWorktrees = filterVisibleRepoWorktreeRows(worktrees ?? []);
    const local: DropdownMenuItem[] =
      visibleWorktrees.length > 0
        ? visibleWorktrees.map((worktree) => localItem(worktree.path, worktree.branch ?? null, worktree.path === props.activeRootPath))
        : [localItem(props.activeRootPath, branch, true)];
    const elsewhere: DropdownMenuItem[] = siblings
      .map((ref) => {
        const siblingPlace = describeSiblingCheckoutPlace(ref, {
          machineName,
          managedName: siblingManagedName,
          managedProviderPluginId: siblingManagedProviderPluginId,
        });
        return {
          id: `ref:${ref.id}`,
          title: ref.label ?? lastPathSegment(ref.rootPath),
          subtitle: siblingPlace.subtitle,
          category: siblingPlace.category,
          icon: glyph(siblingPlace.icon),
        };
      });
    return [
      ...local,
      ...elsewhere,
      {
        id: OPEN_ELSEWHERE,
        title: t('projects.checkouts.openElsewhere'),
        category: 'open',
        icon: glyph('plus'),
      },
    ];
  }, [
    branch,
    machineName,
    managedRef,
    place,
    props.activeRootPath,
    siblingManagedName,
    siblingManagedProviderPluginId,
    siblings,
    theme.colors.text.secondary,
    worktrees,
  ]);

  const onSelect = React.useCallback(
    (id: string) => {
      if (id.startsWith('path:')) onSelectRootPath(id.slice('path:'.length));
      else if (id.startsWith('ref:')) {
        const workspaceRefId = id.slice('ref:'.length);
        const resolution = resolveWorkspaceRefById(refs, workspaceRefId, props.workspaceRef.serverId);
        if (resolution.kind !== 'resolved') return;
        const selectedRef = resolution.ref;
        if (props.onSelectWorkspace) props.onSelectWorkspace(selectedRef);
        else fireAndForget(openProject(workspaceRefId, { serverId: selectedRef.serverId }), { tag: 'ProjectHeader.openCheckout' });
      }
      else if (id === OPEN_ELSEWHERE) {
        // 11's Open dialog, seeded with this exact checkout and its ref; the person picks the Machine.
        const lifetime = addressedLifetime ?? captureActiveServerAccountScopeLifetime();
        if (!lifetime?.isCurrent() || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, props.workspaceRef.serverId)) return;
        const actualRef = snapshot?.branch.head;
        const selected = resolveProjectCheckoutWorkspaceRef(refs, props.workspaceRef, props.activeRootPath);
        fireAndForget(seedAndOpenProjectDraft({ lifetime, selection: { serverId: lifetime.scope.serverId,
          ...(selected ? { source: { kind: 'workspace' as const, workspaceId: selected.id, checkout: workspaceAddressFromRefV2(selected) } }
            : { editing: { folderPath: props.activeRootPath } }),
          ...(actualRef ? { ref: actualRef } : {}) },
          navigate: navigateToOpen }), { tag: 'project.openElsewhere' });
      }
    },
    [
      addressedLifetime,
      onSelectRootPath,
      openProject,
      props.workspaceRef,
      props.activeRootPath,
      snapshot?.branch.head,
      props.onSelectWorkspace,
      refs,
      navigateToOpen,
    ],
  );

  return {
    checkout: {
      ...place,
      ...(managedRef ? { isRemoteWorkspace: true } : {}),
      branch,
      choices,
      onSelect,
    },
    changeCount: snapshot ? selectScmChangedFileCount(snapshot) : 0,
    branch,
  };
}

/**
 * The Project header bound to its page (12s1): the route owns the selected page and checkout; this
 * host projects them and routes each choice through the existing owners — page tabs through the
 * Project route, New session through 23's editable draft (never auto-Send).
 */
type ProjectShellHeaderHostProps = ProjectShellScope & Readonly<{
        page: ProjectPageV1;
        /** Defaults to the Project route's own page navigation. */
        onSelectPage?: (page: ProjectPageV1) => void;
        /** Context's body is Fork D's 65s2; the tab stays a destination either way (D44). */
        pages?: readonly ProjectPageV1[];
        menuActions?: readonly PageHeaderMenuAction[];
        /** The key the shown plugin tab lends its actions under (`projectPageActionsKey`). */
        pageActionsKey?: string;
      }>;

export const ProjectShellHeaderHost = React.memo(function ProjectShellHeaderHost(props: ProjectShellHeaderHostProps) {
    const catalog = useOptionalProjectPageCatalog();
    const sameScope = catalog?.target.workspaceRefId === props.workspaceRef.id
      && catalog.authority?.isCurrent() !== false
      && areServerProfileIdentifiersEquivalent(catalog.target.serverId, props.workspaceRef.serverId)
      && readProjectRouteCheckoutRootPath({ rawWorktreeId: catalog.target.rawWorktreeId ?? undefined,
        rawLegacyActiveRootPath: catalog.target.rawActiveRootPath ?? undefined,
        defaultRootPath: props.workspaceRef.rootPath }) === props.activeRootPath;
    return sameScope ? <ProjectShellHeaderContent {...props} />
      : <ProjectPageCatalogProvider workspaceRef={props.workspaceRef} activeRootPath={props.activeRootPath}
          activeWorktreeId={props.activeWorktreeId} selection={props.selection}><ProjectShellHeaderContent {...props} /></ProjectPageCatalogProvider>;
});

function ProjectShellHeaderContent(props: ProjectShellHeaderHostProps) {
    const catalog = useProjectPageCatalog();
    const { preferences } = useNavigationSurfacePlacement('projectTabBar');
    const writePlacement = useNavigationSurfacePlacementActionWriter('projectTabBar');
    const pages = React.useMemo(() => props.pages
      ? catalog.pages.filter(page => page.kind === 'plugin' || props.pages?.includes(page.selection.kind === 'builtin' ? page.selection.page : 'overview'))
      : catalog.pages, [catalog.pages, props.pages]);
    const placementItems = React.useMemo(() => pages.map(page => {
      const source = page.pluginPage ? resolveInstalledPluginText(page.pluginPage.pluginId, 'displayName', catalog.projection?.installedPackagesById[page.pluginPage.pluginId]?.displayName) : undefined;
      return source ? { ...page, menuTitle: t('navigationPlacement.tabMenuTitle', { title: page.title, source }) } : page;
    }), [pages, catalog.projection?.installedPackagesById]);
    const placements = React.useMemo(() => resolveNavigationPlacements(pages, preferences), [pages, preferences]);
    const newSession = useProjectNewSessionAction({ workspaceRef: props.workspaceRef,
      activeRootPath: props.activeRootPath, page: props.page });
    const projectName = resolveWorkspaceRefDisplayName(props.workspaceRef);
    const projectCheckout = React.useMemo<NewAppProjectCheckoutContext | null>(
      () => (props.workspaceRef.source?.sourceId || !props.workspaceRef.machineId ? null : {
        serverId: props.workspaceRef.serverId,
        machineId: props.workspaceRef.machineId,
        path: props.activeRootPath,
        projectName,
      }),
      [projectName, props.activeRootPath, props.workspaceRef.machineId, props.workspaceRef.serverId, props.workspaceRef.source?.sourceId],
    );
    const publish = useProjectHeaderPublish(
      props.workspaceRef.serverId,
      props.workspaceRef.source?.sourceId ?? null,
      true,
      projectCheckout,
    );
    const executeNavigation = useMountedScopeActionCommand(catalog.authority?.scope ?? null);
    const selectPage = React.useCallback((id: string) => {
        void executeNavigation('shell.column.set', { column: 'main', visible: true, tab: id }, {
            kind: 'shell.column', column: 'main', read: () => catalog.readColumn('main'),
        });
    }, [catalog.readColumn, executeNavigation]);
    const { checkout, changeCount } = useProjectShellCheckout(props);
    const customize = React.useCallback(() => {
      fireAndForget(import('@/components/ui/navigation/NavigationPlacementCustomizer').then(({ DetailNavigationCustomizer }) => {
        Modal.show({ component: DetailNavigationCustomizer,
          props: resolveProjectNavigationCustomizer({ items: catalog.items, device: 'desktop' }) });
      }), { tag: 'ProjectShellHeader.customize' });
    }, [catalog.items]);
    const menuActions = props.menuActions ?? EMPTY_MENU_ACTIONS;
    const orderedPageIds = React.useMemo(() => placements.ordered.map(page => page.id), [placements.ordered]);
    const lookAnchorRef = React.useRef<View | null>(null);
    const [lookOpen, setLookOpen] = React.useState(false);
    const openLook = React.useCallback(() => setLookOpen(true), []);
    const closeLook = React.useCallback(() => setLookOpen(false), []);
    const project = React.useMemo(
      () => ({ serverId: props.workspaceRef.serverId, projectKey: props.workspaceRef.projectKey ?? props.workspaceRef.id }),
      [props.workspaceRef.id, props.workspaceRef.projectKey, props.workspaceRef.serverId],
    );

    return (
      <View ref={lookAnchorRef} collapsable={false}>
        <ProjectPageChromeCounts pages={pages} context={catalog.context} projection={catalog.projection}
          authority={catalog.authority} preferences={preferences}>{countedPages => {
          const countedPlacements = resolveNavigationPlacements(countedPages, preferences);
          return <ProjectShellHeader
          projectName={resolveWorkspaceRefDisplayName(props.workspaceRef)}
          checkout={checkout}
          pages={countedPlacements.pinned}
          overflowPages={countedPlacements.overflow}
          orderedPageIds={orderedPageIds}
          activePage={catalog.activePageId}
          changeCount={changeCount}
          onCustomizeTabs={customize}
          placement={{ items: placementItems, preferences, scope: catalog.authority?.scope ?? null, onChange: writePlacement }}
          onSelectPage={selectPage}
          onNewSession={newSession.open}
          publish={publish}
          menuActions={menuActions}
          {...(props.pageActionsKey === undefined ? {} : { pageActionsKey: props.pageActionsKey })}
          look={<ProjectAtmosphereLookChip />}
          onOpenLook={openLook}
        />;
        }}</ProjectPageChromeCounts>
        {lookOpen ? <ProjectLookPopover project={project} anchorRef={lookAnchorRef} onRequestClose={closeLook} /> : null}
      </View>
    );
}

/**
 * A phone Project page's head line (owner P1 11-15; lab `project-okp`): Back stays the bar's own, the
 * route's launchers and `+` sit on its right, then `⋯` with the Project's Look. The checkout chip moves
 * onto its own dedicated row directly under the title (`ProjectPhoneCheckoutRow`) so workspace name,
 * `via <controller>`, and branch never crush against the nav icons.
 */
export const ProjectPhoneHead = React.memo(function ProjectPhoneHead(
  props: ProjectShellScope & Readonly<{ launchers: ProjectHeaderActionsProps }>,
) {
  const { serverId, projectKey, id } = props.workspaceRef;
  const project = React.useMemo(() => ({ serverId, projectKey: projectKey ?? id }), [id, projectKey, serverId]);
  // The same Project-launched composer the wide header's New session opens (one launcher, one draft owner).
  const newSession = useProjectNewSessionAction({ workspaceRef: props.workspaceRef, activeRootPath: props.activeRootPath });
  const projectName = resolveWorkspaceRefDisplayName(props.workspaceRef);
  const projectCheckout = React.useMemo<NewAppProjectCheckoutContext | null>(
    () => (props.workspaceRef.source?.sourceId || !props.workspaceRef.machineId ? null : {
      serverId: props.workspaceRef.serverId,
      machineId: props.workspaceRef.machineId,
      path: props.activeRootPath,
      projectName,
    }),
    [projectName, props.activeRootPath, props.workspaceRef.machineId, props.workspaceRef.serverId, props.workspaceRef.source?.sourceId],
  );
  const publish = useProjectHeaderPublish(
    props.workspaceRef.serverId,
    props.workspaceRef.source?.sourceId ?? null,
    true,
    projectCheckout,
  );
  return <ProjectPhoneHeadView project={project} launchers={props.launchers} onNewSession={newSession.open} publish={publish} />;
});

const PHONE_CHECKOUT_ROW_STYLE = {
  flexDirection: 'row',
  alignItems: 'center',
  paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
  paddingBottom: 8,
  width: '100%',
  minWidth: 0,
} as const;
const RESOLVING_MACHINE_NAME = Object.freeze({ name: '', hint: null });

export function ProjectPhoneHeadView(props: Readonly<{
  checkout?: ProjectShellCheckout;
  project: Readonly<{ serverId: string; projectKey: string }>;
  launchers: ProjectHeaderActionsProps;
  onNewSession?: () => void;
  publish?: ProjectShellHeaderPublish | null;
}>) {
  const lookAnchorRef = React.useRef<View | null>(null);
  const [lookOpen, setLookOpen] = React.useState(false);
  const closeLook = React.useCallback(() => setLookOpen(false), []);
  const publish = props.publish ?? null;
  const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] => {
    const actions: PageHeaderMenuAction[] = [];
    if (publish?.liveAddress) {
      actions.push(
        {
          id: 'live-address',
          title: publish.liveAddress.displayAddress,
          testID: 'project-phone-head.liveAddress',
          onSelect: publish.liveAddress.onOpen,
        },
      );
    }
    if (publish?.onPublish) {
      actions.push({
        id: 'publish',
        title: t(publish.liveAddress ? 'newApp.menuTitle' : 'newApp.publish'),
        testID: 'project-phone-head.publish',
        onSelect: publish.onPublish,
      });
    }
    return orderProjectHeaderMenuActions(actions, [
      {
        id: 'look',
        title: t('settingsAppearance.glassControls.look'),
        testID: 'project-phone-head.look',
        category: 'customize',
        onSelect: () => setLookOpen(true),
      },
    ]);
  }, [publish]);
  return (
    <ProjectHeaderActions
      {...props.launchers}
      {...(props.onNewSession ? { onNewSession: props.onNewSession } : {})}
      trailing={<View ref={lookAnchorRef} collapsable={false}>
        <PageHeaderMenu actions={menuActions} testID="project-phone-head.menu" />
        {lookOpen ? <ProjectLookPopover project={props.project} anchorRef={lookAnchorRef} onRequestClose={closeLook} /> : null}
      </View>}
    />
  );
}

/** Dedicated phone row under the Project title holding the full-width checkout chip (lab `project-okp`). */
export const ProjectPhoneCheckoutRow = React.memo(function ProjectPhoneCheckoutRow(props: ProjectShellScope) {
  const { checkout } = useProjectShellCheckout(props);
  return <ProjectPhoneCheckoutRowView checkout={checkout} />;
});

export function ProjectPhoneCheckoutRowView(props: Readonly<{ checkout: ProjectShellCheckout }>) {
  return (
    <View testID="project-phone-checkout-row" style={PHONE_CHECKOUT_ROW_STYLE}>
      <ProjectCheckoutChip checkout={props.checkout} compact={false} fullWidth testID="project-phone-checkout" />
    </View>
  );
}
