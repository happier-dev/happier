import * as React from 'react';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Collection, Status, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { MachineWorkingCountsProvider, useMachineWorkingCount, useMachineRosterWorkingTotal } from '@/components/machines/work/machineWorkingCounts';
import {
    AddMachineMenu,
    MachineAddOptionTiles,
    MachineCollectionList,
    MachineHomeUnreadableRow,
    readManagedMachineReadFailures,
} from '@/components/settings/machines/collection/MachineCollectionList';
import { readLastVisitedMachine, recordMachineCollectionVisit } from '@/components/settings/machines/collection/machineCollectionVisit';
import {
    machineCollectionHref,
    machineCollectionRowKey,
    machinePageHref,
    partitionMachineCollectionRailRows,
    type MachineCollectionRow,
    type MachineCollectionSection,
} from '@/components/settings/machines/collection/machineCollectionModel';
import { useMachineAddOptions } from '@/components/settings/machines/collection/useMachineAddOptions';
import { MACHINES_INDEX_SETTINGS, useMachinesIndexView, type MachinesIndexView } from '@/components/settings/machines/machinesIndexSettings';
import { useMachinesSettingsViewModel } from '@/components/settings/machines/machinesSettingsViewModel';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { MainScreenHeader, type MainScreenSearch } from '@/components/navigation/shell/MainScreenHeader';
import type { PageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceAsOfLabel } from '@/components/ui/surfaces/SurfaceAsOfLabel';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMachineCollection, useMachineCollectionPresenceRows } from '@/components/settings/machines/collection/useMachineCollection';
import { useReconciledStableRows } from '@/hooks/session/reconcileStableRows';
import { useOfflineMachineDaemonStateDemand } from '@/hooks/machine/useOfflineMachineDaemonStateDemand';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useDeviceType } from '@/utils/platform/responsive';

