import { carriesNonLocalRequesterAuthority, hasInstalledRuntimeAccountCustody, readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import type { StoredCredentials } from '@/persistence';
import type { AgentPluginAccountSettingsSource } from '@/plugins/runtime/agentPluginSettings';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { captureExternalSessionOperationAccountAdmission, type ExternalSessionOperationAccountAdmission } from './operationRecordStore';

function createInstalledImportSettingsSource(credentials: StoredCredentials): AgentPluginAccountSettingsSource {
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  const ownSettings = () => {
    const snapshot = getActiveAccountSettingsSnapshot();
    return snapshot?.scopeKey === scopeKey ? snapshot : null;
  };
  return {
    recordAdapter: createAccountPluginSettingsRecordStorage({
      readCredentials: async () => credentials, isCurrentAccount: () => ownSettings() !== null,
    }),
    readReleasedAccountSettings: () => ownSettings()?.rawSettings ?? null,
  };
}

/** Consume the receiving owner's private custody once for vendor import and Link. */
export async function captureNativeImportAccountAdmission(input: Readonly<{
  activeServerDir: string;
  context?: RpcActionExecutorContext;
  credentials?: StoredCredentials;
  signal?: AbortSignal;
}>): Promise<ExternalSessionOperationAccountAdmission | undefined> {
  const { context } = input;
  if (!hasInstalledRuntimeAccountCustody(context?.machineAdmission,
    context?.externalActionExecutionAuthorization, context?.callerInputAuthorization)) return undefined;
  const authorization = context?.externalActionExecutionAuthorization ?? context?.callerInputAuthorization;
  const bootstrap = context?.requesterSessionBootstrap;
  const settingsCustody = bootstrap ? null : readRequesterAccountActionContext(authorization);
  const transport = bootstrap || settingsCustody ? null : readRequesterAccountActionTransportContext(authorization);
  const requester = bootstrap ?? settingsCustody ?? transport;
  if (!requester && carriesNonLocalRequesterAuthority(context)) return undefined;

  const admitted = await captureExternalSessionOperationAccountAdmission(input.activeServerDir, requester?.credentials ?? input.credentials);
  if (!admitted?.accountScope) return undefined;
  const requesterId = readAdmittedActionRequesterAccountId(context);
  if ((requester || requesterId !== undefined) && requesterId !== admitted.accountScope.accountSubject) return undefined;

  let nativeImportSettings: AgentPluginAccountSettingsSource | null = null;
  if (bootstrap && !bootstrap.settingsWithheld) {
    nativeImportSettings = createRequesterPluginSettingsSource({ bootstrap, signal: input.signal });
  } else if (settingsCustody?.accountSettingsContext) {
    nativeImportSettings = createRequesterPluginSettingsSource({
      bootstrap: {
        credentials: settingsCustody.credentials,
        serverHttpBaseUrl: settingsCustody.serverHttpBaseUrl,
        savedSecretOperationContext: settingsCustody.savedSecretOperationContext,
      },
      isCurrent: () => (settingsCustody.isCustodyCurrent ?? settingsCustody.isCurrent)(),
      signal: input.signal,
    });
  } else if (transport?.readAccountSettings) {
    const released = await transport.readAccountSettings(input.signal);
    if (released) nativeImportSettings = {
      recordAdapter: createAccountPluginSettingsRecordStorage({
        readCredentials: async () => admitted.credentials,
        resolveBaseUrl: () => transport.serverHttpBaseUrl,
        isCurrentAccount: () => transport.isCurrent(),
      }),
      readReleasedAccountSettings: () => released,
    };
  } else if (!requester) {
    nativeImportSettings = createInstalledImportSettingsSource(admitted.credentials);
  }
  return { ...admitted, nativeImportSettings };
}
