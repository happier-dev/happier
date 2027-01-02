import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Client, ProtocolError, SdkErrorCode } from "@modelcontextprotocol/client";
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as LegacyStdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MCP_EVENTS_EXTENSION_ID, MCP_PROTOCOL_VERSION_2025_11_25, MCP_SUBSCRIPTION_ID_META_KEY, McpSubscriptionAcknowledgedNotificationSchema, McpSubscriptionUpdatedNotificationSchema } from '@happier-dev/protocol/mcp/protocol2026V1';

import { createMcpClientSep3415Transport, createSep3415EventObserverManager } from '@/mcp/events/sep3415EventObserver';
import { resolveNodeBackedMcpServerCommand } from '@/mcp/runtime/resolveNodeBackedMcpServerCommand';
import { createStableDeclaredMcpTransportConnector } from '@/plugins/runtime/invocation/services/mcpDeclaredTransport';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createStablePluginMcpHost, type DeclaredTransportConnector } from '@/plugins/runtime/invocation/services/mcp';
import { connectRemoteMcpClient, createRemoteMcpOutputRedaction } from './connectRemoteMcpClient';
import { runMcpStdioBridgeLifecycle } from '@/mcp/runtime/runMcpStdioBridgeLifecycle';
import { serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
import { createForwardingMcpServer } from './forwardingMcpServer';
import { createOutboundMcpHttpTransport } from './outboundMcpHttpTransport';
import { createOutboundMcpStdioTransport } from './outboundMcpTransport';

const version = '2026-07-28';
const fixtureTool = { name: 'say_hello', inputSchema: { type: 'object' }, description: 'Say hello' };

const stdioPeer = String.raw`
const fs = require('node:fs');
const active = new Map();
let holdAcknowledgement = process.argv[2] === 'hold-first-watch';
const send = payload => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...payload}) + '\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  fs.appendFileSync(process.argv[1], method + '\n');
  if (method === 'notifications/cancelled') { active.delete(params.requestId); return; }
  const meta = params?._meta;
  if (meta?.['io.modelcontextprotocol/protocolVersion'] !== '2026-07-28'
    || meta['io.modelcontextprotocol/clientInfo']?.name !== 'happier-plugin-mcp'
    || !meta['io.modelcontextprotocol/clientCapabilities']) {
    send({id, error: {code: -32020, message: 'Missing modern metadata'}});
    return;
  }
  const result = result => send({id, result: {resultType: 'complete', ...result}});
  const notify = (subscriptionId, method, input) => send({method, params: {
    ...input, _meta: {'io.modelcontextprotocol/subscriptionId': subscriptionId},
  }});
  if (method === 'server/discover') return result({supportedVersions: ['2026-07-28'], capabilities: {tools: {}, resources: {}},
    _meta: {'io.modelcontextprotocol/serverInfo': {name: 'stdio-fixture', version: '1'}}});
  if (method === 'tools/list') return result({
    tools: [${JSON.stringify(fixtureTool)}], _meta: { activeWatches: [...active.values()] },
  });
  if (method === 'subscriptions/listen') {
    active.set(id, params.notifications.resourceSubscriptions[0]);
    if (holdAcknowledgement) { holdAcknowledgement = false; return; }
    return notify(id, 'notifications/subscriptions/acknowledged', {notifications: params.notifications});
  }
  if (method === 'tools/call') {
    for (const [subscriptionId, uri] of active) notify(subscriptionId, 'notifications/resources/updated', {uri});
    return result({content: [{type: 'text', text: 'Hello'}]});
  }
  send({id, error: {code: -32601, message: 'Method not found'}});
});
`;

async function withMcpEndpoint(
  mode: 'modern' | 'tool-catalog' | 'event-catalog' | 'legacy' | 'newer' | 'unauthorized' | 'discovery-failed',
  run: (url: string, wire: string[], events: EventEmitter) => Promise<void>,
  eventWatchAcceptance: 'accept' | 'decline' | 'omit' = 'accept',
) {
  const wire: string[] = [];
  const events = new EventEmitter();
  const eventDescriptor = { name: 'release.ready', description: 'Original description', delivery: ['poll'] };
  events.on('set-catalog-description', (description: string) => {
    eventDescriptor.description = description;
    events.emit('catalog-changed');
  });
  const server = createServer(async (request, reply) => {
    if (request.method !== 'POST') {
      wire.push(request.method ?? '');
      reply.writeHead(405).end();
      return;
    }
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    wire.push(body.method);
    function respond(status: number, payload: object) {
      reply.writeHead(status, { 'content-type': 'application/json' });
      reply.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...payload }));
    }
    if (mode === 'unauthorized') return respond(401, { error: { code: -32600, message: 'Invalid credentials' } });
    if (mode === 'discovery-failed') return respond(400, { error: { code: -32603, message: 'Discovery failed' } });
    if (mode === 'legacy') {
      if (body.method === 'server/discover') return respond(400, { error: { code: -32600, message: 'Initialize first' } });
      if (body.method === 'initialize') return respond(200, {
        result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: { subscribe: true } }, serverInfo: { name: 'legacy-fixture', version: '1' } },
      });
      if (body.method === 'notifications/initialized') {
        reply.writeHead(202).end();
        return;
      }
      if (body.method === 'tools/list') return respond(200, { result: { tools: [fixtureTool] } });
      if (body.method === 'resources/subscribe') return respond(200, { result: {} });
      if (body.method === 'resources/unsubscribe') {
        events.emit('legacy-unsubscribe', body.params.uri, () => respond(200, { result: {} }));
        return;
      }
    } else {
      const meta = body.params?._meta;
      if (request.headers['mcp-protocol-version'] !== version || request.headers['mcp-method'] !== body.method
        || meta?.['io.modelcontextprotocol/protocolVersion'] !== version
        || !meta['io.modelcontextprotocol/clientInfo'] || !meta['io.modelcontextprotocol/clientCapabilities']) {
        return respond(400, { error: { code: -32020, message: 'Missing modern metadata' } });
      }
      if (mode === 'newer') return respond(400, { error: {
        code: -32022, message: 'Unsupported protocol version', data: { supported: ['2027-07-28'], requested: version },
      } });
      if (body.method === 'server/discover') return respond(200, {
        result: {
          resultType: 'complete', supportedVersions: [version], capabilities: {
            tools: mode === 'tool-catalog' ? { listChanged: true } : {}, resources: { subscribe: true },
            ...(mode === 'event-catalog' ? { extensions: { [MCP_EVENTS_EXTENSION_ID]: { listChanged: true } } } : {}),
          },
          _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'modern-fixture', version: '1' } },
        },
      });
      if (body.method === 'tools/list') return respond(200, { result: { resultType: 'complete', tools: [fixtureTool] } });
      if (body.method === 'events/list') {
        reply.writeHead(200, { 'content-type': 'text/event-stream' });
        reply.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {
          resultType: 'complete', events: mode === 'event-catalog' ? [eventDescriptor] : [],
        } })}\n\n`);
        return;
      }
      if (body.method === 'events/poll' && mode === 'event-catalog') {
        return respond(200, { result: { resultType: 'complete', events: [], cursor: null, hasMore: false } });
      }
      if (body.method === 'subscriptions/listen') {
        reply.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (method: string, params: object = {}) => {
          reply.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method, params: {
            ...params, _meta: { 'io.modelcontextprotocol/subscriptionId': body.id },
          } })}\r\n\r\n`);
        };
        const notifications = body.params.notifications?.eventsListChanged === true && eventWatchAcceptance !== 'accept'
          ? eventWatchAcceptance === 'decline' ? { eventsListChanged: false } : {}
          : body.params.notifications;
        const acknowledge = () => send('notifications/subscriptions/acknowledged', { notifications });
        const uri = body.params.notifications?.resourceSubscriptions?.[0];
        if (!uri || !events.emit('hold-watch-acknowledgement')) acknowledge();
        if (uri) events.once('update', () => send('notifications/resources/updated', { uri }));
        if (uri) {
          const update = () => send('notifications/resources/updated', { uri });
          events.on(`update:${uri}`, update);
          reply.once('close', () => events.off(`update:${uri}`, update));
          events.emit('watch-opened', {
            uri,
            end(terminal: 'success' | 'error' | 'eof') {
              if (terminal === 'eof') reply.end();
              else reply.end(`data: ${JSON.stringify({
                jsonrpc: '2.0', id: body.id,
                ...(terminal === 'success' ? { result: { resultType: 'complete' } }
                  : { error: { code: -32603, message: 'Provider watch ended' } }),
              })}\n\n`);
            },
          });
        }
        if (body.params.notifications?.toolsListChanged === true) {
          events.emit('tools-catalog-opened', {
            end: () => { reply.end(); },
            closed: once(reply, 'close'),
          });
        }
        if (body.params.notifications?.eventsListChanged === true) {
          const notifyCatalogChanged = () => send('notifications/events/list_changed');
          events.on('catalog-changed', notifyCatalogChanged);
          reply.once('close', () => events.off('catalog-changed', notifyCatalogChanged));
        }
        reply.once('close', () => events.emit('stream-closed'));
        return;
      }
      if (body.method === 'tools/call' && request.headers['mcp-name'] === body.params.name) {
        return respond(200, { result: { resultType: 'complete', content: [{ type: 'text', text: 'Hello' }] } });
      }
    }
    respond(404, { error: { code: -32601, message: 'Method not found' } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  try {
    await run(`http://127.0.0.1:${address.port}/mcp`, wire, events);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function connect(url: string) {
  return connectRemoteMcpClient(
    { transport: 'http', url, headers: {}, redactionValues: [] },
    createRemoteMcpOutputRedaction(),
  );
}

function publicStdioBridgeParameters(url: string) {
  return {
    command: process.execPath,
    args: ['--conditions=happier-source', '--import',
      fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url)),
      fileURLToPath(new URL('./happierMcpStdioBridge.ts', import.meta.url)), '--url', url],
    env: { TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) },
  };
}

