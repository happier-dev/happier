import { randomUUID } from 'node:crypto';

import { DaemonContributionRegistryProjectionDescribeRequestSchema, DaemonContributionRegistryProjectionDescribeResponseSchema, DaemonPluginSettingsGetRequestSchema, DaemonPluginSettingsGetResponseSchema, DaemonPluginSettingsSetRequestSchema, DaemonPluginSettingsSetResponseSchema, DaemonPluginSecretDeleteRequestSchema, DaemonPluginSecretDeleteResponseSchema, DaemonPluginSecretStatusRequestSchema, DaemonPluginSecretStatusResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginSettingsAdministrationActionInputSchemasV1, PluginSettingsAdministrationActionOutputV1Schema, readDaemonPluginSecretConflictDetailsV1, resolvePluginSettingsAdministrationTargetV1 } from '@happier-dev/protocol/plugins/settingsAdministration';
import { createStablePluginSettingsModel, parsePluginSettingsFieldQualifiedId, projectPluginLeveledSettingDescriptorV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { LeveledActionSettingV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ACCOUNT_SETTING_ARTIFACTS } from '@happier-dev/protocol/account/settings/accountSettings';
import { ownsReleasedFlatAgentSettingV1, readReleasedFlatAgentSettingValueV1 } from '@happier-dev/protocol/account/settings/releasedFlatPluginSettings';
import { selectPluginAccountReleaseV1 } from '@happier-dev/protocol/plugins/availability';
import { readPluginSettingBoundValueV1, resolvePluginSettingBoundSetV1, resolvePluginSettingBoundResetV1 } from '@happier-dev/protocol/plugins/contributions/settings';
import type { PluginProjectedSettingsFieldV2, PluginProjectedSettingsV2, PluginSettingFieldV2, PluginSettingsContributionV2, PluginSettingsAdministrationActionIdV1, PluginSettingsAdministrationActionOutputV1, PluginSettingsAdministrationDaemonTargetV1, PluginSettingsAdministrationTargetV1, ActionExecuteFailure } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { isPluginError, PluginError, type JsonValue, type PluginSettingDescriptor } from '@happier-dev/plugin-sdk';
import type { ScopedSettingsService, SettingsSnapshot } from '@happier-dev/plugin-sdk/settings';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolvePluginInvocationLogTarget } from '@/cli/commands/pluginInvocationLogsMachine';
import { normalizeServerHttpBaseUrl, resolveActiveHomeHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { canUseLocalRuntimeAccount } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readCurrentAccountPluginIntent, type AccountReadBinding } from '@/plugins/availability/accountReads';
import { createAccountPluginSecretCustodyRouter, readPublishedAccountPluginSecretStatus } from '@/plugins/runtime/context/accountPluginSecretCustody';
import { collectDeclaredPluginSecrets } from '@/plugins/runtime/context/declaredPluginSecrets';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { createProductionPluginSettingsHostFactory } from '@/plugins/runtime/invocation/services/settingsHost';
import { createStablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { resolvePluginManifestSettingsContributions } from '@/plugins/settings/manifestSettings';
import { resolveNotificationChannelSettingsContributions } from '@/plugins/settings/notificationChannelSettings';
import { admitLocalSettingsDeclarations } from '@/plugins/settings/localSettingsContributions';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { hydrateSavedSecretCatalog } from "@/settings/secrets/savedSecretCatalogRead";
import {
  callMachineRpc,
  readMachineRpcRequestDisposition,
} from '@/session/transport/rpc/machineRpc';
import type { StoredCredentials } from '@/persistence';

type ParsedActionInput = Readonly<{
  pluginId: string;
  localId?: string;
  scope?: Readonly<{ kind: 'account' | 'daemon' }>;
  target?: PluginSettingsAdministrationTargetV1;
  secretDaemonTarget?: PluginSettingsAdministrationDaemonTargetV1;
  value?: JsonValue;
  expectedRevision?: string;
  savedSecretId?: string;
  bindingServerIdentityId?: string | null;
  canonicalOrigin?: string;
}>;

type PluginSettingsAdministrationActionParams = Readonly<{
  actionId: PluginSettingsAdministrationActionIdV1;
  input: unknown;
  happyHomeDir?: string;
  account?: AccountSettingsBinding;
  context?: Parameters<typeof canUseLocalRuntimeAccount>[0];
  signal?: AbortSignal;
}>;

type AccountSettingsBinding = Omit<AccountReadBinding, 'signal'> & Readonly<{
  isCurrent?: () => boolean | Promise<boolean>;
}>;
type RequestingAccount = AccountSettingsBinding & Readonly<{
  canUseActiveSecretPublication: boolean;
  readRequesterSettings?: (signal?: AbortSignal) => Promise<Readonly<Record<string, unknown>> | null>;
}>;

export type ExecutePluginSettingsAdministrationAction = (
  (params: PluginSettingsAdministrationActionParams) => Promise<PluginSettingsAdministrationActionOutputV1>
) & Readonly<{
  admitInput: (params: PluginSettingsAdministrationActionParams) => Promise<ActionExecuteFailure | null>;
}>;

class PluginSettingsAdministrationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginSettingsAdministrationError';
  }
}

function administrationError(code: string, message: string): never {
  throw new PluginSettingsAdministrationError(code, message);
}

function result(
  kind: PluginSettingsAdministrationActionIdV1,
  data: Readonly<Record<string, JsonValue>>,
  application?: 'live',
): PluginSettingsAdministrationActionOutputV1 {
  const projected = application === undefined
    ? data
    : Object.freeze({
      ...data,
      application: Object.freeze({ kind: application }),
    });
  return PluginSettingsAdministrationActionOutputV1Schema.parse({ ok: true, kind, data: projected });
}

function failure(
  kind: PluginSettingsAdministrationActionIdV1,
  code: string,
  message: string,
  details?: unknown,
): PluginSettingsAdministrationActionOutputV1 {
  return PluginSettingsAdministrationActionOutputV1Schema.parse({ ok: false, kind, errorCode: code, error: message,
    ...(details === undefined ? {} : { details }) });
}

function signalFor(signal?: AbortSignal): AbortSignal {
  return signal ?? new AbortController().signal;
}

function assertCurrent(signal?: AbortSignal): void {
  signal?.throwIfAborted();
}

export function readSafePluginErrorCode(error: unknown): string | null {
  if (error instanceof PluginSettingsAdministrationError) return error.code;
  if (isPluginError(error)) return error.code;
  return null;
}

