import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useSessionMachineReachability, type SleepingComputer } from '@/components/sessions/model/useSessionMachineReachability';
import { Text } from '@/components/ui/text/Text';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { answerStartsSession } from '@/sync/domains/session/control/sessionStartAccess';
import { useSessionSelector, useSetting } from '@/sync/store/hooks';
import { t } from '@/text';

/**
 * What an open request says while the Session's computer sleeps: that it does, and under it whether answering wakes it.
 * While that computer is simply off (`computer` null), only when the agent gets the answer; the same once the Session's
 * process is lost and this answer doesn't start it again; one that does needs no words. Once answered,
 * `PermissionAnswerWaitingNotice` speaks instead.
 */
export function SleepingComputerNotice(props: Readonly<{ computer: SleepingComputer | null; testIDPrefix: string }>) {
    const { processLost } = useSessionTranscriptSource().useInteraction();
    if (processLost) return <ProcessLostNotice testID={`${props.testIDPrefix}.process-lost`} />;
    if (!props.computer) {
        return <Text testID={`${props.testIDPrefix}.computer-away`} variant="body" style={styles.fact}>{t('session.pendingMessages.answerWaitsForComputer')}</Text>;
    }
    return (
        <View testID={`${props.testIDPrefix}.computer-asleep`}>
            <Text variant="body" style={styles.fact}>{t('session.pendingMessages.answerComputerAsleep')}</Text>
            <Text variant="body" emphasis="medium" style={styles.consequence}>
                {t(props.computer.wakesOnAnswer ? 'session.pendingMessages.answerWakesComputer' : 'session.pendingMessages.answerWaitsForSleepingComputer')}
            </Text>
        </View>
    );
}

function ProcessLostNotice(props: Readonly<{ testID: string }>) {
    const { sessionId, serverId } = useSessionTranscriptSource();
    const { machineReachability } = useSessionMachineReachability(sessionId, serverId);
    const policy = useSetting('sessionInactiveResumePolicy');
    const starts = useSessionSelector(sessionId, serverId, session => session !== null
        && answerStartsSession(session, policy, machineReachability === 'reachable'));
    return starts ? null : <Text testID={props.testID} variant="body" style={styles.fact}>{t('session.pendingMessages.answerWaitsForResume')}</Text>;
}

const styles = StyleSheet.create((theme) => ({
    fact: {
        color: theme.colors.text.secondary,
    },
    consequence: {
        color: theme.colors.text.primary,
    },
}));
