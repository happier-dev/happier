import type { MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';

/** Shared parent: services and isolated members traverse it. What is private inside protects itself by its own mode:
 * a Home installed on the same computer creates this folder listable (0755), and it is kept as it is. */
export const machineStateRootStep = {
    id: 'machine-state-root', kind: 'directory', path: '/var/lib/happier',
    owner: 'root', group: 'root', mode: 0o711, preserveExistingOwnership: true,
} as const satisfies Extract<MachineRecipeStepV1, { kind: 'directory' }>;
