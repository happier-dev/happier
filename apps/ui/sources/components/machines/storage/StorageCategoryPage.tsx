import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';
import type { HappierStorageCategoryIdV1, MachineStorageCategoryListResultV1, MachineStoragePolicyV1, StorageCategoryGroupV1, StorageItemV1, TrashEntryV1 } from '@happier-dev/protocol/storage/storageV1';

import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { segmentVirtualizedRows, type VirtualizedRowSegment } from '@/components/ui/lists/virtualizedRowSegments';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { useMachineStorageCategory } from '@/sync/domains/machines/storage/useMachineStorageCategory';
import { useMachineStorageSummary } from '@/sync/domains/machines/storage/useMachineStorageSummary';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { MACHINE_PAGE_COLUMN, useMachinePageListHost } from '@/components/machines/page/machinePageContext';
import { useMachineTabCompactLayout } from '@/components/machines/page/useMachineTabCompactLayout';
import { formatStorageDay } from './storageCategoryText';
import { describeStorageVerdict, storageCategoryTitle, storageEvidenceLabel } from './storageReasonPresentation';
import { StorageItemRow } from './StorageItemRow';
import { describeStorageFailure, type StorageCategory } from './storageViewModel';
import { useMachineTabFacts } from '@/components/machines/page/useMachineTabFacts';
import { useMachineStorageCleanup } from '@/sync/domains/machines/storage/useMachineStorageCleanup';
import { useStorageCollect, type StorageCollectController } from './StorageCollectToggle';
import { StorageSayLine } from '@/components/storage/StorageSayLine';
import type { MachineStorageResult } from '@/sync/domains/machines/storage/machineRpc';
import { confirmStorageTrashEffect, StorageTrashEmptyButton, StorageTrashPutBackButton } from './StorageTrashEmptyButton';
import { StoragePageHead } from './StoragePageHead';
import { StorageRestoreRecovery, useTrackedRestoreRefusals } from './StorageRestoreRecovery';
import { StoragePileDock } from './StoragePileDock';
import { StoragePolicyNotice } from './StoragePolicyNotice';
import { StorageReadNotice } from './StorageReadNotice';

/**
 * One kind's page (plan 40 STO-6, lab `rs` SUB): a back link, the kind's name, one sentence, one list
 * in the shared row anatomy — biggest first, each with why it stays or can go. Happier's Trash lists
 * what was moved there, hatched, with where it came from, with Put back and Empty now; other rows collect
 * into the pile.
 *
 * A machine can hold more than a hundred thousand session folders and the page lists every one, so it is one
 * virtualized sequence, as Suggestions: each sheet is cut into segments of rows and only those near the viewport
 * mount. The machine page hands this page its scroll (`useMachinePageListHost`), so there is one scroller.
 */