import { useMachineAttentionRow, useMachineAttentionRowReader, type MachineAttentionRowReader } from '@/components/machines/attention/useMachineAttentionRow';
import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';
import { useMachineAttention } from '@/sync/domains/machines/resources/useMachineAttention';
import { MachinesNeedsYouList } from '@/components/machines/attention/MachinesNeedsYouList';
import { MachinesGuardSinceLastLook } from '@/components/machines/attention/MachinesGuardSinceLastLook';
import type { MachinePageTabParams } from '@/components/machines/page/machinePageTabQuery';
import { describeFleetDescription, describeFleetTitle, describeMachineAttentionWord, describeMachineReasonDetail, describeMissingMachineReadings, selectHeadlineReason } from '@/components/machines/summary/machineResourceSentences';
import { MachineEnrollmentRecoveryLine, MachineListRowSummaryContent, useMachinePublishedHeadlineReason } from '@/components/machines/summary/MachineListRowSummary';
import { MACHINE_CARD_METRICS_HEIGHT_PX, MachineCardBody } from './MachineCardBody';
import { CloudComputerPowerProvider, useCloudComputerRowActions } from './cloudComputerPower';
import { readCardAttentionKey, useMachineIndexCardAttention } from './machineIndexCardAttention';
import { MachineSummaryColumnCaptions, MachineSummaryStrip, machineSummaryMetricTitle, type MachineSummaryColumnsShape } from '@/components/machines/summary/MachineSummaryStrip';
import { useMachineSummaryFreshnessFacts } from '@/components/machines/summary/MachineSummaryFreshnessLine';
import { formatMachineBytes, resolveMachineCoreCount } from '@/components/machines/vitals/machineVitalsPresentation';
import { useMachineSummarySettingValue } from '@/components/machines/summary/useMachineSummarySetting';
import type { MachineSummaryMetric, MachineSummaryStyle } from '@/components/machines/summary/machineSummaryStripModel';
import { hasMachineSummaryColumnReading, resolveMachineAttentionWordColor } from '@/components/machines/summary/machineSummaryStripModel';
import { UPDATES_ROUTE } from '@/components/updates/updatesRoute';
import { readMachineUpdateFacts, readMachineUpdateWord } from '@/components/machines/updates/machineFleetUpdates';
import { useMachineField, useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import { readMachineField } from '@/sync/store/machineFieldRead';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { MachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import { useMachineResourceSummary, type MachineResourceAvailability } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import type { MachineResourceKey } from '@/sync/domains/machines/resources/machineRpc';
import { useMachinePoolProjections } from '@/sync/engine/machines/useMachinePoolProjections';
import { MachinesDashboardArea } from '@/components/machines/widgets/MachinesDashboardArea';
import { MachineAttentionStatedAbove } from '@/components/machines/widgets/machineAttentionStatedAbove';

/** The disk column says what is free at every width, under "Disk free", as the picker does (R4-2). */
const INDEX_COLUMNS: MachineSummaryColumnsShape = Object.freeze({ disk: 'free' });
const NO_ATTENTION_KEYS: readonly string[] = [];
const NO_ATTENTION_MEMBERS: ReadonlySet<string> = new Set();
const NO_ITEMS: MachineIndexItem[] = [];

const NO_MACHINE_KEYS: readonly Readonly<{ serverId: string; machineId: string }>[] = [];
const NO_METRICS: readonly MachineSummaryMetric[] = [];

/** The index offers a search field only once the fleet no longer fits at a glance (as the list column does). */
const SEARCH_THRESHOLD = 8;
const NEEDS_YOU_GROUP = 'needsYou';
/**
 * A machine card's narrowest readable width at normal text size: its status sentence on one line and its three
 * labelled instruments side by side (lab resources `rm` FC: two cards to a row on a desktop page).
 */
const CARD_MIN_WIDTH_PX = 400;
/** The table's narrowest readable width: the machine with where it runs, its work and its presence. */
const LIST_MIN_WIDTH_PX = 360;
/** A metric column holds the strip's line and its figure ("125 GB"). */
const METRIC_COLUMN_WIDTH_PX = 120;
/** Memory's figure turns into its pressure word under load, so its column holds the longest one ("Memoria scarsa") whole. */
const MEMORY_COLUMN_WIDTH_PX = 152;
/**
 * Work holds the work, the services and how many fail (lab mIdx); at 944 it sits beside all three metric columns and
 * a longer line wraps rather than clipping the failing count.
 */
const WORK_COLUMN_WIDTH_PX = 160;
/**
 * Status stands where the metric columns would while no listed machine reports: its floor keeps a short state
 * ("Offline · Oct 13") whole on a narrow table, and it grows from the room the row leaves (Collection `maxWidth`)
 * up to its longest sentence on one line ("Machine created. Happier isn't connected to it yet.", ≈340 px), so a
 * reason is not cut while the row stands empty beside it (LABPARITY-ACCEPT-F fix 1).
 */
const STATUS_COLUMN_MIN_WIDTH_PX = 200;
const STATUS_COLUMN_MAX_WIDTH_PX = 400;
type MachineIndexItem = MachineCollectionRow & Readonly<{
    key: string;
    sectionKey: string;
    thisComputer: boolean;
    facts?: string;
    attentionReason?: NonNullable<ReturnType<typeof selectHeadlineReason>>;
}>;

/**
 * "All machines" (R3, lab `F`/`FC`), the index of both Machines doors: the fleet in one present-tense
 * header, then every machine as a List (table) or a Grid (one same-size card each), the choice
 * remembered on this device. Where the machine list does not stand beside it (phones, narrow
 * Settings), the collection's configuration — defaults, this computer, pools, presets — follows.
 * Until plan 20's summary lands it states presence and work only: no strips, no sentence, no badge.
 */
type SharedResourceSummaryEntry = {
    key: string;
    target: MachineResourceKey;
    refs: number;
    value: MachineResourceAvailability | null;
    listeners: Set<() => void>;
};

type SharedResourceSummaryHub = Readonly<{
    subscribe: (key: string, target: MachineResourceKey, listener: () => void) => () => void;
    getSnapshot: (key: string) => MachineResourceAvailability | null;
    publish: (key: string, value: MachineResourceAvailability | null) => void;
    subscribeEntries: (listener: () => void) => () => void;
    getEntries: () => readonly SharedResourceSummaryEntry[];
}>;

const MachineIndexResourceSummaryContext = React.createContext<SharedResourceSummaryHub | null>(null);

function createSharedResourceSummaryHub(): SharedResourceSummaryHub {
    const entries = new Map<string, SharedResourceSummaryEntry>();
    const entryListeners = new Set<() => void>();
    let cachedEntries: readonly SharedResourceSummaryEntry[] = [];
    const notifyEntries = () => {
        cachedEntries = [...entries.values()];
        entryListeners.forEach((listener) => listener());
    };
    return {
        subscribe(key, target, listener) {
            let entry = entries.get(key);
            if (!entry) {
                entry = { key, target, refs: 0, value: null, listeners: new Set() };
                entries.set(key, entry);
                notifyEntries();
            }
            entry.refs += 1;
            entry.listeners.add(listener);
            return () => {
                const current = entries.get(key);
                if (!current) return;
                current.listeners.delete(listener);
                current.refs -= 1;
                if (current.refs <= 0) {
                    entries.delete(key);
                    notifyEntries();
                }
            };
        },
        getSnapshot(key) {
            return entries.get(key)?.value ?? null;
        },
        publish(key, value) {
            const entry = entries.get(key);
            if (!entry || Object.is(entry.value, value)) return;
            entry.value = value;
            entry.listeners.forEach((listener) => listener());
        },
        subscribeEntries(listener) {
            entryListeners.add(listener);
            return () => { entryListeners.delete(listener); };
        },
        getEntries() {
            return cachedEntries;
        },
    };
}

const MachineResourceSummaryObserver = React.memo(function MachineResourceSummaryObserver(props: Readonly<{
    hub: SharedResourceSummaryHub;
    entry: SharedResourceSummaryEntry;
}>) {
    const { hub, entry } = props;
    const availability = useMachineResourceSummary(entry.target);
    React.useLayoutEffect(() => {
        // A column change can replace the entry while this observer keeps its reading.
        hub.publish(entry.key, availability);
    }, [availability, entry, hub]);
    return null;
});

function MachineIndexResourceSummaryObservers(props: Readonly<{ hub: SharedResourceSummaryHub }>) {
    const entries = React.useSyncExternalStore(
        props.hub.subscribeEntries,
        props.hub.getEntries,
        props.hub.getEntries,
    );
    return (
        <>
            {entries.map((entry) => (
                <MachineResourceSummaryObserver
                    key={entry.key}
                    hub={props.hub}
                    entry={entry}
                />
            ))}
        </>
    );
}

/**
 * Hoists `useMachineResourceSummary` to 1 subscription per visible Machine row/card across all
 * Table metric columns (4× fewer) and Grid card slots (`MachineIndexCard` + `MachineIndexUpdateAction`, 2× fewer).
 */
export function MachineIndexResourceSummaryProvider(props: Readonly<{ children: React.ReactNode }>) {
    const hub = React.useMemo(createSharedResourceSummaryHub, []);
    return (
        <MachineIndexResourceSummaryContext.Provider value={hub}>
            <MachineIndexResourceSummaryObservers hub={hub} />
            {props.children}
        </MachineIndexResourceSummaryContext.Provider>
    );
}

export function useSharedMachineResourceSummary(entryKey: string, key: Pick<MachineResourceKey, 'serverId' | 'machineId'>): MachineResourceAvailability | null {
    const hub = React.useContext(MachineIndexResourceSummaryContext);
    const { serverId, machineId } = key;
    const target = React.useMemo(() => ({ serverId, machineId }), [serverId, machineId]);
    const subscribe = React.useCallback(
        (listener: () => void) => (hub ? hub.subscribe(entryKey, target, listener) : () => {}),
        [entryKey, hub, target],
    );
    const getSnapshot = React.useCallback(
        () => (hub ? hub.getSnapshot(entryKey) : null),
        [entryKey, hub],
    );
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function AllMachinesIndex() {
    return (
        <MachineWorkingCountsProvider>
            <MachineIndexResourceSummaryProvider>
                <AllMachinesIndexBody />
            </MachineIndexResourceSummaryProvider>
        </MachineWorkingCountsProvider>
    );
}

function AllMachinesIndexBody() {
    const router = useRouter();
    const door = useMachinesDoor();
    const deviceType = useDeviceType();
    const collectionLayout = useHappierCollectionLayout();
    const shellColumnVisible = useAppShellColumn().columnVisible;
    // The machine list stands beside this page in Settings' split layout, or as the shell column in the rail door while
    // that column shows; collapsed, the page is the only list and keeps search, add and configuration (F7).
    const besideList = collectionLayout ? collectionLayout.mode === 'split' : door === 'rail' && shellColumnVisible;
    const viewModel = useMachinesSettingsViewModel();
    useOfflineMachineDaemonStateDemand(viewModel.visibleMachineGroups.map(group => group.serverId));
    const poolProjections = useMachinePoolProjections(viewModel.visibleMachineGroups);
    const addOptions = useMachineAddOptions(viewModel.visibleMachineGroups, poolProjections);
    const thisComputerMachineId = useThisComputerMachineId();
    const language = usePreferredLanguage();
    const [view, setView] = useMachinesIndexView();
    // The search survives opening a machine and coming back (phones push the page), like the list column's.
    const [query, setQuery] = React.useState(() => readLastVisitedMachine()?.query ?? '');

    const collection = useMachineCollection({
        groups: viewModel.visibleMachineGroups,
        groupedByHome: viewModel.showMachinesGroupedByServer,
        managedByServerId: viewModel.managedByServerId,
        managedFirstAnswerPendingServerIds: viewModel.managedInventory?.firstAnswerPendingServerIds,
    });
    // The same groups the list column draws (one list model): Your machines, Cloud, Created by Happier, Shared
    // with you, each Home. Retired created machines stay in the column's archive, not in the fleet.
    const { sections, connectingSections } = React.useMemo(() => {
        const sections: MachineCollectionSection[] = [];
        const connectingSections: { key: string; title: string }[] = [];
        for (const section of collection.sections) {
            if (section.archived) continue;
            // The table narrows empty groups out once it has rows. Keep this Home's read status beside the fleet.
            if (section.title && section.status === 'loading' && section.rows.length === 0) {
                connectingSections.push({ key: section.key, title: section.title });
            }
            else sections.push(section);
        }
        return { sections, connectingSections };
    }, [collection.sections]);
    // What each machine publishes (plan 20): the fleet sentence and Needs you first.
    const attention = useMachineAttention(viewModel.visibleMachineGroups);
    const { lookKeys, lookMembership, rankedMembership, entriesByKey } = attention;
    const needsYouKeys = view === 'grid' ? lookMembership : NO_ATTENTION_MEMBERS;
    const lookCount = lookKeys.length;
    const openAttention = React.useCallback((entry: MachineAttentionEntry, tab: MachinePageTabParams | null) => {
        router.push(machinePageHref({ door, target: { machineId: entry.machineId, serverId: entry.serverId },
            ...(tab ? { tab } : {}) }) as never);
    }, [door, router]);
    const answeredItems = useReconciledStableRows(React.useMemo((): MachineIndexItem[] => sections.flatMap(section => section.rows.map(row => ({
        ...row,
        key: machineCollectionRowKey(row),
        sectionKey: section.key,
        thisComputer: row.kind === 'machine' && row.machineId === thisComputerMachineId,
    }))), [sections, thisComputerMachineId]), readKey);
    // The first answer is held whole behind the Collection's loading contract: rows, headline and count land once,
    // together, and a later re-read keeps what is already shown (same first load as the list column).
    const answerPending = collection.firstAnswerPending;
    const [answered, setAnswered] = React.useState(false);
    if (!answerPending && !answered) setAnswered(true);
    const holding = answerPending && !answered;
    // While Needs you lists machines it names each with its reason, so the header keeps the page's purpose (lab mIdx)
    // instead of a sentence that says the same again.
    const { fleetTitle, fleetDescription } = React.useMemo(() => {
        void language;
        if (holding || lookCount > 0) return { fleetTitle: null, fleetDescription: null };
        const sentenceInputs = { lookCount, reportingCount: attention.reportingCount };
        return {
            fleetTitle: describeFleetTitle(sentenceInputs),
            fleetDescription: describeFleetDescription({ ...sentenceInputs, onlineCount: attention.onlineCount, nowMs: Date.now() }),
        };
    }, [attention.onlineCount, attention.reportingCount, holding, language, lookCount]);
    const items = useMachineCollectionPresenceRows(holding ? NO_ITEMS : answeredItems);
    const presence = React.useMemo(() => partitionMachineCollectionRailRows(items, true), [items]);
    const fleetCount = holding ? 0 : collection.machineCount;
    const searchable = items.length > SEARCH_THRESHOLD;
    const normalizedQuery = searchable && !besideList ? query.trim().toLocaleLowerCase() : '';
    // A long fleet keeps its offline machines out of the table until asked for, as the list column folds them
    // while native power states stay inline; a search still reaches every machine.
    const [showOffline, setShowOffline] = React.useState(false);
    const offlineCount = searchable ? presence.offline.length : 0;
    const offlineKeys = React.useMemo(() => new Set(presence.offline.map(readKey)), [presence]);
    const offlineFoldable = offlineCount > 0 && offlineCount < items.length && !normalizedQuery;
    const hideOffline = offlineFoldable && !showOffline;
    const filter = React.useCallback((item: MachineIndexItem) => (!hideOffline || !offlineKeys.has(item.key)) && (!normalizedQuery
        || item.title.toLocaleLowerCase().includes(normalizedQuery)
        || (item.host?.toLocaleLowerCase().includes(normalizedQuery) ?? false)), [hideOffline, normalizedQuery, offlineKeys]);

    const queryRef = React.useRef(query);
    queryRef.current = query;
    const open = React.useCallback((key: string | null) => {
        const item = key ? items.find(candidate => candidate.key === key) : null;
        if (!item) return;
        recordMachineCollectionVisit({ ...item, query: queryRef.current });
        router.push(machineCollectionHref(item, door) as never);
    }, [door, items, router]);
    // The Grid leads with the machines that need you as their own cards (lab `FC`); the List says them above the table.
    const needsYouGrouped = view === 'grid' && needsYouKeys.size > 0;
    const groupAxis = useReconciledStableRows([
        ...(needsYouGrouped ? [{ key: NEEDS_YOU_GROUP, title: t('machineAttention.groups.needsYou') }] : []),
        ...sections.map(section => ({
            key: section.key,
            title: section.title ?? t('allMachines.allMachinesGroup'),
            ...(viewModel.showMachinesGroupedByServer ? { description: describeSectionStatus(section) } : {}),
        })),
    ], group => group.key);
    const groups = React.useMemo(() => ({
        axis: groupAxis,
        groupOf: (item: MachineIndexItem) => needsYouGrouped && item.kind === 'machine' && needsYouKeys.has(JSON.stringify([item.serverId, item.machineId]))
            ? NEEDS_YOU_GROUP : item.sectionKey,
        // A Home without machines can still have a named group, for example when it is signed out.
        retainEmpty: viewModel.showMachinesGroupedByServer,
    }), [groupAxis, needsYouGrouped, needsYouKeys, viewModel.showMachinesGroupedByServer]);
    const model = useHappierCollection<MachineIndexItem>({
        items,
        keyOf: readKey,
        groups,
        filter,
        openKey: null,
        onOpenChange: open,
    });
    // Only the cards the Collection displays can state a reason above the dashboard.
    // A read/access reason keeps its existing priority over resource attention.
    const cardAttentionKeys = useMachineIndexCardAttention(view === 'grid', rankedMembership, model.sections, presetMachineKey);
    const reader = useMachineAttentionRowReader(entriesByKey);
    const useRowItem = React.useCallback(function usePresentedMachineItem(item: MachineIndexItem) {
        return useMachineIndexRowItem(item, reader, cardAttentionKeys);
    }, [cardAttentionKeys, reader]);
    const shownLookKeys = holding ? NO_ATTENTION_KEYS : lookKeys;
    const statedAttentionKeys = view === 'grid' ? cardAttentionKeys : holding ? NO_ATTENTION_MEMBERS : lookMembership;
    const summarySetting = useMachineSummarySettingValue();
    // Metric columns say something only while a listed machine reports; when none is online they would be columns of
    // "—", so the table says each machine's presence instead (the no-metrics layout).
    const demandKeys = React.useMemo(() => items.flatMap(item => item.online && item.kind === 'machine'
        ? [{ serverId: item.serverId, machineId: item.machineId }] : []), [items]);
    const anyOnline = demandKeys.length > 0;
    const shownMetrics = view === 'grid' || anyOnline ? summarySetting.metrics : NO_METRICS;
    const anatomy = useMachineIndexAnatomy(view, summarySetting.style, shownMetrics, anyOnline);
    // The header says how current those summaries are; a page that shows none has nothing live to speak for.
    const freshnessKeys = holding || summarySetting.metrics.length === 0 ? NO_MACHINE_KEYS : demandKeys;

    // The main-screen head (owner 11-11): the magnifier opens the search; the "+" and the bar's "+" open one add menu.
    const addOpenerRef = React.useRef<(() => void) | null>(null);
    const addLabel = t('settings.addMachine');
    const addCreate = React.useMemo<PageCreateAction>(() => ({ label: addLabel, testID: 'machines-add', onPress: () => addOpenerRef.current?.() }), [addLabel]);
    const searchPlaceholder = t('settingsMachines.searchPlaceholder');
    const search = React.useMemo<MainScreenSearch>(() => ({ value: query, onChangeText: setQuery, placeholder: searchPlaceholder, testID: 'machines.index.search' }),
        [query, searchPlaceholder]);
    const addMenu = React.useMemo(
        () => (besideList ? null : <AddMachineMenu options={addOptions} replaceInCollection={false} openerRef={addOpenerRef} />),
        [addOptions, besideList],
    );
    const header = (
        <>
            <AllMachinesHeader
                sentence={fleetTitle}
                description={fleetDescription}
                machineCount={holding ? null : fleetCount}
                sections={sections}
                scopeLabel={viewModel.visibleMachineGroups.map(group => group.serverName).join(' · ')}
                freshnessKeys={freshnessKeys}
                view={view}
                onViewChange={setView}
                addMenu={addMenu}
                create={besideList || addOptions.length === 0 ? null : addCreate}
                // Beside the machine list the list's own search finds every machine; a second field would repeat it.
                search={searchable && !besideList ? search : null}
                phone={deviceType === 'phone'}
            />
            {/* The list names each reason here; the grid states it in each machine's existing status line. */}
            {view === 'list' ? <MachinesNeedsYouList keys={shownLookKeys} entriesByKey={entriesByKey}
                onOpen={openAttention} compact={deviceType === 'phone'} testID="machines.index.needs-you" /> : null}
            <MachinesGuardSinceLastLook entries={attention.guardEntries} />
        </>
    );
    // A Home that could not list its machines ends in that fact; an unread created-machine inventory is
    // said by its notice (configuration below, or the list column) — neither is "no machines yet".
    const unreadableGroups = viewModel.visibleMachineGroups.filter(group => group.status === 'error');
    const managedReadFailed = readManagedMachineReadFailures(viewModel).length > 0;
    const empty = normalizedQuery ? (
        <EmptyState testID="machines.index.noMatch" layout="line" title={t('common.noMatches')} />
    ) : unreadableGroups.length > 0 || managedReadFailed ? null : (
        <View style={stylesheet.empty}>
            <MachineAddOptionTiles options={addOptions.filter((option) => option.id !== 'pool' && option.id !== 'preset')} testIdPrefix="machines.index.add" />
        </View>
    );

    // After the machines, outside their sheet (lab `rm` F leads with Needs you and the table): the person's own
    // dashboard (plan 60 AGW-19), a sheetless section whose cards keep the table's edges (lab `rw` D) and do not repeat
    // what Needs you says; a fleet with no machine has nothing to bind it to.
    const fleetFirst = React.useMemo(() => presetMachineKey(items.find(item => item.kind === 'machine')), [items]);
    const fleetThisComputer = React.useMemo(() => presetMachineKey(items.find(item => item.thisComputer)), [items]);
    const fleetOnline = React.useMemo(() => demandKeys.map(({ serverId, machineId }) => JSON.stringify([serverId, machineId])).join('\n'), [demandKeys]);
    const fleetPresenceLoaded = viewModel.visibleMachineGroups.every(group => group.status === 'idle');
    const fleet = React.useMemo(() => {
        const onlineKeys = fleetOnline ? fleetOnline.split('\n') : [];
        return { firstOnline: parsePresetMachineKey(onlineKeys[0] ?? null), first: parsePresetMachineKey(fleetFirst),
            thisComputer: parsePresetMachineKey(fleetThisComputer), onlineKeys, presenceLoaded: fleetPresenceLoaded };
    }, [fleetFirst, fleetOnline, fleetPresenceLoaded, fleetThisComputer]);
    // Where no machine list stands beside the page (a phone), the collection's configuration (Defaults, the archive,
    // pools, presets) follows the machines it governs, before the person's widgets (lab m-defaults Ap).
    const hasMachines = items.length > 0;
    const after = React.useMemo(() => (
        <>
            {besideList ? null : <MachineCollectionList variant="configuration" viewModel={viewModel} addOptions={addOptions} collection={collection} poolProjections={poolProjections} />}
            {hasMachines ? (
                <MachineAttentionStatedAbove keys={statedAttentionKeys}>
                    <ItemGroup header="none" surface="none" style={stylesheet.afterMachines}>
                        <MachinesDashboardArea fleet={fleet} attention={attention} />
                    </ItemGroup>
                </MachineAttentionStatedAbove>
            ) : null}
        </>
    ), [addOptions, attention, besideList, collection, fleet, hasMachines, poolProjections, statedAttentionKeys, viewModel]);

    // With no machine to list there are no columns to head: the table's "Machine / Status" over nothing is dropped.
    const showsGrid = view === 'grid' || items.length === 0 && !answerPending;
    const shownConnectingSections = holding ? [] : connectingSections;
    // The header, the table or grid, then the dashboard and configuration share the page column's edges (lab `F`, `FC`).
    // The page's scroller stands above the Collection, so the list windows its rows in it (`page-virtualized`).
    // The content column sits inside the Collection scope: the column draws no edge and says so after the scope
    // states the page's, so the header text, the table and every section take their own insets from it.
    return (
        <CloudComputerPowerProvider inventory={viewModel.managedInventory}>
        <ItemList pageColumn="wide"><CoreCollectionScope renderPageScroller={passThroughPageScroller}>
        <PageContentColumn>
            <Collection<MachineIndexItem>
                testID="machines.index.collection"
                model={model}
                anatomy={anatomy}
                useRowItem={useRowItem}
                useRowActions={useCloudComputerRowActions}
                accessibilityLabel={t('allMachines.rowTitle')}
                presentation={showsGrid ? 'grid' : 'list'}
                detail="none"
                // The page list windows its rows in the page (a fleet is user-sized data); the grid's cards still scroll
                // with the page, every card mounted, since Collection windows only lists, tables and directories there.
                scroll={showsGrid ? 'page' : 'page-virtualized'}
                minListWidth={LIST_MIN_WIDTH_PX}
                minDetailWidth={LIST_MIN_WIDTH_PX}
                preferredListRatio={1}
                minCardWidth={CARD_MIN_WIDTH_PX}
                header={header}
                // Needs you (the subjects its own selector lists) ends the head with its own space; else the count line does.
                {...(view === 'list' && shownLookKeys.length > 0 ? {} : { sheetAfter: 'line' as const })}
                loading={answerPending}
                empty={empty}
                {...(shownConnectingSections.length > 0 || unreadableGroups.length > 0 || offlineFoldable ? { footer: <>
                    {shownConnectingSections.map(section => <SurfaceStateCard key={section.key} size="line" kind="loading"
                        title={section.title} reason={t('status.connecting')} />)}
                    {unreadableGroups.map(group => <MachineHomeUnreadableRow key={group.serverId} group={group} compact={false} canRetry />)}
                    {offlineFoldable ? <SurfaceStateCard testID="machines.index.offline" size="line" kind="empty"
                        title={t('allMachines.offlineListCount', { count: offlineCount })}
                        action={{ testID: 'machines.index.offline-action', label: showOffline ? t('allMachines.hideOffline') : t('allMachines.showOffline'),
                            onPress: () => setShowOffline(value => !value) }} /> : null}
                </> } : {})}
            />
        {after}
        </PageContentColumn>
        </CoreCollectionScope></ItemList>
        </CloudComputerPowerProvider>
    );
}

/** A machine's preset identity as a stable string, so the dashboard's binding input changes only when the machine does. */
function presetMachineKey(item: MachineIndexItem | undefined): string | null {
    return item?.kind === 'machine' ? JSON.stringify([item.serverId, item.machineId]) : null;
}

function parsePresetMachineKey(key: string | null): Readonly<{ serverId: string; machineId: string }> | null {
    if (key === null) return null;
    const [serverId, machineId] = JSON.parse(key) as [string, string];
    return { serverId, machineId };
}

function readKey(item: MachineIndexItem): string {
    return item.key;
}

/** A Home's group line when several Homes are listed: its machine count and, when not idle, how it is. */
function describeSectionStatus(section: MachineCollectionSection): string {
    const status = section.status === 'signedOut' ? t('server.signedOut')
        : section.status === 'loading' ? t('status.connecting')
            : section.status === 'error' ? t('status.error') : null;
    return [t('settingsMachines.count', { count: section.rows.length }), status].filter(Boolean).join(' · ');
}

/** The page's own scroller already holds the Collection: its page modes draw no second one. */
function passThroughPageScroller(children: React.ReactNode): React.ReactNode {
    return children;
}

/** The fleet in one header: what it is, how many machines and how much work, and List | Grid at the right. */
const AllMachinesHeader = React.memo(function AllMachinesHeader(props: Readonly<{
    /** The fleet in one sentence ("All calm"), leading the purpose line; `null` while no machine reports or Needs you names them. */
    sentence: string | null;
    description: string | null;
    /** `null` during the first load, so the count lands once with its groups. */
    machineCount: number | null;
    sections: readonly MachineCollectionSection[];
    scopeLabel: string;
    /** The online machines whose summaries the page shows: the facts line ends in Live or "As of 10:42 · Retry" for them (MPG-11). */
    freshnessKeys: readonly Readonly<{ serverId: string; machineId: string }>[];
    view: MachinesIndexView;
    onViewChange: (next: MachinesIndexView) => void;
    addMenu: React.ReactNode;
    /** The page's add, lent to the phone bar's "+" (the title row's "+" is `addMenu`). */
    create: PageCreateAction | null;
    search: MainScreenSearch | null;
    /** List | Grid ends the count line on a phone (lab mIdxp), beside the add on a wide page. */
    phone: boolean;
}>) {
    const language = usePreferredLanguage();
    const { theme } = useUnistyles();
    const working = useMachineRosterWorkingTotal(props.sections);
    const freshness = useMachineSummaryFreshnessFacts(props.freshnessKeys, 'machines.index.freshness');
    const tabs = React.useMemo(() => [
        { id: 'list' as const, label: t('allMachines.viewList'), icon: <Icon name="list" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> },
        { id: 'grid' as const, label: t('allMachines.viewGrid'), icon: <Icon name="squares-four" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> },
    ], [language, theme.colors.text.secondary]);
    // An empty fleet says nothing about counts (its add section below says what to do) and has nothing to view two ways.
    const emptyFleet = props.machineCount === 0;
    // The facts line: which Homes, the fleet's reported counts, then how current they are ("Live", "As of 10:42 · Retry",
    // MPG-11). Freshness always ends that one line, so a machine going quiet never pushes the page down.
    const freshnessWord = freshness[0]?.text ?? null;
    const retry = freshness.find(fact => fact.onPress);
    const count = React.useMemo(() => emptyFleet ? undefined : [
        // A phone's Home line above the title already names the Home.
        props.phone ? null : props.scopeLabel || null,
        props.machineCount === null ? null : t('allMachines.machinesCount', { count: props.machineCount }),
        t('allMachines.sessionsWorking', { count: working }),
        freshnessWord,
    ], [emptyFleet, freshnessWord, language, props.machineCount, props.phone, props.scopeLabel, working]);
    const viewSwitch = emptyFleet ? null : (
        <SettingAnchor setting={MACHINES_INDEX_SETTINGS.settings.indexView}>
            <SegmentedTabBar<MachinesIndexView>
                role="radiogroup"
                tabs={tabs}
                activeTabId={props.view}
                onSelectTab={props.onViewChange}
                testIDPrefix="machines.index.view"
                accessibilityLabel={t('allMachines.viewLabel')}
                segmentSizing="content"
            />
        </SettingAnchor>
    );
    return (
        <MainScreenHeader
            testID="machines.index.header"
            alwaysShowTitle
            title={t('settings.machines')}
            // The page's generic purpose only stands while the fleet has nothing to say (owner 11-05).
            // One description sentence; the Homes it covers lead the facts line below.
            description={props.sentence === null ? props.description ?? t('settingsMachines.pageDescription')
                : [props.sentence, props.description].filter(Boolean).join('. ')}
            {...(count === undefined ? {} : { count })}
            countAction={retry?.onPress ? <TextLinkButton size="meta" tone="quiet" label={retry.text} onPress={retry.onPress}
                testID={retry.testID} /> : undefined}
            search={props.search}
            actions={props.phone ? undefined : viewSwitch}
            create={props.create}
            createTrigger={props.addMenu}
            // A phone's List | Grid ends the count line, so the purpose and the counts read together (lab mIdxp).
            countTrailing={props.phone ? viewSwitch : undefined}
        />
    );
});

/**
 * One anatomy for both views (lab `rm` F, Fp, FC). The wide list: the machine's name, what it is beneath it
 * ("Linux · 48 cores · 125 GB"), then its work and one end column per shown metric (the page list's Services shape) —
 * offline machines keep missing-value marks. The phone's list: the name alone, and one status line beneath it
 * (why it is quiet, what needs attention, or its work), with CPU, Memory and Disk as its end column, named on the
 * group heading (the popover's columns). The grid: the card body with its metric tiles.
 */
function useMachineIndexAnatomy(view: MachinesIndexView, style: MachineSummaryStyle, metrics: readonly MachineSummaryMetric[],
    /** No listed machine is online: no one has work to show, so the table has no Work column of blanks. */
    anyOnline: boolean): CollectionAnatomy<MachineIndexItem> {
    const language = usePreferredLanguage();
    const { theme } = useUnistyles();
    return React.useMemo((): CollectionAnatomy<MachineIndexItem> => {
        const description = (item: MachineIndexItem) => item.reason
            ?? (item.attentionReason ? describeMachineAttentionWord(item.attentionReason) : item.presence);
        return {
        glyph: (item, layout) => {
            const mark = <MachineIndexMark item={item} />;
            // A fitted cell can be empty until its first reading. The row's mark has an extent from first layout.
            const hasMetricColumn = view === 'list' && metrics.some(metric => layout?.shownColumnKeys?.has(metric));
            return hasMetricColumn ? <MachineIndexMeter item={item} enabled>{mark}</MachineIndexMeter> : mark;
        },
        title: (item) => item.titleParts.name,
        titleSuffix: (item) => item.titleParts.hint ? `· ${item.titleParts.hint}` : null,
        titleSuffixOnTitleLine: (item) => item.titleParts.hint !== null,
        // A name still decrypting holds the Collection's title skeleton (as the rail does), never "Loading…".
        titlePending: (item) => item.hydrating === true,
        // The name and its disambiguating id stay on line 1. Machine facts and status stay on line 2.
        // Where the Work and instrument columns stand (wide), line 2 says what the machine is ("Linux · 64 cores ·
        // 251 GiB", lab rdDelta-dMachines overlay). On a phone the columns are gone, so line 2 is its one status line
        // (DESIGN "Phones recompose"): why it is quiet, else what needs attention with its one value, else its work.
        // The grid's cards carry their own lines.
        // A wide row with nothing to say there returns no line, so the list draws its name on one centre line.
        ...(view === 'grid' ? {} : { byline: (item: MachineIndexItem, layout?: Readonly<{ fieldColumns: boolean }>) => {
            if (!layout?.fieldColumns) return <MachineIndexListLine item={item} columns={metrics.length > 0} />;
            if (item.enrollmentRecovery) return <MachineEnrollmentRecoveryLine />;
            const line = item.pairingRequired ? item.reason : describeMachineIndexFacts(item);
            return line ? <Text testID={`machines.index.facts.${item.key}`} numberOfLines={item.pairingRequired ? 2 : 1} style={stylesheet.quiet}>{line}</Text> : null;
        } }),
        // Where the field columns are gone (a phone), CPU, Memory and Disk stand as the row's end column, each a figure
        // over a short meter, named once on each group heading (the popover's columns; INVENTORY Q4, lab a2).
        ...(view === 'grid' || metrics.length === 0 ? {} : {
            titleTruncates: true,
            titleMetaAlign: 'row' as const,
            titleMeta: (item: MachineIndexItem) => <MachineIndexColumns item={item} style={style} metrics={metrics} />,
            titleMetaCaption: <MachineSummaryColumnCaptions metrics={metrics} shape={INDEX_COLUMNS} />,
        }),
        fields: [
            // Offline machines retain one missing-value mark per metric; an online refusal says why in its Work cell.
            ...(anyOnline ? [
            { key: 'work', title: t('allMachines.columnWork'), minWidth: WORK_COLUMN_WIDTH_PX, priority: 2, listColumn: true,
                render: (item: MachineIndexItem) => metrics.length > 0 && (!item.online || item.reason !== null)
                    ? <Text numberOfLines={2} style={stylesheet.quiet}>{item.reason ?? item.presence}</Text> : (
                        // The work, then the one update fact that needs the person (lab mIdx, review H2: no new column).
                        <View style={stylesheet.workCell}>
                            <MachineWorkCell item={item} services />
                            <MachineIndexUpdateLine item={item} />
                        </View>
                    ) },
            ] : []),
            ...(metrics.length === 0 ? [
                { key: 'status', title: t('allMachines.columnStatus'), minWidth: STATUS_COLUMN_MIN_WIDTH_PX, maxWidth: STATUS_COLUMN_MAX_WIDTH_PX,
                    priority: 1, listColumn: true, render: (item: MachineIndexItem) => <MachinePresenceCell item={item} /> },
            ] : metrics.map((metric, index) => ({
                key: metric,
                title: metric === 'disk' ? t('machineSummary.diskFree') : machineSummaryMetricTitle(metric),
                minWidth: metric === 'memory' ? MEMORY_COLUMN_WIDTH_PX : METRIC_COLUMN_WIDTH_PX,
                priority: 1,
                listColumn: true,
                render: (item: MachineIndexItem) => <MachineMetricCell item={item} metric={metric} style={style} first={index === 0} />,
            }))),
        ],
        ...(view === 'grid' ? {
            titleSuffix: (item: MachineIndexItem) => [item.titleParts.hint, describeTag(item) ?? item.ownership].filter(Boolean).join(' · ') || null,
            description,
            card: {
                headerRight: (item: MachineIndexItem) => <MachineIndexUpdateAction item={item} />,
                // Identity, then one status line, then the instruments (lab `rm` FC): why it needs you, as a sentence;
                // a calm machine says what it is; one that is not online says so.
                description: (item: MachineIndexItem) => <MachineIndexCardStatus item={item} />,
                facts: (item: MachineIndexItem) => <MachineWorkCell item={item} offlineLabel={describeWhere(item)} services />,
                ...(metrics.length > 0 ? { body: {
                    heightAtNormalText: MACHINE_CARD_METRICS_HEIGHT_PX,
                    render: (item: MachineIndexItem) => <MachineIndexCard item={item} style={style} metrics={metrics} />,
                } } : {}),
            },
        } : {}),
        accessibilityLabel: (item) => [item.title, describeCloudMoney(item), describeWhere(item), item.facts,
            view === 'grid' || item.pairingRequired ? description(item) : item.presence,
            item.enrollmentRecovery ? t('machineDetailPage.recovery.enrollmentRequired') : null].filter(Boolean).join(', '),
        testID: (item) => `machines.index.row.${item.key}`,
        columnTitles: { title: t('allMachines.columnMachine') },
        };
    }, [anyOnline, language, metrics, style, theme.colors.text.secondary, view]);
}

/**
 * The phone list's second line, on every row: why the machine is quiet (unreadable, not online), else what needs
 * attention with the one value behind it ("Short on memory · 82%"; the word alone where the row's columns stand the
 * value), never unlabelled instruments (owner bar 11-16), else its work ("No work", "2 working").
 */
const MachineIndexListLine = React.memo(function MachineIndexListLine(props: Readonly<{
    item: MachineIndexItem;
    /** The row's CPU, Memory and Disk columns stand beside the line: they own live demand and the figure. */
    columns: boolean;
}>) {
    const { item } = props;
    // The same per-machine owner as the list column's row, from the daemon's published facts: the page's fleet
    // attention arrives seconds later, so reading it here said "No work" first (WAVE-ACCEPT-1118D d1).
    const attention = useMachinePublishedHeadlineReason(item.serverId, item.online ? machineKeyOf(item).machineId : '');
    if (item.enrollmentRecovery) return <MachineEnrollmentRecoveryLine />;
    const quiet = item.reason ?? (item.online ? null : item.presence);
    const money = describeCloudMoney(item);
    if (quiet !== null) return <Text numberOfLines={item.pairingRequired ? 2 : 1} style={stylesheet.quiet}>{[quiet, money].filter(Boolean).join(' · ')}</Text>;
    if (!attention) return <MachineWorkCell item={item} money={money} />;
    return <MachineIndexMeter item={item} enabled={!props.columns}>
        <MachineListRowSummaryContent publishedHeadline={attention} testID={`machines.index.strip.${item.key}`} serverId={item.serverId}
            machineId={machineKeyOf(item).machineId} online={item.online} quietWord={null} figure={!props.columns} />
    </MachineIndexMeter>;
});

/**
 * A phone row's end column: CPU, Memory and Disk aligned under the group's captions, each a figure over its meter, live
 * while shown. A machine that is not online keeps its status line and no meters; one that reports nothing says why.
 */
const MachineIndexColumns = React.memo(function MachineIndexColumns(props: Readonly<{
    item: MachineIndexItem;
    style: MachineSummaryStyle;
    metrics: readonly MachineSummaryMetric[];
}>) {
    const { item } = props;
    const availability = useSharedMachineResourceSummary(item.key, machineKeyOf(item));
    if (!item.online || item.reason !== null) return null;
    // The popover's short words, so a phone row's column keeps its width beside the name.
    const quiet = describeQuiet(item, availability, true);
    return (
        <MachineIndexMeter item={item} enabled>
            {quiet !== null ? <Text numberOfLines={1} style={stylesheet.columnsQuiet}>{quiet}</Text> : (
                <MachineSummaryStrip testID={`machines.index.columns.${item.key}`} availability={availability} style={props.style}
                    metrics={props.metrics} layout="columns" columns={INDEX_COLUMNS} />
            )}
        </MachineIndexMeter>
    );
});

/** A wide row's ordinary second line: what the machine is (its owner or platform, then cores and memory). */
function describeMachineIndexFacts(item: MachineIndexItem): string | null {
    return [describeCloudMoney(item), describeWhere(item), item.facts].filter(Boolean).join(' · ') || null;
}

/** Who pays for a cloud computer and, while it runs, when it stops; null for every other machine and for a viewer. */
function describeCloudMoney(item: MachineIndexItem): string | null {
    return [item.cloud?.payer, item.cloud?.stops].filter(Boolean).join(' · ') || null;
}

/** A card's one status line: the reason it needs you as a sentence, lead word in the attention tone, then its detail. */
const MachineIndexCardStatus = React.memo(function MachineIndexCardStatus({ item }: Readonly<{ item: MachineIndexItem }>) {
    const { theme } = useUnistyles();
    if (item.enrollmentRecovery) return <MachineEnrollmentRecoveryLine />;
    const reason = item.attentionReason;
    if (reason) {
        return (
            <Text numberOfLines={1} style={stylesheet.cardStatus} testID={`machines.index.card.${item.key}.status`}>
                <Text style={[stylesheet.cardStatusLead, { color: resolveMachineAttentionWordColor(theme.colors) }]}>
                    {t('machineAttention.machine.lead', { word: describeMachineAttentionWord(reason) })}
                </Text>
                {` ${describeMachineReasonDetail(reason, Date.now())}`}
            </Text>
        );
    }
    const line = item.reason ?? [describeCloudMoney(item), ...(item.online ? [item.platformLabel, item.facts] : [item.presence])].filter(Boolean).join(' · ');
    return line ? <Text numberOfLines={1} style={stylesheet.quiet}>{line}</Text> : null;
});

function machineKeyOf(item: MachineIndexItem): Readonly<{ serverId: string; machineId: string }> {
    return { serverId: item.serverId, machineId: item.kind === 'machine' ? item.machineId : item.enrolledMachineId ?? '' };
}

/** Format hardware for the rendered row, including its accessibility label. */
function useMachineIndexRowItem(item: MachineIndexItem, reader: MachineAttentionRowReader,
    cardAttentionKeys: ReadonlySet<string>): MachineIndexItem {
    const { serverId, machineId } = machineKeyOf(item);
    const key = cardAttentionKeys.size > 0 ? readCardAttentionKey(item, presetMachineKey) : null;
    const entry = useMachineAttentionRow(reader, key !== null && cardAttentionKeys.has(key) ? key : null);
    const attentionReason = entry ? selectHeadlineReason(entry.attention) ?? undefined : undefined;
    const language = usePreferredLanguage();
    const targets = React.useMemo(() => machineId ? [{ serverId, machineId }] : [], [serverId, machineId]);
    const host = useServerScopedMachineRecordSelection(targets, state =>
        machineId ? readMachineField(state, machineId, 'daemonState', 'resources', serverId)?.host : undefined);
    const facts = React.useMemo(() => host ? t('machineVitals.header.coresMemory', {
        cores: resolveMachineCoreCount(host), memory: formatMachineBytes(host.memoryTotalBytes, 'memory'),
    }) : undefined, [host, language]);
    return React.useMemo(() => facts || attentionReason ? { ...item, facts, attentionReason } : item, [attentionReason, facts, item]);
}

const singleMetricListCache = new Map<MachineSummaryMetric, readonly MachineSummaryMetric[]>();
function singleMetricList(metric: MachineSummaryMetric): readonly MachineSummaryMetric[] {
    let cached = singleMetricListCache.get(metric);
    if (!cached) {
        cached = [metric];
        singleMetricListCache.set(metric, cached);
    }
    return cached;
}

/** Anchor live demand to the measured part of the row or card that presents resources. */
const MachineIndexMeter = React.memo(function MachineIndexMeter(props: Readonly<{ item: MachineIndexItem; enabled: boolean; fill?: boolean; children: React.ReactNode }>) {
    const ref = React.useRef<View>(null);
    const { serverId, machineId } = machineKeyOf(props.item);
    const machineKeys = React.useMemo(() => [{ serverId, machineId }], [serverId, machineId]);
    return <MachineResourceLiveDemand machineKeys={machineKeys} detail="summary"
        enabled={props.enabled && props.item.kind === 'machine' && props.item.online} viewportRef={ref}>
    {measure => <View ref={ref} collapsable={false} onLayout={measure} style={props.fill ? { flex: 1 } : undefined}>
        {props.children}
    </View>}
    </MachineResourceLiveDemand>;
});

/** Why a machine shows no figures: this device cannot read it (why), not online (its presence), or online on a Happier that does not report. */
function describeQuiet(item: MachineIndexItem, availability: MachineResourceAvailability | null, compact = false): string | null {
    if (item.reason) return item.reason;
    if (!item.online) return item.presence;
    if (availability?.kind === 'monitoring_off') return t('machineVitals.monitoring.modes.off');
    return describeMissingMachineReadings(availability, compact);
}

/** One metric's cell: its figure, an offline missing-value mark, or the first cell's online refusal. */
const MachineMetricCell = React.memo(function MachineMetricCell(props: Readonly<{
    item: MachineIndexItem;
    metric: MachineSummaryMetric;
    style: MachineSummaryStyle;
    first: boolean;
}>) {
    const availability = useSharedMachineResourceSummary(props.item.key, machineKeyOf(props.item));
    const quiet = describeQuiet(props.item, availability);
    // Why there are no figures may take a second line where few columns remain; it is never cut mid-cause.
    const content = !props.item.online ? <Text style={stylesheet.quiet}>—</Text>
        : quiet !== null ? (props.first ? <Text numberOfLines={2} style={stylesheet.quiet}>{quiet}</Text> : null)
        : <MachineSummaryStrip testID={`machines.index.metric.${props.item.key}.${props.metric}`}
            availability={availability} style={props.style} metrics={singleMetricList(props.metric)} layout="cells" />;
    return content;
});

/** Where it runs, or whose it is: "macOS", "Ben's machine". */
function describeWhere(item: MachineIndexItem): string | null {
    return item.ownership ?? (item.platformLabel || null);
}

function describeTag(item: MachineIndexItem): string | null {
    if (item.thisComputer) return t('settingsMachines.thisComputerTitle');
    return null;
}

const MachineIndexMark = React.memo(function MachineIndexMark(props: Readonly<{ item: MachineIndexItem }>) {
    const { theme } = useUnistyles();
    return <Icon name={resolveMachineKindGlyph({ isThisComputer: props.item.thisComputer, platform: props.item.platform })} size={ICON_SIZE.md} color={theme.colors.text.secondary} />;
});

/**
 * "3 working" (count in ink) or a quiet "No work"; a machine that is not online says it in its presence. With `services`
 * (the table and the grid, lab mIdx), the Machine's published service summary follows: "9 services", and how many fail
 * in rose. A Machine that doesn't report one says nothing about services, never "0".
 */
const MachineWorkCell = React.memo(function MachineWorkCell(props: Readonly<{ item: MachineIndexItem; offlineLabel?: string | null; services?: boolean;
    /** A phone's one line: who pays for a cloud computer and when it stops, after its work (and instead of "No work"). */ money?: string | null }>) {
    const { item } = props;
    const machineId = item.kind === 'machine' ? item.machineId : '';
    const count = useMachineWorkingCount({ serverId: item.serverId, machineId }, Boolean(machineId));
    const live = props.services === true && item.kind === 'machine' && item.online;
    const summary = useMachineField(item.kind === 'machine' ? item.machineId : '', 'daemonState', 'managedServices', { enabled: live, serverId: item.serverId });
    if (!item.online && count === 0) return props.offlineLabel ? <Text style={stylesheet.quiet}>{props.offlineLabel}</Text> : null;
    const total = live && summary ? summary.running + summary.failing : 0;
    return (
        <Text numberOfLines={props.services ? 2 : 1} style={count > 0 ? stylesheet.work : stylesheet.quiet} testID={`machines.index.work.${item.key}`}>
            {count > 0 ? keepWhole(t('machineDetailPage.work.working', { count })) : props.money ?? keepWhole(t('machineDetailPage.work.none'))}
            {count > 0 && props.money ? ` · ${props.money}` : null}
            {total > 0 ? ` · ${keepWhole(t('machineDetailPage.work.services', { count: total }))}` : null}
            {total > 0 && summary!.failing > 0 ? (
                <Text style={stylesheet.failing}>{` · ${keepWhole(t('machineDetailPage.work.failing', { count: summary!.failing }))}`}</Text>
            ) : null}
        </Text>
    );
});

/** A wrapped Work line breaks between its parts, never inside one ("1 failing" stays whole). */
function keepWhole(part: string): string {
    return part.replace(/ /g, '\u00a0');
}

/** "3 security updates" or "Restart needed" in amber, from the Machine's pushed update facts; nothing otherwise. */
const MachineIndexUpdateLine = React.memo(function MachineIndexUpdateLine(props: Readonly<{ item: MachineIndexItem }>) {
    const { item } = props;
    const live = item.kind === 'machine' && item.online;
    const setup = useMachineField(item.kind === 'machine' ? item.machineId : '', 'daemonState', 'setup', { enabled: live, serverId: item.serverId });
    const word = live ? readMachineUpdateWord(readMachineUpdateFacts(setup?.updates ?? null)) : null;
    if (!word) return null;
    return (
        // The same warning status the Updates table draws for this fact (one fact, one look).
        <Status tone="warning" presentation="inline" testID={`machines.index.updates.${item.key}`}
            label={word.kind === 'security' ? t('machineFleetUpdates.securityUpdates', { count: word.count }) : t('machineFleetUpdates.restartNeeded')} />
    );
});

const MachinePresenceCell = React.memo(function MachinePresenceCell(props: Readonly<{ item: MachineIndexItem }>) {
    const { item } = props;
    return (
        <Status tone={item.online ? 'success' : 'muted'} presentation="inline" label={item.reason ?? item.presence}
            indicator={item.kind === 'machine' && item.status !== 'unknown'} />
    );
});

/** Only the Machine's metric band is domain-owned; Collection draws identity, presence, facts and controls. */
const MachineIndexCard = React.memo(function MachineIndexCard(props: Readonly<{
    item: MachineIndexItem;
    style: MachineSummaryStyle;
    metrics: readonly MachineSummaryMetric[];
}>) {
    const { item } = props;
    const availability = useSharedMachineResourceSummary(item.key, machineKeyOf(item));
    // A machine that does not report says why where its tiles stand: update your own, ask the owner of a shared one.
    const notReported = item.online && availability?.kind === 'not_reported';
    const diskMetrics = singleMetricList('disk');
    const heldSummary = !item.online && props.metrics.includes('disk') && availability?.kind === 'reporting'
        ? availability.summary : null;
    const heldDisk = heldSummary && hasMachineSummaryColumnReading(heldSummary, diskMetrics) ? (
        <>
            <View style={stylesheet.heldCardMetrics}>
                {props.metrics.map(metric => (
                    <View key={metric} style={stylesheet.heldCardMetric}>
                        <Text numberOfLines={1} style={stylesheet.quiet}>{machineSummaryMetricTitle(metric)}</Text>
                        {metric === 'disk'
                            ? <MachineSummaryStrip availability={availability} style="numbers" metrics={diskMetrics} layout="cells" />
                            : <Text style={stylesheet.quiet}>—</Text>}
                    </View>
                ))}
            </View>
            <SurfaceAsOfLabel at={heldSummary.sampledAt} />
        </>
    ) : <View />;
    const tiles = props.metrics.length === 0 ? undefined : !item.online ? heldDisk : notReported ? (
        <Text numberOfLines={2} style={stylesheet.cardQuiet}>
            {item.ownerName ? t('machineSummary.askOwnerToUpdate', { owner: item.ownerName }) : t('machineSummary.updateToSee', { machine: item.title })}
        </Text>
    ) : availability?.kind === 'unavailable' ? (
        <Text numberOfLines={2} style={stylesheet.cardQuiet}>{describeQuiet(item, availability)}</Text>
    ) : (
        <MachineSummaryStrip availability={availability} style={props.style} metrics={props.metrics} layout="tiles" />
    );
    return (
        <MachineIndexMeter item={item} enabled={props.metrics.length > 0} fill>
            <MachineCardBody
                testID={`machines.index.card.${item.key}`}
                tiles={tiles}
            />
        </MachineIndexMeter>
    );
});

/** Update keeps its own target in the shared header. */
const MachineIndexUpdateAction = React.memo(function MachineIndexUpdateAction(props: Readonly<{ item: MachineIndexItem }>) {
    const router = useRouter();
    const availability = useSharedMachineResourceSummary(props.item.key, machineKeyOf(props.item));
    if (!(props.item.online && availability?.kind === 'not_reported' && !props.item.ownerName)) return null;
    return (
        <RoundButton testID={`machines.index.card.${props.item.key}.update`} size="small" display="secondary" title={t('machineSummary.update')}
            onPress={() => router.push(UPDATES_ROUTE as never)} />
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    // The dashboard follows the machines as the page's next section: one section gap below the table or grid.
    afterMachines: {
        paddingTop: PAGE_LIST_METRICS.sectionGapPx,
    },
    empty: {
        paddingTop: theme.space.s8,
    },
    work: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.primary,
    },
    quiet: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    workCell: {
        minWidth: 0,
    },
    columnsQuiet: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        textAlign: 'right',
    },
    failing: {
        color: theme.colors.state.danger.textForeground,
    },
    cardStatus: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
    },
    cardStatusLead: {
        ...Typography.variant('meta', 'semiBold'),
    },
    heldCardMetrics: {
        flexDirection: 'row',
        gap: theme.space.s12,
    },
    heldCardMetric: {
        flexShrink: 1,
        minWidth: 0,
    },
    cardQuiet: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        paddingHorizontal: theme.space.s16,
    },
}));
