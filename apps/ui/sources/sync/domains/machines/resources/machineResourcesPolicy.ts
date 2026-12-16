import { isVersionSupported } from '@/utils/system/versionUtils';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { readMachineResourcesPolicyV1SnapshotFromMetadata, type MachineResourcesPolicyGetResultV1 } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { MachinePublishedResourceSummaryV1Schema } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveMachinePickerPresence } from '@/sync/domains/machines/identity/resolveMachinePickerPresence';
import type { MachineReachabilityScope, resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';

export type MachineResourcesPolicyReadOnlyReason = 'offline' | 'unknown' | 'not_custodian' | 'older_happier' | null;

/** Synced metadata is already opened by the Account-mode-aware sync owner. */
export function selectMachineResourcesPolicySnapshotInputs(machine: Machine | null) {
    const locked = machine?.availability?.kind === 'locked' || (machine?.access !== undefined && machine.access.accessState !== 'ready');
    return [machine?.metadata ?? null, machine?.metadataVersion ?? null, locked] as const;
}

export function readMachineResourcesPolicySnapshot(
    metadata: Machine['metadata'], metadataVersion: Machine['metadataVersion'] | null, locked: boolean,
): MachineResourcesPolicyGetResultV1 {
    if (metadataVersion === null) return { status: 'unavailable' };
    if (locked) return { status: 'locked' };
    return readMachineResourcesPolicyV1SnapshotFromMetadata({ metadata, metadataVersion, hasContentKey: metadata !== null });
}

export function readSyncedMachineResourcesPolicy(machine: Machine | null): MachineResourcesPolicyGetResultV1 {
    return readMachineResourcesPolicySnapshot(...selectMachineResourcesPolicySnapshotInputs(machine));
}

export function selectMachineResourcesPolicyEditInputs(machine: Machine | null, scope: MachineReachabilityScope | null,
    observedReachability?: ReturnType<typeof resolveMachineReachability>) {
    const presence = machine ? resolveMachinePickerPresence(machine, undefined, scope, undefined, observedReachability).status : 'unknown';
    const state: unknown = machine?.daemonState;
    const resources = typeof state === 'object' && state !== null && 'resources' in state ? state.resources : null;
    // Policy writes use their own Action; a first Vitals sample is not a prerequisite.
    const supportsPolicy = MachinePublishedResourceSummaryV1Schema.safeParse(resources).success
        || isVersionSupported(machine?.metadata?.happyCliVersion);
    return [presence, supportsPolicy, canManageMachine(machine)] as const;
}

export function readMachineResourcesPolicyReadOnlyReason(
    ...[presence, supportsResourcesPolicy, canManage]: ReturnType<typeof selectMachineResourcesPolicyEditInputs>
): MachineResourcesPolicyReadOnlyReason {
    if (presence === 'unknown') return 'unknown';
    if (presence !== 'online') return 'offline';
    if (!supportsResourcesPolicy) return 'older_happier';
    if (!canManage) return 'not_custodian';
    return null;
}
