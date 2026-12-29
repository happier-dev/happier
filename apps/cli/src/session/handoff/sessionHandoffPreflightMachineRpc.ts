import { SessionHandoffCapabilityV3Schema, SessionHandoffExistingStateCheckResponseV3Schema,
  type SessionHandoffExistingStateCheckRequestV3 } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema, SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { SessionHandoffWorkspaceCaptureRequestV3 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRpcCallError, isRpcError, isRpcMachineAdmissionUnavailable, isRpcMethodNotAvailableError, isRpcMethodNotFoundError, readMachineRpcFailureReply } from '@happier-dev/protocol/rpcErrors';

import { readExternalActionHandoffControllerV1, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { prepareExternalActionHandoffPreflightAuthorization, type ExternalActionHandoffAuthorizationRefusalReason,
  type ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { sessionControlUnavailable } from '@/session/shared/sessionControlFailure';
import { prepareSessionHandoffRequesterBootstrap } from './prepareSessionHandoffRequesterBootstrap';

type Failure = Readonly<{ ok: false; errorCode: string; error: string }>;
type MachineCall = typeof callMachineRpc;

type PreflightMachineRpcInput = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  context?: RpcActionExecutorContext;
  signal?: AbortSignal;
  /** Receives the Home-issued preflight that authorizes this call, before the call is sent. */
  onAuthorized?: (authorization: ExternalActionExecutionAuthorizationV1) => void;
}> & (Readonly<{
  method: typeof RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET | typeof RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3;
  request: SessionHandoffExistingStateCheckRequestV3;
}> | Readonly<{
  /** Pre-start TARGET workspace capture; the TARGET decides whether it applies. */
  method: typeof RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3;
  request: SessionHandoffWorkspaceCaptureRequestV3;
}>);

const updateRequired = (): Failure => ({ ok: false, errorCode: 'handoff_existing_state_update_required',
  error: 'Existing session state requires a newer daemon. Turn session data transfer on.' });

/** Read-only handoff transport shared by tracked and direct source admission. */
export function createSessionHandoffPreflightMachineRpc(deps: Readonly<{
  callMachine?: MachineCall;
  authorization?: Readonly<{
    serverHttpBaseUrl: string;
    readSourceInstallation(): Readonly<{ machineId: string; installationId: string; privateKey: ExternalActionMachineRequestSigningKey }> | null;
  }>;
}>) {
  const callMachine = deps.callMachine ?? callMachineRpc;
  return async (input: PreflightMachineRpcInput): Promise<unknown> => {
    const requester = input.context?.requesterSessionBootstrap;
    const execute = async (): Promise<unknown> => {
      const signal = input.signal ?? input.context?.signal;
      signal?.throwIfAborted();
      if (requester && !await requester.isCurrent()) return sessionControlUnavailable('session.handoff.preflight.requester');
      const root = input.context?.externalActionExecutionAuthorization;
      if (input.context?.callerInputAuthorization && !root) return sessionControlUnavailable('session.handoff.preflight.authorization');
      let request: unknown = input.request;
      if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3) {
        request = SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema.parse(await prepareSessionHandoffRequesterBootstrap({
          credentials: input.credentials, request: { kind: 'requester_session_handoff_preflight_bootstrap_v1', input: input.request },
        }));
      } else if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3) {
        request = SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema.parse(await prepareSessionHandoffRequesterBootstrap({
          credentials: input.credentials, request: { kind: 'requester_session_handoff_workspace_capture_v1', input: input.request },
        }));
      }
      let externalAction: Parameters<MachineCall>[0]['externalAction'];
      if (root) {
        const boundary = deps.authorization;
        const signer = boundary?.readSourceInstallation();
        const admission = root.binding.handoffAdmission;
        const controller = admission && readExternalActionHandoffControllerV1(admission);
        if (!boundary || !signer || !admission || !controller || admission.sessionId !== input.request.sessionId
          || admission.sourceMachineId !== input.request.sourceMachineId || admission.targetMachineId !== input.request.targetMachineId
          || signer.machineId !== controller.machineId || signer.installationId !== controller.installationId
          || ![admission.sourceMachineId, admission.targetMachineId].includes(input.machineId)
          || input.method !== RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET && input.machineId !== admission.targetMachineId) return sessionControlUnavailable('session.handoff.preflight.admission');
        let childRefusal: ExternalActionHandoffAuthorizationRefusalReason = 'construction_failed';
        const child = await prepareExternalActionHandoffPreflightAuthorization({ authorization: root, input: request,
          machineId: input.machineId, sourceMachineId: signer.machineId, sourceInstallationId: signer.installationId,
          privateKey: signer.privateKey, serverHttpBaseUrl: boundary.serverHttpBaseUrl,
          // The requester's own Account material seals the child request.
          credentials: input.credentials,
          onRefused: reason => { childRefusal = reason; },
          ...(signal ? { signal } : {}),
        });
        const authorization = child && requester && input.method !== RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET
          ? await requester.projectExternalActionAuthorization(child, child.binding.serverIdentityId, signal) : child;
        if (!child) return sessionControlUnavailable('session.handoff.preflight.child', childRefusal);
        if (!authorization) return sessionControlUnavailable('session.handoff.preflight.projection');
        const currentSigner = boundary.readSourceInstallation();
        if (!currentSigner || currentSigner.machineId !== signer.machineId
          || currentSigner.installationId !== signer.installationId) return sessionControlUnavailable('session.handoff.preflight.signer');
        input.onAuthorized?.(child);
        externalAction = { context: { ...input.context, authority: 'account_automation',
          defaultSessionMachineId: signer.machineId, externalActionTarget: authorization.binding.target,
          externalActionExecutionAuthorization: authorization }, effectActionId: 'session.handoff',
          installationId: signer.installationId, privateKey: signer.privateKey };
      }
      signal?.throwIfAborted();
      try {
        const result = await callMachine({ credentials: input.credentials, machineId: input.machineId, method: input.method, request,
          ...(externalAction ? { externalAction, authorityCeiling: 'account_automation' as const } : {}),
          ...(signal ? { signal } : {}),
        });
        signal?.throwIfAborted();
        const failure = readMachineRpcFailureReply(result);
        if (failure) throw failure;
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        if (isRpcError(error) && isRpcMachineAdmissionUnavailable(error.rpcErrorCode, error.failureCause)) {
          throw createRpcCallError({ error: 'Machine unavailable', errorCode: 'machine_unavailable',
            failureCause: error.failureCause, effectAttempted: false });
        }
        // A TARGET without capture also has no capture-required ingress rule;
        // its Sync phases keep their existing placement there.
        if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3
          && (isRpcMethodNotFoundError(error) || isRpcMethodNotAvailableError(error))) return { ok: true, capture: 'not_required' };
        if (isRpcMethodNotFoundError(error)) return updateRequired();
        throw error;
      }
    };
    return requester ? await runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, execute) : await execute();
  };
}