async function normalizeFailure(error: unknown): Promise<Readonly<{ code: string; message: string }>> {
  const code = readSafePluginErrorCode(error);
  switch (code) {
    case 'invalid_arguments':
      return { code, message: 'Plugin Settings action input is invalid.' };
    case 'not_authenticated':
      return { code, message: 'Sign in before administering Plugin Settings.' };
    case 'permission_denied':
      return { code, message: 'Plugin Settings require the requesting Account.' };
    case 'plugin_settings_revision_conflict':
      return { code, message: 'Plugin Settings changed before this mutation could be applied.' };
    case 'plugin_secret_revision_conflict':
      return { code, message: 'Plugin secret changed before this mutation could be applied.' };
    case 'plugin_settings_outcome_unknown':
    case 'plugin_secret_outcome_unknown':
      return { code, message: 'The mutation may have reached its owner; read current status before retrying.' };
    case 'plugin_settings_daemon_unsupported':
      return { code, message: 'The selected daemon does not support Plugin Settings administration.' };
    case 'plugin_settings_target_not_current':
      return { code, message: 'The selected Plugin Settings target is no longer current.' };
    case 'plugin_settings_unknown_key':
      return { code, message: 'That Plugin Setting is not declared for the selected scope.' };
    case 'plugin_secret_undeclared':
      return { code, message: 'That Plugin secret is not declared.' };
    case 'plugin_settings_secret_binding_unavailable':
      return { code, message: 'That Plugin secret cannot be bound to a SavedSecret.' };
    case 'plugin_settings_daemon_secret_target_required':
      return { code, message: 'Daemon Plugin secrets require one exact selected machine.' };
    case 'plugin_settings_unavailable':
    case 'plugin_settings_daemon_unavailable':
    case 'plugin_secret_custody_unavailable':
    case 'plugin_secret_custody_locked':
      return { code, message: 'Plugin Settings administration is unavailable.' };
    default: {
      const { projectPluginActionFailureCode } = await import('@happier-dev/protocol/plugins/actions/invocation');
      return { code: code === null ? 'plugin_settings_unavailable' : projectPluginActionFailureCode(code),
        message: 'Plugin Settings administration is unavailable.' };
    }
  }
}

async function resolveRequestingAccount(
  params: PluginSettingsAdministrationActionParams | Pick<PluginSettingsAdministrationActionParams, 'account' | 'context' | 'signal'>,
  administersSecrets = false,
): Promise<RequestingAccount> {
  const context = params.context;
  const authorization = context?.externalActionExecutionAuthorization ?? context?.callerInputAuthorization;
  const requester = readRequesterAccountActionTransportContext(authorization);
  const local = params.account;
  const account = requester ? {
    credentials: requester.credentials,
    serverUrl: normalizeServerHttpBaseUrl(requester.serverHttpBaseUrl),
    isCurrent: () => requester.isCurrent(),
  } : local;
  if (!account) administrationError('not_authenticated', 'Authentication is required.');
  if (!requester && context) {
    const canBorrowCredentials = await canUseLocalRuntimeAccount(
      context, readAccountIdFromToken(account.credentials.token), authorization?.binding.serverIdentityId ?? configuration.activeServerId,
    );
    assertCurrent(params.signal);
    if (!canBorrowCredentials) administrationError('permission_denied', 'Account credentials do not belong to the requester.');
  }
  // An admitted transport already carries the requester's credentials. Using
  // the active secret publication additionally requires that Account's own Machine.
  const canUseActiveSecretPublication = administersSecrets && (!requester || (local !== undefined
    && local.credentials.token === account.credentials.token
    && normalizeServerHttpBaseUrl(local.serverUrl) === account.serverUrl
    && requester.authorization.binding.accountId === requester.authorization.binding.custodianAccountId))
    && normalizeServerHttpBaseUrl(account.serverUrl) === resolveActiveHomeHttpBaseUrl();
  if (administersSecrets && !canUseActiveSecretPublication
    && 'actionId' in params && resolvePluginSettingsAdministrationTargetV1(params.actionId, params.input).kind === 'account') {
    administrationError('permission_denied', 'The requesting Account has no active secret publication.');
  }
  assertCurrent(params.signal);
  if (await account.isCurrent?.() === false) {
    administrationError('plugin_settings_target_not_current', 'The requesting Account is no longer current.');
  }
  assertCurrent(params.signal);
  const readRequesterSettings = requester && (async (signal?: AbortSignal) => {
    if (requester.readAccountSettings) return requester.readAccountSettings(signal);
    const requesterContext = readRequesterAccountActionContext(authorization);
    return requesterContext && await requesterContext.refreshAccountSettings(signal)
      ? requesterContext.savedSecretOperationContext.readSnapshot()?.rawSettings ?? null : null;
  });
  return { ...account, canUseActiveSecretPublication, ...(readRequesterSettings ? { readRequesterSettings } : {}) };
}

function accountStorageDependencies(account: AccountSettingsBinding) {
  return { readCredentials: async () => account.credentials, resolveBaseUrl: () => account.serverUrl };
}

async function revalidateDaemonTarget(
  account: AccountSettingsBinding,
  target: PluginSettingsAdministrationDaemonTargetV1,
  signal?: AbortSignal,
): Promise<void> {
  assertCurrent(signal);
  const resolution = await resolvePluginInvocationLogTarget({
    account,
    requestedMachineId: target.machineId,
    ...(signal ? { signal } : {}),
  });
  assertCurrent(signal);
  if (
    resolution.kind !== 'selected'
    || resolution.target.machineId !== target.machineId
    || resolution.target.serverIdentityId !== target.serverIdentityId
  ) {
    administrationError('plugin_settings_target_not_current', 'The selected daemon target is no longer current.');
  }
}