function publicStdioBridge(url: string) {
  return new StdioClientTransport(publicStdioBridgeParameters(url));
}

it('keeps a watch open across the public stdio bridge and closes its upstream HTTP stream on cancellation', async () => {
  await withMcpEndpoint('modern', async (url, wire, events) => {
    const bridge = publicStdioBridge(url);
    const clientInfo = { name: 'watch-client', version: '1' };
    const transport = createOutboundMcpStdioTransport(bridge, { clientInfo, capabilities: {} });
    const client = new Client(clientInfo);
    const controller = new AbortController();
    const notifications: string[] = [];
    const uri = 'test://public-watch';
    const cancelled = new Error('test watch cancelled');
    try {
      await client.connect(transport);
      const listening = transport.listen({ notifications: { resourceSubscriptions: [uri] } }, {
        signal: controller.signal,
        async onNotification(message) {
          if (McpSubscriptionAcknowledgedNotificationSchema.safeParse(message).success) notifications.push('acknowledged');
          const updated = McpSubscriptionUpdatedNotificationSchema.safeParse(message);
          if (updated.success) notifications.push(updated.data.params.uri);
        },
      }).catch((error: unknown) => error);
      await expect.poll(() => notifications).toEqual(['acknowledged']);
      // The native downstream acknowledgement precedes the upstream HTTP listener.
      await expect.poll(() => events.listenerCount('update')).toBe(1);
      events.emit('update');
      await expect.poll(() => notifications).toEqual(['acknowledged', uri]);
      const closed = once(events, 'stream-closed');
      controller.abort(cancelled);
      expect(await listening).toBe(cancelled);
      await closed;
      expect(wire).toEqual(['server/discover', 'subscriptions/listen']);
    } finally {
      controller.abort();
      await client.close();
    }
  });
});

