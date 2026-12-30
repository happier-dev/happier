import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { PiecePicture, type PiecePictureGroup } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

import { groupWorkForBoard } from './workBoardProjection';
import type { WorkItem, WorkProjection } from './workProjection';

/** From here on a list no longer says at one look how far the whole is. */
export const WORK_OVERVIEW_MIN = 7;

/**
 * At a glance: how many of the Session's agents are done, and every one of them as a mark in the state its owner
 * reports. A round mark is an agent. Workflows and commands stay cards on the Board below.
 */
export const SessionWorkOverview = React.memo(function SessionWorkOverview(props: Readonly<{
    projection: WorkProjection;
    size: 'pane' | 'page';
    onOpenItem: (item: WorkItem) => void;
}>) {
    const { onOpenItem, projection } = props;
    const theme = useWorkTheme();
    const agents = React.useMemo(() => {
        const keys = new Set([...projection.sessions, ...projection.backgroundRuns, ...projection.agents].map((item) => item.key));
        return new Map(groupWorkForBoard(projection).filter((entry) => keys.has(entry.key)).map((entry) => [entry.key, entry]));
    }, [projection]);
    const groups = React.useMemo((): readonly PiecePictureGroup[] => [{
        key: 'agents', title: '', summary: '', progress: 'now',
        marks: [...agents.values()].map(({ key, group }) => ({ key, state: group, step: 0, outside: true })),
    }], [agents]);
    const describe = React.useCallback((key: string) => {
        const entry = agents.get(key)!;
        return { title: entry.item.title, state: entry.item.status.word };
    }, [agents]);
    const open = React.useCallback((key: string) => {
        const entry = agents.get(key);
        if (entry) onOpenItem(entry.item);
    }, [agents, onOpenItem]);
    if (agents.size < WORK_OVERVIEW_MIN) return null;
    const count = (group: string) => [...agents.values()].reduce((sum, entry) => sum + (entry.group === group ? 1 : 0), 0);
    const done = String(count('done'));
    const working = count('working');
    const sentence = t('sessionWork.overview.ofAgents', { total: String(agents.size) });
    return (
        <View testID="session-work-overview" style={props.size === 'page' ? styles.page : styles.pane}>
            <View style={styles.numbers}>
                <View style={styles.headline} accessible accessibilityLabel={`${done} ${sentence}`}>
                    <Text variant={props.size === 'page' ? 'display' : 'title'} emphasis="semiBold" style={styles.figure}>{done}</Text>
                    <Text variant="body" style={styles.sentence}>{sentence}</Text>
                </View>
                {working === 0 ? null : <Text variant="meta" style={styles.quiet}>{t('sessionWork.overview.working', { count: String(working) })}</Text>}
            </View>
            <View style={styles.picture}>
                <PiecePicture accessibilityLabel={t('sessionWork.overview.label')} groups={groups} describe={describe} onOpen={open}
                    emptyLabel="" theme={theme} testID="session-work-overview-picture" />
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    pane: { gap: theme.space.s12, paddingHorizontal: theme.space.s16 },
    page: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s32, rowGap: theme.space.s16 },
    numbers: { gap: theme.space.s4 },
    headline: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8 },
    figure: { fontVariant: ['tabular-nums'] },
    sentence: { flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
    picture: { flexGrow: 1, flexBasis: 320, minWidth: 0 },
}));
