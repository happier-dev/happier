import { AsyncLocalStorage } from 'node:async_hooks';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import type { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { ensureMachineIdForCredentials } from '@/ui/auth';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { attachDualMcpProtocolBoundary } from '@/mcp/sdk/protocolBoundary';
import { readDaemonPluginCatalog } from '@/daemon/controlClient';
import { resolveLiveDaemonControlTargetForServer } from '@/daemon/multiDaemon';
import {
  fetchServerFeaturesSnapshot,
  observeServerFeaturesSnapshot,
} from '@/features/serverFeaturesClient';

export type McpCommandDeps = Readonly<{
  env?: NodeJS.ProcessEnv;
  readStoredCredentials: () => Promise<StoredCredentials | null>;
  bootstrapAccountSettingsContext: typeof bootstrapAccountSettingsContext;
  ensureMachineIdForCredentials: typeof ensureMachineIdForCredentials;
  createExternalMcpServer?: typeof createExternalMcpServer;
  readDaemonPluginCatalog?: typeof readDaemonPluginCatalog;
  resolveLiveDaemonControlTargetForServer?: typeof resolveLiveDaemonControlTargetForServer;
  fetchServerFeaturesSnapshot?: typeof fetchServerFeaturesSnapshot;
  observeServerFeaturesSnapshot?: typeof observeServerFeaturesSnapshot;
  connectMcpStdio: (server: Pick<McpServer, 'connect'>) => Promise<void>;
}>;

export function resolveMcpCommandDeps(overrides?: Partial<McpCommandDeps>): McpCommandDeps {
  return {
    env: overrides?.env ?? process.env,
    readStoredCredentials: overrides?.readStoredCredentials ?? readStoredCredentials,
    bootstrapAccountSettingsContext: overrides?.bootstrapAccountSettingsContext ?? bootstrapAccountSettingsContext,
    ensureMachineIdForCredentials: overrides?.ensureMachineIdForCredentials ?? ensureMachineIdForCredentials,
    createExternalMcpServer: overrides?.createExternalMcpServer,
    readDaemonPluginCatalog: overrides?.readDaemonPluginCatalog ?? readDaemonPluginCatalog,
    resolveLiveDaemonControlTargetForServer:
      overrides?.resolveLiveDaemonControlTargetForServer ?? resolveLiveDaemonControlTargetForServer,
    fetchServerFeaturesSnapshot: overrides?.fetchServerFeaturesSnapshot ?? fetchServerFeaturesSnapshot,
    observeServerFeaturesSnapshot:
      overrides?.observeServerFeaturesSnapshot ?? observeServerFeaturesSnapshot,
    connectMcpStdio: overrides?.connectMcpStdio
      ?? (async (server) => await connectMcpStdioTransport(server, new StdioServerTransport())),
  };
}

export async function connectMcpStdioTransport(
  server: Pick<McpServer, 'connect'> & Partial<Pick<McpServer, 'server'>>,
  transport: StdioServerTransport,
): Promise<void> {
  if (server.server) {
    attachDualMcpProtocolBoundary(server as McpServer);
  }
  await server.connect(transport);
  // stdin events fire outside dispatch's invocation context; every message keeps
  // the API Token this `mcp serve` invocation admitted (its local secret included).
  const onmessage = transport.onmessage;
  if (onmessage) transport.onmessage = AsyncLocalStorage.bind(onmessage);
}
