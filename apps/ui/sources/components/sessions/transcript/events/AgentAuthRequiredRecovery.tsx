import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { createSessionAgentSignInRoute } from '@/components/sessions/presentation/sessionAgentAuthRequiredPresentation';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { ConnectedAccountReconnect } from './ConnectedAccountReconnect';
import { TurnFailureRecovery, useFailedTurn } from './TurnFailureRecovery';

export const AGENT_AUTH_REQUIRED_RECOVERY_TEST_ID = 'transcript-event-agent-auth-recovery';

/**
 * A Turn that ran on a connected account signs that account in again. Native Agent sign-in opens the
 * Agent's page on the Session's machine. Other auth failures can
 * recover through the ordinary failed-turn controls when a committed input is available.
 */
export function AgentAuthRequiredRecovery(props: Readonly<{ issue: SessionRuntimeIssueV1 }>) {
    const source = useSessionTranscriptSource();
    const machineId = source.useMetadata()?.machineId ?? null;
    const route = createSessionAgentSignInRoute(props.issue, machineId, source.serverId);
    const navigate = source.navigate;
    const turn = useFailedTurn(props.issue);
    // The transcript row says only that a connected account was used; the owner's Turn names it.
    const account = turn?.failed.lastRuntimeIssue?.usageLimit?.connectedService;
    if (account?.profileId || account?.groupId) return turn?.newest && account.profileId ? (
        <View style={styles.footer}>
            <ConnectedAccountReconnect sessionId={source.sessionId} serverId={source.serverId}
                serviceId={account.serviceId} accountId={account.profileId} />
        </View>
    ) : null;
    if (!turn && props.issue.usageLimit?.connectedService) return null;
    if (!route || !navigate) return (
        <TurnFailureRecovery issue={props.issue} address={normalizeSessionAddress(source.serverId, source.sessionId)} />
    );
    return (
        <View style={styles.footer}>
            <RoundButton
                testID={AGENT_AUTH_REQUIRED_RECOVERY_TEST_ID}
                size="small"
                display="secondary"
                title={t('session.agentAuthRequired.action')}
                onPress={() => navigate(route)}
                style={styles.action}
            />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    footer: {
        marginTop: theme.space.s2,
        alignItems: 'flex-start',
    },
    action: {
        alignSelf: 'flex-start',
    },
}));
