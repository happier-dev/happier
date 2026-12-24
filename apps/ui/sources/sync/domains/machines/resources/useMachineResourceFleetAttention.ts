import * as React from 'react';
import type { MachineResourceAttentionV1, MachineResourceAutomaticActionV1, MachineResourceReasonV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { storage } from '@/sync/domains/state/storageStore';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { useMachinePresenceSnapshot, type PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { selectHeadlineReason } from '@/components/machines/summary/machineResourceSentences';
import { createMachineAttentionGroupReader } from '@/components/machines/attention/machineAttentionGroupReader';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineResourceKey } from './machineRpc';

const inventorySelection = { fromInventory: (machine: Machine): Machine => machine };

export type MachineResourceFleetAttention = Readonly<{
    accountScope: ServerAccountScope | null;
    needsYou: readonly MachineResourceKey[];
    look: readonly Readonly<{ machineKey: string; reasonKey: string; target: MachineResourceKey; reason: MachineResourceReasonV1 }>[];
    /** Machines whose published managed services are failing, as their rows show them (TH MB-2). */
    failingServices: readonly string[];
    /** Positive sampler evidence: absence from look alone may instead mean offline or unknown. */
    reportingMachineKeys: readonly string[];
    lastAutomaticAction: Readonly<{ machineKey: MachineResourceKey; action: MachineResourceAutomaticActionV1 }> | null;
    headline: Readonly<{ machineKey: MachineResourceKey; reason: MachineResourceReasonV1 }> | null;
}>;

export function useMachineResourceFleetAttention(): MachineResourceFleetAttention {
    const { serverId } = useActiveServerSnapshot();
    const activeAccountScope = useActiveServerAccountScope();
    const scope = selectActiveServerAccountScopeForServer(activeAccountScope, serverId);
    const readMachines = React.useCallback(() => {
        const state = storage.getState();
        return resolveServerScopedMachines({ serverId, activeServerId: serverId, get activeMachines() { return Object.values(state.machines); },
            machineListByServerId: state.machineListByServerId, machineListStatusByServerId: state.machineListStatusByServerId }) ?? [];
    }, [serverId]);
    const readDemandedInputs = React.useMemo(() => {
        const read = createMachineAttentionGroupReader({ serverId, accountScope: scope });
        return (nowMs: number, changed: ReadonlySet<Machine> | undefined, _previous: unknown, replacement?: PresenceInventoryReplacement<Machine>) =>
            [read(nowMs, changed, readMachines, replacement)] as const;
    }, [readMachines, scope, serverId]);
    const readSnapshot = React.useCallback((_nowMs: number, _changed?: ReadonlySet<Machine>, inputs?: ReturnType<typeof readDemandedInputs>) => {
        const needsYou: MachineResourceKey[] = [];
        const look: MachineResourceFleetAttention['look'][number][] = [];
        const failingServices: string[] = [];
        const reportingMachineKeys: string[] = [];
        let lastAutomaticAction: MachineResourceFleetAttention['lastAutomaticAction'] = null;
        let headline: MachineResourceFleetAttention['headline'] = null;
        let headlineAttention: MachineResourceAttentionV1 | undefined;
        for (const { report } of inputs?.[0].rows.values() ?? []) {
            if (!report) continue;
            const { entry, reporting } = report;
            if (reporting) reportingMachineKeys.push(entry.key);
            if ((entry.failingServices ?? 0) > 0) failingServices.push(entry.key);
            const needsAttention = entry.attention.level === 'needs_you';
            const action = entry.lastAutomaticAction;
            if (!needsAttention && entry.attention.reasons.length === 0 && !action) continue;
            const machineKey = { serverId: entry.serverId, machineId: entry.machineId };
            if (needsAttention) needsYou.push(machineKey);
            for (const reason of entry.attention.reasons) {
                if (reason.level === 'look') look.push({ machineKey: entry.key, reasonKey: reason.key, target: machineKey, reason });
                if (!headline || (headline.reason.level === 'look' && reason.level === 'needs_you')) {
                    headline = { machineKey, reason };
                    headlineAttention = entry.attention;
                }
            }
            if (action && (!lastAutomaticAction || action.at > lastAutomaticAction.action.at)) {
                lastAutomaticAction = { machineKey, action };
            }
        }
        if (headline && headlineAttention) headline = { ...headline, reason: selectHeadlineReason(headlineAttention) ?? headline.reason };
        return { accountScope: scope, needsYou, look, failingServices, reportingMachineKeys, lastAutomaticAction, headline };
    }, [scope]);
    // Share presence's source-cached snapshot and expiry subscription. React's
    // consistency reads must not sample a new wall time before that source wakes.
    const targets = React.useMemo(() => [{ serverId }], [serverId]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, undefined, readDemandedInputs, undefined, inventorySelection);
}
