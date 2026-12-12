import { AsyncLocalStorage } from 'node:async_hooks';
import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import type { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import type { ensureMachineIdForCredentials } from '@/ui/auth';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { attachDualMcpProtocolBoundary } from '@/mcp/sdk/protocolBoundary';
import type { readDaemonPluginCatalog } from '@/daemon/controlClient';
import type { resolveLiveDaemonControlTargetForServer } from '@/daemon/multiDaemon';
import type {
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
    bootstrapAccountSettingsContext: overrides?.bootstrapAccountSettingsContext
      ?? (async (...args) => (
        await import('@/settings/accountSettings/bootstrapAccountSettingsContext')
      ).bootstrapAccountSettingsContext(...args)),
    ensureMachineIdForCredentials: overrides?.ensureMachineIdForCredentials
      ?? (async (...args) => (
        await import('@/ui/auth')
      ).ensureMachineIdForCredentials(...args)),
    createExternalMcpServer: overrides?.createExternalMcpServer,
    readDaemonPluginCatalog: overrides?.readDaemonPluginCatalog
      ?? (async (...args) => (
        await import('@/daemon/controlClient')
      ).readDaemonPluginCatalog(...args)),
    resolveLiveDaemonControlTargetForServer: overrides?.resolveLiveDaemonControlTargetForServer
      ?? (async (...args) => (
        await import('@/daemon/multiDaemon')
      ).resolveLiveDaemonControlTargetForServer(...args)),
    fetchServerFeaturesSnapshot: overrides?.fetchServerFeaturesSnapshot
      ?? (async (...args) => (
        await import('@/features/serverFeaturesClient')
      ).fetchServerFeaturesSnapshot(...args)),
    observeServerFeaturesSnapshot: overrides?.observeServerFeaturesSnapshot
      ?? (async (...args) => (
        await import('@/features/serverFeaturesClient')
      ).observeServerFeaturesSnapshot(...args)),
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
