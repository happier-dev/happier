import { RIGHT_SIDEBAR_BUILTIN_TABS, type RightSidebarAvailabilityInput, type RightSidebarBuiltinTabDefinition, type RightSidebarTabDefinition, type RightSidebarPresentation } from './rightSidebarBuiltinTabs';
import { resolveRightSidebarPluginTabs } from './rightSidebarPluginTabs';
import type { ResolveRightSidebarTabsInput } from './rightSidebarTabRegistry';
import type { ProjectPageDescriptor } from '@/components/projects/detail/projectPageCatalog';
import { t } from '@/text';
import { getRightSidebarTabLabel } from './rightSidebarTabRegistry';
import { SESSION_COCKPIT_DEFAULT_BAR_SURFACE_IDS, type NavigationDefaultPlacement, type NavigationPlacement, type NavigationPlacementPolicy } from '@/sync/domains/settings/navigationPlacement';
import type { DetailNavigationDestination } from './rightSidebarBuiltinTabs';
import { DEPLOYMENT_ENVIRONMENT_TABS_V1, type DeploymentEnvironmentTabV1 } from '@happier-dev/deployments';
import type { PluginUiPageNavigationItemV1 } from '@happier-dev/protocol/plugins/ui/pageNavigation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';

export type DetailNavigationItem = RightSidebarTabDefinition & Readonly<{
    navigation: DetailNavigationDestination;
    phonePlacement: 'bar' | 'more' | 'none';
    phoneOrder: number;
}>;

const PHONE_UNAVAILABLE_PLACEMENTS = ['hidden'] as const;
/** Phone admission/defaults are independent of the same item's desktop placement. */
export function resolveDetailPhoneNavigationItem<T extends Pick<NavigationPlacementPolicy, 'defaultPlacement' | 'allowedPlacements'> & Readonly<{ phonePlacement?: 'bar' | 'more' | 'none' }>>(
    item: T,
): T {
    if (!item.phonePlacement) return item;
    const defaultPlacement = item.phonePlacement === 'bar' ? 'pinned' : item.phonePlacement === 'more' ? 'overflow' : 'hidden';
    const allowedPlacements = item.phonePlacement === 'none' ? PHONE_UNAVAILABLE_PLACEMENTS : item.allowedPlacements;
    return item.defaultPlacement === defaultPlacement && allowedPlacements === item.allowedPlacements ? item
        : { ...item, defaultPlacement, ...(allowedPlacements ? { allowedPlacements } : {}) };
}

function resolveItem(tab: RightSidebarTabDefinition, input: ResolveRightSidebarTabsInput): DetailNavigationItem {
    const editorPage = input.scope === 'session' && input.arrangement === 'editor' && input.presentation !== 'mobile'
        && tab.owner === 'builtin' && tab.railGroup === 'session' && !tab.navigation;
    const navigation: DetailNavigationDestination = tab.navigation ?? (editorPage
        ? { kind: 'both', page: tab.id, companion: tab.id, desktop: 'tabs' }
        : { kind: 'companion', companion: tab.id });
    const surface = tab.mobileSurfaces?.[input.scope];
    const sessionBarIndex = input.scope === 'session'
        ? SESSION_COCKPIT_DEFAULT_BAR_SURFACE_IDS.findIndex(id => id === surface)
        : -1;
    const phonePlacement = sessionBarIndex >= 0 ? 'bar' : tab.phonePlacement ?? (surface ? 'more' : 'none');
    const phoneOrder = sessionBarIndex >= 0 ? sessionBarIndex : tab.phoneOrder ?? (input.scope === 'session'
        ? surface === 'terminal' ? Number.MAX_SAFE_INTEGER : tab.owner === 'plugin' ? Number.MAX_SAFE_INTEGER - 1 : tab.order + 10
        : tab.order);
    return Object.freeze({ ...tab, navigation, phonePlacement, phoneOrder,
        ...(tab.id === 'computer' && input.computerDisabledReason ? { disabledReason: input.computerDisabledReason } : {}) });
}

