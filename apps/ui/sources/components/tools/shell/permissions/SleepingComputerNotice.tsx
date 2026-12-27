import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { SleepingComputer } from '@/components/sessions/model/useSessionMachineReachability';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/**
 * What an open request says while the Session's computer sleeps: that it does, and under it whether answering wakes it. Once answered,
 * `PermissionAnswerWaitingNotice` speaks instead.
 */
export function SleepingComputerNotice(props: Readonly<{ computer: SleepingComputer; testIDPrefix: string }>) {
    return (
        <View testID={`${props.testIDPrefix}.computer-asleep`}>
            <Text variant="body" style={styles.fact}>{t('session.pendingMessages.answerComputerAsleep')}</Text>
            <Text variant="body" emphasis="medium" style={styles.consequence}>
                {t(props.computer.wakesOnAnswer ? 'session.pendingMessages.answerWakesComputer' : 'session.pendingMessages.answerWaitsForSleepingComputer')}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    fact: {
        color: theme.colors.text.secondary,
    },
    consequence: {
        color: theme.colors.text.primary,
    },
}));
