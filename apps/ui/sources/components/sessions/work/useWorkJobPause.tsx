import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import type { ItemAction } from '@/components/ui/lists/itemActions';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { SessionWorkSources } from './sessionWorkSources';
import { readSavedJobPauses } from './sessionWorkTaskItems';
import { groupWorkForBoard } from './workBoardEntries';
import { useWorkHold, WorkPauseLine } from './WorkPauseLine';

/** New work of the whole saved job, held and allowed again from the lead's own chat, as on the job's page. */
export function useWorkJobPause(sources: SessionWorkSources | null | undefined): Readonly<{ action: ItemAction | null; line: React.ReactElement | null; overviewLabel?: string; needsAttention: boolean }> {
    const jobs = React.useMemo(() => readSavedJobPauses(sources?.taskItems), [sources?.taskItems]);
    const { busy, error, hold, sayWhy, retry } = useWorkHold(sources?.operationBinding, sources?.sessionId);
    const targets = React.useCallback((selected: typeof jobs) => selected.map(({ address, title }) => ({ address, named: { name: title } })), []);
    const latestHold = React.useRef(hold);
    React.useLayoutEffect(() => { latestHold.current = hold; });
    const held = jobs.filter(({ pause }) => pause === 'held');
    const paused = held.length > 0;
    const action = React.useMemo<ItemAction | null>(() => {
        if (jobs.length === 0) return null;
        const open = jobs.filter(({ pause }) => pause === 'open');
        const entry = { id: 'work.pauseNew', inlineTestID: 'session-work-more.work.pauseNew', disabled: busy } as const;
        return open.length === 0
            ? { ...entry, icon: 'play', title: t('stayInCharge.allowNew'), onPress: () => latestHold.current(targets(jobs), null) }
            : { ...entry, icon: 'pause', title: t('stayInCharge.pauseNew'), subtitle: t('stepIn.pause.agentsFinish'),
                onPress: () => latestHold.current(targets(open), {}) };
    }, [busy, jobs, targets]);
    const needsAttention = error !== null || retry !== undefined;
    if (!paused && !needsAttention) return { action, line: null, needsAttention };
    const id = (held[0] ?? jobs[0])?.address.taskId ?? sources?.sessionId ?? 'job';
    const own = held.filter(({ pausedByMe }) => pausedByMe).map(({ address }) => address);
    const working = sources && paused ? groupWorkForBoard(sources.projection, 'agents').filter(({ group }) => group === 'working').length : 0;
    const limitLabel = held.some(({ heldBySpendingLimit }) => heldBySpendingLimit) ? t('stayInCharge.limitPaused') : undefined;
    const overviewLabel = paused ? limitLabel ?? t('stepIn.newPaused', { count: working }) : undefined;
    return { action, overviewLabel, needsAttention, line: (
        <View testID={`session-work-paused:${id}`} style={styles.line}>
            {paused ? <View style={styles.said}>
                <Text variant="label">{limitLabel ?? t('stayInCharge.newPaused')}</Text>
                <Text variant="meta" style={styles.quiet}>{working > 0 ? t('stepIn.progress.atWork', { count: working }) : t('stayInCharge.insideNone')}</Text>
            </View> : null}
            <WorkPauseLine id={id} paused={paused} reason={held.find(({ pauseReason }) => pauseReason)?.pauseReason ?? ''} busy={busy} error={error} retry={retry}
                onSayWhy={own.length > 0 ? reason => sayWhy(own, reason) : undefined}
                onAllow={() => hold(targets(held), null)} />
        </View>
    ) };
}

const styles = StyleSheet.create(theme => ({
    line: { alignItems: 'flex-start', gap: theme.space.s8, paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx, paddingVertical: theme.space.s8 },
    said: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
}));