export const StorageCategoryPage = React.memo(function StorageCategoryPage(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    categoryId: HappierStorageCategoryIdV1;
    onBack: () => void;
    onOpenAdminAccess?: () => void;
}>) {
    const { homeDir } = useMachineTabFacts(props.serverId, props.machineId);
    const summary = useMachineStorageSummary({ machineId: props.machineId, serverId: props.serverId });
    const offline = summary.offline;
    const collect = useStorageCollect({ serverId: props.serverId, machineId: props.machineId, readOnly: offline });
    const cleanup = useMachineStorageCleanup({ machineId: props.machineId, serverId: props.serverId });
    const rowActions = React.useMemo((): CategoryRowActions => ({ collect: offline ? null : collect,
        putBack: offline ? null : (entryId: string) => cleanup.restore({ entryIds: [entryId] }) }), [cleanup, collect, offline]);
    const layout = useMachineTabCompactLayout();
    const host = useMachinePageListHost();
    const category = useMachineStorageCategory({ machineId: props.machineId, serverId: props.serverId, categoryId: props.categoryId });
    const refusals = useTrackedRestoreRefusals(cleanup.restoreOutcomes, { entries: category.page?.trashEntries ?? [] });
    const policy = useMachineResourcesPolicy({ serverId: props.serverId, machineId: props.machineId }).policy?.storage ?? null;
    const trashEmptiesAt = summary.summary?.trash.emptiesNextAt ?? null;
    const title = storageCategoryTitle(props.categoryId);
    const segments = useCategorySegments(category.page);
    const largest = React.useMemo(() => readPageLargest(category.page), [category.page]);
    const trash = props.categoryId === 'trash';
    const sheetHead: CategorySheetHead | null = trash && category.page ? {
        action: !offline && (category.page.trashEntries?.length ?? 0) > 0
            // The page is the Trash: its one Empty now, and the last move's Undo while it can still be undone
            // (the dock leaves the Trash summary to this page).
            ? <View style={styles.trashActions}>
                {cleanup.receipt?.kind === 'applied' && cleanup.receipt.result.mode === 'trash' ? (
                    <TextLinkButton testID="machine-storage-trash-undo" label={t('machineStorage.pile.undoLastMove')}
                        onPress={() => confirmStorageTrashEffect(t('machineStorage.pile.undoLastMove'), cleanup.undo())} />
                ) : null}
                <StorageTrashEmptyButton testID="machine-storage-trash-empty-all"
                    onEmpty={() => cleanup.empty({ entryIds: category.page?.trashEntries?.map(entry => entry.entryId) ?? [] })} />
            </View>
            : undefined,
        recovery: refusals.ids.length > 0 ? (
            <StorageRestoreRecovery placement="list" ids={refusals.ids} entries={refusals.entries} outcomes={cleanup.restoreOutcomes}
                homeDir={homeDir} compact={layout.compact} onPutBackBeside={offline ? null : (entryId) => confirmStorageTrashEffect(t('machineStorage.page.putBackBeside'), cleanup.putBackBeside(entryId))} onDone={refusals.dismiss} />
        ) : null,
    } : null;
    const view = React.useMemo((): CategoryView => ({ trash, largest, homeDir, compact: layout.compact, actions: rowActions, sheetHead }),
        [homeDir, largest, layout.compact, rowActions, sheetHead, trash]);
    const header = (
        <>
            {host?.chrome}
            <StoragePageHead title={title} onBack={props.onBack}>
                {category.category ? <CategorySentence category={category.category} policy={policy} trashEmptiesAt={trashEmptiesAt} /> : null}
            </StoragePageHead>
            <StorageReadNotice issues={category.page?.incomplete} onRetry={category.retry} onOpenRemedy={props.onOpenAdminAccess} />
            {category.page ? null : category.offline ? (
                // Offline wins over a failed or unreported read: the machine is away, nothing to retry yet.
                <ItemGroup>
                    <SurfaceStateCard testID="machine-storage-page-offline" kind="unavailable" size="line"
                        title={t('machineStorage.states.offlineTitle', { machine: props.machineName })}
                        reason={t('machineStorage.states.offlineReason')} />
                </ItemGroup>
            ) : category.status === 'policy_unavailable' ? (
                <StoragePolicyNotice onRetry={category.retry} />
            ) : category.status === 'error' || category.status === 'not_reported' ? (
                <ItemGroup>
                    <SurfaceStateCard testID="machine-storage-page-error" kind={category.status === 'error' ? 'error' : 'unavailable'} size="line"
                        title={category.status === 'error' ? t('machineStorage.page.error') : t('machineStorage.states.notReported', { machine: props.machineName })}
                        {...describeStorageFailure(category.failure)}
                        action={category.status === 'error' && !category.offline ? { label: t('machineStorage.tryAgain'), onPress: category.retry, testID: 'machine-storage-page-retry' } : undefined} />
                </ItemGroup>
            ) : (
                <CategoryPageLoading />
            )}
        </>
    );

    return (
        <View testID={`machine-storage-page-${props.categoryId}`} onLayout={layout.onLayout} style={styles.page}>
            <CategoryViewContext.Provider value={view}>
                <VirtualizedItemList
                    testID="machine-storage-page-list"
                    pageColumn={MACHINE_PAGE_COLUMN}
                    data={segments}
                    keyExtractor={categorySegmentKey}
                    renderItem={renderCategorySegment}
                    ListHeaderComponent={header}
                    // The pile stays on screen over the list, at the page column's width, however far the list is scrolled.
                    bottomOverlay={summary.summary && summary.status !== 'policy_unavailable' ? (
                        <StoragePileDock serverId={props.serverId} machineId={props.machineId} machineName={props.machineName} capacityKey={summary.key}
                            summary={summary.summary} compact={layout.compact} readOnly={offline} omitTrashReceipt={trash} />
                    ) : null}
                    refreshControl={host?.refreshControl}
                    keyboardShouldPersistTaps="handled"
                    estimatedItemSize={CATEGORY_ROWS_PER_SEGMENT * 60}
                />
            </CategoryViewContext.Provider>
        </View>
    );
});

