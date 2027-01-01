import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierWorkStatusWord, joinHappierFacts, PieceMark } from '@happier-dev/plugin-ui/presentation';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { Text } from '@/components/ui/text/Text';
import { PieceGroupBoard, type PieceGroupBoardLayout, type PieceGroupBoardPart } from '@/components/work/board/PieceGroupBoard';
import { describePieceGroup, pieceColumn } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { presentWorkItem } from './WorkItemRow';
import { canChooseWork, groupWorkForBoard, hasWorkOverview, readWorkLeads, type WorkBoardEntry } from './workBoardEntries';
import { describePieceForReaders, describePieceWork, quietFirst, readPieceQuietSince, useOpenWorkPiece, useRepairWorkCause, WorkPieceAgentMark, WorkPieceMarks, WorkPieceStepMarks } from './WorkPieceRow';
import { WorkFailureCards } from './WorkFailureCards';
import { FolderWorkRowActionsContext, useFolderLeadNote, WorkRowEnd } from './WorkRowEnd';
import { WorkSessionQuestion } from './WorkSessionQuestion';
import { WorkSection } from './WorkSection';
import { groupPiecesByCause, readPieceLevel, type WorkPiece, type WorkPieceFilter } from './workPieces';
import { useOptionalWorkSelection } from './workSelection';
import { countWaitingPieces } from './workFlow';
import { describeExactWorkTime, NoWordFor, renderWorkTime } from './workTime';
import type { WorkItem, WorkProjection } from './workProjection';

type BoardEntry = WorkBoardEntry & Readonly<{ aside?: boolean }>;

const readAtMs = (entry: WorkBoardEntry) => { const item = entry.item ?? entry.workers?.[0]; return item?.outcomeAtMs ?? item?.atMs; };

const readEntryQuietSince = (entry: WorkBoardEntry) => entry.item === undefined ? readPieceQuietSince(entry.piece, entry.workers) : entry.item.quietSinceMs ?? null;

/** What needs the person first of all, over the picture of the job on a phone. */
export function WorkAskingCauses({ onOpenItem, projection, serverId = null }: Readonly<{ projection: WorkProjection; /** The Home of a folder's Sessions. */ serverId?: string | null; onOpenItem: (item: WorkItem) => void }>) {
    const groups = React.useMemo(() => groupPiecesByCause(projection).filter(({ column }) => column === 'needs_you'), [projection]);
    const repair = useRepairWorkCause(projection, onOpenItem);
    const questions = React.useMemo(() => readFolderQuestions(projection, groups), [groups, projection]);
    if (groups.length + questions.length === 0) return null;
    return <View style={styles.asking}>
        {groups.length === 0 ? null : <WorkFailureCards overPicture projection={projection} groups={groups} onRepair={repair} />}
        {questions.map(({ item }) => <WorkSessionQuestion key={item.key} item={item} serverId={serverId} onOpenItem={onOpenItem} />)}
    </View>;
}

/** The Sessions of a folder that wait for the person, each with its own words. What one cause holds up together stands on its cause's card. */
function readFolderQuestions(projection: WorkProjection, groups: readonly Readonly<{ pieces: readonly WorkPiece[] }>[]): readonly Readonly<{ key: string; item: WorkItem }>[] {
    const together = new Set(groups.flatMap(({ pieces }) => pieces.map(({ key }) => key)));
    return projection.sessions.flatMap(item => item.folderSession && !together.has(item.key)
        && projection.pieces.some(piece => piece.key === item.key && pieceColumn(piece.group) === 'needs_you') ? [{ key: item.key, item }] : []);
}

/** A folder's card: what goes on, and whom it reports to where somebody else leads it. */
function FolderPieceDoing({ doing, worker }: Readonly<{ doing: React.ReactNode; worker: WorkItem }>) {
    const note = useFolderLeadNote(worker);
    if (doing === null && note === null) return null;
    return <Text variant="meta" numberOfLines={2} style={styles.doing}>{doing}{doing !== null && note !== null ? ' · ' : null}{note}</Text>;
}

