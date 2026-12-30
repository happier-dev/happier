import type { Client, Transport } from "@/mcp/sdk/client";
import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';

import type { McpServerConfig } from '@/agent';
import { MCP_APP_CLIENT_CAPABILITIES } from '@/mcp/mcpAppClientCapabilities';
import { isRemoteMcpRequestAuthFailure, RemoteMcpAuthenticationRequiredError } from '@/mcp/bridges/remoteMcpAuthenticationFailure';
import type { RemoteBridgeConfig } from '@/mcp/bridges/connectRemoteMcpClient';
import { McpServerCatalogUnavailableError } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import type { PrepareMcpStdioTransport } from '@/mcp/runtime/supervisedStdioTransport';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import type { z } from 'zod/mini';
import { logger } from '@/ui/logger';

export type ResolvedSessionCustomMcpConnection =
  | Readonly<{ kind: 'stdio'; config: McpServerConfig; dispose?: () => void | Promise<void>;
      /** The process is a way to a server held elsewhere. When it can't connect any more, this answers with the current way. */
      renew?: (ended: McpServerConfig, signal: AbortSignal) => Promise<McpServerConfig> }>
  | Readonly<{ kind: 'remote'; config: RemoteBridgeConfig; dispose?: () => void | Promise<void> }>;

export type SessionCustomMcpConnection =
  | ResolvedSessionCustomMcpConnection
  | Readonly<{
      kind: 'lazy';
      resolve: (signal: AbortSignal) => Promise<ResolvedSessionCustomMcpConnection>;
    }>;

type ClientEntry = Readonly<{
  client: Client;
  close: () => Promise<void>;
  redactOutput: (value: unknown, schema?: z.core.$ZodType) => unknown;
  redactError: (error: unknown) => Error;
}>;

type SessionCustomMcpClientPool = {
  admit: (signal?: AbortSignal) => Promise<AbortSignal>;
  get: (serverId: string, connection: SessionCustomMcpConnection) => Promise<ClientEntry>;
  readOpen: (serverId: string) => Promise<ClientEntry> | undefined;
  dispose: (reason?: unknown) => Promise<void>;
  subscribeToolsChanged: (notify: (serverId: string, connection: Promise<ClientEntry>) => Promise<void>) => () => void;
  signal: AbortSignal;
};

function projectRemoteError(error: unknown, redact: (value: string) => string): Error {
  if (error instanceof RemoteMcpAuthenticationRequiredError || error instanceof CredentialRequestRedirectError || isRemoteMcpRequestAuthFailure(error)) {
    return error;
  }
  const message = redact(error instanceof Error ? error.message : String(error));
  const code = error instanceof Error && 'code' in error && error.code === 'mcp_resource_mismatch'
    ? 'mcp_resource_mismatch' : 'tool_call_failed';
  return Object.assign(new Error(message), { code });
}

