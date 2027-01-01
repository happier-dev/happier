import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { StyleSheet } from 'react-native-unistyles';
import { Collection, type CollectionAnatomy, type CollectionProps } from '@happier-dev/plugin-ui';
import { projectTaskFlow } from '@happier-dev/plugin-ui/components';
import { HAPPIER_WORK_PANE_METRICS, HappierDisclosureChevron, HappierPressable, PieceMark, useHappierCollection } from '@happier-dev/plugin-ui/presentation';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { formatMachineDuration } from '@/components/machines/durationWords';
import { useElapsedMs } from '@/components/sessions/agents/presentation/agentActivityClock';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useWorkPieceVerbs, type WorkPieceOutcome } from './useWorkPieceVerbs';
import { WorkFailureCards } from './WorkFailureCards';
import type { WorkFlowSteps } from './folderWorkSteps';
import { groupWorkForBoard, indexWorkItems, readPieceWorkers, type WorkBoardEntry } from './workBoardEntries';
import { isFinishedPiece, readWorkFlow, readWorkFlowReach, type WorkFlow, type WorkFlowPart } from './workFlow';
import { WorkPieceOutcomeTray } from './WorkPieceOutcomeTray';
import { countHeldByQuiet, describePieceForReaders, readPieceQuietSince, useOpenWorkPiece, useRepairWorkCause, WorkPieceAgentMark, WorkPieceRow } from './WorkPieceRow';
import { NoWordFor } from './workTime';
import { groupPiecesByCause, readPieceLevel, type WorkPiece, type WorkPieceFilter } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';

type FlowEntry = Extract<WorkBoardEntry, Readonly<{ item?: undefined }>>;
type Lead = Readonly<{ title: string; agentId: string | null }>;
type Box = Readonly<{ x: number; y: number; width: number; height: number }>;
type OpenPiece = (piece: WorkPiece) => void;

const keyOf = (entry: FlowEntry) => entry.key;
const passThroughScroller = (children: React.ReactNode) => <>{children}</>;
const NO_WORKERS: readonly WorkItem[] = Object.freeze([]);
const NO_FOLDS: ReadonlyMap<string, boolean> = new Map();
const SHOWN_AGENTS = 3;
/** From this width on the boxes stand beside each other with their lines; below it one under the other. */
const WIDE_MIN_PX = 700;
/** The cards of the shared Flow, and how it spaces them. */
const CARD_PX = 176;
const COLUMN_PX = CARD_PX + 44;
const LOOSE_PX = CARD_PX + 12;
const BOX_PX = 340;
const BOX_GAP_PX = 16;
/** A box narrower than this has its marks under its name. */
const SLIM_PX = 290;
const BOX_INSET_PX = 18;
const HEAD_PX = 50;
const ROW_GAP_PX = 36;
const LINE_GAP_PX = 14;
const ROOT = 'all of it';

/**
 * What waits for what (lab `agents-at-work`, story 7): what holds up the most as one sentence, the parts of the job as
 * boxes with a line between them, and in an open box its pieces with what really waits for what.
 */
