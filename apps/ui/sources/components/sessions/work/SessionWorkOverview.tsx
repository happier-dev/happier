import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable, PiecePicture, type PiecePictureGroup, type PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

import { formatMachineDuration, formatWorkEstimateDuration } from '@/components/machines/durationWords';
import { useElapsedMs } from '@/components/sessions/agents/presentation/agentActivityClock';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import { canChooseWork, groupWorkForBoard, hasWorkOverview, indexWorkItems, readPieceWorkers, readWorkLeads } from './workBoardEntries';
import { presentWorkItem } from './WorkItemRow';
import { readPieceQuietSince, useOpenWorkPiece } from './WorkPieceRow';
import { SessionWorkComputersLine } from './SessionWorkComputersLine';
import { readPieceLevel, readWorkMinutesRemaining, readWorkPace, type WorkPiece } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';
import { useWorkSelection } from './workSelection';
import { readWorkPieceNoun } from './WorkShowFilter';

/** From here on the piece that takes longest is named beside the numbers. */
const LONG_MS = 15 * 60_000;

/**
 * At a glance: how far the job is, one square mark for each piece in the state its owner reports, and how many agents
 * work on it. A job without pieces counts its agents, drawn round, under whoever leads them.
 */
export const SessionWorkOverview = React.memo(function SessionWorkOverview(props: Readonly<{
    projection: WorkProjection;
    size: 'pane' | 'page';
    /** New work of the whole job is held: said where it otherwise says how many work. */
    pauseLabel?: string;
    /** The compact view shows its pause notice elsewhere. */
    paused?: boolean;
    /** A folder's Sessions: how many work and who leads them, in the page's own words. */
    workingLabel?: string;
    /** On a phone: what needs the person, before the picture. */
    asking?: React.ReactNode;
    onOpenItem: (item: WorkItem) => void;
}>) {
    const { onOpenItem, pauseLabel, projection, workingLabel } = props;
    const theme = useWorkTheme();
    const page = props.size === 'page';
    const agents = React.useMemo(() => groupWorkForBoard(projection, 'agents'), [projection]);
    const { pieces } = projection;
    const marks = pieces.length > 0 ? pieces : agents;
    const markByKey = React.useMemo(() => new Map(marks.map((mark) => [mark.key, mark])), [marks]);
    const groups = React.useMemo((): readonly PiecePictureGroup[] => {
        if (pieces.length > 0) {
            const byPhase = new Map<string, WorkPiece[]>();
            for (const piece of pieces) {
                const phase = byPhase.get(piece.phase?.key ?? '');
                if (phase) phase.push(piece);
                else byPhase.set(piece.phase?.key ?? '', [piece]);
            }
            return [...byPhase].map(([key, own]): PiecePictureGroup => {
                const done = own.filter(({ group }) => group === 'done').length;
                return {
                    key, title: own[0]!.phase?.title ?? (byPhase.size > 1 ? t('sessionWork.overview.others') : ''),
                    summary: done === own.length ? describePieceGroup('done') : t('workStatus.items.tally', { done: String(done), total: String(own.length) }),
                    progress: done === own.length ? 'done' : done > 0 || own.some(({ group }) => group !== 'waiting' && group !== 'can_start') ? 'now' : 'later',
                    marks: own.map(piece => ({ key: piece.key, state: piece.group, step: 0, level: readPieceLevel(piece) })),
                };
            });
        }
        const leads = readWorkLeads(projection);
        const byLead = new Map<string, { lead: WorkItem | undefined; marks: PiecePictureMark[] }>();
        for (const { key, group } of agents) {
            const lead = leads.get(key);
            const mark = { key, state: group, step: 0, agent: true };
            const found = byLead.get(lead?.key ?? '');
            if (found) found.marks.push(mark);
            else byLead.set(lead?.key ?? '', { lead, marks: [mark] });
        }
        return [...byLead].map(([key, { lead, marks: own }]): PiecePictureGroup => ({
            key, title: lead?.title ?? (byLead.size > 1 ? t('sessionWork.show.agents') : ''),
            summary: t('workStatus.items.tally', { done: String(own.filter(({ state }) => state === 'done').length), total: String(own.length) }),
            progress: 'now', marks: own,
            ...(lead ? { mark: <AgentMarkGlyph agentId={lead.agentId} iconName={presentWorkItem(lead).iconName} size={14} /> } : {}),
        }));
    }, [agents, pieces, projection]);
    const { keys: chosen, selecting, several, toggle } = useWorkSelection();
    // A chosen helper lights the pieces it is on.
    const chosenKeys = React.useMemo(() => !selecting ? undefined : pieces.length === 0 ? chosen
        : new Set(pieces.filter(({ key, workerKeys }) => chosen.has(key) || workerKeys.some(worker => chosen.has(worker))).map(({ key }) => key)), [chosen, pieces, selecting]);
    const describe = React.useCallback((key: string) => {
        const mark = markByKey.get(key)!;
        return 'item' in mark && mark.item ? { title: mark.item.title, state: mark.item.status.word }
            : { title: 'title' in mark ? mark.title : '', state: describePieceGroup(mark.group) };
    }, [markByKey]);
    const openPiece = useOpenWorkPiece(onOpenItem);
    const open = React.useCallback((key: string) => {
        const mark = markByKey.get(key);
        if (mark && several && canChooseWork(mark)) toggle(key);
        else if (mark && 'ref' in mark) openPiece(mark, readPieceWorkers(mark, indexWorkItems(projection)));
        else if (mark && 'item' in mark && mark.item) onOpenItem(mark.item);
    }, [markByKey, onOpenItem, openPiece, projection, several, toggle]);
    const working = agents.filter(({ group }) => group === 'working').length;
    const said = pauseLabel ?? workingLabel ?? (working > 0 ? t('sessionWork.overview.agentsWorking', { count: working }) : '');
    if (!hasWorkOverview(projection, agents)) return pauseLabel ? <Text variant="body" style={styles.quiet}>{said}</Text> : null;
    const done = String(marks.filter(({ group }) => group === 'done').length);
    const total = String(marks.length);
    const sentence = pieces.length === 0 ? t('sessionWork.overview.ofAgents', { total })
        : t(OF_PIECES[readWorkPieceNoun(pieces)], { total });
    // A folder's Sessions have no common job: no line about the computers it takes, and no piece it all waits for.
    const folder = workingLabel !== undefined;
    const workers = <WorkersAtWork said={said} beside={!page} pieces={pieces} pieceCounts={projection.pieceCounts}
        paused={folder || pauseLabel !== undefined || props.paused === true} />;
    const computers = folder ? null : <SessionWorkComputersLine projection={projection} size={props.size} />;
    return (<>
        <View testID="session-work-overview" style={page ? styles.page : styles.pane}>
            <View style={page ? styles.pageNumbers : styles.numbers}>
                <View style={styles.headline}>
                    <View style={styles.headline} accessible accessibilityLabel={`${done} ${sentence.replace('\n', ' ')}`}>
                        <Text variant="display" emphasis="semiBold" style={page ? styles.pageFigure : styles.figure}>{done}</Text>
                        <Text variant="label" style={styles.sentence}>{sentence}</Text>
                    </View>
                    {page ? null : workers}
                </View>
                {page ? workers : null}
                {folder ? null : <LongestPiece projection={projection} onOpen={open} />}
            </View>
            {page ? null : computers}
            {props.asking}
            <View style={page ? [styles.pagePicture, folder ? styles.eachPicture : null] : null}>
                <PiecePicture accessibilityLabel={t('sessionWork.overview.label')} groups={groups} describe={describe} chosenKeys={chosenKeys} onOpen={open} narrowGroups="blocks" each={folder}
                    emptyLabel="" theme={theme} testID="session-work-overview-picture" />
            </View>
        </View>
        {page ? computers : null}
    </>);
});

