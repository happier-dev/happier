import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierWorkDisclosureLine, HappierWorkSummary, PIECE_GROUP_ORDER, PieceMark } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { Text } from '@/components/ui/text/Text';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { t } from '@/text';

import { indexWorkItems, readPieceWorkers } from './workBoardEntries';
import { presentWorkItem, WorkRowShell } from './WorkItemRow';
import type { WorkPiece } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';
import { describeWorkPieces } from './WorkShowFilter';
import { WorkSection } from './WorkSection';
import { useOptionalWorkSelection } from './workSelection';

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
            {pieces.slice(0, SHOWN_MARKS).map(piece => <PieceMark key={piece.key} state={piece.group} size={props.size ?? 10} theme={theme} />)}
            {pieces.length > SHOWN_MARKS ? <Text variant="meta" style={styles.moreMarks}>{`+${pieces.length - SHOWN_MARKS}`}</Text> : null}
        </View>
    );
}

function findAskingWorker(piece: WorkPiece, workers: readonly WorkItem[]): WorkItem | undefined {
    return workers.find(worker => worker.key !== piece.assignedKey && isWorkStatusNeedsYou(worker.status));
}

/** What goes on with a piece: what it waits for, or from whoever is on it now: what is asked, the step it is at, or that agent's own name. */
export function describePieceWork(piece: WorkPiece, workers: readonly WorkItem[]): string | null {
    if (piece.waitsFor) {
        const { title: name, more } = piece.waitsFor;
        return more === 0 ? t('sessionWork.pieces.waitsFor', { name }) : t('sessionWork.pieces.waitsForMore', { name, count: more });
    }
    const asking = piece.group === 'needs_you' ? findAskingWorker(piece, workers) : undefined;
    const first = asking ?? workers[0];
    if (!first) return null;
    if (first.key === piece.assignedKey) return first.title;
    if (first.asks) return first.asks;
    if (first.steps && first.status.bucket === 'working') return t('stepIn.step', first.steps);
    return first.title === piece.title ? first.facts[0] ?? null : first.title;
}

export function describePieceForReaders(piece: WorkPiece, workers: readonly WorkItem[]): string {
    return [t('sessionWork.row.a11y', { title: piece.title, status: describePieceGroup(piece.group) }), ...workers.map(worker => worker.title)].join(', ');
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

const WorkPieceRow = React.memo(function WorkPieceRow(props: Readonly<{
    piece: WorkPiece; workers: readonly WorkItem[]; onOpen: (piece: WorkPiece, workers: readonly WorkItem[]) => void;
}>) {
    const { onOpen, piece, workers } = props;
    const theme = useWorkTheme();
    const label = describePieceForReaders(piece, workers);
    const doing = describePieceWork(piece, workers);
    const selection = useOptionalWorkSelection();
    const selecting = selection?.selecting === true;
    return (
        <WorkRowShell testID={`session-work-piece:${piece.key}`} accessibilityLabel={label}
            selected={selecting && selection.keys.has(piece.key)}
            onPress={() => { if (selecting) selection.toggle(piece.key); else onOpen(piece, workers); }}
            trailingAccessory={workers.length === 0 ? undefined : (
                <View style={styles.agents} accessible={false} importantForAccessibility="no-hide-descendants">
                    {workers.slice(0, SHOWN_AGENTS).map(worker => <WorkPieceAgentMark key={worker.key} piece={piece} worker={worker} size={16} />)}
                </View>
            )}>
            <HappierWorkSummary title={piece.title} phase={piece.group === 'needs_you' ? 'attention' : 'finished'} attentionMark={false}
                mark={<View style={styles.mark}><PieceMark state={piece.group} size={14} theme={theme} /></View>}
                facts={doing === null ? NO_FACTS : [doing]} accessibilityLabel={label} theme={theme} host={WORK_HOST}
                trailingState={{ word: describePieceGroup(piece.group), tone: piece.group === 'needs_you' ? 'attention' : piece.group === 'failed' ? 'danger' : 'neutral' }} />
        </WorkRowShell>
    );
});

/** The job's pieces in the List: first what needs the person and what moves, then the rest, a short start of each long tail. */
export const WorkPieceSection = React.memo(function WorkPieceSection(props: Readonly<{
    projection: WorkProjection; onOpenItem: (item: WorkItem) => void;
}>) {
    const { projection } = props;
    const theme = useWorkTheme();
    const open = useOpenWorkPiece(props.onOpenItem);
    const [shown, setShown] = React.useState(FIRST_ROWS);
    const pieces = React.useMemo(() => PIECE_GROUP_ORDER.flatMap(group => projection.pieces.filter(piece => piece.group === group)), [projection.pieces]);
    const itemByKey = React.useMemo(() => indexWorkItems(projection), [projection]);
    if (pieces.length === 0) return null;
    const rest = pieces.length - shown;
    return (
        <WorkSection testID="session-work-piece-section" title={describeWorkPieces(projection.pieces)} count={pieces.length} countMode="quiet">
            {pieces.slice(0, shown).map(piece => <WorkPieceRow key={piece.key} piece={piece} workers={readPieceWorkers(piece, itemByKey)} onOpen={open} />)}
            {rest > 0 ? (
                <HappierWorkDisclosureLine testID="session-work-piece-section-more" label={t('sessionWork.showMore', { count: Math.min(rest, MORE_ROWS) })}
                    onPress={() => setShown(count => count + MORE_ROWS)} theme={theme} host={WORK_HOST} />
            ) : null}
        </WorkSection>
    );
});

const NO_FACTS: readonly string[] = Object.freeze([]);
const SHOWN_AGENTS = 3;
const SHOWN_MARKS = 24;
const FIRST_ROWS = 12;
const MORE_ROWS = 40;

const styles = StyleSheet.create((theme) => ({
    standsBack: { opacity: 0.45 },
    agents: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    marks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 3 },
    moreMarks: { color: theme.colors.text.secondary },
    mark: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
}));
