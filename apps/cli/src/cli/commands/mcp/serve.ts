import { assertResolvedHomeTargetIdentity } from '@happier-dev/cli-common/homeTarget';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';

import { readFlagValue } from '@/cli/commands/shared/argvFlags';
import { reloadConfiguration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { enableMcpStdioConsolePatch } from '@/mcp/server/mcpStdioConsolePatch';
import {
  applyResolvedServerSelection,
  type EphemeralResolvedServerSelection,
} from '@/server/serverSelection';

import type { McpCommandDeps } from './deps';

function clearServerSelectionEnvOverrides(): void {
  delete process.env.HAPPIER_SERVER_URL;
  delete process.env.HAPPIER_LOCAL_SERVER_URL;
  delete process.env.HAPPIER_PUBLIC_SERVER_URL;
  delete process.env.HAPPIER_WEBAPP_URL;
  delete process.env.HAPPIER_ACTIVE_SERVER_ID;
}

export async function runMcpServeCommand(
  argv: readonly string[],
  deps: McpCommandDeps,
  explicitServerSelection?: EphemeralResolvedServerSelection,
): Promise<void> {
  enableMcpStdioConsolePatch();

  clearServerSelectionEnvOverrides();
  reloadConfiguration();
  if (explicitServerSelection) {
    const target = explicitServerSelection.homeTarget;
    await applyResolvedServerSelection(explicitServerSelection);
    if (target.homeServerIdentityId) {
      const snapshot = await (deps.observeServerFeaturesSnapshot ?? observeServerFeaturesSnapshot)({
        serverUrl: resolveServerHttpBaseUrl(),
        projection: 'public',
      });
      const observedIdentity = snapshot.status === 'ready'
        ? normalizeServerIdentityIdCapability(
            snapshot.features.capabilities.serverIdentity?.serverIdentityId,
          )
        : null;
      assertResolvedHomeTargetIdentity(target, observedIdentity ?? '');
    }
  }

  const defaultSessionId = readFlagValue(argv, '--session');
  const credentials = await deps.readStoredCredentials();
  if (!credentials) {
    throw new Error('not_authenticated');
  }
  const [
    { machineId },
    _accountSettings,
    serverFeaturesSnapshot,
    { daemonControlTarget, daemonCatalog },
    createExternalMcpServer,
  ] = await Promise.all([
    deps.ensureMachineIdForCredentials(credentials),
    deps.bootstrapAccountSettingsContext({
      credentials,
      mode: 'blocking',
      refresh: 'force',
      honorAccountSettingsModeEnv: false,
    }),
    deps.fetchServerFeaturesSnapshot
      ? deps.fetchServerFeaturesSnapshot({
          serverUrl: resolveServerHttpBaseUrl(),
          token: credentials.token,
        })
      : Promise.resolve(undefined),
    (async () => {
      const target = explicitServerSelection
        ? await deps.resolveLiveDaemonControlTargetForServer?.(
            explicitServerSelection.activeServerId,
          ).catch(() => null) ?? null
        : undefined;
      const catalog = explicitServerSelection && !target
        ? { kind: 'unavailable' as const, code: 'daemon_unavailable' }
        : await deps.readDaemonPluginCatalog?.(
            { selection: 'tools', ...(target ? { target } : {}) },
          ).catch(() => ({
            kind: 'unavailable' as const,
            code: 'daemon_unavailable',
          }));
      return { daemonControlTarget: target, daemonCatalog: catalog };
    })(),
    deps.createExternalMcpServer
      ? Promise.resolve(deps.createExternalMcpServer)
      : import('@/mcp/createExternalMcpServer').then((m) => m.createExternalMcpServer),
  ]);
  const { mcp } = createExternalMcpServer({
    credentials,
    defaultSessionId,
    machineId,
    pluginToolCatalog: daemonCatalog?.kind === 'available'
      ? daemonCatalog.tools
      : Object.freeze([]),
    ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
    ...(explicitServerSelection ? { daemonControlTarget } : {}),
  });

  await deps.connectMcpStdio(mcp);
}
