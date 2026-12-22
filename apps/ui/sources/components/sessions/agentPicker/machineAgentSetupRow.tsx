import * as React from 'react';

import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { MachineAgentPickerMarker } from '@/components/machines/agents/MachineAgentPickerMarker';
import { canPerformMachineAgentAction, resolveMachineAgentPickerPlacement, type MachineAgentPickerPlacement } from '@/components/machines/agents/machineAgentPresentation';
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
 * a retained "not installed" row keeps its group through a re-check instead of rejoining the top group. A pending row
 * waits unnamed after the groups (see `MachineAgentPickerPlacement`).
 */
export function presentMachineAgentPlacementGroup(placement: MachineAgentPickerPlacement):
    Pick<SessionAgentPickerOptionPresentation, 'muted' | 'section' | 'placementPending'> {
    switch (placement.group) {
        case 'onMachine':
            return { muted: false };
        case 'pending':
            return { muted: false, placementPending: true };
        case 'notOnMachine':
            return { muted: true, section: { id: 'notOnMachine', label: t('machineAgents.notOnThisMachineYet'), rank: 1 } };
        case 'cantRun':
            return { muted: true, section: { id: 'cantRun', label: t('machineAgents.cantRunOnThisMachine'), rank: 2 } };
    }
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
