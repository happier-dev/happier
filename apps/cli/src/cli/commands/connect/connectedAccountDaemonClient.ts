import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type {
  ConnectedAccountDaemonControlCommand,
  ConnectedAccountDaemonControlResponse,
  ConnectedAccountDaemonCommand,
  ConnectedAccountAttemptResponse,
} from '@/daemon/connectedServices/ConnectedAccountDaemonRuntime';
import {
  CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
  ConnectedAccountAuthenticationCommandResponseSchema,
  ConnectedAccountControlCommandRequestSchema,
  ConnectedAccountDaemonControlResponseSchema,
  ConnectedAccountDaemonCommandSchema,
} from '@/api/machine/rpcHandlers.connectedAccounts';
import { hasStoredSessionCredentialProvenance, type StoredCredentials } from '@/persistence';
import { randomUUID } from 'node:crypto';
import type { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import type { resolveAccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { ConnectedAccountLabels } from '@/settings/connected/connectedAccountNames';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION,
  CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import type { ActionExecuteResult, ActionExecutorContext, PluginContributionIdentityV1, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { listQualifiedConnectedAccountsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import type { CliApprovalRequestedHandler } from '@/session/actions/approvals/deferredResult';
import type {
  callMachineRpc as callMachineRpcRuntime,
} from '@/session/transport/rpc/machineRpc';

export type ConnectedAccountCliControlResponse = Exclude<ConnectedAccountDaemonControlResponse, { status: 'configurationCommitted' }>
  | (Readonly<{ status: 'configuration' }> & ReturnType<(typeof CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1)['connectedServices.configuration.get']['parse']>)
  | Readonly<{ status: 'configurationCommitted'; configuration: Readonly<{ revision: string }> }>;

function readDiagnosticResponse(response: ConnectedAccountDaemonControlResponse) {
  if (response.status === 'configurationCommitted') throw new Error('Unexpected configuration mutation receipt for a diagnostic read');
  return response;
}

export type ConnectedAccountDaemonClient = Readonly<{
  authenticate(
    command: ConnectedAccountDaemonCommand,
  ): Promise<ConnectedAccountAttemptResponse>;
  control(
    command: ConnectedAccountDaemonControlCommand,
  ): Promise<ConnectedAccountCliControlResponse>;
  listAccounts?(
    services: readonly PluginContributionIdentityV1[],
  ): Promise<readonly QualifiedConnectedAccountProfileV4[]>;
  /** The person's own account names, read once per call; `null` when they cannot be read. */
  readAccountLabels?(): Promise<ConnectedAccountLabels>;
  /** Saves the person's own name for an account. */
  renameAccount?(account: QualifiedConnectedAccountProfileV4['ref'], name: string): Promise<void>;
  readContributions(): Promise<Pick<ResolvedContributionRegistry, 'connectedAccountDescriptors' | 'catalogEntriesById'>>;
  dispose(): Promise<void>;
}>;

export function createConnectedAccountDaemonClient(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverHttpBaseUrl: string;
  machineId?: string;
  callMachineRpc?: typeof callMachineRpcRuntime;
  actionExecutor?: Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>;
  signal?: AbortSignal;
  onApprovalRequested?: CliApprovalRequestedHandler;
}>): ConnectedAccountDaemonClient {
  const machineId = params.machineId?.trim();
  if (params.machineId !== undefined && !machineId) {
    throw new Error('Connected-account daemon client requires a machine id');
  }
  const authority = resolveInvocationAuthority({
    credential: hasStoredSessionCredentialProvenance(params.credentials) ? 'terminal' : 'api_token', surface: 'cli',
  });
  const serverHttpBaseUrl = params.serverHttpBaseUrl;
  const lifetime = new AbortController();
  let savedSecretOperationContext: SavedSecretOperationContextV1 | undefined;
  let registry: Promise<Awaited<ReturnType<typeof resolveAccountExecutionRuntime>>['registry']> | undefined;
  const readRegistry = () => {
    lifetime.signal.throwIfAborted();
    registry ??= runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      const [
        { ensureCliActionPolicySettings },
        { resolveAccountExecutionRuntime },
        { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken },
        { createInvocationSavedSecretOperationContextV1 },
      ] = await Promise.all([
        import('@/session/actions/ensureCliActionPolicySettings'),
        import('@/plugins/runtime/accountExecutionRuntime'),
        import('@/settings/accountSettings/activeAccountSettingsSnapshot'),
        import('@/settings/secrets/savedSecretOperationContext'),
      ]);
      await ensureCliActionPolicySettings(params.credentials, serverHttpBaseUrl);
      const snapshot = getActiveAccountSettingsSnapshot();
      if (!snapshot) throw new Error('saved_secret_account_snapshot_unavailable');
      const snapshotLifetime = getActiveAccountSettingsSnapshotLifetimeToken();
      savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials: params.credentials,
        snapshot, serverHttpBaseUrl, isCurrent: async () => !lifetime.signal.aborted
          && getActiveAccountSettingsSnapshotLifetimeToken() === snapshotLifetime
          && getActiveAccountSettingsSnapshot()?.scopeKey === snapshot.scopeKey });
      return (await resolveAccountExecutionRuntime({ signal: lifetime.signal,
        accountExecution: { credentials: params.credentials, serverUrl: serverHttpBaseUrl, serverId: params.serverId,
          savedSecretOperationContext,
          isCurrent: () => !lifetime.signal.aborted } })).registry;
    });
    return registry;
  };
  let executor = params.actionExecutor;
  const executeAction = async (actionId: ActionId, input: unknown, signal = params.signal): Promise<ActionExecuteResult> => {
    lifetime.signal.throwIfAborted();
    if (!executor) {
      const [owner, { createCliActionExecutorFromCredentials }] = await Promise.all([
        readRegistry(),
        import('@/session/actions/createCliActionExecutorFromCredentials'),
      ]);
      const host = owner.connectedAccountAuthenticationHost;
      if (!host) throw createActionExecuteFailureError({ ok: false, errorCode: 'connected_account_service_unavailable', error: 'connected_account_service_unavailable' });
      const executorOptions = { credentials: params.credentials, savedSecretOperationContext,
        serverId: params.serverId, serverApiUrl: serverHttpBaseUrl,
        ...(params.onApprovalRequested ? { onApprovalRequested: params.onApprovalRequested } : {}),
        ...(machineId ? { machineId } : {}) };
      const nativeExecutor = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCliActionExecutorFromCredentials({
        ...executorOptions, connectedAccountAuthenticationHost: host }));
      const executeHostedAction = async (id: ActionId, operands: unknown, context: ActionExecutorContext | undefined,
        selectedHost: typeof host) => {
        const invocationSignal = context?.signal ?? lifetime.signal;
        // The human CLI keeps private completion in this live invocation,
        // including when its native producer is reached through Home.
        const spec = await loadActionSpecAsync(id);
        const hostActionApprovalLifetime = spec?.approvalResultCustody === 'live_only'
          ? { actionId: id, signal: invocationSignal, surface: 'cli' as const } : undefined;
        return createCliActionExecutorFromCredentials({ ...executorOptions, connectedAccountAuthenticationHost: selectedHost,
          ...(hostActionApprovalLifetime ? { hostActionApprovalLifetime } : {}),
          pluginActionExecutionOwner: 'current_process' }).execute(id, operands,
            { ...context, signal: invocationSignal });
      };
      executor = { execute: async (id, operands, context) => {
        const routed = await host.executeAction(id, operands, context, executeHostedAction);
        if (routed.matched) return routed.result;
        const spec = authority === 'present_user' ? await loadActionSpecAsync(id) : undefined;
        return spec?.approvalResultCustody === 'live_only'
          ? executeHostedAction(id, operands, context, host) : nativeExecutor.execute(id, operands, context);
      } };
    }
    return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => executor!.execute(actionId, input, { surface: 'cli',
      authority,
      actionCaller: { kind: 'host' }, actionRequestId: randomUUID(),
      ...(signal && actionId !== CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION.cancel ? { signal } : {}) }));
  };
  const execute = async (actionId: ActionId, input: unknown) => {
    const result = await executeAction(actionId, input);
    if (!result.ok) throw createActionExecuteFailureError(result);
    const approval = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
    if (approval.success) throw Object.assign(new Error('Approval requested'), { code: 'approval_required', details: approval.data });
    return result.result;
  };

  return Object.freeze({
    async readContributions() { return (await readRegistry()).contributes; },
    async listAccounts(services) {
      lifetime.signal.throwIfAborted();
      if (services.length === 0) return [];
      const listed = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => listQualifiedConnectedAccountsV4({
        token: params.credentials.token,
        services,
        ...(params.signal ? { signal: params.signal } : {}),
      }));
      return listed.accounts;
    },
    async readAccountLabels() {
      try {
        await readRegistry();
        return await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
          const { loadConnectedAccountLabels } = await import('@/settings/connected/connectedAccountNames');
          return await loadConnectedAccountLabels({ credentials: params.credentials, serverHttpBaseUrl,
            operationContext: savedSecretOperationContext, ...(params.signal ? { signal: params.signal } : {}) });
        });
      } catch {
        // Names are a display help: without them an account still shows, only without its number.
        return null;
      }
    },
    async renameAccount(account, label) {
      await execute('connectedServices.accounts.rename', { account, label });
    },
    async dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      if (registry) await registry.then(owner => owner.dispose(), () => undefined);
    },
    async authenticate(command) {
      const normalizedCommand =
        ConnectedAccountDaemonCommandSchema.parse(command);
      const { operation, ...operands } = normalizedCommand;
      const machineOperand = (operation === 'beginConnect' || operation === 'beginReconnect') && machineId
        ? { machineId } : {};
      const result = await execute(CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION[operation], { ...machineOperand, ...operands });
      return ConnectedAccountAuthenticationCommandResponseSchema.parse(result);
    },
    async control(command) {
      const normalized = ConnectedAccountControlCommandRequestSchema.shape.command.parse(command);
      if (normalized.operation === 'revokeAccount') {
        const { operation: _operation, ...operands } = normalized;
        return CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.accounts.revoke']
          .parse(await execute('connectedServices.accounts.revoke', { machineId, ...operands }));
      }
      if (normalized.operation === 'replaceConfiguration') {
        const { target, expectedRevision, values, secretValues } = normalized;
        const operand = target.kind === 'service' ? { service: target.service, modeId: target.modeId }
          : { ...(target.kind === 'account' && machineId ? { machineId } : {}), target };
        const result = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.replace']
          .parse(await execute('connectedServices.configuration.replace', { ...operand, expectedRevision, values, secretValues }));
        return { status: 'configurationCommitted', configuration: { revision: result.revision } };
      }
      if (normalized.operation === 'readConfiguration') {
        const target = normalized.target;
        const operand = target.kind === 'service' ? { service: target.service, modeId: target.modeId }
          : { ...(target.kind === 'account' && machineId ? { machineId } : {}), target };
        const result = await execute('connectedServices.configuration.get', operand);
        return { status: 'configuration',
          ...CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.get'].parse(result) };
      }
      if (normalized.operation === 'listPendingAttempts') return readDiagnosticResponse(ConnectedAccountDaemonControlResponseSchema.parse(
        await execute('connectedServices.authentication.pending.list', { service: normalized.service, ...(machineId ? { machineId } : {}) })));
      const native = async (target: string, nativeCommand: ConnectedAccountDaemonControlCommand) => {
        const callMachineRpc = params.callMachineRpc ?? (await import('@/session/transport/rpc/machineRpc')).callMachineRpc;
        return readDiagnosticResponse(ConnectedAccountDaemonControlResponseSchema.parse(await callMachineRpc({
          credentials: params.credentials, machineId: target, method: CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
          request: ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId: target, command: nativeCommand }),
          ...(params.signal ? { signal: params.signal } : {}),
        })));
      };
      if (!params.actionExecutor) {
        const host = (await readRegistry()).connectedAccountAuthenticationHost;
        if (!host) throw createActionExecuteFailureError({ ok: false, errorCode: 'connected_account_service_unavailable', error: 'connected_account_service_unavailable' });
        return readDiagnosticResponse(await host.controlCommand(machineId, normalized, { signal: params.signal, native }));
      }
      const request = ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId, command: normalized });
      // These diagnostic reads cannot acquire credentials, advance an attempt or write configuration.
      if (request.command.operation !== 'describeService' && request.command.operation !== 'readConfiguration'
        && request.command.operation !== 'listPendingAttempts') throw new Error('Unsupported connected-account command');
      return native(request.machineId, request.command);
    },
  });
}
