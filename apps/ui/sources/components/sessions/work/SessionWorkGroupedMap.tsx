import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable, PIECE_GROUP_ORDER, PieceMark, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

import { canChooseWork } from './workBoardEntries';
import { renderWorkTime } from './workTime';
import { presentWorkItem } from './WorkItemRow';
import { WorkPieceMarks } from './WorkPieceRow';
import { useWorkSelection } from './workSelection';
import type { WorkMapAgent, WorkMapGroup } from './workMapGroups';
import type { WorkPiece } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';

/** From this width on the groups stand beside each other; below it one of them at a time. */
const WIDE_MIN_PX = 700;
const GROUP_MIN_PX = 300;
const GROUP_GAP_PX = 24;
/** How far the lines run from whoever leads down to the groups. */
const WIRE_PX = 68;
const NARROW_WIRE_PX = 24;
/** Up to here every agent has its name beside its mark. */
const NAMED_JOB_MAX = 36;
const NAMED_GROUP_MAX = 14;
const COUNTS_SHOWN = 3;

const COUNT_WORDS = {
    needs_you: 'needsYou', failed: 'failed', working: 'working', ready_for_review: 'toReview', done: 'done', waiting: 'waiting', stopped: 'stopped',
} as const;
type CountedState = keyof typeof COUNT_WORDS;
/** Its words begin with whoever asks; the bar is as full as the job is. */
const WORD_ORDER: readonly CountedState[] = PIECE_GROUP_ORDER.filter((group): group is CountedState => group in COUNT_WORDS);
const BAR_ORDER: readonly CountedState[] = ['done', 'ready_for_review', 'working', 'needs_you', 'failed', 'waiting', 'stopped'];
const countedAs = (state: PieceGroup): CountedState => state === 'can_start' ? 'waiting' : state === 'canceled' ? 'stopped' : state;

function countStates(agents: readonly WorkMapAgent[]): ReadonlyMap<CountedState, number> {
    const counts = new Map<CountedState, number>();
    for (const { state } of agents) counts.set(countedAs(state), (counts.get(countedAs(state)) ?? 0) + 1);
    return counts;
}

/**
 * The Map of a big job (lab `agents-at-work`, story 7): who leads, the groups under them with how far each is, and a
 * mark for every agent. A part of a group opens under it with the names; everything else stays where it is.
 */
