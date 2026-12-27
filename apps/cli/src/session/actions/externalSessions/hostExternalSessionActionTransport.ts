import { configuration } from '@/configuration';
import { captureNativeImportAccountAdmission } from './nativeImportAdmission';
import type { ExternalSessionOperationAccountAdmission } from './operationRecordStore';
import { EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { assertAccountContentKeysAvailable } from '@/api/encryption/resourceDataKey';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET_ACTION_ID, EXTERNAL_SESSION_STATUS_GET_ACTION_ID, EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID, EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExternalSessionTranscriptReadAfterRequestSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { projectExternalSessionReadAfterAddressV1, type ExternalActionTargetV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { CliOriginalAccountMachineActionDispatch } from '../cliActionDeps/machineTransport';
import type { StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { resolveExternalActionMachineTarget } from '@/daemon/externalActions/reconcileExternalActionTarget';
import { callExactMachineRpc, executionRunAuthorityCeiling } from '@/session/transport/rpc/machineRpc';
import { executeBackgroundFollowTransport } from './backgroundFollowTransport';
import { loadPersistedLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { captureExternalSessionTakeoverStartInputV1, ExternalSessionTakeoverActionInputV1Schema, projectExternalSessionOperationActionResultV1 } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';

type HostExternalSessionAction = NonNullable<ActionExecutorDeps['hostExternalSessionAction']>;
type PreparedHostExternalSessionAction = Parameters<HostExternalSessionAction>[0] & Readonly<{
  semanticInput: unknown;
  cloud: boolean;
  sessionTarget?: Extract<ExternalActionTargetV1, { kind: 'session' }>;
  sessionId: string | null;
  ownerMachineId?: string;
  externalSessionOperationAdmission?: ExternalSessionOperationAccountAdmission;
}>;

export type HostExternalSessionActionHandler = (input: PreparedHostExternalSessionAction) => ReturnType<HostExternalSessionAction>;

/** The local owner and remote transport share the same public Action semantics. */
export function createHostExternalSessionActionAdapter(params: Readonly<{
  credentials: StoredCredentials;
  receivingMachineId?: string;
  execute: HostExternalSessionActionHandler;
}>): HostExternalSessionAction {
  return async ({ actionId, input, context, signal }) => {
    assertAccountContentKeysAvailable(params.credentials);
    const spec = getActionSpec(actionId);
    const readAfter = actionId === EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID
      ? ExternalSessionTranscriptReadAfterRequestSchema.parse(input) : null;
    const semantic = readAfter ?? spec.inputSchema.parse(input);
    const address = projectExternalSessionReadAfterAddressV1(actionId, semantic,
      context.externalActionTarget, context.defaultSessionId);
    if (!address.ok) return { ok: false, errorCode: address.errorCode, error: address.errorCode };
    const { cloud, sessionTarget } = address;
    // A linked reference comes from the admitted Session target or a declared
    // selector parsed by the Action schema.
    const fields = semantic && typeof semantic === 'object' ? semantic : undefined;
    const request = fields && 'request' in fields ? fields.request : undefined;
    const nestedSessionId = request && typeof request === 'object' && 'sessionId' in request ? request.sessionId : undefined;
    const directSessionId = fields && 'sessionId' in fields ? fields.sessionId : undefined;
    const sessionId = sessionTarget?.sessionId ?? (typeof nestedSessionId === 'string' ? nestedSessionId
      : typeof directSessionId === 'string' ? directSessionId : null);
    const detachesViewer = spec.bindings?.rpcMethod === RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH;
    const viewerAction = detachesViewer || spec.bindings?.rpcMethod === RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH
      || actionId === EXTERNAL_SESSION_STATUS_GET_ACTION_ID;
    let transportValue: unknown = semantic;
    let ownerMachineId: string | undefined;
    // A signed cloud read consumes the receiving host's exact indexed Link.
    // Originating callers still resolve the linked Machine for transport placement.
    if (sessionId && !(cloud && context.externalActionExecutionAuthorization)
        && (readAfter || viewerAction || actionId === EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID)) {
      const linked = await loadPersistedLinkedExternalSession({ credentials: params.credentials, sessionId,
        ...(viewerAction && params.receivingMachineId ? { machineId: params.receivingMachineId } : {}),
        ...(readAfter ? { expectedIdentity: readAfter } : {}),
        ...(signal ? { signal } : {}) });
      if (!linked.ok) return { ok: false, errorCode: linked.errorCode, error: linked.error };
      ownerMachineId = linked.session.machineId;
      if (actionId === EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID) {
        transportValue = captureExternalSessionTakeoverStartInputV1(
          ExternalSessionTakeoverActionInputV1Schema.parse(semantic),
          readNonAuthoritativeLinkedExternalSessionV1FromMetadata(linked.session.metadata),
        );
        if (!transportValue) return { ok: true, result: { ok: false,
          error: { code: 'source_unavailable', message: 'Linked session source is unavailable' } } };
      } else {
        transportValue = { ...fields, machineId: ownerMachineId, ...(detachesViewer ? {} : {
          agentId: linked.session.agentId, remoteSessionId: linked.session.remoteSessionId, source: linked.session.source,
        }) };
      }
    }
    const nativeImport = params.receivingMachineId && actionId === EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID
      && request && typeof request === 'object' && 'targetAgent' in request && request.targetAgent !== undefined;
    const externalSessionOperationAdmission = nativeImport ? await captureNativeImportAccountAdmission({
      activeServerDir: configuration.activeServerDir, credentials: params.credentials, context, signal,
    }) : undefined;
    if (nativeImport && !externalSessionOperationAdmission) {
      return { ok: false, errorCode: 'not_allowed', error: 'not_allowed', effectAttempted: false };
    }
    const response = await params.execute({ actionId, input: transportValue, context,
      ...(externalSessionOperationAdmission ? { externalSessionOperationAdmission } : {}),
      semanticInput: semantic, sessionId, cloud, ...(sessionTarget ? { sessionTarget } : {}), ...(ownerMachineId ? { ownerMachineId } : {}),
      ...(signal ? { signal } : {}) });
    if (!response.ok) return response;
    // The existing family projection owns RPC progress -> public reference,
    // including failures. Never expose the private transport progress shape.
    const projectOutput = spec.surfaceBindings?.plugin?.projectOutput;
    const result = actionId === EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID && sessionId
      ? projectExternalSessionOperationActionResultV1(response.result, sessionId)
      : projectOutput ? await projectOutput(response.result, {
      actionId, surface: 'rpc', caller: { kind: 'host' }, input: semantic,
      ...(signal ? { signal } : {}),
    }) : response.result;
    return { ok: true, result };
  };
}

/** Domain continuation after the canonical executor's policy/approval admission, never an MCP bypass. */
export function createHostExternalSessionActionTransport(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverHttpBaseUrl: string;
  resolveSessionMachineId: (sessionId: string, signal?: AbortSignal) => Promise<string | null>;
  dispatchOriginalAccountMachineAction?: CliOriginalAccountMachineActionDispatch;
}>): HostExternalSessionAction {
  const execute = createHostExternalSessionActionAdapter({ credentials: params.credentials,
    execute: async ({ actionId, input, semanticInput, sessionId, cloud, sessionTarget, ownerMachineId: linkedMachineId, context, signal }) => {
      const ownerMachineId = linkedMachineId ?? (sessionId ? await params.resolveSessionMachineId(sessionId, signal) : undefined);
      if (sessionId && !ownerMachineId) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
      const target = resolveExternalActionMachineTarget({
        actionId, rawInput: semanticInput, target: context.externalActionTarget,
        ownerMachineId, fallbackMachineId: context.defaultSessionMachineId, context,
      });
      if (target.kind === 'rejected') return target.execution;
      if (cloud) {
        return await params.dispatchOriginalAccountMachineAction?.({
          actionId, input: semanticInput, machineId: target.machineId, context,
          ...(signal ? { signal } : {}), ...(sessionTarget ? { sessionTarget } : {}),
        }) ?? { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
      }
      const spec = getActionSpec(actionId);
      const method = spec.bindings?.rpcMethod;
      if (!method) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
      const binding = spec.surfaceBindings?.rpc;
      const transportInput = binding?.inputSchema.safeParse(input);
      if (transportInput && !transportInput.success) {
        return { ok: false, errorCode: 'invalid_action_transport_input', error: 'invalid_action_transport_input' };
      }
      const mayCarryResumeIntent = method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START
        || method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RESUME
        || method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RETRY;
      // The relay's terminal credential must preserve the admitted caller for Stop/Resume.
      const authorityCeiling = mayCarryResumeIntent && !isPresentUserHostInvocation(context)
        ? executionRunAuthorityCeiling({ authority: 'account_automation' }) : {};
      const response = await callExactMachineRpc({
        ...authorityCeiling,
        credentials: params.credentials, serverUrl: params.serverHttpBaseUrl,
        machineId: target.machineId, method, request: transportInput?.data ?? input,
        requireCurrentMachine: true, timeoutMs: null, ...(signal ? { signal } : {}),
      });
      return { ok: true, result: response };
  } });
  // The Link is read from the same Home as the call that follows it.
  return async (args) => await runWithServerHttpBaseUrl(params.serverHttpBaseUrl, async () => {
    const { actionId, input, context, signal } = args;
    // Restricted external callers need the daemon's proof-carrying local owner;
    // never replace their credential with this ordinary Account transport.
    if (context.externalActionCredential || context.externalActionExecutionAuthorization) {
      return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
    }
    if (context.serverId && !await isServerProfileHomeIdentity(params.serverId, context.serverId)) {
      return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
    }
    if (actionId === EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET_ACTION_ID) {
      return await executeBackgroundFollowTransport({ credentials: params.credentials, input, context,
        serverHttpBaseUrl: params.serverHttpBaseUrl, ...(signal ? { signal } : {}) });
    }
    return await execute(args);
  });
}
