import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SessionModelSourceUsage } from '@/components/sessions/modelPicker/SessionModelSourceUsage';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { presentConnectedAccountSignedOut } from '@/components/settings/connectedServices/account/connectedAccountCredentialStatusLabel';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { providerConnectionDetailRoute, providerConnectionRouteTargetForAddress } from '@/components/settings/providers/collection/providerCollectionModel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { useConnectedServiceQuotaSummaries } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import { useProjectedQualifiedConnectedAccountTargetPresentations, type ProjectedQualifiedConnectedAccountTarget } from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import { useProviderConnectionUsageForSource } from '@/providers/hooks/useProviderConnectionUsageForSource';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';

export type SessionConnectionAccountRow = Readonly<{
    key: string;
    title: string;
    /** The account it acts as, on the title's line ("GitHub  release-bot", "Claude  Max"). */
    qualifier?: string | null;
    subtitle?: string;
    /** The service's own mark; a row without one (a model Provider) takes the key glyph. */
    service?: PluginContributionIdentityV1;
    /** The account cannot act for this session until someone signs in again: its line speaks in the trouble tone. */
    attention?: boolean;
    usage?: React.ReactNode;
    onOpen?: () => void;
    onSignIn?: () => void;
    /** The step's words when it isn't the ordinary sign-in. */
    signInLabel?: string;
}>;

export function SessionConnectionAccountsContent(props: Readonly<{ accounts: readonly SessionConnectionAccountRow[]; loading?: boolean }>) {
    return <ItemGroup testID="session-connections.accounts" title={t('sessionWork.connections.accounts')}
        titleAccessory={props.loading ? undefined : <Text variant="meta" style={styles.count}>{props.accounts.length}</Text>}
        description={t('sessionWork.connections.accountsDescription')}>
        {props.accounts.map(account => <Item key={account.key} testID={`session-connections.account:${account.key}`}
            icon={account.service ? <ConnectedServiceMark legacyServiceId={null} service={account.service} size="inline" /> : <Icon name="key" />}
            title={account.title} titleQualifier={account.qualifier} subtitle={account.subtitle}
            {...(account.attention ? { subtitleStyle: workStatusWordStyle('danger') } : {})}
            onPress={account.onOpen} showChevron={Boolean(account.onOpen)}
            bottomElement={account.usage} bottomElementOutsidePressable
            rightElementOutsidePressable rightElement={account.onSignIn
                ? <RoundButton testID={`session-connections.sign-in:${account.key}`} size="small" display="secondary"
                    title={account.signInLabel ?? t('sessionWork.connections.signIn')} onPress={account.onSignIn} />
                : undefined} />)}
    </ItemGroup>;
}

function ActiveProviderUsage(props: Readonly<{ address: SessionAddress; machineId: string | null; connectionId: string; active: boolean; onOpenConnection: () => void }>) {
    const router = useRouter();
    const usage = useProviderConnectionUsageForSource({ ...props.address, machineId: props.machineId,
        connectionId: props.connectionId, active: props.active });
    const approval = usage.pendingApproval?.href;
    return <SessionModelSourceUsage usage={usage}
        onOpenApproval={approval ? () => router.pushRetainingCurrent(approval as never) : null}
        onOpenConnection={props.onOpenConnection} />;
}

export function SessionConnectionAccounts(props: Readonly<{ address: SessionAddress; active: boolean }>) {
    const { address } = props;
    const router = useRouter();
    const session = useSessionViewShellSession(address.sessionId, address.serverId);
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    const agentId = session ? readSessionPresentationAgentId(session) : null;
    const targets = React.useMemo(() => {
        const sessionBindings = readSessionConnectedServiceBindings({ metadata, agentId: agentId ?? '' });
        return Object.entries(sessionBindings?.bindingsByServiceId ?? {}).flatMap(([key, selection]): ProjectedQualifiedConnectedAccountTarget[] => {
            const service = parseQualifiedPluginContributionKey(key);
            if (!service || selection.source !== 'connected') return [];
            return [{ key, target: selection.selection === 'group'
                ? { kind: 'group', service, groupId: selection.groupId }
                : { kind: 'account', account: { service, accountId: selection.profileId } } }];
        });
    }, [agentId, metadata]);
    const { presentationsByKey, serviceTitleByKey, loading } = useProjectedQualifiedConnectedAccountTargetPresentations(address.serverId, targets);
    const { binding } = useServerCredentialAccountScopeBinding(address.serverId);
    const activeScope = useActiveServerAccountScope();
    const sameAccount = binding !== null && areServerAccountScopesEqual(binding.scope, activeScope);
    const quotas = useConnectedServiceQuotaSummaries({ fetchPolicy: 'cache_only' });
    const provider = readSessionProviderBindingMetadataV1(metadata);
    const accounts = targets.map(({ key, target }): SessionConnectionAccountRow => {
        const presentation = presentationsByKey[key];
        const account = target.kind === 'account' ? target.account : null;
        const signIn = sameAccount && account ? quotas.accountsNeedingSignIn.find(row => row.accountId === account.accountId
            && row.ref.service.pluginId === account.service.pluginId && row.ref.service.localId === account.service.localId) : undefined;
        const signedOut = signIn ? presentConnectedAccountSignedOut(signIn) : undefined;
        const quota = sameAccount && account ? quotas.summaries.find(row => row.accountId === account.accountId
            && row.service.pluginId === account.service.pluginId && row.service.localId === account.service.localId) : undefined;
        const meter = quota?.primaryMeter;
        const title = serviceTitleByKey[key] || t('common.unavailable');
        return {
            key, title,
            service: parseQualifiedPluginContributionKey(key) ?? undefined,
            qualifier: presentation?.primaryLabel === title ? null : presentation?.primaryLabel,
            attention: Boolean(signIn),
            subtitle: joinHappierFacts(presentation?.summaryLabel,
                signedOut ? signedOut.retired ? signedOut.state : t('sessionWork.connections.signInRequired') : presentation?.unavailableReason,
                meter?.utilizationPct != null ? t('sessionWork.connections.usage', { meter: meter.label, percent: meter.utilizationPct }) : null),
            onOpen: () => router.pushRetainingCurrent(SETTINGS_ROUTES.connectedServices as never),
            ...(signedOut?.retired ? { signInLabel: signedOut.action } : {}),
            onSignIn: signIn && account && binding ? () => {
                if (binding.isCurrent()) void presentConnectSheet({ intent: 'reconnect', account, scope: binding.scope });
            } : undefined,
        };
    });
    if (provider) {
        const { connectionId, displaySnapshot } = provider;
        const machineId = metadata?.machineId ?? null;
        const openConnection = () => router.pushRetainingCurrent(providerConnectionDetailRoute(connectionId,
            providerConnectionRouteTargetForAddress({ serverId: address.serverId, machineId })) as never);
        accounts.push({
            key: connectionId, title: displaySnapshot.providerName, qualifier: displaySnapshot.connectionName,
            subtitle: t('sessionWork.connections.runsThisSession'),
            onOpen: openConnection,
            usage: <ActiveProviderUsage address={address} machineId={machineId} connectionId={connectionId}
                active={props.active} onOpenConnection={openConnection} />,
        });
    }
    return <SessionConnectionAccountsContent accounts={accounts} loading={session === null || loading} />;
}

const styles = StyleSheet.create((theme) => ({
    count: { color: theme.colors.text.secondary },
}));
