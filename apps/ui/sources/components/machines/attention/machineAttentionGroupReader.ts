import { collectMachineAttention, readMachineAttentionRowInputs, type MachineAttentionReport } from './collectMachineAttention';
import type { ActiveSelectionMachineGroup } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { hasFleetFailingServices, readMachineAttentionRank, type MachineAttentionRank } from '@/components/machines/summary/machineResourceSentences';
import { formatMachineDisplayNameParts, hasSameMachineDisplayNameSource, resolveMachineDisplayNameParts } from '@/utils/sessions/machineDisplayNames';

type MachineAttentionRow = Readonly<{
    inputs: ReturnType<typeof readMachineAttentionRowInputs>;
    report: MachineAttentionReport | undefined;
}>;

type MachineAttentionGroup = Pick<ActiveSelectionMachineGroup, 'serverId' | 'accountScope'>;

export function createMachineAttentionGroupReader(group: MachineAttentionGroup, presentation: 'unnamed' | 'named' | 'reasons' = 'unnamed') {
    const named = presentation !== 'unnamed';
    let rows = new Map<string, MachineAttentionRow>();
    const projectedRows = named ? new Map<string, MachineAttentionRow>() : undefined;
    let serviceKeys = new Set<string>();
    let reportingKeys: ReadonlySet<string> = new Set();
    let rosterOrder = new Map<string, number>();
    let onlineCount = 0;
    let reportingCount = 0;
    let machinesById = new Map<string, Machine>();
    let names: ReturnType<typeof resolveMachineDisplayNameParts> | undefined;
    let ranks = new Map<string, MachineAttentionRank>();
    const displayName = (id: string) => {
        const parts = names?.get(id);
        return parts ? formatMachineDisplayNameParts(parts) : id;
    };
    let snapshot = { rows: projectedRows ?? rows, names, onlineCount, reportingCount, ranks, serviceKeys, reportingKeys, rosterOrder };
    return (nowMs: number, changed: ReadonlySet<Machine> | undefined, readRoster: () => readonly Machine[],
        replacement?: PresenceInventoryReplacement<Machine>) => {
        let nextRanks = ranks;
        let nextServiceKeys = serviceKeys;
        let nextReportingKeys: Set<string> | undefined;
        function recordRank(key: string, rank: MachineAttentionRank | null) {
            const previous = nextRanks.get(key);
            if (rank === null ? previous === undefined
                : previous?.priority === rank.priority && previous.since === rank.since && previous.name === rank.name) return;
            if (nextRanks === ranks) nextRanks = new Map(ranks);
            if (rank === null) nextRanks.delete(key);
            else nextRanks.set(key, rank);
        }
        function recordProjection(id: string, previous: MachineAttentionRow | undefined, row: MachineAttentionRow | undefined) {
            if (!projectedRows) return;
            onlineCount += Number(row?.inputs[0] ?? false) - Number(previous?.inputs[0] ?? false);
            reportingCount += Number(Boolean(row?.report?.reporting)) - Number(Boolean(previous?.report?.reporting));
            const entry = row?.report?.entry;
            const key = entry?.key ?? previous?.report?.entry.key;
            if (key === undefined) return;
            const rank = entry ? readMachineAttentionRank({ name: displayName(id), attention: entry.attention }) : null;
            recordRank(key, rank);
            const hasServices = presentation === 'named' && entry !== undefined && hasFleetFailingServices(entry);
            if (hasServices !== nextServiceKeys.has(key)) {
                if (nextServiceKeys === serviceKeys) nextServiceKeys = new Set(serviceKeys);
                if (hasServices) nextServiceKeys.add(key);
                else nextServiceKeys.delete(key);
            }
            if (presentation === 'named' && Boolean(row?.report?.reporting) !== (nextReportingKeys ?? reportingKeys).has(key)) {
                nextReportingKeys ??= new Set(reportingKeys);
                if (row?.report?.reporting) nextReportingKeys.add(key);
                else nextReportingKeys.delete(key);
            }
            if (row && (rank || hasServices || (presentation === 'named'
                && (entry?.lastAutomaticAction || entry?.attention.level === 'needs_you')))) projectedRows.set(id, row);
            else projectedRows.delete(id);
        }
        const replaced = replacement && areServerProfileIdentifiersEquivalent(replacement.serverId, group.serverId)
            ? replacement.previousByRow : undefined;
        const updates: Array<{ machine: Machine; inputs: MachineAttentionRow['inputs'] }> = [];
        const roster = changed ? undefined : readRoster();
        let membershipChanged = roster !== undefined && machinesById.size !== roster.length;
        let namesChanged = false;
        let orderChanged = membershipChanged;
        const nextOrder = presentation === 'named' && roster ? new Map<string, number>() : undefined;
        const nextMachines = roster ? new Map<string, Machine>() : undefined;
        for (const machine of roster ?? changed ?? []) {
            const previous = machinesById.get(machine.id);
            if (nextMachines) {
                nextMachines.set(machine.id, machine);
                if (nextOrder) {
                    const ordinal = nextOrder.size;
                    const key = JSON.stringify([group.serverId, machine.id]);
                    nextOrder.set(key, ordinal);
                    if (rosterOrder.get(key) !== ordinal) orderChanged = true;
                }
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
            if (nextOrder && orderChanged) rosterOrder = nextOrder;
        }
        if (named && (membershipChanged || namesChanged || !names)) {
            names = resolveMachineDisplayNameParts(roster ?? [...machinesById.values()]);
            for (const [id, row] of projectedRows ?? []) {
                const key = row.report!.entry.key;
                const rank = nextRanks.get(key);
                if (!rank) continue;
                const name = displayName(id);
                if (rank.name !== name) recordRank(key, { ...rank, name });
            }
        }
        if (updates.length) {
            const reports = collectMachineAttention(group.serverId, updates.flatMap(({ machine, inputs: [online] }) => online ? [machine] : []));
            for (const { machine, inputs } of updates) {
                const row = { inputs, report: reports.get(machine.id) };
                recordProjection(machine.id, rows.get(machine.id), row);
                rows.set(machine.id, row);
            }
        }
        if (membershipChanged) {
            if (projectedRows) {
                for (const [id, row] of rows) if (!machinesById.has(id)) recordProjection(id, row, undefined);
            }
            const ids = [...machinesById.keys()];
            if (!named) ids.sort((left, right) => left.localeCompare(right));
            rows = new Map(ids.map(id => [id, rows.get(id)!]));
        }
        // The presence source consumes these maps synchronously and holds the materialized value.
        if (updates.length || membershipChanged || names !== snapshot.names || rosterOrder !== snapshot.rosterOrder) {
            ranks = nextRanks;
            serviceKeys = nextServiceKeys;
            reportingKeys = nextReportingKeys ?? reportingKeys;
            snapshot = { rows: projectedRows ?? rows, names, onlineCount, reportingCount, ranks, serviceKeys, reportingKeys, rosterOrder };
        }
        return snapshot;
    };
}