export function resolveDetailNavigationProjection<T extends Pick<ProjectDetailNavigationItem,
    'id' | 'navigation' | 'phonePlacement' | 'phoneOrder' | 'defaultPlacement' | 'allowedPlacements'> & Readonly<{ hiddenInLauncher?: boolean }>>(
    items: readonly T[], presentation: RightSidebarPresentation, activePageId?: string,
) {
    return {
        pages: items.filter(item => item.navigation.kind !== 'companion' && item.navigation.desktop !== 'none'),
        companions: items.filter(item => item.navigation.kind !== 'page' && !item.hiddenInLauncher
            && !(item.navigation.kind === 'both' && item.navigation.page === activePageId)),
        phone: presentation === 'mobile' ? items.filter(item => item.phonePlacement !== 'none').sort((a, b) => a.phoneOrder - b.phoneOrder || a.id.localeCompare(b.id)).map(resolveDetailPhoneNavigationItem) : [],
    };
}

function isTabAvailable(
    tab: RightSidebarBuiltinTabDefinition,
    input: RightSidebarAvailabilityInput,
): boolean {
    if (!tab.scopes.includes(input.scope) || (tab.inSessionWorkspace && input.sessionWorkspaceNotShared)) {
        return false;
    }
    return tab.available ? tab.available(input) : true;
}

export type ProjectDetailNavigationItem = Readonly<{
    id: string;
    title: string;
    icon: ProjectPageDescriptor['icon'];
    disabledReason: string | null;
    disabledReasonCode?: string;
    navigation: DetailNavigationDestination;
    phonePlacement: 'bar' | 'more' | 'none';
    phoneOrder: number;
    defaultPlacement?: NavigationDefaultPlacement;
    allowedPlacements?: readonly NavigationPlacement[];
    page?: ProjectPageDescriptor;
    companion?: DetailNavigationItem;
}>;

/** Page-only domains supply descriptors from their existing body/route adapter. */
export type DetailPageNavigationDescriptor = Pick<ProjectDetailNavigationItem, 'id' | 'title' | 'icon' | 'disabledReason'>;
export type DetailPageNavigationItem = Omit<ProjectDetailNavigationItem, 'page' | 'companion'> & Readonly<{ count?: string }>;
type MachineNavigationInput = Readonly<{ scope: 'machine'; pages: readonly (DetailPageNavigationDescriptor & Readonly<{
    /**
     * A page folded into another tab (machine-surfaces-1204: Scheduled, Setup, Sandboxes, Guard): still a page the
     * column Action selects, never placed in the bar or its More.
     */
    folded?: boolean;
}>)[] }>;
/**
 * The editor's one companion, Edit with an agent, presents only with an authoring conversation or draft
 * (Plan T U5; owner 2026-11-06). Workflow settings and Step options are a popover, never a companion
 * (owner 2026-11-15).
 */
type WorkflowNavigationInput = Readonly<({ scope: 'workflowEditor' } | { scope: 'workflowRun' }) & {
    agentAvailable?: boolean;
    canvasCompanionAvailable?: boolean;
    /** The Run goes over items, so its page offers all of them at once. */
    runItemsAvailable?: boolean;
    assignmentWorkAvailable?: boolean;
}>;
/**
 * Host companions an Environment page offers beside itself (DEPLOY-COMPOSE R2). The page names the ones it can show
 * now; each is a side item only (rail on desktop, More on a phone), never a page tab.
 */
