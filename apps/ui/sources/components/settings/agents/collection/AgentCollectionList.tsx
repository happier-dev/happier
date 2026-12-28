import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { View } from 'react-native';
import { useGlobalSearchParams, usePathname, useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { useUnistyles } from 'react-native-unistyles';

import type { ResolvedAgentCatalogEntry } from '@/agents/backendCatalog/agentCatalogProjection';
import {
    createAgentSettingsRoute,
    createCustomAcpAgentSettingsRoute,
    resolveCustomAcpAgentRoute,
} from '@/agents/catalog/agentSettingsRoutes';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { formatAcpBackendCommand, useAcpCatalogBackends } from '@/components/settings/acpCatalog/useAcpCatalogBackends';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { useMachineAgentRowOrder } from '@/components/machines/agents/useMachineAgentRowOrder';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useHeldMachineAgentSummary } from '@/agents/machineAgents/useHeldMachineAgentSummary';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { MachinePublishedMetadataV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { resolveConfiguredAcpAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { useActiveServerAccountScope, useSetting } from '@/sync/domains/state/storage';
import type { OpenAgentAddModalParams } from '../add/agentAddModalConfig';
import { buildAgentCollection, filterAgentCollectionByQuery, isCommandAgentDefinition, resolveAgentCollectionGroups, resolveAgentRowAttention, resolveSelectedAgentCollectionId, type AgentCollectionGroupKey, type AgentCollectionRow } from './agentCollectionModel';
import { CollectionIndexRow } from '@/components/ui/lists/collection/CollectionIndexRow';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { resolveAgentsMachineCandidateAvailability, type AgentAdministrationCatalog } from './useAgentAdministrationCatalog';
import { AgentAdministrationCatalogBoundary, useBoundaryAgentAdministrationCatalog } from './AgentAdministrationCatalogBoundary';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { SettingsCollectionPage } from '@/components/settings/shell/SettingsCollectionPage';
import { CardGridSheet, type CardGridSheetCell } from '@/components/ui/cardGrid/CardGridSheet';
import { CARD_GRID_SHEET } from '@/components/ui/cardGrid/cardGridMetrics';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useAgentAuthoringEntry } from '../authoring/useAgentAuthoringEntry';
import { CollectionDraftRow, CollectionList, CollectionListGroupLabel, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { CollectionStatusLine, type CollectionRowStatus } from '@/components/ui/lists/collection/CollectionStatusGlyph';
import { HappierCollectionListMark, useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';
import { useSettingsColumnFilter } from '@/components/settings/shell/useSettingsColumnFilter';
import type { SettingsCollectionRowFacts } from '@/components/settings/shell/settingsCollectionAdapter';
import { agentColumnAdapter, agentColumnFacts, resolveAgentColumnContext } from './agentColumnAdapter';

/** The collection offers a search field only once it no longer fits at a glance. */
const SEARCH_THRESHOLD = 8;

function readParam(value: string | string[] | undefined): string | null {
    const raw = Array.isArray(value) ? value[0] : value;
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed.length > 0 ? trimmed : null;
}

/** One status line; quiet (none) when the machine has not said anything about the agent yet. */
/** The row's state that must be said (P8 slots): a verified sign-in trouble, a failure, a waiting update. */
function resolveRowStatus(row: AgentCollectionRow, label: string | undefined): Readonly<{ status: CollectionRowStatus; label: string }> | null {
    const status: CollectionRowStatus | null = resolveAgentRowAttention(row);
    if (!status) return null;
    return { status, label: status === 'update' ? t('capabilities.status.update') : label ?? t('machineAgents.needsSignIn') };
}

function resolveRowStatusLabel(row: AgentCollectionRow, offline: boolean): string | undefined {
    switch (row.status) {
        case 'lastSeenNotInstalled': return t('machineAgents.lastSeenNotInstalled');
        case 'notInstalled': return t('machineAgents.notInstalled');
        case 'disabled': return t('settingsAgents.stateDisabled');
        case 'needsSignIn': return t('machineAgents.needsSignIn');
        case 'ready':
        case 'updateAvailable': {
            // A Machine that is off can start nothing, whatever it last reported.
            if (offline) return t('machineDetailPage.offline');
            if (row.ownConnection?.startsAgent && row.ownConnection.label) return t('connectedServices.authChip.runsThrough', { source: row.ownConnection.label });
            if (row.signIn?.status === 'signedIn') {
                const via = row.signIn.via;
                if (via?.kind === 'connected') return t('machineAgents.signedInWith', { label: via.profileLabel ?? via.title });
                if (via?.accountLabel) return t('machineAgents.signedInAs', { label: via.accountLabel });
                return t('machineAgents.signedInHere');
            }
            return t('settingsAgents.collection.ready');
        }
        case 'installing': return t('machineAgents.installing');
        case 'failed': return t('agentInstallJob.failed');
        case 'unsupported': return t('machineAgents.unsupported');
        case 'checking': return t('machineAgents.checking');
        case 'installsOnFirstUse': return t('capabilities.agentAdd.adding.firstUse');
        case 'unknown': return undefined;
    }
}

/**
 * Opens a custom ACP agent (or a new draft) in the collection. Beside the rail it replaces the shown
 * detail, like selecting an agent; where the list is the page it pushes the editor.
 */
/**
 * The one state line under an Agent in the phone grid: trouble in its tone, "Ready" only for a known ready Agent, a
 * known state's own word otherwise, and no line at all when the state is unknown (a failed check, or an offline
 * Machine on a first visit), as the desktop list shows no word for it. A Machine that is off says so once, above its Agents.
 */
export function resolveAgentGridCellState(row: AgentCollectionRow, offline: boolean): CardGridSheetCell['state'] {
    const label = resolveRowStatusLabel(row, offline);
    const trouble = resolveRowStatus(row, label);
    if (trouble) return { label: trouble.label, ...(trouble.status === 'signIn' ? { tone: 'attention' as const } : {}) };
    if (row.status === 'ready' || row.status === 'updateAvailable') return offline ? null : { label: t('settingsAgents.collection.ready') };
    return label ? { label } : null;
}

export function openCustomAcpEditor(router: ReturnType<typeof useRouter>, backendId: string | null, replace: boolean) {
    const href = createCustomAcpAgentSettingsRoute(backendId) as never;
    if (replace) {
        const result = runGuardedNavigation(() => router.replace(href));
        if (result !== true) fireAndForget(result, { tag: 'AgentCollectionList.openCustomAcpEditor' });
    } else {
        router.push(href);
    }
}

/** Wide enough for the longest entry description on one line (a menu row clamps its description to one). */
const ADD_AGENT_MENU_MAX_WIDTH_PX = 384;

/**
 * The collection's "+": define an ACP agent yourself, or ask an agent to add one (as an ACP backend
 * or a plugin) in a New Session. Asking needs a machine to run on; without one the entry says so
 * and opens machine setup instead of doing nothing.
 */
/**
 * Browse agents in the one Add modal; a choice opens its agent (or the command/definition editor), replacing the shown
 * detail beside the rail and pushing elsewhere.
 */
export function useOpenAgentBrowse() {
    const callbacks = useAgentAddContinuations();
    return React.useCallback((seed?: Readonly<Pick<OpenAgentAddModalParams, 'initialModeKey' | 'sourceId' | 'query' | 'initialSelection'>>) => {
        fireAndForget(
            import('../add/agentAddModalConfig').then((module) => module.openAgentAddModal({ ...seed, ...callbacks })),
            { tag: 'AgentCollectionList.openAgentAddModal' },
        );
    }, [callbacks]);
}

/** The same native continuation routes for the Add dialog and a Store listing. */
export function useAgentAddContinuations(openRoute?: (href: Href) => void): Pick<OpenAgentAddModalParams, 'onOpenDefinition' | 'onOpenAgent'> {
    const router = useRouter();
    const pathname = usePathname().replace(/\/+$/, '');
    const besideDetail = useHappierCollectionLayout()?.mode === 'split'
        && pathname.startsWith('/settings/agents/');
    return React.useMemo<Pick<OpenAgentAddModalParams, 'onOpenDefinition' | 'onOpenAgent'>>(() => ({
        onOpenDefinition: (definitionId) => {
            if (openRoute) openRoute(createCustomAcpAgentSettingsRoute(definitionId) as Href);
            else openCustomAcpEditor(router, definitionId, besideDetail);
        },
        onOpenAgent: (entry) => {
            const href = createAgentSettingsRoute(entry) as Href;
            if (openRoute) return openRoute(href);
            if (besideDetail) {
                const result = runGuardedNavigation(() => router.replace(href));
                if (result !== true) fireAndForget(result, { tag: 'AddAgentMenu.openAgent' });
            } else {
                router.push(href);
            }
        },
    }), [besideDetail, openRoute, router]);
}

export const AddAgentMenu = React.memo(function AddAgentMenu(props: Readonly<{
    catalog: AgentAdministrationCatalog;
    /** A home's header carries the page's one primary action ("Add an agent"); a column keeps its quiet "+". */
    trigger?: 'icon' | 'primary';
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const pathname = usePathname().replace(/\/+$/, '');
    const besideDetail = useHappierCollectionLayout()?.mode === 'split'
        && pathname.startsWith('/settings/agents/');
    const openBrowse = useOpenAgentBrowse();
    const [open, setOpen] = React.useState(false);
    usePublishPageCreateAction({ label: t('settingsAgents.collection.addAgent'), testID: 'settings-agents-collection.addMenu', onPress: () => setOpen(true) });
    const authoring = useAgentAuthoringEntry(props.catalog);
    const items = React.useMemo((): ReadonlyArray<DropdownMenuItem> => [
        {
            id: 'browse',
            title: t('capabilities.agentAdd.browse'),
            subtitle: t('capabilities.agentAdd.browseDescription'),
        },
        {
            id: 'acp',
            title: t('settingsAgents.collection.addAcpAgent'),
            subtitle: t('settingsAgents.collection.addAcpAgentDescription'),
        },
        {
            id: 'askAgent',
            title: t('settingsAgents.collection.askAgentToAdd'),
            subtitle: authoring.available
                ? t('settingsAgents.collection.askAgentToAddDescription')
                : t('settingsAgents.authoring.needsMachine'),
        },
    ], [authoring.available]);
    return (
        <DropdownMenu
            testID="settings-agents-collection.addMenu"
            open={open}
            onOpenChange={setOpen}
            items={items}
            onSelect={(id) => {
                setOpen(false);
                if (id === 'browse') {
                    openBrowse();
                    return;
                }
                if (id === 'acp') {
                    openCustomAcpEditor(router, null, besideDetail);
                    return;
                }
                if (id === 'askAgent') authoring.open('addAgent');
            }}
            placement="bottom"
            popoverAnchorAlign="end"
            matchTriggerWidth={false}
            maxWidthCap={ADD_AGENT_MENU_MAX_WIDTH_PX}
            showCategoryTitles={false}
            popoverPortalWebTarget="body"
            trigger={({ toggle }) => props.trigger === 'primary' ? (
                <RoundButton
                    testID="settings-agents-home.add"
                    shortcutCommandId="session.new"
                    size="normal"
                    title={t('settingsAgents.collection.addAgent')}
                    leading={<Icon name="plus" size={16} color={theme.colors.button.primary.tint} />}
                    onPress={toggle}
                />
            ) : (
                <IconButton
                    testID="settings-agents-collection.addCustomAcp"
                    shortcutCommandId="session.new"
                    iconName="plus"
                    accessibilityLabel={t('settingsAgents.collection.addAgent')}
                    tooltip={t('settingsAgents.collection.addAgent')}
                    variant="plain"
                    onPress={toggle}
                />
            )}
        />
    );
});

/**
 * The collection grouped by the selected machine's agent inventory (the one owner, `useMachineAgents`):
 * installed, needs sign-in, not installed, can't run. `detect: false` reads cached and last-known facts
 * without asking the machine (a summary elsewhere, e.g. Home's attention).
 */
export function useAgentCollection(
    catalog: Pick<AgentAdministrationCatalog, 'machineOnline' | 'projectionScope' | 'agentEntries'>,
    query: string,
    options?: Readonly<{ detect?: boolean; selectedAgentId?: string | null }>,
) {
    const { machineOnline, projectionScope, agentEntries } = catalog;
    const { backends } = useAcpCatalogBackends();
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    // Registry agents are agents: each definition gets its catalog presentation (title, enablement) once.
    const definitions = React.useMemo(() => backends
        .filter((definition) => !isCommandAgentDefinition(definition))
        .map((definition) => ({ definition, entry: resolveConfiguredAcpAgentCatalogProjection(definition, { enabledAgentIds: [], backendEnabledByTargetKey }) })),
    [backendEnabledByTargetKey, backends]);
    const inventory = useMachineAgents({
        serverId: projectionScope?.serverId ?? null,
        machineId: projectionScope?.machineId ?? null,
        load: machineOnline && options?.detect !== false,
    });
    // Only a surface that starts the Machine's read waits on it; a summary that never asks keeps today's grouping.
    const waitsOnInventory = projectionScope !== null && options?.detect !== false;
    const selectedAgentId = options?.selectedAgentId ?? null;
    const allCollection = React.useMemo(() => buildAgentCollection({
        entries: agentEntries,
        agents: inventory.agents,
        definitions,
        query: '',
        ...(waitsOnInventory ? { inventoryStatus: inventory.status, selectedAgentId } : {}),
    }), [agentEntries, definitions, inventory.agents, inventory.status, selectedAgentId, waitsOnInventory]);
    const collection = React.useMemo(() => filterAgentCollectionByQuery(allCollection, query), [allCollection, query]);
    return {
        collection,
        allCollection,
        /** The Machine's own answer about each Agent, as its install and sign-in form takes it. */
        machineAgents: inventory.agents,
        // The Machine's inventory is not known yet (never read, or its first read is under way): no agent can be placed
        // as on the Machine or available, so a surface holds the space of what will arrive.
        // An Agent still waiting for its place is the same fact for any surface that shows what is available.
        detecting: machineOnline && (allCollection.waiting.length > 0
            || ((inventory.status === 'loading' || inventory.status === 'idle') && inventory.agents.length === 0)),
        refreshDetection: inventory.refresh,
    } as const;
}

/**
 * The Agents collection: agents found on the selected machine, the ones available to install, then
 * the custom ACP agents this Account defines. `rail` is the narrow list beside an agent's detail;
 * `page` is the same list as page sections where no rail is showing. Selection comes from the route.
 */
export const AgentCollectionList = React.memo(function AgentCollectionList(props: Readonly<{
    variant: 'rail' | 'page';
    catalog: AgentAdministrationCatalog;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const pathname = usePathname().replace(/\/+$/, '');
    const params = useGlobalSearchParams<{ agentId?: string | string[]; pluginId?: string | string[] }>();
    const { executionTarget, projectionCurrent, agentEntries, machineLabel } = props.catalog;
    const { state: targetState } = props.catalog.targetSelection;
    // Known to be off; a Machine whose presence was not read again yet is not called offline.
    const offline = targetState.kind === 'offline' && targetState.snapshot.availability === 'offline';
    const machine = executionTarget?.machine ?? null;
    const serverId = executionTarget?.serverId ?? null;
    const activeAccountScope = useActiveServerAccountScope();
    const summaryServerId = props.catalog.projectionScope?.serverId
        ?? props.catalog.targetSelection.selectedTarget?.serverIdentityId
        ?? activeAccountScope?.serverId ?? null;
    const { binding: summaryBinding } = useServerCredentialAccountScopeBinding(summaryServerId);
    const summaryScope = summaryBinding?.isCurrent() ? summaryBinding.scope : null;
    const summaryMachineIds = React.useMemo(() => props.catalog.targetSelection.pickerRows
        .filter(candidate => summaryScope && areServerProfileIdentifiersEquivalent(candidate.serverId, summaryScope.serverId)
            && (candidate.candidate.availability === 'online' || candidate.candidate.availability === 'offline'
                || candidate.candidate.availability === 'unknown'))
        .map(candidate => candidate.machine.id), [props.catalog.targetSelection.pickerRows, summaryScope?.serverId]);
    const [previousPublishedInventories] = React.useState<{ current: ReadonlyMap<string, MachinePublishedMetadataV1['agentInventory']> }>(() => ({ current: new Map() }));
    const summaryPublishedInventories = React.useMemo(() => {
        const next = new Map(props.catalog.targetSelection.pickerRows
            .filter(candidate => summaryScope && areServerProfileIdentifiersEquivalent(candidate.serverId, summaryScope.serverId))
            .map(candidate => [candidate.machine.id, candidate.machine.metadata?.agentInventory] as const));
        const previous = previousPublishedInventories.current;
        if (previous.size === next.size && [...next].every(([id, inventory]) => previous.has(id) && previous.get(id) === inventory)) return previous;
        previousPublishedInventories.current = next;
        return next;
    }, [props.catalog.targetSelection.pickerRows, summaryScope?.serverId]);
    const { backends: customBackends, invalidDefinitions, brandMarks } = useAcpCatalogBackends();

    const [query, setQuery] = React.useState('');
    const onDetailRoute = pathname.startsWith('/settings/agents/');
    const customAcpRoute = resolveCustomAcpAgentRoute(pathname);
    const selectedAgentId = onDetailRoute
        ? resolveSelectedAgentCollectionId(agentEntries, {
            agentId: readParam(params.agentId),
            pluginId: readParam(params.pluginId),
        })
        : null;
    const { collection: queriedCollection, allCollection } = useAgentCollection(props.catalog, query, { selectedAgentId });
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const commandBackends = React.useMemo(() => customBackends.filter(isCommandAgentDefinition), [customBackends]);
    const projectionMachineId = props.catalog.projectionScope?.machineId ?? null;
    const filterFacts = React.useMemo<readonly SettingsCollectionRowFacts<'status' | 'machine'>[]>(() => [
        ...[...allCollection.onMachine, ...allCollection.available].map((row) => agentColumnFacts(row, {
            context: resolveRowStatusLabel(row, offline) ?? null, machineId: projectionMachineId,
        })),
        // Account-defined commands have no observed Machine readiness; do not invent it for filtering.
        ...commandBackends.map((backend) => ({ key: `definition:${backend.id}`, title: backend.title || backend.name,
            context: null, status: null, fields: { status: null, machine: null } })),
        ...invalidDefinitions.map((diagnostic) => ({ key: `invalid:${diagnostic.path}`, title: diagnostic.displayName ?? diagnostic.path,
            context: diagnostic.reason, status: 'failed', fields: { status: ['failed'], machine: null } })),
    ], [allCollection, commandBackends, invalidDefinitions, offline, projectionMachineId]);
    const filterFields = React.useMemo(() => {
        const statusLabels = new Map<string, string>([...allCollection.onMachine, ...allCollection.available].flatMap((row) => {
            const label = resolveRowStatusLabel(row, offline);
            return label ? [[row.status, label] as const] : [];
        }));
        if (invalidDefinitions.length > 0) statusLabels.set('failed', t('agentInstallJob.failed'));
        return {
            status: { label: t('sessionsList.filtersStatus'), icon: 'neutral' as const, valueLabel: (value: string) => statusLabels.get(value) ?? t('common.unavailable') },
            machine: { label: t('sessionsList.filtersMachine'), icon: 'desktop' as const, valueLabel: (value: string) => value === projectionMachineId && machineLabel ? machineLabel : t('common.unavailable') },
        };
    }, [allCollection, invalidDefinitions, machineLabel, offline, projectionMachineId]);
    const columnFilter = useSettingsColumnFilter({
        column: 'agents',
        search: { value: query, set: setQuery },
        testIDPrefix: 'settings-agents-collection',
        adapter: agentColumnAdapter,
        fields: filterFields,
        facts: filterFacts,
    });
    const matchesFilter = columnFilter.matches;
    const collection = React.useMemo(() => ({ ...queriedCollection,
        onMachine: queriedCollection.onMachine.filter((row) => matchesFilter(row.key)),
        available: queriedCollection.available.filter((row) => matchesFilter(row.key)),
        waiting: queriedCollection.waiting.filter((row) => matchesFilter(row.key)),
    }), [matchesFilter, queriedCollection]);
    const visibleCustomBackends = React.useMemo(() => commandBackends.filter((backend) => matchesFilter(`definition:${backend.id}`)
        && (!normalizedQuery || (backend.title || backend.name).toLocaleLowerCase().includes(normalizedQuery))), [commandBackends, matchesFilter, normalizedQuery]);
    const visibleInvalidDefinitions = React.useMemo(() => invalidDefinitions.filter((diagnostic) => matchesFilter(`invalid:${diagnostic.path}`)
        && (!normalizedQuery || (diagnostic.displayName ?? diagnostic.path).toLocaleLowerCase().includes(normalizedQuery))),
    [invalidDefinitions, matchesFilter, normalizedQuery]);

    const openAgent = React.useCallback((entry: ResolvedAgentCatalogEntry) => {
        const href = createAgentSettingsRoute(entry) as never;
        // Beside a detail, switching agents replaces the shown detail instead of stacking history.
        if (props.variant === 'rail' && onDetailRoute) {
            const result = runGuardedNavigation(() => router.replace(href));
            if (result !== true) fireAndForget(result, { tag: 'AgentCollectionList.openAgent' });
        } else {
            router.push(href);
        }
    }, [onDetailRoute, props.variant, router]);

    const rail = props.variant === 'rail';
    const renderRow = (row: AgentCollectionRow, group: AgentCollectionGroupKey) => {
        const dimmed = row.status === 'notInstalled' || row.status === 'lastSeenNotInstalled' || row.status === 'installsOnFirstUse';
        const rowStatusLabel = resolveRowStatusLabel(row, offline);
        // The status (P8): amber only for an actionable, current sign-in; a failure in rose; an update neutral. Its word
        // leads line 2 on every width (S10 X4), so the held context after it never repeats "Needs sign-in".
        // Under "Available to install" the group already says it, so those rows stay one calm line.
        const rowStatus = resolveRowStatus(row, rowStatusLabel);
        const statusLabel = (rowStatus && row.status === 'needsSignIn') || (row.status === 'notInstalled' && group === 'available')
            || (offline && (row.status === 'ready' || row.status === 'updateAvailable'))
            ? undefined : rowStatusLabel;
        const subtitleOf = (context: string | undefined): React.ReactNode => rowStatus === null ? context : (
            <CollectionStatusLine status={rowStatus.status} label={rowStatus.label}
                description={context === rowStatus.label ? null : context}
                testID={`settings-agents-collection.trouble.${row.key}`} />
        );
        const definition = row.definition;
        const renderItem = (context: string | undefined) => {
            if (definition) {
                const selectedDefinition = customAcpRoute?.kind === 'saved' && customAcpRoute.backendId === definition.id;
                return (
                    <Item
                        rowRole="catalogRow"
                        key={row.key}
                        testID={`settings-agents-collection.definition.${definition.id}`}
                        title={row.entry.title}
                        subtitle={subtitleOf(context)}
                        icon={<HappierCollectionListMark dimmed={dimmed}><HappierBrandMark
                            brand={brandMarks?.[definition.id] ?? { displayName: row.entry.title }} pixelSize={20} externallyLabelled
                        /></HappierCollectionListMark>}
                        dimmed={dimmed}
                        selected={rail ? selectedDefinition : undefined}
                        density="compact"
                        showChevron={false}
                        pressableStyle={collectionListStyles.row}
                        onPress={() => openCustomAcpEditor(router, definition.id, rail && onDetailRoute)}
                    />
                );
            }
            return (
                <Item
                    rowRole="catalogRow"
                    key={row.key}
                    testID={`settings-agents-collection.row.${row.entry.agentId}`}
                    title={row.entry.title}
                    subtitle={subtitleOf(context)}
                    icon={(
                        <HappierCollectionListMark rowRole="catalogRow" dimmed={dimmed}>
                            <AgentCatalogIdentityIcon
                                entry={row.entry}
                                machineId={machine?.id ?? null}
                                serverId={serverId}
                                current={projectionCurrent}
                                color={theme.colors.text.secondary}
                                size={20}
                            />
                        </HappierCollectionListMark>
                    )}
                    dimmed={dimmed}
                    selected={rail ? row.entry.agentId === selectedAgentId : undefined}
                    density="compact"
                    showChevron={false}
                    // Available agents are a calm list (lab sfcols:agents): the row opens the agent, whose
                    // Machines section offers Install or the vendor's setup guide for each machine.
                    pressableStyle={collectionListStyles.row}
                    onPress={() => openAgent(row.entry)}
                />
            );
        };
        return (
            <AgentHeldInventoryContext key={row.key} scope={summaryScope} machineIds={summaryMachineIds}
                publishedByMachineId={summaryPublishedInventories} agentId={row.entry.agentId}
                definitionId={row.definition?.id} fallback={statusLabel}>
                {renderItem}
            </AgentHeldInventoryContext>
        );
    };
    const renderCustomRow = (backend: (typeof customBackends)[number]) => (
        <Item
            rowRole="catalogRow"
            key={backend.id}
            testID={`settings-agents-collection.custom.${backend.id}`}
            title={backend.title || backend.name}
            subtitle={formatAcpBackendCommand(backend.launch.kind === 'command'
                ? backend.launch.command
                : backend.launch.kind === 'archive' ? backend.launch.version : `${backend.launch.package}@${backend.launch.version}`,
            backend.launch.args)}
            icon={<HappierCollectionListMark><HappierBrandMark brand={brandMarks?.[backend.id] ?? { displayName: backend.title || backend.name }} pixelSize={20} externallyLabelled /></HappierCollectionListMark>}
            selected={rail ? customAcpRoute?.kind === 'saved' && customAcpRoute.backendId === backend.id : undefined}
            density="compact"
            showChevron={false}
            pressableStyle={collectionListStyles.row}
            onPress={() => openCustomAcpEditor(router, backend.id, rail && onDetailRoute)}
        />
    );
    const renderInvalidRow = (diagnostic: (typeof invalidDefinitions)[number]) => (
        <Item
            rowRole="catalogRow"
            key={diagnostic.path}
            testID={`settings-agents-collection.invalid.${diagnostic.path}`}
            title={diagnostic.displayName ?? diagnostic.path}
            // The typed cause leads and may take a second line; only the path may be cut (phone row rule).
            subtitle={<CollectionStatusLine status="failed" label={t('settingsAgents.collection.invalidConfiguration')}
                description={`${diagnostic.reason} · ${diagnostic.path}`} numberOfLines={2} />}
            subtitleLines={0}
            icon={<HappierCollectionListMark><HappierBrandMark brand={{ displayName: diagnostic.displayName ?? diagnostic.path }} pixelSize={20} externallyLabelled /></HappierCollectionListMark>}
            mode="info"
            density="compact"
            showChevron={false}
            pressableStyle={collectionListStyles.row}
        />
    );

    // One grouping for the rail list and the phone grid (the model owns membership); this layer names the groups.
    const groupTitle = (key: AgentCollectionGroupKey) => {
        switch (key) {
            case 'onMachine': return [t('settingsAgents.collection.onMachine', { machine: machineLabel ?? '' }),
                ...(offline ? [t('machineDetailPage.offline')] : [])].join(' · ');
            case 'available': return t('settingsAgents.collection.availableToInstall');
            case 'enabled': return t('settingsAgents.collection.enabledGroup');
            case 'more': return t('settingsAgents.collection.moreAgents');
            case 'waiting': return t('machineAgents.checkingAgents');
            case 'late': return t('settingsAgents.collection.moreAgents');
        }
    };
    const unfilteredCollectionRows = React.useMemo(() => resolveAgentCollectionGroups(allCollection, machineLabel)
        .flatMap(group => group.rows.map(row => ({ group: group.key, row }))), [allCollection, machineLabel]);
    const layoutScope = JSON.stringify([summaryScope?.accountId ?? activeAccountScope?.accountId, summaryServerId, props.catalog.projectionScope?.machineId]);
    const { primary, trailing } = useMachineAgentRowOrder(layoutScope, unfilteredCollectionRows, item => item.row.key,
        item => item.group === 'waiting' || item.row.unplaced === true);
    const visibleKeys = new Set([...collection.onMachine, ...collection.available, ...collection.waiting].map(row => row.key));
    const groups = resolveAgentCollectionGroups(collection, machineLabel).map(group => ({
        ...group,
        rows: primary.filter(item => item.group === group.key && visibleKeys.has(item.row.key)).map(item => item.row),
        title: groupTitle(group.key),
    }));
    const lateRows = trailing.filter(item => visibleKeys.has(item.row.key)).map(item => item.row);
    const firstGroupKey = groups.find((group) => group.rows.length > 0)?.key ?? null;
    const total = collection.total + commandBackends.length + invalidDefinitions.length;
    const searchable = total > SEARCH_THRESHOLD || query.length > 0;
    const noMatches = total > 0
        && collection.onMachine.length === 0
        && collection.available.length === 0
        && collection.waiting.length === 0
        && visibleCustomBackends.length === 0
        && visibleInvalidDefinitions.length === 0;
    const emptyRow = total === 0 ? (
        <Item
            title={t('settingsAgents.notAvailable')}
            subtitle={t('settingsAgents.footer')}
            mode="info"
        />
    ) : noMatches ? (
        <Item title={t('settingsAgents.collection.noMatches')} mode="info" />
    ) : null;
    const search = searchable ? {
        testID: 'settings-agents-collection.search',
        value: query,
        onChangeText: setQuery,
        placeholder: t('settingsAgents.collection.searchPlaceholder'),
        trailing: columnFilter.filterButton,
    } : null;
    // The column's rows, one list for the rail and for a phone's page.
    const rows = (
        <>
            {customAcpRoute?.kind === 'draft' ? <CustomAcpDraftRow /> : null}
            {emptyRow}
            {groups.map((group) => group.rows.length > 0 ? (
                <React.Fragment key={group.key}>
                    <CollectionListGroupLabel title={group.title} count={group.key === 'waiting' ? undefined : group.rows.length}
                        first={group.key === firstGroupKey} />
                    {group.rows.map(row => renderRow(row, group.key))}
                </React.Fragment>
            ) : null)}
            {visibleCustomBackends.length + visibleInvalidDefinitions.length > 0 ? (
                <CollectionListGroupLabel
                    title={t('settingsAgents.collection.customAgents')}
                    count={visibleCustomBackends.length + visibleInvalidDefinitions.length}
                    first={collection.onMachine.length === 0 && collection.available.length === 0}
                />
            ) : null}
            {visibleCustomBackends.map(renderCustomRow)}
            {visibleInvalidDefinitions.map(renderInvalidRow)}
            {lateRows.length > 0 ? <CollectionListGroupLabel title={groupTitle('late')} count={lateRows.length}
                first={firstGroupKey === null && visibleCustomBackends.length + visibleInvalidDefinitions.length === 0} /> : null}
            {lateRows.map(row => renderRow(row, 'late'))}
        </>
    );
    if (rail) {
        return (
            <CollectionList
                testID="settings-agents-collection.rail"
                title={t('settingsAgents.title')}
                count={total}
                headerAction={<>{total > 0 && !searchable ? columnFilter.filterButton : null}<AddAgentMenu catalog={props.catalog} /></>}
                conditions={columnFilter.tokenRow}
                search={search}
            >
                <CollectionIndexRow testID="settings-agents-collection.all"
                    selected={!onDetailRoute}
                    onPress={() => {
                        const result = runGuardedNavigation(() => router.replace('/(app)/settings/agents' as never));
                        if (result !== true) fireAndForget(result, { tag: 'AgentCollectionList.openHome' });
                    }} />
                {rows}
            </CollectionList>
        );
    }
    // Standalone, the collection is a Settings page (R6, phone-system lab p4): each group is a section whose sheet
    // holds the Agents as a grid of marks, names and states. The machine chip and "+" are the page's own controls,
    // so Add's menu never nests in the navigation overflow.
    const gridCellOf = (row: AgentCollectionRow): CardGridSheetCell => {
        const state = resolveAgentGridCellState(row, offline);
        const dimmed = row.status === 'notInstalled' || row.status === 'lastSeenNotInstalled' || row.status === 'installsOnFirstUse';
        const definition = row.definition;
        return definition ? {
            key: row.key,
            testID: `settings-agents-collection.definition.${definition.id}`,
            title: row.entry.title,
            state,
            dimmed,
            mark: <HappierBrandMark brand={brandMarks?.[definition.id] ?? { displayName: row.entry.title }}
                pixelSize={CARD_GRID_SHEET.markPx} externallyLabelled />,
            onPress: () => openCustomAcpEditor(router, definition.id, false),
        } : {
            key: row.key,
            testID: `settings-agents-collection.row.${row.entry.agentId}`,
            title: row.entry.title,
            state,
            dimmed,
            mark: <AgentCatalogIdentityIcon entry={row.entry} machineId={machine?.id ?? null} serverId={serverId}
                current={projectionCurrent} color={theme.colors.text.primary} size={CARD_GRID_SHEET.markPx} />,
            onPress: () => openAgent(row.entry),
        };
    };
    const gridSections = (
        <>
            {customAcpRoute?.kind === 'draft' ? <CustomAcpDraftRow /> : null}
            {emptyRow}
            {groups.map((group) => group.rows.length > 0 ? (
                <ItemGroup key={group.key}
                    title={machineLabel && group.key === 'available' ? t('capabilities.agentsHome.addMoreTitle') : group.title}
                    description={machineLabel && group.key === 'available'
                        ? t('capabilities.agentsHome.addMoreOnMachine', { machine: machineLabel }) : undefined}>
                    <CardGridSheet testID={`settings-agents-collection.grid.${group.key}`} cells={group.rows.map(gridCellOf)} />
                </ItemGroup>
            ) : null)}
            {visibleCustomBackends.length + visibleInvalidDefinitions.length > 0 ? (
                <ItemGroup title={t('settingsAgents.collection.customAgents')}>
                    {/* One presentation per collection: custom Agents are rows, valid and invalid alike, so a phone never sets a
                        narrow tile beside a row (COR5-OPS-STORE-1114). */}
                    {visibleCustomBackends.map(renderCustomRow)}
                    {visibleInvalidDefinitions.map(renderInvalidRow)}
                </ItemGroup>
            ) : null}
            {lateRows.length > 0 ? (
                <ItemGroup title={groupTitle('late')}>
                    <CardGridSheet testID="settings-agents-collection.grid.late" cells={lateRows.map(gridCellOf)} />
                </ItemGroup>
            ) : null}
        </>
    );
    return (
        <SettingsCollectionPage
            testID="settings-agents-collection.page"
            headerTestID="settings.agents.index.header"
            count={total}
            machineDescription={machineLabel
                ? t('capabilities.agentsHome.purposeOnMachine', { machine: machineLabel })
                : t('capabilities.agentsHome.purpose')}
            actions={(
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <MachineAdministrationTargetSelector
                        selection={props.catalog.targetSelection}
                        presentation="chip"
                        resolveCandidateAvailability={resolveAgentsMachineCandidateAvailability}
                        testIDPrefix="settings.agents.administration.target"
                    />
                    {total > 0 && !searchable ? columnFilter.filterButton : null}
                    <AddAgentMenu catalog={props.catalog} />
                </View>
            )}
        >
            <CollectionList testID="settings-agents-collection.page.list" conditions={columnFilter.tokenRow} search={search} scrollContent={gridSections} />
        </SettingsCollectionPage>
    );
});

/** The row reads only installation/version facts already held for this Home and Account. */
const AgentHeldInventoryContext = React.memo(function AgentHeldInventoryContext(props: Readonly<{
    scope: ServerAccountScope | null;
    machineIds: readonly string[];
    agentId: string;
    definitionId?: string;
    publishedByMachineId: ReadonlyMap<string, MachinePublishedMetadataV1['agentInventory']>;
    fallback?: string;
    children: (context: string | undefined) => React.ReactElement;
}>) {
    const summary = useHeldMachineAgentSummary(props);
    return props.children(resolveAgentColumnContext(summary, props.fallback ?? null) ?? undefined);
});

/** The new ACP agent being written in the detail pane, titled as it is typed. */
const CustomAcpDraftRow = React.memo(function CustomAcpDraftRow() {
    const customAcpDraftTitle = useCollectionDraftTitle();
    const title = customAcpDraftTitle.useTitle();
    return (
        <CollectionDraftRow
            rowRole="item"
            testID="settings-agents-collection.customDraft"
            titles={customAcpDraftTitle}
            placeholder={t('settingsAgents.customAcp.newTitle')}
            mark={<HappierCollectionListMark><HappierBrandMark brand={{ displayName: title || t('settingsAgents.customAcp.newTitle') }} pixelSize={20} externallyLabelled /></HappierCollectionListMark>}
        />
    );
});

/** The rail beside an agent's detail; it reads the managed machine's catalog itself. */
export const AgentCollectionRail = React.memo(function AgentCollectionRail() {
    return <AgentAdministrationCatalogBoundary><AgentCollectionRailBody /></AgentAdministrationCatalogBoundary>;
});

const AgentCollectionRailBody = React.memo(function AgentCollectionRailBody() {
    const catalog = useBoundaryAgentAdministrationCatalog();
    return <AgentCollectionList variant="rail" catalog={catalog} />;
});
