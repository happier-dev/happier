import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { randomUUID } from 'node:crypto';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readExternalActionRequesterPolicy } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { readRequesterProviderMachineActionRoleV1, isProviderBatchActionRequestV1, isProviderModelLoadActionRequestV1, resolveProviderActionOwnerV1, type ProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { classifySignedProviderSecretBindV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { requesterProviderConnectionReaderV1, resolveProviderActionOwnershipV1 } from '@happier-dev/protocol/providers/providerActionOwnershipV1';
import { PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, PROVIDER_MODEL_LOAD_ACTION_ID_BY_OPERATION_V1, PROVIDER_USAGE_REFRESH_ACTION_ID_V1, resolveProviderActionRpcEffectV1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { CliActionDepsParams } from './types';
import type { StoredCredentials } from '@/persistence';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { setDefaultProviderModelSelection } from '@/providers/connections/service/settings';
import { createCliAccountProviderActionExecuteV1 } from '@/providers/connections/accountActions';
import type { DaemonProviderModelProjectionRequestV1, DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc/providers';
import type { RuntimeProviderAccountActionRequest, RuntimeProviderAccountAction, RuntimeRequesterProviderDescribe } from '@/providers/runtimeServices';
import { prepareProviderConnectionsCatalogForCli } from '@/providers/settings/hydrate';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { dispatchOriginalAccountAction, readExternalActionRequesterInvocation } from '@/api/externalActionExecutionAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

export function prepareCliProviderActionInput(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverHttpBaseUrl: string;
  operationContext?: SavedSecretOperationContextV1;
  preparedSavedSecret?: Parameters<typeof createCliAccountProviderActionExecuteV1>[0]['preparedSavedSecret'];
  isCredentialCurrent?(): boolean | Promise<boolean>;
}>): NonNullable<ActionExecutorDeps['prepareProviderActionInput']> {
  return async (request, context) => {
    if (params.preparedSavedSecret || !('savedSecretId' in request.input) || !request.input.savedSecretId
      || resolveProviderActionOwnerV1(request) !== 'accountCatalog') return null;
    const selectedId = request.input.savedSecretId;
    const { captureSavedSecretReferencesForOperation } = await import('@/settings/secrets/savedSecretCatalogRead');
    try {
      const authorization = context.externalActionExecutionAuthorization;
      const signedBind = classifySignedProviderSecretBindV1({ authorization, actionId: request.actionId,
        input: request.input, requestId: context.actionRequestId,
        sessionId: context.actionCaller?.kind === 'session' ? context.actionCaller.sessionId : undefined });
      if (signedBind === 'foreign_account') {
        return { ok: false, errorCode: 'client_required', error: 'client_required', effectAttempted: false };
      }
      if (parseSavedSecretRefV1(selectedId).kind === 'shared_resource') return null;
      const { operation, credentials } = resolveRequesterSavedSecretActionCustody({ authorization,
        credentials: params.credentials, operationContext: params.operationContext,
        ...(signedBind === 'own_account_session' ? { ownAccountSessionBind: true } : {}) });
      const requester = authorization?.binding.accountId ?? context.machineAdmission?.actorAccountId ?? context.runtimeAccountId;
      if (requester && requester !== readAccountIdFromToken(credentials.token)) {
        return { ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable', effectAttempted: false };
      }
      if (context.serverId && !await isServerProfileHomeIdentity(params.serverId, context.serverId)) {
        return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch', effectAttempted: false };
      }
      const serverHttpBaseUrl = operation?.serverHttpBaseUrl ?? params.serverHttpBaseUrl;
      return await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const scopeKey = resolveAccountSettingsScopeKey(credentials);
        const snapshot = operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
        if (snapshot?.scopeKey !== scopeKey) throw new Error('saved_secret_account_snapshot_unavailable');
        const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
        // A local host borrows only the snapshot matching its already admitted credentials.
        const operationContext = operation ?? createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl,
          isCurrent: async () => getActiveAccountSettingsSnapshotLifetimeToken() === lifetime
            && getActiveAccountSettingsSnapshot()?.scopeKey === scopeKey
            && (!params.isCredentialCurrent || await params.isCredentialCurrent()),
        });
        try {
          const captured = await captureSavedSecretReferencesForOperation({ expectedScopeKey: scopeKey,
            references: [selectedId], canResolveResourceId: id => id === selectedId,
            operationContext, signal: context.signal });
          const savedSecretRef = captured.referenceRemapping?.[selectedId];
          if (!savedSecretRef) throw new Error('saved_secret_reference_unavailable');
          return { savedSecretRef };
        } finally { if (!operation) operationContext.withdrawCatalog(); }
      });
    } catch (error) {
      if (context.signal?.aborted) throw error;
      const { projectProviderSavedSecretReadFailure } = await import('@/providers/settings/catalogStore');
      return projectProviderSavedSecretReadFailure(error);
    }
  };
}

