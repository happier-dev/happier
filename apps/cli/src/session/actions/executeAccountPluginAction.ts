import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { isHostAdmittedReviewedChildPolicyV1, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import type { ActionExecuteResult, ActionId } from '@happier-dev/protocol';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { evaluateInputPredicate } from '@happier-dev/protocol/inputs/inputPredicates';
import { UiContributedActionExecuteRequestV1Schema } from '@happier-dev/protocol/plugins/actions/clientInvocationV1';
import { readActionPrincipalAccountId, readClientActionRequesterRefusal } from './actionPrincipalAccount';
import { retainAdmittedClientActionParent } from './admittedClientActionChildren';
import { randomUUID } from 'node:crypto';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseQualifiedPluginActionId, type QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountExecutionRuntime, type AccountExecutionRuntime, type AccountExecutionRuntimeInput, type RetainedAccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import { readPluginActionExecutionReference, type CurrentProcessPluginActionExecutionAttempt } from './createDaemonPluginActionExecutor';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker,
  createCommittedContributedActionSchemaReader, createRegistryInputTypeDeps,
  listRuntimeContributedActionDefinitions, projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { WorkflowActionApprovalContext } from '@/daemon/workflows/actionApproval';
import { createCredentialedTargetActionCurrentIntent } from './approvals/credentialedTargetActionCurrentIntent';
import { ensureCliActionPolicySettings } from './ensureCliActionPolicySettings';
import type { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import type { CliActionExactHomeTarget } from './createCliActionDeps';
import axios from '@/api/client/credentialAxios';
import { readCurrentMountedAccountPluginExecutionSelectionWithIntent } from '@/plugins/runtime/readAccountPluginExecutionSelection';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { readCurrentPluginRegistryEnablement } from '@/plugins/store/registry/currentState';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/merged';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import { readRequesterAccountActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { hasAdmittedRequesterApiTokenContentCustody } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readRestrictedDeploymentTeamPickerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { canUseLocalRuntimeAccount, isCustodianRequesterAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readCliPluginActionDiscovery } from './cliPluginActionDiscoveryScope';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

/** The one text for `authorityChanged`; it covers several causes, so it names none of them. */
const AUTHORITY_CHANGED_MESSAGE = 'This request\u2019s sign-in no longer matches this computer\u2019s Account. Sign in again or use a token from that Account, then retry.';

type AccountPluginActionRuntimeRequest = Readonly<{
  host: Pick<Parameters<typeof createCliActionExecutorHarness>[0], 'credentials'
    | 'savedSecretOperationContext' | 'isCredentialCurrent' | 'happyHomeDir' | 'resolveServerFeaturesSnapshot'
    | 'runtimeActionMachineId' | 'serverIdentityId' | 'onApprovalRequested'
    | 'externalActionMachineRequestPrivateKey' | 'externalActionMachineInstallationId'>
      & Readonly<{ executeInvokingUiAction?: import('@/plugins/runtime/invocation/actions/executeContributedAction').ClientContributedActionExecutor }>
      & Pick<AccountExecutionRuntimeInput, 'executeTeamCredentialBrokerAction'> & CliActionExactHomeTarget;
  actionId: string;
  input: unknown;
  context?: RpcActionExecutorContext;
  detachedAgent?: true;
  accountRuntime?: RetainedAccountExecutionRuntime;
  inheritedInvocation?: NonNullable<Parameters<typeof createCommittedContributedActionInvoker>[0]>['inheritedInvocation'];
}>;

type AccountPluginActionRequest = AccountPluginActionRuntimeRequest & Readonly<{
  deps: ActionExecutorDeps;
  resolveContext?: ReturnType<typeof createCliActionExecutorHarness>['resolveContext'];
}>;
type AccountActionInvoker = NonNullable<ActionExecutorDeps['invokeContributedAction']>;
type AccountActionInvokerOptions = NonNullable<Parameters<typeof createCommittedContributedActionInvoker>[0]>;

export function executeAccountPluginAction(params: AccountPluginActionRequest): Promise<CurrentProcessPluginActionExecutionAttempt> {
  return withAccountPluginActionRuntime(params,
    (runtime, credentials, requester, context) => executeInAccountRuntime({ ...params, ...(context ? { context } : {}) }, runtime, credentials, requester));
}

/** A followed log keeps reading after its call returned, so closing it closes the runtime it reads from. */
function lendRuntimeToFollow(context: RpcActionExecutorContext | undefined, runtime: AccountExecutionRuntime) {
  const close = () => runtime.registry.dispose();
  const logs = context?.machineServiceLogsResource;
  const observation = logs?.observation;
  if (!observation) return { context, settle: close };
  let followed = false;
  return {
    context: { ...context, machineServiceLogsResource: { ...logs, observation: { ...observation,
      accept(subscription: Parameters<typeof observation.accept>[0]) {
        followed = true;
        observation.accept({ async dispose() {
          try { await subscription.dispose(); } finally { await close(); }
        } });
      } } } },
    settle: async () => { if (!followed) await close(); },
  };
}

/** Reads one contract page by page from one admitted Account runtime, never composing it again per page. */
export async function readAccountPluginActionSpec<T>(
  { actionId, ...request }: Omit<AccountPluginActionRequest, 'input'>,
  complete: (readPage: (input: Readonly<{ id: string; includeOutputSchema: boolean; schemaPath?: string }>) => Promise<ActionExecuteResult>) => Promise<T>,
): Promise<{ matched: false } | { matched: true; result: { ok: true; result: T } | Extract<ActionExecuteResult, { ok: false }> }> {
  const read = { ...request, actionId: 'action.spec.get' as const };
  const attempt = await withAccountPluginActionRuntime({ ...read, input: { id: actionId } },
    async (runtime, credentials, requesterOperation) => ({ spec: await complete(async input => {
      const page = await executeInAccountRuntime({ ...read, input }, runtime, credentials, requesterOperation);
      return page.matched ? page.result
        : { ok: false, errorCode: 'plugin_action_handler_missing', error: 'plugin_action_handler_missing' };
    }) }),
    undefined,
    async (manifest, declaration, custodyId, requester) => ({ spec: await complete(async input => {
      const definition = projectDaemonContributedActionDefinition(manifest, declaration);
      const list = Object.assign(
        (selection?: Readonly<{ id?: string }>) => (!selection || selection.id === definition.id ? [definition] : []),
        {
          resolveExact: (id: string) => (id === definition.id
            ? { status: 'available' as const, definition }
            : { status: 'unknown' as const }),
        },
      );
      const requesterActionsSettings = requester
        ? normalizeActionsSettingsV1(requester.accountSettingsContext
          ? requester.savedSecretOperationContext.readSnapshot()?.settings.actionsSettingsV1
          : createWithheldRequesterAccountSettings(requester.credentials,
            requester.accountEncryptionCurrentness.settingsVersion ?? 0).settings.actionsSettingsV1)
        : undefined;
      const inputTypes = manifest.contributes.inputTypes ?? [];
      const executor = createActionExecutor({
        ...request.deps,
        ...(requesterActionsSettings ? { readActionsSettings: () => requesterActionsSettings } : {}),
        resolveInputType: async (typeIdentity, typeContext) => {
          typeContext.signal?.throwIfAborted();
          if (typeIdentity.pluginId !== manifest.id) return null;
          const candidates = inputTypes.filter(entry => entry.id === typeIdentity.localId);
          return candidates.length === 1
            ? { identity: typeIdentity, occurrenceId: custodyId, definition: candidates[0]! }
            : null;
        },
        listContributedActionDefinitions: list,
        readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
      });
      const context = request.resolveContext ? request.resolveContext(request.context, 'action.spec.get') : request.context;
      return await executor.execute('action.spec.get', input,
        requesterActionsSettings ? { ...context, actionsSettings: requesterActionsSettings } : context);
    }) }));
  if ('spec' in attempt) return { matched: true, result: { ok: true, result: attempt.spec } };
  if (!attempt.matched) return { matched: false };
  if (attempt.result.ok) throw new Error('invalid_action_spec_read');
  return { matched: true, result: attempt.result };
}

/** The executor already admitted and claimed the replay. Reopen its Account handler. */
export function replayAccountPluginAction(host: AccountPluginActionRuntimeRequest['host'],
  invocation: Parameters<AccountActionInvoker>[0]): Promise<CurrentProcessPluginActionExecutionAttempt> {
  const { action, input, context } = invocation;
  const hostAccountId = host.credentials ? readAccountIdFromToken(host.credentials.token) : null;
  if (!readRequesterAccountActionContext(context.externalActionExecutionAuthorization)
    && typeof context.runtimeAccountId === 'string' && context.runtimeAccountId.length > 0
    && context.runtimeAccountId !== hostAccountId) {
    return Promise.resolve({ matched: true, result: { ok: false, errorCode: 'authorityChanged', error: AUTHORITY_CHANGED_MESSAGE } });
  }
  return withAccountPluginActionRuntime({ host, actionId: ACTION_INVOKE_ACTION_ID_V1, input: { action, input }, context },
    async (runtime, credentials) => ({
      matched: true, result: await createAccountActionInvoker(runtime, {
        requestCurrentIntent: createCredentialedTargetActionCurrentIntent(credentials, { onApprovalRequested: host.onApprovalRequested }),
      })(invocation),
    }));
}

/** Machine placement must be positively declared before a routed Account call falls through. */
export function readRoutedAccountPluginActionResult(attempt: CurrentProcessPluginActionExecutionAttempt) {
  if (attempt.matched) return attempt.result;
  if (!attempt.accountSelectionUnavailable || attempt.executionPlacement === 'machine') return null;
  return { ok: false as const, errorCode: 'plugin_action_execution_placement_unavailable', error: 'plugin_action_execution_placement_unavailable' };
}

function createAccountActionInvoker({ registry, purposeRuntime }: AccountExecutionRuntime,
  options: Pick<AccountActionInvokerOptions, 'inheritedInvocation' | 'requestCurrentIntent' | 'accountKeyMissing'>): AccountActionInvoker {
  return createCommittedContributedActionInvoker({
    ...options,
    acquireRuntimeRegistryLease: async () => ({ registry, source: 'ephemeral', durableRevision: -1, release: async () => {} }),
    ...(purposeRuntime ? { managedProviderOperationAuthority: createManagedProviderOperationAuthority({
      purposeBindingOwner: purposeRuntime.purposes,
    }) } : {}),
  });
}

/** Private declaration read for trigger admission. The public Action spec omits the subject schema. */
export async function readAccountPluginActionDefinition(host: AccountPluginActionRuntimeRequest['host'],
  id: QualifiedPluginActionId, context?: ActionExecutorContext): Promise<ActionDefinitionV1 | null> {
  const resolved = await withAccountPluginActionRuntime({ host, actionId: 'action.spec.get', input: { id }, ...(context ? { context } : {}) },
    ({ registry }) => ({ definition: listRuntimeContributedActionDefinitions(registry, { id })[0] ?? null }),
    (manifest, declaration) => ({ definition: projectDaemonContributedActionDefinition(manifest, declaration) }));
  return 'definition' in resolved ? resolved.definition : null;
}

/** A Session signs the calls of its own Runs. When it runs as this computer's Account, its signature isn't another caller's; the binding check decides about it. */
function withoutOwnSessionActionRoot(context: RpcActionExecutorContext): RpcActionExecutorContext {
  const root = context.externalActionExecutionAuthorization?.binding;
  if (!root?.sessionActionOrigin || !('authentication' in root) || root.accountId !== root.custodianAccountId) return context;
  const { externalActionExecutionAuthorization: _root, sessionActionOrigin: _origin, ...rest } = context;
  return rest;
}

/** Selects Account custody for both invocation and host-private declaration reads. */
export async function withAccountPluginActionRuntime<T extends CurrentProcessPluginActionExecutionAttempt | { definition: ActionDefinitionV1 | null } | { spec: unknown }>(
  params: AccountPluginActionRuntimeRequest,
  useRuntime: (runtime: AccountExecutionRuntime, credentials: StoredCredentials, requester?: RequesterAccountActionContext,
    context?: RpcActionExecutorContext) => T | Promise<T>,
  readDaemonDeclaration?: (manifest: PluginPortableReleaseManifestV1,
    declaration: PluginPortableReleaseManifestV1['contributes']['actions'][number]) => T,
  readAccountDeclaration?: (
    manifest: PluginPortableReleaseManifestV1,
    declaration: PluginPortableReleaseManifestV1['contributes']['actions'][number],
    custodyId: string,
    requester?: RequesterAccountActionContext,
  ) => T | Promise<T>,
): Promise<T | CurrentProcessPluginActionExecutionAttempt> {
  const hostCredentials = params.host.credentials;
  const hostServerUrl = params.host.serverHttpBaseUrl;
  if (!hostCredentials || !hostServerUrl) return { matched: false };
  const serverId = params.host.serverId;
  const identity = readPluginActionExecutionReference(params.actionId, params.input);
  const pluginId = identity?.pluginId;
  const localId = identity?.localId;
  // Discovery and invocation use the incumbent catalog; Account custody never
  // permits evaluating a Machine handler from these bytes.
  const search = params.actionId === 'action.spec.search';
  if (!pluginId && !search) return { matched: false };
  if (params.context?.signal?.aborted) return { matched: true,
    result: { ok: false, errorCode: 'cancelled', error: 'cancelled' } };
  if (params.accountRuntime) {
    return await useRuntime(await params.accountRuntime.read(), hostCredentials, undefined, params.context);
  }
  if (params.host.isCredentialCurrent && !await params.host.isCredentialCurrent()) return { matched: true,
    result: { ok: false, errorCode: 'plugin_action_generation_retired', error: 'plugin_action_generation_retired' } };
  const unavailableSource = (error: unknown): null => {
    params.context?.signal?.throwIfAborted();
    // Source transport failure grants nothing. The existing dispatcher must
    // independently prove current Machine placement before it can proceed.
    if (axios.isAxiosError(error) && (!error.response || error.response.status === 404 || error.response.status === 501)) return null;
    throw error;
  };
  const detachedContext = params.detachedAgent ? params.context : undefined;
  const authorization = params.context?.externalActionExecutionAuthorization ?? detachedContext?.callerInputAuthorization;
  const requester = readRequesterAccountActionContext(authorization) ?? undefined;
  const requesterOperation = requester?.savedSecretOperationContext;
  const authorityChanged = { matched: true as const,
    result: { ok: false as const, errorCode: 'authorityChanged', error: AUTHORITY_CHANGED_MESSAGE } };
  const admittedBinding = authorization?.binding;
  if (detachedContext) {
    const accountId = readAccountIdFromToken((requesterOperation?.credentials ?? hostCredentials).token);
    const home = detachedContext.serverIdentityId ?? detachedContext.serverId;
    if ((home && home !== params.host.serverIdentityId && home !== serverId)
      || (detachedContext.expectedAccountId && detachedContext.expectedAccountId !== accountId)
      || (!requesterOperation && !await canUseLocalRuntimeAccount(withoutOwnSessionActionRoot(detachedContext), accountId, serverId))) return authorityChanged;
  }
  if (requesterOperation && admittedBinding) {
    const hostAccountId = readAccountIdFromToken(hostCredentials.token);
    // The Account executor can be bound to the requester or to the installed
    // custodian named by this admission. Home transport aliases can differ.
    if (admittedBinding.serverIdentityId !== params.host.serverIdentityId
      || readAccountIdFromToken(requesterOperation.credentials.token) !== admittedBinding.accountId
      || (hostAccountId !== admittedBinding.accountId && hostAccountId !== admittedBinding.custodianAccountId)) return authorityChanged;
  }
  const hostAccountId = readAccountIdFromToken(hostCredentials.token);
  const hostServerIdentityId = typeof params.host.serverIdentityId === 'string' && params.host.serverIdentityId.length > 0
    ? params.host.serverIdentityId : null;
  const bindingAccountId = typeof admittedBinding?.accountId === 'string' && admittedBinding.accountId.length > 0
    ? admittedBinding.accountId : null;
  const bindingServerIdentityId = typeof admittedBinding?.serverIdentityId === 'string' && admittedBinding.serverIdentityId.length > 0
    ? admittedBinding.serverIdentityId : null;
  const httpProjection = authorization?.requesterHttpProjection;
  const restrictedTeamPicker = admittedBinding && readRestrictedDeploymentTeamPickerV1(admittedBinding)
    && hostAccountId === admittedBinding.custodianAccountId
    && admittedBinding.machineId === (params.host.runtimeActionMachineId ?? params.context?.defaultSessionMachineId)
    && params.context?.externalActionTarget?.kind === 'machine'
    && params.context.externalActionTarget.machineId === admittedBinding.machineId
    && httpProjection;
  if (!requesterOperation && admittedBinding) {
    if (!hostAccountId || !bindingAccountId || (hostAccountId !== bindingAccountId && !restrictedTeamPicker)
      || !hostServerIdentityId || !bindingServerIdentityId || hostServerIdentityId !== bindingServerIdentityId
      || (httpProjection && (httpProjection.accountId !== bindingAccountId || httpProjection.serverIdentityId !== bindingServerIdentityId
        || !await httpProjection.isCurrent()))) {
      return authorityChanged;
    }
  }
  const credentials = requesterOperation?.credentials ?? hostCredentials;
  const serverHttpBaseUrl = requesterOperation?.serverHttpBaseUrl ?? hostServerUrl;
  // A Session's channel carries its owner's own calls and a collaborator's. The Machine
  // admission names the caller; only this Account's own call may use its connected accounts.
  const sharedSessionCall = Boolean(params.context?.rpcSessionAuthorization)
    && (hostAccountId === null || !isCustodianRequesterAdmission({
      accountId: hostAccountId, machineAdmission: params.context?.machineAdmission }));
  const sharedIngressWithoutRequester = !requesterOperation
    && Boolean(params.context?.externalActionCredential || sharedSessionCall || restrictedTeamPicker);
  const capturedOperation = requesterOperation ?? (sharedIngressWithoutRequester ? undefined : params.host.savedSecretOperationContext);
  // The Account Action and its nested host Actions share the Home Settings scope.
  return await runWithServerHttpBaseUrl({ serverId, serverApiUrl: serverHttpBaseUrl }, async () => {
    // A received invocation retains its admitted Account holder. Ordinary
    // local ingress establishes its own explicit credential's policy first.
    // A call without the Account's keys keeps the daemon's: it cannot open the Settings it would load.
    if (!capturedOperation && !credentials.encryptionUnavailable) await ensureCliActionPolicySettings(credentials, serverHttpBaseUrl);
    params.context?.signal?.throwIfAborted();
    const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
    const isCurrent = () => !params.context?.signal?.aborted
      && (capturedOperation !== undefined || lifetime === getActiveAccountSettingsSnapshotLifetimeToken());
    // Foreign invocations carry requester custody without carrying private Settings.
    const isDiscoveryCurrent = async () => isCurrent()
      && (!capturedOperation || await capturedOperation.isCurrent(params.context?.signal));
    if (!search && pluginId) {
      // Discovery's Account custody owns bundled declarations too. A Machine
      // development source must not replace the Account catalog's declaration.
      const discoveryScope = !authorization && !params.context?.externalActionCredential
        && !params.context?.rpcSessionAuthorization && !params.context?.causalPermissionAuthority
        && (!params.context?.actionCaller || params.context.actionCaller.kind === 'host')
        && params.context?.surface === 'cli'
        && (params.actionId === 'action.spec.get' || params.actionId === ACTION_INVOKE_ACTION_ID_V1)
        ? readCliPluginActionDiscovery(params.context.actionRequestId) : undefined;
      const previous = discoveryScope?.placement;
      const reusable = previous && previous.pluginId === pluginId && previous.localId === localId
        && previous.token === credentials.token && previous.serverHttpBaseUrl === serverHttpBaseUrl
        && previous.lifetime === lifetime
        && (params.actionId === 'action.spec.get' || previous.machine);
      if (discoveryScope && params.actionId === ACTION_INVOKE_ACTION_ID_V1) delete discoveryScope.placement;
      const selectionRead = reusable
        ? { selection: previous.selection, intent: null }
        : await readCurrentMountedAccountPluginExecutionSelectionWithIntent({ pluginId,
          runtime: { credentials, serverHttpBaseUrl, isCurrent: isDiscoveryCurrent },
          ...(params.context?.signal ? { signal: params.context.signal } : {}) }, 'local-action-placement')
          .catch(unavailableSource);
      const selection = selectionRead?.selection ?? null;
      if (!await isDiscoveryCurrent()) return { matched: true, result: { ok: false,
        errorCode: 'plugin_action_generation_retired', error: 'plugin_action_generation_retired' } };
      if (!selection) {
        const resolvedAction = identity
          ? readResolvedActionContribution(await resolveMergedContributionRegistry(), identity)
          : null;
        const execution = resolvedAction?.admittedTarget?.declaration?.execution;
        return { matched: false, accountSelectionUnavailable: true,
          ...(execution?.target === 'daemon' ? { executionPlacement: 'machine' as const }
            : execution?.target === 'client' ? { executionPlacement: 'client' as const } : {}) };
      }
      if (selection.kind === 'unavailable' && selection.code !== 'plugin_account_execution_unavailable') return {
        matched: true, result: { ok: false, errorCode: selection.code, error: selection.code } };
      // Only a positive Machine/client declaration supplies non-Account placement
      // for reviewed child routing. It never selects Account execution custody.
      const resolvedAction = selection.kind !== 'available' && identity
        ? readResolvedActionContribution(await resolveMergedContributionRegistry({
          ...(params.host.happyHomeDir ? { happyHomeDir: params.host.happyHomeDir } : {}),
        }), identity) : null;
      const declaration = selection.kind === 'available'
        ? selection.manifest.contributes.actions.find(action => action.id === localId)
        : resolvedAction?.admittedTarget?.declaration;
      // The selected release owns trigger metadata. A daemon handler still
      // executes only through Machine admission.
      if (readDaemonDeclaration && selection.kind === 'available' && declaration?.execution.target === 'daemon') {
        return readDaemonDeclaration(selection.manifest, declaration);
      }
      const execution = declaration?.execution;
      if (discoveryScope && params.actionId === 'action.spec.get' && localId
        && execution?.target === 'daemon') {
        // The dispatch owner confirms the returned Machine descriptor before
        // this observation can be reused for the corresponding invocation.
        discoveryScope.placement = { pluginId, localId, selection, lifetime, machine: reusable ? previous.machine : false,
          token: credentials.token, serverHttpBaseUrl };
      }
      if (selection.kind !== 'available' || typeof execution !== 'object' || execution === null || !('target' in execution)
        || execution.target !== 'account') return { matched: false, accountSelectionUnavailable: true,
          ...(typeof execution === 'object' && execution !== null && 'target' in execution
            && (execution.target === 'daemon' || execution.target === 'client')
            ? { executionPlacement: execution.target === 'daemon' ? 'machine' as const : 'client' as const } : {}) };
      if (readAccountDeclaration && declaration && execution.target === 'account') {
        if (!selectionRead?.intent?.projectScope && declaration.availability === undefined
          && !declaration.hostAccess?.length) {
          const machineEnablement = !selection.release
            ? (await readCurrentPluginRegistryEnablement(resolvePluginStorePaths({
              ...(params.host.happyHomeDir ? { happyHomeDir: params.host.happyHomeDir } : {}),
            })))?.bundledPluginEnabledById?.[pluginId]
            : undefined;
          if (machineEnablement !== false) {
            return await readAccountDeclaration(selection.manifest, declaration, selection.custodyId, requester);
          }
        }
      }
    }
    const snapshot = capturedOperation ? null : getActiveAccountSettingsSnapshot();
    // Retain the admitted Account lifetime. Home remains responsible for
    // accepting the captured credential on each request after local rotation.
    // Shared ingress can only use its own captured operation.
    const sameAccountSignedAuthorization = Boolean(
      admittedBinding
      && !('grant' in admittedBinding)
      && hostAccountId !== null
      && bindingAccountId !== null
      && hostAccountId === bindingAccountId
      && hostServerIdentityId !== null
      && bindingServerIdentityId !== null
      && hostServerIdentityId === bindingServerIdentityId
      && (!httpProjection || (httpProjection.accountId === bindingAccountId && httpProjection.serverIdentityId === bindingServerIdentityId))
      && !params.context?.externalActionCredential
      && !params.context?.rpcSessionAuthorization,
    );
    const sameAccountApiTokenAuthorization = Boolean(
      admittedBinding
      && 'credentialId' in admittedBinding
      && hostAccountId !== null
      && bindingAccountId !== null
      && hostAccountId === bindingAccountId
      && admittedBinding.custodianAccountId === bindingAccountId
      && hostServerIdentityId !== null
      && bindingServerIdentityId !== null
      && hostServerIdentityId === bindingServerIdentityId
      && httpProjection !== undefined
      && httpProjection.accountId === bindingAccountId
      && httpProjection.serverIdentityId === bindingServerIdentityId
      && authorization?.requesterAccountProjection?.accountId === bindingAccountId
      && hasAdmittedRequesterApiTokenContentCustody(authorization)
      && (!params.context?.externalActionCredential || params.context.externalActionCredential.accountId === bindingAccountId)
      && !params.context?.rpcSessionAuthorization,
    );
    const operationContext = capturedOperation ?? (
      ((!params.context?.externalActionExecutionAuthorization
          && !params.context?.externalActionCredential && !sharedSessionCall)
        || sameAccountSignedAuthorization
        || sameAccountApiTokenAuthorization)
      && snapshot?.scopeKey === resolveAccountSettingsScopeKey(credentials)
      ? createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl,
        isCurrent: async () => isCurrent()
          && (!sameAccountApiTokenAuthorization
            || Boolean(await httpProjection?.isCurrent() && await authorization?.requesterAccountProjection?.isCurrent())) }) : undefined);
    if (!requesterOperation && operationContext && (operationContext.credentials.token !== hostCredentials.token
      || normalizeServerHttpBaseUrl(operationContext.serverHttpBaseUrl) !== normalizeServerHttpBaseUrl(hostServerUrl))) {
      return authorityChanged;
    }
    const isCredentialCurrent = async () => isCurrent()
      && (!operationContext || await operationContext.isCurrent(params.context?.signal));
    const explicitMachineId = params.host.runtimeActionMachineId
      ?? (params.context?.externalActionTarget?.kind === 'machine' ? params.context.externalActionTarget.machineId : undefined)
      ?? params.context?.executionRunTargetMachineId;
    const machineId = explicitMachineId ?? params.context?.defaultSessionMachineId;
    const serverIdentityId = (requesterOperation ? admittedBinding?.serverIdentityId : bindingServerIdentityId ?? params.context?.serverIdentityId) ?? params.host.serverIdentityId;
    const scopedPluginIds = !search && pluginId && params.actionId === 'action.spec.get' ? [pluginId] : undefined;
    const acquireRuntime = () => resolveAccountExecutionRuntime({
      executeTeamCredentialBrokerAction: params.host.executeTeamCredentialBrokerAction,
      ...(scopedPluginIds ? { pluginIds: scopedPluginIds } : {}),
      externalActionHomeBinding: {
        serverId,
        ...(params.host.serverIdentityId ? { serverIdentityId: params.host.serverIdentityId } : {}),
        ...(params.host.externalActionMachineRequestPrivateKey
          ? { externalActionMachineRequestPrivateKey: params.host.externalActionMachineRequestPrivateKey } : {}),
        ...(params.host.externalActionMachineInstallationId
          ? { externalActionMachineInstallationId: params.host.externalActionMachineInstallationId } : {}),
      },
      ...(params.host.happyHomeDir ? { happyHomeDir: params.host.happyHomeDir } : {}),
      ...(params.context?.signal ? { signal: params.context.signal } : {}),
      ...(params.host.resolveServerFeaturesSnapshot ? { resolveServerFeaturesSnapshot: params.host.resolveServerFeaturesSnapshot } : {}),
      accountExecution: { credentials, serverUrl: serverHttpBaseUrl, isCurrent, isCredentialCurrent,
        ...(operationContext ? { savedSecretOperationContext: operationContext } : {}),
        serverId,
        ...(serverIdentityId ? { serverIdentityId } : {}),
        ...(machineId ? { machineId } : {}),
        ...(explicitMachineId ? { explicitMachineId } : {}),
        ...(params.host.runtimeActionMachineId ? { hostMachineId: params.host.runtimeActionMachineId } : {}) },
    }).catch(unavailableSource);
    // A non-search call reaches runtime construction only after its exact
    // current declaration selected Account execution. Losing that source does
    // not turn the invocation into an independently admitted Machine Action.
    const accountHandlerUnavailable = { matched: true as const, result: { ok: false as const,
      errorCode: 'plugin_action_handler_missing', error: 'plugin_action_handler_missing' } };
    const runtime = await acquireRuntime();
    if (!runtime) return search ? { matched: false } : accountHandlerUnavailable;
    const lent = lendRuntimeToFollow(params.context, runtime);
    let retired: { attempt: CurrentProcessPluginActionExecutionAttempt; pluginId: string; custodyId: string };
    try {
      const attempt = await useRuntime(runtime, credentials, requester, lent.context);
      if ('definition' in attempt || 'spec' in attempt || !attempt.matched || attempt.result.ok || attempt.result.errorCode !== 'plugin_action_generation_retired'
        || attempt.result.effectAttempted !== false || !pluginId || params.actionId !== 'action.invoke'
        || params.inheritedInvocation || params.context?.expectedContributedActionOccurrenceId !== undefined
        || (params.input && typeof params.input === 'object' && 'expectedContributorOccurrenceId' in params.input)) return attempt;
      const reviewed = readHostReviewedChildOperationV1(params.context, params.actionId, params.input);
      if (!isHostAdmittedReviewedChildPolicyV1(reviewed, params.actionId, params.input)) return attempt;
      const selection = runtime.registry.readAccountExecutionSelection?.(pluginId);
      if (selection?.kind !== 'available') return attempt;
      retired = { attempt, pluginId, custodyId: selection.custodyId };
    } finally { await lent.settle(); }

    // The first child never entered its handler. Reopen custody under the same
    // parent and operands and let normal Action admission decide the child again.
    if (!await isCredentialCurrent()) return retired.attempt;
    const replacement = await acquireRuntime();
    const relent = replacement && lendRuntimeToFollow(params.context, replacement);
    try {
      const selection = replacement?.registry.readAccountExecutionSelection?.(retired.pluginId);
      if (!replacement || !relent || selection?.kind !== 'available') {
        const code = selection?.kind === 'unavailable' ? selection.code : 'plugin_account_execution_unavailable';
        return { matched: true, result: { ok: false, errorCode: code, error: code, effectAttempted: false } };
      }
      if (selection.custodyId === retired.custodyId) return retired.attempt;
      return await useRuntime(replacement, credentials, requester, relent.context);
    } finally { await relent?.settle(); }
  });
}

