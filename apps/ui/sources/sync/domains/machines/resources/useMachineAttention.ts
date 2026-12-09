import * as React from 'react';

import { createMachineAttentionGroupReader } from '@/components/machines/attention/machineAttentionGroupReader';
import { compareMachineAttentionRanks, type MachineAttentionRank } from '@/components/machines/summary/machineResourceSentences';
import type { MachineAttentionCollection, MachineAttentionEntry, MachineAttentionReport } from '@/components/machines/attention/collectMachineAttention';
import type { ActiveSelectionMachineGroup } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import type { MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachinePresenceSnapshot, type PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerScopedMachines, selectMachineInventoryRowsById } from '@/sync/domains/machines/resolveServerScopedMachines';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getStorage } from '@/sync/domains/state/storage';

const inventorySelection = { fromInventory: (machine: Machine): Machine => machine };
const noEntriesByKey: ReadonlyMap<string, MachineAttentionEntry> = new Map();

type MachineAttentionSnapshot = MachineAttentionCollection<MachineAttentionEntry> & Readonly<{
    rankedKeys: readonly string[];
    entriesByKey: ReadonlyMap<string, MachineAttentionEntry>;
}>;

type AttentionGroupTarget = Readonly<{
    serverId: string;
    accountScope: MachineReachabilityScope | null;
    machineIds: readonly string[];
}>;

/** Named attention for an open surface, with the same source facts as the closed summary. */
export function useMachineAttention(groups: readonly ActiveSelectionMachineGroup[],
    projection: 'named' | 'reasons' | 'ordered-reasons' = 'named'): MachineAttentionSnapshot {
    const named = projection === 'named';
    const language = usePreferredLanguage();
    const store = getStorage();
    // Membership and scope configure the subscription; new full-row/container
    // identities do not replace this source's mounted snapshot lifetime.
    const targetKey = React.useMemo(() => JSON.stringify(groups.map(group => ({ serverId: group.serverId,
        accountScope: group.accountScope ? { serverId: group.accountScope.serverId, accountId: group.accountScope.accountId } : null,
        machineIds: group.machines.map(machine => machine.id),
    }))), [groups]);
    const groupTargets = React.useMemo(() => JSON.parse(targetKey) as AttentionGroupTarget[], [targetKey]);
    const readGroup = React.useCallback((group: AttentionGroupTarget) => {
        const state = store.getState();
        const machines = resolveServerScopedMachines({ serverId: group.serverId, activeServerId: getActiveServerSnapshot().serverId,
            get activeMachines() { return Object.values(state.machines); },
            machineListByServerId: state.machineListByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId,
        }, captureServerProfileScopeResolver());
        return selectMachineInventoryRowsById(machines, group.machineIds).filter(machine => machine !== null);
    }, [store]);
    const readMachines = React.useCallback(() => groupTargets.flatMap(readGroup), [groupTargets, readGroup]);
    const groupScopesKey = React.useMemo(() => JSON.stringify(groupTargets.map(({ serverId, accountScope }) =>
        ({ serverId, accountScope }))), [groupTargets]);
    const readers = React.useMemo(() => {
        // Membership rebuilds the subscription, while unchanged subjects keep their reports.
        // Language changes recreate the reader so translated fallback names are refreshed.
        void language;
        const scopes: Pick<AttentionGroupTarget, 'serverId' | 'accountScope'>[] = JSON.parse(groupScopesKey);
        return scopes.map(group => createMachineAttentionGroupReader(group, named ? 'named' : 'reasons'));
    }, [groupScopesKey, language, named]);
    const readDemandedInputs = React.useMemo(() => {
        const readGroups = groupTargets.map((group, index) => {
            const readRoster = () => readGroup(group);
            const read = readers[index]!;
            return (nowMs: number, changed: ReadonlySet<Machine> | undefined, replacement?: PresenceInventoryReplacement<Machine>) =>
                read(nowMs, changed, readRoster, replacement);
        });
        return (nowMs: number, changed: ReadonlySet<Machine> | undefined, _previous: unknown, replacement?: PresenceInventoryReplacement<Machine>) =>
            readGroups.map(read => read(nowMs, changed, replacement));
    }, [groupTargets, readGroup, readers]);
    const namedReports = React.useMemo(() => new WeakMap<MachineAttentionReport, MachineAttentionEntry>(), []);
    const readRankedKeys = React.useMemo(() => {
        let previousRanks: readonly ReadonlyMap<string, MachineAttentionRank>[] = [];
        let keys: readonly string[] = [];
        return (groups: ReturnType<typeof readDemandedInputs>) => {
            if (groups.length === previousRanks.length && groups.every((group, index) => group.ranks === previousRanks[index])) return keys;
            previousRanks = groups.map(group => group.ranks);
            const next = previousRanks.flatMap(rank => [...rank]).sort(([, left], [, right]) => compareMachineAttentionRanks(left, right))
                .map(([key]) => key);
            if (next.length !== keys.length || next.some((key, index) => key !== keys[index])) keys = next;
            return keys;
        };
    }, [readDemandedInputs]);
    const readSnapshot = React.useCallback((_nowMs: number, _changed?: ReadonlySet<Machine>,
        groups: ReturnType<typeof readDemandedInputs> = []): MachineAttentionSnapshot => {
        const entries: MachineAttentionEntry[] = [];
        const reportingMachineKeys: string[] = [];
        let onlineCount = 0;
        let reportingCount = 0;
        const entriesByKey = named ? null : new Map<string, MachineAttentionEntry>();
        for (const group of groups) {
            const { rows, names } = group;
            if (!named) {
                onlineCount += group.onlineCount;
                reportingCount += group.reportingCount;
            }
            for (const [machineId, { inputs: [online], report }] of rows) {
                if (named && online) onlineCount++;
                if (!report) continue;
                if (named) {
                    reportingCount++;
                    if (report.reporting) reportingMachineKeys.push(report.entry.key);
                }
                const name = names?.get(machineId) ?? machineId;
                let entry = namedReports.get(report);
                if (!entry || entry.name !== name) {
                    entry = { ...report.entry, name };
                    namedReports.set(report, entry);
                }
                if (entriesByKey) entriesByKey.set(entry.key, entry);
                else entries.push(entry);
            }
        }
        const rankedKeys = readRankedKeys(named ? [] : groups);
        if (projection === 'ordered-reasons' && entriesByKey) {
            for (const key of rankedKeys) entries.push(entriesByKey.get(key)!);
        }
        return { entries, reportingCount, onlineCount, reportingMachineKeys, rankedKeys, entriesByKey: entriesByKey ?? noEntriesByKey };
    }, [named, namedReports, projection, readRankedKeys]);
    const targets = React.useMemo(() => groupTargets.map(group => ({ serverId: group.serverId, machineIds: group.machineIds })), [groupTargets]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, undefined, readDemandedInputs, undefined, inventorySelection);
}
