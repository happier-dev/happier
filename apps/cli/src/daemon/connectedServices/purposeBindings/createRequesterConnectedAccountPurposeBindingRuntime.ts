import {
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED,
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
} from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { readConnectedAccountPurposeProfileState } from '@happier-dev/cli-common/connectedAccounts';
import type { QualifiedConnectedAccountProfileV4, QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import { createCliPrivateLabelActionOpener } from '@/api/privateLabels';
import { createConnectedAccountActionTeamResourceCatalogReader } from './actionTeamResourceCatalog';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createRequesterTeamCredentialDirectMaterialClient } from '../directMaterial/teamCredentialDirectMaterialClient';
import { listQualifiedConnectedAccountsV4, listQualifiedConnectedAccountGroupsV4, readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ApiClient } from '@/api/api';
import type { PluginReloadController, PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '../qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner, type QualifiedConnectedAccountRuntimeQuota } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createSessionGrantConnectedAccountRuntime } from '../sessionGrants/sessionGrantConnectedAccounts';
import { createConnectedAccountDaemonConfigurationOwner } from '../ConnectedAccountDaemonRuntime';
import type { ConnectedServiceQualifiedAuthGroupApi } from '../spawnBindingAccountApi';
import { createActiveAccountSettingsConnectedAccountPurposeBindingStore } from './ConnectedAccountPurposeBindingOwner';
import { createDaemonConnectedAccountPurposeBindingRuntime } from './createDaemonConnectedAccountPurposeBindingRuntime';

/** One requester-qualified purpose composition for finite Actions and retained Sessions. */
export function createRequesterConnectedAccountPurposeBindingRuntime(input: Readonly<{
  operationContext: SavedSecretOperationContextV1;
  accountId: string;
  serverId: string;
  machineId?: string;
  reloadController: Pick<PluginReloadController, 'acquireRuntimeRegistry' | 'tryAcquireRuntimeRegistry' | 'isRuntimeRegistryCurrent' | 'subscribe'>;
  nativeReloadController?: Parameters<typeof createDaemonConnectedAccountPurposeBindingRuntime>[0]['nativeReloadController'];
  getAccountEncryptionMode: ApiClient['getAccountEncryptionMode'];
  isCurrent(signal?: AbortSignal): Promise<boolean>;
  signal?: AbortSignal;
  resolveQualifiedConnectedAccountV4Support: Parameters<typeof createDaemonConnectedAccountPurposeBindingRuntime>[0]['resolveQualifiedConnectedAccountV4Support'];
  coordinatorInventoryIsObserved?: () => boolean;
  readAccountRuntime?: Parameters<typeof createDaemonConnectedAccountPurposeBindingRuntime>[0]['readAccountRuntime'];
  readQuotaRuntime?: Parameters<typeof createDaemonConnectedAccountPurposeBindingRuntime>[0]['readQuotaRuntime'];
  allowNativeAccountCredentials: boolean;
  openTeamDirect?: Parameters<typeof createDaemonConnectedAccountPurposeBindingRuntime>[0]['openTeamDirect'];
  executeTeamCredentialBrokerAction?: Parameters<typeof createDaemonConnectedAccountPurposeBindingRuntime>[0]['executeTeamCredentialBrokerAction'];
  resolvePlatformOperationRequestHeaders?: Parameters<typeof createRequesterTeamCredentialDirectMaterialClient>[0]['resolvePlatformOperationRequestHeaders'];
}>) {
  const operationContext = input.operationContext;
  const credentials = operationContext.credentials;
  const withHome = async <T>(read: () => Promise<T>, signal?: AbortSignal) => {
    input.signal?.throwIfAborted();
    signal?.throwIfAborted();
    const result = await runWithServerHttpBaseUrl(operationContext.serverHttpBaseUrl, read);
    input.signal?.throwIfAborted();
    signal?.throwIfAborted();
    return result;
  };
  const store = createActiveAccountSettingsConnectedAccountPurposeBindingStore({ credentials, operationContext });
  const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials,
    getAccountEncryptionMode: input.getAccountEncryptionMode, operationContext,
    secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: runWithServerHttpBaseUrl(operationContext.serverHttpBaseUrl,
      () => resolveAccountSettingsScopeKey(credentials)), operationContext }),
  });
  const configurationOwner = createConnectedAccountDaemonConfigurationOwner({ reloadController: input.reloadController,
    persistence: persistence.configuration });
  const machine = operationContext.machineAdmission;
  const foreignHeldRun = machine && machine.actorAccountId !== machine.custodianAccountId
    ? credentials.heldWorkflowRun : undefined;
  const findLentAccount = (account: QualifiedConnectedAccountRef) =>
    foreignHeldRun?.birth.signIns?.accounts.find(entry => sameQualifiedConnectedAccountRef(entry.account, account));
  const findGrant = (account: QualifiedConnectedAccountRef) => {
    const lent = findLentAccount(account);
    return lent && !('refusal' in lent.content) ? { account: lent.account, content: lent.content } : undefined;
  };
  const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({ reloadController: input.reloadController,
    credentials, getAccountEncryptionMode: async (signal, options) => await withHome(() => input.getAccountEncryptionMode({ ...options, signal })),
    isAccountRuntimeCurrent: input.isCurrent, runAccountOperation: withHome,
    configuration: persistence.configuration, configurationOwner });
  // An encrypted guest's due Run uses the same grants as its Sessions. It has no Account key.
  const materialization = foreignHeldRun
    ? createSessionGrantConnectedAccountRuntime<QualifiedConnectedAccountRuntimeQuota, PluginRuntimeRegistryLease['registry']>(findGrant, input.reloadController, input.accountId)
    : established;
  const assertCurrent = async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (input.signal?.aborted || !operationContext.readSnapshot()) throw Object.assign(new Error('requester_account_context_unavailable'), { code: 'requester_account_context_unavailable' });
  };
  const scopedAccounts = (accounts: readonly QualifiedConnectedAccountProfileV4[]) =>
    foreignHeldRun ? accounts.filter(({ ref }) => findGrant(ref) !== undefined) : accounts;
  const qualifiedConnectedAccountApi = {
    readGroup: async ({ service, groupId, signal, shareInFlight }: Parameters<ConnectedServiceQualifiedAuthGroupApi['readGroup']>[0]) => {
      await assertCurrent(signal);
      return await withHome(() => readQualifiedConnectedAccountGroupV4({
        token: credentials.token, group: { service, groupId },
        ...(signal ? { signal } : {}),
        ...(shareInFlight ? { shareInFlight } : {}),
      }));
    },
    listAccounts: async ({ service, signal }: Pick<Parameters<typeof listQualifiedConnectedAccountsV4>[0], 'service' | 'signal'>) => {
      await assertCurrent(signal);
      const result = await withHome(() => listQualifiedConnectedAccountsV4({ token: credentials.token, service,
        requestPurpose: 'connected-accounts:requester-qualification', ...(signal ? { signal } : {}) }));
      return { ...result, accounts: scopedAccounts(result.accounts) };
    },
  };
  const directMaterial = createRequesterTeamCredentialDirectMaterialClient({ credentials,
    serverHttpBaseUrl: operationContext.serverHttpBaseUrl,
    resolvePlatformOperationRequestHeaders: input.resolvePlatformOperationRequestHeaders,
    readAccountEncryptionMode: signal => withHome(() => input.getAccountEncryptionMode({ usage: 'fresh-authority', signal }), signal),
  });
  const purposes = createDaemonConnectedAccountPurposeBindingRuntime({ establishedRuntimeOwner: materialization,
    credentialOwnerAccountId: input.accountId, readAccountRuntime: input.readAccountRuntime, workerMachineId: input.machineId, store, reloadController: input.reloadController,
    nativeReloadController: input.nativeReloadController,
    readQuotaRuntime: input.readQuotaRuntime,
    listTeamResources: createConnectedAccountActionTeamResourceCatalogReader({
      privateLabelOpen: createCliPrivateLabelActionOpener(credentials),
      homeDomainAction: (...args) => createAccountServerActionDeps({ token: credentials.token, credentials,
        serverId: input.serverId, serverHttpBaseUrl: operationContext.serverHttpBaseUrl }).homeDomainAction!(...args),
    }),
    allowNativeAccountCredentials: input.allowNativeAccountCredentials,
    openTeamDirect: input.openTeamDirect ?? (request => directMaterial.open(request)),
    executeTeamCredentialBrokerAction: input.executeTeamCredentialBrokerAction,
    resolveQualifiedConnectedAccountV4Support: input.resolveQualifiedConnectedAccountV4Support,
    coordinatorInventoryIsObserved: input.coordinatorInventoryIsObserved,
    async readExplicitAccountState(account, authentication, signal) {
      signal.throwIfAborted();
      input.signal?.throwIfAborted();
      if (!await input.isCurrent(signal)) {
        throw new PluginError({ code: 'requester_account_context_unavailable', effectAttempted: false });
      }
      if (foreignHeldRun && !findGrant(account)) return null;
      const { accounts } = await withHome(() => listQualifiedConnectedAccountsV4({
        token: credentials.token, accounts: [account], signal, requestPurpose: 'connected-accounts:requester-qualification',
      }), signal);
      const profile = accounts.find(({ ref }) => sameQualifiedConnectedAccountRef(ref, account));
      return profile ? readConnectedAccountPurposeProfileState(profile, authentication) : null;
    },
    resolveConnectedAccountEndpoints: async request => await withHome(() => materialization.readConfiguredEndpoints(request)),
    ...(foreignHeldRun ? { assertExactAccountAvailable(account: QualifiedConnectedAccountRef) {
      const content = findLentAccount(account)?.content;
      if (content && 'refusal' in content && content.refusal === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED) {
        throw new PluginError({ code: content.refusal, message: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
          details: { service: account.service }, effectAttempted: false });
      }
    } } : {}),
    qualifiedApi: {
      listAccountsForServices: async (services, signal) => {
        await assertCurrent(signal);
        const result = await withHome(() => listQualifiedConnectedAccountsV4({ token: credentials.token, services, signal,
          requestPurpose: 'connected-accounts:requester-coordinator' }));
        return { ...result, accounts: scopedAccounts(result.accounts) };
      },
      listAccounts: async (service, signal) => await qualifiedConnectedAccountApi.listAccounts({ service, signal }),
      listGroups: async (service, signal) => {
        await assertCurrent(signal);
        return await withHome(() => listQualifiedConnectedAccountGroupsV4({ token: credentials.token, service, signal }));
      },
      readGroup: async (group, signal) => await qualifiedConnectedAccountApi.readGroup({ ...group, signal }),
    },
  });
  const invokeConnectedAccountNativeModels: import('@/providers/modelManagement/connectedAccountModelObservation').InvokeConnectedAccountNativeModels =
    async (request, signal) => await withHome(async () => {
      const { createCliCapabilitiesService } = await import('@/rpc/handlers/capabilities');
      const service = await createCliCapabilitiesService({ savedSecretOperationContext: operationContext,
        createApiClient: async credentials => (await import('@/api/api')).ApiClient.create(credentials),
        accountContext: { credentials, accountSettings: operationContext.readSnapshot()?.settings ?? null },
        activatePurposeBindings: purposes.activatePurposeBindings, connectedAccountsOwner: purposes.owner,
      });
      return await service.invoke(request, { signal });
    }, signal);
  return { store, established, qualifiedConnectedAccountApi, purposes, invokeConnectedAccountNativeModels };
}
