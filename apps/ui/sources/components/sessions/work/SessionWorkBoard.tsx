import * as React from 'react';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierWorkStatusWord, joinHappierFacts, PieceMark } from '@happier-dev/plugin-ui/presentation';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { PieceGroupBoard, type PieceGroupBoardLayout } from '@/components/work/board/PieceGroupBoard';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';

import { presentWorkItem } from './WorkItemRow';
import { groupWorkForBoard, type WorkBoardEntry } from './workBoardEntries';
import { describePieceForReaders, describePieceWork, useOpenWorkPiece, WorkPieceAgentMark, WorkPieceMarks } from './WorkPieceRow';
import type { WorkPieceFilter } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';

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
    const anatomy = React.useMemo((): CollectionAnatomy<WorkBoardEntry> => ({
        glyph: ({ group, item }) => item === undefined ? <PieceMark state={group} size={14} theme={theme} /> : <AgentMarkGlyph agentId={item.agentId} iconName={presentWorkItem(item).iconName} size={16} />,
        title: entry => (entry.item ?? entry.piece).title,
        // The column says the state and the mark says who: a card adds only what is going on, and its state's own
        // word where that says more ("Permission" under Needs you, "Skipped" under Stopped).
        description: entry => entry.item === undefined ? describePieceWork(entry.piece, entry.workers) : joinHappierFacts(...entry.item.facts) || null,
        reason: ({ item, group }) => (item === undefined || group === 'working' || group === 'done' || group === 'failed' && item.status.state === 'failed'
            || item.status.word === describePieceGroup(group) ? null
            : <HappierWorkStatusWord tone={item.status.tone} theme={theme}>{item.status.word}</HappierWorkStatusWord>),
        card: {
            marks: entry => entry.item === undefined ? entry.workers.map(worker => ({ key: worker.key, node: <WorkPieceAgentMark piece={entry.piece} worker={worker} size={16} /> })) : [],
            // An agent with several pieces carries them; its one piece is what its card says already.
            ...(show === 'agents' ? { facts: ({ key }: WorkBoardEntry) => projection.piecesByWorkerKey.has(key) ? <WorkPieceMarks workerKey={key} pieces={projection.piecesByWorkerKey.get(key)!} /> : null } : {}),
        },
        accessibilityLabel: entry => entry.item === undefined ? describePieceForReaders(entry.piece, entry.workers) : presentWorkItem(entry.item).accessibilityLabel,
        testID: ({ key }) => `session-work-board-card:${key}`,
        columnTitles: { title: '' },
    }), [projection.piecesByWorkerKey, show, theme]);
    const openPiece = useOpenWorkPiece(onOpenItem);
    const open = React.useCallback((entry: WorkBoardEntry) => {
        if (entry.item === undefined) openPiece(entry.piece, entry.workers);
        else onOpenItem(entry.item);
    }, [onOpenItem, openPiece]);
    return <PieceGroupBoard entries={entries} layout={props.layout} anatomy={anatomy} onOpen={open} testID="session-work-board" />;
});
