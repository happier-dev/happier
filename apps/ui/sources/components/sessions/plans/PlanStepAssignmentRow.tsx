import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { PlanCardStep } from './planCardModel';
import { readPlanStepAssignment } from './planStepPresentation';

/** Under a step given to a person or a Bot: whether they have it, and what to press when they don't. */
export function PlanStepAssignmentRow({ step }: Readonly<{ step: PlanCardStep }>) {
    const line = readPlanStepAssignment(step);
    if (!line) return null;
    const { retryAssignment } = step;
    const openTask = line.openTask ? step.openTask : undefined;
    return (
        <View style={styles.row}>
            <Text testID={`plan-step-assignment:${step.id}`} accessibilityLiveRegion="polite" selectable style={[styles.words, line.failed ? styles.failed : null]}>{line.words}</Text>
            {retryAssignment ? <RoundButton testID={`plan-step-assignment-retry:${step.id}`} size="small" display="secondary" title={t('common.retry')} action={retryAssignment} /> : null}
            {openTask ? <RoundButton testID={`plan-step-assignment-open:${step.id}`} size="small" display="secondary" title={t('sessionWork.cameBack.toTask.openTask')} onPress={openTask} /> : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s8, rowGap: theme.space.s4 },
    words: { flexShrink: 1, color: theme.colors.text.secondary, ...Typography.variant('body') },
    failed: { color: theme.colors.state.danger.textForeground },
}));
