import * as React from 'react';

import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { buildNewSessionAgentPickerOptions } from '@/components/sessions/new/hooks/screenModel/buildNewSessionAgentPickerOptions';
import { resolveNewSessionAgentCatalog } from '@/components/sessions/new/hooks/screenModel/resolveNewSessionAgentCatalog';
import { useNewSessionMachineAgentAvailability } from '@/components/sessions/new/hooks/screenModel/useNewSessionAvailabilityState';
import { COMPOSER_HOST_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useMachineListForServerSelection } from '@/sync/store/hooks';
import { useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

const noProfiles = new Map<string, never>();
const noCompatibleProfiles = () => [];

export function usePlanMachineAgentOptions(scope: ServerAccountScope, sessionId: string, selectedBackendTargetKey: string, open: boolean) {
    const { serverId, accountId } = scope;
    const target = useSessionMachineTarget(open ? { serverId, sessionId, accountId } : null);
    const machineId = target?.machineId ?? null;
    const selectedMachine = useMachineListForServerSelection(open ? serverId : null,
        React.useCallback(machines => machines.find(machine => machine.id === machineId) ?? null, [machineId]));
    const machineAgents = useMachineAgents({ serverId, machineId, enabled: open });
    const projection = useDaemonMergedProjectionInputs({
        machineId, serverId, enabled: open && machineId !== null, sections: COMPOSER_HOST_PROJECTION_SECTIONS,
    });
    const { snapshot } = useAcpCatalog(open ? scope : null);
    const backendEnabledByTargetKey = useScopedAccountSetting(open ? scope : null, 'backendEnabledByTargetKey');
    const favoriteBackendTargetKeys = useScopedAccountSetting(open ? scope : null, 'favoriteBackendTargetKeysV1');
    const currentProjection = projection.phase === 'ready' ? projection.inputs : null;
    const resolvedBackendEntries = React.useMemo(() => open && machineId ? resolveNewSessionAgentCatalog(currentProjection, {
        acpCatalogSnapshot: snapshot?.catalog,
        enabledAgentIds: getEnabledAgentIds({ backendEnabledByTargetKey }),
        backendEnabledByTargetKey,
    }) : [], [open, machineId, currentProjection, snapshot, backendEnabledByTargetKey]);
    const placement = useNewSessionMachineAgentAvailability({
        machineAgents, selectedMachine, selectedMachineId: machineId, projectDirectory: target?.basePath, resolvedBackendEntries,
    }, scope);
    const machinePolicy = selectedMachine?.metadata?.organizationPolicySummaryV1;
    const picker = open && machineId ? buildNewSessionAgentPickerOptions({
        stepChoice: true,
        ...placement,
        selectedProfileId: null,
        profileMap: noProfiles,
        getCompatibleProfileBackendEntries: noCompatibleProfiles,
        resolvedBackendEntries,
        machineAllowedAgentIds: machinePolicy?.status === 'managed' ? machinePolicy.limits?.allowedAgents : undefined,
        selectedMachineId: machineId,
        selectedMachineName: getMachineSentenceName(selectedMachine),
        capabilityServerId: serverId,
        projectionCurrent: currentProjection !== null,
        selectedPath: target?.basePath ?? null,
        selectedBackendTargetKey,
        favoriteBackendTargetKeys,
        machineAgentsStatus: machineAgents.status,
        machineStartsOnSend: placement.selectedMachineStartsOnSend,
    }) : null;
    return { options: picker?.agentPickerOptions ?? [], status: picker?.machineAgentsPaneStatus, refresh: machineAgents.refresh };
}
