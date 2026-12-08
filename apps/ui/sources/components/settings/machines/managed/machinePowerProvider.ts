import {
  isManagedOpaquePresetMachineV1,
  type ManagedMachineReadSnapshotV1,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { canPresentManagedMachineControl } from './managedCreationPresentation';
import {
  useManagedEnrolledMachine,
  type ManagedEnrolledMachine,
} from './ManagedMachineSections';
import { useManagedProvisionerPresentation } from './useManagedProvisionerPresentation';

/** The provider a Machine Happier created runs on, and whether its token can start and reboot it for this Account. */
export type MachinePowerProvider = Readonly<{
  name: string;
  canControlPower: boolean;
}>;

type PowerFacts = Pick<
  ManagedMachineReadSnapshotV1,
  'custodianAccountId' | 'creationState' | 'allocation' | 'archivedAt'
>;

/**
 * Read from the Machine's managed record before the Home looks after it: a live, bound record this Account manages can
 * be started and rebooted through its provider. A Machine Happier did not create has no provider and stays watch-only.
 * Once the Home enrolls the Machine, its own answer (`enrolledMachines[].canControlPower`) is the fact instead.
 */
export function resolveMachinePowerProvider(
  input: Readonly<{
    machine: PowerFacts | undefined;
    accountId: string | undefined;
    providerName: string | null | undefined;
  }>,
): MachinePowerProvider | null {
  const { machine, providerName } = input;
  if (!machine || !providerName) return null;
  return {
    name: providerName,
    canControlPower:
      machine.creationState === 'active' &&
      machine.allocation === 'bound' &&
      machine.archivedAt === undefined &&
      canPresentManagedMachineControl(input.accountId, machine, null),
  };
}

/**
 * One Machine's provider through the managed-machine owner. A page that already reads the record (the Machine page)
 * passes it as `managed`, so nothing is read twice; `machineId: null` reads nothing.
 */
export function useMachinePowerProvider(
  serverId: string | null,
  machineId: string | null,
  managed?: ManagedEnrolledMachine | null,
): MachinePowerProvider | null {
  const read = useManagedEnrolledMachine({
    serverId: serverId ?? '',
    enrolledMachineId:
      managed === undefined && serverId !== null && machineId !== null
        ? machineId
        : undefined,
  });
  const enrolled = managed === undefined ? read : managed;
  const machine =
    machineId !== null && enrolled?.machine?.enrolledMachineId === machineId
      ? enrolled.machine
      : undefined;
  const full =
    machine && !isManagedOpaquePresetMachineV1(machine) ? machine : undefined;
  const presentation = useManagedProvisionerPresentation({
    serverId: serverId ?? '',
    controller: machine?.controller,
    provider: full?.launch.provider,
    schemaVersion: full?.launch.schemaVersion,
  });
  return resolveMachinePowerProvider({
    machine: full,
    accountId: enrolled?.inventory.bindings.get(enrolled.serverId)?.accountId,
    providerName: presentation.title,
  });
}
