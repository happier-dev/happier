import { AsyncLocalStorage } from 'node:async_hooks';
import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import type { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import type { ensureMachineIdForCredentials } from '@/ui/auth';
import type { McpServerFactory } from "@/mcp/sdk/server";
import { StdioServerTransport } from "@/mcp/sdk/serverStdio";
import { serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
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
  /** Settles when the client has closed the stream. */
  connectMcpStdio: (factory: McpServerFactory) => Promise<void>;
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
      ?? (async (factory) => await (await connectMcpStdioTransport(factory, new StdioServerTransport())).closed),
  };
}

export async function connectMcpStdioTransport(
  factory: McpServerFactory,
  transport: StdioServerTransport,
): Promise<Readonly<{ closed: Promise<void> }>> {
  // Native entry starts the wire synchronously; bind delivery to the invocation
  // that admitted this command, including its API Token and local secret.
  const start = transport.start.bind(transport);
  transport.start = async () => {
    if (transport.onmessage) transport.onmessage = AsyncLocalStorage.bind(transport.onmessage);
    await start();
  };
  const close = transport.close.bind(transport);
  const closed = new Promise<void>((resolve) => {
    transport.close = async () => { await close(); resolve(); };
  });
  serveMcpStdio(factory, { transport });
  return { closed };
}
