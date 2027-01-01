import { lazyZodSchema } from '../../../../lazyZodSchema.js';
import { z } from '../../../../zodRuntimePolicy.js';

export const PeerMachineRpcDirectFallbackReasonCodeV1Schema = lazyZodSchema(() => z.enum([
  'invalid_request',
  'server_required',
  'policy_denied',
  'grant_missing',
  'grant_invalid',
  'grant_expired',
  'grant_not_yet_valid',
  'grant_revoked',
  'grant_scope_mismatch',
  'grant_bad_signature',
  'grant_unknown_key',
  'endpoint_mismatch',
  'topology_unavailable',
  'method_unclassified',
  'method_not_allowed_by_grant',
  'nonce_invalid',
  'nonce_binding_mismatch',
  'nonce_bad_signature',
  'direct_call_limit_exceeded',
  'handler_unavailable',
]));

export type PeerMachineRpcDirectFallbackReasonCodeV1 = z.infer<typeof PeerMachineRpcDirectFallbackReasonCodeV1Schema>;
