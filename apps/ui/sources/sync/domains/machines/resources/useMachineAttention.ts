import * as React from 'react';

import { createMachineAttentionGroupReader } from '@/components/machines/attention/machineAttentionGroupReader';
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

type AttentionGroupTarget = Readonly<{
    serverId: string;
    accountScope: MachineReachabilityScope | null;
    machineIds: readonly string[];
}>;

/** Named attention for an open surface, with the same source facts as the closed summary. */
export function useMachineAttention(groups: readonly ActiveSelectionMachineGroup[],
    projection: 'named' | 'reasons' = 'named'): MachineAttentionCollection<MachineAttentionEntry> {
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
    const readDemandedInputs = React.useMemo(() => {
        // Language changes recreate the named projection so translated fallback names are refreshed.
        void language;
        const readers = groupTargets.map(group => {
            const read = createMachineAttentionGroupReader(group, projection);
            const readRoster = () => readGroup(group);
            return (nowMs: number, changed: ReadonlySet<Machine> | undefined, replacement?: PresenceInventoryReplacement<Machine>) =>
                read(nowMs, changed, readRoster, replacement);
        });
        return (nowMs: number, changed: ReadonlySet<Machine> | undefined, _previous: unknown, replacement?: PresenceInventoryReplacement<Machine>) =>
            readers.map(read => read(nowMs, changed, replacement));
    }, [groupTargets, language, projection, readGroup]);
    const namedReports = React.useMemo(() => new WeakMap<MachineAttentionReport, MachineAttentionEntry>(), []);
    const readSnapshot = React.useCallback((_nowMs: number, _changed?: ReadonlySet<Machine>,
        groups?: ReturnType<typeof readDemandedInputs>) => {
        const entries: MachineAttentionEntry[] = [];
        const reportingMachineKeys: string[] = [];
        let onlineCount = 0;
        let reportingCount = 0;
        for (const group of groups ?? []) {
            const { rows, names } = group;
            if (projection === 'reasons') {
                onlineCount += group.onlineCount;
                reportingCount += group.reportingCount;
            }
            for (const [machineId, { inputs: [online], report }] of rows) {
                if (projection === 'named' && online) onlineCount++;
                if (!report) continue;
                if (projection === 'named') {
                    reportingCount++;
                    if (report.reporting) reportingMachineKeys.push(report.entry.key);
                }
                const name = names?.get(machineId) ?? machineId;
                let entry = namedReports.get(report);
                if (!entry || entry.name !== name) {
                    entry = { ...report.entry, name };
                    namedReports.set(report, entry);
                }
                entries.push(entry);
            }
        }
        return { entries, reportingCount, onlineCount, reportingMachineKeys };
    }, [namedReports, projection]);
    const targets = React.useMemo(() => groupTargets.map(group => ({ serverId: group.serverId, machineIds: group.machineIds })), [groupTargets]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, undefined, readDemandedInputs, undefined, inventorySelection);
}