type CategoryRowActions = Readonly<{ collect: StorageCollectController | null; putBack: ((entryId: string) => Promise<MachineStorageResult<unknown>>) | null }>;
/** What the Trash's sheet carries above its rows. */
type CategorySheetHead = Readonly<{ action: React.ReactElement | undefined; recovery: React.ReactElement | null }>;
type CategoryView = Readonly<{
    trash: boolean;
    largest: number;
    homeDir: string | undefined;
    compact: boolean;
    actions: CategoryRowActions;
    sheetHead: CategorySheetHead | null;
}>;
/** What every row reads beside its own item, so a tick redraws the mounted rows and leaves the list's data alone. */
const CategoryViewContext = React.createContext<CategoryView | null>(null);

/** "17.6 GB of caches. Tools download or rebuild all of it when they need it. 17.0 GB can go." */
function CategorySentence(props: Readonly<{ category: StorageCategory; policy: MachineStoragePolicyV1 | null; trashEmptiesAt: number | null }>) {
    const { category, policy } = props;
    const { categoryId } = category;
    // Agent sessions have their own page.
    if (categoryId === 'agentSessions') return null;
    const size = formatMachineBytes(category.size.allocatedBytes, 'storage');
    const lead = t(`machineStorage.page.lead.${categoryId}`, { size, count: category.count });
    const about = ((): string => {
        switch (categoryId) {
            case 'logs': {
                const days = policy?.logRetentionDays;
                return days === null ? t('machineStorage.page.about.logsKeptForever') : t('machineStorage.page.about.logsKeptDays', { days: days ?? 30 });
            }
            case 'trash':
                return props.trashEmptiesAt !== null ? t('machineStorage.page.about.trashOn', { date: formatStorageDay(props.trashEmptiesAt) })
                    : policy?.trashEmptyAfterDays === null ? t('machineStorage.page.about.trashNever')
                        : t('machineStorage.page.about.trashAfter', { days: policy?.trashEmptyAfterDays ?? 7 });
            default:
                return t(`machineStorage.page.about.${categoryId}`);
        }
    })();
    const canGo = categoryId !== 'trash' && category.canGoBytes > 0
        ? t('machineStorage.page.canGo', { amount: formatMachineBytes(category.canGoBytes, 'storage') }) : null;
    return (
        <StorageSayLine testID="machine-storage-page-sentence" lead={lead} text={[about, canGo].filter(Boolean).join(' ')} />
    );
}

function readPageLargest(page: MachineStorageCategoryListResultV1 | null): number {
    if (!page) return 0;
    let largest = 0;
    for (const item of page.items) largest = Math.max(largest, item.size.allocatedBytes);
    for (const entry of page.trashEntries ?? []) largest = Math.max(largest, entry.size.allocatedBytes);
    return largest;
}

