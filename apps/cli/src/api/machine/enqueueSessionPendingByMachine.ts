import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { rejectUnavailableSessionInputV1, SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1, type SessionInputEnqueueResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2, SessionPendingExecutionRunEnqueueByMachineRequestV2Schema, SessionPendingExecutionRunEnqueueByMachineResponseV2Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingMachineAdmissionRequestV1Schema, SessionPendingEnqueueByMachineResponseV1Schema, type SessionPendingMachineAdmissionRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import type { SessionPendingExecutionRunEnqueueByMachineRequestV2 } from '@happier-dev/protocol';
import type { Socket } from 'socket.io-client';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';

import { readAcceptedWorkflowRunId } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { emitSocketWithAck, SocketAckAbortError, SocketAckError } from '@/session/transport/shared/socketAck';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';

import type { DaemonToServerEvents, ServerToDaemonEvents } from './socketTypes';

const sessionPendingExecutionRunEnqueueByMachineAnswer = answerReader(SessionPendingExecutionRunEnqueueByMachineResponseV2Schema);
const sessionPendingEnqueueByMachineAnswer = answerReader(SessionPendingEnqueueByMachineResponseV1Schema);

export type MachinePendingEnqueueRequest =
  | SessionPendingMachineAdmissionRequestV1
  | SessionPendingExecutionRunEnqueueByMachineRequestV2;

export type MachinePendingEnqueueOptions = Readonly<{
  signal?: AbortSignal;
  timeoutMs?: number;
  callerInputAuthorization?: ExternalActionExecutionAuthorizationV1;
}>;

export type MachinePendingEnqueueTransport = (
  request: MachinePendingEnqueueRequest,
  options?: MachinePendingEnqueueOptions,
) => Promise<SessionInputEnqueueResultV1>;

/**
 * Hands one Session input to the Home over the socket of the Machine that admits it,
 * signed by that Machine's installation. The daemon and a restricted Runner share it.
 */
export async function enqueueSessionPendingByMachineOnSocket(input: Readonly<{
  socket: Socket<ServerToDaemonEvents, DaemonToServerEvents> | null;
  machineId: string;
  readInstallation: () => Readonly<{ installationId: string; privateKey: string | Uint8Array }> | null;
  request: MachinePendingEnqueueRequest;
  options?: MachinePendingEnqueueOptions;
}>): Promise<SessionInputEnqueueResultV1> {
  const { socket, request, options } = input;
  if (options?.signal?.aborted) {
    return { status: 'rejected', code: 'session_input_cancelled' };
  }
  if (!socket) {
    return rejectUnavailableSessionInputV1('session.message.machine_admission_socket');
  }
  const parsed = request.v === 2
    ? SessionPendingExecutionRunEnqueueByMachineRequestV2Schema.parse(request)
    : SessionPendingMachineAdmissionRequestV1Schema.parse(request);
  const checksStartedWorkReturn = 'operation' in parsed;
  if (checksStartedWorkReturn && options?.callerInputAuthorization) {
    return { status: 'rejected', code: 'session_input_untrusted_assertion' };
  }
  // Caller-authored network proof is never the producer's signing input.
  const { externalAction: _incomingProof, ...unsignedPayload } = checksStartedWorkReturn
    ? { ...parsed, externalAction: undefined }
    : parsed;
  const event = unsignedPayload.v === 2
    ? SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2
    : SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1;
  const authorization = options?.callerInputAuthorization;
  const installation = authorization ? input.readInstallation() : null;
  if (authorization && (!installation || authorization.binding.machineId !== input.machineId)) {
    // Two local causes share the published code; the phase names which one refused.
    return { status: 'rejected', code: 'session_input_unauthorized', failureCause: projectActionFailureCauseV1(undefined,
      installation ? 'session.message.machine_admission_root_machine' : 'session.message.machine_admission_installation') };
  }
  const target = { kind: 'session' as const, sessionId: unsignedPayload.sessionId };
  const workflowRunId = authorization && readAcceptedWorkflowRunId(authorization);
  const externalAction = authorization && installation ? {
    v: 1 as const,
    authorization,
    effectActionId: 'session.message.send',
    target,
    installationId: installation.installationId,
    ...(workflowRunId === undefined ? {} : { workflowRunId }),
    machineSignature: signExternalActionMachineRpcRequestV1({
      authorizationToken: authorization.token, effectActionId: 'session.message.send',
      requesterAccountContext: authorization.requesterAccountContext,
      target, installationId: installation.installationId, event, method: event,
      requestId: authorization.binding.requestId, params: unsignedPayload,
      privateKey: installation.privateKey,
    }, signCliMachineInstallationMessage),
  } : undefined;
  const payload = { ...unsignedPayload, ...(externalAction ? { externalAction } : {}) };
  const timeoutMs = options?.timeoutMs ?? resolveSessionMessageAdmissionTimeoutMs();
  try {
    // Keep the Socket.IO event and payload correlated for each protocol
    // version. Passing their unions through the generic ACK helper loses
    // that relationship and makes the real typed Machine socket invalid.
    const raw = payload.v === 2
      ? await emitSocketWithAck({
        socket,
        event: SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2,
        payload,
        timeoutMs,
        ...(options?.signal ? { signal: options.signal } : {}),
      })
      : await emitSocketWithAck({
        socket,
        event: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
        payload,
        timeoutMs,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    const parsed = payload.v === 2
      ? sessionPendingExecutionRunEnqueueByMachineAnswer.safeParse(raw)
      : sessionPendingEnqueueByMachineAnswer.safeParse(raw);
    return parsed.success
      ? parsed.data.result
      : {
        status: 'outcomeUnknown',
        localId: request.localId,
        code: 'machine_admission_response_invalid',
      };
  } catch (error) {
    if (error instanceof SocketAckError && error.code === 'socket_not_connected') {
      return rejectUnavailableSessionInputV1(SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1, error);
    }
    const code = error instanceof SocketAckAbortError
      ? 'machine_admission_cancelled_after_emit'
      : error instanceof SocketAckError && error.code === 'socket_ack_timeout'
        ? 'machine_socket_ack_timeout'
        : 'machine_socket_disconnected';
    return { status: 'outcomeUnknown', localId: request.localId, code };
  }
}
