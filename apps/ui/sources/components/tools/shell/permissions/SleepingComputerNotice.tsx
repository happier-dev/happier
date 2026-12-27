import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import type { SleepingComputer } from '@/components/sessions/model/useSessionMachineReachability';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/**
 * The one line an open request says while the Session's computer sleeps: whether answering wakes it. Once answered,
 * `PermissionAnswerWaitingNotice` speaks instead.
 */
export function SleepingComputerNotice(props: Readonly<{ computer: SleepingComputer; testIDPrefix: string }>) {
    return (
        <Text testID={`${props.testIDPrefix}.computer-asleep`} style={styles.line}>
            {t(props.computer.wakesOnAnswer ? 'session.pendingMessages.answerWakesComputer' : 'session.pendingMessages.answerWaitsForSleepingComputer')}
        </Text>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