it('keeps a legacy resource subscription idempotent on the public stdio bridge', async () => {
  await withMcpEndpoint('modern', async (url, _wire, peer) => {
    const client = new LegacyClient({ name: 'legacy-watch-client', version: '1' });
    const first = 'test://first';
    const second = 'test://second';
    const updates: string[] = [];
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, ({ params }) => { updates.push(params.uri); });
    try {
      await client.connect(new LegacyStdioClientTransport(publicStdioBridgeParameters(url)));
      await client.subscribeResource({ uri: first });
      await client.subscribeResource({ uri: second });
      await client.subscribeResource({ uri: first });
      peer.emit(`update:${first}`);
      await expect.poll(() => updates).toEqual([first]);
      peer.emit(`update:${second}`);
      await expect.poll(() => updates).toEqual([first, second]);
      expect(peer.listenerCount(`update:${first}`)).toBe(1);

      const closed = once(peer, 'stream-closed');
      await client.unsubscribeResource({ uri: first });
      await closed;
      expect(peer.listenerCount(`update:${first}`)).toBe(0);
      peer.emit(`update:${first}`);
      peer.emit(`update:${second}`);
      await expect.poll(() => updates).toEqual([first, second, second]);

      await client.subscribeResource({ uri: first });
      peer.emit(`update:${first}`);
      await expect.poll(() => updates).toEqual([first, second, second, first]);
    } finally {
      await client.close();
    }
  });
}, 30_000);

