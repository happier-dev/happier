import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { createStore, useStore, type StoreApi } from 'zustand';
import { Collection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierPressable, PIECE_GROUP_ORDER, PieceMark, useHappierCollection, type HappierCollectionGroup, type HappierCollectionGrouping, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { describePieceGroup, PIECE_COLUMNS, pieceColumn } from '@/components/work/status/workStatusBuckets';
import { WorkCheck } from '@/components/work/WorkCheck';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';

/** A part of the job inside one column: a phase, a lead with its agents. Entries without one stand together, unnamed. */
export type PieceGroupBoardPart = Readonly<{ key: string; title: string; mark?: React.ReactNode }>;
export type PieceGroupBoardEntry = Readonly<{
    key: string;
    group: PieceGroup;
    /** The column it stands in where that isn't the one of its group (what failed in a Run that is over doesn't wait). */
    column?: PieceGroup;
    /** An agent that belongs to no piece, beside the pieces: the column's number leaves it out and says it in words. */
    aside?: boolean;
}>;
/** `stacked`: the groups under each other in a narrow pane; `tabs`: one group at a time on a phone; `columns`: beside each other. */
export type PieceGroupBoardLayout = 'stacked' | 'tabs' | 'columns';

/** Several finished cards of one part as one: how many, and which came last. */
type Stack<Entry> = Readonly<{ key: string; group: PieceGroup; part: PieceGroupBoardPart | null; last: Entry; count: number; /** All of its part, in every column. */ of: number; aside: boolean }>;
type Row<Entry> = Readonly<{
    key: string;
    group: PieceGroup;
    /** Its part in this column: "Choose" shows while the pointer is on any of its cards. */
    part: string;
    /** The part this row begins, with how many of it there are and how many of them aren't shown. */
    begins?: Readonly<{ part: PieceGroupBoardPart | null; count: number; more: number; keys: readonly string[] }>;
}> & (Readonly<{ entry: Entry; stack?: undefined }> | Readonly<{ stack: Stack<Entry>; entry?: undefined }>);

export type PieceGroupBoardChoosing<Entry> = Readonly<{
    /** "Choose several" is on: a press on a card chooses it. Otherwise it opens the card, and the card's check chooses. */
    several: boolean;
    keys: ReadonlySet<string>;
    toggle: (key: string) => void;
    select: (keys: readonly string[]) => void;
    canChoose: (entry: Entry) => boolean;
}>;

const keyOf = (row: Readonly<{ key: string }>) => row.key;
const groupOf = (row: Readonly<{ group: PieceGroup }>) => row.group;
const columnOf = (entry: PieceGroupBoardEntry) => entry.column ?? pieceColumn(entry.group);
const passThroughScroller = (children: React.ReactNode) => <>{children}</>;
/** These keep their column while nobody is in them; the other groups have one only while there is something in it. */
const LASTING_GROUPS: ReadonlySet<PieceGroup> = new Set(['needs_you', 'working', 'waiting', 'ready_for_review', 'done']);
/** About one card with its gap, and a column's name: only decides when columns begin to scroll by themselves. */
const CARD_ESTIMATE_PX = 66;
const COLUMN_HEADER_PX = 64;
/** What stays above long columns, so the page's own controls and the Board's column names are seen together. */
const PAGE_CHROME_PX = 190;
const COLUMN_MIN_PX = 360;
/** One column by itself: its cards beside each other from this width on. */
const WIDE_CARD_MIN_PX = 208;
/** A few cards are seen at once under each other; from here on a phone shows one group at a time. */
const TABS_MIN = 7;
/** From here on a column shows the first of each part and how many more there are. */
const FULL_COLUMN_MAX = 12;
/** Whole parts are chosen where something can still be done with them. */
const CHOOSE_ALL_COLUMNS: ReadonlySet<PieceGroup> = new Set(['working', 'waiting', 'ready_for_review']);
/** Finished ones lie on one stack for each part from here on. */
const DONE_STACK_MIN = 7;
/** Agents beside the pieces are one stack for each lead from here on. */
const ASIDE_STACK_MIN = 5;

/** How many cards of each part a full column shows. */
function readShownPerPart(parts: number): (index: number) => number {
    return parts > 2 ? index => index === 0 ? 2 : 1 : parts === 2 ? index => index === 0 ? 3 : 2 : () => 5;
}

function groupByPart<Entry extends PieceGroupBoardEntry>(entries: readonly Entry[], partOf: ((entry: Entry) => PieceGroupBoardPart | null) | undefined) {
    const parts = new Map<string, { part: PieceGroupBoardPart | null; entries: Entry[] }>();
    for (const entry of entries) {
        const part = partOf?.(entry) ?? null;
        const found = parts.get(part?.key ?? '');
        if (found) found.entries.push(entry);
        else parts.set(part?.key ?? '', { part, entries: [entry] });
    }
    return [...parts.values()];
}

/** One column's rows, part by part. `whole`: the column stands by itself and shows everything. */
function layOutColumn<Entry extends PieceGroupBoardEntry>(
    group: PieceGroup, entries: readonly Entry[], partOf: ((entry: Entry) => PieceGroupBoardPart | null) | undefined, whole: boolean,
    countPart: (key: string) => number, readAtMs: ((entry: Entry) => number | null | undefined) | undefined, stacksDone: ((entry: Entry) => boolean) | undefined,
): Row<Entry>[] {
    const own = entries.filter(entry => entry.aside !== true);
    const aside = entries.filter(entry => entry.aside === true);
    const lay = (members: readonly Entry[], stacks: boolean, full: boolean): Row<Entry>[] => {
        const parts = groupByPart(members, partOf);
        const shownOf = readShownPerPart(parts.length);
        return parts.flatMap(({ part, entries: all }, index): Row<Entry>[] => {
            const own = `${group}:${part?.key ?? ''}`;
            if (stacks) {
                const key = `stack:${group}:${part?.key ?? ''}:${all[0]!.aside === true}`;
                return [{ key, group, part: own, stack: { key, group, part, last: all.reduce((last, entry) => (readAtMs?.(entry) ?? 0) > (readAtMs?.(last) ?? 0) ? entry : last), count: all.length, of: countPart(part?.key ?? ''), aside: all[0]!.aside === true } }];
            }
            const shown = full ? all.slice(0, shownOf(index)) : all;
            const more = all.length - shown.length;
            const begins = part !== null || more > 0 ? { part, count: all.length, more, keys: all.map(({ key }) => key) } : undefined;
            return shown.map((entry, at) => ({ key: entry.key, group, part: own, entry, ...(at === 0 && begins ? { begins } : {}) }));
        });
    };
    const asideParts = groupByPart(aside, partOf);
    const stacked = whole || group !== 'done' || own.length < DONE_STACK_MIN ? [] : stacksDone === undefined ? own : own.filter(stacksDone);
    const open = stacked.length === 0 ? own : own.filter(entry => !stacked.includes(entry));
    return [
        ...lay(open, false, !whole && own.length > FULL_COLUMN_MAX),
        ...lay(stacked, true, false),
        ...asideParts.flatMap(({ entries: members }) => lay(members, !whole && members.length >= ASIDE_STACK_MIN, false)),
    ];
}

const EMPTY_WORDS = {
    needs_you: 'sessionWork.board.nobodyNeeds', working: 'sessionWork.board.nobodyWorks', waiting: 'sessionWork.board.nothingWaits',
    ready_for_review: 'sessionWork.board.nothingToCheck', done: 'sessionWork.board.nothingDone',
} as const;

/**
 * Work as a Board, wherever it is shown (a Session's Work, the items of a Run): each entry in the group its owner
 * reports, in the one order every Board keeps. A column gets denser by itself: many cards are the first of each part
 * and how many more, finished ones a stack for each part; a press on "more" or a stack opens the column by itself.
 */
export function PieceGroupBoard<Entry extends PieceGroupBoardEntry>(props: Readonly<{
    entries: readonly Entry[];
    layout: PieceGroupBoardLayout;
    /** How a card looks. Its `dense` form and the parts' names are the Board's own. */
    anatomy: CollectionAnatomy<Entry>;
    partOf?: (entry: Entry) => PieceGroupBoardPart | null;
    /** The marks before the columns' names: agents are round, pieces of work square. */
    round?: boolean;
    /** When something last happened with an entry: a stack names the one that came last. */
    readAtMs?: (entry: Entry) => number | null | undefined;
    /** Which finished ones lie on their part's stack once there are many. Omitted: all of them. */
    stacksDone?: (entry: Entry) => boolean;
    /** "36 agents", for a stack. */
    describeCount?: (count: number, aside: boolean) => string;
    /** Entries that are shown together at the head of their column. Beside other columns they have no cards of their own. */
    gathered?: readonly Readonly<{ column: PieceGroup; keys: ReadonlySet<string>; content: React.ReactNode; /** What they are in the column's number, where that isn't each of them. */ count?: number }>[];
    /** Nothing here waits for anything else, so "Waiting" has a column only while there is something in it. */
    hidesEmptyWaiting?: boolean;
    /** On a phone, groups that keep their tab while there is nothing in them. */
    emptyTabs?: readonly PieceGroup[];
    /** Choosing several to act on them together. */
    choosing?: PieceGroupBoardChoosing<Entry>;
    accessibilityLabel?: string;
    onOpen: (entry: Entry) => void;
    testID: string;
}>) {
    const { anatomy, choosing, describeCount, entries, gathered, onOpen, partOf, readAtMs, round = false, stacksDone } = props;
    // A page that keeps its empty tabs says with them what would stand here while nothing does.
    const keepsEmptyTabs = entries.length === 0 && (props.emptyTabs?.length ?? 0) > 0;
    const layout = props.layout === 'tabs' && entries.length < TABS_MIN && !keepsEmptyTabs ? 'stacked' : props.layout;
    const theme = useWorkTheme();
    const hovers = useHoverCapablePrimaryPointer();
    const windowHeight = useWindowDimensions().height;
    const occupied = PIECE_COLUMNS.filter((group) => entries.some((entry) => columnOf(entry) === group));
    const lasting = PIECE_COLUMNS.filter((group) => (LASTING_GROUPS.has(group) && !(props.hidesEmptyWaiting && group === 'waiting')) || occupied.includes(group));
    const tabs = PIECE_COLUMNS.filter((group) => occupied.includes(group) || props.emptyTabs?.includes(group));
    const keepsEmpty = layout === 'columns';
    const [chosenTab, setTab] = React.useState<PieceGroup | null>(null);
    const tab = layout !== 'tabs' ? null : chosenTab !== null && tabs.includes(chosenTab) ? chosenTab : occupied[0] ?? tabs[0] ?? null;
    const [chosenColumn, setColumn] = React.useState<PieceGroup | null>(null);
    const column = tab === null && chosenColumn !== null && occupied.includes(chosenColumn) ? chosenColumn : null;
    // On a phone the chosen group is a page of its own already.
    const only = tab ?? column;
    const nobodyInTab = tab !== null && !occupied.includes(tab);
    const wide = column !== null && layout === 'columns';
    const rows = React.useMemo(() => {
        const byGroup = new Map<PieceGroup, Entry[]>();
        // What went wrong and what could start stand before the others of their column.
        for (const group of PIECE_GROUP_ORDER) for (const entry of entries) {
            if (entry.group !== group || (only === null && gathered?.some(({ content, keys }) => content !== null && keys.has(entry.key)))) continue;
            const members = byGroup.get(columnOf(entry));
            if (members) members.push(entry);
            else byGroup.set(columnOf(entry), [entry]);
        }
        const countByPart = new Map(groupByPart(entries.filter(({ aside }) => aside !== true), partOf).map(({ part, entries: all }) => [part?.key ?? '', all.length]));
        return [...byGroup].flatMap(([group, members]) => only !== null && group !== only ? [] : layOutColumn(group, members, partOf, only !== null, key => countByPart.get(key) ?? 0, readAtMs, stacksDone));
    }, [entries, gathered, only, partOf, readAtMs, stacksDone]);
    const gatheredIn = React.useCallback((group: PieceGroup | null) => gathered?.find(({ column }) => column === group), [gathered]);
    const countGathered = React.useCallback((group: PieceGroup, all: number) => {
        const own = gatheredIn(group);
        return own?.count === undefined ? all : all - own.keys.size + own.count;
    }, [gatheredIn]);
    const shownGroups = (only !== null ? [only] : keepsEmpty ? lasting : occupied).join(' ');
    const groups = React.useMemo((): HappierCollectionGrouping<Row<Entry>> => ({
        axis: PIECE_COLUMNS.filter((group) => shownGroups.split(' ').includes(group)).map((group): HappierCollectionGroup => {
            const members = entries.filter((entry) => columnOf(entry) === group);
            const aside = members.filter((entry) => entry.aside === true).length;
            return {
                key: group,
                title: only !== null ? '' : describePieceGroup(group),
                tone: group === 'needs_you' ? 'attention' : 'neutral',
                mark: group === 'needs_you' && members.length === 0 ? <View style={styles.nobody}><PieceMark state="working" round={round} size={round ? 13 : 18} theme={theme} /></View>
                    : <PieceMark state={group} round={round} size={round ? 13 : 18} theme={theme} />,
                count: countGathered(group, members.length - aside) || aside,
                // Beside other columns the head has no room for them; their own rows below say who they are.
                ...(aside === 0 || aside === members.length || describeCount === undefined || layout === 'columns' ? {} : { description: t('sessionWork.board.andAgents', { agents: describeCount(aside, true) }) }),
                ...(!wide && gatheredIn(group) ? { lead: gatheredIn(group)!.content } : {}),
                ...(group in EMPTY_WORDS ? { emptyStatement: t(EMPTY_WORDS[group as keyof typeof EMPTY_WORDS]) } : {}),
            };
        }),
        groupOf,
        retainEmpty: only !== null ? nobodyInTab : (keepsEmpty || (gathered?.length ?? 0) > 0),
    }), [countGathered, describeCount, entries, gathered, gatheredIn, keepsEmpty, layout, nobodyInTab, only, round, shownGroups, theme, wide]);
    const canChooseKey = React.useMemo(() => new Set(choosing === undefined ? [] : entries.filter(choosing.canChoose).map(({ key }) => key)), [choosing, entries]);
    /** All of these together; where they are chosen already, none of them. */
    const choosePart = React.useCallback((keys: readonly string[], group: PieceGroup) => {
        const able = CHOOSE_ALL_COLUMNS.has(group) ? keys.filter(key => canChooseKey.has(key)) : [];
        if (choosing === undefined || able.length === 0) return undefined;
        return () => choosing.select(able.every(key => choosing.keys.has(key)) ? [...choosing.keys].filter(key => !able.includes(key)) : [...choosing.keys, ...able]);
    }, [canChooseKey, choosing]);
    // Beside the Board's own state: moving the pointer redraws one heading.
    const [pointedPart] = React.useState(() => createStore<string | null>(() => null));
    const boardAnatomy = React.useMemo((): CollectionAnatomy<Row<Entry>> => {
        const ageOf = anatomy.card?.age ?? anatomy.age;
        const factsOf = anatomy.card?.facts ?? anatomy.description;
        const quiet = anatomy.titleQuiet;
        const countOf = (stack: Stack<Entry>) => stack.aside || round ? describeCount?.(stack.count, stack.aside) ?? String(stack.count)
            : stack.count === stack.of ? t('sessionWork.board.all', { count: String(stack.count) })
                : t('workStatus.items.tally', { done: String(stack.count), total: String(stack.of) });
        return {
            glyph: row => row.stack === undefined ? anatomy.glyph(row.entry) : row.stack.part?.mark ?? null,
            title: row => row.stack === undefined ? anatomy.title(row.entry) : row.stack.part?.title ?? countOf(row.stack),
            ...(typeof quiet === 'function' ? { titleQuiet: (row: Row<Entry>) => row.stack === undefined && quiet(row.entry) } : {}),
            accessibilityLabel: row => row.stack === undefined ? anatomy.accessibilityLabel(row.entry)
                : [row.stack.part?.title, countOf(row.stack), describePieceGroup(row.group)].filter(Boolean).join(', '),
            testID: row => row.stack === undefined ? anatomy.testID?.(row.entry) ?? `${props.testID}-card:${row.key}` : `${props.testID}-${row.key}`,
            columnTitles: anatomy.columnTitles,
            card: {
                dense: true,
                stacked: row => row.stack !== undefined,
                age: row => row.stack === undefined ? ageOf?.(row.entry) ?? null : row.stack.part === null ? null
                    : <Text variant="body" style={styles.quiet}>{countOf(row.stack)}</Text>,
                ...(choosing === undefined ? {} : {
                    choice: (row: Row<Entry>) => row.stack !== undefined || !choosing.canChoose(row.entry) ? null : {
                        chosen: choosing.keys.has(row.key),
                        atRest: !hovers,
                        check: <WorkCheck checked={choosing.keys.has(row.key)} name={String(anatomy.title(row.entry))} testID={`${props.testID}-choose:${row.key}`}
                            onPress={() => choosing.toggle(row.key)} />,
                        onHovered: () => pointedPart.setState(row.part, true),
                    },
                }),
                ...(anatomy.card?.headerRight === undefined ? {} : {
                    headerRight: (row: Row<Entry>) => row.stack === undefined ? anatomy.card?.headerRight?.(row.entry) : null,
                }),
                help: row => row.stack === undefined ? anatomy.card?.help?.(row.entry) : undefined,
                facts: row => row.stack === undefined ? factsOf?.(row.entry) ?? null : (
                    <View style={styles.stackFacts}>
                        {round || row.stack.aside ? null : <View style={styles.stackMarks}>{Array.from({ length: row.stack.count }, (_, index) => (
                            <PieceMark key={index} state={row.group} size={row.stack.count > 60 ? 7 : row.stack.count > 8 ? 13 : 22} theme={theme} />
                        ))}</View>}
                        <Text variant="meta" numberOfLines={1} style={styles.quiet}>{t('sessionWork.board.last', { name: String(anatomy.title(row.stack.last)) })}</Text>
                    </View>
                ),
                above: row => row.begins === undefined ? null
                    : <PartHeading {...row.begins} first={rows.find(candidate => candidate.group === row.group) === row} testID={`${props.testID}-more:${row.group}:${row.begins.part?.key ?? ''}`}
                        onMore={() => setColumn(row.group)} onChoose={choosePart(row.begins.keys, row.group)} chooseAtRest={layout !== 'columns'} own={row.part} pointedPart={pointedPart} />,
            },
        };
    }, [anatomy, choosePart, choosing, describeCount, hovers, layout, pointedPart, props.testID, round, rows, theme]);
    const onOpenChange = React.useCallback((key: string | null) => {
        const row = rows.find((candidate) => candidate.key === key);
        if (row?.entry && choosing?.several && choosing.canChoose(row.entry)) choosing.toggle(row.key);
        else if (row?.entry) onOpen(row.entry);
        else if (row?.stack) setColumn(row.group);
    }, [choosing, onOpen, rows]);
    const model = useHappierCollection({ items: rows, keyOf, groups, selection: 'none', openKey: null, onOpenChange });
    const height = React.useMemo(() => {
        if (layout !== 'columns' || only !== null) return undefined;
        const counts = new Map<PieceGroup, number>();
        for (const { group } of rows) counts.set(group, (counts.get(group) ?? 0) + 1);
        const longest = COLUMN_HEADER_PX + CARD_ESTIMATE_PX * Math.max(0, ...counts.values());
        const room = Math.max(COLUMN_MIN_PX, windowHeight - PAGE_CHROME_PX);
        return longest > room ? room : undefined;
    }, [layout, only, rows, windowHeight]);
    const columnEntries = column === null ? [] : entries.filter((entry) => columnOf(entry) === column);
    const chooseColumn = column === null ? undefined : choosePart(columnEntries.map(({ key }) => key), column);
    return (
        <CoreCollectionScope renderPageScroller={passThroughScroller}>
            {tab === null ? null : (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs} testID={`${props.testID}-tabs`}>
                    <SegmentedTabBar presentation="plain" segmentSizing="content" testIDPrefix={`${props.testID}-tab`}
                        accessibilityLabel={props.accessibilityLabel ?? t('sessionWork.view.board')}
                        tabs={tabs.map((group) => {
                            const members = entries.filter((entry) => columnOf(entry) === group);
                            const count = String(countGathered(group, members.filter(({ aside }) => aside !== true).length) || members.length);
                            return group === 'needs_you' ? { id: group, label: describePieceGroup(group), count, countTone: 'warning' as const }
                                : { id: group, label: `${describePieceGroup(group)} ${count}` };
                        })}
                        activeTabId={tab} onSelectTab={setTab} />
                </ScrollView>
            )}
            {column === null ? null : (
                <View style={styles.oneColumn}>
                    <RoundButton size="small" display="secondary" title={t('sessionWork.board.allColumns')} testID={`${props.testID}-all-columns`}
                        leading={<Icon name="arrow-left" size={14} color={theme.colors.text} />} onPress={() => setColumn(null)} />
                    <Text variant="body" emphasis="semiBold" accessibilityRole="header">{describePieceGroup(column)}</Text>
                    <Text variant="body" style={styles.quiet}>{columnEntries.length}</Text>
                    <View style={styles.grow} />
                    {chooseColumn === undefined ? null : <RoundButton size="small" display="inverted" title={t('stepIn.selectAll', { count: columnEntries.length })}
                        testID={`${props.testID}-choose-all`} onPress={chooseColumn} />}
                </View>
            )}
            <View testID={`${props.testID}-scope`} onPointerLeave={() => pointedPart.setState(null, true)} style={[layout === 'columns' ? styles.columns : tab !== null ? styles.underTabs : null, layout === 'columns' && !wide ? styles.ruled : null, height === undefined ? null : { height }]}>
                {wide && gatheredIn(only) ? <View style={styles.gathered}>{gatheredIn(only)!.content}</View> : null}
                <Collection
                    model={model}
                    anatomy={boardAnatomy}
                    accessibilityLabel={props.accessibilityLabel ?? t('sessionWork.view.board')}
                    presentation={wide ? 'grid' : 'board'}
                    {...(wide ? { minCardWidth: WIDE_CARD_MIN_PX } : { boardLayout: layout === 'columns' ? 'columns' as const : 'stacked' as const })}
                    detail="none"
                    {...(height === undefined ? { scroll: 'page' as const } : {})}
                    minListWidth={240}
                    minDetailWidth={0}
                    preferredListRatio={1}
                    testID={props.testID}
                />
            </View>
        </CoreCollectionScope>
    );
}

