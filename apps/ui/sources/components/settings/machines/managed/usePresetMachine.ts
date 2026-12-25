import * as React from 'react';

import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

import { describeManagedCreation, isManagedMachineListArchived } from './managedCreationPresentation';
import { useManagedMachineInventory } from './useManagedMachineInventory';

const NO_HOMES: readonly string[] = [];
const sameReachability = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) =>
    left.length === right.length && left.every((summary, index) => summary.reachability === right[index]?.reachability);

/** What a saved cloud computer has to work with: a computer made from it, one still being made, or none. */
export type PresetMachine =
    | Readonly<{ kind: 'machine'; machineId: string; awake: boolean }>
    | Readonly<{ kind: 'making'; line: string; failed: boolean }>
    | Readonly<{ kind: 'none' }>;

/** The preset's own computer, an awake one first. Null without a preset, and until its Home has listed what it made. */
export function usePresetMachine(serverId: string | null, presetId: string | null): PresetMachine | null {
    const homes = React.useMemo(() => presetId !== null && serverId ? [serverId] : NO_HOMES, [presetId, serverId]);
    const { entries, machinesByServerId } = useManagedMachineInventory(homes);
    const inventory = presetId !== null && serverId ? machinesByServerId[serverId] : undefined;
    const rows = React.useMemo(() => inventory?.filter(row => row.preset?.id === presetId && row.desired !== 'delete'
        && !isManagedMachineListArchived(row)) ?? [], [inventory, presetId]);
    const machineIds = React.useMemo(() => rows.flatMap(row => row.enrolledMachineId ? [row.enrolledMachineId] : []), [rows]);
    const presence = useMachinePresenceSummaries(serverId, machineIds, undefined, sameReachability);
    if (presetId === null) return null;
    const awake = presence.findIndex(summary => summary.reachability === 'reachable');
    const machineId = machineIds[Math.max(awake, 0)];
    if (machineId !== undefined) return { kind: 'machine', machineId, awake: awake !== -1 };
    if (rows[0]) {
        const { line, tone } = describeManagedCreation(rows[0]);
        return { kind: 'making', line, failed: tone === 'warning' || tone === 'danger' };
    }
    return Object.values(entries)[0]?.status === 'ready' ? { kind: 'none' } : null;
}