export const SessionWorkFlow = React.memo(function SessionWorkFlow(props: Readonly<{
    projection: WorkProjection; onOpenItem: (item: WorkItem) => void; lead?: Lead;
    /** The boxes are steps everything here passes, not parts of a job: what the head says, and which stay closed at first. */
    steps?: Omit<WorkFlowSteps, 'projection'>;
    /** Which of the two the cards show: the work, whoever is on it, or both. */ show?: WorkPieceFilter;
}>) {
    const { projection } = props;
    const [width, setWidth] = React.useState(0);
    const flow = React.useMemo(() => readWorkFlow(projection), [projection]);
    // An unchanged piece keeps its entry, so one helper's news redraws one card.
    const previous = React.useRef<readonly WorkBoardEntry[] | undefined>(undefined);
    const entries = React.useMemo(() => groupWorkForBoard(projection, 'work', previous.current), [projection]);
    React.useEffect(() => { previous.current = entries; }, [entries]);
    const entryByKey = React.useMemo(() => new Map(entries.flatMap(entry => entry.piece ? [[entry.key, entry] as const] : [])), [entries]);
    const openPieceWith = useOpenWorkPiece(props.onOpenItem);
    const open = React.useCallback<OpenPiece>(piece => openPieceWith(piece, entryByKey.get(piece.key)?.workers ?? NO_WORKERS), [entryByKey, openPieceWith]);

    const [pressed, setPressed] = React.useState<string | null>(null);
    const chosen = pressed === null ? null : flow.pieceByKey.get(pressed) ?? null;
    const press = React.useCallback<OpenPiece>(piece => {
        if (flow.before.has(piece.key) || flow.behind.has(piece.key)) setPressed(current => current === piece.key ? null : piece.key);
        else open(piece);
    }, [flow, open]);
    const line = React.useMemo(() => chosen === null ? null
        : new Set([chosen.key, ...readWorkFlowReach(flow.before, chosen.key), ...readWorkFlowReach(flow.behind, chosen.key)]), [chosen, flow]);

    const wide = width >= WIDE_MIN_PX;
    const parts = React.useMemo(() => flow.rows.flat(), [flow.rows]);
    const bare = parts.length === 1 && parts[0]!.title === null;
    const [folds, setFolds] = React.useState(NO_FOLDS);
    // The box with what holds up the most is open, and beside it those where most of it waits.
    const openAtFirst = React.useMemo(() => {
        const { blocker } = flow;
        if (blocker === null) return new Set<string>();
        return new Set([flow.partByPiece.get(blocker.piece.key)!, ...(!wide ? [] : parts.filter(part =>
            part.pieces.some(({ key }) => flow.before.get(key)?.includes(blocker.piece.key))
            && part.pieces.filter(({ key }) => flow.before.has(key) || flow.behind.has(key)).length > 3).map(({ key }) => key))]);
    }, [flow, parts, wide]);
    const isOpen = (key: string) => bare || (folds.get(key) ?? (props.steps ? !props.steps.closed.has(key) : openAtFirst.has(key)));
    const toggle = (key: string) => setFolds(current => new Map(current).set(key, !isOpen(key)));
    // Which piece waits for which other is what Flow draws already.
    const causes = React.useMemo(() => groupPiecesByCause(projection).filter(({ cause }) => cause.repair?.kind !== 'piece'), [projection]);
    const repair = useRepairWorkCause(projection, props.onOpenItem);
    const picture = { bare, chosen, entryByKey, flow, isOpen, lead: bare ? undefined : props.lead, line, show: props.show ?? 'everything', steps: props.steps !== undefined, onPress: press, onToggle: toggle, width };
    return (
        <CoreCollectionScope renderPageScroller={passThroughScroller}>
            <View testID="session-work-flow" onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))}>
                {width === 0 ? null : <>
                    <FlowHead flow={flow} steps={props.steps} chosen={chosen} projection={projection} wide={wide} onOpen={open} onOpenItem={props.onOpenItem} onShowAll={() => setPressed(null)} />
                    {wide ? <WideFlow {...picture} /> : <NarrowFlow {...picture} projection={projection} onOpen={open} />}
                    {causes.length === 0 ? null : <View style={styles.rest}>
                        <Text variant="label" emphasis="semiBold" accessibilityRole="header">{t('stepIn.flow.rest')}</Text>
                        <WorkFailureCards projection={projection} groups={causes} onRepair={repair} />
                    </View>}
                </>}
            </View>
        </CoreCollectionScope>
    );
});

