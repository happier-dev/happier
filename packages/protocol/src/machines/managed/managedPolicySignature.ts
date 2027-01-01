import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '../../actions/externalActionApi.js';
import { z } from '../../zodRuntimePolicy.js';
import type { MachineInstallationProofPayloadV1 } from '../identity/installationIdentity.js';
import { signMachineInstallationProof } from '../identity/installationProof.js';
import { signMachineInstallationMessage } from '../identity/installationSignature.js';
import { ManagedControllerCurrentnessV1Schema } from './actionsV1.js';
import { ManagedControllerV1Schema, type ManagedControllerV1 } from './managedMachineV1.js';
import {
  managedPolicyDigestV1, ManagedPolicyProofPurposeV1Schema, managedPolicyPurposeDigestV1,
  type ManagedPolicyAdmissionInputV1, type ManagedPolicyProofPurposeV1, type ManagedPolicyProofV1,
} from './managedPolicyV1.js';
import { ManagedNativeOperationReferenceV1Schema, ManagedResourceV1Schema, type ManagedNativeOperationReferenceV1, type ManagedResourceV1 } from './providerFactsV1.js';

export function createManagedPolicyCensusProofV1(input: Readonly<{ homeId: string; controller: ManagedControllerV1; custodianAccountId: string; privateKey: string | Uint8Array }>,
  signMessage = signMachineInstallationMessage) {
  return signMachineInstallationProof({ payload: { version: 1, machineId: input.controller.machineId, installationId: input.controller.installationId,
    accountId: input.custodianAccountId, managedPolicyCensus: { homeId: input.homeId } }, privateKey: input.privateKey }, signMessage);
}

export function createManagedPolicyProofV1(input: Readonly<{
  correlation: Omit<ManagedPolicyAdmissionInputV1, 'purpose'>; purpose: ManagedPolicyProofPurposeV1;
  custodianAccountId: string; path: string; body: unknown; privateKey: string | Uint8Array;
  actionOrigin?: ExternalActionExecutionAuthorizationV1;
}> & (Readonly<{ resource: ManagedResourceV1; nativeOperation?: never }>
  | Readonly<{ resource?: never; nativeOperation: ManagedNativeOperationReferenceV1 }>
  | Readonly<{ resource?: never; nativeOperation?: never }>), signMessage = signMachineInstallationMessage): ManagedPolicyProofV1 {
  const purpose = ManagedPolicyProofPurposeV1Schema.parse(input.purpose);
  const correlation = z.extend(ManagedControllerCurrentnessV1Schema, { controller: ManagedControllerV1Schema }).parse(input.correlation);
  const actionOrigin = input.actionOrigin === undefined ? undefined : ExternalActionExecutionAuthorizationV1Schema.parse(input.actionOrigin);
  const nativeTarget = input.resource !== undefined ? ManagedResourceV1Schema.parse(input.resource)
    : input.nativeOperation !== undefined ? ManagedNativeOperationReferenceV1Schema.parse(input.nativeOperation) : null;
  if (input.nativeOperation !== undefined && purpose.kind !== 'creation-cleanup' && purpose.kind !== 'target-power-observation') {
    throw new Error('This managed policy proof requires a bound native resource or a sealed preset.');
  }
  const payload: MachineInstallationProofPayloadV1 = { version: 1,
    machineId: correlation.controller.machineId, installationId: correlation.controller.installationId,
    accountId: input.custodianAccountId, managedPolicy: {
      ...correlation, purpose: purpose.kind, resourceDigest: managedPolicyDigestV1('resource', nativeTarget),
      purposeDigest: managedPolicyPurposeDigestV1(purpose, actionOrigin), method: 'POST', path: input.path,
      bodyDigest: managedPolicyDigestV1('body', input.body),
    },
  };
  return { payload, purpose, ...(actionOrigin ? { actionOrigin } : {}), proof: signMachineInstallationProof({ payload, privateKey: input.privateKey }, signMessage) };
}