/** How many work, and in the same sentence about how long what is left takes them. */
const WorkersAtWork = React.memo(function WorkersAtWork(
    { said, beside, pieces, pieceCounts, paused }: Pick<WorkProjection, 'pieces' | 'pieceCounts'> & Readonly<{ said: string; beside: boolean; paused: boolean }>,
) {
    const pace = React.useMemo(() => readWorkPace({ pieces, pieceCounts }, paused), [pieces, pieceCounts, paused]);
    const presented = useLayoutPresentationActive();
    const viewed = useHostActivelyViewed();
    const readNextRefresh = React.useCallback((nowMs: number) => (
        pace && readWorkMinutesRemaining(pace, nowMs) !== undefined ? pace.staleAtMs : null
    ), [pace]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, presented && viewed && pace !== undefined);
    const minutes = readWorkMinutesRemaining(pace, nowMs);
    const sentence = minutes === undefined ? said : t('sessionWork.timeToGo', { working: said || null, duration: formatWorkEstimateDuration(minutes) });
    return sentence === '' ? null : <Text testID="session-work-overview-at-work" variant="body" style={[styles.quiet, beside ? styles.beside : null]}>{sentence}</Text>;
});

/** The piece a person may want to look into: whose helper gives no word, or else the one somebody has long been at. */
function LongestPiece(props: Readonly<{ projection: WorkProjection; onOpen: (key: string) => void }>) {
    const longest = React.useMemo(() => {
        const items = indexWorkItems(props.projection);
        let found: Readonly<{ piece: WorkPiece; startedAtMs: number; quiet: boolean }> | undefined;
        for (const piece of props.projection.pieces) {
            const workers = readPieceWorkers(piece, items);
            const quietSinceMs = readPieceQuietSince(piece, workers);
            const startedAtMs = quietSinceMs ?? (piece.group === 'working' ? workers[0]?.timelineStartedAtMs : null);
            const quiet = quietSinceMs !== null;
            if (startedAtMs != null && (found === undefined || (quiet === found.quiet ? startedAtMs < found.startedAtMs : quiet))) found = { piece, startedAtMs, quiet };
        }
        return found;
    }, [props.projection]);
    return longest === undefined ? null : <LongestPieceLine {...longest} onOpen={props.onOpen} />;
}

