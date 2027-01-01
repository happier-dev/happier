import axios from '@/api/client/credentialAxios';
import { projectRelayedHomeAuthorizationFailure, SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { readHomeRefusalCode, readHttpStatus } from '@/api/client/httpStatusError';
import { configuration } from '@/configuration';
import { runTracedExternalActionInnerStage } from '@/daemon/externalActions/externalActionPhase';
import { withAbortTimeout } from '@/diagnostics/httpClient';
import { PERSONAL_SAVED_SECRET_ACTION_IDS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import { projectActionFailureCauseV1, readActionFailureCauseV1, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionHttpErrorSchema, isExternalActionSubmittedUnknownHttpResponse,
  parseExternalActionResponseEnvelopeV1, readExternalActionResponseExecutionV1,
  type ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionResponseV2, type ExternalActionEncryptionBindingV2, type ExternalActionEncryptionMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { readMachineActionAnswerV1 } from '@happier-dev/protocol/actions/executor/readMachineActionAnswerV1';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

const homeActionRefusal = answerReader(ExternalActionHttpErrorSchema);

/** One response owner for original and installed Workflow Action delivery. */
export async function deliverExternalActionRequest(input: Readonly<{
  actionId: string; serverHttpBaseUrl: string; body: unknown; envelope: ExternalActionRequestEnvelope;
  headers: Readonly<Record<string, string>>; material?: ExternalActionEncryptionMaterialV2;
  binding?: ExternalActionEncryptionBindingV2; signal?: AbortSignal; isCurrent(): Promise<boolean>;
  onIssued?: () => void;
  describeOfflineReceiver?: () => Promise<string>;
}>): Promise<ActionExecuteResult> {
  const fail = (errorCode: string, issuerPhase?: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode,
    ...(issuerPhase ? { failureCause: projectActionFailureCauseV1({ code: errorCode }, issuerPhase, { allowUnknownErrorCode: true }) } : {}) });
  const failHttp = (errorCode: string, httpStatus: number): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode,
    failureCause: readActionFailureCauseV1({ phase: 'dispatch.delivery', errorClass: 'HttpStatusError', errorCode, httpStatus }) });
  const presentRefusal = async (failure: ActionExecuteFailure, diagnostic: unknown): Promise<ActionExecuteFailure> => {
    if (failure.errorCode !== 'target_unavailable') return failure;
    const parsed = MachineAvailabilityDiagnosticV1Schema.safeParse(diagnostic);
    if (!parsed.success || parsed.data.reason !== 'machine_offline') return failure;
    const error = await input.describeOfflineReceiver?.();
    return input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      ? { ...failure, errorCode: 'machine_offline', error: error ?? 'machine_offline', effectAttempted: false }
      : error === undefined ? failure : { ...failure, error };
  };
  input.signal?.throwIfAborted();
  if (!await input.isCurrent()) return fail('target_unavailable', 'dispatch.delivery.currentness');
  const finiteSavedSecret = PERSONAL_SAVED_SECRET_ACTION_IDS_V1.some(actionId => actionId === input.actionId);
  let deliverySignal = input.signal;
  try {
    const deliver = (signal?: AbortSignal) => {
      deliverySignal = signal;
      const response = axios.post<unknown>(`${input.serverHttpBaseUrl}${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${input.actionId}`, input.body, {
        headers: input.headers, ...(signal ? { signal } : {}), validateStatus: () => true,
      });
      input.onIssued?.();
      return response;
    };
    // Saved Secret commands consume the existing finite CLI HTTP budget. The whole
    // response is bounded, including a peer that keeps streaming an unfinished body.
    const response = await runTracedExternalActionInnerStage('dispatch.delivery', () => finiteSavedSecret
      ? withAbortTimeout(configuration.sessionControlHttpTimeoutMs, deliver, input.signal)
      : deliver(input.signal));
    // A received operation receipt remains true even when observation retired.
    if (isExternalActionSubmittedUnknownHttpResponse(response.status, response.data)) {
      return failHttp('outcome_unknown', response.status);
    }
    if (response.status < 200 || response.status >= 300) {
      const refusal = homeActionRefusal.safeParse(response.data);
      if (refusal.success && 'requestId' in refusal.data && refusal.data.requestId !== undefined
        && refusal.data.requestId !== input.envelope.requestId) return fail('invalid_action_output');
      if (refusal.success) {
        const failure = projectRelayedHomeAuthorizationFailure(projectExternalActionHttpFailureV1(refusal.data));
        return await presentRefusal(failure, 'diagnostic' in refusal.data ? refusal.data.diagnostic : undefined);
      }
      // Gateway/origin timeouts (504/524) occur after submission, so the remote
      // effect may already be admitted. Preserve the HTTP status in failureCause.
      const errorCode = response.status === 504 || response.status === 524
        ? 'outcome_unknown' : 'project_transport_unavailable';
      return failHttp(errorCode, response.status);
    }
    if (input.envelope.v === 2 && input.material && input.binding) {
      const result = openExternalActionResponseV2({ envelope: response.data,
        binding: input.binding, request: input.envelope, material: input.material });
      return result ? readMachineActionAnswerV1(input.binding.actionId, result, input.envelope.requestId) : fail('invalid_action_output');
    }
    const parsed = parseExternalActionResponseEnvelopeV1(response.data);
    if (!parsed || parsed.actionId !== input.actionId || parsed.requestId !== input.envelope.requestId) {
      return fail('invalid_action_output');
    }
    const result = readExternalActionResponseExecutionV1(parsed);
    return !result.ok && input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      ? await presentRefusal(result, result.details) : readMachineActionAnswerV1(parsed.actionId, result, parsed.requestId);
  } catch (error) {
    if (error instanceof SignedHomeAuthorizationHttpError) return error.failure;
    const httpStatus = readHttpStatus(error);
    if (httpStatus === 431) {
      const refusal = readHomeRefusalCode(error);
      if (refusal) return failHttp(refusal, httpStatus);
    }
    // A dispatched write may have committed even when its response never arrives.
    // Return uncertainty without replaying it or asserting that the write failed.
    return finiteSavedSecret && deliverySignal?.aborted && !input.signal?.aborted
      ? { ...fail('outcome_unknown'), details: { category: 'transport_timeout' } }
      : fail('outcome_unknown');
  }
}