it.each(['pending stop', 'acknowledged stop', 'request cancellation'] as const)(
  'settles a legacy watch through the public bridge on %s and lets it reopen',
  async ending => {
    await withMcpEndpoint('modern', async (url, _wire, peer) => {
      const client = new LegacyClient({ name: 'legacy-watch-client', version: '1' });
      const bridge = new LegacyStdioClientTransport(publicStdioBridgeParameters(url));
      const controller = new AbortController();
      const uri = 'test://held-watch';
      const notifications = new EventEmitter();
      client.setNotificationHandler(ResourceUpdatedNotificationSchema, ({ params }) => { notifications.emit('update', params.uri); });
      try {
        await client.connect(bridge);
        const replies: Array<{ id: string | number; code: number | null }> = [];
        const receive = bridge.onmessage;
        bridge.onmessage = message => {
          if ('id' in message && message.id !== undefined) {
            if ('error' in message) replies.push({ id: message.id, code: message.error.code });
            else if ('result' in message) replies.push({ id: message.id, code: null });
          }
          receive?.(message);
        };
        if (ending !== 'acknowledged stop') peer.once('hold-watch-acknowledgement', () => {});
        const opened = once(peer, 'watch-opened');
        let outcome: unknown = 'pending';
        const first = client.subscribeResource({ uri }, { signal: controller.signal }).then(
          () => { outcome = 'subscribed'; },
          (error: unknown) => { outcome = error; },
        );
        await opened;
        if (ending === 'acknowledged stop') {
          await first;
          expect(outcome).toBe('subscribed');
        }
        const closed = once(peer, 'stream-closed');
        if (ending === 'request cancellation') controller.abort();
        else await client.unsubscribeResource({ uri });
        await closed;
        expect(peer.listenerCount(`update:${uri}`)).toBe(0);

        await client.subscribeResource({ uri });
        const updated = once(notifications, 'update');
        peer.emit(`update:${uri}`);
        await expect(updated).resolves.toEqual([uri]);
        expect(peer.listenerCount(`update:${uri}`)).toBe(1);

        if (ending === 'pending stop') {
          expect(outcome).toMatchObject({ code: -32600 });
          expect(replies.map(reply => reply.code)).toEqual([-32600, null, null]);
        } else if (ending === 'acknowledged stop') {
          expect(replies.map(reply => reply.code)).toEqual([null, null, null]);
        } else {
          expect(outcome).toMatchObject({ code: -32001 });
          expect(replies.map(reply => reply.code)).toEqual([null]);
        }
        expect(new Set(replies.map(reply => reply.id)).size).toBe(replies.length);
      } finally {
        controller.abort();
        await client.close();
      }
    });
  },
);

it('cancels the pending listen of a real stdio peer before reopening the same resource', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-pending-mcp-stdio-'));
  const clientInfo = { name: 'happier-plugin-mcp', version: '1' };
  const wire = join(directory, 'wire');
  const bridge = new StdioClientTransport({ command: process.execPath, args: ['-e', stdioPeer, wire, 'hold-first-watch'] });
  const transport = createOutboundMcpStdioTransport(bridge, { clientInfo, capabilities: {} });
  const client = new Client(clientInfo);
  const updated = new EventEmitter();
  const uri = 'test://held-stdio-watch';
  client.setNotificationHandler('notifications/resources/updated', { params: McpSubscriptionUpdatedNotificationSchema.shape.params },
    params => { updated.emit('resource', params.uri); });
  try {
    await client.connect(transport);
    let outcome: unknown = 'pending';
    void client.subscribeResource({ uri }).then(
      () => { outcome = 'subscribed'; },
      (error: unknown) => { outcome = error; },
    );
    expect((await client.listTools())._meta?.activeWatches).toEqual([uri]);
    await client.unsubscribeResource({ uri });
    expect((await client.listTools())._meta?.activeWatches).toEqual([]);

    await client.subscribeResource({ uri });
    const update = once(updated, 'resource');
    await client.callTool({ name: fixtureTool.name });
    await expect(update).resolves.toEqual([uri]);
    expect(outcome).toMatchObject({ code: -32600 });
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['success', 'eof'] as const)('reopens a provider watch after %s while its unrelated stdio neighbour stays live', async terminal => {
  await withMcpEndpoint('modern', async (url, _wire, peer) => {
    const client = new Client({ name: 'modern-watch-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const bridge = publicStdioBridge(url);
    const first = 'test://first';
    const second = 'test://second';
    const updates: Array<[string, unknown]> = [];
    const acknowledged: unknown[] = [];
    const controllers: AbortController[] = [];
    client.setNotificationHandler('notifications/resources/updated', { params: McpSubscriptionUpdatedNotificationSchema.shape.params },
      params => { updates.push([params.uri, params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]]); });
    client.setNotificationHandler('notifications/subscriptions/acknowledged', { params: McpSubscriptionAcknowledgedNotificationSchema.shape.params },
      params => { acknowledged.push(params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]); });
    const listen = (uri: string) => {
      const controller = new AbortController();
      controllers.push(controller);
      const done = client.request({ method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: [uri] } } },
        z.looseObject({}), { signal: controller.signal });
      void done.catch(() => undefined);
      return { controller, done };
    };
    try {
      await client.connect(bridge);
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      const opening = once(peer, 'watch-opened');
      const old = listen(first);
      const [oldWatch] = await opening;
      listen(second);
      await expect.poll(() => peer.listenerCount(`update:${second}`)).toBe(1);
      peer.emit(`update:${first}`);
      await expect.poll(() => updates).toEqual([[first, acknowledged[0]]]);

      peer.emit(`update:${second}`);
      await expect.poll(() => updates).toEqual([[first, acknowledged[0]], [second, acknowledged[1]]]);
      expect((await client.listTools()).tools).toEqual([fixtureTool]);

      oldWatch.end(terminal);
      await old.done.catch(() => undefined);
      expect((await client.listTools()).tools).toEqual([fixtureTool]);
      if (terminal === 'success') {
        await expect(old.done).resolves.toBeDefined();
      } else {
        await expect(old.done).rejects.toBeInstanceOf(ProtocolError);
        await expect(old.done).rejects.toThrow('MCP response stream closed');
      }
      peer.emit(`update:${second}`);
      await expect.poll(() => updates).toEqual([[first, acknowledged[0]], [second, acknowledged[1]], [second, acknowledged[1]]]);

      const replacement = listen(first);
      await expect.poll(() => peer.listenerCount(`update:${first}`)).toBe(1);
      const oldId = acknowledged[0];
      if (typeof oldId !== 'number' && typeof oldId !== 'string') throw new Error('Expected the old watch acknowledgement');
      await bridge.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: oldId } });
      peer.emit(`update:${first}`);
      await expect.poll(() => updates).toEqual([
        [first, acknowledged[0]], [second, acknowledged[1]], [second, acknowledged[1]], [first, acknowledged[2]],
      ]);
      replacement.controller.abort();
    } finally {
      for (const controller of controllers) controller.abort();
      await client.close();
    }
  });
}, 30_000);

