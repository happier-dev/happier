import * as React from 'react';
import { Platform, View, type TextInput } from 'react-native';
import { useOpenAppSection, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierCollectionListMark, HappierPressable, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { PageCollectionVirtualizer, useOptionalPluginUiScrollActivityTracker, type CollectionVirtualizerRequest, type PageCollectionGeometry } from '@happier-dev/plugin-ui/advanced';

import { useAuth } from '@/auth/context/AuthContext';
import { useMachineCollection, useMachineCollectionPresenceRows, useMachineFleetPresence } from '@/components/settings/machines/collection/useMachineCollection';
import { MachineHomeUnreadableRow } from '@/components/settings/machines/collection/MachineCollectionList';
import { describeMachinePresenceCounts } from '@/components/machines/MachinePresenceCounts';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { useMachineAddPaths, useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import {
    MachineWorkingCountsProvider,
    useMachineWorkingCount,
    useMachineRosterWorkingTotal,
} from '@/components/machines/work/machineWorkingCounts';
import {
    MACHINES_ADD_ROUTE,
    buildMachineAddHref,
    machineCollectionHref,
    machineCollectionRowKey,
    machinesIndexHref,
    matchesMachineCollectionQuery,
    normalizeMachineCollectionQuery,
    type MachineCollectionRow,
    type MachineCollectionSection,
} from '@/components/settings/machines/collection/machineCollectionModel';
import { useMachinePoolAddOption } from '@/components/settings/machines/collection/useMachineAddOptions';
import { useMachinesSettingsViewModel } from '@/components/settings/machines/machinesSettingsViewModel';
import { MachinePoolsSection } from '@/components/settings/machines/sections/MachinePoolsSection';
import { MachineSummaryCustomizePanel } from '@/components/machines/summary/MachineSummaryCustomizePanel';
import { MachineReportingColumnCaptions, MachineSummaryStrip } from '@/components/machines/summary/MachineSummaryStrip';
import type { MachineSummaryMetric } from '@/components/machines/summary/machineSummaryStripModel';
import { MachineSummaryFreshnessLine } from '@/components/machines/summary/MachineSummaryFreshnessLine';
import { useMachineSummarySettingValue } from '@/components/machines/summary/useMachineSummarySetting';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { MachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { readNearViewportBuildWindow } from '@/components/widgets/nearViewport';
import { useMachineResourceRefreshing, useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { SelectionListSearchHeader } from '@/components/ui/selectionList/SelectionListSearchHeader';
import { compileEntityListFilterV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import { machineColumnAdapter, machineColumnFacts } from '@/components/settings/machines/collection/machineColumnAdapter';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import { useCollectionConditionHeader } from '@/components/ui/lists/collection/useCollectionConditionHeader';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { formatLastSeen } from '@/utils/sessions/sessionUtils';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { HappierSurfaceStateFit } from '@happier-dev/plugin-ui/presentation';
import { useThisComputerServiceSummary } from '@/components/settings/machines/localControl/useThisComputerServiceSummary';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { CollectionListGroupLabel, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import type { MachineResourceKey } from '@/sync/domains/machines/resources/machineRpc';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { describeFleetTitle, describeMissingMachineReadings } from '@/components/machines/summary/machineResourceSentences';

import { machineHeaderOriginKey, setMachineHeaderOrigin } from '@/components/machines/page/machineHeaderOrigin';
import { measureInWindow } from '@/components/ui/popover/measure';
import { unionWindowFlightRects } from '@/components/ui/motion/rectFlight';

import { useMachineAttention } from '@/sync/domains/machines/resources/useMachineAttention';
import { useMachineAttentionRowReader } from '@/components/machines/attention/useMachineAttentionRow';
import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';

import { MachineNeedsYouRosterRow, MachinesSinceYouLastLooked, selectLatestGuardAction } from './MachinesPopoverAttention';
import { RAIL_POPOVER_HEAD_TRAILING_INSET_PX, RailPopoverRoster, RailPopoverRosterList, RailPopoverRosterRule } from './RailPopoverRoster';
import type { SidebarFooterPopoverContentProps } from './SidebarFooterPopoverButton';

/**
 * The rail's Machines popover (lab `rm` P / PS): every machine the Homes the app shows hold, in the
 * one machine collection model the list column uses (the same groups and titles, then pools), each
 * row with what it is doing now. Rows and "All machines" open the one Machines page through the rail
 * door; the rows beneath add a machine or a pool. Mounted only while the popover is open; the
 * working counts are projected per machine inside it, so one machine's session update re-renders
 * only that machine's row.
 */
export function SidebarMachinesPopoverContent(props: SidebarFooterPopoverContentProps & Readonly<{
    /** When this device last opened the popover (before this opening recorded itself): "Since you last looked". */
    guardSeenAt?: number;
}>) {
    return (
        <MachineWorkingCountsProvider>
            <MachinesPopoverBody close={props.close} maxHeight={props.maxHeight} guardSeenAt={props.guardSeenAt ?? 0} />
        </MachineWorkingCountsProvider>
    );
}

const EMPTY_MACHINE_FILTER: SettingsCollectionFilter = Object.freeze({});
// This short roster offers only the approved facts; the Machine column owns their registry.
const POPOVER_FILTER_REGISTRY = machineColumnAdapter.registry.filter(field => field.id === 'kind' || field.id === 'status');

const MachinesPopoverBody = React.memo(function MachinesPopoverBody(props: SidebarFooterPopoverContentProps & Readonly<{ guardSeenAt: number }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const openSection = useOpenAppSection();
    const auth = useAuth();
    const model = useMachinesSettingsViewModel();
    const addPool = useMachinePoolAddOption(model.visibleMachineGroups);
    const thisComputerMachineId = useThisComputerMachineId();
    const nowMs = Date.now();
    const collection = useMachineCollection({
        groups: model.visibleMachineGroups,
        groupedByHome: model.showMachinesGroupedByServer,
        managedByServerId: model.managedByServerId,
        managedFirstAnswerPendingServerIds: model.managedInventory?.firstAnswerPendingServerIds,
    });
    // What each machine publishes (plan 20): the sentence title, Needs you first, then everything else.
    const attention = useMachineAttention(model.visibleMachineGroups);
    const { rankedKeys, rankedMembership, lookKeys, entriesByKey } = attention;
    const language = usePreferredLanguage();
    const lookCount = lookKeys.length;
    const lookSubject = lookCount === 1 ? entriesByKey.get(lookKeys[0]!) : undefined;
    const fleetSentence = React.useMemo(() => describeFleetTitle({
        lookCount, lookSubject, reportingCount: attention.reportingCount,
    }) ?? t('settings.machines'), [attention.reportingCount, language, lookCount, lookSubject]);
    const machineCount = collection.machineCount;
    const summarySetting = useMachineSummarySettingValue();
    // Values are live only while the popover is open: one batched demand for the online machines it lists.
    const presenceRows = React.useMemo(() => collection.sections.filter(section => !section.archived || machineCount === 0).flatMap(section => section.rows), [collection.sections, machineCount]);
    // Where each machine stands now: online ones list in their groups, offline ones fold into one pinned row. A
    // created machine keeps its own row (creating, asleep, its recovery), and an unknown presence is not "offline".
    const livePresenceRows = useMachineCollectionPresenceRows(presenceRows, true);
    const offlineRows = React.useMemo(() => livePresenceRows
        .filter(row => row.kind === 'machine' && !row.online && row.status === 'offline')
        .sort((left, right) => (lastSeenAt(right) ?? 0) - (lastSeenAt(left) ?? 0)), [livePresenceRows]);
    const offlineKeys = React.useMemo(() => new Set(offlineRows.map(machineCollectionRowKey)), [offlineRows]);
    const [query, setQuery] = React.useState<string | null>(null);
    const [foldOpen, setFoldOpen] = React.useState(false);
    const toggleFold = React.useCallback(() => setFoldOpen(value => !value), []);
    const [foldQuery, setFoldQuery] = React.useState('');
    const [filters, setFilters] = React.useState(EMPTY_MACHINE_FILTER);
    const searching = query !== null;
    const ordinaryExclusions = searching ? null : rankedMembership;
    const readHeldFacts = React.useCallback(() => livePresenceRows.map(machineColumnFacts), [livePresenceRows]);
    const filterBindings = React.useMemo(() => ({ fields: {
        kind: { label: t('storeInstalled.groupKind'), icon: 'grid' as const,
            valueOptions: [...new Set(searching ? livePresenceRows.map(row => row.kind) : [])].map(value => ({ value,
                label: value === 'managed' ? t('machines.destinations.created') : t('settings.machines') })) },
        status: { label: t('storeInstalled.status'), icon: 'pulse' as const,
            valueOptions: [...new Set(searching ? livePresenceRows.flatMap(row => row.status === 'unknown' ? [] : [row.status]) : [])]
                .map(value => ({ value, label: value === 'online' ? t('systemStatus.machine.online') : t('systemStatus.machine.offline') })) },
    } }), [livePresenceRows, searching]);
    const filter = useCollectionConditionHeader({ testIDPrefix: 'sidebar-machines', registry: POPOVER_FILTER_REGISTRY,
        bindings: filterBindings, filters, setFilters, baseFilter: EMPTY_MACHINE_FILTER, readHeldFacts });
    const matchesConditions = React.useMemo(() => compileEntityListFilterV1(POPOVER_FILTER_REGISTRY, filters), [filters]);
    const currentRows = React.useMemo(() => new Map(livePresenceRows.map(row => [machineCollectionRowKey(row), row])), [livePresenceRows]);
    const normalizedQuery = (query ?? '').trim();
    const needle = normalizeMachineCollectionQuery(query);
    const matches = React.useCallback((row: MachineCollectionRow) => {
        if (filter.activeCount > 0 && matchesConditions(machineColumnFacts(currentRows.get(machineCollectionRowKey(row)) ?? row)) !== 'match') return false;
        return matchesMachineCollectionQuery(needle, row.title, row.host);
    }, [currentRows, filter.activeCount, matchesConditions, needle]);
    // When the last Machine retires, keep its recovery row within reach. Needs you rows appear only once.
    const sections = React.useMemo(() => collection.sections.filter(section => !section.archived || machineCount === 0).map(section => ({
        ...section,
        rows: section.rows.map(row => currentRows.get(machineCollectionRowKey(row)) ?? row).filter(row => (searching && filter.activeCount > 0 || !offlineKeys.has(machineCollectionRowKey(row)))
            && (ordinaryExclusions === null || row.kind !== 'machine' || !ordinaryExclusions.has(JSON.stringify([row.serverId, row.machineId])))),
    })), [collection.sections, currentRows, filter.activeCount, machineCount, offlineKeys, ordinaryExclusions, searching]);
    const shownSections = React.useMemo(() => sections
        .map(section => searching ? { ...section, rows: section.rows.filter(matches),
            ...(filter.activeCount > 0 && !section.title ? { title: t('settings.machines') } : {}) } : section)
        .filter(section => section.rows.length > 0), [filter.activeCount, matches, searching, sections]);
    // While searching, each section counts its matches against its own rows ("Your machines 2 of 2").
    const sectionTotals = React.useMemo(() => new Map(sections.map(section => [section.key, section.rows.length])), [sections]);
    const offlineMatches = React.useMemo(() => searching && normalizedQuery && filter.activeCount === 0 ? offlineRows.filter(matches).length : 0,
        [filter.activeCount, matches, normalizedQuery, offlineRows, searching]);
    const latestGuardAction = React.useMemo(() => searching ? null : selectLatestGuardAction(attention.guardEntries, props.guardSeenAt),
        [attention.guardEntries, props.guardSeenAt, searching]);
    const demandKeys = React.useMemo(() => presenceRows
        .filter(row => row.kind === 'machine')
        .map(row => ({ serverId: row.serverId, machineId: row.kind === 'machine' ? row.machineId : '' })), [presenceRows]);
    const [customizing, setCustomizing] = React.useState(false);

    const latest = React.useRef(props.close);
    latest.current = props.close;
    const open = React.useCallback((href: string) => {
        latest.current();
        openSection(href);
    }, [openSection]);
    const openRow = React.useCallback((row: MachineCollectionRow, identity?: readonly unknown[]) => {
        // The row's mark + name rectangle travels to the machine page's header's mark + name (MPG-32): measured in
        // window coordinates on press, handed over once.
        const nodes = (identity ?? []).filter(Boolean);
        const machineId = row.kind === 'machine' ? row.machineId : row.enrolledMachineId;
        if (nodes.length === 0 || !machineId) {
            open(machineCollectionHref(row, 'rail'));
            return;
        }
        fireAndForget(Promise.all(nodes.map(node => measureInWindow(node))).then(rects => {
            const origin = unionWindowFlightRects(rects);
            latest.current();
            openSection(machineCollectionHref(row, 'rail'), false, () => {
                setMachineHeaderOrigin(machineHeaderOriginKey({ serverId: row.serverId, machineId }), origin);
            });
        }), { tag: 'SidebarMachines.openMachine' });
    }, [open, openSection]);
    const signIn = React.useCallback((serverId: string) => {
        latest.current();
        fireAndForget((async () => {
            // The signed-out Home becomes the active one, whose own sign-in the app then shows.
            const result = await setActiveServerAndSwitch({
                serverId,
                scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                refreshAuth: auth.refreshFromActiveServer,
            });
            if (result !== 'blocked') router.replace('/' as never);
        })(), { tag: 'SidebarMachines.signIn' });
    }, [auth.refreshFromActiveServer, router]);

    const signedOutGroups = model.visibleMachineGroups.filter(group => group.status === 'signedOut');
    const unreadableGroups = model.visibleMachineGroups.filter(group => group.status === 'error');
    const loading = collection.firstAnswerPending;
    const empty = !loading && collection.count === 0 && signedOutGroups.length === 0 && unreadableGroups.length === 0;
    const iconColor = theme.colors.text.secondary;

    if (empty) {
        return (
            <View testID="sidebar-machines-popover-content" style={[styles.invitation, { maxHeight: props.maxHeight }]}>
                {/* The popover shrink-wraps the state: no pane lift below it. */}
                <HappierSurfaceStateFit.Provider value="content">
                <MachinesPopoverEmpty
                    addThisComputer={() => open(buildMachineAddHref({ path: 'thisComputer' }))}
                    addMachine={() => open(MACHINES_ADD_ROUTE)}
                />
                </HappierSurfaceStateFit.Provider>
                <RailPopoverRosterList testID="sidebar-machines-empty-pools" initialViewportHeight={props.maxHeight}>
                    <MachinePoolsSection groups={model.visibleMachineGroups} variant="rail" onOpen={open} />
                </RailPopoverRosterList>
            </View>
        );
    }

    const closeSearch = () => { setQuery(null); setFilters(EMPTY_MACHINE_FILTER); };
    const showOfflineMatches = () => { setQuery(null); setFoldOpen(true); setFoldQuery(normalizedQuery); };
    const showGuard = latestGuardAction !== null;
    const hasRosterRows = (!searching && rankedKeys.length > 0) || shownSections.length > 0;
    // A Home with no readable roster has its own recovery action in the same scroller.
    const signedOutSections = searching ? []
        : signedOutGroups.filter(group => !sections.some(section => section.serverId === group.serverId && section.rows.length > 0));
    return (
        <RailPopoverRoster
            testID="sidebar-machines-popover-content"
            maxHeight={props.maxHeight}
            accessibilityLabel={fleetSentence}
            holdHeight={searching}
            head={searching ? (
                <View>
                    <MachinesPopoverSearch value={query ?? ''} onChangeText={setQuery} onClose={closeSearch}
                        filterButton={filter.filterButton} />
                    {filter.tokenRow ? <View style={styles.tokenRow}>{filter.tokenRow}</View> : null}
                </View>
            ) : undefined}
            summary={(
                <>
                    {/* A summary that stopped answering says how old it is, with Retry, where the counts stand. */}
                    <PopoverPresence rows={livePresenceRows} rosterSections={collection.sections} groups={model.visibleMachineGroups}
                        managedByServerId={model.managedByServerId} managedFirstAnswerPendingServerIds={model.managedInventory?.firstAnswerPendingServerIds}
                        showsMetrics={summarySetting.metrics.length > 0} />
                    <PopoverRefreshIndicator keys={demandKeys} />
                    {machineCount > 1 ? (
                        <IconButton
                            testID="sidebar-machines-search"
                            iconName="magnifying-glass"
                            variant="plain"
                            accessibilityLabel={t('allMachines.searchMachines')}
                            tooltip={t('allMachines.searchMachines')}
                            onPress={() => setQuery('')}
                        />
                    ) : null}
                    {/* With one machine there is nothing to summarise: its row is the summary. */}
                    {machineCount > 1 ? (
                        <IconButton
                            testID="sidebar-machines-all"
                            iconName="squares-four"
                            variant="plain"
                            accessibilityRole="link"
                            accessibilityLabel={t('allMachines.rowTitle')}
                            tooltip={t('allMachines.rowTitle')}
                            onPress={() => open(machinesIndexHref('rail'))}
                        />
                    ) : null}
                    <PageHeaderMenu
                        testID="sidebar-machines-menu"
                        actions={[
                            { id: 'customize', testID: 'sidebar-machines-menu-customize', title: t('machineSummary.customize'),
                                onSelect: () => setCustomizing(true) } satisfies PageHeaderMenuAction,
                            { id: 'appearance', testID: 'sidebar-machines-menu-appearance', title: t('machineSummary.appearanceSettings'),
                                onSelect: () => open(SETTINGS_ROUTES.appearance) } satisfies PageHeaderMenuAction,
                        ]}
                    />
                </>
            )}
            pinned={!searching && offlineRows.length > 0 ? (
                <>
                    <RailPopoverRosterRule afterRows />
                    <MachinesOfflineFold
                        rows={offlineRows}
                        open={foldOpen}
                        onToggle={toggleFold}
                        query={foldQuery}
                        onChangeQuery={setFoldQuery}
                        nowMs={nowMs}
                        onOpenRow={openRow}
                        onOpenAll={() => open(machinesIndexHref('rail'))}
                    />
                </>
            ) : null}
            actions={[
                {
                    id: 'add-machine',
                    testID: 'sidebar-machines-add-machine',
                    label: t('settings.addMachine'),
                    icon: <Icon name="plus" size={16} color={iconColor} />,
                    onPress: () => open(MACHINES_ADD_ROUTE),
                },
                addPool ? {
                    id: 'add-pool',
                    testID: 'sidebar-machines-add-pool',
                    label: addPool.title,
                    icon: <Icon name="plus" size={16} color={iconColor} />,
                    onPress: () => open(addPool.href),
                } : null,
            ]}
        >
            {/* The panel opens between the header and the list, so the rows beneath are its live preview. */}
            {customizing ? <MachineSummaryCustomizePanel onDone={() => setCustomizing(false)} /> : null}
            {/* The list scrolls inside a fixed frame: the head, the offline fold and the add rows never move. */}
            <RailPopoverRosterList testID="sidebar-machines-list" initialViewportHeight={props.maxHeight}>
                {loading ? (
                    <Item testID="sidebar-machines-loading" title={t('common.loading')} density="compact" mode="info"
                        showChevron={false} pressableStyle={collectionListStyles.row} />
                ) : null}
                {latestGuardAction ? <MachinesSinceYouLastLooked latest={latestGuardAction} /> : null}
                <MachinesRosterRows rankedKeys={rankedKeys} rankedMembership={rankedMembership} entriesByKey={entriesByKey} searching={searching}
                    sections={shownSections} sectionTotals={sectionTotals} showGuard={showGuard}
                    style={summarySetting.style} metrics={summarySetting.metrics} thisComputerId={thisComputerMachineId} onOpen={open} onOpenRow={openRow} />
                {signedOutSections.map((group, index) => (
                    <React.Fragment key={group.serverId}>
                        {showGuard || hasRosterRows || index > 0 ? <RailPopoverRosterRule beforeGroupLabel afterRows /> : null}
                        {model.showMachinesGroupedByServer ? <CollectionListGroupLabel title={group.serverName} /> : null}
                        <SignedOutHomeLine serverId={group.serverId} home={group.serverName} onSignIn={signIn} />
                    </React.Fragment>
                ))}
                {unreadableGroups.map(group => <MachineHomeUnreadableRow key={group.serverId} group={group} compact canRetry />)}
                {searching && normalizedQuery && offlineMatches > 0 ? (
                    <MachinesOfflineMatchesLine count={offlineMatches} query={normalizedQuery} onPress={showOfflineMatches} />
                ) : null}
                {searching && normalizedQuery && shownSections.length === 0 && offlineMatches === 0 ? (
                    <Text testID="sidebar-machines-search-empty" style={styles.searchEmpty}>{t('allMachines.searchNoMatch', { query: normalizedQuery })}</Text>
                ) : null}
                {searching ? null : (
                    <MachinePoolsSection groups={model.visibleMachineGroups} variant="rail"
                        leading={showGuard || hasRosterRows || signedOutSections.length > 0 || unreadableGroups.length > 0
                            ? <RailPopoverRosterRule beforeGroupLabel afterRows /> : null}
                        onOpen={href => open(href)} />
                )}
            </RailPopoverRosterList>
        </RailPopoverRoster>
    );
});

/** When a machine was last seen, from the presence owner's source; `null` when it never reported. */
function lastSeenAt(row: MachineCollectionRow): number | null {
    return row.lastSeenAt ?? null;
}

/** "20 working": the roster's working sessions, read in a leaf so the list does not re-render. */
const WorkingTotal = React.memo(function WorkingTotal({ sections }: Readonly<{ sections: readonly MachineCollectionSection[] }>) {
    const total = useMachineRosterWorkingTotal(sections);
    if (total === 0) return null;
    return (
        <>
            <Text style={styles.countsSeparator}>·</Text>
            <Text testID="sidebar-machines-working" style={styles.countsText} numberOfLines={1}>{t('machineDetailPage.work.working', { count: total })}</Text>
        </>
    );
});

type RosterHeading = Readonly<{ title: string; count: string | number; rule: boolean; readingTargets?: readonly MachineResourceKey[] }>;
type RosterCell = Readonly<{ key: string; heading?: RosterHeading }> & (
    Readonly<{ kind: 'attention'; last: boolean }> | Readonly<{ kind: 'machine'; row: MachineCollectionRow }>
);

const rosterGeometry: PageCollectionGeometry = {
    width: null, headerHeight: 0, defaultRowHeight: PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
    rowHeight: () => PAGE_ROW_TOUCH_MIN_HEIGHT_PX, rowTabOrder: true,
};
const readRosterKey = (cell: RosterCell) => cell.key;
const ignoreRosterHandle = () => {};
const NO_RANKED_KEYS: readonly string[] = [];

function readPopoverRowMachineId(row: MachineCollectionRow): string {
    return row.kind === 'machine' ? row.machineId : row.enrolledMachineId ?? '';
}

/** Heading and first row share a cell so the Tab bridge sees one logical sequence of controls. */
const MachinesRosterRows = React.memo(function MachinesRosterRows(props: Readonly<{
    rankedKeys: readonly string[];
    rankedMembership: ReadonlySet<string>;
    entriesByKey: ReadonlyMap<string, MachineAttentionEntry>;
    searching: boolean;
    sections: readonly MachineCollectionSection[];
    sectionTotals: ReadonlyMap<string, number>;
    showGuard: boolean;
    style: ReturnType<typeof useMachineSummarySettingValue>['style'];
    metrics: readonly MachineSummaryMetric[];
    thisComputerId: string | null;
    onOpen: (href: string, tag: string) => void;
    onOpenRow: (row: MachineCollectionRow, identity?: readonly unknown[]) => void;
}>) {
    const { rankedKeys, rankedMembership, searching, sections, sectionTotals, showGuard, style, metrics, thisComputerId, onOpen, onOpenRow } = props;
    const tracker = useOptionalPluginUiScrollActivityTracker();
    // Keep the roster's build-ahead range on the shared window. Row meters still read the scroller's visible range.
    const buildTracker = React.useMemo(() => tracker && {
        ...tracker, getWindow: () => readNearViewportBuildWindow(tracker, true),
    }, [tracker]);
    const active = useLayoutPresentationActive();
    const reader = useMachineAttentionRowReader(props.entriesByKey);
    const language = usePreferredLanguage();
    const [disclosure, setDisclosure] = React.useState(() => ({
        membership: rankedMembership, expanded: new Set(rankedKeys.slice(0, 1)),
    }));
    if (disclosure.membership !== rankedMembership) {
        const expanded = new Set([...disclosure.expanded].filter(key => rankedMembership.has(key)));
        const first = rankedKeys[0];
        if (first !== undefined && !disclosure.membership.has(first)) expanded.add(first);
        setDisclosure({ membership: rankedMembership, expanded });
    }
    const toggle = React.useCallback((key: string) => setDisclosure(current => {
        const expanded = new Set(current.expanded);
        if (!expanded.delete(key)) expanded.add(key);
        return { membership: current.membership, expanded };
    }), []);
    const shownRankedKeys = searching ? NO_RANKED_KEYS : rankedKeys;
    const attentionCells = React.useMemo((): readonly RosterCell[] => {
        void language;
        return shownRankedKeys.map((key, index) => ({
            key, kind: 'attention', last: index === shownRankedKeys.length - 1,
            heading: index === 0 ? { title: t('machineAttention.groups.needsYou'), count: shownRankedKeys.length, rule: showGuard } : undefined,
        }));
    }, [language, showGuard, shownRankedKeys]);
    const precedesOrdinary = showGuard || shownRankedKeys.length > 0;
    const ordinaryCells = React.useMemo((): readonly RosterCell[] => {
        void language;
        return sections.flatMap((section, sectionIndex) => {
            const heading: RosterHeading = {
                title: section.archived ? t('managedCleanup.archiveTitle') : section.title ?? t('settingsOverview.machineOnline'),
                count: searching ? t('allMachines.matchCount', { count: section.rows.length, total: sectionTotals.get(section.key) ?? section.rows.length }) : section.rows.length,
                rule: precedesOrdinary || sectionIndex > 0,
                readingTargets: section.rows.flatMap(row => {
                    const machineId = readPopoverRowMachineId(row);
                    return row.online && machineId ? [{ serverId: row.serverId, machineId }] : [];
                }),
            };
            return section.rows.map((row, index) => ({
                key: machineCollectionRowKey(row), kind: 'machine', row, heading: index === 0 ? heading : undefined,
            }));
        });
    }, [language, precedesOrdinary, searching, sections, sectionTotals]);
    const cells = React.useMemo(() => attentionCells.length > 0 ? [...attentionCells, ...ordinaryCells] : ordinaryCells,
        [attentionCells, ordinaryCells]);
    const request = React.useMemo<CollectionVirtualizerRequest<RosterCell>>(() => ({
        kind: 'flat', role: 'group', items: cells, keyForItem: readRosterKey, onHandle: ignoreRosterHandle,
        testID: 'sidebar-machines-list.rows',
        renderItem: (cell, _index, _section, rowPresented = true) => <>
            {cell.heading ? <>
                {cell.heading.rule ? <RailPopoverRosterRule beforeGroupLabel afterRows /> : null}
                <CollectionListGroupLabel first title={cell.heading.title} count={cell.heading.count}
                    trailing={metrics.length > 0 && cell.heading.readingTargets?.length
                        ? <MachineReportingColumnCaptions machines={cell.heading.readingTargets} metrics={metrics} /> : undefined} />
            </> : null}
            {cell.kind === 'attention'
                ? <MachineNeedsYouRosterRow rowKey={cell.key} reader={reader} first={cell.heading !== undefined}
                    last={cell.last} expanded={disclosure.expanded.has(cell.key)} presented={rowPresented} toggle={toggle} onOpen={onOpen} />
                : <MachinesPopoverRow row={cell.row} thisComputer={cell.row.kind === 'machine' && cell.row.machineId === thisComputerId}
                    presented={rowPresented} style={style} metrics={metrics} onOpen={onOpenRow} />}
            </>,
    }), [cells, disclosure.expanded, style, metrics, onOpen, onOpenRow, reader, thisComputerId, toggle]);
    return buildTracker && cells.length > 0
        ? <PageCollectionVirtualizer request={request} geometry={rosterGeometry} tracker={buildTracker} tabStopKey={null} active={active} />
        : null;
});

/** The head's counts: "● 4 of 7 online · 49 working" on one line, or how old the summary is, with Retry, when it stopped answering. */
function PopoverPresence(props: Readonly<{ rows: readonly MachineCollectionRow[]; rosterSections: readonly MachineCollectionSection[]; groups: Parameters<typeof useMachineFleetPresence>[0];
    managedByServerId: Parameters<typeof useMachineFleetPresence>[1]; managedFirstAnswerPendingServerIds?: ReadonlySet<string>; showsMetrics: boolean }>) {
    const { theme } = useUnistyles();
    const { rows, showsMetrics } = props;
    const counts = useMachineFleetPresence(props.groups, props.managedByServerId, props.managedFirstAnswerPendingServerIds);
    const machineKeys = React.useMemo(() => showsMetrics ? rows.flatMap(row => row.online && row.kind === 'machine'
        ? [{ serverId: row.serverId, machineId: row.machineId }] : []) : [], [rows, showsMetrics]);
    const total = counts.online + counts.offline;
    const online = total > counts.online
        ? t('allMachines.onlineOfTotal', { online: counts.online, total })
        : t('settingsOverview.machinesOnlineCount', { count: counts.online });
    return (
        <View style={styles.counts}>
            <MachineSummaryFreshnessLine machineKeys={machineKeys} fallback={(
                <View testID="sidebar-machines-presence" style={styles.countsLine} accessible
                    accessibilityLabel={describeMachinePresenceCounts(counts)}>
                    {counts.online > 0 ? <StatusDot color={theme.colors.state.success.foreground} /> : null}
                    <Text style={styles.countsText} numberOfLines={1}>{online}</Text>
                    <WorkingTotal sections={props.rosterSections} />
                </View>
            )} />
        </View>
    );
}

/**
 * One online machine (round 3): its mark, its name with a quiet second line (This computer, what it is doing), and
 * CPU, Memory and Disk in aligned columns, each a used figure over a short meter. A machine that does not report says
 * why across the columns.
 */
const MachinesPopoverRow = React.memo(function MachinesPopoverRow(props: Readonly<{
    row: MachineCollectionRow;
    style: ReturnType<typeof useMachineSummarySettingValue>['style'];
    metrics: readonly MachineSummaryMetric[];
    thisComputer: boolean;
    presented: boolean;
    onOpen: (row: MachineCollectionRow, identity?: readonly unknown[]) => void;
}>) {
    const { theme } = useUnistyles();
    const { onOpen } = props;
    const row = props.row;
    const machineId = readPopoverRowMachineId(row);
    const showsWorking = row.reason == null && row.online;
    const working = useMachineWorkingCount({ serverId: row.serverId, machineId }, props.presented && showsWorking && Boolean(machineId));
    const onlineWord = t('settingsOverview.machineOnline');
    const tag = props.thisComputer
        ? t('settingsMachines.thisComputerTitle')
        : row.online && row.presence !== onlineWord ? row.presence : null;
    const work = row.reason ?? (showsWorking ? (working > 0 ? t('machineDetailPage.work.working', { count: working }) : t('machineDetailPage.work.none')) : row.presence);
    const line = [tag, work].filter(Boolean).join(' · ');
    const id = row.kind === 'managed' ? row.managedId : row.machineId;
    // The mark and the name are where the page header's mark and name travel from (MPG-32): measured on press.
    const markRef = React.useRef<View>(null);
    const nameRef = React.useRef<React.ComponentRef<typeof Text>>(null);
    const onPress = React.useCallback(() => onOpen(row, [markRef.current, nameRef.current]), [onOpen, row]);
    const availability = useMachineResourceSummary({ serverId: row.serverId, machineId });
    const quietWord = describeMissingMachineReadings(availability);
    const columns = row.online && props.metrics.length > 0 ? (
        quietWord !== null ? (
            <Text style={styles.why} numberOfLines={1}>{quietWord}</Text>
        ) : (
            <MachineSummaryStrip testID={`sidebar-machines-row.${row.serverId}.${id}.summary`}
                availability={availability} style={props.style} metrics={props.metrics} layout="columns" />
        )
    ) : null;
    return (
        <Item
            rowRole="item"
            testID={`sidebar-machines-row.${row.serverId}.${id}`}
            title={row.titleParts.name}
            titleQualifier={row.titleParts.hint && `· ${row.titleParts.hint}`}
            titleQualifierWhole
            titleRef={nameRef}
            // A roster row keeps the name on its one line, as the list column does.
            titleLines={1}
            subtitle={<Text style={styles.rowLine} numberOfLines={1}>{line}</Text>}
            titleMeta={columns ?? undefined}
            accessibilityLabel={[row.title, tag, work].filter(Boolean).join(', ')}
            icon={(
                <MachineResourceLiveDemand machineKeys={[{ serverId: row.serverId, machineId }]} detail="summary"
                    enabled={row.kind === 'machine' && row.online && props.metrics.length > 0} viewportRef={markRef}>
                {measure => <View ref={markRef} collapsable={false} onLayout={measure}>
                    <HappierCollectionListMark>
                        <Icon name={resolveMachineKindGlyph({ isThisComputer: props.thisComputer, platform: row.platform })} size={20} color={theme.colors.text.secondary} />
                    </HappierCollectionListMark>
                </View>}
                </MachineResourceLiveDemand>
            )}
            density="compact"
            showChevron={false}
            pressableStyle={collectionListStyles.row}
            onPress={onPress}
        />
    );
});

/** How many offline machines the folded rows of the opened fold show before "N more · See all in All machines". */
const OFFLINE_FOLD_WINDOW = 7;

/**
 * Every machine that is not online, as one row pinned under the list (round 3 a1, a3): "522 offline" and when they
 * were last seen. Opened (a4), it is a window with type-to-find over the newest few; the rest live in All machines.
 */
const MachinesOfflineFold = React.memo(function MachinesOfflineFold(props: Readonly<{
    rows: readonly MachineCollectionRow[];
    open: boolean;
    onToggle: () => void;
    query: string;
    onChangeQuery: (query: string) => void;
    nowMs: number;
    onOpenRow: (row: MachineCollectionRow) => void;
    onOpenAll: () => void;
}>) {
    const { theme } = useUnistyles();
    const { rows } = props;
    const needle = props.open ? normalizeMachineCollectionQuery(props.query) : '';
    const found = React.useMemo(() => {
        if (!props.open) return [];
        return needle ? rows.filter(row => matchesMachineCollectionQuery(needle, row.title, row.host)) : rows;
    }, [needle, props.open, rows]);
    const shown = found.slice(0, OFFLINE_FOLD_WINDOW);
    const newest = lastSeenAt(rows[0]!);
    const oldest = lastSeenAt(rows[rows.length - 1]!);
    const range = newest === null ? null : oldest === null || formatLastSeen(oldest, false, props.nowMs) === formatLastSeen(newest, false, props.nowMs)
        ? formatLastSeen(newest, false, props.nowMs)
        : t('allMachines.lastSeenRange', { from: formatLastSeen(oldest, false, props.nowMs), to: formatLastSeen(newest, false, props.nowMs) });
    const subtitle = props.open ? t('allMachines.offlineFoldOpen')
        : rows.length <= 3 ? [rows.map(row => row.title).join(', '), range ? t('allMachines.lastSeen', { when: range }) : null].filter(Boolean).join(' · ')
            : range ? t('allMachines.offlineFoldMany', { range }) : t('allMachines.offlineFoldFind');
    return (
        <View testID="sidebar-machines-offline">
            <HappierPressable
                testID="sidebar-machines-offline.toggle"
                accessibilityRole="button"
                expanded={props.open}
                accessibilityLabel={`${t('allMachines.offlineCount', { count: rows.length })}, ${subtitle}`}
                onPress={props.onToggle}
                style={(state) => [styles.fold, state.hovered ? { backgroundColor: theme.colors.surface.hover } : null]}
            >
                <View style={styles.foldMark}><Icon name={props.open ? 'caret-down' : 'caret-right'} size={ICON_SIZE.sm} color={theme.colors.text.tertiary} /></View>
                <View style={styles.foldText}>
                    <Text style={styles.foldTitle} numberOfLines={1}>{t('allMachines.offlineCount', { count: rows.length })}</Text>
                    <Text style={styles.foldLine} numberOfLines={1}>{subtitle}</Text>
                </View>
                <Text style={styles.foldShow}>{props.open ? t('allMachines.hideOffline') : t('allMachines.showOffline')}</Text>
            </HappierPressable>
            {props.open ? (
                <View testID="sidebar-machines-offline.window">
                    {rows.length > OFFLINE_FOLD_WINDOW ? (
                        <View style={styles.foldSearch}>
                            <CompactSearchField testID="sidebar-machines-offline.search" value={props.query}
                                onChangeText={props.onChangeQuery} placeholder={t('allMachines.findOffline')} />
                        </View>
                    ) : null}
                    {shown.map(row => {
                        const at = lastSeenAt(row);
                        return (
                            <Item
                                key={machineCollectionRowKey(row)}
                                rowRole="item"
                                testID={`sidebar-machines-offline.row.${machineCollectionRowKey(row)}`}
                                accessibilityRole="link"
                                webRole="link"
                                accessibilityLabel={row.title}
                                onPress={() => props.onOpenRow(row)}
                                title={row.titleParts.name}
                                titleQualifier={row.titleParts.hint && `· ${row.titleParts.hint}`}
                                titleQualifierWhole
                                titleStyle={styles.offlineName}
                                titleLines={1}
                                leftElement={<Icon name={resolveMachineKindGlyph({ isThisComputer: false, platform: row.platform })} size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />}
                                iconBoxSize={HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox}
                                rightElement={at !== null ? (
                                    <Text style={styles.offlineWhen} numberOfLines={1}>{formatLastSeen(at, false, props.nowMs)}</Text>
                                ) : undefined}
                                rightElementPassive
                                density="compact"
                                showDivider={false}
                                showChevron={false}
                                style={styles.offlineRow}
                            />
                        );
                    })}
                    {found.length > shown.length ? (
                        <Text style={styles.offlineMore}>
                            {t('allMachines.moreOffline', { count: found.length - shown.length })}
                            {' · '}
                            <Text testID="sidebar-machines-offline.all" accessibilityRole="link" style={styles.offlineMoreLink} onPress={props.onOpenAll}>
                                {t('allMachines.seeAllInAllMachines')}
                            </Text>
                        </Text>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
});

const PopoverRefreshIndicator = React.memo(function PopoverRefreshIndicator({ keys }: Readonly<{ keys: readonly MachineResourceKey[] }>) {
    const refreshing = useMachineResourceRefreshing(keys);
    return refreshing ? <ActivitySpinner testID="sidebar-machines-refreshing" size="small" /> : null;
});

/** Search (round 3 a5): the search field takes the whole head row; closing it brings the counts back. */
function MachinesPopoverSearch(props: Readonly<{ value: string; onChangeText: (value: string) => void; onClose: () => void;
    filterButton: React.ReactNode }>) {
    const inputRef = React.useRef<TextInput>(null);
    // Opening search is asking to type: the field takes focus once, as it appears.
    React.useEffect(() => { inputRef.current?.focus(); }, []);
    return (
        <SelectionListSearchHeader
            testID="sidebar-machines-search-header"
            inputTestID="sidebar-machines-search-input"
            value={props.value}
            onChangeText={props.onChangeText}
            placeholder={t('allMachines.searchMachines')}
            canPop={false}
            inputRef={inputRef}
            // The search row stands as tall as the head row's icon buttons plus the rhythm (round 3 a5: 44 px).
            style={styles.searchHead}
            onKeyPress={(event) => {
                const key = 'key' in event && event.key !== undefined ? event.key : event.nativeEvent?.key;
                if (key === 'Escape') { event.preventDefault?.(); props.onClose(); }
            }}
            rightAdornment={(
                <>
                <IconButton testID="sidebar-machines-search-close" iconName="x" variant="plain"
                    accessibilityLabel={t('common.close')} onPress={props.onClose} />
                {props.filterButton}
                </>
            )}
        />
    );
}

/** "31 offline machines match “nl”": where the search's other matches are, one press from the fold. */
function MachinesOfflineMatchesLine(props: Readonly<{ count: number; query: string; onPress: () => void }>) {
    return (
        <Text style={styles.offlineMore}>
            <Text testID="sidebar-machines-search-offline" accessibilityRole="link" style={styles.offlineMoreLink} onPress={props.onPress}>
                {t('allMachines.offlineMatches', { count: props.count, query: props.query })}
            </Text>
        </Text>
    );
}

/** A Home this device is signed out of: why its machines are missing, and the way back in. */
function SignedOutHomeLine(props: Readonly<{ serverId: string; home: string; onSignIn: (serverId: string) => void }>) {
    return (
        <View testID={`sidebar-machines-signed-out.${props.serverId}`} style={styles.signedOut}>
            <Text style={styles.signedOutText} numberOfLines={2}>{t('sidebarFooter.machinesHomeSignedOut', { home: props.home })}</Text>
            <RoundButton
                testID={`sidebar-machines-sign-in.${props.serverId}`}
                size="small"
                display="secondary"
                title={t('settingsOverview.signIn')}
                onPress={() => props.onSignIn(props.serverId)}
            />
        </View>
    );
}

/**
 * No machine yet: the shared centred empty state with the Machines scene. "This machine" is named by the one service
 * summary owner, as the Machines list says it: set it up while its service needs you, otherwise add it.
 */
function MachinesPopoverEmpty(props: Readonly<{ addThisComputer: () => void; addMachine: () => void }>) {
    const hasThisComputer = useMachineAddPaths().some(path => path.id === 'thisComputer' && !path.connectedMachineId);
    const summary = useThisComputerServiceSummary();
    const thisComputerLabel = summary?.needsYou ? t('addFlows.setUpThisComputer') : t('sidebarFooter.machinesAddThisComputer');
    return (
        <SurfaceStateCard
            testID="sidebar-machines-empty"
            kind="empty"
            size="details"
            scene="noMachines"
            title={t('sidebarFooter.machinesEmptyTitle')}
            reason={t('sidebarFooter.machinesEmptyBody')}
            action={hasThisComputer
                ? { testID: 'sidebar-machines-add-this-computer', label: thisComputerLabel, onPress: props.addThisComputer }
                : { testID: 'sidebar-machines-add-machine', label: t('settings.addMachine'), onPress: props.addMachine }}
            secondaryAction={hasThisComputer
                ? { testID: 'sidebar-machines-add-another', label: t('sidebarFooter.machinesAddAnotherMachine'), onPress: props.addMachine }
                : undefined}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    // The head's counts take the row's room and never wrap: the icon buttons keep theirs.
    counts: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
    },
    countsLine: {
        flexShrink: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    countsText: {
        ...Typography.variant('body'),
        ...Typography.tabular(),
        flexShrink: 1,
        color: theme.colors.text.secondary,
    },
    countsSeparator: {
        ...Typography.variant('body'),
        color: theme.colors.text.tertiary,
    },
    rowLine: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    why: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        textAlign: 'right',
        flexShrink: 1,
    },
    // The fold and its rows stand on the collection column's geometry: glyph on the text edge, names on the rows' edge.
    fold: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
        minHeight: PAGE_ROW_TOUCH_MIN_HEIGHT_PX - theme.space.s8,
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
    },
    foldMark: {
        width: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox,
        alignItems: 'center',
    },
    foldText: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    foldTitle: {
        ...Typography.variant('label'),
        color: theme.colors.text.primary,
    },
    foldLine: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    foldShow: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    foldSearch: {
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        paddingTop: theme.space.s4,
        paddingBottom: theme.space.s6,
    },
    offlineRow: {
        minHeight: theme.space.s32 + theme.space.s4,
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        paddingVertical: 0,
    },
    offlineName: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    offlineWhen: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.tertiary,
    },
    // Under the rows, on the names' edge.
    offlineMore: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        paddingTop: theme.space.s6,
        paddingBottom: theme.space.s4,
        paddingRight: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        paddingLeft: HAPPIER_COLLECTION_LIST_METRICS.contentInset + HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox
            + HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
    },
    offlineMoreLink: {
        color: theme.colors.text.secondary,
        textDecorationLine: 'underline',
    },
    // The condition tokens stand on the collection's text edge, with the section titles below them.
    tokenRow: {
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
    },
    searchHead: {
        minHeight: theme.space.s32 + theme.space.s12,
        // The funnel ends where the resting head's last button does: on the columns' edge.
        paddingRight: RAIL_POPOVER_HEAD_TRAILING_INSET_PX,
    },
    searchEmpty: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
    },
    signedOut: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        paddingVertical: theme.space.s8,
    },
    signedOutText: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        flex: 1,
        color: theme.colors.text.secondary,
    },
    invitation: {
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
        paddingVertical: theme.space.s16,
    },
}));
