import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { WorkItem } from './workProjection';
import { readWorkStopView, useWorkStops, type WorkStopView } from './workStops';

/** The state word a Stop puts in the row's own place, in its own tone. */
export function describeWorkStopState(view: WorkStopView): Pick<WorkItem['status'], 'word' | 'tone'> {
    switch (view.kind) {
        case 'stopping': return { word: t('stepIn.stopping'), tone: 'neutral' };
        case 'waits_for_approval': return { word: t('stepIn.waitsForOk'), tone: 'attention' };
        case 'no_answer': return { word: t('stepIn.noAnswer'), tone: 'attention' };
        case 'refused': return { word: t('stepIn.notStopped'), tone: 'danger' };
    }
}

export function useWorkStopView(item: WorkItem | undefined): WorkStopView | null {
    const { records } = useWorkStops();
    return item ? readWorkStopView(item, records.get(item.key)) : null;
}

/**
 * Under a row whose Stop was refused or never answered: what that means, and the one way to ask again. A picture the
 * row has of its own (`children`) stands between the two.
 */
export function WorkStopLine(props: React.PropsWithChildren<Readonly<{ item: WorkItem; name?: string; view: WorkStopView | null; inset?: boolean }>>) {
    const { retry, retryable } = useWorkStops();
    const { item, view } = props;
    if (view?.kind !== 'no_answer' && view?.kind !== 'refused') return null;
    const reason = view.kind === 'no_answer' ? t('stepIn.mayStillRun', { time: formatAsOfTime(view.sinceMs) }) : view.reason;
    return (
        <View testID={`session-work-stop-outcome:${item.key}`} style={[styles.line, props.inset === false ? null : styles.inset]}>
            {reason ? <Text variant="meta" style={styles.reason}>{reason}</Text> : null}
            {props.children}
            {retryable([item.key]).length > 0 ? (
                <RoundButton testID={`session-work-stop-again:${item.key}`} size="small" display="secondary"
                    title={t('stepIn.tryAgain', { name: props.name ?? item.title })}
                    onPress={() => retry([item.key])} />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: {
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    inset: {
        paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx,
        paddingRight: HAPPIER_WORK_PANE_METRICS.rowInsetPx,
        paddingBottom: theme.space.s10,
    },
    reason: { color: theme.colors.text.secondary },
}));
