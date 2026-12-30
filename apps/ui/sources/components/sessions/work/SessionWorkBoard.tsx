import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierWorkStatusWord, joinHappierFacts, PieceMark, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { formatMachineDuration } from '@/components/machines/durationWords';
import { useElapsedMs } from '@/components/sessions/agents/presentation/agentActivityClock';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { Text } from '@/components/ui/text/Text';
import { PieceGroupBoard, type PieceGroupBoardLayout, type PieceGroupBoardPart } from '@/components/work/board/PieceGroupBoard';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import { presentWorkItem } from './WorkItemRow';
import { groupWorkForBoard, readWorkLeads, type WorkBoardEntry } from './workBoardEntries';
import { describePieceForReaders, describePieceWork, useOpenWorkPiece, WorkPieceAgentMark, WorkPieceMarks } from './WorkPieceRow';
import type { WorkPieceFilter } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';

type BoardEntry = WorkBoardEntry & Readonly<{ aside?: boolean }>;

const readAtMs = (entry: WorkBoardEntry) => { const item = entry.item ?? entry.workers?.[0]; return item?.outcomeAtMs ?? item?.atMs; };

/** How long somebody has been at it ("24 min"). */
function WorkedFor(props: Readonly<{ startedAtMs: number }>) {
    return <Text variant="meta" style={styles.quiet}>{formatMachineDuration(useElapsedMs(props.startedAtMs))}</Text>;
}

/** While it is worked on: for how long. What came back or asks: since when. What waits says no time. */
export function renderWorkTime(group: PieceGroup, item: WorkItem | undefined, worker = item) {
    if (group === 'working') {
        const startedAtMs = worker?.timelineStartedAtMs;
        return startedAtMs == null ? null : <WorkedFor startedAtMs={startedAtMs} />;
    }
    const atMs = item === undefined || group === 'waiting' ? null : item.outcomeAtMs ?? item.atMs;
    return atMs == null ? null : <Text variant="meta" style={styles.quiet}>{formatMoment(atMs, Date.now())}</Text>;
}

/** The Session's work as a Board: each piece with the marks of who is on it, and each agent without one, in its group. */
export const SessionWorkBoard = React.memo(function SessionWorkBoard(props: Readonly<{
    projection: WorkProjection;
    show?: WorkPieceFilter;
    layout: PieceGroupBoardLayout;
    onOpenItem: (item: WorkItem) => void;
}>) {
    const { onOpenItem, projection, show = 'everything' } = props;
    const theme = useWorkTheme();
    // An unchanged item keeps its entry, so one helper's news redraws one card.
    const previous = React.useRef<readonly WorkBoardEntry[] | undefined>(undefined);
    const entries = React.useMemo(() => groupWorkForBoard(projection, show, previous.current), [projection, show]);
    React.useEffect(() => { previous.current = entries; }, [entries]);
    // Beside pieces, agents that have none are counted for themselves.
    const beside = entries.some(({ piece }) => piece !== undefined);
    const cards = React.useMemo((): readonly BoardEntry[] => beside ? entries.map(entry => entry.item === undefined ? entry : { ...entry, aside: true }) : entries, [beside, entries]);
    const leads = React.useMemo(() => readWorkLeads(projection), [projection]);
    const partOf = React.useCallback(({ item, piece }: BoardEntry): PieceGroupBoardPart | null => {
        if (item === undefined) return piece.phase;
        const lead = leads.get(item.key);
        return lead ? { key: lead.key, title: lead.title,
            ...(beside ? { mark: <AgentMarkGlyph agentId={lead.agentId} iconName={presentWorkItem(lead).iconName} size={14} /> } : {}) } : null;
    }, [beside, leads]);
    const anatomy = React.useMemo((): CollectionAnatomy<BoardEntry> => ({
        // Where a part's name doesn't say who, the card's own mark does.
        glyph: ({ group, item }) => item === undefined ? <PieceMark state={group} size={15} theme={theme} />
            : leads.has(item.key) ? null : <AgentMarkGlyph agentId={item.agentId} iconName={presentWorkItem(item).iconName} size={15} />,
        title: entry => (entry.item ?? entry.piece).title,
        age: ({ group, item, workers }) => renderWorkTime(group, item, item ?? workers?.[0]),
        accessibilityLabel: entry => entry.item === undefined ? describePieceForReaders(entry.piece, entry.workers) : presentWorkItem(entry.item).accessibilityLabel,
        testID: ({ key }) => `session-work-board-card:${key}`,
        columnTitles: { title: '' },
        card: {
            // The column says the state: the line says who is on it and what goes on, and a state's own word where that says more.
            facts: entry => {
                if (entry.item === undefined) {
                    const doing = describePieceWork(entry.piece, entry.workers);
                    if (doing === null && entry.workers.length === 0) return null;
                    return <>
                        {entry.workers.length === 0 ? null : <View style={styles.marks}>{entry.workers.slice(0, SHOWN_AGENTS)
                            .map(worker => <WorkPieceAgentMark key={worker.key} piece={entry.piece} worker={worker} size={14} />)}</View>}
                        {doing === null ? null : <Text variant="meta" numberOfLines={2} style={styles.doing}>{doing}</Text>}
                    </>;
                }
                const { group, item, key } = entry;
                const word = group === 'working' || group === 'done' || (group === 'failed' && item.status.state === 'failed') || item.status.word === describePieceGroup(group) ? null
                    : <HappierWorkStatusWord tone={item.status.tone} theme={theme}>{item.status.word}</HappierWorkStatusWord>;
                // The part it stands under names its lead already.
                const lead = leads.get(key);
                const facts = joinHappierFacts(...item.facts.filter(fact => !lead || fact !== t('sessionWork.row.reportsTo', { lead: lead.title })));
                // An agent with several pieces carries them; its one piece is what its card says already.
                const pieces = show === 'agents' ? projection.piecesByWorkerKey.get(key) : undefined;
                if (word === null && facts === '' && pieces === undefined) return null;
                return <View style={styles.facts}>
                    {word}
                    {facts === '' ? null : <Text variant="meta" numberOfLines={2} style={styles.quiet}>{facts}</Text>}
                    {pieces === undefined ? null : <WorkPieceMarks workerKey={key} pieces={pieces} />}
                </View>;
            },
        },
    }), [leads, projection.piecesByWorkerKey, show, theme]);
    const describeCount = React.useCallback((count: number) => t('sessionWork.board.agents', { count }), []);
    const openPiece = useOpenWorkPiece(onOpenItem);
    const open = React.useCallback((entry: WorkBoardEntry) => {
        if (entry.item === undefined) openPiece(entry.piece, entry.workers);
        else onOpenItem(entry.item);
    }, [onOpenItem, openPiece]);
    return <PieceGroupBoard entries={cards} layout={props.layout} anatomy={anatomy} partOf={partOf} round={!beside} describeCount={describeCount} readAtMs={readAtMs}
        onOpen={open} testID="session-work-board" />;
});

const SHOWN_AGENTS = 3;

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    doing: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    marks: { flexDirection: 'row', gap: 3 },
    facts: { flex: 1, minWidth: 0, gap: 4 },
}));
