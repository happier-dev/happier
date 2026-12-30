import * as React from 'react';
import { projectBotTemplateSoftwareFactsV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';

import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import { isMachineAgentReady } from '@/agents/machineAgents/resolveMachineAgentState';
import { refreshMachineAgents, useMachineAgentsByMachine } from '@/agents/machineAgents/useMachineAgents';
import type { BotDraftStartModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { resolveMachineSessionStart } from '@/components/sessions/new/modules/canCreateNewSession';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachineListForServer, useServerScopedMachineRecords } from '@/sync/store/hooks';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

export function useBotDraftComputerChoices(input: Readonly<{
    account: ServerAccountScopeLifetime | null;
    selectedMachineId: string | null;
    backendTargetKey: string;
    agentId: string | null;
    requiredSoftware?: BotTemplateContentV1['needs']['software'];
    use: (machine: Readonly<{ serverId: string; machineId: string }>) => void;
}>): BotDraftStartModel['computers'] {
    const { account, agentId, backendTargetKey, requiredSoftware, selectedMachineId, use } = input;
    const serverId = account?.scope.serverId ?? '';
    const scope = account?.isCurrent() ? account.scope : null;
    const machines = useMachineListForServer(serverId, scope !== null, true, 'launch');
    const others = React.useMemo(() => machines?.filter(machine => machine.id !== selectedMachineId) ?? [], [machines, selectedMachineId]);
    const machineIds = React.useMemo(() => others.map(machine => machine.id), [others]);
    const snapshots = useMachineAgentsByMachine({ serverId, machineIds, accountLifetime: account });
    const candidates = others.filter(machine => {
        if (!scope) return false;
        const start = resolveMachineSessionStart({ machine, selectedMachineId: machine.id, scope });
        return start.canStart && start.eligibility.eligible && !start.eligibility.managedWake;
    });
    const targetsKey = JSON.stringify(candidates.map(machine => machine.id).sort());
    const targets = React.useMemo(() => (JSON.parse(targetsKey) as string[]).map(machineId => ({ serverId, machineId })),
        [serverId, targetsKey]);
    React.useEffect(() => {
        if (!account?.isCurrent() || !agentId || !targets.length) return;
        const controller = new AbortController();
        for (const { machineId } of targets) {
            void refreshMachineAgents({
                serverId, machineId, accountLifetime: account, agentId, signal: controller.signal, skipLatestVersion: true,
            }).catch(() => {});
        }
        return () => controller.abort();
    }, [account, agentId, backendTargetKey, serverId, targets]);
    const softwareTargets = React.useMemo(() => requiredSoftware?.length ? targets : [], [requiredSoftware?.length, targets]);
    const records = useServerScopedMachineRecords(softwareTargets);
    const observations = new Map(records.map(record => [record?.id, record?.daemonState?.setup]));
    return candidates.flatMap(machine => {
        const snapshot = snapshots.get(machine.id);
        if (!snapshot || !isMachineAgentReady(findMachineAgentForBackendTargetKey(snapshot.agents, backendTargetKey))) return [];
        if (requiredSoftware?.length
            && projectBotTemplateSoftwareFactsV1(requiredSoftware, observations.get(machine.id) ?? null).some(fact => fact.status !== 'found')) return [];
        return [{ key: machine.id, name: getMachineSentenceName(machine), use: () => use({ serverId, machineId: machine.id }) }];
    });
}