/** Both peers and native target state are proven before either source entry point claims custody. */
export async function admitSessionHandoffExistingState(input: Readonly<{
  credentials: StoredCredentials;
  request: SessionHandoffExistingStateCheckRequestV3;
  context?: RpcActionExecutorContext;
  rpc: ReturnType<typeof createSessionHandoffPreflightMachineRpc>;
  signal?: AbortSignal;
}>): Promise<Failure | null> {
  const signal = input.signal ?? input.context?.signal;
  const { rpc, ...transportInput } = input;
  signal?.throwIfAborted();
  // Run source capability and target existing-state check in one parallel RTT.
  // The target handler already refuses when existing-state is unsupported, and
  // older daemons return RPC_METHOD_NOT_FOUND which maps to updateRequired().
  const [sourceResult, targetResult] = await Promise.allSettled([
    rpc({ ...transportInput, machineId: input.request.sourceMachineId,
      method: RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET }),
    rpc({ ...transportInput, machineId: input.request.targetMachineId,
      method: RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3 }),
  ]);
  signal?.throwIfAborted();
  // Keep source-first refusal precedence when both independent reads fail.
  if (sourceResult.status === 'rejected') throw sourceResult.reason;
  const sourceFailure = SessionHandoffExistingStateCheckResponseV3Schema.safeParse(sourceResult.value);
  if (sourceFailure.success && !sourceFailure.data.ok) {
    return { ...sourceFailure.data, error: sourceFailure.data.error ?? sourceFailure.data.errorCode };
  }
  const capability = SessionHandoffCapabilityV3Schema.safeParse(sourceResult.value);
  if (!capability.success || capability.data.existingState !== true) return updateRequired();
  if (targetResult.status === 'rejected') throw targetResult.reason;
  const checked = SessionHandoffExistingStateCheckResponseV3Schema.safeParse(targetResult.value);
  if (!checked.success) return { ok: false, errorCode: 'session_handoff_existing_state_check_invalid',
    error: 'The target could not verify existing session state. Turn session data transfer on.' };
  if (checked.data.ok) return null;
  if (checked.data.errorCode === 'handoff_existing_state_update_required' && !checked.data.error) return updateRequired();
  if (checked.data.errorCode === 'existing_session_state_unsupported') {
    return { ...checked.data, error: 'The destination cannot resume this Session from existing data. Turn on Transfer session data and try again.' };
  }
  return { ...checked.data, error: checked.data.error ?? checked.data.errorCode };
}
