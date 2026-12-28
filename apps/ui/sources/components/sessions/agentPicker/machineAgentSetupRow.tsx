import * as React from 'react';

import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { MachineAgentsSnapshot } from '@/agents/machineAgents/machineAgentInventoryStore';
import { MachineAgentPickerMarker } from '@/components/machines/agents/MachineAgentPickerMarker';
import { MACHINE_AGENT_UNPLACED_SECTION, canPerformMachineAgentAction, resolveMachineAgentPickerPlacement, type MachineAgentPickerPlacement } from '@/components/machines/agents/machineAgentPresentation';
import { t } from '@/text';

import type { SessionAgentPickerOptionPresentation } from './buildSessionAgentPickerOptions';

/** An Agent the picker's Machine reports as not ready to run: its row opens that Machine's setup, not its models. */
export type MachineAgentSetupRow = Readonly<{ agent: MachineAgent; placement: MachineAgentPickerPlacement }>;

/** The one decision whether an Agent row opens setup, from the Machine's own inventory row. */
export function resolveMachineAgentSetupRow(agent: MachineAgent | null | undefined): MachineAgentSetupRow | null {
    if (!agent) return null;
    const placement = resolveMachineAgentPickerPlacement(agent);
    return placement.opensSetup ? { agent, placement } : null;
}

/**
 * How a setup row reads in every Agent picker: placed under "Not on this machine yet" / "Can't run on
 * this machine" when the Agent is not there, marked with its setup state, and installable from its
 * marker when the host offers the install Action.
 */
export function presentMachineAgentSetupRow(row: MachineAgentSetupRow, params: Readonly<{
    backendTargetKey: string;
    installMachineAgent?: (agent: MachineAgent) => void;
    canManageMachine?: boolean;
}>): SessionAgentPickerOptionPresentation {
    const install = params.installMachineAgent;
    return {
        disabled: false,
        ...presentMachineAgentPlacementGroup(row.placement),
        statusMarker: <MachineAgentPickerMarker marker={row.placement.marker} />,
        ...(row.placement.marker === 'download' && row.agent.install.available && install && canPerformMachineAgentAction(row.agent, 'install', params.canManageMachine !== false) ? {
            statusAction: {
                testID: `new-session-engine-install-rail:${params.backendTargetKey}`,
                accessibilityLabel: t('machineAgents.installAgent', { agent: row.agent.title }),
                onPress: () => install(row.agent),
            },
        } : {}),
    };
}

/**
 * Which rail group a row sits in, from the Machine's placement, for every Agent row whether or not it opens setup:
 * Retained absence keeps its place through a re-check. Rows without confirmed placement follow the known groups.
 */
export function presentMachineAgentPlacementGroup(placement: MachineAgentPickerPlacement):
    Pick<SessionAgentPickerOptionPresentation, 'muted' | 'section' | 'placementPending'> {
    switch (placement.group) {
        case 'onMachine':
            return { muted: false };
        case 'pending':
            return { muted: true, placementPending: true, section: { id: MACHINE_AGENT_UNPLACED_SECTION, rank: 3 } };
        case 'unplaced':
            return { muted: true, section: { id: MACHINE_AGENT_UNPLACED_SECTION, rank: 3 } };
        case 'notOnMachine':
            return { muted: true, section: { id: 'notOnMachine', label: t('machineAgents.notOnThisMachineYet'), rank: 1 } };
        case 'cantRun':
            return { muted: true, section: { id: 'cantRun', label: t('machineAgents.cantRunOnThisMachine'), rank: 2 } };
    }
}

/**
 * The rail group of an Agent on the picker's Machine, from the one placement owner, for every picker that groups by
 * Machine. An Agent that runs in Cloud whatever the Machine says is never held or grouped as not here; one that only
 * falls back to Cloud until the Machine answers waits like the others. The chosen Agent is always placed (it shows by
 * name while the others wait), and a picker that has started no read of the Machine (no status) has nothing to wait on.
 */
export function resolveMachineAgentRailGroup(params: Readonly<{
    agent: MachineAgent | null | undefined;
    inventoryStatus: MachineAgentsSnapshot['status'] | undefined;
    selected: boolean;
    cloudPreferred: boolean;
}>): ReturnType<typeof presentMachineAgentPlacementGroup> | null {
    if (params.cloudPreferred) return null;
    const inventory = params.selected || params.inventoryStatus === undefined ? undefined : { status: params.inventoryStatus };
    return presentMachineAgentPlacementGroup(resolveMachineAgentPickerPlacement(params.agent ?? null, null, inventory));
}

/**
 * The same setup presentation for an inline list row (the run launcher's Who list), which has no
 * sections: the placement reads as the row's subtitle and the setup state as its mark.
 */
export function presentMachineAgentSetupListRow(row: MachineAgentSetupRow): Readonly<{ disabled: false; subtitle?: string; titleAccessory: React.ReactNode }> {
    return {
        disabled: false,
        ...(row.placement.group === 'notOnMachine' ? { subtitle: t('machineAgents.notOnThisMachineYet') }
            : row.placement.group === 'cantRun' ? { subtitle: t('machineAgents.cantRunOnThisMachine') } : {}),
        titleAccessory: <MachineAgentPickerMarker marker={row.placement.marker} />,
    };
}