/** Owns the transports opened by the admitted Session profile. */
export function createSessionCustomMcpClientPool(input: Readonly<{
  processEnv: ProcessEnvInput;
  prepareTransport?: PrepareMcpStdioTransport;
  signal?: AbortSignal;
  isCurrent?: () => boolean | Promise<boolean>;
  appsEnabled?: boolean;
}>): SessionCustomMcpClientPool {
  const lifetime = new AbortController();
  const capabilities = input.appsEnabled ? MCP_APP_CLIENT_CAPABILITIES : {};
  const clients = new Map<string, Promise<ClientEntry>>();
  const toolChanges = new Set<(serverId: string, connection: Promise<ClientEntry>) => Promise<void>>();
  const retiring = new Set<Promise<void>>();
  let disposal: Promise<void> | undefined;

  function dispose(reason?: unknown): Promise<void> {
    if (disposal) return disposal;
    input.signal?.removeEventListener('abort', onAbort);
    lifetime.abort(reason);
    toolChanges.clear();
    const pending = [...clients.values()];
    clients.clear();
    disposal = Promise.allSettled([
      ...retiring,
      ...pending.map(async entry => (await entry).close()),
    ]).then(() => undefined);
    return disposal;
  }
  function onAbort(): void { void dispose(input.signal?.reason); }
  if (input.signal?.aborted) onAbort();
  else input.signal?.addEventListener('abort', onAbort, { once: true });

  async function admit(signal?: AbortSignal): Promise<AbortSignal> {
    const operationSignal = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
    operationSignal.throwIfAborted();
    if (input.isCurrent && !await input.isCurrent()) {
      const error = new McpServerCatalogUnavailableError('scope-retired');
      await dispose(error);
      throw error;
    }
    operationSignal.throwIfAborted();
    return operationSignal;
  }

  function get(serverId: string, connection: SessionCustomMcpConnection): Promise<ClientEntry> {
    lifetime.signal.throwIfAborted();
    const previous = clients.get(serverId);
    if (previous) return previous;
    const pending = Promise.all([
      import('@/mcp/bridges/outboundMcpListen'),
      import('@/mcp/sdk/client'),
    ]).then(([{ getOutboundMcpListen }, { SdkErrorCode, SdkHttpError }]) => open(connection).then(entry => {
      let notifying = Promise.resolve();
      const notifyToolsChanged = () => {
        notifying = notifying.then(async () => {
          if (clients.get(serverId) !== pending) return;
          await Promise.all([...toolChanges].map(notify => notify(serverId, pending)));
        }).catch(error => logger.warnLocalFile('[happierMCP] Selected tool catalog refresh failed', entry.redactError(error)));
        return notifying;
      };
      entry.client.setNotificationHandler('notifications/tools/list_changed', notifyToolsChanged);
      const evict = () => {
        if (clients.get(serverId) !== pending) return;
        clients.delete(serverId);
        const closed = entry.close();
        retiring.add(closed);
        void closed.finally(() => retiring.delete(closed)).catch(() => undefined);
      };
      entry.client.onclose = evict;
      entry.client.onerror = error => {
        // Some POST-only servers answer the optional GET stream with 404.
        if (error instanceof SdkHttpError && error.code === SdkErrorCode.ClientHttpFailedToOpenStream && error.status === 404) return;
        // The MCP transport also reports a request refusal via onerror. A
        // synchronous close would replace the pending call's typed result.
        if (!isRemoteMcpRequestAuthFailure(error)) evict();
      };
      const listen = getOutboundMcpListen(entry.client.transport);
      if (listen && entry.client.getServerCapabilities()?.tools?.listChanged) {
        void listen({ notifications: { toolsListChanged: true } }, {
          signal: lifetime.signal,
          onNotification: async notification => {
            if (notification.method === 'notifications/tools/list_changed') await notifyToolsChanged();
          },
        }).catch(error => { if (!lifetime.signal.aborted) entry.client.onerror?.(entry.redactError(error)); });
      }
      return entry;
    }));
    clients.set(serverId, pending);
    void pending.catch(() => {
      if (clients.get(serverId) === pending) clients.delete(serverId);
    });
    return pending;
  }

  async function open(connection: SessionCustomMcpConnection): Promise<ClientEntry> {
    const signal = lifetime.signal;
    const resolved: ResolvedSessionCustomMcpConnection = connection.kind === 'lazy'
      ? await connection.resolve(signal)
      : connection;
    const disposeResolved = async () => {
      try { await resolved.dispose?.(); }
      catch { /* cleanup never replaces primary result or failure */ }
    };
    if (signal.aborted) {
      await disposeResolved();
      signal.throwIfAborted();
    }
    if (resolved.kind === 'remote') {
      const { connectRemoteMcpClient, createRemoteMcpOutputRedaction } = await import('@/mcp/bridges/connectRemoteMcpClient');
      const lease = createRemoteMcpOutputRedaction(resolved.config);
      const redactError = (error: unknown) => projectRemoteError(error, lease.redact);
      try {
        const client = await connectRemoteMcpClient(resolved.config, lease, signal, capabilities);
        return {
          client,
          close: async () => {
            try { await client.close(); }
            finally {
              lease.close();
              await disposeResolved();
            }
          },
          redactOutput: lease.project,
          redactError,
        };
      } catch (error) {
        const projected = redactError(error);
        lease.close();
        await disposeResolved();
        throw projected;
      }
    }

    // The native launch owner already handles requester custody and supervises
    // the child's real stdio. The pool changes only the connection lifetime.
    const [{ Client, ProtocolError }, { createCustomMcpClientTransport }] = await Promise.all([
      import('@/mcp/sdk/client'),
      import('./createCustomMcpClientTransport'),
    ]);
    const clientInfo = { name: 'happier-session-tools', version: '1.0.0' };
    const connect = async (config: McpServerConfig) => {
      let transport: Transport | undefined;
      const client = new Client(clientInfo, { capabilities, listMaxPages: 0 });
      try {
        transport = await createCustomMcpClientTransport(config, input.processEnv,
          { clientInfo, capabilities, signal, prepareTransport: input.prepareTransport });
        await client.connect(transport, { signal });
        return { client, transport };
      } catch (error) {
        await Promise.allSettled([client.close(), transport?.close()]);
        throw error;
      }
    };
    const connected = await connect(resolved.config).catch(async error => {
      // An answer, also a refusal, came from the server itself.
      if (!resolved.renew || signal.aborted || error instanceof ProtocolError) throw error;
      return await connect(await resolved.renew(resolved.config, signal));
    }).catch(async error => {
      await disposeResolved();
      throw error;
    });
    const { client, transport } = connected;
    return {
      client,
      close: async () => {
        try { await client.close(); }
        finally {
          try { await transport.close(); }
          finally { await disposeResolved(); }
        }
      },
      redactOutput: value => value,
      redactError: error => error instanceof Error ? error : new Error(String(error)),
    };
  }

  return {
    admit, get, readOpen: (serverId: string) => clients.get(serverId), dispose, signal: lifetime.signal,
    subscribeToolsChanged(notify: (serverId: string, connection: Promise<ClientEntry>) => Promise<void>) {
      toolChanges.add(notify);
      return () => { toolChanges.delete(notify); };
    },
  };
}
