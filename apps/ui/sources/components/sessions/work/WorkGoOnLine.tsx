import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { WorkStateGroups } from './workProjection';
import { describeGoOnFailure, useWorkStops } from './workStops';

/**
 * After a Stop: when it was, that nothing made is lost, and the one way to go on with those that ended. A helper whose
 * Stop was refused or never answered keeps its own Try again in its row and is not part of this. A Crew says it in its
 * own heading and rows (`besideCrew`), so only helpers outside it are named here.
 */
export function WorkGoOnLine(props: Readonly<{ groups: WorkStateGroups; besideCrew?: boolean }>) {
    const { records, stoppedHelpers: all, goOnOutcomes, goOn, retryable, standstill } = useWorkStops();
    const outsideCrew = props.besideCrew
        ? new Set([...props.groups.needsYou, ...props.groups.working, ...props.groups.recent].map(item => item.key)) : null;
    const stoppedHelpers = outsideCrew ? all.filter(({ key }) => outsideCrew.has(key) && !standstill?.keys.has(key)) : all;
    if (stoppedHelpers.length === 0) return null;
    const keys = stoppedHelpers.map(helper => helper.key);
    const reasons = new Set(keys.flatMap(key => describeGoOnFailure(goOnOutcomes.get(key)) ?? []));
    const only = keys.length === 1
        ? [...props.groups.recent, ...props.groups.working, ...props.groups.needsYou].find(item => item.key === keys[0]) : undefined;
    const label = retryable([...records.keys()]).length > 0 ? t('stepIn.goOnOthers')
        : only ? t('stepIn.goOn', { name: only.title }) : t('stepIn.goOnAll');
    return (
        <View testID="session-work-go-on" style={styles.line}>
            <Text variant="meta" style={styles.words}>
                {[t('stepIn.stopped', { time: formatAsOfTime(Math.max(...stoppedHelpers.map(helper => helper.stoppedAtMs))) }), ...reasons].join(' ')}
            </Text>
            <RoundButton testID="session-work-go-on-button" size="small" display="secondary" title={label}
                onPress={() => fireAndForget(goOn(keys), { tag: 'WorkGoOnLine.goOn' })} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx,
        paddingVertical: theme.space.s10,
    },
    words: { flexGrow: 1, flexShrink: 1, flexBasis: 200, color: theme.colors.text.secondary },
}));
