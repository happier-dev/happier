import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES, isRpcMethodNotFoundResult } from '@happier-dev/protocol/rpcErrors';
import { UiContributedActionExecuteResponseV1Schema, type UiContributedActionExecuteResponseV1 } from '@happier-dev/protocol/plugins/actions/clientInvocationV1';
import { BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD, clientActionAmbiguous } from '@happier-dev/protocol/actions/clientDispatchV1';
import type { SocketRpcAnsweringClientV1, SocketRpcAnsweringClientCandidateV1 } from '@happier-dev/protocol/socketRpc';
import type { MountedAccountPluginExecutionSelectionResolver } from '../mountedPluginInvocationCaller';
import type { ChosenAnsweringApp, ClientContributedActionExecutor, PluginActionExecutorResult } from './executeContributedAction';

type ClientActionMachineRpc = Readonly<{
  resolveAccountPluginExecutionSelection?(pluginId: string, signal: AbortSignal | undefined, principalAccountId: string):
    ReturnType<MountedAccountPluginExecutionSelectionResolver>;
  callConnectedClientRpc(
    method: string,
    params: unknown,
    options: Readonly<{ timeoutMs: null; signal?: AbortSignal; answeringClient?: SocketRpcAnsweringClientV1; onIssued(): void;
      principalAccountId: string | undefined }>,
  ): Promise<Readonly<{ ok: true; result: unknown; answeringClientId?: string; answeringClients?: readonly SocketRpcAnsweringClientCandidateV1[] }> | Readonly<{ ok: false; errorCode?: string; error?: string; answeringClients?: readonly SocketRpcAnsweringClientCandidateV1[] }>>;
}>;

function unavailable(clientId?: string, cause?: unknown): UiContributedActionExecuteResponseV1 {
  return {
    ok: false, errorCode: clientId ? 'client_not_available' : 'plugin_action_client_target_unavailable',
    error: clientId ? 'The selected clientId is not eligible or is disconnected' : 'No answering UI client is available',
    actionHandlerInvocation: 'notStarted',
    ...(cause === undefined ? {} : { data: { failureCause: projectActionFailureCauseV1(cause, 'plugin_action.client_rpc') } }),
  };
}

/** Uses the existing machine socket once; an uncertain effect is never retried. */
export function createClientActionMachineRpcExecutor(
  getMachineClient: () => ClientActionMachineRpc | null | undefined,
): ClientContributedActionExecutor {
  return async (request, options) => {
    const client = getMachineClient();
    // Positive reconnect advertisements cannot prove absence. The authenticated
    // live RPC registry selects the responder; this owner settles its receipt.
    if (!client) {
      return unavailable(options.clientId);
    }
    let issued = false;
    const unknownOutcome = (cause?: unknown): UiContributedActionExecuteResponseV1 => ({
      ok: false, errorCode: 'plugin_action_outcome_unknown',
      error: 'The answering UI Action outcome is unknown',
      ...(cause === undefined ? {} : { data: { failureCause: projectActionFailureCauseV1(cause, 'plugin_action.client_rpc') } }),
    });
    try {
      const selection = options.selectAccountClientCustody && options.principalAccountId
        ? await client.resolveAccountPluginExecutionSelection?.(request.action.pluginId, options.signal, options.principalAccountId)
        : undefined;
      if (selection?.kind === 'unavailable' && selection.code !== 'plugin_account_execution_unavailable') {
        return { ok: false, errorCode: selection.code, error: selection.code, actionHandlerInvocation: 'notStarted' };
      }
      // AppShell selects the Account declaration when both sources publish a
      // Client Action. Explicitly captured Machine occurrences are sent verbatim.
      const accountAction = selection?.kind === 'available'
        ? selection.manifest.contributes.actions.find(action => action.id === request.action.localId && action.execution.target === 'client')
        : undefined;
      const outbound = selection?.kind === 'available' && accountAction
        ? { ...request, expectedContributorOccurrenceId: selection.custodyId }
        : request;
      const ambiguous = (clients?: readonly SocketRpcAnsweringClientCandidateV1[]): PluginActionExecutorResult => {
        const refusal = clientActionAmbiguous(clients);
        return { ok: false, errorCode: refusal.errorCode, error: refusal.error, data: refusal.details, actionHandlerInvocation: 'notStarted' };
      };
      // An approval names the App before anyone is asked. Home chooses it by the rule that delivers the Action; this
      // read has no effect in the App, and every App that listens for contributed Actions answers it.
      const chooseApp = async (): Promise<Readonly<{ app: ChosenAnsweringApp } | { refusal: PluginActionExecutorResult }>> => {
        const response = await client.callConnectedClientRpc(BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD, { v: 1 }, {
          timeoutMs: null, ...(options.signal ? { signal: options.signal } : {}), onIssued: () => {},
          answeringClient: { requireSingle: true, includeCandidates: true, ...(options.clientId ? { clientId: options.clientId } : {}) },
          principalAccountId: options.principalAccountId,
        });
        if (!response.ok) return { refusal: response.errorCode === RPC_ERROR_CODES.CLIENT_AMBIGUOUS
          ? ambiguous(response.answeringClients) : unavailable(options.clientId, { code: response.errorCode }) };
        const id = response.answeringClientId;
        return id ? { app: { id, deviceLabel: response.answeringClients?.find(candidate => candidate.id === id)?.deviceLabel ?? null } }
          : { refusal: unavailable(options.clientId) };
      };
      const dispatch = async (approvedFor?: ChosenAnsweringApp): Promise<PluginActionExecutorResult> => {
        const clientId = approvedFor?.id ?? options.clientId;
        // A reconnected App has a new address, so it can't be recognised as the approved one: nothing runs in another.
        const appUnavailable = (cause: unknown): UiContributedActionExecuteResponseV1 => {
          const refusal = unavailable(clientId, cause);
          return approvedFor && !refusal.ok ? { ...refusal,
            error: `The approved App${approvedFor.deviceLabel ? ` (${approvedFor.deviceLabel})` : ''} is no longer connected, so nothing ran. Ask again to choose an App that is open now.` } : refusal;
        };
        const response = await client.callConnectedClientRpc(
          RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE, outbound,
          { timeoutMs: null, ...(options.signal ? { signal: options.signal } : {}),
            answeringClient: { requireSingle: true, ...(clientId ? { clientId } : {}) },
            principalAccountId: options.principalAccountId,
            onIssued: () => { issued = true; } },
        );
        if (!response.ok) {
          if (response.errorCode === RPC_ERROR_CODES.CLIENT_AMBIGUOUS) return ambiguous(response.answeringClients);
          // Canonical method refusal proves the server routed no handler even
          // when the outbound request had already been issued.
          return !issued || response.errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
            || response.errorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND
            || response.errorCode === RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE
            ? appUnavailable({ code: response.errorCode }) : unknownOutcome({ code: response.errorCode });
        }
        if (isRpcMethodNotFoundResult(response.result)) return appUnavailable(response.result);
        const parsed = UiContributedActionExecuteResponseV1Schema.safeParse(response.result);
        return parsed.success ? parsed.data : unknownOutcome();
      };
      return await (options.admitDispatch ? options.admitDispatch(accountAction, dispatch, chooseApp) : dispatch());
    } catch (error) {
      return issued ? unknownOutcome(error) : unavailable(options.clientId, error);
    }
  };
}
