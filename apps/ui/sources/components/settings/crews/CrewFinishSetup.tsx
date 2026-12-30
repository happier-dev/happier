import * as React from 'react';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { showCrewNeedSetupSheet } from './CrewNeedSetupSheet';
import { CrewSetupNeeds, type CrewSoftwareInstall } from './CrewSetupNeeds';
import { useCrewCatalogMachineId } from './useCrewBrowse';
import { useCrewRecipientSetup } from './useCrewRecipientSetup';

const NO_INSTALLS: ReadonlyMap<string, CrewSoftwareInstall> = new Map();

/** What a saved Crew still misses for this reader: their own accounts and tools, and the software on their Machine. */
export function CrewFinishSetup({ crewId, needs, scope, agentIds, testID }: Readonly<{
    crewId: string; needs: SetupNeedsV1; scope: ServerAccountScope; agentIds: readonly (string | null)[]; testID: string;
}>) {
    const machineId = useCrewCatalogMachineId(scope.serverId) ?? null;
    const { reachability } = useMachinePresenceSummary(scope.serverId, machineId);
    const setup = useCrewRecipientSetup({ crewId, needs, scope, machineId,
        machineOnline: reachability === 'unknown' ? null : reachability === 'reachable' });
    const binding = setup.execution.binding;
    const [accepted, setAccepted] = React.useState<Readonly<{
        crewId: string;
        machineId: string;
        binding: typeof binding;
        installs: ReadonlyMap<string, CrewSoftwareInstall>;
    }> | null>(null);
    const installing = accepted?.crewId === crewId && accepted.machineId === machineId && accepted.binding === binding
        ? accepted.installs : NO_INSTALLS;
    const skipped = setup.softwareChoices?.filter(choice => choice.action === 'skip').map(choice => choice.key) ?? [];
    const software = needs.software.filter(need => !skipped.includes(need.key));
    const softwareUnavailable = !machineId ? t('crews.softwareChooseMachine')
        : reachability === 'unreachable' ? t('crews.softwareMachineOffline')
        : reachability === 'unknown' ? t('botTemplateRecipient.softwareChecking') : undefined;
    return <CrewSetupNeeds needs={{ ...needs, software }}
        scope={scope} connect agentIds={agentIds} title={t('botTemplates.finishSetup')} testID={testID}
        missing={{ readiness: setup.readiness, installing, softwareUnavailable, retryAccounts: setup.retryAccounts,
            onSetUp: (kind, key) => showCrewNeedSetupSheet({ crewId, scope, machineId,
                needs: { connectedAccounts: [], software: [], mcpServers: [], [kind]: needs[kind].filter(need => need.key === key) },
                onInstalling: operationId => {
                    if (!binding?.isCurrent() || !machineId) return;
                    setAccepted(current => ({
                        crewId, machineId, binding,
                        installs: new Map(current?.crewId === crewId && current.machineId === machineId && current.binding === binding
                            ? current.installs : undefined).set(key, {
                            address: { serverId: scope.serverId, operationId }, machineId, lifetime: binding,
                        }),
                    }));
                } }) }} />;
}
