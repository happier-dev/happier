import { randomBytes } from 'node:crypto';

import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
  openExternalActionRequestV2, projectExternalActionEncryptionBindingV2, sealExternalActionApprovalKeyEvidenceV2,
} from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentVersionSaveInputV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { projectInstalledAccountEncryption } from './installedAccountEncryption';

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

export function readPreparedSaveKeyEvidence(binding: Authorization['binding'], input: unknown) {
  if (binding.actionId !== DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 || !('authentication' in binding)
    || (binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal')
    || !binding.sessionActionOrigin || binding.accountEncryptionMode !== 'e2ee'
    || binding.accountId !== binding.custodianAccountId) return undefined;
  const saved = DeploymentVersionSaveInputV1Schema.safeParse(input);
  if (!saved.success || !saved.data.content || saved.data.environmentId !== binding.environmentId) return undefined;
  return { requestEnvelopeDigest: binding.requestEnvelopeDigest, environmentId: saved.data.environmentId, content: saved.data.content };
}

/** Exchange the admitted draft transport for Account-key evidence of the exact reviewed reference. */
export function prepareDeploymentSaveApprovalKeyEvidence(
  authorization: Authorization,
  envelope: NonNullable<ActionExecutorContext['originalActionEnvelope']>,
  credentials: Parameters<typeof projectInstalledAccountEncryption>[0],
): NonNullable<ActionExecutorContext['prepareDeploymentSaveApprovalKeyEvidence']> {
  return preparedInput => {
    const { binding } = authorization;
    const input = readPreparedSaveKeyEvidence(binding, preparedInput);
    if (!input || envelope.v !== 2 || envelope.invocationKeys || envelope.managedCreationCodec || authorization.invocationTransportKey
      || !isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: binding.actionId, machineId: binding.machineId, envelope })) {
      return undefined;
    }
    const encryption = projectInstalledAccountEncryption(credentials);
    if (!encryption?.accountContentEncryption) return undefined;
    const transport = { binding: projectExternalActionEncryptionBindingV2(binding), material: encryption.material,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const opened = openExternalActionRequestV2({ ...transport, envelope });
    if (!opened || !DeploymentVersionSaveInputV1Schema.safeParse(opened.input).data?.draft) return undefined;
    return sealApprovalRootKeyEvidence({ authorization, envelope, material: encryption.material, input });
  };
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