export const SessionWorkGroupedMap = React.memo(function SessionWorkGroupedMap(props: Readonly<{
    groups: readonly WorkMapGroup[];
    lead: Readonly<{ title: string; agentId: string | null }>;
    projection: WorkProjection;
    /** While Show leaves out the pieces, an agent stands without them. */
    showPieces: boolean;
    testIDPrefix: string;
    onOpenItem: (item: WorkItem) => void;
    canOpenItem?: (item: WorkItem) => boolean;
}>) {
    const { groups, projection, testIDPrefix } = props;
    const theme = useWorkTheme();
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const [chosen, setChosen] = React.useState<string | null>(null);
    const agentCount = groups.reduce((count, { agents }) => count + agents.length, 0);
    const wide = width >= WIDE_MIN_PX;
    const columns = wide ? Math.min(groups.length, Math.floor((width + GROUP_GAP_PX) / (GROUP_MIN_PX + GROUP_GAP_PX))) : Math.min(groups.length, 3);
    const field = (group: WorkMapGroup) => (
        <GroupField group={group} projection={projection} named={agentCount <= NAMED_JOB_MAX || group.agents.length <= NAMED_GROUP_MAX} narrow={!wide}
            showPieces={props.showPieces} onOpenItem={props.onOpenItem} canOpenItem={props.canOpenItem} testIDPrefix={testIDPrefix} />
    );
    // One at a time where it is narrow: first the one with most to see.
    const shown = groups.find(({ key }) => key === chosen) ?? groups.reduce((most, group) => group.agents.length > most.agents.length ? group : most);
    const wires = columns === 0 ? '' : Array.from({ length: columns }, (_, index) => {
        const height = wide ? WIRE_PX : NARROW_WIRE_PX;
        const gap = wide ? GROUP_GAP_PX : styles.choices.gap;
        const column = (width - gap * (columns - 1)) / columns;
        const from = width / 2;
        const to = column / 2 + index * (column + gap);
        return `M${from} 0C${from} ${height * 0.6} ${to} ${height * 0.34} ${to} ${height}`;
    }).join('');
    return (
        <View testID={testIDPrefix} onLayout={onLayout}>
            {width === 0 ? null : <>
                <View style={wide ? styles.leadRow : null}>
                    <WorkMapLead lead={props.lead} wide={wide} testIDPrefix={testIDPrefix} />
                </View>
                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
                    <Svg width={width} height={wide ? WIRE_PX : NARROW_WIRE_PX}><Path d={wires} fill="none" stroke={theme.colors.border} strokeWidth={1.5} /></Svg>
                </View>
                {wide ? (
                    <View style={styles.groups}>
                        {groups.map((group) => (
                            <View key={group.key} style={{ width: (width - GROUP_GAP_PX * (columns - 1)) / columns }}>
                                <GroupBox group={group} onOpenItem={props.onOpenItem} testIDPrefix={testIDPrefix} />
                                <View style={styles.stem} />
                                {field(group)}
                            </View>
                        ))}
                    </View>
                ) : <>
                    <View style={styles.choices} accessibilityRole="tablist">
                        {groups.map((group) => {
                            const selected = group === shown;
                            return (
                                <HappierPressable key={group.key} accessibilityRole="tab" selected={selected} onPress={() => setChosen(group.key)}
                                    accessibilityLabel={describeGroup(group)} testID={`${testIDPrefix}-choose:${group.key}`}
                                    style={[styles.choice, { width: (width - styles.choices.gap * (columns - 1)) / columns }, selected ? styles.choiceSelected : null]}>
                                    <View style={styles.choiceName}>
                                        {group.lead ? <View style={styles.choiceMark}><AgentMarkGlyph agentId={group.lead.agentId} iconName={presentWorkItem(group.lead).iconName} size={16} /></View> : null}
                                        <View style={styles.choiceWords}>
                                            <Text variant="body" emphasis="semiBold" numberOfLines={2}>{group.lead?.title ?? t('sessionWork.show.agents')}</Text>
                                            <Text variant="meta" style={styles.quiet}>{group.agents.length}</Text>
                                        </View>
                                    </View>
                                    <View style={styles.grow} />
                                    <StateBar agents={group.agents} />
                                </HappierPressable>
                            );
                        })}
                    </View>
                    <View style={styles.narrowField}>{field(shown)}</View>
                </>}
            </>}
        </View>
    );
});

/** Whoever leads, at the top of the Map. */
export function WorkMapLead(props: Readonly<{ lead: Readonly<{ title: string; agentId: string | null }>; wide: boolean; testIDPrefix: string }>) {
    return (
        <View style={[styles.box, props.wide ? styles.leadBox : styles.narrowLeadBox]} testID={`${props.testIDPrefix}-lead`} accessible>
            <View style={styles.leadLine}>
                <AgentMarkGlyph agentId={props.lead.agentId} size={20} />
                <Text variant="heading" numberOfLines={1} style={styles.name}>{props.lead.title}</Text>
                <Text variant="label" numberOfLines={1} style={styles.leads}>{t('sessionWork.map.leadsThis')}</Text>
            </View>
        </View>
    );
}

function describeGroup({ agents, lead }: WorkMapGroup): string {
    const counts = countStates(agents);
    return [lead?.title, t('sessionWork.board.agents', { count: agents.length }),
        ...WORD_ORDER.flatMap((state) => counts.has(state) ? [t(`sessionWork.map.counts.${COUNT_WORDS[state]}`, { count: String(counts.get(state)) })] : [])].filter(Boolean).join(', ');
}