/** Provider Actions share admitted Account custody; only machine effects use exact-Machine RPC. */
export function createCliProviderActionExecuteV1(params: Readonly<{
  credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string;
  resolveServerFeaturesSnapshot?: CliActionDepsParams['resolveServerFeaturesSnapshot'];
  operationContext?: SavedSecretOperationContextV1;
  preparedSavedSecret?: Parameters<typeof createCliAccountProviderActionExecuteV1>[0]['preparedSavedSecret'];
  isCredentialCurrent?(): boolean | Promise<boolean>;
  /** Bound by the receiving host to admitted foreign requester Account custody. */
  projectModelsForAccount?(request: DaemonProviderModelProjectionRequestV1, context: ActionExecutorContext): Promise<DaemonProviderModelProjectionResponseV1>;
  executeProviderForAccount?(request: RuntimeProviderAccountActionRequest, context: ActionExecutorContext): ReturnType<RuntimeProviderAccountAction>;
  describeProviderForRequester?: RuntimeRequesterProviderDescribe;
  callMachineAction(input: Readonly<{
    machineId: string; serverId?: string; method: string; request: unknown; signal?: AbortSignal;
    authority?: ActionExecutorContext['authority']; authorization?: ActionExecutorContext['rpcSessionAuthorization'];
    context?: ActionExecutorContext; effectActionId?: string; exactMachine?: true;
    timeoutMs?: number | null;
  }>): Promise<unknown>;
}>): NonNullable<ActionExecutorDeps['providerActionExecute']> {
  const scopeKey = runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(params.credentials));
  const readDescribeProjection = (context: ActionExecutorContext) =>
    readExternalActionRequesterPolicy(PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1, context)?.providerDescribe;
  const readForeignRequesterRootRole = (context: ActionExecutorContext) => {
    const root = context.externalActionExecutionAuthorization?.binding;
    return root && root.accountId !== root.custodianAccountId && root.target.kind === 'machine'
      ? readRequesterProviderMachineActionRoleV1(root.actionId) : undefined;
  };
  const execute = createProviderActionExecuteV1({
    assertCurrent: (context, request) => {
      context.signal?.throwIfAborted();
      if (request.actionId === PROVIDER_MODEL_LOAD_ACTION_ID_BY_OPERATION_V1.cancel
        && readForeignRequesterRootRole(context) && params.operationContext && params.executeProviderForAccount) return;
      if (requesterProviderConnectionReaderV1(request.actionId) && params.operationContext?.selectedProviderConnection) return;
      if (request.actionId === PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1 && readDescribeProjection(context)) return;
      const active = params.operationContext ? params.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
      if (params.operationContext && !active || active && active.scopeKey !== scopeKey) throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'scope-retired' });
    },
    readSessionMetadata: async ({ sessionId }, context) => {
      const target = await resolveSessionTransportContext({ reason: 'session-action', credentials: params.credentials,
        idOrPrefix: sessionId, exact: true, signal: context.signal, serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.() });
      if (!target.ok || readSessionAccessProjectionRoleV1(target.rawSession) !== 'owner') return null;
      return tryDecryptSessionOwnerMetadataView({ credentials: params.credentials,
        accountEncryptionMode: target.accountEncryptionCurrentness.mode, rawSession: target.rawSession });
    },
    rpc: async ({ machineId, method, request, context, operationTimeoutMs }) => {
      if (request.actionId === PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1) {
        const projection = readDescribeProjection(context);
        if (projection) {
          return params.describeProviderForRequester
            ? params.describeProviderForRequester(machineId, projection, context.signal)
            : { status: 'error', error: createProviderErrorV1('provider_authorization_changed', { machineId }) };
        }
      }
      // Team resources bring their own sources, so reading them needs nothing of the requester's.
      const readsTeamResources = 'teamCredentialResources' in request.input && request.input.teamCredentialResources !== undefined;
      const requesterActionRole = readsTeamResources ? undefined : readRequesterProviderMachineActionRoleV1(request.actionId);
      const requesterModelLoad = isProviderModelLoadActionRequestV1(request);
      // A requester-role read the Provider owner does not run on the requester's catalog uses the Machine's native credentials.
      const usesNativeCredentialSource = requesterActionRole !== undefined
        && resolveProviderActionOwnershipV1(request).requesterMachineCatalog?.(request.input) === false;
      // On another person's Machine these run as the requester's own, like the App sends them.
      const originalCliRequesterAction = (requesterActionRole || requesterProviderConnectionReaderV1(request.actionId)?.(request.input))
        && !usesNativeCredentialSource
        && params.operationContext
        && !params.executeProviderForAccount
        && !context.externalActionExecutionAuthorization
        && !context.externalActionCredential
        && !context.rpcSessionAuthorization
        && !context.causalPermissionAuthority
        && context.surface === 'cli'
        && context.authority === 'present_user'
        && (!context.actionCaller || context.actionCaller.kind === 'host');
      if (originalCliRequesterAction) {
        const dispatched = await dispatchOriginalAccountAction({
          actionId: request.actionId, input: request.input, requestId: randomUUID(),
          target: { kind: 'machine', machineId }, credentials: params.credentials,
          serverHttpBaseUrl: params.serverHttpBaseUrl, authority: context.authority,
          invocation: readExternalActionRequesterInvocation(context),
          foreignTargetOnly: true,
          ...(context.serverIdentityId ? { serverIdentityId: context.serverIdentityId } : {}),
          ...(context.signal ? { signal: context.signal } : {}),
        });
        if (dispatched) {
          if (!dispatched.ok) throw createActionExecuteFailureError(dispatched);
          return dispatched.result;
        }
      }
      const requesterProjection = params.projectModelsForAccount
        && (request.actionId === 'providers.models.projection' || request.actionId === 'providers.models.refresh')
        && !('connectionId' in request.input) && !readsTeamResources;
      const proof = context.externalActionExecutionAuthorization?.binding;
      const foreignRoot = proof && proof.accountId !== proof.custodianAccountId;
      const admittedRootEffect = proof ? resolveProviderActionRpcEffectV1(method, proof.actionId) : null;
      if (foreignRoot && usesNativeCredentialSource) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'custodian_only', error: 'custodian_only', effectAttempted: false });
      }
      if (foreignRoot && requesterActionRole
        && (!admittedRootEffect || requesterModelLoad && admittedRootEffect !== request.actionId
          || !params.operationContext || !params.executeProviderForAccount)) {
        const error = createProviderErrorV1('provider_authorization_changed', { machineId });
        return request.actionId === 'providers.binding.status'
          ? { status: 'grant_stale', error }
          : { status: 'error', error };
      }
      const requesterAction = params.executeProviderForAccount
        && !usesNativeCredentialSource
        && (requesterActionRole || request.actionId === 'providers.models.refresh' && 'connectionId' in request.input);
      if (requesterModelLoad && requesterAction && readForeignRequesterRootRole(context)
        && request.actionId === PROVIDER_MODEL_LOAD_ACTION_ID_BY_OPERATION_V1.cancel) {
        return params.executeProviderForAccount!(request, context);
      }
      if (params.operationContext && (requesterProjection || requesterAction)) {
        // The connection the requester selected on their own device is this operation's whole catalog.
        const catalog = params.operationContext.selectedProviderConnection ? null
          : await prepareProviderConnectionsCatalogForCli({ expectedScopeKey: scopeKey,
            operationContext: params.operationContext, signal: context.signal });
        if (catalog && catalog.status !== 'ready') {
          const error = createProviderErrorV1('provider_catalog_unavailable', { machineId });
          return request.actionId === 'providers.binding.status'
            ? { status: 'incompatible', error }
            : { status: 'error', error };
        }
        // The dispatch owner routes here only with the operand's exact Machine.
        if (isProviderBatchActionRequestV1(request) || isProviderModelLoadActionRequestV1(request)
          || request.actionId === 'providers.connections.describe' || request.actionId === 'providers.connections.enabled.set'
          || request.actionId === 'providers.models.list') {
          return params.executeProviderForAccount!(request, context);
        }
        if (request.actionId === 'providers.binding.status' && 'selection' in request.input) {
          return params.executeProviderForAccount!({ actionId: request.actionId, input: request.input }, context);
        }
        if (request.actionId === 'providers.probe') {
          return params.executeProviderForAccount!({ actionId: request.actionId, input: { ...request.input, machineId } }, context);
        }
        if (request.actionId === 'providers.models.refresh' && 'connectionId' in request.input) {
          return params.executeProviderForAccount!({ actionId: request.actionId, input: { ...request.input, machineId } }, context);
        }
        if (request.actionId === PROVIDER_USAGE_REFRESH_ACTION_ID_V1 && 'connectionId' in request.input) {
          return params.executeProviderForAccount!({ actionId: request.actionId, input: { ...request.input, machineId } }, context);
        }
        if ((request.actionId === 'providers.models.projection' || request.actionId === 'providers.models.refresh') && !('connectionId' in request.input)) {
          return params.projectModelsForAccount!({ ...request.input, machineId }, context);
        }
      }
      return params.callMachineAction({
      machineId, serverId: params.serverId, method, request: request.input, signal: context.signal,
      authority: context.authority, authorization: context.rpcSessionAuthorization,
      context, effectActionId: resolveProviderActionRpcEffectV1(method,
        context.externalActionExecutionAuthorization?.binding.actionId ?? request.actionId) ?? request.actionId, exactMachine: true,
      ...(operationTimeoutMs === null ? { timeoutMs: null } : {}),
      });
    },
    setDefault: async (input, context) => setDefaultProviderModelSelection({ credentials: params.credentials, ...input, signal: context.signal }),
    account: createCliAccountProviderActionExecuteV1(params),
  });
  return (request, context) => runWithServerHttpBaseUrl(params.serverHttpBaseUrl, async () => {
    context.signal?.throwIfAborted();
    if (context.serverId && !await isServerProfileHomeIdentity(params.serverId, context.serverId)) {
      throw Object.assign(new Error('server_scope_mismatch'), { code: 'server_scope_mismatch' });
    }
    return execute(request, context);
  });
}
