import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SessionModelSourceUsage } from '@/components/sessions/modelPicker/SessionModelSourceUsage';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { providerConnectionDetailRoute } from '@/components/settings/providers/collection/providerCollectionModel';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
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
    subtitle?: string;
    usage?: React.ReactNode;
    onOpen?: () => void;
    onSignIn?: () => void;
}>;

export function SessionConnectionAccountsContent(props: Readonly<{ accounts: readonly SessionConnectionAccountRow[]; loading?: boolean }>) {
    return <ItemGroup testID="session-connections.accounts" title={t('sessionWork.connections.accounts')}
        titleAccessory={props.loading ? undefined : <Text variant="meta">{props.accounts.length}</Text>}
        description={t('sessionWork.connections.accountsDescription')}>
        {props.accounts.map(account => <Item key={account.key} testID={`session-connections.account:${account.key}`}
            icon={<Icon name="key" />} title={account.title} subtitle={account.subtitle}
            onPress={account.onOpen} showChevron={Boolean(account.onOpen)}
            bottomElement={account.usage} bottomElementOutsidePressable
            rightElementOutsidePressable rightElement={account.onSignIn
                ? <TextLinkButton testID={`session-connections.sign-in:${account.key}`}
                    label={t('sessionWork.connections.signIn')} onPress={account.onSignIn} />
                : undefined} />)}
    </ItemGroup>;
}

function ActiveProviderUsage(props: Readonly<{ address: SessionAddress; machineId: string | null; connectionId: string; active: boolean }>) {
    const router = useRouter();
    const usage = useProviderConnectionUsageForSource({ ...props.address, machineId: props.machineId,
        connectionId: props.connectionId, active: props.active });
    const approval = usage.pendingApproval?.href;
    return <SessionModelSourceUsage usage={usage}
        onOpenApproval={approval ? () => router.pushRetainingCurrent(approval as never) : null}
        onOpenConnection={() => router.pushRetainingCurrent(providerConnectionDetailRoute(props.connectionId) as never)} />;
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
        const quota = sameAccount && account ? quotas.summaries.find(row => row.accountId === account.accountId
            && row.service.pluginId === account.service.pluginId && row.service.localId === account.service.localId) : undefined;
        const meter = quota?.primaryMeter;
        const title = serviceTitleByKey[key] || t('common.unavailable');
        return {
            key, title,
            subtitle: joinHappierFacts(presentation?.primaryLabel === title ? null : presentation?.primaryLabel,
                presentation?.summaryLabel,
                signIn ? t('sessionWork.connections.signInRequired') : presentation?.unavailableReason,
                meter?.utilizationPct != null ? t('sessionWork.connections.usage', { meter: meter.label, percent: meter.utilizationPct }) : null),
            onOpen: () => router.pushRetainingCurrent(SETTINGS_ROUTES.connectedServices as never),
            onSignIn: signIn && account && binding ? () => {
                if (binding.isCurrent()) void presentConnectSheet({ intent: 'reconnect', account, scope: binding.scope });
            } : undefined,
        };
    });
    if (provider) {
        const { connectionId, displaySnapshot } = provider;
        accounts.push({
            key: connectionId, title: displaySnapshot.providerName,
            subtitle: joinHappierFacts(displaySnapshot.connectionName, t('sessionWork.connections.runsThisSession')),
            onOpen: () => router.pushRetainingCurrent(providerConnectionDetailRoute(connectionId) as never),
            usage: <ActiveProviderUsage address={address} machineId={metadata?.machineId ?? null} connectionId={connectionId} active={props.active} />,
        });
    }
    return <SessionConnectionAccountsContent accounts={accounts} loading={session === null || loading} />;
}
