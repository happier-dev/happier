import { assertResolvedHomeTargetIdentity } from '@happier-dev/cli-common/homeTarget';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';

import { argvBeforeOptionTerminator, hasFlagValue, readFlagValue } from '@/cli/commands/shared/argvFlags';
import { reloadConfiguration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { observeServerFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { enableMcpStdioConsolePatch } from '@/mcp/server/mcpStdioConsolePatch';
import {
  applyResolvedServerSelection,
  resolveServerSelectionFromArgs,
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
  const options = argvBeforeOptionTerminator(argv);
  let serverSelection = explicitServerSelection;
  if (hasFlagValue(options, '--server-url')) {
    if (serverSelection) throw new Error('Specify the MCP Home server only once');
    const resolved = await resolveServerSelectionFromArgs([...options, '--no-persist']);
    if (resolved.selection?.application.kind !== 'ephemeralEnv') {
      throw new Error('--server-url requires a URL');
    }
    serverSelection = { ...resolved.selection, application: resolved.selection.application };
  }
  let observedPublicFeaturesSnapshot: CliServerFeaturesSnapshot | undefined;
  if (serverSelection) {
    const target = serverSelection.homeTarget;
    await applyResolvedServerSelection(serverSelection);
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
      observedPublicFeaturesSnapshot = snapshot;
    }
  }

  const defaultSessionId = readFlagValue(options, '--session');
  const credentials = await deps.readStoredCredentials();
  if (!credentials) {
    throw Object.assign(new Error('Run happier auth login for the selected Home and restart the MCP client.'), {
      code: 'not_authenticated',
    });
  }
  if (credentials.credentialProvenance === 'api_token') {
    // A PAT has no Account E2EE material and does not advertise daemon plugin
    // tools. Skip blocking E2EE settings bootstrap, local machine registration,
    // daemon plugin catalog reads, and duplicate /v1/features observations.
    const [serverFeaturesSnapshot, createExternalMcpServer] = await Promise.all([
      observedPublicFeaturesSnapshot
        ? Promise.resolve(observedPublicFeaturesSnapshot)
        : deps.fetchServerFeaturesSnapshot
          ? deps.fetchServerFeaturesSnapshot({
              serverUrl: resolveServerHttpBaseUrl(),
              token: credentials.token,
            })
          : Promise.resolve(undefined),
      deps.createExternalMcpServer
        ? Promise.resolve(deps.createExternalMcpServer)
        : import('@/mcp/createExternalPatMcpServer').then((m) => m.createExternalPatMcpServer),
    ]);
    const { mcp } = createExternalMcpServer({
      credentials,
      defaultSessionId,
      pluginToolCatalog: Object.freeze([]),
      ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
    });

    await deps.connectMcpStdio(mcp);
    return;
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
      const target = serverSelection
        ? await deps.resolveLiveDaemonControlTargetForServer?.(
            serverSelection.activeServerId,
          ).catch(() => null) ?? null
        : undefined;
      const catalog = serverSelection && !target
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
    ...(serverSelection ? { daemonControlTarget } : {}),
  });

  await deps.connectMcpStdio(mcp);
}
