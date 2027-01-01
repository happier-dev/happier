import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useSessionMachineReachability, type SleepingComputer } from '@/components/sessions/model/useSessionMachineReachability';
import { Text } from '@/components/ui/text/Text';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { isSessionProcessClosed } from '@/sync/domains/session/control/sessionStopHold';
import { answerStartsSession } from '@/sync/domains/session/control/sessionStartAccess';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { useSessionListRowAndDetailSelector, useSessionSelector, useSetting } from '@/sync/store/hooks';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';

/**
 * What an open request says while the Session's computer sleeps: that it does, and under it whether answering wakes it.
 * While that computer is simply off (`computer` null), only when the agent gets the answer; the same once the Session's
 * process is lost or closed and this answer doesn't start it again; one that does needs no words. Once answered,
 * `PermissionAnswerWaitingNotice` speaks instead.
 */
export function SleepingComputerNotice(props: Readonly<{ computer: SleepingComputer | null; testIDPrefix: string }>) {
    const source = useSessionTranscriptSource();
    const { processLost } = source.useInteraction();
    const closed = useSessionSelector(source.sessionId, source.serverId, session => session !== null && isSessionProcessClosed(session));
    if (processLost || (closed && !props.computer)) return <ProcessLostNotice testID={`${props.testIDPrefix}.process-lost`} />;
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
    // The Inbox shows Sessions nobody opened here: of those only the list row is known.
    const starts = useSessionListRowAndDetailSelector(serverId ?? '', sessionId, React.useCallback((state: StorageState) => {
        const session = selectHomeQualifiedSession(state, sessionId, serverId ?? undefined, serverId)
            ?? readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
        return session !== null && answerStartsSession(session, policy, machineReachability === 'reachable');
    }, [machineReachability, policy, serverId, sessionId]), Object.is);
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
