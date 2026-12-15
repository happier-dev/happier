import type { MachineAccessClassV1, MachineAccessGrantsListResponseV1 } from '@happier-dev/protocol/machines/machineAccessV1';

/**
 * Home's `machines.access.grants.list` answer to a requester who uses another
 * person's Machine. Retained requester custody is spent only on a Full answer.
 */
export function createMachineAccessReadFixture(input: Readonly<{
  machineId: string;
  custodianAccountId: string;
  effectiveAccessClass?: MachineAccessClassV1;
  ownAccessSources?: MachineAccessGrantsListResponseV1['ownAccessSources'];
}>): MachineAccessGrantsListResponseV1 {
  const custodian = { accountId: input.custodianAccountId, displayName: 'Machine owner' };
  return {
    machineId: input.machineId, custodian,
    access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready',
      ...(input.effectiveAccessClass ? { effectiveAccessClass: input.effectiveAccessClass } : {}) },
    canManage: false, grants: [], ownDirectGrant: false, ownAccessSources: input.ownAccessSources ?? [],
  };
}
