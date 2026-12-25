import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '../connect/connectedServiceUxDiagnostics.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SHARED_CONNECTION_REFUSAL_CODES_V1 } from './sharedConnectionRefusalV1.js';

export const ProviderBrokerAdmissionFailureCodeV1Schema = lazyZodSchema(() => z.enum([
  CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired,
  'invalid_request',
  'resource_forbidden',
  'team_seat_required',
  'access_removed',
  'disabled',
  'resource_unavailable',
  'share_again_required',
  'share_record_unavailable',
  ...SHARED_CONNECTION_REFUSAL_CODES_V1,
  'resource_changed',
  'model_not_allowed',
  'session_not_active',
  'operation_not_current',
  'execution_run_not_found',
  'execution_run_terminal',
  'execution_run_authority_unavailable',
  'broker_unavailable',
  'update_required',
  'team_credential_usage_limit',
  'token_limit_unavailable',
  'cost_limit_unavailable',
  'duplicate_request',
]));

export type ProviderBrokerAdmissionFailureCodeV1 = z.infer<typeof ProviderBrokerAdmissionFailureCodeV1Schema>;
