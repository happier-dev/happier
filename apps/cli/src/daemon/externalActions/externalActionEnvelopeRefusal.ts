import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { EXTERNAL_ACTION_ENVELOPE_ADMISSION_PHASE_V1, readActionFailureCauseV1,
  type ExternalActionEnvelopeRefusalReasonV1 as ProtocolEnvelopeRefusalReason,
  type ExternalActionStrictOpenPhaseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import type { ExternalActionPreOpenFailureCode } from '@happier-dev/protocol/actions/externalActionHttpError';
import type { DeploymentChildDerivationRefusal } from '@/api/externalActionExecutionAuthorization';

export type StrictOpenPhase = ExternalActionStrictOpenPhaseV1;
export type ExternalActionEnvelopeRefusalReasonV1 = ProtocolEnvelopeRefusalReason<DeploymentChildDerivationRefusal>;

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
      phase: EXTERNAL_ACTION_ENVELOPE_ADMISSION_PHASE_V1,
      errorClass: 'Error',
      errorCode,
      httpStatus: null,
      nativeErrorReason: reason,
    }),
  };
}
