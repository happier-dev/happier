import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/**
 * Why a caller refused its exact Machine RPC target before sending (`machine_target_not_current`).
 * A Session start carries it as the launch error message.
 */
export const MachineTargetNotCurrentReasonV1Schema = lazyZodSchema(() => z.enum([
  'requester_unavailable', 'requester_credentials_mismatch', 'requester_not_current',
  'child_not_derived', 'machine_revoked_or_replaced', 'installation_mismatch',
  'installation_key_unavailable', 'installation_key_invalid', 'root_target_mismatch',
  'archive_child_unavailable', 'archive_origin_mismatch', 'setup_manage_required',
  'private_target_mismatch',
]));
export type MachineTargetNotCurrentReasonV1 = z.infer<typeof MachineTargetNotCurrentReasonV1Schema>;