/** Whoever leads the group, how many agents it has, and how far they are. */
function GroupBox(props: Readonly<{ group: WorkMapGroup; onOpenItem: (item: WorkItem) => void; testIDPrefix: string }>) {
    const { agents, key, lead } = props.group;
    const theme = useWorkTheme();
    const counts = countStates(agents);
    const count = <Text variant="label" style={styles.count}>{t('sessionWork.board.agents', { count: agents.length })}</Text>;
    const content = <>
        <View style={styles.boxLine}>
            {lead ? <>
                <AgentMarkGlyph agentId={lead.agentId} iconName={presentWorkItem(lead).iconName} size={18} />
                <Text variant="heading" numberOfLines={1} style={styles.name}>{lead.title}</Text>
            </> : null}
            {lead ? <View style={styles.grow} /> : null}
            {count}
        </View>
        <View style={styles.boxBar}><StateBar agents={agents} /></View>
        <View style={styles.counts}>
            {WORD_ORDER.filter((state) => counts.has(state)).slice(0, COUNTS_SHOWN).map((state) => (
                <View key={state} style={styles.countItem}>
                    <PieceMark state={state} round size={9} theme={theme} />
                    <Text variant="meta" numberOfLines={1} style={styles.countWord}>{t(`sessionWork.map.counts.${COUNT_WORDS[state]}`, { count: String(counts.get(state)) })}</Text>
                </View>
            ))}
        </View>
    </>;
    return lead ? (
        <HappierPressable accessibilityRole="button" accessibilityLabel={describeGroup(props.group)} onPress={() => props.onOpenItem(lead)} testID={`${props.testIDPrefix}-group:${key}`}
            style={({ hovered, pressed }) => [styles.box, styles.groupBox, hovered || pressed ? styles.pressed : null]}>{content}</HappierPressable>
    ) : <View accessible accessibilityLabel={describeGroup(props.group)} style={[styles.box, styles.groupBox]} testID={`${props.testIDPrefix}-group:${key}`}>{content}</View>;
}

/** How far a group is, as one bar: done first, then what waits to be looked at, then who works. */
function StateBar(props: Readonly<{ agents: readonly WorkMapAgent[] }>) {
    const { colors, base } = useWorkTheme();
    const counts = countStates(props.agents);
    const fill: Record<CountedState, object> = {
        done: { backgroundColor: colors.text, opacity: 0.86 }, ready_for_review: { backgroundColor: base.colors.success, opacity: 0.72 },
        working: { backgroundColor: colors.text, opacity: 0.24 }, needs_you: { backgroundColor: colors.attention.foreground }, failed: { backgroundColor: colors.danger.foreground },
        waiting: { borderWidth: 1, borderColor: colors.text, opacity: 0.2 }, stopped: { backgroundColor: colors.text, opacity: 0.14 },
    };
    return (
        <View style={styles.bar} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {BAR_ORDER.filter((state) => counts.has(state)).map((state) => <View key={state} style={[styles.barPart, { flexGrow: counts.get(state) }, fill[state]]} />)}
        </View>
    );
}

