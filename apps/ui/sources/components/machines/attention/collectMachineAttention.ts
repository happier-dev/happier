import type { MachineResourceAutomaticActionV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';

import { readMachinePublishedResources, type MachineAttentionSubject } from '@/components/machines/summary/machineResourceSentences';
import type { ActiveSelectionMachineGroup } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import { isMachineDisplayHydrating, type getMachineDisplayNameParts } from '@/utils/sessions/machineDisplayNames';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { isMachineReachable } from '@/sync/domains/machines/reachability/machineReachability';
import { isMachineVisibleForLaunchSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import type { Machine } from '@/sync/domains/state/storageTypes';

/** One machine of the open surface with what it publishes: its attention and the guard's last act. */
export type MachineAttentionFact = Readonly<{
    key: string;
    serverId: string;
    machineId: string;
    online: boolean;
    lastAutomaticAction: MachineResourceAutomaticActionV1 | null;
    attention: MachineAttentionSubject['attention'];
    /** Managed services the machine publishes as failing, as its row shows them. */
    failingServices?: number;
    /** Its platform, so its row draws the same kind glyph as the table, sidebar and picker. */
    platform?: string | null;
}>;
export type MachineAttentionEntry = MachineAttentionFact & MachineAttentionSubject & Readonly<{
    titleParts?: ReturnType<typeof getMachineDisplayNameParts>;
}>;
export type MachineAttentionReport = Readonly<{ entry: MachineAttentionFact; reporting: boolean }>;

/** The published managed-services failing count the machine row shows; 0 when it reports none. */
function readMachineFailingServices(daemonState: unknown): number {
    const failing = inputObject(inputObject(daemonState)?.managedServices)?.failing;
    return typeof failing === 'number' ? failing : 0;
}

function canPublishAttention(machine: Machine): boolean {
    // An unreadable name joins when its Machine metadata finishes hydrating.
    return isMachineVisibleForLaunchSelection(machine) && machine.availability?.kind !== 'locked'
        && (!machine.access || machine.access.accessState === 'ready') && !isMachineDisplayHydrating(machine);
}

function inputObject(value: unknown): Readonly<Record<string, unknown>> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/** The machine publishes one latest action for everybody, so on a borrowed one it can be about another person. */
function showsLastAutomaticAction(machine: Machine): boolean {
    return !machine.access || canManageMachine(machine);
}

export function readMachineAttentionRowInputs(
    machine: Machine, scope: ActiveSelectionMachineGroup['accountScope'], nowMs: number,
): readonly [online: boolean, ...facts: unknown[]] {
    const online = canPublishAttention(machine) && isMachineReachable(scope, machine, nowMs);
    const inputs: [boolean, ...unknown[]] = [online];
    if (!online) return inputs;
    inputs.push(machine.metadata?.platform);
    // Machine content admission owns the published schema. This selects
    // its known fields; it does not re-validate or walk the whole blob.
    const daemon = inputObject(machine.daemonState);
    const resources = inputObject(daemon?.resources);
    const vitals = inputObject(resources?.vitals);
    const attention = inputObject(resources?.attention);
    inputs.push(resources !== null, resources?.v, vitals?.state, attention?.level);
    const reasons = Array.isArray(attention?.reasons) ? attention.reasons : [];
    inputs.push(reasons.length);
    for (const value of reasons) {
        const reason = inputObject(value);
        inputs.push(reason?.key, reason?.level, reason?.since, reason?.metric, reason?.nextStep, reason?.kind,
            reason?.pressure, reason?.swapping, reason?.volumeId, reason?.volumeLabel,
            reason?.limit, reason?.used, reason?.max);
    }
    // The row's Work cell shows this count; the fleet sentence reads the same fact (TH D-H).
    inputs.push(inputObject(daemon?.managedServices)?.failing);
    const action = showsLastAutomaticAction(machine) ? inputObject(resources?.lastAutomaticAction) : null;
    const facts = inputObject(action?.facts);
    inputs.push(action !== null, action?.at, action?.kind, action?.entryId, action?.undoable,
        facts?.rule, facts?.freedBytes, facts?.inTrashBytes, facts?.count);
    return inputs;
}

/** Project admitted online rows once, for both named and unnamed fleet summaries. */
export function collectMachineAttention(serverId: string, machines: readonly Machine[]) {
    const reports = new Map<string, MachineAttentionReport>();
    for (const machine of machines) {
        const published = readMachinePublishedResources(machine.daemonState);
        const failingServices = readMachineFailingServices(machine.daemonState);
        if (!published && failingServices <= 0) continue;
        reports.set(machine.id, {
            entry: {
                key: JSON.stringify([serverId, machine.id]),
                serverId,
                machineId: machine.id,
                online: true,
                attention: published?.attention ?? { level: 'calm', reasons: [] },
                failingServices,
                platform: machine.metadata?.platform ?? null,
                lastAutomaticAction: showsLastAutomaticAction(machine) ? published?.lastAutomaticAction ?? null : null,
            },
            reporting: published?.vitals.state === 'reporting',
        });
    }
    return reports;
}
