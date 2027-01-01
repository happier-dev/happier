import {
  listQualifiedConnectedAccountGroupsV4,
  listQualifiedConnectedAccountsV4,
  readQualifiedConnectedAccountGroupV4,
} from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { createRequiredPluginInstaller, readRequiredPluginRefusals } from '@/plugins/daemon/requiredPlugins';
import type { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';

import { createDaemonConnectedAccountPurposeBindingRuntime } from '../connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';

export type AgentStartConnectedAccountPurposeInputs = Omit<
  Parameters<typeof createDaemonConnectedAccountPurposeBindingRuntime>[0],
  'qualifiedApi' | 'workerMachineId'
> & Readonly<{
  credentials: StoredCredentials;
  readWorkerMachineId?: () => string | undefined;
}>;

export function createAgentStartConnectedAccountPurposes(
  input: AgentStartConnectedAccountPurposeInputs,
): ReturnType<typeof createDaemonConnectedAccountPurposeBindingRuntime> {
  const { credentials, readWorkerMachineId, ...dependencies } = input;
  return createDaemonConnectedAccountPurposeBindingRuntime({
    ...dependencies,
    get workerMachineId() { return readWorkerMachineId?.(); },
    qualifiedApi: {
      async listAccountsForServices(services, signal) {
        signal.throwIfAborted();
        const result = await listQualifiedConnectedAccountsV4({ token: credentials.token, services, signal,
          requestPurpose: 'connected-accounts:daemon-coordinator' });
        signal.throwIfAborted();
        return result;
      },
      async listAccounts(service, signal) {
        signal.throwIfAborted();
        const result = await listQualifiedConnectedAccountsV4({
          token: credentials.token,
          service,
          signal,
          requestPurpose: 'connected-accounts:purpose-binding',
        });
        signal.throwIfAborted();
        return result;
      },
      async listGroups(service, signal) {
        signal.throwIfAborted();
        const result = await listQualifiedConnectedAccountGroupsV4({
          token: credentials.token,
          service,
          signal,
        });
        signal.throwIfAborted();
        return result;
      },
      async readGroup(group, signal) {
        signal.throwIfAborted();
        const result = await readQualifiedConnectedAccountGroupV4({
          token: credentials.token,
          group,
          signal,
        });
        signal.throwIfAborted();
        return result;
      },
    },
  });
}

type RuntimeOwnerInput = Parameters<typeof createDaemonPluginRuntimeOwner>[0];
type RegistryInputs = Pick<
  RuntimeOwnerInput,
  'happyHomeDir' | 'reloadController' | 'accountStorageDependencies' |
  'awaitAccountSettingsReadiness' | 'resolveServerFeaturesSnapshot'
>;
type ConnectedAccountPurposes = ReturnType<typeof createAgentStartConnectedAccountPurposes>;

export type AgentStartPluginRegistryInput = RegistryInputs & Readonly<{
  credentials: StoredCredentials;
  secretSources?: NonNullable<Parameters<typeof createCliRegistryHostV1>[0]>['secretSources'];
  readRegistrySourceHome: () => string;
  connectedAccountPurposes: ConnectedAccountPurposes;
}>;

export type AgentStartPluginRegistryInputs = RegistryInputs & Readonly<{
  marketplaceRegistryHost: NonNullable<RuntimeOwnerInput['marketplaceRegistryHost']>;
  connectedAccounts: RuntimeOwnerInput['connectedAccounts'];
  actionFormConnectedAccounts: Pick<
    ConnectedAccountPurposes,
    'admitActionPurposeBindings' | 'resolveBindingIntent' | 'resolveBindingIntentSelection' | 'activatePurposeBindings'
  >;
}>;

/** Inputs shared by service startup and in-process Agent preparation. The caller owns the lease. */
export function createAgentStartPluginRegistryInputs(input: AgentStartPluginRegistryInput): AgentStartPluginRegistryInputs {
  const { connectedAccountPurposes, credentials, secretSources, readRegistrySourceHome, ...registryInputs } = input;
  const hostInputs = { credentials, secretSources, pluginRuntime: registryInputs.reloadController };
  const host = createCliRegistryHostV1(hostInputs);
  return {
    ...registryInputs,
    marketplaceRegistryHost: {
      withSource: (sourceId, use, signal) => runWithServerHttpBaseUrl(readRegistrySourceHome(), () => {
        const scopedHost = signal ? createCliRegistryHostV1({ ...hostInputs, signal }) : host;
        return scopedHost.withSource(sourceId, use);
      }),
    },
    connectedAccounts: connectedAccountPurposes.owner,
    actionFormConnectedAccounts: Object.freeze({
      admitActionPurposeBindings: connectedAccountPurposes.admitActionPurposeBindings,
      resolveBindingIntent: connectedAccountPurposes.resolveBindingIntent,
      resolveBindingIntentSelection: connectedAccountPurposes.resolveBindingIntentSelection,
      activatePurposeBindings: connectedAccountPurposes.activatePurposeBindings,
    }),
  };
}

export type AgentStartRequiredPluginInstallerInput = Parameters<typeof createRequiredPluginInstaller>[0] & Readonly<{
  readRegistrySourceHome: () => string;
}>;

export function createAgentStartRequiredPluginInstaller(
  input: AgentStartRequiredPluginInstallerInput,
): () => Promise<ReturnType<typeof readRequiredPluginRefusals>> {
  const { happyHomeDir, changeService, readRegistrySourceHome } = input;
  const install = createRequiredPluginInstaller({ happyHomeDir, changeService });
  return async () => {
    await runWithServerHttpBaseUrl(readRegistrySourceHome(), install);
    return readRequiredPluginRefusals(happyHomeDir);
  };
}
