import * as React from 'react';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { ConnectedAccountSetupFacts } from '../account/useConnectedAccountSetupCompletion';
import { useConnectedServicesIndex } from '../model/useConnectedServicesIndex';
import { ConnectedAccountSettled } from './ConnectedAccountSettled';

/** Where a connect settles on a page that doesn't hold the service list itself. */
export function ServiceAccountSettled({ agentIds, ...props }: Readonly<{
    account: QualifiedConnectedAccountRef;
    completion?: ConnectedAccountSetupFacts;
    /** The Agents this page connected the account for; only they are offered it. Absent: any Agent of the service. */
    agentIds?: readonly (string | null)[];
    onDismiss: () => void;
}>) {
    const index = useConnectedServicesIndex({ agents: 'cached', serviceKey: buildQualifiedPluginContributionKey(props.account.service) });
    return <ConnectedAccountSettled {...props} model={index.indexModel}
        agents={agentIds ? index.agentEntries.filter(agent => agentIds.includes(agent.agentId)) : index.agentEntries}
        machineId={index.appShellProjection.machineId ?? undefined} />;
}