/** One sentence: what holds up the most, or what the pressed piece waits for and what waits for it. */
function FlowHead(props: Readonly<{
    flow: WorkFlow; steps?: Omit<WorkFlowSteps, 'projection'>; chosen: WorkPiece | null; projection: WorkProjection; wide: boolean; onOpen: OpenPiece; onOpenItem: (item: WorkItem) => void; onShowAll: () => void;
}>) {
    const { chosen, flow, projection } = props;
    const blocker = flow.blocker?.piece ?? null;
    const itemByKey = React.useMemo(() => indexWorkItems(projection), [projection]);
    const isOpenKey = (key: string) => {
        const piece = flow.pieceByKey.get(key);
        return piece !== undefined && !isFinishedPiece(piece);
    };
    let title: string;
    let words: React.ReactNode;
    let action: React.ReactNode = null;
    if (chosen !== null) {
        const [first, ...more] = (flow.before.get(chosen.key) ?? []).filter(isOpenKey).map(key => flow.pieceByKey.get(key)!.title);
        const waiting = [...readWorkFlowReach(flow.behind, chosen.key)].filter(isOpenKey).length;
        title = chosen.title;
        words = [
            isFinishedPiece(chosen) ? t('stepIn.flow.isDone') : first === undefined ? t('stepIn.flow.waitsForNobody') : t('stepIn.flow.waitsFor', { name: first, more: more.length }),
            waiting === 0 ? t('stepIn.flow.nobodyWaits') : t('stepIn.flow.waitForIt', { count: waiting }),
        ].join(' ');
        action = <>
            <RoundButton testID="session-work-flow-open" size="small" display="secondary" title={t('stepIn.flow.open')} onPress={() => props.onOpen(chosen)} />
            <RoundButton testID="session-work-flow-all" size="small" display="inverted" title={t('stepIn.flow.showAll')} onPress={props.onShowAll} />
        </>;
    } else if (props.steps) {
        title = props.steps.title;
        words = props.steps.words;
    } else if (blocker !== null) {
        const { count, first } = flow.blocker!;
        const [worker] = readPieceWorkers(blocker, itemByKey);
        const quietSinceMs = readPieceQuietSince(blocker, worker ? [worker] : NO_WORKERS);
        title = t('stepIn.flow.holdsMost', { name: blocker.title });
        words = <>
            {first === count ? t('stepIn.flow.startThen', { count }) : first === 0 ? t('stepIn.flow.goOnThen', { count }) : t('stepIn.flow.startThenMore', { first, more: count - first })}
            {quietSinceMs !== null ? <>{' '}<NoWordFor strong sinceMs={quietSinceMs} waiting={null} /></> : blocker.group === 'working' && worker?.timelineStartedAtMs != null ? <SoFar startedAtMs={worker.timelineStartedAtMs} /> : null}
        </>;
        action = quietSinceMs !== null && worker
            ? <RoundButton testID="session-work-flow-quiet" size="small" title={t('stepIn.flow.seeWhatsWrong')} onPress={() => props.onOpenItem(worker)} />
            : <BlockerAction key={blocker.key} piece={blocker} worked={worker !== undefined} projection={projection} onOpen={() => props.onOpen(blocker)} />;
    } else {
        title = t('stepIn.flow.nothingHolds');
        words = projection.pieces.every(isFinishedPiece) ? t('stepIn.flow.allDone') : t('stepIn.flow.sideBySide');
    }
    return (
        <View testID="session-work-flow-head" style={[styles.head, props.wide ? null : styles.narrowHead]}>
            <View style={props.wide ? styles.headWords : styles.narrowHeadWords}>
                <Text variant="title" emphasis="semiBold" accessibilityRole="header">{title}</Text>
                <Text variant="body" style={styles.quiet}>{words}</Text>
            </View>
            {action}
        </View>
    );
}

function SoFar({ startedAtMs }: Readonly<{ startedAtMs: number }>) {
    return <>{' '}{t('stepIn.flow.soFar', { duration: formatMachineDuration(useElapsedMs(startedAtMs)) })}</>;
}

/** Whoever is on it is opened; one that nobody has can come next. */
function BlockerAction(props: Readonly<{ piece: WorkPiece; worked: boolean; projection: WorkProjection; onOpen: () => void }>) {
    const { piece, projection } = props;
    const [outcome, setOutcome] = React.useState<WorkPieceOutcome | null>(null);
    const selection = React.useMemo(() => new Set([piece.key]), [piece.key]);
    const workers = React.useMemo(() => [...indexWorkItems(projection).values()], [projection]);
    const input = { pieces: projection.pieces, selection, workers, onOutcome: setOutcome };
    const verbs = useWorkPieceVerbs(input);
    const next = !props.worked && verbs.offers.some(({ verb }) => verb === 'next');
    return <>
        {next ? <RoundButton testID="session-work-flow-next" size="small" display="secondary" title={t('stepIn.pieces.next')} loading={verbs.busy === 'next'}
            onPress={() => fireAndForget(verbs.run('next'), { tag: 'SessionWorkFlow.next' })} />
            : <RoundButton testID="session-work-flow-open" size="small" display="secondary" title={t('stepIn.flow.open')} onPress={props.onOpen} />}
        {outcome === null ? null : <View style={styles.outcome}>
            <WorkPieceOutcomeTray outcome={outcome} busy={verbs.busy !== null} onClose={() => setOutcome(null)}
                onRetry={() => fireAndForget(verbs.retry(outcome), { tag: 'SessionWorkFlow.retry' })} onUndo={() => fireAndForget(verbs.undo(outcome), { tag: 'SessionWorkFlow.undo' })} />
        </View>}
    </>;
}

type PictureProps = Readonly<{
    /** The boxes are steps, not parts of a job. */ steps: boolean;
    flow: WorkFlow; entryByKey: ReadonlyMap<string, FlowEntry>; width: number; lead: Lead | undefined; bare: boolean; show: WorkPieceFilter;
    /** The pressed piece, and with it everything before and behind it. */
    chosen: WorkPiece | null; line: ReadonlySet<string> | null;
    isOpen: (part: string) => boolean; onToggle: (part: string) => void; onPress: OpenPiece;
}>;

