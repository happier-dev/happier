import { prepareExternalActionResponseEnvelopeV1, type ParsedExternalActionDaemonDispatchResult } from '@happier-dev/protocol/actions/externalActionApi';
import { MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC } from '@happier-dev/protocol/machines/machineAccessV1';
import type { ExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions';
import type { ExecuteExternalActionResult } from './executeExternalAction';

type ExternalActionShutdownRefusal = Extract<ParsedExternalActionDaemonDispatchResult, { machineAvailabilityDiagnostic: unknown }>;

export function externalActionShutdownRefusal(requestId?: string): ExternalActionShutdownRefusal {
  return {
    kind: 'invalid_request',
    errorCode: 'target_unavailable',
    ...(requestId === undefined ? {} : { requestId }),
    machineAvailabilityDiagnostic: MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC,
  };
}

export function preparedResponse(response: ExternalActionResponseEnvelopeV1): ExecuteExternalActionResult {
  const prepared = prepareExternalActionResponseEnvelopeV1(response);
  return { kind: 'response', response: prepared.response, prepared };
}

/** Only the daemon before its executor handoff may establish this refusal fact. */
export function beforeEffectResponse(response: ExternalActionResponseEnvelopeV1): ExternalActionResponseEnvelopeV1 {
  return response.execution.ok ? response : {
    ...response, execution: { ...response.execution, effectAttempted: false },
  };
}
