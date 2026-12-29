import { assertResolvedHomeTargetIdentity } from '@happier-dev/cli-common/homeTarget';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';

import { argvBeforeOptionTerminator, hasFlagValue, readFlagValue } from '@/cli/commands/shared/argvFlags';
import { configuration, reloadConfiguration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { assertSavedHttpHomeAnswering, SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { observeServerFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { enableMcpStdioConsolePatch } from '@/mcp/server/mcpStdioConsolePatch';
import {
  applyResolvedServerSelection,
  resolveServerSelectionFromArgs,
  type EphemeralResolvedServerSelection,
} from '@/server/serverSelection';

import type { McpCommandDeps } from './deps';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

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
  if (serverSelection) await applyResolvedServerSelection(serverSelection);
  const serve = async () => await serveSelectedHome(options, deps, serverSelection);
  // Dispatch leaves this command out: only here is its Home known, and it needs the connection as long as it serves.
  if (!configuration.apiServerUrl.startsWith('http://')) return await serve();
  const { runWithTypedCommandHomeTransport } = await import('@/api/connection/runWithRunnerHomeTransport');
  const { classifyDaemonHomeCarrierFailure } = await import('@/daemon/peer/iroh/failureClassification');
  await runWithTypedCommandHomeTransport(serve, { onUnavailable: error => {
    if (!classifyDaemonHomeCarrierFailure(error).fallbackAllowed) throw error;
    throw homeUnreachable(error);
  } });
}

function homeUnreachable(cause?: unknown): Error {
  return Object.assign(new Error("Couldn't reach your Home. Make sure it is running and reachable, then restart the MCP client."),
    { code: 'home_unreachable', cause });
}

async function serveSelectedHome(
  options: readonly string[],
  deps: McpCommandDeps,
  serverSelection: EphemeralResolvedServerSelection | undefined,
): Promise<void> {
  let observedPublicFeaturesSnapshot: CliServerFeaturesSnapshot | undefined;
  if (serverSelection) {
    const target = serverSelection.homeTarget;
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
    throw Object.assign(new Error(`Run ${readCliToolName()} auth login for the selected Home and restart the MCP client.`), {
      code: 'not_authenticated',
    });
  }
  const serverUrl = resolveServerHttpBaseUrl();
  const savedHttpHome = !serverSelection && serverUrl.startsWith('http://');
  if (savedHttpHome) {
    // When this Home has a saved identity, finish its existing comparison before starting the MCP server.
    try {
      await assertSavedHttpHomeAnswering(serverUrl, { token: credentials.token });
    } catch (error) {
      if (!(error instanceof SavedHttpHomeUnavailableError)) throw error;
      const { readiness } = error;
      if (readiness.status === 'server_unreachable' && !readiness.failure) throw homeUnreachable(error);
      const { DaemonHomeReadinessError } = await import('@/daemon/peer/iroh/failureClassification');
      throw new DaemonHomeReadinessError(readiness);
    }
  }

  const readStartupFeatures = async (publicProjection: boolean) => {
    const snapshot = (publicProjection ? observedPublicFeaturesSnapshot : undefined) ?? await deps.fetchServerFeaturesSnapshot?.({
      serverUrl,
      ...(publicProjection ? { projection: 'public' } : { token: credentials.token }),
    });
    // For an address-only saved Home, the feature read is the first reply.
    if (savedHttpHome && snapshot?.status === 'error'
      && (snapshot.reason === 'network' || snapshot.reason === 'timeout') && !snapshot.transportCategory) {
      throw homeUnreachable();
    }
    return snapshot;
  };
  if (credentials.credentialProvenance === 'api_token') {
    // Standalone PAT tools use public Home feature bits. The authenticated
    // projection can refuse an Action-scoped PAT before its permitted tool runs.
    const [serverFeaturesSnapshot, createExternalMcpServer] = await Promise.all([
      readStartupFeatures(true),
      deps.createExternalMcpServer
        ? Promise.resolve(deps.createExternalMcpServer)
        : import('@/mcp/createExternalPatMcpServer').then((m) => m.createExternalPatMcpServer),
    ]);
    const createServer = () => createExternalMcpServer({
      credentials,
      defaultSessionId,
      pluginToolCatalog: Object.freeze([]),
      ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
    }).mcp;

    await deps.connectMcpStdio(createServer);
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
    readStartupFeatures(false),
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
  const createServer = () => createExternalMcpServer({
    credentials,
    defaultSessionId,
    machineId,
    pluginToolCatalog: daemonCatalog?.kind === 'available'
      ? daemonCatalog.tools
      : Object.freeze([]),
    ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
    ...(serverSelection ? { daemonControlTarget } : {}),
  }).mcp;

  await deps.connectMcpStdio(createServer);
}
