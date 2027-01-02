import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1, CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1, CONNECTED_SERVICE_POOL_SHARE_RENEWAL_WARNING_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { resolveQualifiedConnectedAccountLabel } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { loadConnectedAccountLabels, type ConnectedAccountLabels } from '@/settings/connected/connectedAccountNames';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import axios from '@/api/client/credentialAxios';
import { randomUUID, randomBytes } from 'node:crypto';
import { executeConnectedServiceConfigurationActionV1, prepareConnectedServiceRevokeInputV1, type ConnectedServiceConfigurationActionHostV1 } from '@happier-dev/protocol/connect/execute-configuration-action';
import { buildRecoveryCreditConsumeIdempotencyKey } from '@happier-dev/protocol/connect/recoveryCreditConsumeIdempotencyKey';
import { ConnectedServiceQuotaRecoveryCreditConsumeRequestV1Schema,
  type ConnectedServiceQuotaRecoveryCreditConsumeRequestV1,
  type ConnectedServiceQuotaRecoveryCreditConsumeResponseV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, ConnectedAccountAuthenticationCommandRequestSchema, ConnectedAccountAttemptResponseSchema, ConnectedAccountServiceDescriptionActionResponseSchema, connectedAccountDaemonControlAnswer, CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, ConnectedAccountControlCommandRequestSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import type { ConnectedAccountAuthenticationActionPorts } from '@/plugins/runtime/connectedAccounts/authenticationHost';
import type { AccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import { SavedSecretSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { StoredCredentials } from '@/persistence';
import type { readAgentCatalogSnapshot, readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { resolveConnectedServicesServerApiTimeoutMs } from '@/api/client/connectedServicesServerApiTimeout';
import type { classifyActionTransportFailure } from '@/api/client/classifyServerEndpointError';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { DaemonContributionRegistryProjectionDescribeRequestSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { admitCliConnectedAccountPurposeDefaultTarget } from './purposeDefaultAdmission';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { captureSavedSecretReferencesForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import type { promoteSavedSecretsWithConnectedAccountCatalog } from "@/settings/secrets/hydrateSavedSecretCatalog";
import type { createCliConnectedAccountCatalogStore } from '@/settings/connectedAccounts/connectedAccountCatalogStore';
import type { readActiveConnectedAccountCatalog } from '@/settings/connectedAccounts/hydrateConnectedAccountCatalog';
import type { commitActiveConnectedAccountCatalog, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { AccountEncryptionCurrentnessUnavailableError } from '@/api/client/accountEncryptionCurrentness';
import { openQualifiedConnectedAccountContentEnvelope, openQualifiedConnectedAccountContentEnvelopeResultWithHistory, sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import {
  buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota,
  QualifiedConnectedAccountCredentialErrorV4Schema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  QualifiedConnectedAccountGroupListResponseV4Schema,
  QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountPresentationMetadataV4Schema,
  QualifiedConnectedAccountRefSchema,
  QualifiedConnectedAccountServiceRefSchema,
  QualifiedProviderAccountUsageWriteSuccessV4Schema,
  type QualifiedConnectedAccountGroupV4,
  type QualifiedConnectedAccountProfileV4,
  QualifiedProviderAccountUsageWriteV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { DEFAULT_CONNECTED_SERVICE_QUOTA_FRESHNESS_MS } from '@happier-dev/protocol/connect/account-usage-primitives';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { readConnectedAccountUsageConsentPoolMembers } from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import { isConnectedAccountStatusConsented } from '@/daemon/connectedServices/consent/connectedAccountStatusConsent';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import type { ConnectedMetadataCatalogV1 } from '@happier-dev/protocol/connect/connectedMetadataCatalogV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

export function createCliConnectedServiceQuotaAccountRead(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  storage: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>;
  source: Readonly<{ raw: Readonly<Record<string, unknown>>; version: number }>;
  settings: ReturnType<typeof accountSettingsParse>;
  signal?: AbortSignal;
  readHistoryWitness?: import('@/daemon/connectedServices/accountUsage/readQuota').ProviderAccountUsageReadOptions['readHistoryWitness'];
}>) {
  let admittedCatalog: Promise<ConnectedMetadataCatalogV1> | undefined;
  return {
    mode: input.storage.mode,
    material: input.storage.material ?? undefined,
    readPredecessorHistory: input.storage.readPredecessorHistory,
    targets: input.settings.usagePacingTargetsV1,
    readHistoryWitness: input.readHistoryWitness,
    async readEnteredMonthlyPrice(ref: QualifiedConnectedAccountRef,
      boundary: Readonly<{ assertCurrent(): Promise<void>; authorizeRequest: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null }>) {
      await boundary.assertCurrent();
      admittedCatalog ??= (async () => {
        const [{ createInvocationSavedSecretOperationContextV1 }, { createCliConnectedMetadataStore }, { resolveAccountSettingsScopeKey }] = await Promise.all([
          import('@/settings/secrets/hydrateSavedSecretCatalog'), import('@/settings/connected/connectedMetadataStore'),
          import('@/settings/accountSettings/accountSettingsScopeKey'),
        ]);
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: input.credentials,
          serverHttpBaseUrl: input.serverHttpBaseUrl, snapshot: { source: 'network', settings: input.settings,
            rawSettings: input.source.raw, settingsVersion: input.source.version, loadedAtMs: Date.now(), settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey(input.credentials) },
          isCurrent: async () => { try { await boundary.assertCurrent(); return true; } catch { return false; } },
        });
        return await createCliConnectedMetadataStore({ credentials: input.credentials, signal: input.signal, operationContext,
          authorizeRequest: boundary.authorizeRequest, serverHttpBaseUrl: input.serverHttpBaseUrl }).readAdmittedCatalog(input.storage);
      })();
      const catalog = await admittedCatalog;
      await boundary.assertCurrent();
      const [{ readConnectedSubscriptionMonthlyPriceV1 }, { isConnectedPresentationCatalogUsableV1 }] = await Promise.all([
        import('@happier-dev/protocol/connect/connectedAccountPresentationRowsV1'),
        import('@happier-dev/protocol/connect/connectedAccountPresentationSchemasV1'),
      ]);
      return isConnectedPresentationCatalogUsableV1(catalog.presentation) ? readConnectedSubscriptionMonthlyPriceV1(catalog.presentation, ref) : undefined;
    },
  };
}

type ConnectedServiceAction = NonNullable<ActionExecutorDeps['connectedServiceAction']>;
type ConnectedServiceActionInvocation = Parameters<ConnectedServiceAction>[0] & Readonly<{
  quotaHead?: import('@/api/client/qualifiedConnectedAccountApi').QualifiedProviderAccountUsageHeadV4;
  /** `false` when the caller has no use for the work waiting on a reset. */
  readPendingResetStarts?: import('@/daemon/connectedServices/accountUsage/readQuota').ProviderAccountUsageReadOptions['readPendingResetStarts'] | false;
}>;

export type ConsumeConnectedServiceActionRecoveryCredit = (input: Readonly<{
  sessionId?: string;
  request: ConnectedServiceQuotaRecoveryCreditConsumeRequestV1;
  context: ActionExecutorContext;
}>) => Promise<ConnectedServiceQuotaRecoveryCreditConsumeResponseV1>;

function withAgentAccountDisplayNames(result: object, labels: ConnectedAccountLabels): unknown {
  const nameAccount = (account: QualifiedConnectedAccountProfileV4) => {
    const label = labels ? resolveQualifiedConnectedAccountLabel({
      labelsByKey: labels, service: account.ref.service, accountId: account.ref.accountId,
    }) ?? undefined : undefined;
    const displayName = QualifiedConnectedAccountPresentationMetadataV4Schema.shape.displayName.safeParse(label);
    // An absent display name lets the tool use the service and ID.
    return { ...account, displayName: displayName.success ? displayName.data : undefined };
  };
  const nameGroup = (group: QualifiedConnectedAccountGroupV4) => {
    const key = connectedEntitySubjectKeyV1({ kind: 'group', ...group.ref });
    const displayName = labels?.[key]?.trim();
    return displayName ? { ...group, displayName } : group;
  };

  if ('pools' in result) {
    const list = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1[CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1].safeParse(result);
    if (list.success) return {
      ...list.data,
      accounts: list.data.accounts.map(row => ({ ...row, account: nameAccount(row.account) })),
      pools: list.data.pools.map(row => ({ ...row, pool: nameGroup(row.pool) })),
    };
  } else if ('group' in result) {
    const group = QualifiedConnectedAccountGroupV4Schema.safeParse(result.group);
    if (group.success) return { ...result, group: nameGroup(group.data) };
  } else {
    const catalog = ConnectedAccountServiceDescriptionActionResponseSchema.safeParse(result);
    if (catalog.success && catalog.data.status === 'described') {
      return { ...catalog.data, accounts: catalog.data.accounts.map(nameAccount) };
    }
  }
  return result;
}

export function createCliConnectedServiceAction(params: Readonly<{
  credentials: StoredCredentials;
  authenticationHost?: ConnectedAccountAuthenticationActionPorts;
  consumeRecoveryCredit?: ConsumeConnectedServiceActionRecoveryCredit;
  serverHttpBaseUrl?: string;
  serverId: string;
  operationContext?: SavedSecretOperationContextV1;
  isCredentialCurrent?: () => boolean | Promise<boolean>;
  requirePublishedQuotaSource?: true;
  openTeamCredentialQuotaTunnel?: import('@/providers/broker/teamCredentialQuotaClient').TeamCredentialQuotaTunnelOpen;
  quotaAccountRead?: ReturnType<typeof createCliConnectedServiceQuotaAccountRead>;
  readHomeDomainAction?(): ActionExecutorDeps['homeDomainAction'];
  readTeamCredentialShareRecord?(): ActionExecutorDeps['teamCredentialShareRecord'];
  readServerFeaturesSnapshot?(): Promise<CliServerFeaturesSnapshot | undefined>;
  resolveHeaders(context: ActionExecutorContext, actionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>): Readonly<Record<string, string>> | null;
  callMachineAction(input: Readonly<{ machineId: string; serverId?: string; method: string; request: unknown; signal?: AbortSignal; timeoutMs?: number | null;
    authority?: ActionExecutorContext['authority']; authorization?: ActionExecutorContext['rpcSessionAuthorization'];
    context?: ActionExecutorContext; effectActionId?: string; exactMachine?: true }>): Promise<unknown>;
}>): ConnectedServiceAction & ((args: ConnectedServiceActionInvocation) => ReturnType<ConnectedServiceAction>) {
  const invoke = async ({ actionId, input, context, signal, quotaHead, readPendingResetStarts }: ConnectedServiceActionInvocation, prepare: boolean) => {
    const { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } = await import("@/api/client/serverHttpBaseUrl");
    const serverHttpBaseUrl = params.operationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
    const run = async () => {
      const [{ createCliConnectedAccountCatalogStore }, { getActiveAccountSettingsSnapshotLifetimeToken }] = await Promise.all([import("@/settings/connectedAccounts/connectedAccountCatalogStore"), import("@/settings/accountSettings/activeAccountSettingsSnapshot")]);
      const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
      const authorizeRequest = (request: Readonly<{ method: string; path: string; body?: unknown }>) => params.resolveHeaders(context, actionId, request);
      const catalogInput = { credentials: params.credentials, signal, operationContext: params.operationContext, authorizeRequest };
      const catalogStore = createCliConnectedAccountCatalogStore(catalogInput);
      type MetadataStore = ReturnType<(typeof import('@/settings/connected/connectedMetadataStore'))['createCliConnectedMetadataStore']>;
      let metadataStore: MetadataStore | undefined;
      let preparedMetadataCleanup: Awaited<ReturnType<MetadataStore['prepareCleanup']>> | undefined;
      const readMetadataStore = async () => metadataStore ??= (await import('@/settings/connected/connectedMetadataStore')).createCliConnectedMetadataStore({
        ...catalogInput, serverHttpBaseUrl,
        ...(params.isCredentialCurrent ? { isCredentialCurrent: params.isCredentialCurrent } : {}),
      });
      const assertReadCurrent = async () => {
        signal?.throwIfAborted();
        const operation = params.operationContext;
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'scope-retired' });
        }
        const { getActiveAccountSettingsSnapshotLifetimeToken } = await import("@/settings/accountSettings/activeAccountSettingsSnapshot");
        if (operation ? operation.credentials.token !== params.credentials.token || !await operation.isCurrent()
          : getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'scope-retired' });
        }
        signal?.throwIfAborted();
      };
      let authenticationRuntime: Promise<AccountExecutionRuntime> | undefined;
      const readAuthenticationHost = async () => {
        if (params.authenticationHost) return params.authenticationHost;
        // Daemon/core Action factories do not carry the CLI journey's retained
        // host. Compose the same Account owner here, after ordinary admission,
        // so attempt-only continuations never become unaddressed native RPCs.
        authenticationRuntime ??= import('@/plugins/runtime/accountExecutionRuntime').then(({ resolveAccountExecutionRuntime }) =>
          resolveAccountExecutionRuntime({ ...(signal ? { signal } : {}), accountExecution: {
            credentials: params.credentials, serverUrl: serverHttpBaseUrl, serverId: params.serverId,
            isCurrent: () => !signal?.aborted,
            ...(params.isCredentialCurrent ? { isCredentialCurrent: params.isCredentialCurrent } : {}),
            ...(params.operationContext ? { savedSecretOperationContext: params.operationContext } : {}),
          } }));
        const authenticationHost = (await authenticationRuntime).registry.connectedAccountAuthenticationHost;
        if (!authenticationHost) throw createActionExecuteFailureError({ ok: false, errorCode: 'connected_account_service_unavailable', error: 'connected_account_service_unavailable' });
        return authenticationHost;
      };
      const resolveCredentialStorage = async () => {
        await assertReadCurrent();
        const headers = authorizeRequest({ method: 'GET', path: '/v1/account/encryption/currentness' });
        if (!headers) throw Object.assign(new Error('action_authorization_unavailable'), { code: 'action_authorization_unavailable' });
        const current = await resolveCliAccountContentStorageContext({ credentials: params.credentials, serverBaseUrl: serverHttpBaseUrl,
          authorizationHeaders: headers, ...(signal ? { signal } : {}), usage: 'fresh-authority' });
        await assertReadCurrent();
        return current;
      };
      const readQuotaAccountSettings = async (storageRead: ReturnType<typeof resolveCliAccountContentStorageContext>) => {
        const settingsRead = (async () => {
          const fetched = await host.request({ path: '/v2/account/settings', method: 'GET' });
          await assertReadCurrent();
          return accountSettingsV2Answer.parse(fetched);
        })().then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
        const storage = await storageRead;
        await assertReadCurrent();
        const { accountSettingsWriteAuthorityFromStorage, readAccountSettingsV2Raw } = await import("@/settings/accountSettings/updateAccountSettingsV2WithRetry");
        const source = await readAccountSettingsV2Raw({ credentials: params.credentials, signal, deps: {
          resolveAccountSettingsWriteAuthority: async () => accountSettingsWriteAuthorityFromStorage(storage),
          fetchSettings: async () => {
            const settings = await settingsRead;
            if (!settings.ok) throw settings.error;
            return settings.value;
          },
        } });
        return { storage, source };
      };
      const host: ConnectedServiceConfigurationActionHostV1 = {
      readAccountCredential: async ref => {
        await assertReadCurrent();
        const encoded = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref));
        const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(await host.request({ method: 'GET',
          path: `/v4/connect/qualified/credential?ref=${encoded}` }));
        await assertReadCurrent();
        return credential;
      },
      openAccountCredential: async envelope => {
        const current = await resolveCredentialStorage();
        if (current.mode === 'plain') return openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope });
        const opened = await openQualifiedConnectedAccountContentEnvelopeResultWithHistory({ kind: 'credential', accountMode: 'e2ee',
          envelope, material: current.material, readPredecessorHistory: current.readPredecessorHistory });
        return opened.status === 'opened' ? opened.value ?? null : null;
      },
      sealAccountCredential: async payload => {
        const current = await resolveCredentialStorage();
        return current.mode === 'plain'
          ? sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', payload, randomBytes })
          : sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', payload, material: current.material, writePolicy: current.admittedWritePolicy, randomBytes });
      },
      async createSavedSecretResourceId() {
        const current = await resolveCredentialStorage();
        const { allocateSavedSecretResourceIdForOperation } = await import('@/settings/secrets/hydrateSavedSecretCatalog');
        return allocateSavedSecretResourceIdForOperation(params.credentials, current.mode);
      },
      prepareAccountCredentialSecretRotations: async ({ secrets }) => {
        const { prepareOwnedSavedSecretCredentialRotationsForOperation } = await import('@/settings/secrets/personalSavedSecretActionHost');
        return prepareOwnedSavedSecretCredentialRotationsForOperation({ credentials: params.credentials, secrets, serverHttpBaseUrl, signal,
          ...(params.operationContext ? { operationContext: params.operationContext } : {}),
          ...(params.isCredentialCurrent ? { isCredentialCurrent: params.isCredentialCurrent } : {}) });
      },
      // The Saved Secret owner's one transaction: the key resources and the credential that references them.
      promoteAccountCredentialSecrets: async ({ secrets, credential }) => {
        const current = await resolveCredentialStorage();
        const { promoteConnectedAccountCredentialSecrets } = await import('@/settings/secrets/promoteConnectedAccountCredentialSecrets');
        const result = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => promoteConnectedAccountCredentialSecrets({
          credentials: params.credentials, accountMode: current.mode, secrets, credential,
          ...(params.operationContext ? { operationContext: params.operationContext } : {}), ...(signal ? { signal } : {}),
          authorizeRequest: request => {
            const headers = params.resolveHeaders(context, 'secrets.shared.promote', request);
            // Authority that retired while authorizing never sends the write.
            return params.isCredentialCurrent?.() === false ? null : headers;
          } }));
        if (result.status === 'invalid' && result.authorizationFailure?.errorCode) {
          const errorCode = result.authorizationFailure.errorCode;
          throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, failureCause: result.authorizationFailure });
        }
        if (result.status === 'unavailable') await assertReadCurrent();
        return result.status;
      },
      deleteCreatedAccountSecrets: async ({ resourceIds }) => {
        const home = params.readHomeDomainAction?.();
        if (!home) return 'incomplete';
        const [{ createCliPersonalSavedSecretActionExecute }, { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 }] = await Promise.all([
          import('@/settings/secrets/personalSavedSecretActionHost'),
          import('@happier-dev/protocol/account/settings/personalSavedSecretActionsV1'),
        ]);
        const execute = createCliPersonalSavedSecretActionExecute({ credentials: params.credentials, home, serverHttpBaseUrl,
          operationContext: params.operationContext, isCredentialCurrent: params.isCredentialCurrent, onlyIfUnshared: true });
        const actionContext = { ...context, signal };
        const { secrets } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(
          await execute({ actionId: 'secrets.list', input: {}, context: actionContext }));
        const candidates = new Set(resourceIds);
        let status: 'complete' | 'incomplete' = 'complete';
        for (const secret of secrets) {
          if (!candidates.has(secret.secretId)) continue;
          try {
            await execute({ actionId: 'secrets.delete', input: { secretId: secret.secretId, expectedUpdatedAt: secret.updatedAt }, context: actionContext });
          } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
            if (code !== 'in_use' && code !== 'resource_in_use' && code !== 'resource_not_found'
              && code !== 'not_found' && code !== 'managed_resources_review_required') status = 'incomplete';
          }
        }
        return status;
      },
      readSetupCatalog: async () => {
        await assertReadCurrent();
        const [{ readCurrentContributionRegistry }, { projectConnectedAccountDescriptors }, { listProviderGatewayContributionsV1 },
          { resolveCredentialedConnectedAccountAuthenticationPlacement }, { isAccountDirectConnectedAccountModeV1 }] = await Promise.all([
          import('@/agent/catalog/snapshot'), import('@/plugins/projection/registry/connectedAccounts'),
          import('@happier-dev/protocol/providers/gatewayContributionsV1'),
          import('@/plugins/runtime/connectedAccounts/authenticationHost'),
          import('@happier-dev/protocol/connect/plugin-connected-account-authentication-v2'),
        ]);
        const registry = readCurrentContributionRegistry();
        const descriptors = Object.values(projectConnectedAccountDescriptors(registry));
        await assertReadCurrent();
        return { status: 'ready', services: descriptors.flatMap(descriptor => {
          const placement = resolveCredentialedConnectedAccountAuthenticationPlacement(descriptor.authentication);
          // Saved-key authoring uses the Account credential owner rather than beginning a provider attempt.
          const unavailableReason = descriptor.availability.state !== 'available' ? descriptor.availability.reason
            : placement.kind === 'unavailable' && !descriptor.authentication.modes.some(isAccountDirectConnectedAccountModeV1)
              ? placement.code : null;
          return descriptor.pluginId ? [{
            service: { pluginId: descriptor.pluginId, localId: descriptor.id }, descriptor,
            canAdd: unavailableReason === null, reason: unavailableReason,
          }] : [];
        }), gateways: listProviderGatewayContributionsV1([...registry.providersByContributionKey.entries()]
          .map(([contributionKey, provider]) => ({ contributionKey, definition: provider.definition, provenance: provider.provenance }))),
        };
      },
      assertCurrent: () => {
        signal?.throwIfAborted();
        if (actionId === 'connectedServices.configuration.get' || actionId === 'connectedServices.configuration.replace') catalogStore.assertCurrent();
      },
      configurationCatalog: {
        read: async () => {
          const admitted = await catalogStore.readAdmittedCatalog('configurations');
          return admitted.status === 'unavailable' && admitted.reason === 'authority-not-confirmed'
            ? catalogStore.readCatalog('configurations') : admitted;
        },
        resolveMode: async target => {
          const { readCurrentContributionRegistry } = await import("@/agent/catalog/snapshot");
          const descriptor = [...readCurrentContributionRegistry().connectedAccountDescriptorsById.values()].find(candidate =>
            candidate.pluginId === target.service.pluginId && candidate.definition.id === target.service.localId);
          return descriptor?.definition.authentication.modes.find(mode => mode.id === target.modeId) ?? null;
        },
        hasSecret: async reference => {
          const [{ captureSavedSecretReferencesForOperation }, { resolveAccountSettingsScopeKey }] = await Promise.all([import("@/settings/secrets/savedSecretCatalogRead"), import("@/settings/accountSettings/accountSettingsScopeKey")]);
          await captureSavedSecretReferencesForOperation({ expectedScopeKey: resolveAccountSettingsScopeKey(params.credentials),
            references: [reference], operationContext: params.operationContext, signal });
          await assertReadCurrent();
          return true;
        },
        createRevision: randomUUID,
        write: async write => {
          await assertReadCurrent();
          if (write.newSecrets.length) {
            const timestamp = Date.now();
            const { promoteSavedSecretsWithConnectedAccountCatalog } = await import("@/settings/secrets/hydrateSavedSecretCatalog");
            const result = await promoteSavedSecretsWithConnectedAccountCatalog({ ...catalogInput,
              preparedSavedSecrets: write.newSecrets.map(({ id, fieldId, value }) => ({ id,
                record: SavedSecretSchema.parse({ id, name: `Connected Account ${fieldId}`.slice(0, 100), kind: 'other',
                  encryptedValue: { _isSecretValue: true, value }, createdAt: timestamp, updatedAt: timestamp }) })),
              connectedAccountCatalog: { expectedRevision: write.expectedRevision, record: write.record },
              selectedSecrets: Object.values(write.selectedSecrets ?? {}),
              authorizeRequest: request => params.resolveHeaders(context, 'secrets.shared.promote', request) });
            if (result.status === 'applied') return { status: 'applied' };
            if (result.status === 'conflict') return { status: 'conflict' };
            throw Object.assign(new Error(result.status), { code: result.status === 'outcome_unknown'
              ? 'outcome_unknown' : 'connected_account_configuration_persistence_unavailable' });
          }
          const result = await catalogStore.writeRecord(write);
          if (result.status === 'updated') {
            try {
              await assertReadCurrent();
              const catalog = { status: 'ready' as const, revision: result.revision, record: write.record };
              if (params.operationContext) await params.operationContext.commitConnectedAccountCatalog({ key: 'configurations', catalog });
              else {
                const [{ commitActiveConnectedAccountCatalog }, { resolveAccountSettingsScopeKey }] = await Promise.all([import("@/settings/accountSettings/activeAccountSettingsSnapshot"), import("@/settings/accountSettings/accountSettingsScopeKey")]);
                commitActiveConnectedAccountCatalog({ scopeKey: resolveAccountSettingsScopeKey(params.credentials), lifetimeToken,
                key: 'configurations', catalog });
              }
            } catch { /* A content-free durable ACK survives Account retirement. */ }
          }
          return result;
        },
      },
      setConnectedLabel: async value => (await readMetadataStore()).setLabel(value),
      setConnectedAcknowledgement: async value => (await readMetadataStore()).setAcknowledgement(value),
      prepareConnectedMetadataCleanup: async ({ subject }) => {
        preparedMetadataCleanup = await (await readMetadataStore()).prepareCleanup(subject);
      },
      cleanupConnectedMetadata: async ({ subject }) => (await readMetadataStore()).cleanup(subject, preparedMetadataCleanup),
      request: async (request) => {
        const headers = authorizeRequest(request);
        if (!headers) throw Object.assign(new Error('action_authorization_unavailable'), { code: 'action_authorization_unavailable' });
        signal?.throwIfAborted();
        const [{ resolveConnectedServicesServerApiTimeoutMs }, { classifyActionTransportFailure }] = await Promise.all([import("@/api/client/connectedServicesServerApiTimeout"), import("@/api/client/classifyServerEndpointError")]);
        if (actionId === 'connectedServices.accounts.credentials.save') await assertReadCurrent();
        const response = await axios.request<unknown>({
          url: `${serverHttpBaseUrl}${request.path}`,
          method: request.method, headers: { ...headers,
            ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          ...(request.body === undefined ? {} : { data: request.body }),
          timeout: resolveConnectedServicesServerApiTimeoutMs(),
          ...(signal ? { signal } : {}), validateStatus: () => true,
        }).catch((error: unknown) => {
          const failure = classifyActionTransportFailure(error, {
            mutation: request.method !== 'GET', requestIssued: true,
            cancelled: signal?.aborted === true || axios.isCancel(error),
          });
          if (!failure) throw error;
          const code = failure === 'network' ? 'server_unreachable' : failure;
          if (code === 'cancelled') throw Object.assign(new Error(code), { code });
          const stage = 'connected_services.home_request';
          const requestId = context.actionRequestId ?? randomUUID();
          logger.warnLocalFile('[ConnectedServices] Action refused', JSON.stringify({ requestId, code, stage }));
          throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, requestId,
            failureCause: projectActionFailureCauseV1(error, stage) });
        });
        if (response.status < 200 || response.status >= 300) {
          const code = response.data && typeof response.data === 'object' && 'error' in response.data && typeof response.data.error === 'string'
            ? response.data.error : [404, 405, 501].includes(response.status) ? 'unsupported' : 'connected_service_operation_failed';
          const credentialError = QualifiedConnectedAccountCredentialErrorV4Schema.safeParse(response.data);
          const resetAt = response.data && typeof response.data === 'object' && 'resetAtMs' in response.data
            && typeof response.data.resetAtMs === 'number' ? new Date(response.data.resetAtMs).toISOString() : null;
          const error = code === 'connect_group_profile_runtime_cooldown'
            ? `This account reached its limit${resetAt ? ` and can be used again at ${resetAt}` : ''}.` : code;
          // The Home's own refusal reaches the person. After a 5xx the change may still have been made.
          throw Object.assign(response.status < 500 ? createActionExecuteFailureError({ ok: false, errorCode: code, error }) : new Error(code), { code,
            ...(credentialError.success && credentialError.data.error === 'managed_resources_review_required'
              ? { resources: credentialError.data.resources } : {}) });
        }
        return response.data;
      },
      mutatePurposeBindings: async (mutate) => {
        const { readActiveConnectedAccountCatalog } = await import("@/settings/connectedAccounts/hydrateConnectedAccountCatalog");
        const current = await readActiveConnectedAccountCatalog({ ...catalogInput, key: 'purposes' });
        if (current.status !== 'ready' || current.record.key !== 'purposes') throw Object.assign(
          new Error('Connected Account purpose authority unavailable'), { code: 'connected_account_purpose_catalog_unavailable' });
        const mutation = mutate(current.record.value);
        if (!mutation) return;
        const value = ConnectedPurposeCatalogV1Schema.parse(mutation.purposeBindings);
        const result = await catalogStore.writeRecord({ record: { key: 'purposes', value }, expectedRevision: current.revision });
        if (result.status !== 'updated') throw Object.assign(new Error(`Connected purpose mutation ${result.status}`), {
          code: result.status === 'conflict' || result.status === 'settings-conflict'
            ? 'account_settings_conflict' : 'connected_account_purpose_catalog_unavailable',
        });
        // The content-free ACK remains applied if the captured Account retires.
        // Publication is fenced; no private readback or replay is required here.
        try {
          catalogStore.assertCurrent();
          const catalog = { status: 'ready' as const, revision: result.revision, record: { key: 'purposes' as const, value } };
          if (params.operationContext) await params.operationContext.commitConnectedAccountCatalog({ key: 'purposes', catalog });
          else {
            const [{ commitActiveConnectedAccountCatalog }, { resolveAccountSettingsScopeKey }, { connectedAccountStartIdentity }] = await Promise.all([
              import('@/settings/accountSettings/activeAccountSettingsSnapshot'),
              import('@/settings/accountSettings/accountSettingsScopeKey'),
              import('@/settings/connectedAccounts/purposeCatalogStartControl'),
            ]);
            commitActiveConnectedAccountCatalog({ scopeKey: resolveAccountSettingsScopeKey(params.credentials), lifetimeToken,
              key: 'purposes', catalog, startIdentity: connectedAccountStartIdentity(params.credentials) });
          }
        } catch {
          // An acknowledged effect is not a failed mutation when its private
          // projection is no longer publishable to the captured incumbent.
        }
      },
      admitPurposeTarget: async input => {
        await assertReadCurrent();
        const admitted = await admitCliConnectedAccountPurposeDefaultTarget({ input,
          runtime: { credentials: params.credentials, serverHttpBaseUrl,
            isCurrent: async () => { await assertReadCurrent(); return true; } },
          ...(signal ? { signal } : {}),
          readProfile: () => host.request({ method: 'GET', path: '/v1/account/profile' }),
          readMachineProjection: machineId => params.callMachineAction({ machineId,
            ...(params.serverId ? { serverId: params.serverId } : {}),
            method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
            request: DaemonContributionRegistryProjectionDescribeRequestSchema.parse({ machineId, selection: 'connectedAccountAdmission' }),
            ...(signal ? { signal } : {}),
            authority: context.authority, authorization: context.rpcSessionAuthorization, context, effectActionId: actionId, exactMachine: true,
          }),
        });
        if (!admitted) return null;
        // This is a preference, not consumer permission. Its runtime re-admits the
        // declaration; the existing catalog transport fences captured Account CAS.
        return () => catalogStore.assertCurrent();
      },
      resolveAgent: async (agentId) => {
        const { readAgentCatalogSnapshot } = await import("@/agent/catalog/snapshot");
        const agent = readAgentCatalogSnapshot().agentDefinitionsById.get(agentId);
        if (!agent?.pluginId) return null;
        const pluginId = agent.pluginId;
        return { agentId, title: agentId, identity: agent.identity ?? null,
          connectedAccounts: (agent.richDefinition?.definition.connectedAccounts ?? []).map((declaration) => ({
            ...declaration, service: qualifyPluginContributionReferenceV1(declaration.service, pluginId),
          })),
        };
      },
      resetQuota: async ({ sessionId, serviceId, profileId, providerCreditId, sourceSnapshotFetchedAtMs }) => {
        if (!params.consumeRecoveryCredit) return { ok: false, errorCode: 'connected_service_quota_recovery_credit_unavailable',
          error: 'connected_service_quota_recovery_credit_unavailable' };
        const request = ConnectedServiceQuotaRecoveryCreditConsumeRequestV1Schema.parse({ serviceId, profileId,
          idempotencyKey: buildRecoveryCreditConsumeIdempotencyKey({ serviceId, profileId, providerCreditId, sourceSnapshotFetchedAtMs,
            requestId: context.actionRequestId || randomUUID() }),
          ...(providerCreditId ? { providerCreditId } : {}),
        });
        return await params.consumeRecoveryCredit({ sessionId, request, context });
      },
      readTeamCredentialQuota: async ({ resourceId }) => {
        await assertReadCurrent();
        const { createTeamCredentialQuotaReader, openTeamCredentialQuotaAtHome } = await import('@/providers/broker/teamCredentialQuotaClient');
        const { PROVIDER_BROKER_OPEN_HTTP_PATH_V1 } = await import('@happier-dev/protocol/providers/brokerRouteGrantV1');
        const binding = context.externalActionExecutionAuthorization?.binding;
        const read = createTeamCredentialQuotaReader({
          ...(binding ? { initiatorMachineId: binding.machineId, initiatorAccountId: binding.accountId } : {}),
          openBroker: async (request, readSignal) => {
            const requestHeaders = authorizeRequest({ method: 'POST', path: PROVIDER_BROKER_OPEN_HTTP_PATH_V1, body: request });
            if (!requestHeaders) return { ok: false, reasonCode: 'access_removed' };
            const opened = await openTeamCredentialQuotaAtHome({ serverHttpBaseUrl, request, requestHeaders, signal: readSignal });
            if (!opened.ok || opened.routes.length === 0) return opened;
            if (binding?.accountEncryptionMode !== 'e2ee') {
              return { ok: false, reasonCode: 'quota_unavailable', reason: 'confidential_path_unavailable' };
            }
            return params.openTeamCredentialQuotaTunnel ? opened
              : { ok: false, reasonCode: 'quota_unavailable', reason: 'no_online_machine' };
          },
          openTunnel: params.openTeamCredentialQuotaTunnel ?? (async () => { throw new Error('recipient_quota_tunnel_unavailable'); }),
        });
        return await read({ resourceId, sessionId: binding?.sessionActionOrigin?.caller.sessionId, signal });
      },
      readQuota: async (input) => {
        const { readProviderAccountUsageQuotaV4 } = await import('@/daemon/connectedServices/accountUsage/readQuota');
        await assertReadCurrent();
        const base = serverHttpBaseUrl;
        const { runWithServerHttpBaseUrl } = await import("@/api/client/serverHttpBaseUrl");
        const result = await runWithServerHttpBaseUrl(base, async () => {
          const admitted = params.quotaAccountRead ?? await (async () => {
            const headers = authorizeRequest({ method: 'GET', path: '/v1/account/encryption/currentness' });
            if (!headers) throw Object.assign(new Error('action_authorization_unavailable'), { code: 'action_authorization_unavailable' });
            const { storage, source } = await readQuotaAccountSettings(resolveCliAccountContentStorageContext({
              credentials: params.credentials, serverBaseUrl: base, authorizationHeaders: headers, signal,
            }));
            return createCliConnectedServiceQuotaAccountRead({ credentials: params.credentials, serverHttpBaseUrl: base,
              storage, source, settings: accountSettingsParse(source.raw), signal });
          })();
          await assertReadCurrent();
          return await readProviderAccountUsageQuotaV4(input, {
            credentials: params.credentials, accountMode: admitted.mode, material: admitted.material,
            readPredecessorHistory: admitted.readPredecessorHistory,
            ...(quotaHead ? { head: quotaHead } : {}),
            readHistoryWitness: admitted.readHistoryWitness,
            ...(readPendingResetStarts === false ? { includePendingWork: false } : readPendingResetStarts ? { readPendingResetStarts } : {}),
            ...(params.requirePublishedQuotaSource ? { requirePublishedQuotaSource: true } : {}),
            targets: admitted.targets,
            readEnteredMonthlyPrice: () => admitted.readEnteredMonthlyPrice(input.source.ref, { assertCurrent: assertReadCurrent, authorizeRequest }),
            authorizeRequest, authorizePendingReadRequest: authorizeRequest,
            assertCurrent: assertReadCurrent, ...(signal ? { signal } : {}),
          });
        });
        await assertReadCurrent();
        return result;
      },
      setSubscriptionPrice: async value => (await readMetadataStore()).setSubscriptionPrice(value),
      readPoolSelection: async (input) => {
        await assertReadCurrent();
        const result = await params.callMachineAction({ machineId: input.machineId,
          ...(params.serverId ? { serverId: params.serverId } : {}),
          method: CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, request: input, ...(signal ? { signal } : {}),
        });
        await assertReadCurrent();
        return result;
      },
      authenticationCommand: async (machineId, command) => {
        await assertReadCurrent();
        const native = async (target: string, nativeCommand: typeof command) => ConnectedAccountAttemptResponseSchema.parse(await params.callMachineAction({ machineId: target, ...(params.serverId ? { serverId: params.serverId } : {}),
          method: nativeCommand.operation === 'read' && context.externalActionExecutionAuthorization?.binding.sessionActionOrigin
            ? CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD : CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
          request: ConnectedAccountAuthenticationCommandRequestSchema.parse({ v: 1, machineId: target, command: nativeCommand }),
          authority: context.authority, authorization: context.rpcSessionAuthorization, context, effectActionId: actionId, exactMachine: true,
          ...(signal ? { signal } : {}),
        }));
        const response = await (await readAuthenticationHost()).authenticationCommand(machineId, command, { signal, native });
        await assertReadCurrent();
        return response;
      },
      refreshAccountQuota: async ref => {
        const failure = (code: string) => ({ ok: false as const, errorCode: code, error: code });
        await assertReadCurrent();
        const observation = await (await readAuthenticationHost()).observeQuota(ref, async consent => {
          const { source } = await readQuotaAccountSettings(resolveCredentialStorage());
          const scope = { context: consent, accountId: ref.accountId, accountSettings: source.raw };
          if (isConnectedAccountStatusConsented({ ...scope, poolMember: false })) return true;
          if (consent.accountScoped || !consent.consent) return false;
          const query = new URLSearchParams({
            service: encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountServiceRefSchema, ref.service),
          });
          const { groups } = QualifiedConnectedAccountGroupListResponseV4Schema.parse(await host.request({
            method: 'GET', path: `/v4/connect/qualified/groups?${query}`,
          }));
          const poolMember = groups.some(group => readConnectedAccountUsageConsentPoolMembers(group.members).includes(ref.accountId));
          return isConnectedAccountStatusConsented({ ...scope, poolMember });
        }, signal);
        if ('ok' in observation) return observation;
        const { result, basis, usageIdentity } = observation;
        if (!result) return failure('unsupported_action');
        const snapshot = buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota({
          profile: { ref, providerIdentity: basis.credentialProviderIdentity, displayName: basis.credentialDisplayName },
          quota: result, usageIdentity, staleAfterMs: DEFAULT_CONNECTED_SERVICE_QUOTA_FRESHNESS_MS,
        });
        const storage = await resolveCredentialStorage();
        if (!basis.isCurrent()) return failure('stale_context');
        const body = QualifiedProviderAccountUsageWriteV4Schema.parse({
          source: { ref, bindingKind: 'account' },
          expectedCredentialRevision: basis.credentialRevision,
          expectedConfigurationRevision: basis.credentialConfigurationRevision,
          recordId: snapshot.recordId, recordKey: snapshot.recordKey, status: 'ok',
          fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
          ...(storage.mode === 'plain' ? { payloadMode: 'plain_json_v1', snapshot } : {
            payloadMode: 'sealed_account_scoped_v1',
            sealedPayload: sealProviderAccountUsageSnapshot({
              material: storage.material, writePolicy: storage.admittedWritePolicy, snapshot, randomBytes,
            }),
          }),
        });
        const outcome = QualifiedProviderAccountUsageWriteSuccessV4Schema.parse(await host.request({
          method: 'POST', path: '/v4/connect/qualified/provider-account-usage', body,
        }));
        return outcome.source?.status === 'skipped' ? failure(outcome.source.reason) : { applied: true };
      },
      controlCommand: async (machineId, command) => {
        await assertReadCurrent();
        const native = async (target: string, nativeCommand: typeof command) => connectedAccountDaemonControlAnswer.parse(await params.callMachineAction({
          machineId: target, ...(params.serverId ? { serverId: params.serverId } : {}),
          method: CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
          request: ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId: target, command: nativeCommand }),
          authority: context.authority, authorization: context.rpcSessionAuthorization, context, effectActionId: actionId, exactMachine: true,
          ...(signal ? { signal } : {}),
        }));
        const response = await (await readAuthenticationHost()).controlCommand(machineId, command, { signal, native });
        if (command.operation === 'listPendingAttempts' || command.operation === 'describeService'
          || command.operation === 'readConfiguration') await assertReadCurrent();
        return response;
      },
      listPendingAuthenticationAttempts: async ({ machineId, service }) => host.controlCommand!(machineId,
        { operation: 'listPendingAttempts', service }),
      };
      const spec = getActionSpec(actionId);
      const readOnlyAction = spec.sideEffectClass === 'read';
      if (readOnlyAction) await assertReadCurrent();
      try {
        const result = await (prepare ? prepareConnectedServiceRevokeInputV1(host, input) : executeConnectedServiceConfigurationActionV1(host, actionId, input));
        if (readOnlyAction) await assertReadCurrent();
        if (!prepare && readOnlyAction && spec.projectAgentToolOutput
          && (context.surface === 'agent' || context.surface === 'mcp') && context.actionCaller?.kind !== 'plugin'
          && result && typeof result === 'object' && ('accounts' in result || 'group' in result)) {
          const labels = params.operationContext
            ? await loadConnectedAccountLabels({ ...catalogInput, serverHttpBaseUrl, readOnly: true })
            : null;
          await assertReadCurrent();
          return withAgentAccountDisplayNames(result, labels);
        }
        if (prepare || actionId !== 'connectedServices.pools.members.add' || !result
          || typeof result !== 'object' || !('group' in result)) return result;

        const added = CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        if (!('connectedAccountId' in added) || !added.connectedAccountId) return result;
        const { group, connectedAccountId } = added;
        const renew = async () => {
          if (context.surface !== 'cli' || !isPresentUserHostInvocation(context)) return false;
          const snapshot = await params.readServerFeaturesSnapshot?.();
          if (snapshot?.status === 'ready' && readServerEnabledBit(snapshot.features, 'teams.credentialResources') === false) return true;
          const openRecord = params.readTeamCredentialShareRecord?.();
          const home = params.readHomeDomainAction?.();
          if (!openRecord || !home) return false;
          const { renewTeamCredentialPoolSharesForAccountV1 } = await import('@happier-dev/protocol/actions/executor/teamCredentialShare');
          return !await renewTeamCredentialPoolSharesForAccountV1({
            openRecord: async () => {
              const record = await openRecord({ actionId }, context);
              if (record.mode === 'needs_key' || record.mode === 'no_record') throw new Error('share_requires_account_key');
              return record;
            },
            readSharePage: input => home({ actionId: 'teams.credentials.sourceResources.list', input, context, signal }),
            pool: group,
            accountId: connectedAccountId,
          });
        };
        return await renew().catch(() => false) ? result : {
          ...result, shareRenewalWarning: CONNECTED_SERVICE_POOL_SHARE_RENEWAL_WARNING_V1,
        };
      } catch (error) {
        // The Action boundary already carries the Account owner's typed refusals.
        // Supply a cause here for currentness failures without an Action result.
        if (error instanceof AccountEncryptionCurrentnessUnavailableError && !parseActionExecuteFailure(error)) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'action_failed',
            error: 'Account encryption currentness is unavailable',
            failureCause: projectActionFailureCauseV1(error, undefined, { allowUnknownErrorCode: true }) });
        }
        throw error;
      } finally {
        // A supplied journey/Session host keeps its own lifetime. Only this
        // one-shot Account composition belongs to the current Action.
        await authenticationRuntime?.then(runtime => runtime.registry.dispose(), () => undefined).catch(() => {
          logger.warnLocalFile('[ConnectedServices] Failed to dispose one-shot Account runtime');
        });
      }
    };
    return runWithServerHttpBaseUrl(serverHttpBaseUrl, run);
  };
  const execute = (args: ConnectedServiceActionInvocation) => invoke(args, false);
  return Object.assign(execute, { prepareInput: (args: Parameters<NonNullable<NonNullable<ActionExecutorDeps['connectedServiceAction']>['prepareInput']>>[0]) => invoke(args, true) });
}
