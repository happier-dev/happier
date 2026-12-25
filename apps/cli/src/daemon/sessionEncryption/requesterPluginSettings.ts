import { PluginError } from '@happier-dev/plugin-sdk';
import type { ScopedSettingsService } from '@happier-dev/plugin-sdk/settings';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import type { AgentPluginAccountSettingsSource } from '@/plugins/runtime/agentPluginSettings';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/composition/executableTypes';
import type { AdmittedRequesterSessionBootstrap } from './requesterSessionCredentials';

type RequesterSettingsReadCustody = Pick<AdmittedRequesterSessionBootstrap,
  'credentials' | 'serverHttpBaseUrl' | 'savedSecretOperationContext'>;

/** Reuses the admitted requester's Account storage authority for Agent settings reads. */
export function createRequesterPluginSettingsSource(input: Readonly<{ signal?: AbortSignal }> & (
  | Readonly<{ bootstrap: RequesterSettingsReadCustody & Pick<AdmittedRequesterSessionBootstrap, 'ensureAccountSettingsCurrent'>; isCurrent?: undefined }>
  | Readonly<{ bootstrap: RequesterSettingsReadCustody; isCurrent(): Promise<boolean> }>
)): AgentPluginAccountSettingsSource {
  const { bootstrap } = input;
  const readReleasedAccountSettings = () => bootstrap.savedSecretOperationContext.readSnapshot()?.rawSettings ?? null;
  return Object.freeze({
    recordAdapter: createAccountPluginSettingsRecordStorage({
      readCredentials: async () => bootstrap.credentials,
      resolveBaseUrl: () => bootstrap.serverHttpBaseUrl,
      readReleasedAccountSettings,
      isCurrentAccount: async () => {
        input.signal?.throwIfAborted();
        if (input.isCurrent) return await input.isCurrent();
        if (!await input.bootstrap.ensureAccountSettingsCurrent(input.signal)) return false;
        const current = bootstrap.savedSecretOperationContext.isCurrent(input.signal);
        return await (input.signal ? waitForObservation(current, input.signal) : current);
      },
    }),
    readReleasedAccountSettings,
  });
}

/** What a running Session's person let this Machine read of their Agent settings; `null` where those stay closed. */
export function readSessionRequesterPluginSettingsSource(requester: Readonly<{
  bootstrap: RequesterSettingsReadCustody & Pick<AdmittedRequesterSessionBootstrap, 'settingsWithheld'>;
  isCurrent(signal?: AbortSignal): Promise<boolean>;
}> | undefined, signal: AbortSignal | undefined): AgentPluginAccountSettingsSource | null {
  return requester && !requester.bootstrap.settingsWithheld ? createRequesterPluginSettingsSource({
    bootstrap: requester.bootstrap, isCurrent: () => requester.isCurrent(signal), signal }) : null;
}

/** Settings that stay closed on this Machine: none of the person's choices is known here, so the plugin's defaults hold. */
const closedAccountSettings: AgentPluginAccountSettingsSource['recordAdapter'] = Object.freeze({
  bindOperation: async () => Object.freeze({
    readRecord: async () => ({ status: 'absent' as const }),
    writeRecord: async () => ({ status: 'unavailable' as const }),
  }),
});

/** The person's own Account settings for one plugin; never the Machine Account's in their place. `null` where they stay closed. */
export function openRequesterAccountSettings(input: Readonly<{
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'createPluginSettingsService'> | null | undefined;
  pluginId: string | undefined;
  source: AgentPluginAccountSettingsSource | null;
  signal?: AbortSignal;
}>): ScopedSettingsService {
  const own = input.pluginId ? input.registry?.createPluginSettingsService?.({
    pluginId: input.pluginId, scope: { kind: 'account' }, signal: input.signal,
    accountSettingsRecordAdapter: input.source?.recordAdapter ?? closedAccountSettings,
  }) : null;
  if (!own) throw new PluginError({ code: 'plugin_settings_scope_unavailable',
    message: 'The requester\'s plugin settings are unavailable' });
  return own;
}
