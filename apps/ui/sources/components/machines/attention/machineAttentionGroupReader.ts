import { collectMachineAttention, readMachineAttentionRowInputs, type MachineAttentionReport } from './collectMachineAttention';
import type { ActiveSelectionMachineGroup } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { hasSameMachineDisplayNameSource, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';

type MachineAttentionRow = Readonly<{
    inputs: ReturnType<typeof readMachineAttentionRowInputs>;
    report: MachineAttentionReport | undefined;
}>;

type MachineAttentionGroup = Pick<ActiveSelectionMachineGroup, 'serverId' | 'accountScope'>;

export function createMachineAttentionGroupReader(group: MachineAttentionGroup, named = false) {
    let rows = new Map<string, MachineAttentionRow>();
    let machinesById = new Map<string, Machine>();
    let names: ReadonlyMap<string, string> | undefined;
    let snapshot = { rows, names };
    return (nowMs: number, changed: ReadonlySet<Machine> | undefined, readRoster: () => readonly Machine[],
        replacement?: PresenceInventoryReplacement<Machine>) => {
        const replaced = replacement && areServerProfileIdentifiersEquivalent(replacement.serverId, group.serverId)
            ? replacement.previousByRow : undefined;
        const updates: Array<{ machine: Machine; inputs: MachineAttentionRow['inputs'] }> = [];
        const roster = changed ? undefined : readRoster();
        let membershipChanged = roster !== undefined && machinesById.size !== roster.length;
        let namesChanged = false;
        const nextMachines = roster ? new Map<string, Machine>() : undefined;
        for (const machine of roster ?? changed ?? []) {
            const previous = machinesById.get(machine.id);
            if (nextMachines) {
                nextMachines.set(machine.id, machine);
                if (!previous) membershipChanged = true;
                else if (named && previous !== machine && !hasSameMachineDisplayNameSource(previous, machine)) namesChanged = true;
            }
            // Presence supplies raw rows. Identical ids on other Homes have their own activity.
            if (changed && previous !== machine) {
                if (!previous || replaced?.get(machine) !== previous) continue;
                machinesById.set(machine.id, machine);
                if (named && !hasSameMachineDisplayNameSource(previous, machine)) namesChanged = true;
            }
            const inputs = readMachineAttentionRowInputs(machine, group.accountScope, nowMs);
            const before = rows.get(machine.id)?.inputs;
            if (!before || before.length !== inputs.length || inputs.some((value, index) => value !== before[index])) {
                updates.push({ machine, inputs });
            }
        }
        if (roster && nextMachines) {
            machinesById = nextMachines;
        }
        if (named && (membershipChanged || namesChanged || !names)) {
            names = resolveMachineDisplayNames(roster ?? [...machinesById.values()]);
        }
        if (updates.length || membershipChanged) {
            const nextRows = new Map(rows);
            if (updates.length) {
                const reports = collectMachineAttention(group.serverId, updates.flatMap(({ machine, inputs: [online] }) => online ? [machine] : []));
                for (const { machine, inputs } of updates) nextRows.set(machine.id, { inputs, report: reports.get(machine.id) });
            }
            if (membershipChanged) {
                const ids = [...machinesById.keys()];
                if (!named) ids.sort((left, right) => left.localeCompare(right));
                rows = new Map(ids.map(id => [id, nextRows.get(id)!]));
            } else rows = nextRows;
        }
        if (rows !== snapshot.rows || names !== snapshot.names) snapshot = { rows, names };
        return snapshot;
    };
}