it.each(['catalog EOF', 'transport close'] as const)('scopes %s to the connection work it ends', async terminal => {
  await withMcpEndpoint('tool-catalog', async (url, _wire, peer) => {
    const clientInfo = { name: 'forwarding-bridge', version: '1' };
    const upstream = new Client(clientInfo);
    const transport = createOutboundMcpHttpTransport(new URL(url), { clientInfo, capabilities: {} });
    await upstream.connect(transport);
    const server = createForwardingMcpServer({
      upstream: operation => operation(upstream),
      listen: transport.listen,
      forwardResources: true,
    });
    upstream.setNotificationHandler('notifications/resources/updated', async ({ params }) => {
      await server.server.sendResourceUpdated({ uri: params.uri });
    });

    const [wire, clientWire] = InMemoryTransport.createLinkedPair();
    const bridgeEvents = new EventEmitter();
    const serving = serveMcpStdio(() => server, {
      transport: wire,
      onerror: error => { bridgeEvents.emit('feed-failed', error); },
    });
    const lifecycle = runMcpStdioBridgeLifecycle({
      stdin: new EventEmitter(),
      signals: new EventEmitter(),
      start: async () => ({ transport: wire }),
      closeServer: () => serving.close(),
      closeUpstream: () => upstream.close(),
    });
    const client = new Client({ name: 'legacy-catalog-client', version: '1' }, {
      supportedProtocolVersions: [MCP_PROTOCOL_VERSION_2025_11_25],
    });
    const clientEvents = new EventEmitter();
    client.setNotificationHandler('notifications/resources/updated', ({ params }) => {
      clientEvents.emit('update', params.uri);
    });
    const clientClosed = new Promise<'closed'>(resolve => { client.onclose = () => resolve('closed'); });
    const uri = 'test://second';
    try {
      const opening = once(peer, 'tools-catalog-opened');
      await client.connect(clientWire);
      const [catalog] = await opening;
      await client.subscribeResource({ uri });
      expect((await client.request({ method: 'tools/list' })).tools).toEqual([fixtureTool]);
      const initialUpdate = once(clientEvents, 'update');
      peer.emit(`update:${uri}`);
      await expect(initialUpdate).resolves.toEqual([uri]);

      if (terminal === 'transport close') {
        await wire.close();
        await clientClosed;
        await catalog.closed;
        await expect.poll(() => peer.listenerCount(`update:${uri}`)).toBe(0);
        await expect(client.request({ method: 'tools/list' })).rejects.toThrow('Not connected');
        return;
      }

      // Wait until the bridge has consumed the EOF before exercising the other request.
      const failed = once(bridgeEvents, 'feed-failed');
      catalog.end();
      await failed;
      const nextUpdate = once(clientEvents, 'update');
      peer.emit(`update:${uri}`);
      await expect(Promise.race([nextUpdate, clientClosed])).resolves.toEqual([uri]);
      expect((await client.request({ method: 'tools/list' })).tools).toEqual([fixtureTool]);
    } finally {
      await client.close();
      await lifecycle;
    }
  });
}, 30_000);

