import * as React from 'react';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierWorkStatusWord, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { PieceGroupBoard, type PieceGroupBoardLayout } from '@/components/work/board/PieceGroupBoard';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';

import { presentWorkItem } from './WorkItemRow';
import { groupWorkForBoard, type WorkBoardEntry } from './workBoardProjection';
import type { WorkItem, WorkProjection } from './workProjection';

/** The Session's work as a Board: the List's items, each in the group its owner reports. */
export const SessionWorkBoard = React.memo(function SessionWorkBoard(props: Readonly<{
    projection: WorkProjection;
    layout: PieceGroupBoardLayout;
    onOpenItem: (item: WorkItem) => void;
}>) {
    const { onOpenItem, projection } = props;
    const theme = useWorkTheme();
    // An unchanged item keeps its entry, so one helper's news redraws one card.
    const previous = React.useRef<readonly WorkBoardEntry[] | undefined>(undefined);
    const entries = React.useMemo(() => groupWorkForBoard(projection, previous.current), [projection]);
    React.useEffect(() => { previous.current = entries; }, [entries]);
    const anatomy = React.useMemo((): CollectionAnatomy<WorkBoardEntry> => ({
        glyph: ({ item }) => <AgentMarkGlyph agentId={item.agentId} iconName={presentWorkItem(item).iconName} size={16} />,
        title: ({ item }) => item.title,
        // The column says the state and the mark says who: a card adds only what is going on, and its state's own
        // word where that says more ("Permission" under Needs you, "Skipped" under Stopped).
        description: ({ item }) => joinHappierFacts(...item.facts) || null,
        reason: ({ item, group }) => (group === 'working' || group === 'done' || group === 'failed' && item.status.state === 'failed'
            || item.status.word === describePieceGroup(group) ? null
            : <HappierWorkStatusWord tone={item.status.tone} theme={theme}>{item.status.word}</HappierWorkStatusWord>),
        accessibilityLabel: ({ item }) => presentWorkItem(item).accessibilityLabel,
        testID: ({ key }) => `session-work-board-card:${key}`,
        columnTitles: { title: '' },
    }), [theme]);
    const open = React.useCallback((entry: WorkBoardEntry) => onOpenItem(entry.item), [onOpenItem]);
    return <PieceGroupBoard entries={entries} layout={props.layout} anatomy={anatomy} onOpen={open} testID="session-work-board" />;
});
