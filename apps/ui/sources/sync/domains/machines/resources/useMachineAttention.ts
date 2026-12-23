import * as React from 'react';

import { createMachineAttentionGroupReader } from '@/components/machines/attention/machineAttentionGroupReader';
import { appendFleetServiceLookSubjects, compareMachineAttentionRanks } from '@/components/machines/summary/machineResourceSentences';
import type { MachineAttentionEntry, MachineAttentionReport } from '@/components/machines/attention/collectMachineAttention';
import type { ActiveSelectionMachineGroup } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import type { MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachinePresenceSnapshot, type PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerScopedMachines, selectMachineInventoryRowsById } from '@/sync/domains/machines/resolveServerScopedMachines';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getStorage } from '@/sync/domains/state/storage';
import { formatMachineDisplayNameParts } from '@/utils/sessions/machineDisplayNames';

const inventorySelection = { fromInventory: (machine: Machine): Machine => machine };
const noKeys: readonly string[] = [];
const noMembers: ReadonlySet<string> = new Set();

function holdMembership(previous: ReadonlySet<string>, keys: readonly string[]): ReadonlySet<string> {
    return previous.size === keys.length && keys.every(key => previous.has(key)) ? previous : new Set(keys);
}

export type MachineGuardActionEntry = Readonly<{ entry: MachineAttentionEntry; home: number; ordinal: number }>;

type MachineAttentionSnapshot = Readonly<{
    onlineCount: number;
    reportingCount: number;
    guardEntries: readonly MachineGuardActionEntry[];
    lookKeys: readonly string[];
    rankedKeys: readonly string[];
    lookMembership: ReadonlySet<string>;
    rankedMembership: ReadonlySet<string>;
    entriesByKey: ReadonlyMap<string, MachineAttentionEntry>;
    firstReportingMachineKey: string | null;
    firstUrgent: Readonly<{ serverId: string; machineId: string }> | null;
}>;

type AttentionGroupTarget = Readonly<{
    serverId: string;
    accountScope: MachineReachabilityScope | null;
    machineIds: readonly string[];
}>;

/** Named attention for an open surface, with the same source facts as the closed summary. */
export function useMachineAttention(groups: readonly ActiveSelectionMachineGroup[],
    projection: 'named' | 'reasons' = 'named'): MachineAttentionSnapshot {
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
    const readOrder = React.useMemo(() => {
        type Group = ReturnType<typeof readDemandedInputs>[number];
        let previous: readonly Group[] = [];
        let rankedKeys = noKeys;
        let lookKeys = noKeys;
        let rankedMembership = noMembers;
        let lookMembership = noMembers;
        let firstReportingMachineKey: string | null = null;
        const hold = (before: readonly string[], after: readonly string[]) =>
            before.length === after.length && before.every((key, index) => key === after[index]) ? before : after;
        return (groups: readonly Group[]) => {
            const same = (field: 'ranks' | 'serviceKeys' | 'reportingKeys' | 'rosterOrder') => groups.length === previous.length
                && groups.every((group, index) => group[field] === previous[index]![field]);
            const sameOrder = same('rosterOrder');
            const sameRanks = sameOrder && same('ranks');
            const sameServices = sameOrder && same('serviceKeys');
            const sameReporting = sameOrder && same('reportingKeys');
            previous = groups;
            if (!sameRanks) {
                // Equal names and ages keep their order in the roster, including across Homes.
                const ranked = groups.flatMap((group, home) => Array.from(group.ranks, ([key, rank]) => ({
                    key, rank, home, at: group.rosterOrder.get(key) ?? 0,
                })));
                ranked.sort((left, right) => compareMachineAttentionRanks(left.rank, right.rank) || left.home - right.home || left.at - right.at);
                const next = hold(rankedKeys, ranked.map(entry => entry.key));
                if (next !== rankedKeys) rankedMembership = holdMembership(rankedMembership, next);
                rankedKeys = next;
            }
            if (named && (!sameRanks || !sameServices)) {
                const services = groups.flatMap(group => [...group.serviceKeys].sort((left, right) =>
                    group.rosterOrder.get(left)! - group.rosterOrder.get(right)!));
                const next = hold(lookKeys, appendFleetServiceLookSubjects(rankedKeys, services));
                if (next !== lookKeys) lookMembership = holdMembership(lookMembership, next);
                lookKeys = next;
            }
            if (named && !sameReporting) {
                firstReportingMachineKey = null;
                const reportingHome = groups.find(group => group.reportingKeys.size > 0);
                if (reportingHome) {
                    let firstOrdinal = Infinity;
                    for (const key of reportingHome.reportingKeys) {
                        const ordinal = reportingHome.rosterOrder.get(key)!;
                        if (ordinal >= firstOrdinal) continue;
                        firstOrdinal = ordinal;
                        firstReportingMachineKey = key;
                    }
                }
            }
            return { rankedKeys, lookKeys, rankedMembership, lookMembership, firstReportingMachineKey };
        };
    }, [named]);
    const readSnapshot = React.useCallback((_nowMs: number, _changed?: ReadonlySet<Machine>,
        groups: ReturnType<typeof readDemandedInputs> = []): MachineAttentionSnapshot => {
        let onlineCount = 0;
        let reportingCount = 0;
        const guardEntries: MachineGuardActionEntry[] = [];
        const entriesByKey = new Map<string, MachineAttentionEntry>();
        let firstUrgent: MachineAttentionEntry | null = null;
        for (const [home, group] of groups.entries()) {
            onlineCount += group.onlineCount;
            reportingCount += group.reportingCount;
            let firstUrgentInHome: MachineAttentionEntry | null = null;
            let firstUrgentOrdinal = Infinity;
            for (const [machineId, { report }] of group.rows) {
                if (!report) continue;
                const titleParts = group.names?.get(machineId);
                let entry = namedReports.get(report);
                if (!entry || entry.titleParts?.name !== titleParts?.name || entry.titleParts?.hint !== titleParts?.hint) {
                    entry = { ...report.entry, titleParts, name: titleParts ? formatMachineDisplayNameParts(titleParts) : machineId };
                    namedReports.set(report, entry);
                }
                entriesByKey.set(entry.key, entry);
                if (!named) continue;
                const ordinal = group.rosterOrder.get(entry.key)!;
                if (!firstUrgent && entry.attention.level === 'needs_you' && ordinal < firstUrgentOrdinal) {
                    firstUrgentInHome = entry;
                    firstUrgentOrdinal = ordinal;
                }
                if (entry.lastAutomaticAction) {
                    guardEntries.push({ entry, home, ordinal });
                }
            }
            firstUrgent ??= firstUrgentInHome;
        }
        return { ...readOrder(groups), reportingCount, onlineCount, entriesByKey, guardEntries, firstUrgent };
    }, [named, namedReports, readOrder]);
    const targets = React.useMemo(() => groupTargets.map(group => ({ serverId: group.serverId, machineIds: group.machineIds })), [groupTargets]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, undefined, readDemandedInputs, undefined, inventorySelection);
}