function declaredPluginConnection(transport: Extract<Parameters<DeclaredTransportConnector>[0]['declaration']['definition'], { kind: 'static' }>['transport']): Parameters<DeclaredTransportConnector>[0] {
  return {
    declaration: {
      provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.mcp',
      manifestPath: '/fixture/plugin.json', daemonEntryPath: '/fixture/daemon.js',
      definition: { id: 'modern', title: 'Modern MCP', kind: 'static', transport },
    },
    ref: { pluginId: 'fixture.mcp', localId: 'modern' },
    elicitation: { mode: 'reject' },
    seed: {
      plugin: { id: 'fixture.caller', version: '1.0.0' },
      contribution: { id: 'run', qualifiedId: 'fixture.caller/actions/run' },
      occurrenceId: createPluginRuntimeOccurrenceId('fixture.caller'),
      correlationId: 'fixture-request', surface: 'agent', signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
    },
  };
}

function connectPlugin(transport: Parameters<typeof declaredPluginConnection>[0],
  resolveExecutable?: NonNullable<Parameters<typeof createStableDeclaredMcpTransportConnector>[0]>['resolveExecutable']) {
  return createStableDeclaredMcpTransportConnector(resolveExecutable ? { resolveExecutable } : undefined)(declaredPluginConnection(transport));
}

