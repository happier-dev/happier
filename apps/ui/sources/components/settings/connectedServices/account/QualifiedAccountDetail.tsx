import * as React from 'react';
import { resolveHomeCloudBundledAgentId } from '@happier-dev/agents/runtime/identity/routing';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { useConnectedAccountTestConnection } from './useConnectedAccountTestConnection';
import { isConnectedAccountSignedOut, parseDisplayableCredentialHealthStatus } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';
import type { ConnectedServiceId} from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { useQualifiedConnectedAccountQuota } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';

import { useConnectedServicesAgents } from '../model/useConnectedServicesAgents';
import { useAgentDefaultChoices } from '../defaults/useAgentDefaultChoices';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';
import { AccountDetailFactsSections, AccountDetailUsedBySection, AccountDetailWorksOnSection } from './AccountDetailSections';
import { QualifiedAccountDetailView, type QualifiedAccountDetailViewProps } from './QualifiedAccountDetailView';
import { QualifiedAccountProviderUsage } from './QualifiedAccountProviderUsage';
import { ConnectedAccountUsageReadsRows } from '../consent/ConnectedAccountUsageReadsRows';
import { projectConnectedAccountSubscriptionFacts, resolveConnectedAccountAccessMode } from '../model/resolveConnectedAccountAccessMode';
import { useHomeCloudConsent } from './useHomeCloudConsent';

/**
 * The live account detail (lab `csvc` D1/D2): the presentational view with its identity through the one
 * privacy presenter, the plan from the account's usage record, ★ the per-agent default choices, and the
 * usage, subscription, resets, used-by and works-on sections read by their own leaves.
 */
