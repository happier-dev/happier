import * as React from 'react';
import { readBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { roleEngineToSessionSelectionV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import { resolveAgentExecutionTargetForPersistedSelection } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import { isMachineAgentReady } from '@/agents/machineAgents/resolveMachineAgentState';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { resolveMachineSessionStart } from '@/components/sessions/new/modules/canCreateNewSession';
import { useNewSessionBackendTargetState } from '@/components/sessions/new/hooks/screenModel/useNewSessionBackendTargetState';
import { resolveAutomaticNewSessionMachineId } from '@/components/sessions/new/hooks/screenModel/useNewSessionMachinePathState';
import { useNewSessionPlacementMachines } from '@/components/sessions/new/hooks/screenModel/useNewSessionPlacementMachines';
import { useNewSessionPlacementSessions } from '@/components/sessions/new/hooks/screenModel/useNewSessionPlacementSessions';
import { resolveNewSessionTargetRecentMachinePaths, resolveNewSessionTargetSessions } from '@/components/sessions/new/modules/newSessionPlacementSources';
import { useMachineOwnIsolationStatus } from '@/hooks/machine/useMachineOwnIsolationStatus';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { isSyncedCoreMachineRoleOff } from '@/sync/domains/machines/roles/machineRoles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { useAuthoringMemoryField, useServerScopedLaunchMachine } from '@/sync/store/hooks';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { hasUnresolvedRequesterDirectories, resolveDefaultDirectoryForMachine, resolveMachineHomeDirectory } from '@/utils/sessions/machineDefaultDirectory';

import type { BotTemplateTryTarget } from './useBotTemplateTry';

export function readBotTemplateAgentTarget(content: BotTemplateContentV1) {
    const { role, preset } = content.startsAs;
    return roleEngineToSessionSelectionV1(role.engine).agentTarget
        ?? (preset.preferredAgentTargetKey ? resolveAgentExecutionTargetForPersistedSelection({
            backendTarget: readBackendTargetRefV2(preset.preferredAgentTargetKey),
        }) : null);
}

const noMachines = () => [];
const noMachinePaths: readonly [] = [];

export function useBotTemplateTryTarget(scope: ServerAccountScope | null, content: BotTemplateContentV1 | null) {
    const serverId = scope?.serverId ?? null;
    const activeServerId = getActiveServerId();
    const settingsScope = useAccountSettingsScope();
    const rememberedPaths = useAuthoringMemoryField('recentMachinePaths');
    const readSessions = useNewSessionPlacementSessions();
    const readMachines = useNewSessionPlacementMachines({ serverId, activeServerId });
    const readMachine = React.useCallback(() => {
        if (!scope) return null;
        const machines = readMachines();
        const machineId = resolveAutomaticNewSessionMachineId({
            scope, machines, reachableOnly: true, preferOwnComputer: true,
            recentMachinePaths: resolveNewSessionTargetRecentMachinePaths({
                targetServerId: serverId, accountSettingsServerId: settingsScope?.serverId,
                recentMachinePaths: rememberedPaths ?? noMachinePaths,
            }),
            sessions: resolveNewSessionTargetSessions({ targetServerId: serverId, draftScopeServerId: activeServerId, sessions: readSessions }),
        });
        const machine = machines.find(candidate => candidate.id === machineId);
        if (!machine || isSyncedCoreMachineRoleOff(machine, 'sessions')) return null;
        const start = resolveMachineSessionStart({ selectedMachineId: machineId, machine, scope });
        return start.canStart && start.eligibility.eligible && !start.eligibility.managedWake ? machineId : null;
    }, [activeServerId, readMachines, readSessions, rememberedPaths, scope, serverId, settingsScope?.serverId]);
    const presenceTargets = React.useMemo(() => serverId ? [{ serverId }] : [], [serverId]);
    const machineId = useMachinePresenceSnapshot(serverId ? readMachines : noMachines, readMachine, presenceTargets);
    const machine = useServerScopedLaunchMachine(serverId, machineId);
    const isolation = useMachineOwnIsolationStatus({
        machineId, machine, serverId, enabled: hasUnresolvedRequesterDirectories({ machine }),
    });
    const directory = resolveDefaultDirectoryForMachine({
        machineId, machines: machine ? [machine] : [], recentPaths: noMachinePaths, ownStatus: isolation.status,
    });
    const rootPath = directory === '~' ? resolveMachineHomeDirectory({ machine, ownStatus: isolation.status }) : directory;

    const facts = useSessionAuthoringControlFacts({
        serverId, machineId, catalogDemanded: machineId !== null, profilesDemanded: false,
    });
    const entries = React.useMemo(() => facts.agentTargets.flatMap(option => option.pickerEntry ? [option.pickerEntry] : []),
        [facts.agentTargets]);
    const routeBackendTarget = React.useMemo(() => content ? readBotTemplateAgentTarget(content) : null, [content]);
    const selection = useNewSessionBackendTargetState({
        entries, routeBackendTarget, configuredCatalogReady: facts.agentCatalog.phase === 'ready',
        ...(serverId ? { machineTarget: { serverId, machineId } } : {}),
    });
    const agentTargetKey = readBackendTargetKeyV2(selection.backendTarget);
    const option = facts.agentTargets.find(candidate => candidate.id === agentTargetKey);
    const agentName = option?.label;
    const ready = agentTargetKey && isMachineAgentReady(findMachineAgentForBackendTargetKey(selection.machineAgents.agents, agentTargetKey));
    return React.useMemo<BotTemplateTryTarget | undefined>(() => {
        if (!scope || !machineId || !rootPath || !agentTargetKey || !agentName || !ready || selection.awaitsDefaultAgent) return undefined;
        return { ...scope, machineId, rootPath, agentTargetKey, agentName };
    }, [agentName, agentTargetKey, machineId, ready, rootPath, scope, selection.awaitsDefaultAgent]);
}
