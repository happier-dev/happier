import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { View, type Pressable } from 'react-native';
import { useMachineCollection, useMachineCollectionPresenceRows, useMachineCollectionRowPresence } from './useMachineCollection';
import { useGlobalSearchParams, useOpenAppSection, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { MachineCliGlyphs } from '@/components/sessions/new/components/MachineCliGlyphs';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { Item } from '@/components/ui/lists/Item';
import { MachineFleetUpdatesEntry } from '@/components/machines/updates/MachineFleetUpdatesEntry';
import { machineFleetPageHref } from '@/components/machines/page/machinePageHref';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useMachinesSettingsViewModel, type MachinesSettingsViewModel } from '../machinesSettingsViewModel';
import { useActiveMachinePresetCount } from '../managed/useMachinePresets';
import { useMachinePoolProjections } from '@/sync/engine/machines/useMachinePoolProjections';
import { MachinePoolsSection } from '../sections/MachinePoolsSection';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import {
    MACHINES_ADD_ROUTE,
    MACHINES_THIS_COMPUTER_ROUTE,
    filterMachineCollection,
    isMachineCollectionRowSelected,
    machineCollectionHref,
    machineCollectionRowKey,
    machinesIndexHref,
    partitionMachineCollectionRailRows,
    resolveSelectedMachineCollectionKey,
    type MachineCollectionRow,
    type MachineCollectionSection,
} from './machineCollectionModel';
import { recordMachineCollectionVisit, readLastVisitedMachine } from './machineCollectionVisit';
import { useMachineAddOptions, type MachineAddOption } from './useMachineAddOptions';
import { useMachineAddDraftRow } from '@/components/machines/add/useMachineAddFlow';
import { COLLECTION_LIST_SEARCH_THRESHOLD, CollectionDraftRow, CollectionList, CollectionListGroupLabel, CollectionRowOrder, CollectionSkeletonRows, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { CollectionIndexRow } from '@/components/ui/lists/collection/CollectionIndexRow';
import { useRevealSelectedRow } from '@/components/ui/lists/collection/useRevealSelectedRow';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierCollectionListMark } from '@happier-dev/plugin-ui/presentation';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { ManagedMachineReadApprovalNotice } from '../managed/ManagedMachineReadApprovalNotice';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { useMachineResourceFleetAttention } from '@/sync/domains/machines/resources/useMachineResourceFleetAttention';
import { MachineEnrollmentRecoveryLine, MachineListRowSummary, useMachineRowNeedsAttention } from '@/components/machines/summary/MachineListRowSummary';
import { MachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import { useThisComputerServiceSummary } from '../localControl/useThisComputerServiceSummary';

const FIRST_READ = Object.freeze({ kind: 'loading' } as const);

/** The collection offers a search field only once it no longer fits at a glance (the one list threshold). */
const SEARCH_THRESHOLD = COLLECTION_LIST_SEARCH_THRESHOLD;

/** The directory batches known owners; an owner beyond its current page uses the same exact Team reader as detail. */
function readParam(value: string | string[] | undefined): string | null {
    const raw = Array.isArray(value) ? value[0] : value;
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed.length > 0 ? trimmed : null;
}

/** Presence first, as every machine row reads (K1 picker anatomy), then the row's own facts. */
function statusLine(row: MachineCollectionRow, withHost: boolean): string {
    return [row.presence, row.reason, row.ownership, withHost ? row.host : null, withHost && !row.ownership ? row.platformLabel : null].filter(Boolean).join(' · ');
}

function openHref(router: ReturnType<typeof useRouter>, href: string, replace: boolean, tag: string) {
    const result = runGuardedNavigation(() => (replace ? router.replace(href as never) : router.push(href as never)));
    if (result !== true) fireAndForget(result, { tag });
}

/**
 * The Machines collection's "+": the ways this device can add to it (`useMachineAddOptions`). Setup
 * opens the setup wizard; a new pool opens its draft in the collection.
 */
export const AddMachineMenu = React.memo(function AddMachineMenu(props: Readonly<{
    options: readonly MachineAddOption[];
    /** Beside a detail, an option inside the collection replaces the open detail. */
    replaceInCollection: boolean;
    /** Receives the menu's opener, so a main screen's bar "+" opens the same menu as this "+". */
    openerRef?: React.MutableRefObject<(() => void) | null>;
}>) {
    const router = useRouter();
    const [open, setOpen] = React.useState(false);
    const openerRef = props.openerRef;
    const available = props.options.length > 0;
    usePublishPageCreateAction(available ? { label: t('settings.addMachine'), testID: 'settings.machines.addMenu', onPress: () => setOpen(true) } : null);
    React.useEffect(() => {
        if (!openerRef || !available) return;
        openerRef.current = () => setOpen(true);
        return () => { openerRef.current = null; };
    }, [available, openerRef]);
    const items = React.useMemo((): ReadonlyArray<DropdownMenuItem> => props.options.map((option) => ({
        id: option.id,
        title: option.title,
        subtitle: option.subtitle,
    })), [props.options]);
    if (props.options.length === 0) return null;
    return (
        <DropdownMenu
            testID="settings.machines.addMenu"
            open={open}
            onOpenChange={setOpen}
            items={items}
            onSelect={(id) => {
                setOpen(false);
                const option = props.options.find((candidate) => candidate.id === id);
                if (!option) return;
                openHref(router, option.href, option.inCollection && props.replaceInCollection, 'AddMachineMenu.select');
            }}
            placement="bottom"
            popoverAnchorAlign="end"
            matchTriggerWidth={false}
            maxWidthCap={320}
            showCategoryTitles={false}
            popoverPortalWebTarget="body"
            trigger={({ toggle }) => (
                <IconButton
                    testID="settings.machines.addMenu.trigger"
                    shortcutCommandId="session.new"
                    iconName="plus"
                    accessibilityLabel={t('settings.addMachine')}
                    tooltip={t('settings.addMachine')}
                    variant="raised"
                    onPress={toggle}
                />
            )}
        />
    );
});

/**
 * The ways to add a machine as action tiles: the Machines page when there is nothing to list yet,
 * and the Add a machine page.
 */
export const MachineAddOptionTiles = React.memo(function MachineAddOptionTiles(props: Readonly<{
    options: readonly MachineAddOption[];
    testIdPrefix: string;
}>) {
    const router = useRouter();
    if (props.options.length === 0) return null;
    return (
        <SelectionTiles
            variant="action"
            accessibilityLabel={t('settings.addMachine')}
            testIdPrefix={props.testIdPrefix}
            options={props.options.map((option) => ({
                id: option.id,
                title: option.title,
                subtitle: option.subtitle,
                icon: option.icon,
            }))}
            onPress={(id) => {
                const option = props.options.find((candidate) => candidate.id === id);
                if (option) openHref(router, option.href, false, 'MachineAddOptionTiles.press');
            }}
        />
    );
});

/**
 * One machine's row. Memoized on its (key-stable) row so a single Machine's change re-renders one row, not
 * the column; `selected` and the open callback are the only other inputs.
 */
const MachineListRow = React.memo(function MachineListRow(props: Readonly<{
    row: MachineCollectionRow;
    /** The same page the row's press opens: the workspace's open-in-tab/split menu and drag carry it. */
    href: string;
    rail: boolean;
    selected: boolean;
    selectedRef: React.Ref<React.ComponentRef<typeof Pressable>> | undefined;
    onOpen: (row: MachineCollectionRow) => void;
}>) {
    const { theme } = useUnistyles();
    const { rail, selected, selectedRef, onOpen } = props;
    const row = useMachineCollectionRowPresence(props.row);
    const thisComputerMachineId = useThisComputerMachineId();
    const isThisComputer = (row.kind === 'machine' ? row.machineId : row.enrolledMachineId) === thisComputerMachineId;
    const summaryRef = React.useRef<View>(null);
    const quietWord = row.reason ?? row.presenceWord ?? row.ownership;
    // The rail's one word: a native word (Asleep) as the presence owner says it; a machine that is simply offline
    // says Offline, its last-seen time staying in the accessible name and on its page.
    const railWord = row.reason ?? (row.kind === 'managed' || row.presenceSource?.managedPresence ? row.presenceWord
        : row.fleetPresence?.online === false ? t('machineDetailPage.offline') : row.presenceWord) ?? row.ownership;
    // Show required enrollment recovery independently of live resources and presence.
    const needsAttention = useMachineRowNeedsAttention(row.serverId, row.kind === 'machine' ? row.machineId : '');
    const liveSummary = !row.enrollmentRecovery && row.kind === 'machine' && row.online && needsAttention;
    return <WorkspaceDestinationRow href={props.href} entityTitle={row.title}>{actions => (
        rail ? (
            // One line (lab m-defaults rail): the name, then its one word at the row's end. A machine whose live summary
            // is shown keeps that summary on the line beneath; the host and platform stay in the accessible name.
            <Item
                rowRole="catalogRow"
                key={machineCollectionRowKey(row)}
                testID={row.kind === 'managed' ? `settings.machines.managed.${row.serverId}.${row.managedId}` : `settings.machines.row.${row.serverId}.${row.machineId}`}
                title={row.titleParts.name}
                titleQualifier={row.titleParts.hint}
                // One line with or without a qualifier: a wrapping name ("Docker container") drew under its end word.
                titleLines={1}
                detail={liveSummary ? undefined : railWord ?? undefined}
                subtitle={row.enrollmentRecovery ? <MachineEnrollmentRecoveryLine /> : liveSummary ? (
                    <MachineResourceLiveDemand
                        machineKeys={[{ serverId: row.serverId, machineId: row.machineId }]}
                        detail="summary" enabled viewportRef={summaryRef}>
                    {measure => <View ref={summaryRef} collapsable={false} onLayout={measure} style={railRowStyles.line}>
                        <MachineListRowSummary
                            testID={`settings.machines.row.${row.serverId}.${row.machineId}.summary`}
                            serverId={row.serverId}
                            machineId={row.machineId}
                            online={row.online}
                            quietWord={quietWord}
                        />
                    </View>}
                    </MachineResourceLiveDemand>
                ) : undefined}
                accessibilityLabel={[row.title, statusLine(row, true),
                    row.enrollmentRecovery ? t('machineDetailPage.recovery.enrollmentRequired') : null].filter(Boolean).join(', ')}
                icon={(
                    <HappierCollectionListMark rowRole="catalogRow">
                        <Icon name={resolveMachineKindGlyph({ isThisComputer, platform: row.platform })} size={20} color={theme.colors.text.secondary} />
                    </HappierCollectionListMark>
                )}
                selected={selected}
                pressableRef={selected ? selectedRef : undefined}
                density="compact"
                showChevron={false}
                pressableStyle={collectionListStyles.row}
                onPress={() => onOpen(row)}
                onLongPress={actions.openMenu}
            />
        ) : (
            <Item
                rowRole="catalogRow"
                key={machineCollectionRowKey(row)}
                testID={row.kind === 'managed' ? `settings.machines.managed.${row.serverId}.${row.managedId}` : `settings.machines.row.${row.serverId}.${row.machineId}`}
                title={row.title}
                // A Machine's presence is its state line through the one inline Status (UI refinements 2026-11-15 08:57Z).
                subtitle={row.kind === 'managed' ? statusLine(row, !rail) : (
                    <InlineStatus
                        testID={`settings.machines.row.${row.serverId}.${row.machineId}.presence`}
                        tone={row.online ? 'success' : 'muted'}
                        label={statusLine(row, !rail)}
                    />
                )}
                subtitleAccessory={rail || row.kind === 'managed' ? undefined : (
                    <MachineCliGlyphs machineId={row.machineId} serverId={row.serverId} isOnline={row.online} />
                )}
                icon={(
                    <HappierCollectionListMark rowRole="catalogRow">
                        <Icon name={resolveMachineKindGlyph({ isThisComputer, platform: row.platform })} size={20} color={theme.colors.text.secondary} />
                    </HappierCollectionListMark>
                )}
                selected={rail ? selected : undefined}
                density={rail ? 'compact' : undefined}
                showChevron={!rail}
                pressableStyle={rail ? collectionListStyles.row : undefined}
                onPress={() => onOpen(row)}
                onLongPress={actions.openMenu}
            />
        )
    )}</WorkspaceDestinationRow>;
});

/**
 * The Machines collection: this computer (desktop app), the machines of each Home the app shows, then
 * their machine pools. `rail` is the narrow list beside the open detail; `page` is the same list as
 * page sections where no rail shows. Selection comes from the route.
 */
const EMPTY_COLLECTION_GROUPS: MachinesSettingsViewModel['visibleMachineGroups'] = Object.freeze([]);
const EMPTY_MANAGED_BY_SERVER: Readonly<Record<string, never>> = Object.freeze({});

/** Rail-only All machines row: subscribes to fleet attention only when the rail is mounted, never in configuration/page variants. */
const RailAllMachinesRow = React.memo(function RailAllMachinesRow(props: Readonly<{
    selected: boolean;
    onPress: () => void;
}>) {
    const fleetAttention = useMachineResourceFleetAttention();
    const fleetLookCount = React.useMemo(() => new Set([
        ...fleetAttention.needsYou.map(key => JSON.stringify([key.serverId ?? null, key.machineId])),
        ...fleetAttention.look.map(entry => entry.machineKey),
        // The same machines the Overview's sentence counts: failing services need a look too (TH MB-2).
        ...fleetAttention.failingServices,
    ]).size, [fleetAttention]);
    return (
        <CollectionIndexRow
            testID="settings.machines.rail.all"
            detail={fleetLookCount > 0 ? t('machineAttention.listNeedLook', { count: fleetLookCount }) : undefined}
            selected={props.selected}
            onPress={props.onPress}
        />
    );
});

export const MachineCollectionList = React.memo(function MachineCollectionList(props: Readonly<{
    /**
     * `configuration`: only the collection's configuration (defaults, this computer, pools, presets) and its
     * read notices, under All machines where no list stands beside it; All machines lists the machines.
     */
    variant: 'rail' | 'page' | 'configuration';
    viewModel: MachinesSettingsViewModel;
    addOptions: readonly MachineAddOption[];
    /** Optional pre-built collection shared from `AllMachinesIndex` to avoid duplicate `useMachineCollection` work. */
    collection?: ReturnType<typeof useMachineCollection>;
    /** Optional pre-read pool projections shared from parent to avoid duplicate `useMachinePoolProjections` work. */
    poolProjections?: ReturnType<typeof useMachinePoolProjections>;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const pathname = usePathname().replace(/\/+$/, '');
    const params = useGlobalSearchParams<{ serverId?: string | string[] }>();
    const { viewModel, addOptions } = props;
    const isDesktop = isDesktopHost();
    const rail = props.variant === 'rail';
    // Rows stay in the door the list stands in; configuration rows always open in Settings (MPG-2).
    const door = useMachinesDoor();
    const doorRoot = machinesIndexHref(door);
    const onDetailRoute = pathname === doorRoot || pathname.startsWith(`${doorRoot}/`);
    const replaceConfiguration = rail && onDetailRoute && door === 'settings';
    // The fleet pages are the Machines destination's (RULING 11-14 20:24Z): from Settings → Machines they open as that
    // section, so their shell column is Machines; inside the rail door they open in place like any row.
    const openSection = useOpenAppSection();
    const openFleetPage = (page: 'updates' | 'activity' | 'presets') => door === 'settings'
        ? openSection(machineFleetPageHref(page))
        : openHref(router, machineFleetPageHref(page), replaceConfiguration, `MachineCollectionList.${page}`);
    const presetCount = useActiveMachinePresetCount(viewModel.visibleServerIds);
    const selectedKey = rail ? resolveSelectedMachineCollectionKey(pathname, { serverId: readParam(params.serverId) }) : null;

    const [query, setQuery] = React.useState(() => readLastVisitedMachine()?.query ?? '');
    const ownCollection = useMachineCollection(props.collection ? {
        groups: EMPTY_COLLECTION_GROUPS,
        groupedByHome: false,
        managedByServerId: EMPTY_MANAGED_BY_SERVER,
        managedFirstAnswerPending: false,
    } : {
        groups: viewModel.visibleMachineGroups,
        groupedByHome: viewModel.showMachinesGroupedByServer,
        managedByServerId: viewModel.managedByServerId,
        managedFirstAnswerPending: viewModel.managedFirstAnswerPending,
    });
    const unfiltered = props.collection ?? ownCollection;
    const total = unfiltered.count;
    const searchable = total > SEARCH_THRESHOLD;
    const activeQuery = searchable ? query : '';
    const collection = React.useMemo(() => filterMachineCollection(unfiltered, activeQuery), [unfiltered, activeQuery]);

    React.useEffect(() => {
        const selected = collection.sections.flatMap(section => section.rows).find(row => isMachineCollectionRowSelected(selectedKey, row));
        if (selected) recordMachineCollectionVisit({ ...selected, query });
    }, [selectedKey, collection, query]);

    const openMachine = React.useCallback((row: MachineCollectionRow) => {
        recordMachineCollectionVisit({ ...row, query });
        // Beside a detail, switching machines replaces the shown detail instead of stacking history.
        openHref(router, machineCollectionHref(row, door), rail && onDetailRoute, 'MachineCollectionList.openMachine');
    }, [door, onDetailRoute, query, rail, router]);

    // A long fleet opens on its selected machine, not at the top of the column.
    const selectedPresent = rail && collection.sections.some(section => section.rows.some(row => !row.hydrating && isMachineCollectionRowSelected(selectedKey, row)));
    const selectedRowRef = useRevealSelectedRow<React.ComponentRef<typeof Pressable>>(selectedKey, selectedPresent);

    const renderMachineRow = (row: MachineCollectionRow) => {
        if (row.hydrating) return <CollectionSkeletonRows key={machineCollectionRowKey(row)} count={1} rowRole="catalogRow" />;
        const selected = isMachineCollectionRowSelected(selectedKey, row);
        return <MachineListRow key={machineCollectionRowKey(row)} row={row} href={machineCollectionHref(row, door)} rail={rail} selected={selected}
            selectedRef={selected ? selectedRowRef : undefined} onOpen={openMachine} />;
    };

    const thisComputerRow = isDesktop ? (
        <ThisComputerCollectionRow rail={rail} selected={rail && selectedKey === 'thisComputer'} replace={replaceConfiguration} />
    ) : null;

    // Machine defaults (D21) open from the top of the list, above the machines they apply to. Its name alone, as
    // Updates and Activity beside it (owner 11-11: no value; its page says what it governs).
    const defaultsRow = (
        <Item
            rowRole="catalogRow"
            testID="settings.machines.defaults"
            title={t('managedRetention.defaults')}
            icon={(
                <HappierCollectionListMark rowRole="catalogRow">
                    <Icon name="gear" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={rail ? selectedKey === 'defaults' : undefined}
            density={rail ? 'compact' : undefined}
            showChevron={!rail}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            onPress={() => openHref(router, SETTINGS_ROUTES.machineDefaults, replaceConfiguration, 'MachineCollectionList.defaults')}
        />
    );

    // Fleet OS updates (pfc-redesign fUpd) sit under Defaults: one page for every machine's system packages; the
    // entry says how many machines have updates waiting (lab mIdx), as the Overview says how many need a look.
    const updatesRow = (
        <MachineFleetUpdatesEntry
            serverId={viewModel.activeServerId}
            item={{
                rowRole: 'catalogRow',
                testID: 'settings.machines.updates',
                title: t('machineFleetUpdates.title'),
                icon: (
                    <HappierCollectionListMark rowRole="catalogRow">
                        <Icon name="download" size={20} color={theme.colors.text.secondary} />
                    </HappierCollectionListMark>
                ),
                selected: rail ? selectedKey === 'updates' : undefined,
                density: rail ? 'compact' : undefined,
                showChevron: !rail,
                pressableStyle: rail ? collectionListStyles.row : undefined,
                onPress: () => openFleetPage('updates'),
            }}
        />
    );

    // Fleet Activity (pfc-redesign fAct): the history of what ran on these machines; attention stays in Inbox.
    const activityRow = (
        <Item
            rowRole="catalogRow"
            testID="settings.machines.activity"
            title={t('machineFleetActivity.title')}
            icon={(
                <HappierCollectionListMark rowRole="catalogRow">
                    <Icon name="clock" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={rail ? selectedKey === 'activity' : undefined}
            density={rail ? 'compact' : undefined}
            showChevron={!rail}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            onPress={() => openFleetPage('activity')}
        />
    );

    // Readable rows remain visible while a new Machine's own reserved slot waits for its name.
    const loading = (total === 0 && viewModel.isLoadingMachines) || collection.firstAnswerPending;
    const empty = !loading && total === 0;
    const managedReadFailures = readManagedMachineReadFailures(viewModel);
    const renderManagedReadFailures = () => managedReadFailures.map(group => {
        const entry = viewModel.managedInventory?.entries[group.serverId];
        return <SurfaceStateCard key={`managed-read:${group.serverId}`} testID={`settings.machines.managed.read.${group.serverId}`}
            kind={entry?.status === 'denied' ? 'denied' : 'unavailable'} size="line"
            title={entry?.status === 'denied' ? t('managedMachines.detail.readRefused') : t('managedMachines.detail.loadFailed')}
            detail={viewModel.showMachinesGroupedByServer ? group.serverName : undefined}
            diagnosticCode={entry?.errorCode} action={{ label: t('common.retry'), onPress: () => viewModel.managedInventory.refresh() }} />;
    });
    // A Home whose machine list could not be read ends in that fact, not in "no machines" or "Loading…".
    const unreadableGroup = empty
        ? viewModel.visibleMachineGroups.find((group) => group.status === 'error') ?? null
        : null;
    const renderUnreadable = (group: Readonly<{ serverId: string; serverName: string }>, compact: boolean) => (
        <MachineHomeUnreadableRow key={`unreadable:${group.serverId}`} group={group} compact={compact}
            canRetry={group.serverId === viewModel.activeServerId} />
    );
    const noMatches = searchable && query.trim().length > 0 && collection.count === 0;
    // A long list keeps its offline machines under one fold after the ones that can work (real fleets carry
    // dozens of retired or sleeping machines); a short list shows them inline, as the lab's rail does.
    const renderRailSectionRows = (section: MachineCollectionSection, counted: boolean) => {
        return <RailSectionRows section={section} foldOffline={searchable} counted={counted} selectedKey={selectedKey}
            query={query} renderRow={renderMachineRow} />;
    };
    const sectionStatusLabel = (section: MachineCollectionSection): string | undefined => {
        switch (section.status) {
            case 'signedOut': return t('server.signedOut');
            case 'loading': return t('status.connecting');
            case 'error': return t('status.error');
            default: return undefined;
        }
    };
    // Presets open their own table (lab ideas-1118-platform scene 7): one row here, counting the active presets, as
    // Updates and Activity open their pages. The page lists each Home's presets, their images and their notices.
    const presetsRow = (
        <Item
            rowRole="catalogRow"
            testID="settings.machines.presets"
            title={t('machinePresets.short')}
            detail={presetCount > 0 ? String(presetCount) : undefined}
            icon={(
                <HappierCollectionListMark rowRole="catalogRow">
                    <Icon name="copy" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={rail ? selectedKey === 'presets' || selectedKey?.startsWith('preset:') === true
                || selectedKey?.startsWith('presetDraft:') === true : undefined}
            density={rail ? 'compact' : undefined}
            showChevron={!rail}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            onPress={() => openFleetPage('presets')}
        />
    );
    const managedReadApprovals = viewModel.visibleMachineGroups.map(group => <ManagedMachineReadApprovalNotice
        key={group.serverId} serverId={group.serverId} entry={viewModel.managedInventory?.entries[group.serverId]}
        testID={`settings.machines.managed.approval.${group.serverId}`} />);

    if (props.variant === 'configuration') {
        return (
            <>
                {renderManagedReadFailures()}
                {managedReadApprovals}
                <ItemGroup>{defaultsRow}{updatesRow}{activityRow}{presetsRow}{thisComputerRow}</ItemGroup>
                {/* Retired created machines stay recoverable here; All machines lists only the active fleet. */}
                {collection.sections.filter(section => section.archived).map(section => (
                    <ArchivedMachineSection key={section.key} section={section} rail={false}
                        selectedKey={selectedKey} query={searchable ? query : ''} renderRow={renderMachineRow} />
                ))}
                <MachinePoolsSection groups={viewModel.visibleMachineGroups} projections={props.poolProjections} />
            </>
        );
    }

    if (!rail) {
        return (
            <>
                {searchable ? (
                    <CompactSearchField
                        testID="settings.machines.search"
                        value={query}
                        onChangeText={setQuery}
                        placeholder={t('settingsMachines.searchPlaceholder')}
                        placement="page"
                    />
                ) : null}
                <ItemGroup>{defaultsRow}{updatesRow}{activityRow}{presetsRow}{thisComputerRow}</ItemGroup>
                {renderManagedReadFailures()}
                {managedReadApprovals}
                {loading ? (
                    <ItemGroup title={t('settings.machines')}>
                        <ItemLoadStateRows state={FIRST_READ} rows={3} lines={2} accessibilityLabel={t('settings.machines')} />
                    </ItemGroup>
                ) : unreadableGroup ? (
                    <ItemGroup title={t('settings.machines')}>
                        {renderUnreadable(unreadableGroup, false)}
                    </ItemGroup>
                ) : empty && managedReadFailures.length > 0 ? null : empty ? (
                    <ItemGroup
                        title={t('settings.addMachine')}
                        description={t('settingsMachines.addPageDescription')}
                        surface="none"
                    >
                        {/* Pools have their own section below, with its own add row. */}
                        <MachineAddOptionTiles options={addOptions.filter((option) => option.id !== 'pool' && option.id !== 'preset')} testIdPrefix="settings.machines.add" />
                    </ItemGroup>
                ) : collection.sections.map((section) => section.archived ? (
                    <ArchivedMachineSection key={section.key} section={section} rail={false}
                        selectedKey={selectedKey} query={searchable ? query : ''} renderRow={renderMachineRow} />
                ) : (
                    <ItemGroup
                        key={section.key}
                        // One Home: the page title already names the list.
                        title={section.title ?? undefined}
                        description={section.title ? [
                            t('settingsMachines.count', { count: section.rows.length }),
                            sectionStatusLabel(section),
                        ].filter(Boolean).join(' · ') : undefined}
                    >
                        {section.rows.length === 0 && !noMatches && section.status === 'error' ? (
                            renderUnreadable({ serverId: section.serverId, serverName: section.title ?? '' }, false)
                        ) : section.rows.length === 0 ? (
                            <Item
                                title={noMatches ? t('common.noMatches') : t('settingsMachines.emptyTitle')}
                                subtitle={noMatches ? undefined : sectionStatusLabel(section)}
                                showChevron={false}
                                mode="info"
                            />
                        ) : section.rows.map(renderMachineRow)}
                    </ItemGroup>
                ))}
                <MachinePoolsSection groups={viewModel.visibleMachineGroups} projections={props.poolProjections} />
            </>
        );
    }

    return (
        <>
        <CollectionList
            testID="settings.machines.rail"
            // No header count (lab m-defaults rail): each group says how many it lists, and the fleet total (which counts
            // archived creations' enrollments too) belongs to All machines, where it doesn't contradict visible groups.
            title={t('settings.machines')}
            headerAction={<AddMachineMenu options={addOptions} replaceInCollection={replaceConfiguration} />}
            search={searchable ? {
                value: query,
                onChangeText: setQuery,
                placeholder: t('settingsMachines.searchPlaceholder'),
                testID: 'settings.machines.rail.search',
            } : null}
        >
            {/* The fleet first (lab `R`): the Overview is the index of both doors. Defaults head the list, above the
                machines they apply to (lab m-defaults). The rows state their order (Updates draws inside its own leaf),
                so the one list-row rule runs between them. */}
            <CollectionRowOrder followed precedesSelected={selectedKey === 'defaults'}>
                <RailAllMachinesRow
                    selected={selectedKey === 'allMachines'}
                    onPress={() => openHref(router, doorRoot, onDetailRoute, 'MachineCollectionList.allMachines')}
                />
            </CollectionRowOrder>
            <CollectionRowOrder followed precedesSelected={selectedKey === 'updates'}>{defaultsRow}</CollectionRowOrder>
            <CollectionRowOrder followed precedesSelected={selectedKey === 'activity'}>{updatesRow}</CollectionRowOrder>
            <CollectionRowOrder followed={true} precedesSelected={selectedKey === 'presets'}>{activityRow}</CollectionRowOrder>
            <CollectionRowOrder followed={false} precedesSelected={false}>{presetsRow}</CollectionRowOrder>
            {renderManagedReadFailures()}
            {managedReadApprovals}
            {/* The machines are one section (owner 11-11): the one being added, this computer, then the fleet. A first group
                that names itself ("Your machines") heads them; a second "Machines" over it said the same thing (A5). */}
            {/* A search that matched only presets lists them under Presets; no empty Machines heading stands above (TH MB-1). */}
            {collection.sections.find(section => !section.archived)?.title
                || query.trim() && collection.sections.every(section => section.rows.length === 0) ? null
                : <CollectionListGroupLabel testID="settings.machines.rail.machinesLabel" title={t('settings.machines')} />}
            <MachineDraftRow selected={selectedKey === 'machineDraft'} replace={replaceConfiguration} />
            {thisComputerRow}
            {loading ? (
                <CollectionSkeletonRows count={Math.max(3, Math.min(unfiltered.machineCount, 6))} rowRole="catalogRow" />
            ) : unreadableGroup ? (
                renderUnreadable(unreadableGroup, true)
            ) : empty && managedReadFailures.length > 0 ? null : empty ? (
                // On the desktop app "This machine" stands above and says its own state; elsewhere the section
                // says it is empty and leads to adding one.
                thisComputerRow ? null : <MachinesEmptyLine draftSelected={selectedKey === 'machineDraft'} replace={replaceConfiguration} />
            ) : collection.sections.map((section) => section.archived ? (
                <ArchivedMachineSection key={section.key} section={section} rail
                    selectedKey={selectedKey} query={searchable ? query : ''} renderRow={renderMachineRow} />
            ) : (
                <React.Fragment key={section.key}>
                    {/* A group with rows draws its label with them, counting what it lists inline (RailSectionRows). */}
                    {section.title && section.rows.length === 0 ? (
                        <CollectionListGroupLabel level="subgroup" title={section.title}
                            count={collection.sections.length > 1 ? 0 : undefined} />
                    ) : null}
                    {section.rows.length === 0 && !noMatches && section.status === 'error' ? (
                        renderUnreadable({ serverId: section.serverId, serverName: section.title ?? '' }, true)
                    ) : section.rows.length === 0 ? (
                        <Item
                            title={noMatches ? t('common.noMatches') : (sectionStatusLabel(section) ?? t('settingsMachines.emptyTitle'))}
                            density="compact"
                            showChevron={false}
                            mode="info"
                        />
                    ) : renderRailSectionRows(section, collection.sections.length > 1)}
                </React.Fragment>
            ))}
            {/* The column fills top-down: what follows the machines waits for them, so nothing lands above them and moves. */}
            {selectedKey?.startsWith('poolDraft:') ? <MachinePoolDraftRow /> : null}
            {loading ? null : <>
                <MachinePoolsSection groups={viewModel.visibleMachineGroups} variant="rail" selectedKey={selectedKey} query={searchable ? query : ''} projections={props.poolProjections} />
            </>}
        </CollectionList>
        </>
    );
});

/** The Homes whose created-machine inventory could not be read: their notice, not an empty Home. */
export function readManagedMachineReadFailures(viewModel: MachinesSettingsViewModel) {
    return viewModel.visibleMachineGroups.filter(group => {
        const status = viewModel.managedInventory?.entries[group.serverId]?.status;
        return status === 'error' || status === 'denied'
            || (status === 'unsupported' && (viewModel.managedByServerId?.[group.serverId]?.length ?? 0) > 0)
            || viewModel.managedInventory?.accountScopes.get(group.serverId)?.resolution.kind === 'unavailable';
    });
}

/** A Home whose machine list could not be read ends in that fact, with Retry for the focused Home. */
export function MachineHomeUnreadableRow(props: Readonly<{
    group: Readonly<{ serverId: string; serverName: string }>;
    compact: boolean;
    /** Retry reads the focused Home again; another Home recovers through its own connection. */
    canRetry: boolean;
}>) {
    const { executeForPresentation } = useMountedActionExecution(props.group.serverId);
    const retry = React.useCallback(async () => {
        try {
            const result = await executeForPresentation('machines.list', { serverId: props.group.serverId, refresh: true });
            if (result && !result.ok) {
                Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(result, t('common.requestFailed')));
            }
        } catch (error) {
            Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
        }
    }, [executeForPresentation, props.group.serverId]);
    return (
        <Item
            testID="settings.machines.unreadable"
            title={t('settingsMachines.unreadableTitle', { home: props.group.serverName })}
            titleLines={0}
            density={props.compact ? 'compact' : undefined}
            showChevron={false}
            mode="info"
            rightElement={props.canRetry ? (
                <RoundButton
                    testID="settings.machines.unreadable.retry"
                    size="small"
                    display="secondary"
                    title={t('common.retry')}
                    onPress={() => fireAndForget(retry(), { tag: 'MachineCollectionList.retry' })}
                />
            ) : undefined}
        />
    );
}

/** Retired resources remain recoverable without rejoining the active Machines list. */
function ArchivedMachineSection(props: Readonly<{
    section: MachineCollectionSection;
    rail: boolean;
    selectedKey: string | null;
    query: string;
    renderRow: (row: MachineCollectionRow) => React.ReactElement;
}>) {
    const disclosure = <MachineRowsFold testID={`settings.machines.archived.${props.section.serverId}`} title={t('managedCleanup.archiveTitle')}
        rows={props.section.rows} rail={props.rail} selectedKey={props.selectedKey} query={props.query} renderRow={props.renderRow} />;
    return props.rail ? disclosure : <ItemGroup title={props.section.title ?? undefined}>{disclosure}</ItemGroup>;
}

/** The offline fold follows transitions locally; the collection's structure remains subscribed to inventory alone. */
function RailSectionRows(props: Readonly<{
    section: MachineCollectionSection;
    foldOffline: boolean;
    /** Several groups: each label says its count (one group already has its count in the header: say it once). */
    counted: boolean;
    selectedKey: string | null;
    query: string;
    renderRow: (row: MachineCollectionRow) => React.ReactElement;
}>) {
    const rows = useMachineCollectionPresenceRows(props.section.rows);
    const { inline, offline } = partitionMachineCollectionRailRows(rows, props.foldOffline);
    return <>
        {/* A Home's machines are a group inside the Machines section. Its count is what it lists inline, as the
            Machines table counts: the Offline fold below says its own count. */}
        {props.section.title ? <CollectionListGroupLabel level="subgroup" title={props.section.title}
            count={props.counted ? inline.length : undefined} /> : null}
        {/* The Home's machines in drawn order: the one list-row rule runs between them. */}
        <WindowedMachineRailRows rows={inline} selectedKey={props.selectedKey} renderRow={props.renderRow} />
        {offline.length > 0 ? <MachineRowsFold testID={`settings.machines.offline.${props.section.key}`}
            title={t('machineDetailPage.offline')} rows={offline} rail selectedKey={props.selectedKey}
            precedingRows={inline.length} query={props.query} renderRow={props.renderRow} /> : null}
    </>;
}

function WindowedMachineRailRows({ rows, selectedKey, renderRow, precedingRows = 0 }: Readonly<{
    rows: readonly MachineCollectionRow[];
    selectedKey: string | null;
    renderRow: (row: MachineCollectionRow) => React.ReactElement;
    precedingRows?: number;
}>) {
    // Offline rows can render as one line. Use the column's lower bound until the window measures them.
    const rowHeight = HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight;
    return rows.map((row, index) => {
        const key = machineCollectionRowKey(row);
        const next = rows[index + 1];
        return <NearViewportWindow key={key} id={key} testID={`settings.machines.rail.row-window.${key}`}
            pinned={isMachineCollectionRowSelected(selectedKey, row)}
            estimatedTop={(precedingRows + index) * rowHeight} estimatedHeight={rowHeight}>
            <CollectionRowOrder followed={next !== undefined} precedesSelected={next !== undefined && isMachineCollectionRowSelected(selectedKey, next)}>
                {renderRow(row)}
            </CollectionRowOrder>
        </NearViewportWindow>;
    });
}

function MachineRowsFoldCaret(props: Readonly<{ expanded: boolean }>) {
    const { theme } = useUnistyles();
    return <DisclosureCaret expanded={props.expanded} size={ICON_SIZE.xs} />;
}

/**
 * Offline or archived Machine rows with their count. The fold opens for a selection or search.
 */
function MachineRowsFold(props: Readonly<{
    testID: string;
    title: string;
    rows: readonly MachineCollectionRow[];
    rail: boolean;
    selectedKey: string | null;
    query: string;
    renderRow: (row: MachineCollectionRow) => React.ReactElement;
    precedingRows?: number;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    const selected = props.rows.some(row => isMachineCollectionRowSelected(props.selectedKey, row));
    return <ExpandableItem expanded={expanded || selected || props.query.trim().length > 0}
        // In the rail the fold is one more row of the list: no hairline of its own.
        onExpandedChange={setExpanded} {...(props.rail ? { showDivider: false } : {})} header={state => <Item {...state.headerProps}
            testID={props.testID}
            title={props.title} detail={String(props.rows.length)}
            // The rail's row geometry: the caret stands in the mark column, so the title lines up with the names.
            {...(props.rail ? { pressableStyle: collectionListStyles.row, showDivider: false, icon: (
                <HappierCollectionListMark>
                    <MachineRowsFoldCaret expanded={state.expanded} />
                </HappierCollectionListMark>
            ) } : {})}
            // Off the rail the Item draws the canonical disclosure caret itself.
            density={props.rail ? 'compact' : undefined} {...(props.rail ? { showChevron: false } : {})} /> }>
        {/* In the rail the folded rows are a run of the column's rows: they state their order for the one list-row rule. */}
        {props.rail ? <WindowedMachineRailRows rows={props.rows} selectedKey={props.selectedKey}
            precedingRows={props.precedingRows} renderRow={props.renderRow} /> : props.rows.map(props.renderRow)}
    </ExpandableItem>;
}

/**
 * The machine being added (lab `add-flows` M4/M5), at the top of the rail while its form is open or its
 * setup is still running elsewhere: titled by its host once typed, with the live step. Pressing it
 * opens the form again. It reads only the flow's narrow row projection.
 */
const MachineDraftRow = React.memo(function MachineDraftRow(props: Readonly<{ selected: boolean; replace: boolean }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const row = useMachineAddDraftRow();
    if (!row && !props.selected) return null;
    const tone = row?.tone ?? 'draft';
    return (
        <Item
            rowRole="item"
            testID="settings.machines.rail.draft"
            title={row?.title ?? t('machineAdd.newMachine')}
            subtitle={row?.status ? (
                <InlineStatus
                    tone={tone === 'failed' ? 'danger' : tone === 'arrived' ? 'success' : 'info'}
                    pulsing={tone === 'waiting' || tone === 'running'}
                    label={row.status}
                />
            ) : undefined}
            icon={(
                <HappierCollectionListMark>
                    <Icon name="plus" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={props.selected}
            density="compact"
            showChevron={false}
            pressableStyle={collectionListStyles.row}
            onPress={() => openHref(router, MACHINES_ADD_ROUTE, props.replace, 'MachineCollectionList.draft')}
        />
    );
});

/**
 * This computer (desktop app): its row says the background service's state from the one summary owner, so an empty
 * Machines list never claims there is no machine while this one waits to be set up or repaired.
 */
const ThisComputerCollectionRow = React.memo(function ThisComputerCollectionRow(props: Readonly<{
    rail: boolean;
    selected: boolean;
    replace: boolean;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const summary = useThisComputerServiceSummary();
    const needsYou = summary?.needsYou === true;
    return (
        <Item
            rowRole="catalogRow"
            testID="settings.machines.thisComputer"
            title={t('settingsMachines.thisComputerTitle')}
            subtitle={needsYou && summary.title
                ? <InlineStatus testID="settings.machines.thisComputer.attention" tone="warning" label={summary.title} />
                : needsYou ? undefined : t('settingsMachines.thisComputerRowSubtitle')}
            icon={(
                <HappierCollectionListMark rowRole="catalogRow">
                    <Icon name="laptop" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={props.rail ? props.selected : undefined}
            density={props.rail ? 'compact' : undefined}
            showChevron={!props.rail}
            pressableStyle={props.rail ? collectionListStyles.row : undefined}
            onPress={() => openHref(router, MACHINES_THIS_COMPUTER_ROUTE, props.replace, 'MachineCollectionList.thisComputer')}
        />
    );
});

/** An empty Machines section says so and leads to adding one, unless the machine being added already stands there. */
const MachinesEmptyLine = React.memo(function MachinesEmptyLine(props: Readonly<{ draftSelected: boolean; replace: boolean }>) {
    const router = useRouter();
    const draft = useMachineAddDraftRow();
    if (draft || props.draftSelected) return null;
    return (
        <EmptyState testID="settings.machines.rail.empty" layout="line" title={t('settingsMachines.emptyTitle')}
            primaryAction={{ label: t('settings.addMachine'), testID: 'settings.machines.rail.empty.add',
                onPress: () => openHref(router, MACHINES_ADD_ROUTE, props.replace, 'MachineCollectionList.emptyAdd') }} />
    );
});

/** The pool being added, at the top of the rail while its editor is open. */
const MachinePoolDraftRow = React.memo(function MachinePoolDraftRow() {
    const machinePoolDraftTitle = useCollectionDraftTitle();
    const { theme } = useUnistyles();
    return (
        <CollectionDraftRow
            rowRole="item"
            testID="settings.machines.rail.poolDraft"
            titles={machinePoolDraftTitle}
            placeholder={t('machinePools.newPoolTitle')}
            mark={(
                <HappierCollectionListMark>
                    <Icon name="stack" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
        />
    );
});

/** The rail beside a machine's detail. */
export const MachineCollectionRail = React.memo(function MachineCollectionRail() {
    const viewModel = useMachinesSettingsViewModel();
    const poolProjections = useMachinePoolProjections(viewModel.visibleMachineGroups);
    const addOptions = useMachineAddOptions(viewModel.visibleMachineGroups, poolProjections);
    return <MachineCollectionList variant="rail" viewModel={viewModel} addOptions={addOptions} poolProjections={poolProjections} />;
});

const railRowStyles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 },
}));

const stylesheet = StyleSheet.create(() => ({
}));
