import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { SuiteMoment } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { momentLabel } from './suiteStartingStatePresentation';

/** When what is added next will run: every moment in sight, two beside each other, inside the menu that adds it. */
export function SuiteMomentChoice(props: Readonly<{ moments: readonly SuiteMoment[]; value: SuiteMoment; onChange: (moment: SuiteMoment) => void; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    return (
        <View accessibilityRole="radiogroup" accessibilityLabel={t('workflowSuites.start.when')} style={styles.grid}>
            {props.moments.map(moment => {
                const chosen = moment === props.value;
                return (
                    <HappierPressable key={moment} testID={`${props.testID}:${moment}`} accessibilityRole="radio" checked={chosen} accessibilityLabel={momentLabel(moment)} onPress={() => props.onChange(moment)}
                        style={state => [styles.choice, phone ? styles.choicePhone : null, chosen ? styles.chosen : (state as { hovered?: boolean }).hovered ? styles.over : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                        <Text variant="body" numberOfLines={2} style={chosen ? styles.chosenText : styles.text}>{momentLabel(moment)}</Text>
                    </HappierPressable>
                );
            })}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.space.s2, paddingHorizontal: theme.space.s4 },
    choice: { width: '50%', minHeight: 30, justifyContent: 'center', paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s4, borderRadius: theme.space.s8 },
    choicePhone: { minHeight: 40 },
    chosen: { backgroundColor: theme.colors.surface.selected },
    over: { backgroundColor: theme.colors.surface.pressedOverlay },
    text: { color: theme.colors.text.secondary },
    chosenText: { color: theme.colors.text.primary, ...Typography.default('medium') },
}));
