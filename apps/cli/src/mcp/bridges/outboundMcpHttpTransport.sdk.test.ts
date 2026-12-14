import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createStableDeclaredMcpTransportConnector } from '@/plugins/runtime/invocation/services/mcpDeclaredTransport';
import { createOutboundMcpHttpTransport } from './outboundMcpHttpTransport';

// Resolve the real modern peer through the package that owns the split SDK dependency.
const requireServer = createRequire(new URL('../../../../server/package.json', import.meta.url));
type ModernServer = {
  registerTool(name: string, config: Record<string, unknown>, callback: (args: Record<string, unknown>) => unknown): void;
  registerResource(name: string, uri: string, config: Record<string, unknown>, callback: () => unknown): void;
};
type ModernHandler = {
  fetch(request: Request): Promise<Response>;
  close(): Promise<void>;
  notify: { resourceUpdated(uri: string): void };
};
async function createPeer(extraTools: readonly unknown[] = [], beforeWatchResponse?: () => Promise<void>) {
  // The peer is loaded at an external SDK boundary, using its public exports only.
  const sdk = await import(pathToFileURL(requireServer.resolve('@modelcontextprotocol/server')).href) as {
    McpServer: new (identity: { name: string; version: string }, options: {
      capabilities: { resources: { subscribe: boolean } };
    }) => ModernServer;
    createMcpHandler(factory: () => ModernServer): ModernHandler;
  };
  const handler = sdk.createMcpHandler(() => {
    const server = new sdk.McpServer({ name: 'modern-peer', version: '1' }, {
      capabilities: { resources: { subscribe: true } },
    });
    server.registerTool('regional_read', {
      inputSchema: z.object({
        region: z.string().meta({ 'x-mcp-header': 'Region' }),
        scope: z.object({ enabled: z.boolean().meta({ 'x-mcp-header': 'Enabled' }),
          count: z.number().int().meta({ 'x-mcp-header': 'Count' }) }),
        optional: z.string().optional().meta({ 'x-mcp-header': 'Optional' }),
      }),
    }, (args) => ({ content: [{ type: 'text', text: JSON.stringify(args) }] }));
    server.registerResource('guide', 'test://guide', {}, () => ({ contents: [{ uri: 'test://guide', text: 'Guide' }] }));
    return server;
  });
  const calls: Request[] = [];
  const closed: Request[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(request);
    request.signal.addEventListener('abort', () => closed.push(request), { once: true });
    const response = await handler.fetch(request);
    if (request.headers.get('mcp-method') === 'subscriptions/listen') await beforeWatchResponse?.();
    if (extraTools.length > 0 && request.headers.get('mcp-method') === 'tools/list') {
      const body = await response.json();
      body.result.tools.push(...extraTools);
      return Response.json(body);
    }
    return response;
  });
  return { handler, calls, closed };
}

