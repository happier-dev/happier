import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineInstallationBindingV2Schema, MachineInstallationStoredBindingSchema } from '../machines/identity/machineInstallationBindingV1.js';
import { MachineAccessClassV1Schema } from '../machines/machineAccessV1.js';
import { MachineInstallationPublicKeySchema, MachineInstallationXWingKeySignatureV1Schema, MachineInstallationXWingPublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { ResourceCurrentAccountRecipientV1Schema } from '../teams/resourceGrantAccessV1.js';
import { z } from '../zodRuntimePolicy.js';
import { ExternalActionTargetIdV1Schema } from './externalActionTargetV1.js';

export const ExternalActionInstallationRecipientV1Schema = lazyZodSchema(() => z.strictObject({
  installationId: ExternalActionTargetIdV1Schema,
  installationPublicKey: MachineInstallationPublicKeySchema,
  installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
  installationXWingKeySignature: z.optional(MachineInstallationXWingKeySignatureV1Schema),
  /** The installation's own class, not the requester's: only a Full one may lack the signed binding. */
  accessClass: z.optional(MachineAccessClassV1Schema),
  /** Signed binding of these keys, or a cold computer's from the arm that enrolled it; the sealer verifies it before sealing. */
  installationBinding: z.optional(z.union([MachineInstallationStoredBindingSchema, MachineInstallationBindingV2Schema])),
  custodianRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema),
}));