function describeItemEvidence(item: StorageItemV1, homeDir: string | undefined): string {
    const parts = item.evidence.length > 0 ? item.evidence.map(storageEvidenceLabel) : [formatPathRelativeToHome(item.path, homeDir)];
    if (item.lastUsedAt !== undefined) parts.push(t('machineStorage.page.used', { when: formatRelativeTime(item.lastUsedAt) }));
    else if (item.lastChangedAt !== undefined) parts.push(t('machineStorage.page.changed', { when: formatRelativeTime(item.lastChangedAt) }));
    return parts.join(' · ');
}

function describeTrashEvidence(entry: TrashEntryV1, homeDir: string | undefined): string {
    return formatPathRelativeToHome(entry.originalPath, homeDir);
}

type CategorySheetRows =
    | Readonly<{ kind: 'items'; rows: readonly StorageItemV1[] }>
    /** Happier's Trash lists what was moved there; its catalogue items are the same bytes. */
    | Readonly<{ kind: 'entries'; rows: readonly TrashEntryV1[] }>;
/** One sheet of the page: a group the machine made, or the whole kind. */
type CategorySheet = Readonly<{ key: string; title?: string; content: CategorySheetRows }>;
/** One piece of the page's recycled sequence: a run of a sheet's rows. Only a titled group has lines between its rows. */
type CategorySegment = Readonly<{ key: string; title?: string; ruled: boolean }> & (
    /** `sheet` is the whole sheet: a range tick reaches past this run. */
    | Readonly<{ kind: 'items'; run: VirtualizedRowSegment<StorageItemV1>; sheet: readonly StorageItemV1[] }>
    | Readonly<{ kind: 'entries'; run: VirtualizedRowSegment<TrashEntryV1> }>);

/** A sheet's rows per recycled segment: one continuous piece of it. */
const CATEGORY_ROWS_PER_SEGMENT = 12;
/** A sheet without rows still says so. */
const EMPTY_RUN = { items: [], first: true, last: true } as const;

const biggestFirst = (a: StorageItemV1 | TrashEntryV1, b: StorageItemV1 | TrashEntryV1) => b.size.allocatedBytes - a.size.allocatedBytes;

/** The page's rows in display order, sorted and cut once per page the machine answered. */
function useCategorySegments(page: MachineStorageCategoryListResultV1 | null): readonly CategorySegment[] {
    const language = usePreferredLanguage();
    return React.useMemo(() => {
        if (!page) return [];
        const sheets: readonly CategorySheet[] = page.groups?.length && page.categoryId !== 'trash' ? groupCategorySheets(page)
            : [{ key: 'all', content: page.categoryId === 'trash' && page.trashEntries?.length
                ? { kind: 'entries', rows: page.trashEntries.slice().sort(biggestFirst) }
                : { kind: 'items', rows: page.items.slice().sort(biggestFirst) } }];
        return sheets.flatMap(({ key, title, content }): CategorySegment[] => {
            const place = (index: number) => ({ key: `${key}:${index}`, ruled: title !== undefined, ...(index === 0 && title !== undefined ? { title } : {}) });
            if (content.kind === 'entries') return segmentVirtualizedRows(content.rows, CATEGORY_ROWS_PER_SEGMENT)
                .map((run, index) => ({ ...place(index), kind: 'entries', run }));
            const runs = content.rows.length ? segmentVirtualizedRows(content.rows, CATEGORY_ROWS_PER_SEGMENT) : [EMPTY_RUN];
            return runs.map((run, index) => ({ ...place(index), kind: 'items', run, sheet: content.rows }));
        });
    }, [language, page]);
}

const categorySegmentKey = (segment: CategorySegment) => segment.key;
const renderCategorySegment = ({ item }: Readonly<{ item: CategorySegment }>) => <CategorySegmentRows segment={item} />;