export const ENVIRONMENT_COMPANION_IDS = ['logs'] as const;
export type EnvironmentCompanionId = (typeof ENVIRONMENT_COMPANION_IDS)[number];
type EnvironmentNavigationInput = Readonly<{ scope: 'environment'; companions?: readonly EnvironmentCompanionId[] }>;
type PluginNavigationInput = Readonly<{ scope: 'plugin'; items: readonly PluginUiPageNavigationItemV1[] }>;
const environmentPageMetadata = {
    overview: { label: 'projects.deployments.overview', icon: 'squares-four' },
    history: { label: 'projects.deployments.history', icon: 'clock-counter-clockwise' },
    variables: { label: 'projects.deployments.tabVariables', icon: 'key' },
    domains: { label: 'projects.deployments.tabDomains', icon: 'globe' },
    telemetry: { label: 'deploymentTelemetry.tab', icon: 'pulse' },
    permissions: { label: 'projects.deployments.tabPermissions', icon: 'shield-check' },
    settings: { label: 'projects.deployments.tabSettings', icon: 'sliders-horizontal' },
} as const satisfies Record<DeploymentEnvironmentTabV1, { label: string; icon: DetailPageNavigationItem['icon'] }>;
const environmentCompanionMetadata = {
    logs: { label: 'common.logs', icon: 'article' },
} as const satisfies Record<EnvironmentCompanionId, { label: string; icon: DetailPageNavigationItem['icon'] }>;

