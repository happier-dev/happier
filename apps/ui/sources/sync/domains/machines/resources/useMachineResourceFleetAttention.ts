import * as React from 'react';
import type { MachineResourceAutomaticActionV1, MachineResourceReasonV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { storage } from '@/sync/domains/state/storageStore';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { collectMachineAttention, readMachineAttentionRowInputs, type MachineAttentionFact } from '@/components/machines/attention/collectMachineAttention';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineResourceKey } from './machineRpc';

export type MachineResourceFleetAttention = Readonly<{
    accountScope: ServerAccountScope | null;
    needsYou: readonly MachineResourceKey[];
    look: readonly Readonly<{ machineKey: string; reasonKey: string }>[];
    /** Machines whose published managed services are failing, as their rows show them (TH MB-2). */
    failingServices: readonly string[];
    /** Positive sampler evidence: absence from look alone may instead mean offline or unknown. */
    reportingMachineKeys: readonly string[];
    lastAutomaticAction: Readonly<{ machineKey: MachineResourceKey; action: MachineResourceAutomaticActionV1 }> | null;
    headline: Readonly<{ machineKey: MachineResourceKey; reason: MachineResourceReasonV1 }> | null;
}>;

type FleetAttentionInputs = readonly [ReadonlyMap<string, Readonly<{
    inputs: readonly unknown[];
    entry: MachineAttentionFact | undefined;
    reporting: boolean;
}>>];

export function useMachineResourceFleetAttention(): MachineResourceFleetAttention {
    const { serverId } = useActiveServerSnapshot();
    const activeAccountScope = useActiveServerAccountScope();
    const scope = selectActiveServerAccountScopeForServer(activeAccountScope, serverId);
    const readMachines = React.useCallback(() => {
        const state = storage.getState();
        return resolveServerScopedMachines({ serverId, activeServerId: serverId, get activeMachines() { return Object.values(state.machines); },
            machineListByServerId: state.machineListByServerId, machineListStatusByServerId: state.machineListStatusByServerId }) ?? [];
    }, [serverId]);
    const readDemandedInputs = React.useCallback((nowMs: number, changed: ReadonlySet<Machine> | undefined,
        previous: FleetAttentionInputs | undefined): FleetAttentionInputs => {
        const held = previous?.[0];
        const roster = held && changed ? undefined : readMachines();
        const membershipChanged = !held || (roster !== undefined
            && (held.size !== roster.length || roster.some(machine => !held.has(machine.id))));
        const updates = new Map<string, { machine: Machine; inputs: readonly unknown[] }>();
        for (const machine of roster ?? changed ?? []) {
            const inputs = readMachineAttentionRowInputs(machine, scope, nowMs);
            const before = held?.get(machine.id)?.inputs;
            if (!before || before.length !== inputs.length || inputs.some((value, index) => value !== before[index])) {
                updates.set(machine.id, { machine, inputs });
            }
        }
        if (previous && !membershipChanged && updates.size === 0) return previous;

        const rows = new Map(held);
        if (updates.size > 0) {
            const attention = collectMachineAttention([{ serverId, accountScope: scope, serverName: '', status: 'idle',
                machines: Array.from(updates.values(), update => update.machine) }], nowMs, 'facts');
            const entries = new Map(attention.entries.map(entry => [entry.machineId, entry]));
            const reporting = new Set(attention.reportingMachineKeys);
            for (const [id, { inputs }] of updates) {
                const entry = entries.get(id);
                rows.set(id, { inputs, entry, reporting: entry !== undefined && reporting.has(entry.key) });
            }
        }
        // Replacing an existing map entry keeps its order. Sort once when Machines join or leave.
        if (roster && membershipChanged) return [new Map(roster.map(machine => machine.id)
            .sort((left, right) => left.localeCompare(right)).map(id => [id, rows.get(id)!]))];
        return [rows];
    }, [readMachines, scope, serverId]);
    const readSnapshot = React.useCallback((_nowMs: number, _changed?: ReadonlySet<Machine>, inputs?: FleetAttentionInputs) => {
        const needsYou: MachineResourceKey[] = [];
        const look: { machineKey: string; reasonKey: string }[] = [];
        const failingServices: string[] = [];
        const reportingMachineKeys: string[] = [];
        let lastAutomaticAction: MachineResourceFleetAttention['lastAutomaticAction'] = null;
        let headline: MachineResourceFleetAttention['headline'] = null;
        for (const { entry, reporting } of inputs?.[0].values() ?? []) {
            if (!entry) continue;
            if (reporting) reportingMachineKeys.push(entry.key);
            if ((entry.failingServices ?? 0) > 0) failingServices.push(entry.key);
            const needsAttention = entry.attention.level === 'needs_you';
            const action = entry.lastAutomaticAction;
            if (!needsAttention && entry.attention.reasons.length === 0 && !action) continue;
            const machineKey = { serverId: entry.serverId, machineId: entry.machineId };
            if (needsAttention) needsYou.push(machineKey);
            for (const reason of entry.attention.reasons) {
                if (reason.level === 'look') look.push({ machineKey: entry.key, reasonKey: reason.key });
                if (!headline || (headline.reason.level === 'look' && reason.level === 'needs_you')) headline = { machineKey, reason };
            }
            if (action && (!lastAutomaticAction || action.at > lastAutomaticAction.action.at)) {
                lastAutomaticAction = { machineKey, action };
            }
        }
        return { accountScope: scope, needsYou, look, failingServices, reportingMachineKeys, lastAutomaticAction, headline };
    }, [scope]);
    // Share presence's source-cached snapshot and expiry subscription. React's
    // consistency reads must not sample a new wall time before that source wakes.
    const targets = React.useMemo(() => [{ serverId }], [serverId]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, undefined, readDemandedInputs);
}