/** The name of the part that begins here, how many it has, and the way to choose them or to those that aren't shown. */
function PartHeading(props: Readonly<{
    part: PieceGroupBoardPart | null; count: number; more: number; first: boolean; onMore: () => void; testID: string;
    onChoose: (() => void) | undefined;
    /** Beside other columns the way to choose appears with the pointer. */
    chooseAtRest: boolean;
    /** This part, and the one the pointer is on. */
    own: string; pointedPart: StoreApi<string | null>;
}>) {
    const theme = useWorkTheme();
    const { own, pointedPart } = props;
    const pointed = useStore(pointedPart, part => part === own);
    return (
        <View onPointerEnter={() => pointedPart.setState(own, true)} style={[styles.part, props.first ? null : styles.laterPart]}>
            {props.part === null ? null : <Text variant="meta" emphasis="medium" numberOfLines={1} accessibilityRole="header" style={styles.partTitle}>{props.part.title}</Text>}
            {props.part === null ? null : <Text variant="meta" style={styles.partCount}>{props.count}</Text>}
            <View style={styles.grow} />
            {props.onChoose === undefined ? null : (
                <HappierPressable accessibilityRole="button" accessibilityLabel={t('stepIn.selectAll', { count: props.count })} onPress={props.onChoose}
                    testID={`${props.testID}:choose`} hitSlop={8}
                    style={state => [styles.more, props.chooseAtRest || pointed || state.focused ? null : styles.unseen]}>
                    {props.more > 0 ? <Icon name="check-square" size={15} color={theme.colors.secondaryText} />
                        : <Text variant="meta" emphasis="medium" style={styles.quiet}>{t('stepIn.select')}</Text>}
                </HappierPressable>
            )}
            {props.more === 0 ? null : (
                <HappierPressable accessibilityRole="button" onPress={props.onMore} testID={props.testID} hitSlop={8} style={styles.more}>
                    <Text variant="meta" emphasis="medium" style={styles.quiet}>{t('sessionWork.board.more', { count: String(props.more) })}</Text>
                    <Icon name="caret-right" size={12} color={theme.colors.secondaryText} />
                </HappierPressable>
            )}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // Out of the line too: the part's name keeps its room until the pointer comes.
    unseen: { opacity: 0, position: 'absolute', right: 0, pointerEvents: 'none' },
    tabs: { paddingHorizontal: theme.space.s16 },
    // A Board's cards stand in from its edges: here they start where the page's text does and scroll out to its border.
    // On a page that is taller than its cards, the columns go down to its end.
    columns: { flexGrow: 1, marginHorizontal: -theme.space.s16 },
    ruled: { borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    oneColumn: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52 },
    quiet: { color: theme.colors.text.secondary },
    nobody: { opacity: 0.4 },
    underTabs: { marginTop: -14 },
    gathered: { paddingHorizontal: theme.space.s16, paddingVertical: 6, maxWidth: 452 },
    grow: { flex: 1 },
    part: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 26, paddingHorizontal: 6 },
    laterPart: { marginTop: 7 },
    partTitle: { color: theme.colors.text.secondary, flexShrink: 1 },
    partCount: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
    more: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 24, paddingLeft: 6, borderRadius: 6 },
    stackFacts: { flex: 1, minWidth: 0, gap: 6 },
    stackMarks: { flexDirection: 'row', flexWrap: 'wrap', gap: 3 },
}));