describe('outbound MCP wire era negotiation', () => {
  it.each(['decline', 'omit'] as const)('closes the event catalog watch when the peer answers %s and keeps polling', async acceptance => {
    await withMcpEndpoint('event-catalog', async (url, wire, peer) => {
      const client = await connect(url);
      const transport = createMcpClientSep3415Transport(client);
      const catalogs: number[] = [];
      const manager = createSep3415EventObserverManager({
        resolveTransport: () => transport,
        checkpointStore: { async loadCursor() { return null; }, async saveCursor() {} },
        async admitOccurrence() {},
        onCatalogRefreshed: (_serverId, entries) => { catalogs.push(entries.length); },
      });
      try {
        const closed = once(peer, 'stream-closed');
        await manager.reconcileSubscriptions([{
          serverId: 'releases', subscriptionId: 'release-trigger', eventName: 'release.ready', mode: 'poll', pollIntervalMs: 25,
        }]);
        await expect.poll(() => wire.filter(method => method === 'events/poll').length).toBeGreaterThanOrEqual(3);
        expect(catalogs).toEqual([]);
        expect(peer.listenerCount('catalog-changed')).toBe(0);
        await closed;
        peer.emit('set-catalog-description', 'Updated description');
        const priorPolls = wire.filter(method => method === 'events/poll').length;
        await expect.poll(() => wire.filter(method => method === 'events/poll').length).toBeGreaterThan(priorPolls);
        expect(wire.filter(method => method === 'subscriptions/listen')).toHaveLength(1);
        expect(catalogs).toEqual([]);
      } finally {
        await manager.dispose();
        await client.close();
      }
    }, acceptance);
  });

  it('opts into upstream Events catalog changes once for active triggers and retires the watch with the last trigger', async () => {
    await withMcpEndpoint('event-catalog', async (url, wire, peer) => {
      const client = await connect(url);
      const transport = createMcpClientSep3415Transport(client);
      const observedCatalogs: Array<{ serverId: string; descriptions: Array<string | null | undefined> }> = [];
      const manager = createSep3415EventObserverManager({
        resolveTransport: () => transport,
        checkpointStore: { async loadCursor() { return null; }, async saveCursor() {} },
        async admitOccurrence() {},
        onCatalogRefreshed(serverId, entries) {
          observedCatalogs.push({ serverId, descriptions: entries.map(entry => entry.event.description) });
        },
      });
      const spec = { serverId: 'releases', eventName: 'release.ready', mode: 'poll', pollIntervalMs: 60_000 } as const;
      const first = { ...spec, subscriptionId: 'release-trigger-a' };
      const second = { ...spec, subscriptionId: 'release-trigger-b', input: { channel: 'beta' } };
      try {
        await manager.reconcileSubscriptions([first, second]);
        await expect.poll(() => wire.filter(method => method === 'events/poll')).toHaveLength(2);
        await expect.poll(() => peer.listenerCount('catalog-changed')).toBe(1);
        const initialCatalog = { serverId: 'releases', descriptions: ['Original description'] };
        await expect.poll(() => observedCatalogs).toEqual([initialCatalog]);
        const listRequestsBeforeChange = wire.filter(method => method === 'events/list').length;
        peer.emit('set-catalog-description', 'Updated description');
        await expect.poll(() => observedCatalogs).toEqual([
          initialCatalog,
          { serverId: 'releases', descriptions: ['Updated description'] },
        ]);
        expect(wire.filter(method => method === 'events/list')).toHaveLength(listRequestsBeforeChange + 1);

        await manager.reconcileSubscriptions([second]);
        expect(peer.listenerCount('catalog-changed')).toBe(1);
        expect(wire.filter(method => method === 'subscriptions/listen')).toHaveLength(1);
        await manager.reconcileSubscriptions([]);
        await expect.poll(() => peer.listenerCount('catalog-changed')).toBe(0);
      } finally {
        await manager.dispose();
        await client.close();
      }
    });
  });

  it('uses discovery and modern metadata with JSON and POST SSE on the real HTTP bridge', async () => {
    await withMcpEndpoint('modern', async (url, wire) => {
      const client = await connect(url);
      try {
        expect(client.getServerVersion()).toEqual({ name: 'modern-fixture', version: '1' });
        expect((await client.listTools()).tools).toEqual([fixtureTool]);
        expect((await client.callTool({ name: fixtureTool.name })).content).toEqual([{ type: 'text', text: 'Hello' }]);
        await expect(client.request({ method: 'events/list' }, z.object({ events: z.array(z.unknown()) })))
          .resolves.toEqual({ events: [] });
        expect(wire).toEqual(['server/discover', 'tools/list', 'tools/call', 'events/list']);
      } finally {
        await client.close();
      }
    });
  });

  it('keeps the legacy SDK handshake after legacy rejects discovery', async () => {
    await withMcpEndpoint('legacy', async (url, wire) => {
      const client = await connect(url);
      try {
        expect(client.getServerVersion()).toEqual({ name: 'legacy-fixture', version: '1' });
        expect((await client.listTools()).tools).toEqual([fixtureTool]);
        expect(wire.filter(method => method !== 'GET')).toEqual(['server/discover', 'initialize', 'notifications/initialized', 'tools/list']);
      } finally {
        await client.close();
      }
    });
  });

  it('surfaces the typed response from a modern peer with no mutually supported version', async () => {
    await withMcpEndpoint('newer', async (url, wire) => {
      await expect(connect(url)).rejects.toMatchObject({ code: -32022, data: { supported: ['2027-07-28'] } });
      expect(wire).toEqual(['server/discover']);
    });
  });

  it.each([
    ['unauthorized', { code: SdkErrorCode.ClientHttpAuthentication, data: { status: 401 } }],
    ['discovery-failed', { code: -32603 }],
  ] as const)('preserves %s without trying a legacy handshake', async (mode, expectedError) => {
    await withMcpEndpoint(mode, async (url, wire) => {
      await expect(connect(url)).rejects.toMatchObject(expectedError);
      expect(wire).toEqual(['server/discover']);
    });
  });

  it('uses the modern endpoint through the public STDIO bridge', async () => {
    await withMcpEndpoint('modern', async (url, wire) => {
      const config = await resolveNodeBackedMcpServerCommand({
        distEntrypointSegments: ['mcp', 'bridges', 'happierMcpStdioBridge.mjs'],
        sourceEntrypointSegments: ['mcp', 'bridges', 'happierMcpStdioBridge.ts'],
        preferSourceEntrypoint: true,
        args: ['--url', url],
      });
      const client = new Client({ name: 'public-bridge-fixture', version: '1' });
      try {
        await client.connect(new StdioClientTransport(config));
        expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([fixtureTool.name]);
        expect((await client.callTool({ name: fixtureTool.name })).content).toEqual([{ type: 'text', text: 'Hello' }]);
        expect(wire).toEqual(['server/discover', 'subscriptions/listen', 'tools/list', 'tools/call']);
      } finally {
        await client.close();
      }
    });
  });

  it.each(['success', 'error', 'eof'] as const)('reopens a declared resource watch after provider %s', async terminal => {
    await withMcpEndpoint('modern', async (url, _wire, peer) => {
      const client = await connectPlugin({ kind: 'http', url });
      const first = 'test://first';
      const second = 'test://second';
      const updates: string[] = [];
      const record = ({ uri }: { uri: string }) => { updates.push(uri); };
      try {
        const opening = once(peer, 'watch-opened');
        const stale = await client.subscribeResource(first, record);
        const [oldWatch] = await opening;
        const neighbour = await client.subscribeResource(second, record);
        peer.emit(`update:${first}`);
        await expect.poll(() => updates).toEqual([first]);

        const closed = once(peer, 'stream-closed');
        oldWatch.end(terminal);
        await closed;
        let replacement: Awaited<ReturnType<typeof client.subscribeResource>> | undefined;
        // The socket close is observed by the peer first. Probe the explicit subscribe
        // until the connector has consumed the terminal message or EOF.
        await expect.poll(async () => {
          const candidate = await client.subscribeResource(first, record);
          if (peer.listenerCount(`update:${first}`) === 0) return false;
          replacement = candidate;
          return true;
        }).toBe(true);
        await stale.dispose();
        peer.emit(`update:${first}`);
        await expect.poll(() => updates).toEqual([first, first]);
        peer.emit(`update:${second}`);
        await expect.poll(() => updates).toEqual([first, first, second]);

        const replacementClosed = once(peer, 'stream-closed');
        await replacement!.dispose();
        await replacementClosed;
        expect(peer.listenerCount(`update:${first}`)).toBe(0);
        await neighbour.dispose();
      } finally {
        await client.dispose();
      }
    });
  });

  it('lists and calls tools and closes an acknowledged watch through a declared plugin', async () => {
    await withMcpEndpoint('modern', async (url, wire, events) => {
      const client = await connectPlugin({ kind: 'http', url });
      try {
        expect((await client.listTools()).items).toEqual([fixtureTool]);
        expect(await client.callTool(fixtureTool.name, {})).toMatchObject({ content: [{ type: 'text', text: 'Hello' }] });
        const notifications = new EventEmitter();
        const uri = 'file:///watched';
        const subscription = await client.subscribeResource(uri, event => { notifications.emit('update', event); });
        const update = once(notifications, 'update');
        events.emit('update');
        await expect(update).resolves.toEqual([{ uri }]);
        const closed = once(events, 'stream-closed');
        await subscription.dispose();
        await closed;
        expect(wire).toEqual(['server/discover', 'tools/list', 'tools/call', 'subscriptions/listen']);
      } finally {
        await client.dispose();
      }
    });
  });

  it('closes the plugin host without waiting for a legacy peer to unsubscribe active watches', async () => {
    await withMcpEndpoint('legacy', async (url, wire, events) => {
      const { declaration, ref, elicitation, seed } = declaredPluginConnection({ kind: 'http', url });
      const host = createStablePluginMcpHost({
        servers: [declaration], discoverySources: [],
        async activateOnDemand() {},
        readServer: () => null,
        readDiscoverySource: () => null,
        connectDeclaredTransport: createStableDeclaredMcpTransportConnector(),
      });
      try {
        const client = await host.bind(seed).connect(ref, { elicitation });
        const manual = await client.subscribeResource('file:///manual', () => {});
        const active = await client.subscribeResource('file:///active', () => {});
        const manualRequest = once(events, 'legacy-unsubscribe');
        const manualDisposal = manual.dispose();
        const [uri, reply] = await manualRequest;
        expect(uri).toBe('file:///manual');
        reply();
        await manualDisposal;

        const shutdownRequest = once(events, 'legacy-unsubscribe');
        const shutdown = host.dispose();
        const first = await Promise.race([
          shutdown.then(() => 'closed'),
          shutdownRequest.then(([requestedUri, reply]) => {
            reply();
            return requestedUri;
          }),
        ]);
        expect(first).toBe('closed');
        await active.dispose();
        expect(wire.filter(method => method === 'resources/unsubscribe')).toHaveLength(1);
      } finally {
        await host.dispose();
      }
    });
  });

  it('lists and calls tools and cancels an acknowledged watch on real declared STDIO', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-modern-mcp-stdio-'));
    const wire = join(directory, 'wire');
    try {
      const client = await connectPlugin({ kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture-mcp' } }, async () => ({
        command: process.execPath, args: ['-e', stdioPeer, wire],
      }));
      try {
        expect((await client.listTools()).items).toEqual([fixtureTool]);
        const updates: Array<{ uri: string }> = [];
        const uri = 'file:///watched';
        const subscription = await client.subscribeResource(uri, event => { updates.push(event); });
        expect(await client.callTool(fixtureTool.name, {})).toMatchObject({ content: [{ type: 'text', text: 'Hello' }] });
        await subscription.dispose();
        await client.callTool(fixtureTool.name, {});
        expect(updates).toEqual([{ uri }]);
        expect((await readFile(wire, 'utf8')).trim().split('\n')).toEqual([
          'server/discover', 'tools/list', 'subscriptions/listen', 'tools/call', 'notifications/cancelled', 'tools/call',
        ]);
      } finally {
        await client.dispose();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
