import * as React from 'react';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities';

import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useMachineAgentSignInSessions } from '@/agents/machineAgents/signIn/useAgentSignIn';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { readOtherMachineOwner } from '@/components/machines/setup/machineSignInScope';

import { AgentSetupForm } from './AgentSetupForm';
import { MachineAgentMark } from './MachineAgentMark';
import { MachineAgentsSectionView } from './MachineAgentsSectionView';
import { projectMachineAgentForSetup } from './machineAgentPresentation';
import { useMachineAgentRowActions } from './useMachineAgentRowActions';

/**
 * The machine's Agents section (lab M1/M2) over the one inventory owner: rows for installed agents,
 * "Add an agent" for what could run here, each opening in place into `AgentSetupForm`. Row actions go
 * straight to the owners (install/update job, sign-in) and open the form so its steps are visible.
 */
export const MachineAgentsSection = React.memo(function MachineAgentsSection(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    /** See `MachineAgentsSectionView.titled`. */
    titled?: boolean;
    /** See `MachineAgentsSectionView.query`. */
    query?: string;
    /** The Agent whose form is open on arrival. */
    openAgentId?: string;
    onInstalledCountChange?: (count: number | null) => void;
    onStartSession?: (agent: MachineAgent) => void;
}>) {
    const inventory = useMachineAgents({ serverId: props.serverId, machineId: props.machineId });
    const othersMachine = useServerScopedMachine(props.serverId, props.machineId, readOtherMachineOwner) !== null;
    const agents = React.useMemo(() => inventory.agents.map(agent => projectMachineAgentForSetup(agent, othersMachine)), [inventory.agents, othersMachine]);
    const canManage = useServerScopedMachine(props.serverId, props.machineId, canManageMachine);
    // Each row reads the sign-in its form drives, so an open terminal reads as waiting, not as a second Sign in.
    const signIns = useMachineAgentSignInSessions({ serverId: props.serverId, machineId: props.machineId, agents });
    const sessionFor = React.useCallback((agent: MachineAgent) => signIns.get(buildMachineAgentInventoryKey(agent)) ?? null, [signIns]);
    const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(() => new Set(props.openAgentId ? [buildMachineAgentInventoryKey({ agentId: props.openAgentId })] : []));
    const setAgentExpanded = React.useCallback((agentId: string, open: boolean) => {
        setExpanded((current) => {
            if (current.has(agentId) === open) return current;
            const next = new Set(current);
            if (open) next.add(agentId); else next.delete(agentId);
            return next;
        });
    }, []);
    const openForm = React.useCallback((agent: MachineAgent) => setAgentExpanded(buildMachineAgentInventoryKey(agent), true), [setAgentExpanded]);
    const onAction = useMachineAgentRowActions({ serverId: props.serverId, machineId: props.machineId, machineName: props.machineName, onOpenForm: openForm });
    const refresh = inventory.refresh;
    return (
        <MachineAgentsSectionView
            testID="machine-agents"
            agents={agents}
            status={inventory.status}
            lastCheckedAt={inventory.lastCheckedAt}
            failure={inventory.failure}
            machineName={props.machineName}
            {...(props.titled === undefined ? {} : { titled: props.titled })}
            {...(props.query === undefined ? {} : { query: props.query })}
            {...(props.onInstalledCountChange ? { onInstalledCountChange: props.onInstalledCountChange } : {})}
            renderMark={(agent) => <MachineAgentMark agentId={agent.agentId} machineId={props.machineId} serverId={props.serverId} />}
            sessionFor={sessionFor}
            renderForm={(agent) => (
                <AgentSetupForm
                    testID={`machine-agents.form.${buildMachineAgentInventoryKey(agent)}`}
                    serverId={props.serverId}
                    machineId={props.machineId}
                    machineName={props.machineName}
                    agentId={agent.agentId}
                    definitionId={agent.definitionId}
                    layout="full"
                    {...(props.onStartSession ? { onStartSession: props.onStartSession } : {})}
                />
            )}
            expandedAgentIds={expanded}
            onExpandedChange={setAgentExpanded}
            onAction={onAction}
            canManage={canManage}
            onCheckAgain={() => { fireAndForget(refresh(), { tag: 'MachineAgentsSection.refresh' }); }}
        />
    );
});