export const QualifiedAccountDetail = React.memo(function QualifiedAccountDetail(
    props: Omit<QualifiedAccountDetailViewProps, 'planLabel' | 'agentDefaults' | 'usageSection' | 'renderUsedBy' | 'worksOnSection' | 'testConnection' | 'providerEmail' | 'providerAccountId'> & Readonly<{
        identity: Readonly<{ email: string | null; accountId: string | null }>;
        legacyServiceId: ConnectedServiceId | null;
        serverId?: string;
        testConnectionMachineId?: string;
        /** The service declares a connection test. */
        offersConnectionTest?: boolean;
        machineId?: string | null;
        providerUsageProfile?: Pick<QualifiedConnectedAccountProfileV4, 'ref' | 'credentialRevision' | 'configurationRevision' | 'kind'>;
    }>,
) {
    const connectionTest = useConnectedAccountTestConnection({ serverId: props.serverId, account: props.account, machineId: props.testConnectionMachineId });
    const quota = useQualifiedConnectedAccountQuota(props.account, { refreshMachineId: props.machineId });
    const subscription = quota.snapshot?.subscription ?? null;
    const accessMode = props.accessMode ?? resolveConnectedAccountAccessMode(null, subscription);
    const subscriptionFacts = projectConnectedAccountSubscriptionFacts(accessMode, {
        planLabel: quota.snapshot?.planLabel ?? null, subscription,
    });
    const target = React.useMemo<QualifiedConnectedAccountPurposeBindingTargetV1>(
        () => ({ kind: 'account', account: props.account }),
        [props.account],
    );
    const agentDefaults = useAgentDefaultChoices(target);
    const signedOut = isConnectedAccountSignedOut(parseDisplayableCredentialHealthStatus(props.status));
    const authenticationMachineName = useServerScopedMachineLabel(
        props.serverId,
        props.authenticationProvenance?.machine.machineId,
    );
    const { agentEntries } = useConnectedServicesAgents({ agents: 'cached' });
    const serviceKey = buildQualifiedPluginContributionKey(props.account.service);
    const cloudEligible = Boolean(props.serverId) && agentEntries.some(agent =>
        agent.cloudSession === true && resolveHomeCloudBundledAgentId(agent.identity) !== null
        && agent.connectedAccounts.some(purpose => purpose.materializationKinds?.includes('httpHeaders')
            && buildQualifiedPluginContributionKey(purpose.service) === serviceKey));
    const cloud = useHomeCloudConsent(props.serverId, cloudEligible ? props.account : null, 'settings',
        props.providerUsageProfile?.credentialRevision);
    const cloudGranted = cloud.canWithdraw;
    const cloudReadFailed = cloud.snapshot?.pins === null || cloud.mode.status === 'unavailable';
    return (
        <>
        <ConnectedAccountActionApprovalNotice execution={agentDefaults.execution} testID="connected-account-default-approval-pending" />
        <ConnectedAccountActionApprovalNotice execution={connectionTest.execution} testID="connected-account-test-approval-pending" />
        <QualifiedAccountDetailView
            {...props}
            testConnection={props.offersConnectionTest ? connectionTest.control : undefined}
            providerEmail={props.identity.email}
            providerAccountId={props.identity.accountId}
            authenticationMachineName={authenticationMachineName}
            accessMode={accessMode}
            planLabel={subscriptionFacts.planLabel}
            agentDefaults={agentDefaults}
            onRefresh={quota.canRefresh ? () => { void quota.refresh(); } : undefined}
            refreshing={quota.refreshing}
            usageSection={(
                <>
                    <AccountDetailFactsSections
                        account={props.account}
                        accessMode={accessMode}
                        legacyServiceId={props.legacyServiceId}
                        serviceLabel={props.serviceLabel}
                        signedOut={signedOut}
                        machineId={props.machineId}
                    />
                    <ConnectedAccountUsageReadsRows account={props.account} serverId={props.serverId} />
                    {cloudEligible && cloud.execution.binding && ((cloud.mode.status === 'ready' && !cloud.encrypted) || cloudGranted || cloud.allowAgain || cloudReadFailed) ? (
                        <ItemGroup>
                            <Item
                                testID="qualified-account-detail:home-cloud-consent"
                                title={t('connectedServicesSettings.homeCloudConsentTitle')}
                                subtitle={cloudReadFailed || cloud.snapshot?.ambiguous ? t('common.unavailable')
                                    : cloud.snapshot?.broker ? cloudGranted
                                        ? t('connectedServicesSettings.homeCloudConsentGranted', { home: cloud.home })
                                        : t('connectedServicesSettings.homeCloudConsentBrokerDisclosure', { home: cloud.home, vendor: props.serviceLabel })
                                    : cloudGranted ? cloud.encrypted
                                        ? t('connectedServicesSettings.homeCloudConsentEncryptedGranted', { home: cloud.home, vendor: props.serviceLabel })
                                        : t('connectedServicesSettings.homeCloudConsentGranted', { home: cloud.home })
                                        : cloud.allowAgain ? t('connectedServicesSettings.homeCloudConsentAllowAgain', { home: cloud.home })
                                        : t('connectedServicesSettings.homeCloudConsentDisclosure', { home: cloud.home })}
                                mode="info"
                                showChevron={false}
                                rightElement={cloudReadFailed ? (
                                    <RoundButton size="small" display="secondary" title={t('common.retry')}
                                        onPress={cloud.mode.status === 'unavailable' ? cloud.mode.retry : cloud.retry} />
                                ) : cloud.canGrant || cloud.canWithdraw ? (
                                    <RoundButton testID={`qualified-account-detail:home-cloud-consent:${cloudGranted ? 'withdraw' : 'allow'}`}
                                        size="small" display="secondary" loading={cloud.pending} disabled={cloud.pending}
                                        title={t(cloudGranted ? 'connectedServicesSettings.homeCloudConsentWithdraw' : 'connectedServicesSettings.homeCloudConsentAllow')}
                                        onPress={() => { void cloud.change(cloudGranted ? 'withdraw' : 'grant'); }} />
                                ) : undefined}
                                rightElementOutsidePressable
                            />
                            <ConnectedAccountActionApprovalNotice execution={cloud.execution} testID="connected-account-cloud-approval-pending" />
                        </ItemGroup>
                    ) : null}
                    {!signedOut && props.providerUsageProfile && props.serverId ? (
                        <QualifiedAccountProviderUsage profile={props.providerUsageProfile} machineId={props.machineId ?? null}
                            serverId={props.serverId} planLabel={quota.snapshot?.planLabel ?? null} serviceLabel={props.serviceLabel} />
                    ) : null}
                </>
            )}
            renderUsedBy={(slots) => <AccountDetailUsedBySection account={props.account} serverId={props.serverId} {...slots} />}
            worksOnSection={<AccountDetailWorksOnSection />}
        />
        </>
    );
});