/** The Session's work as a Board: each piece with the marks of who is on it, and each agent without one, in its group. */
export const SessionWorkBoard = React.memo(function SessionWorkBoard(props: Readonly<{
    projection: WorkProjection;
    show?: WorkPieceFilter;
    layout: PieceGroupBoardLayout;
    /** The Home of a folder's Sessions. */
    serverId?: string | null;
    onOpenItem: (item: WorkItem) => void;
}>) {
    const { onOpenItem, projection, serverId = null, show = 'everything' } = props;
    // A folder's cards carry what can be done to their one Session.
    const folder = React.useContext(FolderWorkRowActionsContext) !== null;
    const phone = useDeviceType() === 'phone';
    const theme = useWorkTheme();
    // An unchanged item keeps its entry, so one helper's news redraws one card.
    const previous = React.useRef<readonly WorkBoardEntry[] | undefined>(undefined);
    const entries = React.useMemo(() => groupWorkForBoard(projection, show, previous.current), [projection, show]);
    React.useEffect(() => { previous.current = entries; }, [entries]);
    // Beside pieces, agents that have none are counted for themselves.
    const beside = entries.some(({ piece }) => piece !== undefined);
    const cards = React.useMemo((): readonly BoardEntry[] => quietFirst(beside ? entries.map(entry => entry.item === undefined ? entry : { ...entry, aside: true }) : entries,
        entry => readEntryQuietSince(entry) !== null), [beside, entries]);
    const leads = React.useMemo(() => readWorkLeads(projection), [projection]);
    const partOf = React.useCallback(({ item, piece }: BoardEntry): PieceGroupBoardPart | null => {
        if (item === undefined) return piece.phase;
        const lead = leads.get(item.key);
        return lead ? { key: lead.key, title: lead.title,
            ...(beside ? { mark: <AgentMarkGlyph agentId={lead.agentId} iconName={presentWorkItem(lead).iconName} size={14} /> } : {}) } : null;
    }, [beside, leads]);
    const anatomy = React.useMemo((): CollectionAnatomy<BoardEntry> => ({
        // Where a part's name doesn't say who, the card's own mark does.
        glyph: ({ group, item, piece }) => item === undefined ? <PieceMark state={group} level={readPieceLevel(piece)} size={15} theme={theme} />
            : leads.has(item.key) ? null : <AgentMarkGlyph agentId={item.agentId} iconName={presentWorkItem(item).iconName} size={15} />,
        title: entry => (entry.item ?? entry.piece).title,
        ...(folder ? { titleQuiet: ({ group }: BoardEntry) => group === 'done' } : {}),
        accessibilityLabel: entry => entry.item === undefined ? describePieceForReaders(entry.piece, entry.workers) : presentWorkItem(entry.item).accessibilityLabel,
        testID: ({ key }) => `session-work-board-card:${key}`,
        columnTitles: { title: '' },
        card: {
            age: entry => renderWorkTime(entry.group, entry.item, entry.item === undefined ? entry.workers[0] : entry.item, true),
            ...(folder ? { headerRight: (entry: BoardEntry) => {
                const session = entry.item === undefined ? entry.workers[0] : undefined;
                return session?.folderSession ? <WorkRowEnd item={session} size={phone ? 34 : 24} onOpen={() => onOpenItem(session)} /> : null;
            } } : {}),
            help: entry => describeExactWorkTime(entry.group, entry.item === undefined ? entry.workers[0] : entry.item),
            // The column says the state: the line says who is on it and what goes on, and a state's own word where that says more.
            facts: entry => {
                if (entry.item === undefined) {
                    const quietSinceMs = readEntryQuietSince(entry);
                    const doing = quietSinceMs === null ? describePieceWork(entry.piece, entry.workers)
                        : <NoWordFor strong sinceMs={quietSinceMs} waiting={countWaitingPieces(projection, entry.piece.key)} />;
                    if (doing === null && entry.workers.length === 0) return null;
                    return <>
                        {entry.workers.length === 0 ? null : <View style={styles.marks}>{entry.workers.slice(0, SHOWN_AGENTS)
                            .map(worker => <WorkPieceAgentMark key={worker.key} piece={entry.piece} worker={worker} size={14} />)}</View>}
                        {entry.workers[0]?.folderSession ? <FolderPieceDoing doing={doing} worker={entry.workers[0]} />
                            : doing === null ? null : <Text variant="meta" numberOfLines={2} style={styles.doing}>{doing}</Text>}
                        <WorkPieceStepMarks piece={entry.piece} />
                    </>;
                }
                const { group, item, key } = entry;
                const word = group === 'working' || group === 'done' || (pieceColumn(group) === group && item.status.word === describePieceGroup(group)) ? null
                    : <HappierWorkStatusWord tone={item.status.tone} theme={theme}>{item.status.word}</HappierWorkStatusWord>;
                // The part it stands under names its lead already.
                const lead = leads.get(key);
                const facts = joinHappierFacts(...item.facts.filter(fact => !lead || fact !== t('sessionWork.row.reportsTo', { lead: lead.title })));
                // An agent with several pieces carries them; its one piece is what its card says already.
                const pieces = show === 'agents' ? projection.piecesByWorkerKey.get(key) : undefined;
                if (item.quietSinceMs !== undefined) return <Text variant="meta" numberOfLines={2} style={styles.quiet}><NoWordFor strong sinceMs={item.quietSinceMs} /></Text>;
                if (word === null && facts === '' && pieces === undefined) return null;
                return <View style={styles.facts}>
                    {word}
                    {facts === '' ? null : <Text variant="meta" numberOfLines={2} style={styles.quiet}>{facts}</Text>}
                    {pieces === undefined ? null : <WorkPieceMarks workerKey={key} pieces={pieces} />}
                </View>;
            },
        },
    }), [folder, leads, onOpenItem, phone, projection, show, theme]);
    const repair = useRepairWorkCause(projection, onOpenItem);
    // There `WorkAskingCauses` says it over the picture already.
    const saidAbove = React.useMemo(() => props.layout === 'tabs' && hasWorkOverview(projection, groupWorkForBoard(projection, 'agents')), [projection, props.layout]);
    const gathered = React.useMemo(() => {
        const shown = new Set(entries.map(({ key }) => key));
        const groups = groupPiecesByCause(projection, shown);
        return GATHERED_COLUMNS.flatMap(column => {
            const own = groups.filter(group => group.column === column);
            const questions = column === 'needs_you' ? readFolderQuestions(projection, own) : [];
            return own.length + questions.length === 0 ? [] : [{ column, keys: new Set([...own.flatMap(({ pieces, helpers }) => [...pieces, ...helpers].map(({ key }) => key)), ...questions.map(({ key }) => key)]),
                content: saidAbove && column === 'needs_you' ? null : <View style={styles.asking}>
                    {own.length === 0 ? null : <WorkFailureCards projection={projection} groups={own} onRepair={repair} />}
                    {questions.map(({ item }) => <WorkSessionQuestion key={item.key} item={item} serverId={serverId} onOpenItem={onOpenItem} />)}
                </View>,
                // What needs the person is counted by its causes: one press for all that wait for it.
                ...(column === 'needs_you' ? { count: own.length + questions.length } : {}) }];
        });
    }, [entries, onOpenItem, projection, repair, saidAbove, serverId]);
    // A folder's questions stand over the picture on a phone, each with its answers: no card says them a second time.
    const below = React.useMemo(() => folder && saidAbove ? cards.filter(({ group }) => pieceColumn(group) !== 'needs_you') : cards, [cards, folder, saidAbove]);
    const selection = useOptionalWorkSelection();
    const choosing = React.useMemo(() => selection === null ? undefined : { ...selection, canChoose: canChooseWork,
        // On a phone, whoever chooses a part goes on choosing.
        select: (keys: readonly string[]) => { selection.select(keys); if (phone) selection.chooseSeveral(); } }, [phone, selection]);
    const describeCount = React.useCallback((count: number) => t('sessionWork.board.agents', { count }), []);
    const openPiece = useOpenWorkPiece(onOpenItem);
    const open = React.useCallback((entry: WorkBoardEntry) => {
        if (entry.item === undefined) openPiece(entry.piece, entry.workers);
        else onOpenItem(entry.item);
    }, [onOpenItem, openPiece]);
    return <>
        {projection.savedTaskPiecesRead === 'loading' && show !== 'agents'
            ? <WorkSection testID="session-work-board-loading" title={describePieceGroup('working')} count={0} loading />
            : null}
        <PieceGroupBoard entries={below} hidesEmptyWaiting={folder} layout={props.layout} anatomy={anatomy} partOf={partOf} round={!beside} describeCount={describeCount} readAtMs={readAtMs} gathered={gathered} choosing={choosing}
            onOpen={open} testID="session-work-board" />
    </>;
});

const SHOWN_AGENTS = 3;
const GATHERED_COLUMNS = ['needs_you', 'waiting'] as const;

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    asking: { gap: 12 },
    doing: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    marks: { flexDirection: 'row', gap: 3 },
    facts: { flex: 1, minWidth: 0, gap: 4 },
}));