function connectPlugin(url = 'https://mcp.example.test/mcp') {
  return createStableDeclaredMcpTransportConnector()({
    declaration: {
      provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.mcp',
      manifestPath: '/fixture/plugin.json', daemonEntryPath: '/fixture/daemon.js',
      definition: { id: 'modern', title: 'Modern MCP', kind: 'static', transport: { kind: 'http', url } },
    },
    ref: { pluginId: 'fixture.mcp', localId: 'modern' }, elicitation: { mode: 'reject' },
    seed: {
      plugin: { id: 'fixture.caller', version: '1.0.0' },
      contribution: { id: 'run', qualifiedId: 'fixture.caller/actions/run' },
      occurrenceId: createPluginRuntimeOccurrenceId('fixture.caller'), correlationId: 'fixture-request',
      surface: 'agent', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('outbound HTTP interoperability with the modern SDK', () => {
  it('excludes invalid HTTP argument header annotations while retaining valid tools', async () => {
    const property = { type: 'string', 'x-mcp-header': 'Region' };
    const peer = await createPeer([
      { name: 'invalid_number', inputSchema: { type: 'object', properties: { value: { ...property, type: 'number' } } } },
      { name: 'invalid_name', inputSchema: { type: 'object', properties: { value: { ...property, 'x-mcp-header': 'bad name' } } } },
      { name: 'duplicate_header', inputSchema: { type: 'object', properties: {
        first: property, second: { ...property, 'x-mcp-header': 'region' },
      } } },
      { name: 'unreachable_header', inputSchema: { type: 'object', oneOf: [{ properties: { value: property } }] } },
    ]);
    const client = new Client({ name: 'bridge-fixture', version: '1' });
    try {
      await client.connect(createOutboundMcpHttpTransport(new URL('https://mcp.example.test/mcp'), {
        clientInfo: { name: 'bridge-fixture', version: '1' }, capabilities: {},
      }));
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['regional_read']);
    } finally { await client.close(); await peer.handler.close(); }
  });

  it.each(['bridge', 'plugin'] as const)('mirrors listed nested tool argument headers through %s', async (surface) => {
    const peer = await createPeer();
    const bridge = new Client({ name: 'bridge-fixture', version: '1' });
    const plugin = surface === 'plugin' ? await connectPlugin() : undefined;
    try {
      if (!plugin) await bridge.connect(createOutboundMcpHttpTransport(new URL('https://mcp.example.test/mcp'), {
        clientInfo: { name: 'bridge-fixture', version: '1' }, capabilities: {},
      }));
      if (plugin) expect((await plugin.listTools()).items).toHaveLength(1);
      else expect((await bridge.listTools()).tools).toHaveLength(1);
      for (const region of ['us-west1', 'Hello, 世界', ' padded ', 'line1\nline2', '=?base64?literal?=']) {
        const args = { region, scope: { enabled: false, count: 42 } };
        const result = plugin ? await plugin.callTool('regional_read', args)
          : await bridge.callTool({ name: 'regional_read', arguments: args });
        expect(result).toMatchObject({ content: [{ type: 'text', text: JSON.stringify(args) }] });
        const headers = peer.calls.at(-1)!.headers;
        expect(headers.get('Mcp-Param-Enabled')).toBe('false');
        expect(headers.get('Mcp-Param-Count')).toBe('42');
        expect(headers.has('Mcp-Param-Optional')).toBe(false);
      }
    } finally {
      await (plugin ? plugin.dispose() : bridge.close());
      await peer.handler.close();
    }
  });

  it('shares one upstream resource watch until the last independent listener disposes', async () => {
    const peer = await createPeer();
    const plugin = await connectPlugin();
    const first: string[] = [];
    const second: string[] = [];
    try {
      const [a, b] = await Promise.all([
        plugin.subscribeResource('test://guide', (event) => { first.push(event.uri); }),
        plugin.subscribeResource('test://guide', (event) => { second.push(event.uri); }),
      ]);
      const watches = () => peer.calls.filter((request) => request.headers.get('mcp-method') === 'subscriptions/listen');
      expect(watches()).toHaveLength(1);
      await peer.handler.notify.resourceUpdated('test://guide');
      await vi.waitFor(() => expect([first, second]).toEqual([['test://guide'], ['test://guide']]));
      await a.dispose();
      expect(peer.closed).toHaveLength(0);
      await peer.handler.notify.resourceUpdated('test://guide');
      await vi.waitFor(() => expect(second).toEqual(['test://guide', 'test://guide']));
      expect(first).toEqual(['test://guide']);
      await b.dispose();
      expect(peer.closed).toEqual(watches());
    } finally {
      await plugin.dispose();
      await peer.handler.close();
    }
  });

  it('keeps another listener waiting and watching when the first caller aborts before acknowledgement', async () => {
    let acknowledge!: () => void;
    let watchStarted!: () => void;
    const acknowledgement = new Promise<void>((resolve) => { acknowledge = resolve; });
    const started = new Promise<void>((resolve) => { watchStarted = resolve; });
    const peer = await createPeer([], async () => { watchStarted(); await acknowledgement; });
    const plugin = await connectPlugin();
    const controller = new AbortController();
    const first: string[] = [];
    const second: string[] = [];
    const a = plugin.subscribeResource('test://guide', (event) => { first.push(event.uri); }, { signal: controller.signal });
    const aResult = a.then(() => 'ready', () => 'aborted');
    const b = plugin.subscribeResource('test://guide', (event) => { second.push(event.uri); });
    const bResult = b.then((subscription) => ({ subscription }), (error: unknown) => ({ error }));
    try {
      await started;
      controller.abort();
      expect(await aResult).toBe('aborted');
      acknowledge();
      const outcome = await bResult;
      expect(outcome).toHaveProperty('subscription');
      if (!('subscription' in outcome)) throw outcome.error;
      expect(peer.calls.filter((request) => request.headers.get('mcp-method') === 'subscriptions/listen')).toHaveLength(1);
      expect(peer.closed).toHaveLength(0);
      await peer.handler.notify.resourceUpdated('test://guide');
      await vi.waitFor(() => expect(second).toEqual(['test://guide']));
      expect(first).toEqual([]);
      await outcome.subscription.dispose();
      expect(peer.closed).toHaveLength(1);
    } finally {
      acknowledge();
      await plugin.dispose();
      await peer.handler.close();
    }
  });

  it('settles a sole caller abort before the legacy peer acknowledges unsubscribe', async () => {
    let acknowledgeSubscribe!: () => void;
    let acknowledgeUnsubscribe!: () => void;
    let subscribeStarted!: () => void;
    let unsubscribeStarted!: () => void;
    const subscribeAcknowledgement = new Promise<void>((resolve) => { acknowledgeSubscribe = resolve; });
    const unsubscribeAcknowledgement = new Promise<void>((resolve) => { acknowledgeUnsubscribe = resolve; });
    const subscribed = new Promise<void>((resolve) => { subscribeStarted = resolve; });
    const unsubscribed = new Promise<void>((resolve) => { unsubscribeStarted = resolve; });
    const peers: Server[] = [];
    const upstream = createServer((request, response) => {
      void (async () => {
        let body = '';
        for await (const chunk of request) body += chunk;
        const message = JSON.parse(body);
        if (message.method === 'server/discover') {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
            jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Legacy server' },
          }));
          return;
        }
        const server = new Server({ name: 'legacy-peer', version: '1' }, { capabilities: { resources: { subscribe: true } } });
        peers.push(server);
        server.setRequestHandler(SubscribeRequestSchema, async () => {
          subscribeStarted();
          await subscribeAcknowledgement;
          return {};
        });
        server.setRequestHandler(UnsubscribeRequestSchema, async () => {
          unsubscribeStarted();
          await unsubscribeAcknowledgement;
          return {};
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await server.connect(transport);
        await transport.handleRequest(request, response, message);
      })().catch(() => { if (!response.headersSent) response.writeHead(500); response.end(); });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const plugin = await connectPlugin(`http://127.0.0.1:${address.port}/mcp`);
    const controller = new AbortController();
    let result: unknown = 'pending';
    const pending = plugin.subscribeResource('test://guide', () => {}, { signal: controller.signal })
      .then(() => { result = 'ready'; }, (error: unknown) => { result = error; });
    try {
      await subscribed;
      controller.abort();
      await unsubscribed;
      // The peer still holds both replies, so cleanup cannot complete yet.
      await vi.waitFor(() => expect(result).toMatchObject({ name: 'AbortError' }));
    } finally {
      acknowledgeSubscribe();
      acknowledgeUnsubscribe();
      await pending;
      await plugin.dispose();
      await Promise.all(peers.map((peer) => peer.close()));
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('accepts the published API-token discovery request framing', async () => {
    const peer = await createPeer();
    try {
      const page = await readFile(new URL('../../../../docs/content/docs/extending/happier-as-mcp-server.mdx', import.meta.url), 'utf8');
      const snippet = page.slice(page.indexOf('curl -X POST')).split('```', 1)[0]!;
      const headers = new Headers([...snippet.matchAll(/-H "([^"]+)"/g)].map((match) => {
        const split = match[1]!.indexOf(':');
        return [match[1]!.slice(0, split), match[1]!.slice(split + 1).trim()] as [string, string];
      }));
      const body = snippet.match(/-d '([^']+)'/)![1]!;
      const response = await peer.handler.fetch(new Request('https://mcp.example.test/mcp', { method: 'POST', headers, body }));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ result: { supportedVersions: expect.arrayContaining(['2026-07-28']) } });
    } finally { await peer.handler.close(); }
  });
});
