import * as React from 'react';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { AgentAccountStatusRows } from '@/components/settings/agents/detail/AgentAccountStatusRows';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readConnectedAccountStatusConsent } from '@/sync/domains/connectedServices/connectedServiceRegistry';

import { useConnectedServicesAgents } from '../model/useConnectedServicesAgents';
import { readUsageReadsAgentTargets } from './connectedAccountUsageReads';

type Props = Readonly<{
    account: QualifiedConnectedAccountRef;
    serverId?: string;
}>;

/** Consent-declaring services can be configured directly from Connect. */
export const ConnectedAccountUsageReadsRows = React.memo(function ConnectedAccountUsageReadsRows(props: Props) {
    const registry = useProjectedConnectedServicesRegistry();
    if (!readConnectedAccountStatusConsent(props.account.service, registry)) return null;
    return <ConsentSetting {...props} />;
});

function ConsentSetting({ account, serverId }: Props) {
    const { service, accountId } = account;
    const { agentEntries } = useConnectedServicesAgents({ agents: 'cached' });
    const declarations = React.useMemo(() => [{ service }], [service]);
    const agentTargets = React.useMemo(() => readUsageReadsAgentTargets(service, agentEntries), [agentEntries, service]);
    const accountView = React.useMemo(() => ({ serverId, agentTargets, accountId, testID: 'qualified-account-detail:usage-reads' }), [serverId, agentTargets, accountId]);
    return (
        <ItemGroup>
            <AgentAccountStatusRows
                declarations={declarations}
                accountSettingsAvailable={serverId !== undefined}
                accountView={accountView}
            />
        </ItemGroup>
    );
}