/** Retained and one-shot hosts share the canonical contributed Action admission. */
async function executeInAccountRuntime(params: Parameters<typeof executeAccountPluginAction>[0],
  { registry, purposeRuntime }: AccountExecutionRuntime, credentials: StoredCredentials,
  requester?: RequesterAccountActionContext): Promise<CurrentProcessPluginActionExecutionAttempt> {
  const identity = readPluginActionExecutionReference(params.actionId, params.input);
  const pluginId = identity?.pluginId;
  const search = params.actionId === 'action.spec.search';
  const selection = pluginId ? registry.readAccountExecutionSelection?.(pluginId) : null;
  if (selection?.kind === 'unavailable' && selection.code !== 'plugin_account_execution_unavailable') return { matched: true,
    result: { ok: false, errorCode: selection.code, error: selection.code } };
  const selectedAction = identity ? readResolvedActionContribution(registry.contributes, identity) : null;
  if (!search && !(typeof selectedAction?.definition.execution === 'object'
    && selectedAction.definition.execution !== null && 'target' in selectedAction.definition.execution
    && selectedAction.definition.execution.target === 'account')) return params.accountRuntime ? { matched: false } : { matched: true, result: { ok: false,
    errorCode: 'plugin_action_handler_missing', error: 'plugin_action_handler_missing' } };
  if (params.context?.prepareContributedToolInput && parseQualifiedPluginActionId(params.actionId)) {
    const definition = listRuntimeContributedActionDefinitions(registry, { id: params.actionId as QualifiedPluginActionId })[0];
    if (!definition) return { matched: true, result: { ok: false, errorCode: 'action_disabled', error: 'Action is unavailable' } };
    const { prepareContributedToolInput, ...context } = params.context;
    const prepared = prepareContributedToolInput(definition);
    if (!prepared.ok) return { matched: true, result: prepared };
    params = { ...params, input: prepared.input, context };
  }
  // This is an execution placement transfer. The answering App owns ordinary
  // Action admission, so a matching Agent request never executes here first.
  const execution = selectedAction?.admittedTarget?.declaration.execution;
  const origin: WorkflowActionApprovalContext | undefined = params.context;
  const caller = origin?.actionCaller;
  const workflowInvocation = caller?.kind === 'workflowRun'
    && (params.actionId === ACTION_INVOKE_ACTION_ID_V1 || parseQualifiedPluginActionId(params.actionId) !== null);
  const sessionHandoff = caller?.kind === 'session' && !origin?.bypassApprovals && !origin?.expectedContributedActionOccurrenceId
    && !origin?.externalActionExecutionAuthorization && !origin?.externalActionCredential
    && !origin?.hostReviewedChild && !params.inheritedInvocation;
  if (execution?.target === 'account' && execution.invokingUi && execution.agentInvokingUi
    && origin?.surface === 'agent' && origin.authority === 'account_automation'
    && (workflowInvocation || sessionHandoff) && identity) {
    const invocation = params.actionId === 'action.invoke' ? ActionInvokeInputSchema.safeParse(params.input) : undefined;
    const actionInput = invocation?.success ? invocation.data.input : params.input;
    if ((invocation === undefined || invocation.success) && evaluateInputPredicate(execution.agentInvokingUi.when, actionInput)) {
      const requesterRefusal = readClientActionRequesterRefusal(origin);
      if (requesterRefusal) return { matched: true, result: { ...requesterRefusal, effectAttempted: false } };
      const principalAccountId = readActionPrincipalAccountId(origin);
      const execute = params.host.executeInvokingUiAction;
      if (caller?.kind !== 'session' || !principalAccountId || !execute || selection?.kind !== 'available') {
        const code = 'plugin_action_client_target_unavailable';
        return { matched: true, result: { ok: false, errorCode: code, error: code, effectAttempted: false } };
      }
      const request = UiContributedActionExecuteRequestV1Schema.safeParse({
        v: 1, action: identity, input: actionInput, surface: 'agent',
        actionRequestId: origin.actionRequestId,
        expectedContributorOccurrenceId: selection.custodyId,
        invokingAccountAction: { accountId: principalAccountId, caller, callerPermissionMode: origin.callerPermissionMode,
          causalPermissionAuthority: origin.causalPermissionAuthority },
      });
      const expectedOccurrence = invocation?.data?.expectedContributorOccurrenceId;
      if (expectedOccurrence !== undefined && expectedOccurrence !== selection.custodyId) {
        const code = 'plugin_action_generation_retired';
        return { matched: true, result: { ok: false, errorCode: code, error: code, effectAttempted: false } };
      }
      if (!request.success || invocation?.data?.messageActionReference) {
        const code = 'plugin_action_input_invalid';
        return { matched: true, result: { ok: false, errorCode: code, error: code, effectAttempted: false } };
      }
      const executeChild = origin.executeOrdinaryChildAction;
      const preparation = execution.agentInvokingUi.preparation;
      const release = preparation && origin.actionRequestId && executeChild
        ? retainAdmittedClientActionParent(origin.actionRequestId, {
          accountId: principalAccountId, sessionId: caller.sessionId,
          executeChildAtMachine: async (actionId, input, targetMachineId) => {
            const child = ActionInvokeInputSchema.safeParse(input);
            if (actionId !== ACTION_INVOKE_ACTION_ID_V1 || !child.success || !child.data.expectedContributorOccurrenceId) {
              const code = 'invalid_action_input';
              return { ok: false, errorCode: code, error: code, effectAttempted: false };
            }
            const snapshot = await registry.readAccountMachineTargetedContributions?.({
              targetPluginId: identity.pluginId, ...preparation.point,
              machineId: targetMachineId, signal: origin.signal,
            });
            const action = child.data.action;
            const declared = snapshot?.contributions.some(contribution => contribution.operations.some(operation =>
              !operation.unavailable && operation.role === preparation.role
              && operation.action.pluginId === action.pluginId && operation.action.localId === action.localId
              && operation.contributor.occurrenceId === child.data.expectedContributorOccurrenceId));
            if (!declared) {
              const code = 'admission_unavailable';
              return { ok: false, errorCode: code, error: code, effectAttempted: false };
            }
            return executeChild(actionId, child.data, { actionRequestId: randomUUID(),
              externalActionTarget: { kind: 'machine', machineId: targetMachineId } });
          },
        }) : undefined;
      try {
        return { matched: true, result: await execute(request.data, {
          ...(origin.signal ? { signal: origin.signal } : {}),
          ...(invocation?.data?.clientId ? { clientId: invocation.data.clientId } : {}),
          principalAccountId,
        }) };
      } finally { release?.(); }
    }
  }
  // Nested schema and invocation reads borrow the containing runtime. Its
  // Session or one-shot owner disposes it after its own lifetime.
  const lease = { registry, source: 'ephemeral' as const, durableRevision: -1, release: async () => {} };
  const list = createCommittedContributedActionDefinitionLister({ tryAcquireRuntimeRegistryLease: () => lease });
  const requestCurrentIntent = createCredentialedTargetActionCurrentIntent(credentials, {
    onApprovalRequested: params.host.onApprovalRequested,
  });
  const approvalHold = origin?.workflowActionApprovalHold;
  // A foreign requester's Settings are withheld, so its Off and Ask choices are unknown rather than absent.
  const requesterActionsSettings = requester
    ? normalizeActionsSettingsV1(requester.accountSettingsContext
      ? requester.savedSecretOperationContext.readSnapshot()?.settings.actionsSettingsV1
      : createWithheldRequesterAccountSettings(requester.credentials,
        requester.accountEncryptionCurrentness.settingsVersion ?? 0).settings.actionsSettingsV1)
    : undefined;
  const executor = createActionExecutor({ ...params.deps,
    ...(requesterActionsSettings ? { readActionsSettings: () => requesterActionsSettings } : {}),
    ...createRegistryInputTypeDeps(registry),
    listContributedActionDefinitions: list,
    readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
    invokeContributedAction: createAccountActionInvoker({ registry, purposeRuntime }, {
      ...(credentials.encryption ? {} : { accountKeyMissing: true as const }),
      ...(params.inheritedInvocation ? { inheritedInvocation: params.inheritedInvocation } : {}),
      requestCurrentIntent: workflowInvocation && approvalHold && approvalHold.actionRequestId === origin?.actionRequestId
        ? async request => {
          const decision = await requestCurrentIntent({ ...request, onLiveApprovalRequested: async artifactId => {
            await approvalHold.onRequested(artifactId);
            await request.onLiveApprovalRequested?.(artifactId);
          } });
          if (decision.status === 'approved') approvalHold.onApproved?.();
          return decision;
        }
        : requestCurrentIntent,
    }),
  });
  // Generic Action tools pass qualified plugin ids; the shared executor
  // admits contributed calls through its canonical action.invoke wrapper.
  const action = parseQualifiedPluginActionId(params.actionId);
  const context = params.resolveContext ? params.resolveContext(params.context, params.actionId) : params.context;
  return { matched: true, result: await executor.execute(action ? 'action.invoke' : params.actionId as ActionId,
    action ? { action, input: params.input } : params.input,
    requesterActionsSettings ? { ...context, actionsSettings: requesterActionsSettings } : context) };
}
