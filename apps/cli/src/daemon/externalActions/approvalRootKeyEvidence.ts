import { randomBytes } from 'node:crypto';

import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
  openExternalActionRequestV2, projectExternalActionEncryptionBindingV2, sealExternalActionApprovalKeyEvidenceV2,
} from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

type Authorization = NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;
type Request = NonNullable<ActionExecutorContext['originalActionEnvelope']>;
type EncryptionMaterial = Parameters<typeof sealExternalActionApprovalKeyEvidenceV2>[0]['material'];

export function projectApprovalRootKeyEvidence(binding: Authorization['binding']) {
  return { requestEnvelopeDigest: binding.requestEnvelopeDigest };
}

export function sealApprovalRootKeyEvidence(args: Readonly<{
  authorization: Authorization;
  envelope: Extract<Request, { v: 2 }>;
  material: EncryptionMaterial;
  input: JsonValue;
}>) {
  return sealExternalActionApprovalKeyEvidenceV2({
    binding: projectExternalActionEncryptionBindingV2(args.authorization.binding),
    material: args.material,
    writePolicy: { requestCiphertext: args.envelope.payload.c },
    evidence: args.input,
    randomBytes,
  });
}

/** The daemon ingress can reuse its successful open. Local Session ingress opens only when a child asks. */
export function prepareNestedApprovalKeyEvidence(
  authorization: Authorization,
  envelope: Request,
  material: EncryptionMaterial,
  alreadyOpened: boolean,
): NonNullable<ActionExecutorContext['prepareNestedApprovalKeyEvidence']> {
  return root => {
    const { binding } = authorization;
    if (root.token !== authorization.token || envelope.v !== 2 || envelope.invocationKeys || envelope.managedCreationCodec) return undefined;
    if (!alreadyOpened && (!isExternalActionAuthorizationBoundToEnvelope(binding, {
      actionId: binding.actionId, machineId: binding.machineId, envelope,
    }) || !openExternalActionRequestV2({ envelope, material, binding: projectExternalActionEncryptionBindingV2(binding),
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 }))) return undefined;
    return sealApprovalRootKeyEvidence({ authorization, envelope, material, input: projectApprovalRootKeyEvidence(binding) });
  };
}
