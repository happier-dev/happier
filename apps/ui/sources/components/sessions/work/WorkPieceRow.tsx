import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, HappierWorkDisclosureLine, HappierWorkSummary, joinHappierFacts, PIECE_GROUP_ORDER, PieceMark, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { describePieceGroup, describePieceState, PIECE_COLUMNS, pieceColumn } from '@/components/work/status/workStatusBuckets';
import { WORK_STATUS_WORKING_SPINNER_VARIANT } from '@/components/work/status/workStatusTreatment';
import { isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { machinePresetCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { t } from '@/text';
import { describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';

import { canChooseWork, indexWorkItems, readPieceWorkers } from './workBoardEntries';
import { presentWorkItem, WorkRowShell } from './WorkItemRow';
import { WorkFailureCards } from './WorkFailureCards';
import type { WorkCauseRepair } from './workFailureCause';
import { groupPiecesByCause, readPieceLevel, readPieceSteps, type WorkPiece } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';
import { WorkSection } from './WorkSection';
import { WorkRowChoice } from './WorkRowChoice';
import { useFolderLeadNote, WorkRowEnd } from './WorkRowEnd';
import { WorkSessionQuestion } from './WorkSessionQuestion';
import { useOptionalWorkSelection } from './workSelection';
import { countWaitingPieces } from './workFlow';
import { describeNoWord, NoWordFor, renderWorkTime } from './workTime';

/** Who is on a piece: whoever works on it now in full, the others standing back. */
export function WorkPieceAgentMark(props: Readonly<{ piece: WorkPiece; worker: WorkItem; size: number }>) {
    return (
        <View style={props.worker.status.bucket === 'working' && props.worker.key !== props.piece.assignedKey ? null : styles.standsBack}>
            <AgentMarkGlyph agentId={props.worker.agentId} iconName={presentWorkItem(props.worker).iconName} size={props.size} />
        </View>
    );
}

/** The pieces one agent is on, beside each other in the order of the job: on its card and at its place on the Map. */
export function WorkPieceMarks(props: Readonly<{ workerKey: string; pieces: readonly WorkPiece[]; size?: number }>) {
    const { pieces, workerKey } = props;
    const theme = useWorkTheme();
    const done = String(pieces.filter(({ group }) => group === 'done').length);
    return (
        <View testID={`session-work-piece-marks:${workerKey}`} style={styles.marks} accessible accessibilityRole="image"
            accessibilityLabel={t('workStatus.items.done', { done, total: String(pieces.length) })}>
            {pieces.slice(0, SHOWN_MARKS).map(piece => <PieceMark key={piece.key} state={piece.group} level={readPieceLevel(piece)} size={props.size ?? 10} theme={theme} />)}
            {pieces.length > SHOWN_MARKS ? <Text variant="meta" style={styles.moreMarks}>{`+${pieces.length - SHOWN_MARKS}`}</Text> : null}
        </View>
    );
}

function findAskingWorker(piece: WorkPiece, workers: readonly WorkItem[]): WorkItem | undefined {
    return workers.find(worker => worker.key !== piece.assignedKey && isWorkStatusNeedsYou(worker.status));
}

/** What a piece says under its name: that it failed or could start where its column says less, then what goes on with it. */
export function describePieceWork(piece: WorkPiece, workers: readonly WorkItem[]): string | null {
    return joinHappierFacts(describePieceState(piece.group), describePieceDoing(piece, workers), describeOutsideAccess(piece))
        // Whoever made it left no word, so its mark says where the piece stands.
        || (piece.group === 'ready_for_review' ? t('stepIn.notChecked') : null);
}

/** What goes on with a piece: what it waits for, or from whoever is on it now: what is asked, the step it is at, what it does or said last, how many steps are done, or that agent's own name. */
function describePieceDoing(piece: WorkPiece, workers: readonly WorkItem[]): string | null {
    if (piece.waitsFor) {
        const { title: name, more } = piece.waitsFor;
        return more === 0 ? t('sessionWork.pieces.waitsFor', { name }) : t('sessionWork.pieces.waitsForMore', { name, count: more });
    }
    const asking = piece.group === 'needs_you' ? findAskingWorker(piece, workers) : undefined;
    const first = asking ?? workers[0];
    const name = first && first.title !== piece.title ? first.title : null;
    if (first && first.key === piece.assignedKey) return name;
    if (first?.asks) return first.asks;
    if (first?.steps && first.status.bucket === 'working') return t('stepIn.step', first.steps);
    return first?.doing ?? (piece.group === 'working' ? describePieceSteps(piece) : null) ?? name;
}

function describePieceSteps({ steps }: WorkPiece): string | null {
    return steps?.kind === 'task' ? t('sessionWork.progress', steps) : steps ? describeWorkflowRunProgress(steps.progress) : null;
}

/** One small line for each step of a piece: behind it, at it now, or still to come. Its label for readers says the count. */
export function WorkPieceStepMarks({ piece }: Readonly<{ piece: WorkPiece }>) {
    const steps = piece.group === 'working' || piece.group === 'ready_for_review' ? readPieceSteps(piece) : undefined;
    if (!steps || steps.total < 2 || steps.total > SHOWN_STEPS) return null;
    return <View testID={`session-work-piece-steps:${piece.key}`} style={styles.steps} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {Array.from({ length: steps.total }, (_, index) => <View key={index} style={[styles.step,
            index < steps.completed ? styles.stepDone : index === steps.completed && piece.group === 'working' ? styles.stepNow : null]} />)}
    </View>;
}

/** Since when whoever works on a piece gave no word; null while they do, or nobody said so. */
export function readPieceQuietSince(piece: WorkPiece, workers: readonly WorkItem[]): number | null {
    return piece.group === 'working' ? workers[0]?.quietSinceMs ?? null : null;
}

/** How many pieces can't go on without this one, where whoever works on it gives no word. */
export const countHeldByQuiet = (projection: WorkProjection, piece: WorkPiece, workers: readonly WorkItem[]) =>
    readPieceQuietSince(piece, workers) === null ? undefined : countWaitingPieces(projection, piece.key);

function describeOutsideAccess(piece: WorkPiece): string | null {
    const source = piece.sourceUnavailable;
    if (!source) return null;
    if (source.reason === 'permission') return t('sessionWork.pieces.cannotOpenSource', { source: source.tracker });
    if (source.reason === 'disconnected') return t('newSession.missingForJob.notConnected', { name: source.tracker });
    return t('promptLibrary.registriesStatus.unreachableSource', { source: source.tracker });
}

export function describePieceForReaders(piece: WorkPiece, workers: readonly WorkItem[]): string {
    const quietSinceMs = readPieceQuietSince(piece, workers);
    const sourceAccess = describeOutsideAccess(piece);
    const steps = piece.group === 'working' ? describePieceSteps(piece) : null;
    return [...(sourceAccess === null ? [] : [sourceAccess]), t('sessionWork.row.a11y', { title: piece.title, status: describePieceGroup(piece.group) }), ...(quietSinceMs === null ? [] : [describeNoWord(Date.now() - quietSinceMs)]), ...(steps === null ? [] : [steps]),
        ...workers.map(worker => worker.title).filter(name => name !== piece.title)].join(', ');
}

/** A piece opens its own page. While somebody on it asks the person something, it leads to that question. */
export function useOpenWorkPiece(onOpenItem: (item: WorkItem) => void) {
    const router = useRouter();
    return React.useCallback((piece: WorkPiece, workers: readonly WorkItem[]) => {
        const asking = findAskingWorker(piece, workers);
        if (asking) onOpenItem(asking);
        else if (piece.href !== undefined) router.push(piece.href as never);
        else if (workers[0]) onOpenItem(workers[0]);
    }, [onOpenItem, router]);
}

/** Opens where the one thing that holds several pieces up is dealt with. */
export function useRepairWorkCause(projection: WorkProjection, onOpenItem: (item: WorkItem) => void) {
    const router = useRouter();
    const openPiece = useOpenWorkPiece(onOpenItem);
    return useEventCallback((repair: WorkCauseRepair) => {
        if ('href' in repair) return router.push(repair.href as never);
        if (repair.kind === 'preset') return router.push(machinePresetCollectionHref(repair) as never);
        const items = indexWorkItems(projection);
        if (repair.kind === 'piece') {
            const piece = projection.pieces.find(({ key }) => key === repair.key);
            if (piece) openPiece(piece, readPieceWorkers(piece, items));
            return;
        }
        const item = items.get(repair.key);
        if (item) onOpenItem(item);
    });
}

export const WorkPieceRow = React.memo(function WorkPieceRow(props: Readonly<{
    piece: WorkPiece; workers: readonly WorkItem[]; onOpen: (piece: WorkPiece, workers: readonly WorkItem[]) => void;
    /** Parted from the row above by a fine line. */
    ruled?: boolean;
    /** How many pieces can't go on without this one; said where nobody gives word. */
    waiting?: number;
}>) {
    const { onOpen, piece, workers } = props;
    const theme = useWorkTheme();
    const label = describePieceForReaders(piece, workers);
    const quietSinceMs = readPieceQuietSince(piece, workers);
    const sourceAccess = describeOutsideAccess(piece);
    const alone = workers.find(({ folderSession }) => folderSession !== undefined);
    const leadNote = useFolderLeadNote(alone);
    const doing = quietSinceMs === null ? joinHappierFacts(describePieceWork(piece, workers), leadNote) || null : (
        <>{sourceAccess === null ? null : `${sourceAccess} · `}<NoWordFor sinceMs={quietSinceMs} waiting={props.waiting} />{leadNote === null ? null : ` · ${leadNote}`}</>
    );
    const column = pieceColumn(piece.group);
    const working = column === 'working';
    const time = renderWorkTime(piece.group, workers[0]);
    const byline = doing === null && workers.length === 0 ? null : { asFacts: true, text: doing ?? '', leading: workers.length === 0 ? null : (
        <View style={styles.agents}>
            {workers.slice(0, SHOWN_AGENTS).map(worker => <WorkPieceAgentMark key={worker.key} piece={piece} worker={worker} size={14} />)}
        </View>
    ) };
    const selection = useOptionalWorkSelection();
    return (
        <WorkRowChoice itemKey={piece.key} name={piece.title} canChoose={canChooseWork(piece)} inset={HAPPIER_WORK_PANE_METRICS.rowInsetPx}>{row => (
        <View style={[alone === undefined ? null : styles.withEnd, selection === null ? null : styles.besideCheck, row.chosen || row.hovered ? [styles.chosen, { backgroundColor: row.chosen ? theme.colors.selected : theme.colors.hover }] : null]}>
        {props.ruled && !row.chosen && !row.hovered ? <View style={styles.rule} pointerEvents="none" /> : null}
        <View style={alone === undefined ? null : styles.rowBesideEnd}>
        <WorkRowShell testID={`session-work-piece:${piece.key}`} accessibilityLabel={label} oneRow
            onPress={row.choose ?? (() => onOpen(piece, workers))}
            trailingAccessory={time === null && !working ? undefined : (
                <View style={styles.end} accessible={false} importantForAccessibility="no-hide-descendants">
                    {time}
                    {working ? <ActivitySpinner size={12} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} color={theme.colors.secondaryText} /> : null}
                </View>
            )}>
            <HappierWorkSummary title={piece.title} phase={piece.group === 'needs_you' ? 'attention' : 'finished'} attentionMark={false}
                quiet={column === 'waiting' || (alone !== undefined && column === 'done')} facts={NO_FACTS} accessibilityLabel={label} theme={theme} host={WORK_HOST}
                mark={<View style={byline === null ? null : styles.betweenLines}><PieceMark state={piece.group} level={readPieceLevel(piece)} size={16} theme={theme} /></View>}
                byline={byline} />
        </WorkRowShell>
        </View>
        {alone === undefined ? null : <WorkRowEnd item={alone} onOpen={() => onOpen(piece, workers)} />}
        </View>
        )}</WorkRowChoice>
    );
});

/**
 * The job's pieces in the List, in the groups the Board has as columns: the first of each, and how many more there
 * are. Whoever is on no piece stands under the pieces of the same group.
 */
export const WorkPieceSection = React.memo(function WorkPieceSection(props: Readonly<{
    projection: WorkProjection; onOpenItem: (item: WorkItem) => void;
    agents?: ReadonlyMap<PieceGroup, readonly WorkItem[]>;
    renderAgents?: (column: PieceGroup, agents: readonly WorkItem[]) => React.ReactNode;
    /** The Home of a folder's Sessions, whose questions are answered here. */
    serverId?: string | null;
    /** One operation on everybody at work, beside that heading. */
    workingAction?: React.ReactNode;
}>) {
    const { agents, projection, renderAgents } = props;
    const open = useOpenWorkPiece(props.onOpenItem);
    // What went wrong and what could start stand before the others of their group.
    // Whoever gave no word for long stands first of those at work.
    const itemByKey = React.useMemo(() => indexWorkItems(projection), [projection]);
    const pieces = React.useMemo(() => PIECE_GROUP_ORDER.flatMap(group => quietFirst(projection.pieces.filter(piece => piece.group === group),
        piece => readPieceQuietSince(piece, readPieceWorkers(piece, itemByKey)) !== null)), [itemByKey, projection.pieces]);
    const causes = React.useMemo(() => groupPiecesByCause(projection), [projection]);
    const repair = useRepairWorkCause(projection, props.onOpenItem);
    const causesOf = (column: PieceGroup) => causes.filter(group => group.column === column);
    return <>{PIECE_COLUMNS.map(column => <WorkPieceGroup key={column} projection={projection} before={causesOf(column).length > 0 ? <WorkFailureCards projection={projection} groups={causesOf(column)} onRepair={repair} /> : null} column={column} pieces={pieces} itemByKey={itemByKey} onOpen={open}
        agentCount={agents?.get(column)?.length ?? 0} action={column === 'working' ? props.workingAction : undefined} serverId={props.serverId ?? null} onOpenItem={props.onOpenItem}>
        {agents?.has(column) ? renderAgents?.(column, agents.get(column)!) : null}
    </WorkPieceGroup>)}</>;
});

function WorkPieceGroup(props: Readonly<{
    projection: WorkProjection; column: PieceGroup; pieces: readonly WorkPiece[]; itemByKey: ReadonlyMap<string, WorkItem>;
    onOpen: (piece: WorkPiece, workers: readonly WorkItem[]) => void;
    serverId: string | null; onOpenItem: (item: WorkItem) => void;
    agentCount: number; before: React.ReactNode; action?: React.ReactNode; children?: React.ReactNode;
}>) {
    const { agentCount, column, itemByKey } = props;
    const selection = useOptionalWorkSelection();
    const theme = useWorkTheme();
    const [shown, setShown] = React.useState(FIRST_ROWS);
    const pieces = props.pieces.filter(({ group }) => pieceColumn(group) === column);
    const before = props.before === null ? null : <View style={styles.before}>{props.before}</View>;
    if (pieces.length + agentCount === 0) return before;
    const questions = column === 'needs_you' ? pieces.flatMap(piece => piece.ref.kind === 'session' ? readPieceWorkers(piece, itemByKey).slice(0, 1) : []) : [];
    if (questions.length > 0) return <>
        {before}
        <WorkSection testID={`session-work-piece-section:${column}`} title={describePieceGroup(column)} countMode="none" count={questions.length} headingTone="quiet">
            <View style={styles.questions}>{questions.map(item => <WorkSessionQuestion key={item.key} item={item} serverId={props.serverId} onOpenItem={props.onOpenItem} />)}</View>
        </WorkSection>
    </>;
    const rest = pieces.length - shown;
    const chosen = selection?.selecting === true ? pieces.filter(({ key }) => selection.keys.has(key)).length : 0;
    const agents = t('sessionWork.board.agents', { count: agentCount });
    const tally = agentCount === 0 ? pieces.length : pieces.length === 0 ? agents : `${pieces.length} ${t('sessionWork.board.andAgents', { agents })}`;
    return <>
        {before}
        <WorkSection testID={`session-work-piece-section:${column}`} title={describePieceGroup(column)} countMode="quiet" headingTone="quiet" action={props.action}
            count={chosen === 0 ? tally : joinHappierFacts(String(tally), t('stepIn.chosen', { count: chosen }))}>
            {pieces.slice(0, shown).map((piece, index) => {
                const workers = readPieceWorkers(piece, itemByKey);
                return <WorkPieceRow key={piece.key} piece={piece} ruled={index > 0} workers={workers} onOpen={props.onOpen}
                    waiting={countHeldByQuiet(props.projection, piece, workers)} />;
            })}
            {rest > 0 ? (
                <HappierWorkDisclosureLine testID={`session-work-piece-section-more:${column}`} label={t('sessionWork.showMore', { count: Math.min(rest, MORE_ROWS) })}
                    onPress={() => setShown(count => count + MORE_ROWS)} theme={theme} host={WORK_HOST} />
            ) : null}
            {props.children}
        </WorkSection>
    </>;
}

/** The same order, with those nobody heard of for long at its head. */
export function quietFirst<T>(all: readonly T[], isQuiet: (one: T) => boolean): readonly T[] {
    const quiet = all.filter(isQuiet);
    return quiet.length === 0 ? all : [...quiet, ...all.filter(one => !isQuiet(one))];
}

const NO_FACTS: readonly string[] = Object.freeze([]);
const SHOWN_AGENTS = 3;
const SHOWN_MARKS = 24;
/** More than these don't fit beside what a card says; there the mark alone says how far it is. */
const SHOWN_STEPS = 8;
const FIRST_ROWS = 6;
const MORE_ROWS = 40;

const styles = StyleSheet.create((theme) => ({
    questions: { gap: 10, paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx, paddingBottom: 8 },
    before: { paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
    /** The row and its time as one chosen thing. */
    chosen: { borderRadius: 10 },
    rule: { position: 'absolute', top: 0, left: HAPPIER_WORK_PANE_METRICS.rowInsetPx, right: HAPPIER_WORK_PANE_METRICS.rowInsetPx, height: 1, backgroundColor: theme.colors.border.subtle },
    rowBesideEnd: { flex: 1, minWidth: 0 },
    withEnd: { flexDirection: 'row', alignItems: 'center', paddingRight: 6 },
    /** Where pieces can be chosen, the check has a column of its own before the mark. */
    besideCheck: { paddingLeft: 26 },
    standsBack: { opacity: 0.45 },
    agents: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    end: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    marks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 3 },
    steps: { flexDirection: 'row', alignSelf: 'flex-end', gap: 3, paddingBottom: 5 },
    step: { width: 9, height: 3, borderRadius: 2, backgroundColor: theme.colors.text.primary, opacity: 0.16 },
    stepDone: { opacity: 0.46 },
    stepNow: { opacity: 1 },
    moreMarks: { color: theme.colors.text.secondary },
    // The mark belongs to both lines; its column stands at the first.
    betweenLines: { top: 10 },
}));
