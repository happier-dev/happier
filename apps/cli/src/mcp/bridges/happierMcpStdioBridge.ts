/**
 * Happier MCP STDIO Bridge
 *
 * STDIO MCP server that forwards tools to an existing HTTP MCP server.
 *
 * Configure the target HTTP MCP URL via env var `HAPPIER_HTTP_MCP_URL` or
 * via CLI flag `--url <http://127.0.0.1:PORT>`.
 *
 * Note: This process must not print to stdout as it would break MCP STDIO.
 *
 * This is host MCP bridge infrastructure, not provider runtime behavior.
 */

import '../../configureZodLocale';
import { Client } from "@/mcp/sdk/client";
import type { McpServerFactory } from '@/mcp/sdk/server';
import { serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
import type { StdioServerHandle } from '@/mcp/sdk/serverStdio';
import { StdioServerTransport } from "@/mcp/sdk/serverStdio";
import { runMcpStdioBridgeLifecycle } from '@/mcp/runtime/runMcpStdioBridgeLifecycle';
import { createForwardingMcpServer } from './forwardingMcpServer';
import { createOutboundMcpHttpTransport } from './outboundMcpHttpTransport';
import type { OutboundMcpListen, OutboundMcpTransport } from './outboundMcpTransport';

function parseArgs(argv: string[]): { url: string | null; toolNameMaxLength?: number } {
  let url: string | null = null;
  let toolNameMaxLength: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && i + 1 < argv.length) {
      url = argv[i + 1];
      i++;
    } else if (a === '--tool-name-max-length') {
      toolNameMaxLength = Number(argv[++i]);
    }
  }
  return { url, ...(toolNameMaxLength === undefined ? {} : { toolNameMaxLength }) };
}

async function main() {
  // Session Agents launch the native `happier-session-holder mcp-relay`; this bridge serves
  // the public `happier-mcp --url` entry point only.
  const { url: urlFromArgs, toolNameMaxLength } = parseArgs(process.argv.slice(2));
  const baseUrl = urlFromArgs || process.env.HAPPIER_HTTP_MCP_URL || '';

  if (!baseUrl) {
    // Write to stderr; never stdout.
    process.stderr.write(
      '[happier-mcp] Missing target URL. Set HAPPIER_HTTP_MCP_URL or pass --url <http://127.0.0.1:PORT>\n'
    );
    process.exit(2);
  }

  type Notify = Parameters<OutboundMcpListen>[1]['onNotification'];
  type ResourceWatch = Readonly<{ notify: Notify; subscribed: Promise<unknown> }>;
  type HttpUpstream = Readonly<{
    client: Client;
    transport: OutboundMcpTransport;
    resources: Map<string, ResourceWatch>;
  }>;
  let httpClientPromise: Promise<HttpUpstream> | null = null;
  let forwardLegacyResourceUpdate: ((uri: string) => Promise<void>) | undefined;

  async function ensureHttpClient(): Promise<HttpUpstream> {
    if (httpClientPromise) return await httpClientPromise;
    const pending = (async () => {
      const peer = { clientInfo: { name: 'happier-stdio-bridge', version: '1.0.0' }, capabilities: {} };
      const client = new Client(peer.clientInfo, { capabilities: peer.capabilities });
      const transport = createOutboundMcpHttpTransport(new URL(baseUrl), peer, {
        headers: { 'accept-encoding': 'br, gzip, deflate' },
      });
      try {
        const resources = new Map<string, ResourceWatch>();
        client.setNotificationHandler('notifications/resources/updated', async notification => {
          const { uri } = notification.params;
          const watch = resources.get(uri);
          if (watch) await watch.notify({ ...notification, jsonrpc: '2.0' });
          else await forwardLegacyResourceUpdate?.(uri);
        });
        await client.connect(transport);
        return { client, transport, resources };
      } catch (error) {
        await client.close().catch(() => undefined);
        throw error;
      }
    })();
    httpClientPromise = pending;
    try {
      return await pending;
    } catch (error) {
      httpClientPromise = null;
      throw error;
    }
  }

  const createForwarder = () => createForwardingMcpServer({
    upstream: async operation => await operation((await ensureHttpClient()).client),
    listen: async (params, { signal, onNotification }) => {
      const upstream = await ensureHttpClient();
      if (upstream.transport.protocolVersion !== '2025-11-25') {
        return await upstream.transport.listen(params, { signal, onNotification });
      }
      if (signal.aborted) return {};
      // Legacy catalog and resource updates share the upstream notification channel.
      const toolsListChanged = params.notifications?.toolsListChanged === true;
      if (toolsListChanged) upstream.client.setNotificationHandler('notifications/tools/list_changed',
        notification => onNotification({ ...notification, jsonrpc: '2.0' }));
      let stop!: () => void;
      const stopped = new Promise<void>(resolve => { stop = resolve; });
      signal.addEventListener('abort', stop, { once: true });
      try {
        await Promise.all([
          stopped,
          ...(params.notifications?.resourceSubscriptions ?? []).map(async uri => {
            // A replacement feed can claim the existing subscription while its first request settles.
            const watch = {
              notify: (notification: Parameters<Notify>[0]) => signal.aborted ? Promise.resolve() : onNotification(notification),
              subscribed: upstream.resources.get(uri)?.subscribed ?? upstream.client.subscribeResource({ uri }),
            };
            upstream.resources.set(uri, watch);
            let subscribed = false;
            try {
              await watch.subscribed;
              subscribed = true;
              await stopped;
            } finally {
              if (upstream.resources.get(uri) === watch) {
                upstream.resources.delete(uri);
                if (subscribed) await upstream.client.unsubscribeResource({ uri });
              }
            }
          }),
        ]);
        return {};
      } finally {
        stop();
        signal.removeEventListener('abort', stop);
        if (toolsListChanged) upstream.client.removeNotificationHandler('notifications/tools/list_changed');
      }
    },
    ...(toolNameMaxLength === undefined ? {} : { toolNameMaxLength }),
    forwardResources: true,
  });
  const createServer: McpServerFactory = ({ era }) => {
    const server = createForwarder();
    forwardLegacyResourceUpdate = era === 'legacy' ? uri => server.server.sendResourceUpdated({ uri }) : undefined;
    return server;
  };

  let serving: StdioServerHandle | undefined;
  const requestedSignal = await runMcpStdioBridgeLifecycle({
    stdin: process.stdin,
    start: async () => {
      const stdio = new StdioServerTransport();
      serving = serveMcpStdio(createServer, { transport: stdio });
      return { transport: stdio };
    },
    closeServer: async () => await serving?.close(),
    closeUpstream: async () => {
      // Join an in-flight connection so stdio shutdown cannot orphan its socket.
      const upstream = await httpClientPromise?.catch(() => undefined);
      await upstream?.client.close();
    },
  });
  if (requestedSignal === 'SIGINT') process.exitCode = 130;
  if (requestedSignal === 'SIGTERM') process.exitCode = 143;
}

// Start and surface fatal errors to stderr only
main().catch((err: unknown) => {
  try {
    process.stderr.write(`[happier-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  } finally {
    process.exit(1);
  }
});
