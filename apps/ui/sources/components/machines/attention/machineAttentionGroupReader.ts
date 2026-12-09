import { collectMachineAttention, readMachineAttentionRowInputs, type MachineAttentionReport } from './collectMachineAttention';
import type { ActiveSelectionMachineGroup } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { readMachineAttentionRank, type MachineAttentionRank } from '@/components/machines/summary/machineResourceSentences';
import { hasSameMachineDisplayNameSource, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';

type MachineAttentionRow = Readonly<{
    inputs: ReturnType<typeof readMachineAttentionRowInputs>;
    report: MachineAttentionReport | undefined;
}>;

type MachineAttentionGroup = Pick<ActiveSelectionMachineGroup, 'serverId' | 'accountScope'>;

export function createMachineAttentionGroupReader(group: MachineAttentionGroup, presentation: 'unnamed' | 'named' | 'reasons' = 'unnamed') {
    const named = presentation !== 'unnamed';
    let rows = new Map<string, MachineAttentionRow>();
    const reasons = presentation === 'reasons' ? new Map<string, MachineAttentionRow>() : undefined;
    let onlineCount = 0;
    let reportingCount = 0;
    let machinesById = new Map<string, Machine>();
    let names: ReadonlyMap<string, string> | undefined;
    let ranks = new Map<string, MachineAttentionRank>();
    let snapshot = { rows: reasons ?? rows, names, onlineCount, reportingCount, ranks };
    return (nowMs: number, changed: ReadonlySet<Machine> | undefined, readRoster: () => readonly Machine[],
        replacement?: PresenceInventoryReplacement<Machine>) => {
        let nextRanks = ranks;
        function recordRank(key: string, rank: MachineAttentionRank | null) {
            const previous = nextRanks.get(key);
            if (rank === null ? previous === undefined
                : previous?.priority === rank.priority && previous.since === rank.since && previous.name === rank.name) return;
            if (nextRanks === ranks) nextRanks = new Map(ranks);
            if (rank === null) nextRanks.delete(key);
            else nextRanks.set(key, rank);
        }
        function recordReason(id: string, previous: MachineAttentionRow | undefined, row: MachineAttentionRow | undefined) {
            if (!reasons) return;
            onlineCount += Number(row?.inputs[0] ?? false) - Number(previous?.inputs[0] ?? false);
            reportingCount += Number(Boolean(row?.report)) - Number(Boolean(previous?.report));
            const entry = row?.report?.entry;
            const key = entry?.key ?? previous?.report?.entry.key;
            if (key === undefined) return;
            const rank = entry ? readMachineAttentionRank({ name: names?.get(id) ?? id, attention: entry.attention }) : null;
            recordRank(key, rank);
            if (rank && row) reasons.set(id, row);
            else reasons.delete(id);
        }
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
            for (const [id, row] of reasons ?? []) {
                const key = row.report!.entry.key;
                const rank = nextRanks.get(key)!;
                const name = names.get(id) ?? id;
                if (rank.name !== name) recordRank(key, { ...rank, name });
            }
        }
        if (updates.length) {
            const reports = collectMachineAttention(group.serverId, updates.flatMap(({ machine, inputs: [online] }) => online ? [machine] : []));
            for (const { machine, inputs } of updates) {
                const row = { inputs, report: reports.get(machine.id) };
                recordReason(machine.id, rows.get(machine.id), row);
                rows.set(machine.id, row);
            }
        }
        if (membershipChanged) {
            if (reasons) {
                for (const [id, row] of rows) if (!machinesById.has(id)) recordReason(id, row, undefined);
            }
            const ids = [...machinesById.keys()];
            if (!named) ids.sort((left, right) => left.localeCompare(right));
            rows = new Map(ids.map(id => [id, rows.get(id)!]));
        }
        // The presence source consumes these maps synchronously and holds the materialized value.
        if (updates.length || membershipChanged || names !== snapshot.names) {
            ranks = nextRanks;
            snapshot = { rows: reasons ?? rows, names, onlineCount, reportingCount, ranks };
        }
        return snapshot;
    };
}
