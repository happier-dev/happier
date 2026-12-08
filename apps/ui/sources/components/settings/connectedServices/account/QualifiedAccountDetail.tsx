import * as React from 'react';
import { useConnectedAccountTestConnection } from './useConnectedAccountTestConnection';
import { isConnectedAccountSignedOut, parseDisplayableCredentialHealthStatus } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';
import type { ConnectedServiceId} from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { useQualifiedConnectedAccountQuota } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import { useMachine, useMachineDisplayById } from '@/sync/store/hooks';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import { useAgentDefaultChoices } from '../defaults/useAgentDefaultChoices';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';
import { AccountDetailFactsSections, AccountDetailUsedBySection, AccountDetailWorksOnSection } from './AccountDetailSections';
import { QualifiedAccountDetailView, type QualifiedAccountDetailViewProps } from './QualifiedAccountDetailView';
import { QualifiedAccountProviderUsage } from './QualifiedAccountProviderUsage';
import { ConnectedAccountUsageReadsRows } from '../consent/ConnectedAccountUsageReadsRows';
import { projectConnectedAccountSubscriptionFacts, resolveConnectedAccountAccessMode } from '../model/resolveConnectedAccountAccessMode';

/**
 * The name this Home gives the Machine an account last signed in on, or null when the Machine is not
 * one of this Home's (the row then says when it signed in, not where).
 */
function useAuthenticationMachineName(provenance: QualifiedAccountDetailViewProps['authenticationProvenance']): string | null {
    const machineId = provenance?.machine.machineId ?? null;
    const machine = useMachine(machineId ?? '', machineId !== null);
    const display = useMachineDisplayById(React.useCallback(
        (displays: Record<string, MachineDisplayRenderable>) => (machineId ? displays[machineId] ?? null : null),
        [machineId],
    ));
    if (!machine) return null;
    // A locked body never discloses an older held name.
    const named = machine.availability?.kind === 'locked' ? machine : display ?? machine;
    return getSettledMachineDisplayName(named);
}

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
    const authenticationMachineName = useAuthenticationMachineName(props.authenticationProvenance);
    return (
        <>
        <ConnectedAccountActionApprovalNotice execution={agentDefaults.execution} testID="connected-account-default-approval-pending" />
        <ConnectedAccountActionApprovalNotice execution={connectionTest.execution} testID="connected-account-test-approval-pending" />
        <QualifiedAccountDetailView
            {...props}
            testConnection={connectionTest.control}
            providerEmail={props.identity.email}
            providerAccountId={props.identity.accountId}
            authenticationMachineName={authenticationMachineName}
            accessMode={accessMode}
            planLabel={subscriptionFacts.planLabel}
            agentDefaults={agentDefaults}
            onRefresh={props.machineId !== null && quota.supported !== false ? () => { void quota.refresh(); } : undefined}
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
                    {!signedOut && props.providerUsageProfile && props.serverId ? (
                        <QualifiedAccountProviderUsage profile={props.providerUsageProfile} machineId={props.machineId ?? null}
                            serverId={props.serverId} planLabel={quota.snapshot?.planLabel ?? null} serviceLabel={props.serviceLabel} />
                    ) : null}
                </>
            )}
            renderUsedBy={(slots) => <AccountDetailUsedBySection account={props.account} {...slots} />}
            worksOnSection={<AccountDetailWorksOnSection />}
        />
        </>
    );
});
