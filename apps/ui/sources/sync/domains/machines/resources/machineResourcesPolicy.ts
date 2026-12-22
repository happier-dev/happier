import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { readMachineResourcesPolicyV1SnapshotFromMetadata, type MachineResourcesPolicyGetResultV1 } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { MachinePublishedResourceSummaryV1Schema } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveMachinePickerPresence } from '@/sync/domains/machines/identity/resolveMachinePickerPresence';
import type { MachineReachabilityScope, resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';

export type MachineResourcesPolicyReadOnlyReason = 'offline' | 'unknown' | 'not_custodian' | 'older_happier' | null;

const FIRST_MACHINE_RESOURCES_POLICY_CLI_VERSION = '0.3.0-alpha.1';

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

export function createMachineResourcesPolicyReadOnlySelector() {
    let previousVersion: string | undefined;
    let previousResources: unknown;
    let supportsPolicy = false;
    return (machine: Machine | null, scope: MachineReachabilityScope | null,
        observedReachability?: ReturnType<typeof resolveMachineReachability>): MachineResourcesPolicyReadOnlyReason => {
        const presence = machine ? resolveMachinePickerPresence(machine, undefined, scope, undefined, observedReachability).status : 'unknown';
        if (presence === 'unknown') return 'unknown';
        if (presence !== 'online') return 'offline';

        const version = machine?.metadata?.happyCliVersion;
        const state: unknown = machine?.daemonState;
        const resources = typeof state === 'object' && state !== null && 'resources' in state ? state.resources : undefined;
        // A heartbeat can replace the Machine row while leaving both support facts unchanged.
        if (version !== previousVersion || resources !== previousResources) {
            // A supported daemon exposes the policy Action before it publishes its first Vitals sample.
            supportsPolicy = (compareSemVer(version ?? '', FIRST_MACHINE_RESOURCES_POLICY_CLI_VERSION) ?? -1) >= 0
                || (resources !== undefined && MachinePublishedResourceSummaryV1Schema.safeParse(resources).success);
            previousVersion = version;
            previousResources = resources;
        }
        if (!supportsPolicy) return 'older_happier';
        return canManageMachine(machine) ? null : 'not_custodian';
    };
}