function LongestPieceLine(props: Readonly<{ piece: WorkPiece; startedAtMs: number; quiet: boolean; onOpen: (key: string) => void }>) {
    const elapsedMs = useElapsedMs(props.startedAtMs);
    if (!props.quiet && elapsedMs < LONG_MS) return null;
    return (
        <HappierPressable accessibilityRole="button" onPress={() => props.onOpen(props.piece.key)} testID="session-work-overview-longest" style={styles.longest}>
            <Text variant="body" emphasis={props.quiet ? 'medium' : undefined} style={props.quiet ? null : styles.quiet}>{t(props.quiet ? 'stepIn.flow.noWordFrom' : 'sessionWork.overview.longest', { name: props.piece.title, duration: formatMachineDuration(elapsedMs) })}</Text>
        </HappierPressable>
    );
}

const OF_PIECES = { sessions: 'sessionWork.overview.ofSessions', tasks: 'sessionWork.overview.ofTasks', issues: 'sessionWork.overview.ofIssues', pieces: 'sessionWork.overview.ofPieces' } as const;

const styles = StyleSheet.create((theme) => ({
    pane: { gap: theme.space.s16, paddingHorizontal: theme.space.s16 },
    page: { flexDirection: 'row', alignItems: 'flex-start', columnGap: 36, paddingBottom: theme.space.s16 },
    numbers: { gap: theme.space.s6 },
    pageNumbers: { width: 214, gap: theme.space.s8 },
    headline: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    figure: { fontSize: 46, lineHeight: 46, letterSpacing: -1.8, fontVariant: ['tabular-nums'] },
    pageFigure: { fontSize: 60, lineHeight: 60, letterSpacing: -2.6, fontVariant: ['tabular-nums'] },
    sentence: { fontWeight: '400', lineHeight: 19, flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
    beside: { flex: 1, textAlign: 'right' },
    longest: { alignSelf: 'flex-start', maxWidth: '100%' },
    pagePicture: { flex: 1, minWidth: 0 },
    eachPicture: { alignSelf: 'center' },
}));
