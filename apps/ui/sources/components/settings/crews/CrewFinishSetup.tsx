import * as React from 'react';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { showCrewNeedSetupSheet } from './CrewNeedSetupSheet';
import { CrewSetupNeeds } from './CrewSetupNeeds';
import { useCrewCatalogMachineId } from './useCrewBrowse';
import { useCrewRecipientSetup } from './useCrewRecipientSetup';

/** What a saved Crew still misses for this reader: their own accounts and tools, and the software on their Machine. */
export function CrewFinishSetup({ crewId, needs, scope, agentIds, testID }: Readonly<{
    crewId: string; needs: SetupNeedsV1; scope: ServerAccountScope; agentIds: readonly (string | null)[]; testID: string;
}>) {
    const machineId = useCrewCatalogMachineId(scope.serverId) ?? null;
    const { reachability } = useMachinePresenceSummary(scope.serverId, machineId);
    const setup = useCrewRecipientSetup({ crewId, needs, scope, machineId,
        machineOnline: reachability === 'unknown' ? null : reachability === 'reachable' });
    // Software installs on after the request returns; the Machine then reports it and the row goes away.
    const [installing, setInstalling] = React.useState<ReadonlySet<string>>(() => new Set());
    const skipped = setup.softwareChoices?.filter(choice => choice.action === 'skip').map(choice => choice.key) ?? [];
    const software = reachability === 'reachable' ? needs.software.filter(need => !skipped.includes(need.key)) : [];
    return <CrewSetupNeeds needs={{ ...needs, software }}
        scope={scope} connect agentIds={agentIds} title={t('botTemplates.finishSetup')} testID={testID}
        missing={{ readiness: setup.readiness, installing, retryAccounts: setup.retryAccounts,
            onSetUp: (kind, key) => showCrewNeedSetupSheet({ crewId, scope, machineId,
                needs: { connectedAccounts: [], software: [], mcpServers: [], [kind]: needs[kind].filter(need => need.key === key) },
                onInstalling: () => setInstalling(current => new Set(current).add(key)) }) }} />;
}
