import type { StoredCredentials } from '@/persistence';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { AdmittedMcpStdioRuntime, PrepareMcpStdioTransport } from '@/mcp/runtime/supervisedStdioTransport';
import { McpServerCatalogUnavailableError, readMcpServersSettingsFromAccountSettings } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import { listMcpServerCatalogSavedSecretRefsV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { resolveSessionCapabilitiesForDirectory } from '@/mcp/servers/resolveSessionCapabilitiesForDirectory';
import { projectMcpServerMaterializationV1 } from '@happier-dev/protocol/reach/resolveSessionCapabilitiesV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { materializeMcpServerConfigRecord } from '@/mcp/servers/materializeMcpServerConfigRecord';
import { readSavedSecretMaterializerForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { assertMcpStdioExecutionSupported, readMcpExecutionSource, type McpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { isMcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { logger } from '@/ui/logger';
import type { CustomMcpDiscoverySettings } from './listResolvedCustomHappierTools';

type CustomHappierToolsContextInput = Readonly<{
  credentials: StoredCredentials;
  accountSettingsSnapshot?: ActiveAccountSettingsSnapshot | null;
  operationContext: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  machineId: string;
  directory: string;
  processEnv?: ProcessEnvInput;
  /** What a definition's `${NAME}` may read when it isn't `processEnv`. */
  expansionEnv?: ProcessEnvInput;
  isolationEnabled?: boolean;
  localWorkflow?: boolean;
  readExecutionSource?: (signal?: AbortSignal) => Promise<McpExecutionSource>;
  admittedStdio?: AdmittedMcpStdioRuntime;
  /** Narrow materialization and secret hydration to one target server name when caller only invokes that server. */
  onlyServerName?: string;
}>;

export async function resolveCustomHappierToolsContext(params: CustomHappierToolsContextInput): Promise<Awaited<
  ReturnType<typeof materializeMcpServerConfigRecord>
> & Readonly<{
  prepareTransport?: PrepareMcpStdioTransport;
  settingsByName?: Readonly<Record<string, CustomMcpDiscoverySettings>>;
}>> {
  const selected = await selectCustomHappierToolsContext(params);
  return await selected.materialize();
}

export async function selectCustomHappierToolsContext(params: CustomHappierToolsContextInput) {
  const snapshot = params.accountSettingsSnapshot ?? null;
  const context = params.operationContext;
  const scopeKey = runWithServerHttpBaseUrl(context.serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(params.credentials));
  if (!await context.isCurrent(params.signal) || context.credentials.token !== params.credentials.token
    || snapshot?.scopeKey !== scopeKey || context.readSnapshot()?.scopeKey !== scopeKey) {
    throw new McpServerCatalogUnavailableError('scope-retired');
  }
  const settings = readMcpServersSettingsFromAccountSettings(snapshot);
  // This machine view intentionally has no Session override or Agent qualifier.
  const capabilities = resolveSessionCapabilitiesForDirectory({
    settings,
    machineId: params.machineId,
    directory: params.directory,
  });
  const fullResolved = projectMcpServerMaterializationV1(capabilities, params.directory);
  const servers = Object.entries(fullResolved.serversByName).flatMap(([name, server]) => {
    if (!server.enabled) return [];
    const configured = isMcpPluginItemIdV1(server.config.id) ? settings.pluginServers?.[server.config.id] : server.config;
    return [{ name, settings: configured }];
  });

  if (!params.admittedStdio && servers.some(({ name }) => params.onlyServerName === undefined || name === params.onlyServerName)) {
    const executionSource = params.readExecutionSource ? await params.readExecutionSource(params.signal)
      : await readMcpExecutionSource({ credentials: params.credentials,
        localWorkflow: params.localWorkflow,
        catalogCredentials: context.credentials, machineId: params.machineId,
        serverHttpBaseUrl: context.serverHttpBaseUrl, signal: params.signal });
    await assertMcpStdioExecutionSupported(executionSource, params.isolationEnabled, params.signal);
  }

  async function materialize(onlyServerName = params.onlyServerName, signal = params.signal) {
    const resolved = onlyServerName === undefined
      ? fullResolved
      : {
          ...fullResolved,
          serversByName: Object.prototype.hasOwnProperty.call(fullResolved.serversByName, onlyServerName)
            ? { [onlyServerName]: fullResolved.serversByName[onlyServerName]! }
            : {},
        };
    const enabledServers = Object.values(resolved.serversByName).filter(server => server.enabled === true);
    const references = enabledServers.length === 0 ? [] : [...new Set(listMcpServerCatalogSavedSecretRefsV1({ v: 1, bindings: [], servers:
      enabledServers.map(server => server.config),
    }).map(reference => reference.secretId))];
    const admitted = await runWithServerHttpBaseUrl(context.serverHttpBaseUrl, () => readSavedSecretMaterializerForOperation({
      expectedScopeKey: scopeKey, operationContext: context, references: references.map(ref => ({ ref })), signal,
    }));
    const savedSecretMaterializer = admitted.materializer;
    const materialized = await materializeMcpServerConfigRecord({
      resolved,
      savedSecretMaterializer,
      processEnv: params.admittedStdio?.environment ?? params.processEnv ?? sessionProcessEnvironment(),
      ...(params.expansionEnv ? { expansionEnv: params.expansionEnv } : {}),
      tmpDir: null,
      signal,
      agentLaunchTarget: params.admittedStdio?.target,
      strictMode: resolved.strictMode,
      sessionConnections: { hostOnlyNames: new Set() },
    });
    try {
      if (!await context.isCurrent(signal)) throw new McpServerCatalogUnavailableError('scope-retired');
    } catch (error) {
      try { materialized.cleanup(); }
      catch { logger.debug('[mcp] Custom tool configuration cleanup failed'); }
      throw error;
    }
    const settingsByName: Readonly<Record<string, CustomMcpDiscoverySettings>> = Object.fromEntries(servers.flatMap(({ name, settings }) =>
      settings && (onlyServerName === undefined || name === onlyServerName) ? [[name, settings]] : []));
    return { ...materialized, settingsByName,
      ...(params.admittedStdio ? { prepareTransport: ((config, signal) => params.admittedStdio!.prepareTransport({
        config, selectedMaterials: materialized.selectedMaterials ?? [], signal,
      })) satisfies PrepareMcpStdioTransport } : {}),
    };
  }
  return { servers, materialize };
}
