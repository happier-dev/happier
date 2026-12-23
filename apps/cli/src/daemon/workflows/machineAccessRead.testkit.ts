import type { MachineAccessClassV1, MachineAccessGrantsListResponseV1, MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';

/**
 * Home's `machines.access.grants.list` answer to a requester who uses another
 * person's Machine. Retained requester custody is spent only on a Full answer.
 */
export function createMachineAccessReadFixture(input: Readonly<{
  machineId: string;
  custodianAccountId: string;
  /** The requester's role today; another person's Machine is Use unless the case says otherwise. */
  role?: MachineAccessRoleV1;
  effectiveAccessClass?: MachineAccessClassV1;
  ownAccessSources?: MachineAccessGrantsListResponseV1['ownAccessSources'];
}>): MachineAccessGrantsListResponseV1 {
  const role = input.role ?? 'use';
  const custodian = { accountId: input.custodianAccountId, displayName: 'Machine owner' };
  return {
    machineId: input.machineId, custodian,
    access: { custodian, role, resourceMode: 'plain', accessState: 'ready',
      ...(input.effectiveAccessClass ? { effectiveAccessClass: input.effectiveAccessClass } : {}) },
    canManage: role === 'manage', grants: [], ownDirectGrant: false, ownAccessSources: input.ownAccessSources ?? [],
  };
}