/** One group's agents: with their names while there is room for them, else a mark for each in the parts of the job. */
function GroupField(props: Readonly<{
    group: WorkMapGroup; projection: WorkProjection; named: boolean; narrow: boolean; showPieces: boolean; testIDPrefix: string;
    onOpenItem: (item: WorkItem) => void; canOpenItem?: (item: WorkItem) => boolean;
}>) {
    const { group, named, projection } = props;
    const [openPart, setOpenPart] = React.useState<string | null>(null);
    const { keys: chosen, selecting, several, toggle } = useWorkSelection();
    const parts = React.useMemo(() => {
        const order = new Map<string, { key: string; title: string; agents: WorkMapAgent[] }>();
        for (const { phase } of projection.pieces) if (phase && !order.has(phase.key)) order.set(phase.key, { ...phase, agents: [] });
        const others: WorkMapAgent[] = [];
        for (const agent of group.agents) (agent.part ? order.get(agent.part.key)?.agents ?? others : others).push(agent);
        const own = [...order.values()].filter(({ agents }) => agents.length > 0);
        return others.length === 0 ? own : [...own, { key: '', title: own.length > 0 ? t('sessionWork.overview.others') : '', agents: others }];
    }, [group.agents, projection.pieces]);
    const row = (agent: WorkMapAgent, boxed: boolean) => (
        <AgentRow key={agent.item.key} agent={agent} boxed={boxed} narrow={props.narrow} chosen={chosen.has(agent.item.key)}
            pieces={props.showPieces ? projection.piecesByWorkerKey.get(agent.item.key) : undefined}
            onOpen={several && canChooseWork({ group: agent.state, item: agent.item }) ? item => toggle(item.key) : props.canOpenItem?.(agent.item) === false ? undefined : props.onOpenItem} />
    );
    if (named) return (
        <View style={styles.names} testID={`${props.testIDPrefix}-field:${group.key}`}>
            {parts.map((part) => (
                <View key={part.key}>
                    {part.title === '' ? null : <Text variant="meta" emphasis="medium" accessibilityRole="header" style={styles.namesTitle}>{part.title}</Text>}
                    {part.agents.map((agent) => row(agent, false))}
                </View>
            ))}
        </View>
    );
    const opened = parts.find(({ key }) => key === openPart);
    return (
        <View testID={`${props.testIDPrefix}-field:${group.key}`}>
            <View style={styles.tiles}>
                {parts.map((part) => {
                    const open = part === opened;
                    const label = [part.title, t('sessionWork.board.agents', { count: part.agents.length })].filter(Boolean).join(', ');
                    return (
                        <HappierPressable key={part.key} accessibilityRole="button" accessibilityLabel={label} expanded={open} onPress={() => setOpenPart(open ? null : part.key)}
                            testID={`${props.testIDPrefix}-part:${group.key}:${part.key}`}
                            style={({ hovered, pressed }) => [parts.length === 1 ? styles.wholeTile : props.narrow ? styles.halfTile : styles.tile, open ? styles.tileOpen : hovered || pressed ? styles.pressed : null]}>
                            {part.title === '' ? null : <Text variant="meta" emphasis="medium" numberOfLines={1} style={open ? null : styles.quiet}>{part.title}</Text>}
                            <View style={[styles.marks, parts.length === 1 ? null : styles.tileMarks]}>
                                {part.agents.map(({ item, state }) => {
                                    const pieces = props.showPieces ? projection.piecesByWorkerKey.get(item.key) : undefined;
                                    return (
                                        <View key={item.key} style={[styles.pair, selecting && !chosen.has(item.key) ? styles.standsBack : null]}>
                                            <AgentDot state={state} chosen={chosen.has(item.key)} />
                                            {pieces ? <WorkPieceMarks workerKey={item.key} pieces={pieces} size={13} /> : null}
                                        </View>
                                    );
                                })}
                            </View>
                        </HappierPressable>
                    );
                })}
            </View>
            {opened ? <View style={styles.unfolded}>{opened.agents.map((agent) => row(agent, true))}</View> : null}
        </View>
    );
}

function AgentDot(props: Readonly<{ state: PieceGroup; chosen: boolean }>) {
    const theme = useWorkTheme();
    return <View style={props.chosen ? styles.ring : null}><PieceMark state={props.state} round size={13} theme={theme} /></View>;
}

