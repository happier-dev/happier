import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { resolveManagedAsleepStartBlock } from '@/sync/domains/pending/managedWakeProjection';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ManagedMachineIncludedHoursV1 } from '@/sync/ops/machines/managedMachineReadBasis';

import { readCloudComputerAsleepHours } from './cloudComputerPresentation';
import { useCloudComputerOffer } from './useCloudComputerOffer';

/** A funded computer's current Start offer, read only for the selected machine. */
export function useManagedMachineStartOffer(
    binding: ServerCredentialAccountScopeBinding | null,
    machine: ManagedMachineReadSnapshotV1 | null,
    includedHours: ManagedMachineIncludedHoursV1 | null,
) {
    const funded = machine !== null && includedHours?.kind === 'home' && machine.archivedAt === undefined;
    const existing = funded && machine.allocation === 'bound';
    const read = useCloudComputerOffer(binding, {
        enabled: funded,
        existingManagedId: existing ? machine.id : undefined,
        readAgainOn: funded ? `${machine.observation?.power}:${machine.startRefusal}` : undefined,
    });
    const blockedWake = resolveManagedAsleepStartBlock({
        hours: readCloudComputerAsleepHours(includedHours, read.offer),
        startRefusal: read.offer?.existingStartRefusal,
    });
    return { ...read, blockedWake, canStart: !blockedWake && !(existing && read.readPending) };
}
