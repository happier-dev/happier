import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import type { openExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ExternalActionPreOpenFailureCode } from '@happier-dev/protocol/actions/externalActionHttpError';
import type { DeploymentChildDerivationRefusal } from '@/api/externalActionExecutionAuthorization';

export type StrictOpenPhase = Parameters<
  NonNullable<Parameters<typeof openExternalActionRequestV2>[0]['onFailure']>
>[0]['phase'];

/**
 * The one closed vocabulary for why the receiving daemon refused an envelope it could not
 * admit. Each name is the private phase the refusal already logs; none carries input,
 * keys, digests or paths. A typed code owned by another owner (requester settings, Home
 * refusals) is passed through by the caller and never mapped here.
 */
export type ExternalActionEnvelopeRefusalReasonV1 =
  | 'authorization_required'
  | 'authorization_schema'
  | 'authorization_signing_key'
  | 'authorization_principal'
  | 'authorization_home'
  | 'authorization_receiving_installation'
  | 'authorization_verifier'
  | 'authorization_machine'
  | 'authorization_installation'
  | 'authorization_action'
  | 'authorization_account_mode'
  | 'authorization_envelope_digest'
  | 'authorization_request_id'
  | 'authorization_target'
  | 'requester_operation_read_mismatch'
  | 'managed_controller_codec_unopenable'
  | 'managed_creation_codec_unopenable'
  | 'requester_prepare_unavailable'
  | 'requester_prepare_refused'
  | 'reviewed_input_unavailable'
  | `reviewed_input_${DeploymentChildDerivationRefusal}`
  | 'encryption_principal_missing'
  | 'encryption_receiver_mismatch'
  | `strict_open_${StrictOpenPhase}`
  | 'strict_open_refused'
  | 'response_seal_material_unusable'
  | 'token_content_access_unavailable'
  | 'protected_operands_unsupported'
  | 'host_resource_watch_unsupported'
  | 'opened_input_admission_mismatch';

export type ExternalActionEnvelopeRefusalV1 = Readonly<{
  kind: 'invalid_request';
  errorCode: Extract<
    ExternalActionPreOpenFailureCode,
    'invalid_encrypted_envelope' | 'invalid_envelope'
  >;
  requestId?: string;
  failureCause: ActionFailureCauseV1;
}>;

/** A request that cannot be admitted: the public code stays, the closed reason travels beside it. */
export function refuseExternalActionEnvelope(
  envelope: Readonly<{ v: 1 | 2; requestId?: string | undefined }>,
  reason: ExternalActionEnvelopeRefusalReasonV1,
): ExternalActionEnvelopeRefusalV1 {
  const errorCode =
    envelope.v === 2 ? 'invalid_encrypted_envelope' : 'invalid_envelope';
  return {
    kind: 'invalid_request',
    errorCode,
    ...(envelope.requestId === undefined
      ? {}
      : { requestId: envelope.requestId }),
    failureCause: readActionFailureCauseV1({
      phase: 'external_action.envelope_admission',
      errorClass: 'Error',
      errorCode,
      httpStatus: null,
      nativeErrorReason: reason,
    }),
  };
}
