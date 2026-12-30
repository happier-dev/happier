import type { AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';

import {
  MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1,
  managedMachineResizeRequiresRestartV1,
  readMachineProvisionerResizeCapabilityV1,
  readMachineProvisionerResizeRequirementsV1,
  type MachineProvisionerContributionV1,
  type MachineProvisionerRefusalCodeV1,
  type MachineProvisionerSizeV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';

function readPublicResizeContract(provisioner: MachineProvisionerContributionV1, approved: MachineProvisionerSizeV1) {
  const capabilities = MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1.map(dimension =>
    readMachineProvisionerResizeCapabilityV1(provisioner, dimension));
  const requirements = readMachineProvisionerResizeRequirementsV1(provisioner, approved);
  const requiresRestart: boolean = managedMachineResizeRequiresRestartV1(provisioner, approved);
  return { capabilities, requirements, requiresRestart };
}

type Assert<Condition extends true> = Condition;
type IsEqual<Left, Right> = (
  <T>() => T extends Left ? 1 : 2
) extends (
  <T>() => T extends Right ? 1 : 2
) ? true : false;

// Provider acquire refusals follow AcquireResult, independently of Home admission codes.
type _SdkRefusalCodesMatchProtocol = Assert<
  IsEqual<MachineProvisionerRefusalCodeV1, Extract<AcquireResultV1, { kind: 'rejected' }>['code']>
>;

// A provider may report its own definite pre-effect refusal without extending a shared enum.
type _SdkAcceptsProviderOwnedRefusal = Assert<
  'provider_plan_required' extends MachineProvisionerRefusalCodeV1 ? true : false
>;
