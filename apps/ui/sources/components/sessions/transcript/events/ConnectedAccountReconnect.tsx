import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { formatUsageLimitAccountLabel } from '@/components/sessions/usageLimitRecovery/useUsageLimitAccountLabel';
import { presentConnectedAccountSignedOut } from '@/components/settings/connectedServices/account/connectedAccountCredentialStatusLabel';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useProjectedQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import { connectedAccountNeedsSignIn } from '@/sync/domains/connectedServices/connectedAccountsNeedingSignIn';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { t } from '@/text';

export type SessionConnectedAccount = Readonly<{
    sessionId: string;
    serverId: string | null | undefined;
    serviceId: string;
    accountId: string;
    refusedAtMs?: number;
}>;

/**
 * Which account a Session needs signed in again, and its sign-in while the account still needs it.
 * The account is the Session owner's, so another reader gets neither: theirs with the same id is a different one.
 */
export function ConnectedAccountReconnect(props: SessionConnectedAccount) {
    const reconnect = useConnectedAccountReconnect(props);
    return reconnect ? <ConnectedAccountReconnectContent {...reconnect} /> : null;
}

/** `connected` once the account is signed in again. */
export function useConnectedAccountReconnect({ sessionId, serverId, serviceId, accountId, refusedAtMs }: SessionConnectedAccount) {
    const owned = useSessionSelector(sessionId, serverId,
        session => session !== null && isSessionAccessOwner(session.access, session.accessLevel));
    const account = React.useMemo(() => {
        const key = owned ? resolveQualifiedConnectedAccountServiceKey(serviceId) : null;
        const service = key ? parseQualifiedPluginContributionKey(key) : null;
        return service ? { service, accountId } : null;
    }, [accountId, owned, serviceId]);
    const targets = React.useMemo(() => account ? [{ key: 'account', target: { kind: 'account' as const, account } }] : [], [account]);
    const { presentationsByKey, serviceTitleByKey, accounts } = useProjectedQualifiedConnectedAccountTargetPresentations(serverId, targets);
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const presentation = presentationsByKey.account;
    const label = formatUsageLimitAccountLabel(presentation);
    if (!account || !label) return null;
    const known = accounts.find(candidate => candidate.ref.accountId === accountId
        && candidate.ref.service.pluginId === account.service.pluginId && candidate.ref.service.localId === account.service.localId);
    const refused = known?.status === 'connected' && refusedAtMs !== undefined
        && Math.max(known.lastRefreshSuccessAt ?? 0, known.authenticationProvenance?.authenticatedAt ?? 0) <= refusedAtMs;
    const needsSignIn = refused || connectedAccountNeedsSignIn(known?.status);
    const signedOut = needsSignIn ? presentConnectedAccountSignedOut(known) : undefined;
    return {
        connected: known?.status === 'connected' && !needsSignIn,
        name: joinHappierFacts(presentation?.serviceFallback ? null : serviceTitleByKey.account, label, signedOut?.retired?.title),
        actionLabel: signedOut?.retired ? signedOut.action : undefined,
        onReconnect: needsSignIn && binding ? () => {
            if (binding.isCurrent()) void presentConnectSheet({ intent: 'reconnect', account, scope: binding.scope });
        } : undefined,
    };
}

export function ConnectedAccountReconnectContent(props: Readonly<{ name: string | undefined; actionLabel?: string; onReconnect?: () => void }>) {
    return <>
        <Text selectable variant="meta" style={styles.name} testID="transcript-event-reconnect-account-name">{props.name}</Text>
        {props.onReconnect ? <View style={styles.footer}>
            <RoundButton testID="transcript-event-reconnect-account" size="small" display="secondary"
                title={props.actionLabel ?? t('connectedServices.detail.actions.reconnect')} onPress={props.onReconnect} />
        </View> : null}
    </>;
}

const styles = StyleSheet.create((theme) => ({
    name: { color: theme.colors.text.tertiary },
    footer: { marginTop: theme.space.s2, alignItems: 'flex-start' },
}));
