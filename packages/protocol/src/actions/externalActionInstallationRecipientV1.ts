import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineInstallationBindingV2Schema, MachineInstallationKeySelfBindingV1Schema, MachineInstallationStoredBindingSchema } from '../machines/identity/machineInstallationBindingV1.js';
import { MachineAccessClassV1Schema } from '../machines/machineAccessV1.js';
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationXWingPublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { ResourceCurrentAccountRecipientV1Schema } from '../teams/resourceGrantAccessV1.js';
import { z } from '../zodRuntimePolicy.js';
import { ExternalActionTargetIdV1Schema } from './externalActionTargetV1.js';

/**
 * Opt-in `Accept` media offer for `execution-authorization` requesting
 * `installationKeySelfBindingV1` on `installationRecipient` for an own computer.
 * Older clients parse `ExternalActionInstallationRecipientV1Schema` as a strict
 * object and refuse unknown fields, so Homes project `installationKeySelfBindingV1`
 * only when the caller offers this media type and owns the computer.
 */
export const EXTERNAL_ACTION_OWN_INSTALLATION_SELF_BINDING_ACCEPT_V1 =
  'application/json;happier-own-installation-self-binding=1';

export const ExternalActionInstallationRecipientV1Schema = lazyZodSchema(() => z.strictObject({
  installationId: ExternalActionTargetIdV1Schema,
  installationMlDsa65PublicKey: MachineInstallationMlDsa65PublicKeySchema,
  installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
  /** The installation's own class, not the requester's: only a Full one may lack the signed binding. */
  accessClass: z.optional(MachineAccessClassV1Schema),
  /** Signed binding of these keys, or a cold computer's from the arm that enrolled it; the sealer verifies it before sealing. */
  installationBinding: z.optional(z.union([MachineInstallationStoredBindingSchema, MachineInstallationBindingV2Schema])),
  /** Account-content-root sealed proof of this own installation's keys; present only when opted in via Accept and the requester owns the computer. */
  installationKeySelfBindingV1: z.optional(MachineInstallationKeySelfBindingV1Schema),
  custodianRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema),
}));