const vertical = (x1: number, y1: number, x2: number, y2: number) => {
    const middle = (y1 + y2) / 2;
    return Math.abs(x1 - x2) < 2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`;
};

/** The boxes beside each other, each row under the parts it waits for. */
function WideFlow(props: PictureProps) {
    const { bare, chosen, entryByKey, flow, isOpen, lead, line, width } = props;
    const { colors } = useWorkTheme();
    const [heights, setHeights] = React.useState<ReadonlyMap<string, number>>(new Map());
    const measure = React.useCallback((key: string, height: number) => setHeights(current => current.get(key) === height ? current : new Map(current).set(key, height)), []);
    const depths = flow.columns;
    const blockerKey = flow.blocker?.piece.key;
    if (bare) return <PartPieces part={flow.rows[0]![0]!} depths={depths} flow={flow} entryByKey={entryByKey} blockerKey={blockerKey} chosenKey={chosen?.key} line={line} show={props.show} onPress={props.onPress} />;

    // Boxes that fit stand beside each other in the middle, the others in lines under them.
    const room = width - 2 * BOX_INSET_PX;
    const slimmest = new Map<string, boolean>();
    const boxes = new Map<string, Box>();
    let bottom = 0;
    const lay = (row: readonly Readonly<{ key: string; width: number }>[]) => {
        const lines: (typeof row)[number][][] = [[]];
        const widthOf = (boxesOfLine: typeof row) => boxesOfLine.reduce((sum, box) => sum + box.width + BOX_GAP_PX, -BOX_GAP_PX);
        for (const box of row) if (lines.at(-1)!.length > 0 && widthOf([...lines.at(-1)!, box]) > width) lines.push([box]); else lines.at(-1)!.push(box);
        if (boxes.size > 0) bottom += ROW_GAP_PX;
        lines.forEach((boxesOfLine, index) => {
            if (index > 0) bottom += LINE_GAP_PX;
            let x = Math.max(0, (width - widthOf(boxesOfLine)) / 2);
            for (const box of boxesOfLine) {
                boxes.set(box.key, { ...box, x, y: bottom, height: heights.get(box.key) ?? 0 });
                x += box.width + BOX_GAP_PX;
            }
            bottom += Math.max(...boxesOfLine.map(({ key }) => heights.get(key) ?? 0));
        });
    };
    if (lead) lay([{ key: ROOT, width: BOX_PX }]);
    for (const parts of flow.rows) {
        const beside = Math.max(1, Math.min(parts.length, Math.floor((width + BOX_GAP_PX) / 216)));
        const closed = Math.min(BOX_PX, Math.floor((width - (beside - 1) * BOX_GAP_PX) / beside));
        lay(parts.map(part => {
            slimmest.set(part.key, closed < SLIM_PX);
            if (!isOpen(part.key)) return { key: part.key, width: closed };
            const linked = part.pieces.filter(({ key }) => flow.before.has(key) || flow.behind.has(key));
            const columns = Math.max(0, ...linked.map(({ key }) => depths.get(key)! + 1));
            const loose = Math.min(part.pieces.length - linked.length, Math.max(1, Math.floor((Math.min(room, 3 * LOOSE_PX) + 12) / LOOSE_PX)));
            const inside = Math.max(columns * COLUMN_PX - 44, loose * LOOSE_PX - 12);
            return { key: part.key, width: Math.min(width, Math.max(BOX_PX, inside + 2 * BOX_INSET_PX)) };
        }));
    }
    const settled = [...boxes.values()].every(({ height }) => height > 0);
    // From an open box the line of the piece it is about, instead of the box's own.
    const real = new Map<string, Readonly<{ piece: string; from: string; to: string }>>();
    for (const [piece, waiting] of flow.behind) {
        const from = flow.partByPiece.get(piece)!;
        if (from === undefined || !isOpen(from) || !(line ? line.has(piece) : piece === blockerKey)) continue;
        for (const other of waiting) {
            const to = flow.partByPiece.get(other) ?? other;
            if (to !== from && (!line || line.has(other))) real.set(`${piece}|${to}`, { piece, from, to });
        }
    }
    const said = new Set([...real.values()].map(({ from, to }) => `${from}|${to}`));
    const wires: string[] = [];
    const dots: Readonly<{ x: number; y: number }>[] = [];
    for (const part of flow.rows.flat()) {
        const before = part.after.length > 0 ? part.after : lead ? [ROOT] : [];
        for (const key of before.filter(other => !said.has(`${other}|${part.key}`))) {
            const [from, to] = [boxes.get(key), boxes.get(part.key)];
            if (!from || !to) continue;
            const [x1, y1, x2] = [from.x + from.width / 2, from.y + from.height, to.x + to.width / 2];
            wires.push(vertical(x1, y1, x2, to.y));
            if (Math.abs(x1 - x2) < 2 && to.y - y1 <= ROW_GAP_PX + 2) dots.push({ x: x1, y: (y1 + to.y) / 2 });
        }
    }
    const strong = [...real.values()].flatMap(({ piece, from, to }) => {
        const [source, target] = [boxes.get(from), boxes.get(to)];
        return source && target ? [vertical(source.x + BOX_INSET_PX + depths.get(piece)! * COLUMN_PX + CARD_PX - 26, source.y + source.height, target.x + target.width / 2, target.y)] : [];
    });
    // It stands first in its box, so its line can be seen on its whole way.
    const first = [...real.values()].find(({ piece }) => piece === blockerKey && depths.get(piece) === 0)?.from;
    return (
        <View style={{ height: bottom }}>
            <View style={[StyleSheet.absoluteFill, settled ? null : styles.unseen]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <Svg width="100%" height="100%">
                    <Path d={wires.join('')} fill="none" stroke={colors.border} strokeWidth={2} />
                    <Path d={strong.join('')} fill="none" stroke={line ? colors.text : colors.secondaryText} strokeWidth={line ? 2 : 1.5} />
                    {dots.map(({ x, y }) => <Circle key={`${x}:${y}`} cx={x} cy={y} r={3} fill={colors.secondaryText} />)}
                </Svg>
            </View>
            {lead ? <Placed name={ROOT} box={boxes.get(ROOT)!} onHeight={measure}><RootBox lead={lead} count={flow.pieceByKey.size} /></Placed> : null}
            {flow.rows.flat().map(part => (
                <Placed key={part.key} name={part.key} box={boxes.get(part.key)!} onHeight={measure}>
                    <PartBox step={props.steps} part={part} flow={flow} open={isOpen(part.key)} slim={slimmest.get(part.key)!} leaves={first === part.key && strong.length > 0 ? line ? colors.text : colors.secondaryText : undefined} onToggle={() => props.onToggle(part.key)}>
                        <View style={styles.inside}>
                            <PartPieces part={part} depths={depths} flow={flow} entryByKey={entryByKey} blockerKey={blockerKey} chosenKey={chosen?.key} line={line} show={props.show} onPress={props.onPress} />
                        </View>
                    </PartBox>
                </Placed>
            ))}
        </View>
    );
}

function Placed(props: React.PropsWithChildren<Readonly<{ name: string; box: Box; onHeight: (name: string, height: number) => void }>>) {
    const { box: { width, x, y }, name, onHeight } = props;
    return <View style={[styles.placed, { left: x, top: y, width }]} onLayout={({ nativeEvent }) => onHeight(name, Math.round(nativeEvent.layout.height))}>{props.children}</View>;
}

/** The whole job, and who leads it. */
function RootBox(props: Readonly<{ lead: Lead; count: number }>) {
    const { colors } = useWorkTheme();
    return (
        <View style={[styles.box, styles.face]} testID="session-work-flow-all-of-it">
            <Icon name="tray" size={18} color={colors.secondaryText} />
            <View style={styles.words}>
                <Text variant="label" emphasis="semiBold" numberOfLines={1}>{t('stepIn.flow.pieces', { count: props.count })}</Text>
                <Text variant="body" numberOfLines={1} style={styles.quiet}>{props.lead.title}</Text>
            </View>
            <AgentMarkGlyph agentId={props.lead.agentId} size={16} />
        </View>
    );
}

/** One part: closed with how far it is and a small mark for each piece, open around its pieces. */
function PartBox(props: React.PropsWithChildren<Readonly<{ part: WorkFlowPart; flow: WorkFlow; /** A step says how many are at it. */ step: boolean; open: boolean; slim: boolean; onToggle: () => void;
    /** The colour of the line that leaves the first piece for another box. */ leaves?: string | undefined }>>) {
    const { flow, open, part, slim } = props;
    const theme = useWorkTheme();
    const title = part.title ?? t('sessionWork.overview.others');
    const summary = props.step ? String(part.pieces.length) : t('workStatus.items.tally', { done: String(part.pieces.filter(({ group }) => group === 'done').length), total: String(part.pieces.length) });
    const asking = part.pieces.filter(({ group }) => group === 'needs_you').length;
    const blocker = flow.blocker?.piece;
    const held = blocker === undefined ? 0 : part.pieces.filter(piece => !isFinishedPiece(piece) && flow.before.get(piece.key)?.includes(blocker.key)).length;
    const said = props.step ? null : asking > 0 ? t('sessionWork.map.counts.needsYou', { count: String(asking) })
        : held > 0 ? t('stepIn.flow.waitFor', { count: held, name: blocker!.title }) : null;
    const note = said === null ? null : <>
        {asking > 0 ? <PieceMark state="needs_you" size={14} theme={theme} /> : null}
        <Text variant="body" numberOfLines={open ? 2 : 1} style={[styles.quiet, styles.words]}>{said}</Text>
    </>;
    const press = {
        accessibilityRole: 'button' as const, expanded: open, onPress: props.onToggle, testID: `session-work-flow-part:${part.key}`,
        accessibilityLabel: [title, summary, said].filter(Boolean).join(', '),
    };
    const chevron = <HappierDisclosureChevron expanded={open} color={theme.colors.secondaryText} size={14} />;
    if (open) return (
        <View style={styles.openBox}>
            <View style={[StyleSheet.absoluteFill, styles.openGround]} />
            {props.leaves ? <View style={[styles.leaves, { backgroundColor: props.leaves }]} /> : null}
            <View style={styles.openHead}>
                <HappierPressable {...press} style={({ hovered, pressed }) => [styles.openName, hovered || pressed ? styles.pressed : null]}>
                    {chevron}
                    <Text variant="label" emphasis="semiBold" numberOfLines={1} style={styles.words}>{title}</Text>
                    <Text variant="body" numberOfLines={1} style={[styles.quiet, styles.numbers]}>{summary}</Text>
                </HappierPressable>
                {note ? <View style={styles.openNote}>{note}</View> : null}
            </View>
            {props.children}
        </View>
    );
    return (
        <HappierPressable {...press} style={({ hovered, pressed }) => [styles.box, hovered || pressed ? styles.boxHovered : null]}>
            <View style={[styles.face, slim ? styles.slimFace : null]}>
                <View style={[styles.name, slim ? styles.slimName : null]}>
                    {chevron}
                    <View style={styles.words}>
                        <Text variant="label" emphasis="semiBold" numberOfLines={1}>{title}</Text>
                        <Text variant="body" numberOfLines={1} style={[styles.quiet, styles.numbers]}>{summary}</Text>
                    </View>
                </View>
                <PartMarks pieces={part.pieces} height={slim ? 30 : 44} />
            </View>
            {note ? <View style={styles.foot}>{note}</View> : null}
        </HappierPressable>
    );
}

/** A small mark for each piece, in columns from below. */
const PartMarks = React.memo(function PartMarks(props: Readonly<{ pieces: readonly WorkPiece[]; height: number }>) {
    const { height, pieces } = props;
    const theme = useWorkTheme();
    const count = Math.ceil(pieces.length / (pieces.length > 16 ? 6 : 4));
    const columns = Array.from({ length: count }, (_, column) => pieces.filter((_piece, index) => index % count === column));
    const rows = Math.max(1, ...columns.map(({ length }) => length));
    const size = Math.min(7, (height - (rows - 1) * MARK_GAP_PX) / rows);
    return (
        <View style={[styles.marks, { height }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {columns.map((column, index) => <View key={index} style={styles.markColumn}>{column.map(piece => { const { group, key } = piece; return group === 'waiting' || group === 'can_start'
                // Too small for an outline: what has not begun is one light square.
                ? <View key={key} style={{ width: size, height: size, borderRadius: size * 0.24, backgroundColor: theme.colors.text, opacity: 0.16 }} />
                : <PieceMark key={key} state={group} level={readPieceLevel(piece)} size={size} theme={theme} />; })}</View>)}
        </View>
    );
});
const MARK_GAP_PX = 2;

/** The pieces of one part as cards: what waits after what it waits for, with its line, and the others in rows below. */
const PartPieces = React.memo(function PartPieces(props: Readonly<{
    part: WorkFlowPart; flow: WorkFlow; depths: ReadonlyMap<string, number>; entryByKey: ReadonlyMap<string, FlowEntry>;
    blockerKey: string | undefined; chosenKey: string | undefined; line: ReadonlySet<string> | null; show: WorkPieceFilter; onPress: OpenPiece;
}>) {
    const { blockerKey, chosenKey, depths, entryByKey, flow, line, onPress, part, show } = props;
    const theme = useWorkTheme();
    const items = React.useMemo(() => {
        return part.pieces.flatMap(({ key }) => entryByKey.get(key) ?? []);
    }, [entryByKey, part]);
    const model = useHappierCollection<FlowEntry>({
        items, keyOf, selection: 'none', openKey: null, expandable: false,
        onOpenChange: key => {
            const entry = key === null ? undefined : entryByKey.get(key);
            if (entry) onPress(entry.piece);
        },
    });
    const anatomy = React.useMemo((): CollectionAnatomy<FlowEntry> => ({
        glyph: ({ group, piece, workers }) => show === 'agents' && workers[0] ? <WorkPieceAgentMark piece={piece} worker={workers[0]} size={15} /> : <PieceMark state={group} level={readPieceLevel(piece)} size={15} theme={theme} />,
        columnTitles: { title: '' },
        title: ({ piece }) => piece.title,
        titleMeta: ({ piece, workers }) => show !== 'everything' || workers.length === 0 || isFinishedPiece(piece) ? null : <View style={styles.agents}>
            {workers.slice(0, SHOWN_AGENTS).map(worker => <WorkPieceAgentMark key={worker.key} piece={piece} worker={worker} size={14} />)}
        </View>,
        accessibilityLabel: ({ piece, workers }) => describePieceForReaders(piece, workers),
    }), [show, theme]);
    const options = React.useMemo((): NonNullable<CollectionProps<FlowEntry>['flow']> => ({
        nodeForItem: ({ key }) => flow.before.has(key) || flow.behind.has(key) ? { column: depths.get(key) ?? 0 } : { loose: true },
        edges: part.edges,
        isQuiet: ({ group }) => group === 'waiting' || group === 'can_start' || group === 'done' || group === 'canceled',
        toneOf: ({ group }) => group === 'needs_you' ? 'attention' : 'neutral',
        emphasisOf: ({ key }) => line ? key === chosenKey || key === blockerKey && line.has(key) ? 'strong' : line.has(key) ? undefined : 'back'
            : key === blockerKey ? 'strong' : blockerKey !== undefined && flow.before.get(key)?.includes(blockerKey) ? 'near' : undefined,
        renderLooseNote: count => <Text variant="body" style={styles.quiet}>{t('stepIn.flow.waitForNoOther', { count })}</Text>,
    }), [blockerKey, chosenKey, depths, flow, line, part.edges]);
    return <Collection model={model} anatomy={anatomy} accessibilityLabel={part.title ?? t('sessionWork.view.flow')} presentation="flow" flow={options}
        scroll="page" detail="none" minListWidth={240} minDetailWidth={0} preferredListRatio={1} testID={`session-work-flow-pieces:${part.key}`} />;
});

/** The same boxes one under the other. An open one says what can go on now, and what comes after that. */
function NarrowFlow(props: PictureProps & Readonly<{ projection: WorkProjection; onOpen: OpenPiece }>) {
    const { bare, entryByKey, flow, isOpen, lead, onOpen } = props;
    const between = <View style={styles.between} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><View style={styles.betweenDot} /></View>;
    const steps = (part: WorkFlowPart) => <PartSteps part={part} flow={flow} entryByKey={entryByKey} projection={props.projection} onOpen={onOpen} />;
    if (bare) return steps(flow.rows[0]![0]!);
    return (
        <View>
            {lead ? <RootBox lead={lead} count={flow.pieceByKey.size} /> : null}
            {flow.rows.map((parts, row) => (
                <React.Fragment key={row}>
                    {row > 0 || lead ? between : null}
                    <View style={styles.stack}>{parts.map(part => (
                        <PartBox step={props.steps} key={part.key} part={part} flow={flow} open={isOpen(part.key)} slim={false} onToggle={() => props.onToggle(part.key)}><View style={styles.steps}>{steps(part)}</View></PartBox>
                    ))}</View>
                </React.Fragment>
            ))}
        </View>
    );
}

const STEP_WORDS = ['now', 'afterThat', 'then'] as const;
const STEP_ORDER: readonly WorkPiece['group'][] = ['needs_you', 'failed', 'ready_for_review', 'working', 'can_start', 'stopped', 'waiting'];

function PartSteps(props: Readonly<{ part: WorkFlowPart; flow: WorkFlow; entryByKey: ReadonlyMap<string, FlowEntry>; projection: WorkProjection; onOpen: OpenPiece }>) {
    const { entryByKey, flow, onOpen, part } = props;
    const { done, steps } = React.useMemo(() => {
        const left = part.pieces.filter(piece => !isFinishedPiece(piece));
        const { columns } = projectTaskFlow(left.map(({ key: id }) => ({ id, blockedBy: flow.before.get(id) })));
        const steps: WorkPiece[][] = [];
        for (const piece of left) {
            (steps[columns.get(piece.key)!] ??= []).push(piece);
        }
        for (const step of steps) {
            step.sort((a, b) => STEP_ORDER.indexOf(a.group) - STEP_ORDER.indexOf(b.group));
        }
        return { done: part.finished, steps };
    }, [flow, part]);
    return <>
        {done === 0 ? null : <Text variant="body" style={styles.quiet}>{t('stepIn.flow.doneBefore', { count: done })}</Text>}
        {steps.map((pieces, index) => (
            <View key={index} style={index > 0 ? styles.nextStep : null}>
                <View style={styles.stepName} accessibilityRole="header">
                    <Text variant="body" emphasis="semiBold">{t(`stepIn.flow.${STEP_WORDS[index] ?? 'andThen'}`)}</Text>
                    <Text variant="body" style={[styles.quiet, styles.numbers]}>{pieces.length}</Text>
                </View>
                <View style={styles.stepRows}>{pieces.map((piece, index) => {
                    const workers = entryByKey.get(piece.key)?.workers ?? NO_WORKERS;
                    return <WorkPieceRow key={piece.key} piece={piece} ruled={index > 0} workers={workers} waiting={countHeldByQuiet(props.projection, piece, workers)} onOpen={onOpen} />;
                })}</View>
            </View>
        ))}
    </>;
}

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    // The rows' marks stand under the heading, their fill reaches past it.
    stepRows: { marginHorizontal: -HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    numbers: { flexShrink: 0, fontVariant: ['tabular-nums'] },
    words: { flexShrink: 1, minWidth: 0 },
    head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, minHeight: 48, marginTop: 2, marginBottom: 28 },
    narrowHead: { marginBottom: 14 },
    headWords: { flexShrink: 1, minWidth: 0, marginRight: 14 },
    narrowHeadWords: { width: '100%' },
    outcome: { width: '100%' },
    placed: { position: 'absolute' },
    unseen: { opacity: 0 },
    box: { borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[1]) },
    boxHovered: { borderColor: theme.colors.text.tertiary },
    face: { flexDirection: 'row', alignItems: 'center', gap: 11, height: 66, paddingLeft: 13, paddingRight: 15 },
    slimFace: { flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', gap: 8, height: 96, paddingRight: 13 },
    name: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 11 },
    slimName: { flex: 0, flexBasis: 'auto', maxWidth: '100%', gap: 9 },
    foot: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 32, marginHorizontal: 15, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle },
    marks: { flexDirection: 'row', alignItems: 'flex-end', gap: MARK_GAP_PX },
    markColumn: { flexDirection: 'column-reverse', gap: MARK_GAP_PX },
    openBox: { borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    openGround: { borderRadius: 15, backgroundColor: theme.colors.text.primary, opacity: 0.035 },
    leaves: { position: 'absolute', left: BOX_INSET_PX + CARD_PX - 27, top: HEAD_PX, bottom: 0, width: 1.5 },
    openHead: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: HEAD_PX, paddingLeft: 6, paddingRight: 12 },
    openName: { flexDirection: 'row', alignItems: 'center', gap: 9, height: 36, paddingHorizontal: 9, borderRadius: 10, flexShrink: 1, minWidth: 0 },
    openNote: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7 },
    pressed: { backgroundColor: theme.colors.surface.selected },
    // The shared Flow keeps 8 of its own around its cards.
    inside: { paddingHorizontal: BOX_INSET_PX - 9, paddingBottom: BOX_INSET_PX - 8, marginTop: -8 },
    agents: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    stack: { gap: 10 },
    between: { alignSelf: 'center', width: 2, height: 28, backgroundColor: theme.colors.border.default },
    betweenDot: { position: 'absolute', left: -2, top: 11, width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.text.secondary },
    steps: { paddingHorizontal: 14, paddingBottom: 10 },
    stepName: { flexDirection: 'row', gap: 7, paddingTop: 8, paddingBottom: 2 },
    nextStep: { marginTop: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle },
    rest: { gap: 10, marginTop: 30 },
}));
