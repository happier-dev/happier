import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { resolveRequestHomeServerIds } from '@/server/serverProfiles';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { readStoredCredentials } from '@/persistence';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import type { AgentId } from '@happier-dev/agents/agent-ids';
import { getAgentModelConfig } from '@happier-dev/agents/models';
import { BackendTargetRefSchema } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { normalizeBackendTargetRefV2InputToV1 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { BackendTargetRefV1, RuntimeDescriptorV1 } from '@happier-dev/protocol';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';

export async function resolveProbeBackendContext(
  params?: Record<string, unknown>,
  options: Readonly<{ requireCredentials?: boolean; needsManagedServer?: boolean; catalogEntry?: AgentCatalogEntry | null; signal?: AbortSignal;
    withholdAccount?: boolean; nativeLocalModels?: boolean;
    accountContext?: Readonly<{ credentials: Awaited<ReturnType<typeof readStoredCredentials>> | null;
      accountSettings: Readonly<Record<string, unknown>> | null }> }> = {},
): Promise<{
  backendTarget: BackendTargetRefV1 | undefined;
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  runtimeKindOverride?: string;
  homeServerIds?: readonly string[];
  credentials: Awaited<ReturnType<typeof readStoredCredentials>> | null;
  accountSettings: Record<string, unknown> | null;
  pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
  withholdAccount?: true;
}> {
  const parsedBackendTarget = BackendTargetRefSchema.safeParse(normalizeBackendTargetRefV2InputToV1(params?.backendTarget));
  const backendTarget = parsedBackendTarget.success ? parsedBackendTarget.data : undefined;
  const agentId = typeof params?.agentId === 'string' ? params.agentId : null;
  const runtimeDescriptorV1 = params?.runtimeDescriptorV1 == null
    ? undefined : RuntimeDescriptorV1Schema.parse(params.runtimeDescriptorV1);
  if (runtimeDescriptorV1 && runtimeDescriptorV1.agentId !== agentId) {
    throw new TypeError('Probe runtime descriptor belongs to another Agent');
  }
  const runtimeContext = {
    ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
    // cli-v0.2.12 and the moving 0.2 predecessor send this Agent-owned scalar.
    // Preserve it at the seam; only the Agent interprets it, without rewriting settings.
    ...(typeof params?.runtimeKindOverride === 'string' ? { runtimeKindOverride: params.runtimeKindOverride } : {}),
  };
  const hasSelectedProfile = typeof params?.profileId === 'string' && params.profileId.trim().length > 0;
  const isConfiguredAcpBackend = backendTarget?.kind === 'configuredAcpBackend';
  options.signal?.throwIfAborted();
  // Local model discovery can run with the installation's defaults. Its Restricted
  // sign-in has no custody of the Account plugin settings, even on its own Home.
  const localModelCredentials = options.nativeLocalModels && !hasSelectedProfile && !isConfiguredAcpBackend
    && !options.accountContext && !options.withholdAccount
    ? await readStoredCredentials().catch(() => null) : undefined;
  const withholdAccount = options.withholdAccount || (localModelCredentials != null
    && readRestrictedMachineCredentialScope(localModelCredentials.token) !== undefined);
  options.signal?.throwIfAborted();
  const readProbeSettings = async (entry: AgentCatalogEntry | null) => ({
    pluginSettings: await entry?.resolveProbePluginSettings?.({
      signal: options.signal, ...(withholdAccount ? { withholdAccount: true } : {}),
    }),
    needsAccountSettings: entry?.needsAccountSettingsForProbes === true,
  });
  const probeSettings = options.catalogEntry === undefined && agentId
    ? await readCurrentCatalogHook(agentId, readProbeSettings)
    : await readProbeSettings(options.catalogEntry ?? null);
  options.signal?.throwIfAborted();
  // An empty snapshot also tells the native adapter that custody has already been resolved.
  const pluginSettings = probeSettings?.pluginSettings ?? (withholdAccount ? {} : undefined);
  const homeServerIds = pluginSettings?.account && !runtimeDescriptorV1 && !options.needsManagedServer
    ? await resolveRequestHomeServerIds() : undefined;
  options.signal?.throwIfAborted();
  const settingsContext = {
    ...runtimeContext, backendTarget,
    ...(pluginSettings ? { pluginSettings } : {}),
    ...(withholdAccount ? { withholdAccount: true as const } : {}),
    ...(homeServerIds?.length ? { homeServerIds } : {}),
  };
  // Host-owned retained Runs already carry the requester Account snapshot.
  // Never replace it with the daemon's stored foreground credentials/settings.
  if (options.accountContext) return { ...settingsContext,
    credentials: options.accountContext.credentials,
    // Keep the admitted snapshot identity used to resolve its independent catalogs.
    accountSettings: options.accountContext.accountSettings };
  // The explicitly targeted configured ACP backend still uses its existing
  // Machine admission and catalog path.
  if (withholdAccount && !isConfiguredAcpBackend) {
    return { ...settingsContext, credentials: null, accountSettings: null };
  }
  const needsAccountSettingsForProbes =
    agentId && (
      probeSettings?.needsAccountSettings === true
      || getAgentModelConfig(agentId as AgentId)?.dynamicProbeControl !== undefined
    );
  const shouldLoadAccountSettings = isConfiguredAcpBackend
    || needsAccountSettingsForProbes
    || hasSelectedProfile;
  if (!shouldLoadAccountSettings && options.requireCredentials !== true) {
    return { ...settingsContext, credentials: null, accountSettings: null };
  }

  const credentials = localModelCredentials === undefined ? await readStoredCredentials().catch(() => null) : localModelCredentials;
  options.signal?.throwIfAborted();
  if (!credentials) return { ...settingsContext, credentials: null, accountSettings: null };

  if (!shouldLoadAccountSettings) {
    return { ...settingsContext, credentials, accountSettings: null };
  }

  const accountSettingsContext = await bootstrapAccountSettingsContext({
    credentials,
    ...(params?.agentId ? { agentId: params.agentId as AgentId } : {}),
    backendTarget,
    mode: 'blocking',
    refresh: 'auto',
    signal: options.signal,
  }).catch(() => null);
  options.signal?.throwIfAborted();

  return {
    ...settingsContext,
    credentials,
    accountSettings: accountSettingsContext?.settings ?? null,
  };
}
