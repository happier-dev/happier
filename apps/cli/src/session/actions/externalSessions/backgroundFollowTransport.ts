import { normalizeBundledAgentRoutingId } from '@happier-dev/agents';
import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol/actions';
import { EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExternalSessionBackgroundFollowResult } from '@happier-dev/protocol/actions/specs/session/external';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { callExternalSessionFollowPolicyRpcV1, ExternalSessionBackgroundFollowActionInputV1Schema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';

import type { StoredCredentials } from '@/persistence';
import { loadPersistedLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveExternalActionMachineTarget } from '@/daemon/externalActions/reconcileExternalActionTarget';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';

/** Semantic follow intent resolves only through the current persisted link. */
export async function executeBackgroundFollowTransport(params: Readonly<{
  credentials: StoredCredentials;
  input: unknown;
  context: ActionExecutorContext;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
}>): Promise<ActionExecuteResult> {
  const input = ExternalSessionBackgroundFollowActionInputV1Schema.parse(params.input);
  const linked = await loadPersistedLinkedExternalSession({ credentials: params.credentials,
    sessionId: input.sessionId, ...(params.signal ? { signal: params.signal } : {}) });
  if (!linked.ok) return { ok: true, result: { ok: false, errorCode: linked.errorCode, error: linked.error } };
  const target = resolveExternalActionMachineTarget({ actionId: EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET_ACTION_ID, rawInput: input,
    target: params.context.externalActionTarget, ownerMachineId: linked.session.machineId, context: params.context });
  if (target.kind === 'rejected') return target.execution;
  const dispatch = (method: string, raw: unknown) => callExactMachineRpc({ credentials: params.credentials,
    serverUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), machineId: target.machineId,
    method, request: raw, requireCurrentMachine: true, timeoutMs: null,
    ...(params.signal ? { signal: params.signal } : {}) });
  try {
    const response = await callExternalSessionFollowPolicyRpcV1({ input, link: linked.session,
      normalizeAgentId: normalizeBundledAgentRoutingId, call: dispatch });
    return { ok: true, result: projectExternalSessionBackgroundFollowResult(response) };
  } catch (error) {
    const failure = parseActionExecuteFailure(error);
    if (failure) return failure;
    const { code, failureCause, effectAttempted, details } = readRecord(error);
    const errorCode = readRpcErrorCode(error) ?? (typeof code === 'string' ? code : 'external_session_action_failed');
    const transportFailure = { ok: false as const, errorCode, error: errorCode };
    return parseActionExecuteFailure({ ...transportFailure, failureCause, effectAttempted, details }) ?? transportFailure;
  }
}