const CategorySegmentRows = React.memo(function CategorySegmentRows({ segment }: Readonly<{ segment: CategorySegment }>) {
    const view = React.useContext(CategoryViewContext)!;
    const { collect, putBack } = view.actions;
    const { first, last } = segment.run;
    const head = first ? view.sheetHead : null;
    return (
        <ItemGroup virtualizedSegment={{ first, last }} title={segment.title} action={head?.action}>
            {head?.recovery}
            {segment.kind === 'entries' ? segment.run.items.map(entry => (
                <StorageItemRow key={entry.entryId} testID={`machine-storage-trash-${entry.entryId}`} title={entry.title}
                    evidence={describeTrashEvidence(entry, view.homeDir)} bytes={entry.size.allocatedBytes} atLeast={entry.size.atLeast}
                    largest={view.largest} hatched chip={null} compact={view.compact} showDivider={segment.ruled}
                    trailing={putBack && entry.restorable ? <StorageTrashPutBackButton testID={`machine-storage-trash-${entry.entryId}-put-back`}
                        onPutBack={() => putBack(entry.entryId)} /> : undefined} />
            )) : segment.run.items.map(item => (
                <StorageItemRow key={item.itemId} testID={`machine-storage-item-${item.itemId}`} title={item.title}
                    evidence={describeItemEvidence(item, view.homeDir)} bytes={item.size.allocatedBytes} atLeast={item.size.atLeast}
                    largest={view.largest} hatched={view.trash} chip={describeStorageVerdict(item)}
                    compact={view.compact} showDivider={segment.ruled}
                    freesBytes={item.size.freesBytes}
                    collect={collect && !view.trash ? collect.rowProps(item, segment.sheet) : undefined} />
            ))}
            {segment.kind === 'items' && segment.sheet.length === 0 ? (
                <SurfaceStateCard testID="machine-storage-page-empty" kind="empty" size="line" title={t('machineStorage.page.empty')} />
            ) : null}
        </ItemGroup>
    );
});

function storageCategoryGroupTitle(group: StorageCategoryGroupV1): string {
    switch (group.id) {
        case 'stopped': return group.olderThanDays ? t('machineStorage.page.groups.stopped', { days: group.olderThanDays }) : t('machineStorage.page.groups.stoppedAny');
        case 'old': return group.olderThanDays ? t('machineStorage.page.groups.old', { days: group.olderThanDays }) : t('machineStorage.page.groups.oldAny');
        case 'recent': return t('machineStorage.page.groups.recent');
    }
}

/**
 * A kind's page grouped the way the machine groups it (lab SUB: "Stopped over 30 days ago" / "Recent or
 * running"), in the machine's order, each biggest first; anything the machine left ungrouped reads last.
 * Shift ranges stay inside one group.
 */
function groupCategorySheets(page: MachineStorageCategoryListResultV1): readonly CategorySheet[] {
    const byId = new Map(page.items.map(item => [item.itemId, item]));
    const grouped = new Set<string>();
    const sheets = (page.groups ?? []).map((group) => {
        const rows = group.itemIds.flatMap(id => { const item = byId.get(id); if (item) grouped.add(id); return item ? [item] : []; }).sort(biggestFirst);
        return { key: group.id, title: storageCategoryGroupTitle(group), content: { kind: 'items' as const, rows } };
    });
    const rest = page.items.filter(item => !grouped.has(item.itemId)).sort(biggestFirst);
    return [...sheets, { key: 'other', title: t('machineStorage.page.groups.other'), content: { kind: 'items' as const, rows: rest } }]
        .filter(sheet => sheet.content.rows.length > 0);
}

function CategoryPageLoading() {
    const { theme } = useUnistyles();
    const color = theme.colors.surface.skeleton;
    return (
        <ItemGroup>
            <View testID="machine-storage-page-loading" accessibilityLabel={t('machineStorage.page.loading')} accessibilityRole="progressbar">
                {Array.from({ length: 4 }, (_, index) => (
                    <View key={index} style={styles.skeletonRow}>
                        <HappierSkeletonBlock color={color} width="40%" height={14} />
                        <HappierSkeletonBlock color={color} width="60%" height={12} />
                    </View>
                ))}
            </View>
        </ItemGroup>
    );
}

const styles = StyleSheet.create(() => ({
    page: {
        flex: 1,
        minHeight: 0,
    },
    trashActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 16,
    },
    skeletonRow: {
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 14,
    },
}));