function AgentRow(props: Readonly<{
    agent: WorkMapAgent; boxed: boolean; narrow: boolean; chosen: boolean; pieces: readonly WorkPiece[] | undefined; onOpen: ((item: WorkItem) => void) | undefined;
}>) {
    const { agent: { item, state }, boxed, onOpen, pieces } = props;
    const mark = <AgentDot state={state} chosen={props.chosen} />;
    const one = pieces?.length === 1 ? <WorkPieceMarks workerKey={item.key} pieces={pieces} size={boxed ? 13 : 15} /> : null;
    const facts = item.facts[0] ?? item.status.word;
    return (
        <HappierPressable accessibilityRole="button" accessibilityLabel={presentWorkItem(item).accessibilityLabel} disabled={onOpen === undefined} onPress={() => onOpen?.(item)}
            testID={`session-work-map-agent:${item.key}`}
            style={({ hovered, pressed }) => [boxed ? [styles.boxedRow, props.narrow ? styles.fullRow : null] : styles.row, props.chosen ? styles.rowChosen : hovered || pressed ? styles.pressed : null]}>
            {boxed ? <>
                {mark}{one}
                <View style={styles.rowWords}>
                    <Text variant="body" emphasis="medium" numberOfLines={1}>{item.title}</Text>
                    <Text variant="meta" numberOfLines={1} style={styles.quiet}>{facts}</Text>
                </View>
            </> : <>
                <View style={styles.rowLine}>
                    {mark}{one}
                    <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.rowName}>{item.title}</Text>
                    {renderWorkTime(state, item)}
                </View>
                {pieces !== undefined && pieces.length > 1 ? <View style={styles.rowPieces}><WorkPieceMarks workerKey={item.key} pieces={pieces} size={14} /></View> : null}
            </>}
        </HappierPressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    leadRow: { alignItems: 'center' },
    box: { borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    leadBox: { minWidth: 302, maxWidth: 480, minHeight: 70, justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 14 },
    narrowLeadBox: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 12 },
    leadLine: { flexDirection: 'row', alignItems: 'center', gap: 9 },
    leads: { fontWeight: '400', color: theme.colors.text.secondary, flexShrink: 1000 },
    groups: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: GROUP_GAP_PX, rowGap: 36 },
    groupBox: { width: 282, maxWidth: '100%', alignSelf: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 },
    pressed: { backgroundColor: theme.colors.surface.selected },
    boxLine: { flexDirection: 'row', alignItems: 'center', gap: 9 },
    name: { flexShrink: 1 },
    count: { fontWeight: '400', color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    boxBar: { marginTop: 11, marginBottom: 7 },
    bar: { flexDirection: 'row', gap: 2, height: 7, borderRadius: 4, overflow: 'hidden' },
    barPart: { flexBasis: 0, minWidth: 3, borderRadius: 2 },
    /** One line of whole counts: one that has no room left is left out, never cut. */
    counts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, height: 18, overflow: 'hidden' },
    countItem: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0, height: 18 },
    countWord: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    stem: { alignSelf: 'center', width: 1.5, height: 48, backgroundColor: theme.colors.border.default },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    choice: { minHeight: 90, paddingHorizontal: 11, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default, gap: 8 },
    choiceSelected: { borderColor: theme.colors.text.primary },
    choiceName: { flexDirection: 'row', gap: 7 },
    choiceMark: { paddingTop: 2 },
    choiceWords: { flex: 1, minWidth: 0 },
    grow: { flex: 1 },
    narrowField: { marginTop: 12 },
    quiet: { color: theme.colors.text.secondary },
    tiles: { flexDirection: 'row', flexWrap: 'wrap', padding: 10, rowGap: 8, borderRadius: 16, backgroundColor: theme.colors.surface.inset },
    tile: { width: '33.33%', minHeight: 74, gap: 8, paddingHorizontal: 11, paddingTop: 10, paddingBottom: 13, borderRadius: 10 },
    halfTile: { width: '50%', minHeight: 64, gap: 8, paddingHorizontal: 11, paddingTop: 10, paddingBottom: 13, borderRadius: 10 },
    wholeTile: { width: '100%', gap: 8, paddingHorizontal: 11, paddingVertical: 10, borderRadius: 10 },
    tileOpen: { backgroundColor: theme.colors.surface.base },
    marks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 9, rowGap: 6 },
    // Three agents beside each other, or two that each have a piece.
    tileMarks: { maxWidth: 76 },
    pair: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    standsBack: { opacity: 0.28 },
    ring: { borderRadius: 10, outlineWidth: 1.5, outlineOffset: 2, outlineStyle: 'solid', outlineColor: theme.colors.text.primary },
    unfolded: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 6, marginTop: 10 },
    names: { gap: 12, paddingHorizontal: 14, paddingTop: 14, paddingBottom: 12, borderRadius: 16, backgroundColor: theme.colors.surface.inset },
    namesTitle: { marginLeft: 6, marginBottom: 3, color: theme.colors.text.secondary },
    row: { minHeight: 30, justifyContent: 'center', paddingHorizontal: 8, borderRadius: 8 },
    rowChosen: { backgroundColor: theme.colors.surface.selected },
    rowLine: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 30 },
    rowName: { flex: 1, minWidth: 0 },
    rowPieces: { paddingLeft: 23, paddingTop: 1, paddingBottom: 6 },
    boxedRow: { width: '49.2%', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border.default },
    fullRow: { width: '100%' },
    rowWords: { flex: 1, minWidth: 0 },
}));
