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
import { serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
import type { StdioServerHandle } from '@/mcp/sdk/serverStdio';
import { StdioServerTransport } from "@/mcp/sdk/serverStdio";
import { runMcpStdioBridgeLifecycle } from '@/mcp/runtime/runMcpStdioBridgeLifecycle';
import { createForwardingMcpServer } from './forwardingMcpServer';
import { createOutboundMcpHttpTransport } from './outboundMcpHttpTransport';
import type { OutboundMcpTransport } from './outboundMcpTransport';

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

  type HttpUpstream = Readonly<{ client: Client; transport: OutboundMcpTransport }>;
  let httpClientPromise: Promise<HttpUpstream> | null = null;

  async function ensureHttpClient(): Promise<HttpUpstream> {
    if (httpClientPromise) return await httpClientPromise;
    const pending = (async () => {
      const peer = { clientInfo: { name: 'happier-stdio-bridge', version: '1.0.0' }, capabilities: {} };
      const client = new Client(peer.clientInfo, { capabilities: peer.capabilities });
      const transport = createOutboundMcpHttpTransport(new URL(baseUrl), peer, {
        headers: { 'accept-encoding': 'br, gzip, deflate' },
      });
      try {
        await client.connect(transport);
        return { client, transport };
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

  const createServer = () => createForwardingMcpServer({
    upstream: async operation => await operation((await ensureHttpClient()).client),
    listen: async (params, { signal, onNotification }) => {
      const upstream = await ensureHttpClient();
      if (upstream.transport.protocolVersion !== '2025-11-25') {
        return await upstream.transport.listen(params, { signal, onNotification });
      }
      // Legacy servers publish list changes on their persistent notification channel.
      const toolsListChanged = params.notifications?.toolsListChanged === true;
      if (toolsListChanged) upstream.client.setNotificationHandler('notifications/tools/list_changed',
        notification => onNotification({ ...notification, jsonrpc: '2.0' }));
      try {
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        return {};
      } finally {
        if (toolsListChanged) upstream.client.removeNotificationHandler('notifications/tools/list_changed');
      }
    },
    ...(toolNameMaxLength === undefined ? {} : { toolNameMaxLength }),
    forwardResources: true,
  });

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
