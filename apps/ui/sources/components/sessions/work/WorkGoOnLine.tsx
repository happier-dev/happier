import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { WorkStateGroups } from './workProjection';
import { useWorkStops } from './workStops';

/**
 * After a Stop: when it was, that nothing made is lost, and the one way to go on with those that ended. A helper whose
 * Stop was refused or never answered keeps its own Try again in its row and is not part of this.
 */
export function WorkGoOnLine(props: Readonly<{ groups: WorkStateGroups }>) {
    const { records, stoppedHelpers, goOnOutcomes, goOn, retryable } = useWorkStops();
    if (stoppedHelpers.length === 0) return null;
    const keys = stoppedHelpers.map(helper => helper.key);
    const reasons = new Set(keys.flatMap(key => {
        const outcome = goOnOutcomes.get(key);
        if (outcome?.status === 'unconfirmed') return [t('stepIn.noAnswer')];
        return outcome?.status === 'refused' ? [resolveActionExecutionErrorMessage(
            { code: outcome.code, message: outcome.reason, failureCause: outcome.failureCause },
            outcome.reason && outcome.reason !== outcome.code ? outcome.reason : t('session.resumeFailed'),
        )] : [];
    }));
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
