import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts, PIECE_GROUP_ORDER, PiecePicture, type PiecePictureGroup } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { t } from '@/text';

import { groupWorkForBoard, indexWorkItems, readPieceWorkers } from './workBoardEntries';
import { useOpenWorkPiece } from './WorkPieceRow';
import { WORK_OVERVIEW_MIN } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';
import { readWorkPieceNoun } from './WorkShowFilter';

/**
 * At a glance: how far the job is, one square mark for each piece in the state its owner reports, and how many agents
 * work on it. A job without pieces counts its agents, drawn round. Workflows and commands stay cards on the Board below.
 */
export const SessionWorkOverview = React.memo(function SessionWorkOverview(props: Readonly<{
    projection: WorkProjection;
    size: 'pane' | 'page';
    onOpenItem: (item: WorkItem) => void;
}>) {
    const { onOpenItem, projection } = props;
    const theme = useWorkTheme();
    const agents = React.useMemo(() => groupWorkForBoard(projection, 'agents'), [projection]);
    const { pieces } = projection;
    const marks = pieces.length > 0 ? pieces : agents;
    const markByKey = React.useMemo(() => new Map(marks.map((mark) => [mark.key, mark])), [marks]);
    const groups = React.useMemo((): readonly PiecePictureGroup[] => [{
        key: 'agents', title: '', summary: '', progress: 'now',
        marks: marks.map(({ key, group }) => ({ key, state: group, step: 0, outside: pieces.length === 0 })),
    }], [marks, pieces.length]);
    const describe = React.useCallback((key: string) => {
        const mark = markByKey.get(key)!;
        return 'item' in mark && mark.item ? { title: mark.item.title, state: mark.item.status.word }
            : { title: 'title' in mark ? mark.title : '', state: describePieceGroup(mark.group) };
    }, [markByKey]);
    const openPiece = useOpenWorkPiece(onOpenItem);
    const open = React.useCallback((key: string) => {
        const mark = markByKey.get(key);
        if (mark && 'ref' in mark) openPiece(mark, readPieceWorkers(mark, indexWorkItems(projection)));
        else if (mark && 'item' in mark && mark.item) onOpenItem(mark.item);
    }, [markByKey, onOpenItem, openPiece, projection]);
    if (marks.length < WORK_OVERVIEW_MIN) return null;
    const done = String(marks.filter(({ group }) => group === 'done').length);
    const working = agents.filter(({ group }) => group === 'working').length;
    const total = String(marks.length);
    // Beside the done ones, every piece is named by where it stands.
    const standing = PIECE_GROUP_ORDER.filter(group => group !== 'done' && pieces.some(piece => piece.group === group))
        .map(group => `${describePieceGroup(group)} ${projection.pieceCounts[group] ?? 0}`);
    const sentence = pieces.length === 0 ? t('sessionWork.overview.ofAgents', { total })
        : t(OF_PIECES[readWorkPieceNoun(pieces)], { total });
    return (
        <View testID="session-work-overview" style={props.size === 'page' ? styles.page : styles.pane}>
            <View style={styles.numbers}>
                <View style={styles.headline} accessible accessibilityLabel={`${done} ${sentence}`}>
                    <Text variant={props.size === 'page' ? 'display' : 'title'} emphasis="semiBold" style={styles.figure}>{done}</Text>
                    <Text variant="body" style={styles.sentence}>{sentence}</Text>
                </View>
                {standing.length === 0 ? null : <Text variant="meta" style={styles.quiet}>{joinHappierFacts(...standing)}</Text>}
                {working === 0 ? null : <Text variant="meta" style={styles.quiet}>{pieces.length > 0 ? t('sessionWork.overview.agentsWorking', { count: working }) : t('sessionWork.overview.working', { count: String(working) })}</Text>}
            </View>
            <View style={props.size === 'page' ? styles.pagePicture : null}>
                <PiecePicture accessibilityLabel={t('sessionWork.overview.label')} groups={groups} describe={describe} onOpen={open}
                    emptyLabel="" theme={theme} testID="session-work-overview-picture" />
            </View>
        </View>
    );
});

const OF_PIECES = { tasks: 'sessionWork.overview.ofTasks', issues: 'sessionWork.overview.ofIssues', pieces: 'sessionWork.overview.ofPieces' } as const;

const styles = StyleSheet.create((theme) => ({
    pane: { gap: theme.space.s12, paddingHorizontal: theme.space.s16 },
    page: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s32, rowGap: theme.space.s16 },
    numbers: { gap: theme.space.s4 },
    headline: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8 },
    figure: { fontVariant: ['tabular-nums'] },
    sentence: { flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
    pagePicture: { flexGrow: 1, flexBasis: 320, minWidth: 0 },
}));