async function callDaemonRpc(params: Readonly<{
  account: AccountSettingsBinding;
  target: PluginSettingsAdministrationDaemonTargetV1;
  method: string;
  request: unknown;
  write?: boolean;
  outcomeUnknownCode?: string;
  signal?: AbortSignal;
}>): Promise<unknown> {
  assertCurrent(params.signal);
  try {
    const response = await callMachineRpc({
      credentials: params.account.credentials,
      serverUrl: params.account.serverUrl,
      machineId: params.target.machineId,
      method: params.method,
      request: params.request,
      timeoutMs: null,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    // A decoded write receipt is authoritative even if its observer withdrew.
    if (!params.write) assertCurrent(params.signal);
    return response;
  } catch (error) {
    if (params.write && isPluginError(error) && error.code === 'plugin_secret_revision_conflict') throw error;
    if (params.write && readMachineRpcRequestDisposition(error) === 'outcomeUnknown') {
      administrationError(
        params.outcomeUnknownCode ?? 'plugin_settings_outcome_unknown',
        'The daemon write outcome is unknown.',
      );
    }
    assertCurrent(params.signal);
    if (isRpcMethodNotFoundError(error) || isRpcMethodNotAvailableError(error)) {
      administrationError('plugin_settings_daemon_unsupported', 'The selected daemon does not support this Settings operation.');
    }
    const rpcErrorCode = readRpcErrorCode(error);
    if (rpcErrorCode) {
      administrationError(rpcErrorCode, 'The selected daemon rejected this Settings operation.');
    }
    administrationError('plugin_settings_daemon_unavailable', 'The selected daemon is unavailable.');
  }
}

type DaemonSettingsProjection = Readonly<{
  settings: ReadonlyArray<PluginProjectedSettingsV2>;
}>;

async function daemonSettingsProjection(params: Readonly<{
  account: AccountSettingsBinding;
  target: PluginSettingsAdministrationDaemonTargetV1;
  pluginId: string;
  scope: Readonly<{ kind: 'account' | 'daemon' }>;
  signal?: AbortSignal;
}>): Promise<DaemonSettingsProjection> {
  await revalidateDaemonTarget(params.account, params.target, params.signal);
  const raw = await callDaemonRpc({
    account: params.account,
    target: params.target,
    method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
    request: DaemonContributionRegistryProjectionDescribeRequestSchema.parse({
      machineId: params.target.machineId,
      selection: 'settings',
    }),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const response = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(raw);
  if (!response.success || response.data.projection.v !== 2) {
    administrationError('plugin_settings_daemon_unsupported', 'The selected daemon has no current Settings projection.');
  }
  const settings = Object.values(response.data.projection.settingsById).filter((candidate) => (
    candidate.pluginId === params.pluginId
    && candidate.scope.kind === params.scope.kind
  ));
  if (settings.length === 0) {
    administrationError('plugin_settings_unavailable', 'The selected Settings scope is not declared on that daemon.');
  }
  return Object.freeze({ settings: Object.freeze(settings) });
}

function findDaemonField(
  projection: DaemonSettingsProjection,
  localId: string,
): PluginProjectedSettingsFieldV2 {
  const matches = projection.settings.flatMap((settings) => (
    settings.fields.filter((field) => field.id === localId)
  ));
  if (matches.length !== 1) {
    administrationError('plugin_settings_unknown_key', 'The requested Settings field is not uniquely declared.');
  }
  return matches[0]!;
}

/**
 * The one effective-value rule for a daemon Settings read. A daemon snapshot is
 * sparse: it carries only written values, so an absent key means "never
 * written" and resolves to the declared default, while a stored explicit JSON
 * null stays null. This mirrors the Account-scope `ScopedSettingsService.get`
 * contract so both administration scopes report the same effective value for
 * the same declaration.
 */
function effectiveDaemonFieldValue(
  field: PluginProjectedSettingsFieldV2,
  values: Readonly<Record<string, unknown>>,
): JsonValue {
  const raw = Object.prototype.hasOwnProperty.call(values, field.id)
    ? values[field.id]
    : field.defaultValue;
  if (raw === undefined) return null;
  const parsed = StrictJsonValueSchema.safeParse(raw);
  if (!parsed.success) {
    administrationError('plugin_settings_daemon_unsupported', 'The daemon returned an invalid Settings value.');
  }
  return parsed.data;
}

async function daemonSnapshot(params: Readonly<{
  account: AccountSettingsBinding;
  target: PluginSettingsAdministrationDaemonTargetV1;
  pluginId: string;
  scope: Readonly<{ kind: 'daemon' }>;
  signal?: AbortSignal;
}>) {
  await revalidateDaemonTarget(params.account, params.target, params.signal);
  const raw = await callDaemonRpc({
    account: params.account,
    target: params.target,
    method: RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET,
    request: DaemonPluginSettingsGetRequestSchema.parse({
      serverIdentityId: params.target.serverIdentityId,
      machineId: params.target.machineId,
      pluginId: params.pluginId,
      scope: params.scope,
    }),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const response = DaemonPluginSettingsGetResponseSchema.safeParse(raw);
  if (
    !response.success
    || response.data.pluginId !== params.pluginId
    || response.data.scope.kind !== params.scope.kind
  ) {
    administrationError('plugin_settings_daemon_unsupported', 'The selected daemon returned an invalid Settings response.');
  }
  return response.data;
}

async function daemonMutation(params: Readonly<{
  account: AccountSettingsBinding;
  target: PluginSettingsAdministrationDaemonTargetV1;
  pluginId: string;
  scope: Readonly<{ kind: 'daemon' }>;
  localId: string;
  mutation: Readonly<{ kind: 'set'; value: JsonValue }> | Readonly<{ kind: 'delete' }>;
  expectedRevision?: string;
  signal?: AbortSignal;
}>) {
  await revalidateDaemonTarget(params.account, params.target, params.signal);
  const raw = await callDaemonRpc({
    account: params.account,
    target: params.target,
    method: RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET,
    request: DaemonPluginSettingsSetRequestSchema.parse({
      serverIdentityId: params.target.serverIdentityId,
      machineId: params.target.machineId,
      pluginId: params.pluginId,
      scope: params.scope,
      fieldId: params.localId,
      mutation: params.mutation,
      ...(params.expectedRevision === undefined ? {} : { expectedRevision: params.expectedRevision }),
    }),
    write: true,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const response = DaemonPluginSettingsSetResponseSchema.safeParse(raw);
  if (!response.success) {
    administrationError('plugin_settings_daemon_unsupported', 'The selected daemon returned an invalid Settings mutation response.');
  }
  const { snapshot } = response.data;
  if (
    snapshot.pluginId !== params.pluginId
    || snapshot.scope.kind !== params.scope.kind
  ) {
    administrationError('plugin_settings_daemon_unsupported', 'The selected daemon returned an invalid Settings mutation response.');
  }
  return response.data;
}

async function daemonSecretStatus(params: Readonly<{
  account: AccountSettingsBinding;
  target: PluginSettingsAdministrationDaemonTargetV1;
  pluginId: string;
  localId: string;
  canonicalOrigin?: string;
  signal?: AbortSignal;
}>) {
  await revalidateDaemonTarget(params.account, params.target, params.signal);
  const raw = await callDaemonRpc({
    account: params.account,
    target: params.target,
    method: RPC_METHODS.DAEMON_PLUGIN_SECRET_STATUS,
    request: DaemonPluginSecretStatusRequestSchema.parse({
      serverIdentityId: params.target.serverIdentityId,
      machineId: params.target.machineId,
      pluginId: params.pluginId,
      secretId: params.localId,
      ...(params.canonicalOrigin === undefined ? {} : { canonicalOrigin: params.canonicalOrigin }),
    }),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const response = DaemonPluginSecretStatusResponseSchema.safeParse(raw);
  if (
    !response.success
    || response.data.pluginId !== params.pluginId
    || response.data.secretId !== params.localId
  ) {
    administrationError('plugin_settings_daemon_unsupported', 'The selected daemon returned an invalid secret status response.');
  }
  return response.data;
}

async function daemonSecretDelete(params: Readonly<{
  account: AccountSettingsBinding;
  target: PluginSettingsAdministrationDaemonTargetV1;
  pluginId: string;
  localId: string;
  canonicalOrigin?: string;
  expectedRevision?: string;
  signal?: AbortSignal;
}>) {
  await revalidateDaemonTarget(params.account, params.target, params.signal);
  const raw = await callDaemonRpc({
    account: params.account,
    target: params.target,
    method: RPC_METHODS.DAEMON_PLUGIN_SECRET_DELETE,
    request: DaemonPluginSecretDeleteRequestSchema.parse({
      serverIdentityId: params.target.serverIdentityId,
      machineId: params.target.machineId,
      pluginId: params.pluginId,
      secretId: params.localId,
      ...(params.canonicalOrigin === undefined ? {} : { canonicalOrigin: params.canonicalOrigin }),
      ...(params.expectedRevision === undefined ? {} : { expectedRevision: params.expectedRevision }),
    }),
    write: true,
    outcomeUnknownCode: 'plugin_secret_outcome_unknown',
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const response = DaemonPluginSecretDeleteResponseSchema.safeParse(raw);
  if (
    !response.success
    || response.data.pluginId !== params.pluginId
    || response.data.secretId !== params.localId
  ) {
    administrationError('plugin_settings_daemon_unsupported', 'The selected daemon returned an invalid secret deletion response.');
  }
  return response.data;
}

function projectDescriptor(descriptor: PluginSettingDescriptor): Readonly<Record<string, JsonValue>> {
  return Object.freeze({
    localId: descriptor.id,
    title: descriptor.title,
    ...(descriptor.description ? { description: descriptor.description } : {}),
    ...(descriptor.secret ? { secret: true } : { secret: false }),
  });
}

function effectiveAccountFieldValue(
  descriptor: PluginSettingDescriptor,
  values: Readonly<Record<string, JsonValue>>,
): JsonValue {
  if (Object.prototype.hasOwnProperty.call(values, descriptor.id)) return values[descriptor.id]!;
  return descriptor.secret || descriptor.default === undefined ? null : descriptor.default;
}

/** Projects one atomic Account snapshot into the generic administration view. */
function projectAccountSettingsAdministrationSnapshot(params: Readonly<{
  descriptors: readonly PluginSettingDescriptor[];
  hiddenFieldIds: ReadonlySet<string>;
  snapshot: SettingsSnapshot;
}>): Readonly<{
  scope: SettingsSnapshot['scope'];
  revision: string;
  fields: readonly Readonly<Record<string, JsonValue>>[];
}> {
  const fields = params.descriptors.flatMap((descriptor) => {
    if (params.hiddenFieldIds.has(descriptor.id)) return [];
    return [descriptor.secret
      ? projectDescriptor(descriptor)
      : Object.freeze({
        ...projectDescriptor(descriptor),
        value: effectiveAccountFieldValue(descriptor, params.snapshot.values),
      })];
  });
  return Object.freeze({
    scope: params.snapshot.scope,
    revision: params.snapshot.revision,
    fields: Object.freeze(fields),
  });
}

async function accountSettingsService(params: Readonly<{
  pluginId: string;
  account: AccountSettingsBinding;
  happyHomeDir?: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  service: ScopedSettingsService;
  hiddenFieldIds: ReadonlySet<string>;
  fieldsById: ReadonlyMap<string, PluginSettingFieldV2>;
  accountContributions: readonly PluginSettingsContributionV2[];
}>> {
  assertCurrent(params.signal);
  const { account } = params;
  const intentRead = await readCurrentAccountPluginIntent({ ...account, pluginId: params.pluginId,
    omitDeclarations: true, ...(params.signal ? { signal: params.signal } : {}) });
  const release = selectPluginAccountReleaseV1({ pluginId: params.pluginId, intentRead, purpose: 'declaration' });
  if (typeof release === 'string') {
    administrationError('plugin_settings_unavailable', 'The selected plugin declaration is unavailable.');
  }
  const dependencies = accountStorageDependencies(account);
  const source = release ? {
    version: release.normalizedManifest.version,
    settings: resolvePluginManifestSettingsContributions(release.normalizedManifest),
  } : await readLocalAccountSettingsDeclaration(params, dependencies);
  assertCurrent(params.signal);
  const admission = admitLocalSettingsDeclarations({ settings: source.settings, pluginId: params.pluginId });
  if (admission.declarations.length === 0 && admission.errors[0]) throw admission.errors[0];
  const declarations = admission.declarations.map(declaration => Object.freeze({
    pluginId: declaration.pluginId, contribution: declaration.definition,
  }));
  const hiddenFieldIds = new Set(declarations.flatMap(({ contribution }) => (
    contribution.fields.flatMap((field) => (
      field.presentation?.binding?.kind === 'perActiveServer'
        ? [field.presentation.binding.byServerIdSettingId]
        : []
    ))
  )));
  const host = createProductionPluginSettingsHostFactory({
    accountScoped: true,
    accountSettingsRecordAdapter: createAccountPluginSettingsRecordStorage({
      ...dependencies,
      isCurrentAccount: () => account.isCurrent?.() ?? true,
    }),
    broker: createStablePluginEventsBroker(),
  })(declarations);
  const signal = signalFor(params.signal);
  const service = host.bind({
    plugin: { id: params.pluginId, version: source.version },
    contribution: { id: 'settings-administration', qualifiedId: `${params.pluginId}/settings-administration` },
    occurrenceId: randomUUID(),
    correlationId: randomUUID(),
    surface: 'cli',
    signal,
    isOccurrenceCurrent: () => !signal.aborted,
  });
  if (!service) {
    administrationError('plugin_settings_unavailable', 'The requested plugin has no Settings service.');
  }
  return Object.freeze({
    service: service.forScope({ kind: 'account' }),
    hiddenFieldIds,
    accountContributions: declarations.filter(({ contribution }) => contribution.scope === 'account')
      .map(({ contribution }) => contribution),
    fieldsById: new Map(declarations.filter(({ contribution }) => contribution.scope === 'account')
      .flatMap(({ contribution }) => contribution.fields.map(field => [field.id, field] as const))),
  });
}

function unavailableLeveledPluginSetting(
  account: RequestingAccount,
  key: NonNullable<ReturnType<typeof parsePluginSettingsFieldQualifiedId>>,
  signal?: AbortSignal,
) {
  return {
    status: 'unavailable' as const,
    async reset(expectedRevision?: number | 'absent'): Promise<number | 'absent'> {
      const storage = createAccountPluginSettingsRecordStorage({
        ...accountStorageDependencies(account),
        isCurrentAccount: () => account.isCurrent?.() ?? true,
      });
      const access = await storage.bindOperation({ signal });
      const recordKey = { identity: { pluginId: key.pluginId } };
      const current = await access.readRecord(recordKey, { signal });
      if (current.status === 'unavailable') {
        if (current.error) throw current.error;
        administrationError('plugin_settings_persistence_unavailable', 'The Account setting is unavailable.');
      }
      const revision = current.status === 'absent' ? 'absent' : current.revision;
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        administrationError('plugin_settings_revision_conflict', 'The Account setting revision has changed.');
      }
      if (current.status !== 'present' || !Object.hasOwn(current.values, key.fieldId)) return revision;
      const values = { ...current.values };
      delete values[key.fieldId];
      const result = await access.writeRecord(recordKey, { expectedRevision: revision, values }, { signal });
      if (result.status === 'updated') return result.revision;
      if (result.status === 'conflict') administrationError('plugin_settings_revision_conflict', 'The Account setting revision has changed.');
      if (result.status === 'outcomeUnknown') administrationError('plugin_settings_outcome_unknown', 'The Account setting reset outcome is unknown.');
      if (result.error) throw result.error;
      administrationError('plugin_settings_persistence_unavailable', 'The Account setting is unavailable.');
    },
  };
}

export async function openCliLeveledPluginSetting(params: Pick<PluginSettingsAdministrationActionParams, 'account' | 'context' | 'signal'>
  & Readonly<{ id: string; key: NonNullable<ReturnType<typeof parsePluginSettingsFieldQualifiedId>> }>) {
  const { id, key } = params;
  let account: RequestingAccount | undefined;
  let owner: Awaited<ReturnType<typeof accountSettingsService>>;
  try {
    account = await resolveRequestingAccount(params);
    owner = await accountSettingsService({ pluginId: key.pluginId, account, signal: params.signal });
  } catch (error) {
    params.signal?.throwIfAborted();
    const failure = parseActionExecuteFailure(error);
    if (failure) return { status: 'refused' as const, failure };
    const code = readSafePluginErrorCode(error);
    if (code === 'plugin_settings_unavailable' && account) return unavailableLeveledPluginSetting(account, key, params.signal);
    if (code) return { status: 'refused' as const, failure: {
      ok: false as const, errorCode: code, error: error instanceof Error ? error.message : code,
    } };
    throw error;
  }
  const contribution = owner.accountContributions.find(contribution => contribution.id === key.contributionId);
  const field = contribution && createStablePluginSettingsModel({ pluginId: key.pluginId, contribution }).fields
    .find(field => field.qualifiedId === id);
  if (!field) return unavailableLeveledPluginSetting(account, key, params.signal);
  if (!field.descriptor.levels) return { status: 'ordinary' as const };
  const descriptor = projectPluginLeveledSettingDescriptorV1(field, compilePluginJsonSchema);
  if (!descriptor) return unavailableLeveledPluginSetting(account, key, params.signal);
  const alias = { pluginId: key.pluginId, target: field.descriptor.target, localId: key.fieldId,
    hostDefaults: ACCOUNT_SETTING_ARTIFACTS.defaults, defaultValue: descriptor.defaultValue };
  return {
    status: 'available' as const,
    setting: { anchor: id, id, descriptor, targetKinds: descriptor.settingsTargets } satisfies LeveledActionSettingV1,
    localId: key.fieldId,
    service: owner.service,
    readReleasedChoice: ownsReleasedFlatAgentSettingV1(alias) ? async (signal?: AbortSignal) => {
      let settings: Readonly<Record<string, unknown>> | null;
      if (account.readRequesterSettings) {
        settings = await account.readRequesterSettings(signal);
      } else {
        const { readAccountSettingsV2Raw } = await import('@/settings/accountSettings/updateAccountSettingsV2WithRetry');
        settings = await runWithServerHttpBaseUrl(account.serverUrl,
          async () => (await readAccountSettingsV2Raw({ credentials: account.credentials, signal })).raw);
      }
      signal?.throwIfAborted();
      if (!settings) administrationError('account_settings_content_unavailable', 'The requesting Account Settings are unavailable.');
      const value = readReleasedFlatAgentSettingValueV1({ ...alias, settings });
      if (value === undefined) return undefined;
      const parsed = StrictJsonValueSchema.safeParse(value);
      if (!parsed.success) administrationError('plugin_settings_record_invalid', 'The released setting value is unreadable.');
      return parsed.data;
    } : undefined,
  };
}

async function readLocalAccountSettingsDeclaration(
  params: Readonly<{ pluginId: string; happyHomeDir?: string; signal?: AbortSignal }>,
  accountStorageDependencies: Readonly<{ readCredentials: () => Promise<StoredCredentials>; resolveBaseUrl: () => string }>,
) {
  const registry = await resolveMergedContributionRegistry({
    ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
    accountStorageDependencies,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const declaration = registry.pluginDeclarations?.find(candidate => candidate.pluginId === params.pluginId);
  if (!declaration) administrationError('plugin_settings_unavailable', 'The requested plugin is not installed.');
  return {
    version: declaration.manifest.version,
    settings: [...(registry.settings ?? []),
      ...resolveNotificationChannelSettingsContributions(registry.notificationChannels ?? [])],
  };
}

async function currentSecretDeclaration(params: Readonly<{
  account: AccountSettingsBinding;
  pluginId: string;
  localId: string;
  happyHomeDir?: string;
  signal?: AbortSignal;
}>) {
  assertCurrent(params.signal);
  const registry = await resolveMergedContributionRegistry({
    ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
    accountStorageDependencies: accountStorageDependencies(params.account),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  assertCurrent(params.signal);
  return requireSecretDeclaration(registry.activationTargets, params);
}

function requireSecretDeclaration(
  targets: ResolvedContributionRegistry['activationTargets'],
  { pluginId, localId }: Readonly<{ pluginId: string; localId: string }>,
) {
  let requestedSecretRefused = false;
  const declaration = collectDeclaredPluginSecrets(targets.filter((target) => target.pluginId === pluginId), {
    onSecretDeclarationRefused(refused) {
      if (refused.secretId === localId) requestedSecretRefused = true;
    },
  }).find((candidate) => candidate.declaration.id === localId);
  if (requestedSecretRefused) {
    administrationError(
      'plugin_secret_custody_unavailable',
      'The requested plugin secret declares conflicting custody and cannot be bound.',
    );
  }
  if (!declaration) {
    administrationError('plugin_secret_undeclared', 'The requested plugin secret is not declared.');
  }
  return declaration.declaration;
}

function accountSecretStatusResult(
  localId: string,
  status: ReturnType<typeof readPublishedAccountPluginSecretStatus>,
): PluginSettingsAdministrationActionOutputV1 {
  return result('plugins.settings.secret.status', Object.freeze({
    localId,
    custody: 'account',
    target: { kind: 'account' },
    state: status.state,
    revision: status.revision,
  }));
}

function readVerifiedPatAccountSecretStatus(
  params: PluginSettingsAdministrationActionParams,
  input: ParsedActionInput,
): PluginSettingsAdministrationActionOutputV1 | undefined {
  if (params.actionId !== 'plugins.settings.secret.status' || input.secretDaemonTarget) return;
  const binding = readRetainedVerifiedExternalActionRequester(params.context?.externalActionExecutionAuthorization)
    ?.authorization.binding;
  if (!binding || !('credentialId' in binding)) return;
  const account = params.account;
  // The issuer admitted this exact action. Match its requester to the
  // publication here without using any installed credential for a request.
  if (binding.actionId !== params.actionId || binding.accountId !== binding.custodianAccountId
    || !account || binding.accountId !== readAccountIdFromToken(account.credentials.token)
    || normalizeServerHttpBaseUrl(account.serverUrl) !== resolveActiveHomeHttpBaseUrl()) {
    administrationError('permission_denied', 'The requesting Account has no active secret publication.');
  }
  const localId = requireLocalId(input);
  const declaration = requireSecretDeclaration(readCurrentContributionRegistry(input.pluginId).activationTargets, {
    pluginId: input.pluginId, localId,
  });
  if (declaration.custody !== 'account') {
    administrationError('plugin_settings_daemon_secret_target_required', 'Daemon Plugin secrets require one exact selected machine.');
  }
  if (input.canonicalOrigin !== undefined) {
    administrationError('invalid_arguments', 'Native origin routing does not apply to Account secret custody.');
  }
  return accountSecretStatusResult(localId, readPublishedAccountPluginSecretStatus(
    resolveAccountSettingsScopeKey(account.credentials), { pluginId: input.pluginId, localId },
  ));
}

type CurrentPluginSecretDeclaration = Awaited<ReturnType<typeof currentSecretDeclaration>>;

async function accountSecretCustody(params: Readonly<{
  account: RequestingAccount;
  pluginId: string;
  declaration: CurrentPluginSecretDeclaration;
  signal?: AbortSignal;
}>) {
  if (params.declaration.custody !== 'account') {
    administrationError('plugin_secret_custody_unavailable', 'Account secret custody was not declared for this secret.');
  }
  // The binding writer owns the active Settings publication. A private
  // requester transport cannot replace a different Account's publication.
  if (!params.account.canUseActiveSecretPublication) {
    administrationError('permission_denied', 'The requesting Account has no active secret publication.');
  }
  const { credentials } = params.account;
  await bootstrapAccountSettingsContext({
    credentials,
    mode: 'blocking',
    refresh: 'force',
    honorAccountSettingsModeEnv: false,
    shouldCommit: () => !params.signal?.aborted,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  assertCurrent(params.signal);
  try {
    await hydrateSavedSecretCatalog({
      token: credentials.token,
      credentials,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } catch {
    // The catalog owner has already withdrawn opened shared material and
    // published retryable unavailability. Personal plugin secrets remain
    // administrable; shared bind/use will fail closed through the materializer.
    assertCurrent(params.signal);
  }
  const router = createAccountPluginSecretCustodyRouter({
    readCredentials: async () => credentials,
    accountScopeKey: resolveAccountSettingsScopeKey(credentials),
  });
  const custody = router.resolve({
    pluginId: params.pluginId,
    declaration: params.declaration,
  });
  if (!custody) {
    administrationError('plugin_secret_custody_unavailable', 'Account secret custody is unavailable.');
  }
  return Object.freeze({
    router,
    secret: custody,
  });
}

type ScopedSettingsInput =
  | Readonly<{
      kind: 'account';
      scope: Readonly<{ kind: 'account' }>;
      target: Extract<PluginSettingsAdministrationTargetV1, Readonly<{ kind: 'account' }>>;
    }>
  | Readonly<{
      kind: 'daemon';
      scope: Readonly<{ kind: 'daemon' }>;
      target: PluginSettingsAdministrationDaemonTargetV1;
    }>;

function requireScopedInput(input: ParsedActionInput): ScopedSettingsInput {
  if (input.scope?.kind === 'account' && input.target?.kind === 'account') {
    return Object.freeze({
      kind: 'account',
      scope: Object.freeze({ kind: 'account' }),
      target: input.target,
    });
  }
  if (input.scope?.kind === 'daemon' && input.target?.kind === 'daemon') {
    return Object.freeze({
      kind: 'daemon',
      scope: Object.freeze({ kind: 'daemon' }),
      target: input.target,
    });
  }
  administrationError('plugin_settings_unavailable', 'A matching Settings scope and target are required.');
}

function requireLocalId(input: ParsedActionInput): string {
  if (!input.localId) administrationError('plugin_settings_unknown_key', 'A Settings field id is required.');
  return input.localId;
}

function requireDaemonSecretTarget(input: ParsedActionInput): PluginSettingsAdministrationDaemonTargetV1 {
  if (input.scope?.kind === 'daemon' && input.target?.kind === 'daemon') {
    return input.target;
  }
  if (input.secretDaemonTarget) return input.secretDaemonTarget;
  administrationError(
    'plugin_settings_daemon_secret_target_required',
    'Daemon secret administration requires one exact daemon target.',
  );
}

async function resolveSettingsOwner(params: Readonly<{
  input: ParsedActionInput;
  account: AccountSettingsBinding;
  happyHomeDir?: string;
  signal?: AbortSignal;
}>) {
  const scoped = requireScopedInput(params.input);
  if (scoped.kind === 'daemon') {
    if (params.input.bindingServerIdentityId !== undefined) {
      administrationError('invalid_arguments', 'Server binding applies only to Account Settings.');
    }
    const projection = await daemonSettingsProjection({
      account: params.account,
      target: scoped.target,
      pluginId: params.input.pluginId,
      scope: scoped.scope,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    return { kind: 'daemon' as const, scoped, projection };
  }
  const account = await accountSettingsService({
    pluginId: params.input.pluginId,
    account: params.account,
    ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  return { kind: 'account' as const, scoped, account };
}

function requireNonSecretDaemonField(
  projection: Awaited<ReturnType<typeof daemonSettingsProjection>>,
  input: ParsedActionInput,
) {
  const field = findDaemonField(projection, requireLocalId(input));
  if (field.secretCustody !== null) {
    administrationError('plugin_settings_unknown_key', 'Secret fields are administered through the secret commands.');
  }
  return field;
}

function requireNonSecretAccountField(
  account: Awaited<ReturnType<typeof accountSettingsService>>,
  input: ParsedActionInput,
) {
  const localId = requireLocalId(input);
  const descriptor = account.service.describe().find((candidate) => candidate.id === localId);
  if (!descriptor || descriptor.secret || account.hiddenFieldIds.has(localId)) {
    administrationError('plugin_settings_unknown_key', 'The requested non-secret Settings field is not declared.');
  }
  const binding = account.fieldsById.get(localId)?.presentation?.binding;
  if (input.bindingServerIdentityId !== undefined && binding?.kind !== 'perActiveServer') {
    administrationError('invalid_arguments', 'The requested field has no per-server binding.');
  }
  return { descriptor, binding };
}

async function executeSettingsAction(params: Readonly<{
  actionId: PluginSettingsAdministrationActionIdV1;
  input: ParsedActionInput;
  account: AccountSettingsBinding;
  happyHomeDir?: string;
  signal?: AbortSignal;
}>): Promise<PluginSettingsAdministrationActionOutputV1> {
  const owner = await resolveSettingsOwner(params);
  if (owner.kind === 'daemon') {
    const { projection, scoped } = owner;
    if (params.actionId === 'plugins.settings.list') {
      const snapshot = await daemonSnapshot({
        account: params.account,
        target: scoped.target,
        pluginId: params.input.pluginId,
        scope: scoped.scope,
        ...(params.signal ? { signal: params.signal } : {}),
      });
      const fields = projection.settings.flatMap((settings) => settings.fields.map((field) => Object.freeze({
        localId: field.id,
        secret: field.secretCustody !== null,
        ...(field.secretCustody === null
          ? { value: effectiveDaemonFieldValue(field, snapshot.values) }
          : {}),
      })));
      return result(params.actionId, Object.freeze({
        scope: scoped.scope,
        target: scoped.target,
        revision: snapshot.revision,
        fields,
      }));
    }
    const localId = requireLocalId(params.input);
    const field = requireNonSecretDaemonField(projection, params.input);
    if (params.actionId === 'plugins.settings.get') {
      const snapshot = await daemonSnapshot({
        account: params.account,
        target: scoped.target,
        pluginId: params.input.pluginId,
        scope: scoped.scope,
        ...(params.signal ? { signal: params.signal } : {}),
      });
      return result(params.actionId, Object.freeze({
        scope: scoped.scope,
        target: scoped.target,
        localId,
        revision: snapshot.revision,
        value: effectiveDaemonFieldValue(field, snapshot.values),
      }));
    }
    const mutation = params.actionId === 'plugins.settings.set'
      ? { kind: 'set' as const, value: params.input.value! }
      : { kind: 'delete' as const };
    const receipt = await daemonMutation({
      account: params.account,
      target: scoped.target,
      pluginId: params.input.pluginId,
      scope: scoped.scope,
      localId,
      mutation,
      ...(params.input.expectedRevision === undefined ? {} : { expectedRevision: params.input.expectedRevision }),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (receipt.status === 'conflict') {
      const { revision, scope, values } = receipt.snapshot;
      return failure(params.actionId, 'plugin_settings_revision_conflict',
        'Plugin Settings changed before this mutation could be applied.',
        { kind: 'settings_snapshot', scope, target: scoped.target, revision, values });
    }
    return result(params.actionId, Object.freeze({
      scope: scoped.scope,
      target: scoped.target,
      localId,
      revision: receipt.snapshot.revision,
    }), 'live');
  }

  const { account, scoped } = owner;
  const { service } = account;
  if (params.actionId === 'plugins.settings.list') {
    const snapshot = await service.snapshot({ ...(params.signal ? { signal: params.signal } : {}) });
    const projection = projectAccountSettingsAdministrationSnapshot({
      descriptors: service.describe(),
      hiddenFieldIds: account.hiddenFieldIds,
      snapshot,
    });
    return result(params.actionId, Object.freeze({
      ...projection,
      target: scoped.target,
    }));
  }
  const localId = requireLocalId(params.input);
  const { descriptor, binding } = requireNonSecretAccountField(account, params.input);
  if (params.input.bindingServerIdentityId !== undefined) {
    const snapshot = await service.snapshot({ ...(params.signal ? { signal: params.signal } : {}) });
    const bound = { values: snapshot.values, field: { key: localId, binding },
      serverIdentityId: params.input.bindingServerIdentityId };
    if (params.actionId === 'plugins.settings.get') {
      const raw = readPluginSettingBoundValueV1(bound);
      return result(params.actionId, Object.freeze({
        scope: snapshot.scope, target: scoped.target, localId, revision: snapshot.revision,
        value: raw === undefined ? descriptor.default ?? null : StrictJsonValueSchema.parse(raw),
      }));
    }
    // Mapping an entry uses this exact readable map. Reuse service CAS so a
    // newer sibling entry cannot be replaced, even without a caller revision.
    const options = { expectedRevision: params.input.expectedRevision ?? snapshot.revision,
      ...(params.signal ? { signal: params.signal } : {}) };
    const next = await (async () => {
      if (params.actionId === 'plugins.settings.set') {
        const mapped = resolvePluginSettingBoundSetV1({ ...bound, value: params.input.value });
        return await service.set(mapped.fieldId, StrictJsonValueSchema.parse(mapped.value), options);
      }
      const mapped = resolvePluginSettingBoundResetV1(bound);
      return mapped.mutation.kind === 'delete'
        ? await service.reset(mapped.fieldId, options)
        : await service.set(mapped.fieldId, StrictJsonValueSchema.parse(mapped.mutation.value), options);
    })();
    return result(params.actionId, Object.freeze({
      scope: next.scope, target: scoped.target, localId, revision: next.revision,
    }), 'live');
  }
  if (params.actionId === 'plugins.settings.get') {
    const snapshot = await service.snapshot({ ...(params.signal ? { signal: params.signal } : {}) });
    return result(params.actionId, Object.freeze({
      scope: snapshot.scope,
      target: scoped.target,
      localId,
      revision: snapshot.revision,
      value: effectiveAccountFieldValue(descriptor, snapshot.values),
    }));
  }
  const next = params.actionId === 'plugins.settings.set'
    ? await service.set(localId, params.input.value!, {
      ...(params.input.expectedRevision === undefined ? {} : { expectedRevision: params.input.expectedRevision }),
      ...(params.signal ? { signal: params.signal } : {}),
    })
    : await service.reset(localId, {
      ...(params.input.expectedRevision === undefined ? {} : { expectedRevision: params.input.expectedRevision }),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  return result(params.actionId, Object.freeze({
    scope: next.scope,
    target: scoped.target,
    localId,
    revision: next.revision,
  }), 'live');
}

async function executeSecretAction(params: Readonly<{
  actionId: PluginSettingsAdministrationActionIdV1;
  input: ParsedActionInput;
  account: RequestingAccount;
  happyHomeDir?: string;
  signal?: AbortSignal;
}>): Promise<PluginSettingsAdministrationActionOutputV1> {
  const localId = requireLocalId(params.input);
  const declaration = await currentSecretDeclaration({
    account: params.account,
    pluginId: params.input.pluginId,
    localId,
    ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (declaration.custody === 'account') {
    if (params.input.canonicalOrigin !== undefined) {
      administrationError('invalid_arguments', 'Native origin routing does not apply to Account secret custody.');
    }
    if (params.actionId !== 'plugins.settings.secret.status'
      && (params.input.secretDaemonTarget || params.input.target?.kind === 'daemon')) {
      administrationError('invalid_arguments', 'This secret belongs to the Account, not to one computer. Leave the computer out to change it for the Account.');
    }
    const resolved = await accountSecretCustody({
      account: params.account,
      pluginId: params.input.pluginId,
      declaration,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (params.actionId === 'plugins.settings.secret.status') {
      const status = await resolved.secret.status(localId);
      assertCurrent(params.signal);
      return accountSecretStatusResult(localId, status);
    }
    if (params.actionId === 'plugins.settings.secret.bind') {
      if (!params.input.savedSecretId) {
        administrationError('plugin_settings_unavailable', 'An existing SavedSecret id is required.');
      }
      const bound = await resolved.router.bindExisting({
        pluginId: params.input.pluginId,
        secretId: localId,
        savedSecretId: params.input.savedSecretId,
        ...(params.input.expectedRevision === undefined ? {} : { expectedRevision: params.input.expectedRevision }),
        assertCurrent: () => assertCurrent(params.signal),
      });
      return result(params.actionId, Object.freeze({
        localId,
        custody: 'account',
        target: { kind: 'account' },
        revision: bound.revision,
      }), 'live');
    }
    if (params.actionId === 'plugins.settings.secret.unbind') {
      const unbound = await resolved.router.unbind({
        pluginId: params.input.pluginId,
        secretId: localId,
        ...(params.input.expectedRevision === undefined ? {} : { expectedRevision: params.input.expectedRevision }),
        assertCurrent: () => assertCurrent(params.signal),
      });
      return result(params.actionId, Object.freeze({
        localId,
        custody: 'account',
        target: { kind: 'account' },
        revision: unbound.revision,
      }), 'live');
    }
    const next = await resolved.secret.delete({
      secretId: localId,
      ...(params.input.expectedRevision === undefined ? {} : { expectedRevision: params.input.expectedRevision }),
      assertCurrent: () => assertCurrent(params.signal),
    });
    return result(params.actionId, Object.freeze({
      localId,
      custody: 'account',
      target: { kind: 'account' },
      revision: next.revision,
    }), 'live');
  }

  if (
    params.actionId === 'plugins.settings.secret.bind'
    || params.actionId === 'plugins.settings.secret.unbind'
  ) {
    administrationError('plugin_settings_secret_binding_unavailable', 'Daemon secrets cannot bind Account SavedSecrets.');
  }
  const target = requireDaemonSecretTarget(params.input);
  if (params.actionId === 'plugins.settings.secret.status') {
    const status = await daemonSecretStatus({
      account: params.account,
      target,
      pluginId: params.input.pluginId,
      localId,
      ...(params.input.canonicalOrigin === undefined ? {} : { canonicalOrigin: params.input.canonicalOrigin }),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    return result(params.actionId, Object.freeze({
      localId,
      custody: 'daemon',
      target,
      state: status.state,
      revision: status.revision,
    }));
  }
  const next = await daemonSecretDelete({
    account: params.account,
    target,
    pluginId: params.input.pluginId,
    localId,
    ...(params.input.canonicalOrigin === undefined ? {} : { canonicalOrigin: params.input.canonicalOrigin }),
    ...(params.input.expectedRevision === undefined ? {} : { expectedRevision: params.input.expectedRevision }),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  return result(params.actionId, Object.freeze({
    localId,
    custody: 'daemon',
    target,
    state: next.state,
    revision: next.revision,
  }), 'live');
}

export const executePluginSettingsAdministrationAction: ExecutePluginSettingsAdministrationAction = Object.assign(async (params: PluginSettingsAdministrationActionParams) => {
  assertCurrent(params.signal);
  const parsed = PluginSettingsAdministrationActionInputSchemasV1[params.actionId].safeParse(params.input);
  if (!parsed.success) {
    return failure(params.actionId, 'invalid_arguments', 'Plugin Settings action input is invalid.');
  }
  const input = parsed.data as ParsedActionInput;
  try {
    const publishedStatus = readVerifiedPatAccountSecretStatus(params, input);
    if (publishedStatus) return publishedStatus;
    const isSecretAction = params.actionId.startsWith('plugins.settings.secret.');
    const account = await resolveRequestingAccount(params, isSecretAction);
    return await runWithServerHttpBaseUrl(account.serverUrl, () => (isSecretAction ? executeSecretAction : executeSettingsAction)({
      actionId: params.actionId,
      input,
      account,
      ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    }));
  } catch (error) {
    const code = readSafePluginErrorCode(error);
    const daemonSecret = params.actionId === 'plugins.settings.secret.delete' && input.secretDaemonTarget;
    const conflict = daemonSecret && isPluginError(error) ? readDaemonPluginSecretConflictDetailsV1(code ?? undefined, error.details) : undefined;
    const details = conflict && daemonSecret && conflict.localId === input.localId
      && conflict.target.serverIdentityId === daemonSecret.serverIdentityId && conflict.target.machineId === daemonSecret.machineId
      && conflict.canonicalOrigin === input.canonicalOrigin ? conflict : undefined;
    if (params.signal?.aborted && details === undefined && code !== 'plugin_settings_outcome_unknown' && code !== 'plugin_secret_outcome_unknown') throw error;
    const normalized = await normalizeFailure(error);
    return failure(params.actionId, normalized.code, normalized.message, details);
  }
}, {
  admitInput: async (params: PluginSettingsAdministrationActionParams): Promise<ActionExecuteFailure | null> => {
    assertCurrent(params.signal);
    if (params.actionId !== 'plugins.settings.set') return null;
    const parsed = PluginSettingsAdministrationActionInputSchemasV1[params.actionId].safeParse(params.input);
    if (!parsed.success) {
      return { ok: false, errorCode: 'invalid_arguments', error: 'Plugin Settings action input is invalid.' };
    }
    try {
      const input = parsed.data as ParsedActionInput;
      const account = await resolveRequestingAccount(params);
      const owner = await resolveSettingsOwner({ ...params, input, account });
      if (owner.kind === 'daemon') requireNonSecretDaemonField(owner.projection, input);
      else requireNonSecretAccountField(owner.account, input);
      assertCurrent(params.signal);
      return null;
    } catch (error) {
      if (params.signal?.aborted) throw error;
      const normalized = await normalizeFailure(error);
      return { ok: false, errorCode: normalized.code, error: normalized.message };
    }
  },
});