type ProjectNavigationInput = ResolveRightSidebarTabsInput & Readonly<{ scope: 'project'; projectPages: readonly ProjectPageDescriptor[] }>;
export function resolveDetailNavigationItems(input: MachineNavigationInput): readonly DetailPageNavigationItem[];
export function resolveDetailNavigationItems(input: WorkflowNavigationInput): readonly DetailPageNavigationItem[];
export function resolveDetailNavigationItems(input: EnvironmentNavigationInput): readonly DetailPageNavigationItem[];
export function resolveDetailNavigationItems(input: PluginNavigationInput): readonly DetailPageNavigationItem[];
export function resolveDetailNavigationItems(input: ProjectNavigationInput): readonly ProjectDetailNavigationItem[];
export function resolveDetailNavigationItems(input: ResolveRightSidebarTabsInput): readonly DetailNavigationItem[];
export function resolveDetailNavigationItems(input: MachineNavigationInput | WorkflowNavigationInput | EnvironmentNavigationInput | PluginNavigationInput | (ResolveRightSidebarTabsInput & Readonly<{ projectPages?: readonly ProjectPageDescriptor[] }>)): readonly DetailNavigationItem[] | readonly ProjectDetailNavigationItem[] | readonly DetailPageNavigationItem[] {
    if (input.scope === 'plugin') {
        const primaryPageId = input.items.find(item => item.kind !== 'companion')?.value;
        return Object.freeze(input.items.map((item, phoneOrder) => Object.freeze({
            id: item.value, title: item.title, icon: resolvePluginUiIconName(item.glyph),
            disabledReason: item.disabled ? t('common.unavailable') : null,
            navigation: item.kind === 'page' ? { kind: 'page' as const, page: item.value, desktop: 'tabs' as const }
                : item.kind === 'companion' ? { kind: 'companion' as const, companion: buildQualifiedPluginContributionKey(item.companion) }
                    : { kind: 'both' as const, page: item.value, companion: buildQualifiedPluginContributionKey(item.companion), desktop: 'tabs' as const },
            phonePlacement: item.phonePlacement, phoneOrder,
            defaultPlacement: item.kind !== 'companion' ? 'pinned' as const
                : item.phonePlacement === 'bar' ? 'pinned' as const : item.phonePlacement === 'more' ? 'overflow' as const : 'hidden' as const,
            ...(item.value === primaryPageId ? { allowedPlacements: ['pinned'] as const } : {}),
            ...(item.badge === undefined ? {} : { count: item.badge }),
        })));
    }
    if (input.scope === 'environment') {
        const pages: DetailPageNavigationItem[] = DEPLOYMENT_ENVIRONMENT_TABS_V1.map((id, phoneOrder) => ({
            id, title: t(environmentPageMetadata[id].label), icon: environmentPageMetadata[id].icon, disabledReason: null,
            navigation: { kind: 'page' as const, page: id, desktop: 'tabs' as const }, phonePlacement: 'bar' as const,
            phoneOrder, defaultPlacement: 'pinned' as const, ...(phoneOrder === 0 ? { allowedPlacements: ['pinned'] as const } : {}),
        }));
        // On the desktop rail by default; on a phone, in More (Plan T U5, as the Workflow editor's companions).
        const companions = ENVIRONMENT_COMPANION_IDS.filter(id => input.companions?.includes(id)).map((id, index): DetailPageNavigationItem => ({
            id, title: t(environmentCompanionMetadata[id].label), icon: environmentCompanionMetadata[id].icon, disabledReason: null,
            navigation: { kind: 'companion', companion: id }, phonePlacement: 'more', phoneOrder: pages.length + index,
            defaultPlacement: 'pinned',
        }));
        return Object.freeze([...pages, ...companions].map(item => Object.freeze(item)));
    }
    if (input.scope === 'workflowEditor' || input.scope === 'workflowRun') {
        const page = (id: string, title: string, icon: DetailPageNavigationItem['icon']): DetailPageNavigationItem => ({
            id, title, icon, disabledReason: null, navigation: { kind: 'page', page: id, desktop: 'tabs' },
            phonePlacement: 'bar', phoneOrder: 0, defaultPlacement: 'pinned',
        });
        const companion = (id: string, title: string, icon: DetailPageNavigationItem['icon']): DetailPageNavigationItem => ({
            // On the desktop rail by default; on a phone, in More (Plan T U5, owner 2026-11-06).
            ...page(id, title, icon), navigation: { kind: 'companion', companion: id }, phonePlacement: 'more',
        });
        const descriptors: DetailPageNavigationItem[] = input.scope === 'workflowEditor'
            ? [...(input.assignmentWorkAvailable ? [
                    page('work', t('sessionWork.title'), 'squares-four'),
                    page('runs', t('workflows.tabs.runs'), 'clock-counter-clockwise'),
                ] : []),
                { ...page('flow', t('workflows.tabs.canvas'), 'graph'),
                    ...(input.canvasCompanionAvailable === false ? {} : {
                        navigation: { kind: 'both', page: 'flow', companion: 'flow', desktop: 'tabs' } as const,
                    }) },
                page('steps', t('workflows.tabs.list'), 'list'),
                // The whole workflow as one sentence (round 1116c): the same definition, read and changed in place.
                page('sentence', t('workflows.tabs.sentence'), 'article'),
                ...(input.agentAvailable ? [companion('agent', t('workflows.authoring.agent'), 'sparkle')] : []),
                // The Events feed beside the workflow being written (D11); on a phone, in More.
                companion('events', t('workflows.events.liveEvents'), 'pulse')]
            : [...(input.runItemsAvailable ? [page('items', t('workStatus.items.tab'), 'squares-four')] : []),
                page('flow', t('workflows.tabs.map'), 'graph'), page('steps', t('workflows.tabs.steps'), 'list'),
                page('activity', t('workflows.tabs.activity'), 'pulse')];
        const primaryPageId = input.scope === 'workflowEditor' ? (input.assignmentWorkAvailable ? 'work' : 'steps') : 'flow';
        return Object.freeze(descriptors.map((item, phoneOrder) => Object.freeze({ ...item, phoneOrder,
            ...(item.id === primaryPageId ? { allowedPlacements: ['pinned'] as const } : {}),
        })));
    }
    if (input.scope === 'machine') return Object.freeze(input.pages.map(({ folded, ...page }, index) => Object.freeze({ ...page,
        navigation: { kind: 'page' as const, page: page.id, desktop: 'tabs' as const },
        ...(folded ? { phonePlacement: 'none' as const, phoneOrder: index, defaultPlacement: 'hidden' as const, allowedPlacements: ['hidden'] as const }
            : { phonePlacement: 'bar' as const, phoneOrder: index, defaultPlacement: 'pinned' as const,
                ...(index === 0 ? { allowedPlacements: ['pinned'] as const } : {}) }),
    })));
    const availabilityInput: RightSidebarAvailabilityInput = {
        scope: input.scope,
        terminalTabAvailable: input.terminalTabAvailable === true,
        presentation: input.presentation ?? 'desktop',
        boardFeatureEnabled: input.boardFeatureEnabled === true,
        browserFeatureEnabled: input.browserFeatureEnabled === true,
        sessionSharingAvailable: input.sessionSharingAvailable === true,
        sessionAutomationsAvailable: input.sessionAutomationsAvailable === true,
        sessionResourcesAvailable: input.sessionResourcesAvailable === true,
        sessionWorkspaceNotShared: input.sessionWorkspaceNotShared === true,
        sourceControlTabAvailable: input.sourceControlTabAvailable !== false,
        sessionProjectCheckoutAvailable: input.sessionProjectCheckoutAvailable === true,
        codeIntelligenceAvailable: input.codeIntelligenceAvailable === true,
    };
    const builtInTabs = RIGHT_SIDEBAR_BUILTIN_TABS
        .filter((tab) => isTabAvailable(tab, availabilityInput)
            && (tab.id !== 'computer' || input.computerAvailable === true)
            && (tab.id !== 'review' || availabilityInput.sourceControlTabAvailable))
        .map((tab) => input.scope === 'project' && (
            input.activePage !== undefined && tab.projectPage === input.activePage
            || tab.id === 'terminal' && !availabilityInput.terminalTabAvailable
        )
            ? Object.freeze({ ...tab, hiddenInLauncher: true })
            : tab);
    const pluginTabs = resolveRightSidebarPluginTabs({
        scope: input.scope,
        placements: input.pluginPlacements,
        policyContext: input.policyContext,
        ...(input.localize ? { localize: input.localize } : {}),
        ...(input.pageCompanions ? { pageCompanions: input.pageCompanions } : {}),
        ...(input.runtimeAdmission === undefined ? {} : { runtimeAdmission: input.runtimeAdmission }),
    });
    const appTabs = input.scope === 'app' || !input.appPluginPlacements
        ? []
        : resolveRightSidebarPluginTabs({
            scope: 'app',
            placements: input.appPluginPlacements,
            ...(input.appLocalize ? { localize: input.appLocalize } : {}),
            ...(input.runtimeAdmission === undefined ? {} : { runtimeAdmission: input.runtimeAdmission }),
        });
    const companions = Object.freeze([
        ...[...builtInTabs, ...pluginTabs].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
        ...appTabs,
    ].map(tab => resolveItem(tab, input)));
    if (!input.projectPages) return companions;
    const linked = new Set<string>();
    const items: ProjectDetailNavigationItem[] = input.projectPages.map((page, index) => {
        const companion = companions.find(tab => tab.owner === 'builtin' && tab.projectPage === page.id);
        if (companion) linked.add(companion.id);
        return Object.freeze({ id: page.id, title: page.title, icon: page.icon, disabledReason: page.disabledReason,
            ...(page.disabledReasonCode ? { disabledReasonCode: page.disabledReasonCode } : {}),
            navigation: companion ? { kind: 'both' as const, page: page.id, companion: companion.id, desktop: 'tabs' as const }
                : { kind: 'page' as const, page: page.id, desktop: 'tabs' as const },
            // A page the header keeps behind More starts in the phone's More too; the person can pin either.
            phonePlacement: page.defaultPlacement === 'overflow' ? 'more' as const : 'bar' as const, phoneOrder: index, page,
            ...(page.allowedPlacements ? { allowedPlacements: page.allowedPlacements } : {}),
            ...(companion ? { companion } : {}) });
    });
    for (const companion of companions) {
        if (linked.has(companion.id)) continue;
        const surface = companion.mobileSurfaces?.project;
        items.push(Object.freeze({ id: surface ?? companion.id, title: getRightSidebarTabLabel(companion), icon: companion.icon,
            disabledReason: companion.disabledReason ?? null, navigation: companion.navigation,
            phonePlacement: companion.id === 'terminal' && companion.hiddenInLauncher ? 'none' : companion.phonePlacement, phoneOrder: items.length, companion,
            defaultPlacement: 'overflow' as const }));
    }
    items.push(Object.freeze({ id: 'tabs', title: t('phoneNav.bar.openFiles'), icon: 'files',
        disabledReason: null, navigation: { kind: 'page' as const, page: 'tabs', desktop: 'none' as const },
        phonePlacement: 'more', phoneOrder: items.length, defaultPlacement: 'overflow' }));
    return Object.freeze(items);
}
