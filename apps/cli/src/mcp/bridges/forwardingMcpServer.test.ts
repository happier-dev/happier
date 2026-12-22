import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import type { JSONRPCMessage, Tool } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { createMcp2026RequestMetadataV1, MCP_SUBSCRIPTION_ID_META_KEY, McpSubscriptionAcknowledgedNotificationSchema } from '@happier-dev/protocol/mcp/protocol2026V1';

import { createForwardingMcpServer } from './forwardingMcpServer';
import { createOutboundMcpStdioTransport } from './outboundMcpTransport';
import { serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
import { registerMcpWatchSubscriptions } from '@/mcp/resources/watchSubscriptions';

describe('transparent MCP discovery', () => {
  it('serves legacy initialization and modern stateless discovery on separate connections', async () => {
    const createRelay = () => createForwardingMcpServer({
      upstream: async () => { throw new Error('discovery should not open an upstream client'); },
      forwardResources: true,
    });
    const legacy = createRelay();
    const modern = createRelay();
    const legacyClient = new Client({ name: 'agent-legacy', version: '1' }, { supportedProtocolVersions: ['2025-11-25'] });
    const modernClient = new Client({ name: 'agent-modern', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const [legacyAgent, legacyRelay] = InMemoryTransport.createLinkedPair();
    const [modernAgent, modernRelay] = InMemoryTransport.createLinkedPair();
    const legacyServing = serveMcpStdio(() => legacy, { transport: legacyRelay });
    const modernServing = serveMcpStdio(() => modern, { transport: modernRelay });
    try {
      await legacyClient.connect(legacyAgent);
      await modernClient.connect(modernAgent);
      expect(legacyClient.getNegotiatedProtocolVersion()).toBe('2025-11-25');
      expect(legacyClient.getServerCapabilities()?.resources?.subscribe).toBe(true);
      expect(modernClient.getNegotiatedProtocolVersion()).toBe('2026-07-28');
      expect(modernClient.getDiscoverResult()?.supportedVersions).toContain('2026-07-28');
    } finally {
      await legacyClient.close();
      await modernClient.close();
      await legacyServing.close();
      await modernServing.close();
    }
  });

  it('keeps the downstream watch identity and cancels only the requested watch', async () => {
    const info = { name: 'agent', version: '1' };
    const source = new McpServer({ name: 'watch source', version: '1' }, { capabilities: { resources: { subscribe: true } } });
    const watching = new Map<AbortSignal, () => Promise<void>>();
    registerMcpWatchSubscriptions({
      server: source,
      defaultSessionId: 'session',
      execute: async (_tool, _args, _session, extra) => {
        const signal = extra?.signal;
        if (!signal) throw new Error('Expected watch cancellation signal');
        await extra?.onWaitSnapshot?.({ revision: 0 });
        watching.set(signal, async () => { await extra?.onWaitSnapshot?.({ revision: 1 }); });
        await new Promise<void>(resolve => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        watching.delete(signal);
        return { ok: true, result: {} };
      },
    });
    const [upstreamWire, sourceWire] = InMemoryTransport.createLinkedPair();
    const upstream = createOutboundMcpStdioTransport(upstreamWire, { clientInfo: info, capabilities: {} });
    const upstreamClient = new Client(info);
    const relay = createForwardingMcpServer({
      upstream: async operation => await operation(upstreamClient),
      listen: async (params, { signal, onNotification }) => await upstream.listen(params, { signal, onNotification }),
      forwardResources: true,
    });
    const [agentWire, relayWire] = InMemoryTransport.createLinkedPair();
    const messages: JSONRPCMessage[] = [];
    agentWire.onmessage = message => messages.push(message);
    let sourceServing: ReturnType<typeof serveMcpStdio> | undefined;
    let relayServing: ReturnType<typeof serveMcpStdio> | undefined;
    const count = (id: string, method: string) => messages.filter(message =>
      'method' in message && message.method === method && message.params?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY] === id).length;
    try {
      sourceServing = serveMcpStdio(() => source, { transport: sourceWire });
      await upstreamClient.connect(upstream);
      relayServing = serveMcpStdio(() => relay, { transport: relayWire });
      await agentWire.start();
      for (const id of ['one', 'two']) {
        await agentWire.send({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: {
          _meta: createMcp2026RequestMetadataV1(info, {}),
          notifications: { resourceSubscriptions: ['happier://watch/' + Buffer.from(JSON.stringify({ target: { kind: 'session', serverId: 'home', sessionId: id }, condition: { kind: 'terminal' } })).toString('base64url')] },
        } });
      }
      await expect.poll(() => count('one', 'notifications/subscriptions/acknowledged')).toBe(1);
      await expect.poll(() => count('two', 'notifications/subscriptions/acknowledged')).toBe(1);
      await expect.poll(() => watching.size).toBe(2);
      await Promise.all([...watching.values()].map(notify => notify()));
      await expect.poll(() => count('one', 'notifications/resources/updated')).toBe(1);
      await expect.poll(() => count('two', 'notifications/resources/updated')).toBe(1);
      await agentWire.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'one' } });
      await expect.poll(() => watching.size).toBe(1);
      await Promise.all([...watching.values()].map(notify => notify()));
      await expect.poll(() => count('two', 'notifications/resources/updated')).toBe(2);
      expect(count('one', 'notifications/resources/updated')).toBe(1);
    } finally {
      await agentWire.close();
      await relayServing?.close();
      await upstreamClient.close();
      await sourceServing?.close();
    }
  });

  it.each(['2025-11-25', '2026-07-28'] as const)('forwards live tool catalog changes to a connected %s client and releases its feed', async version => {
    const source = new McpServer({ name: 'live-tool-source', version: '1' });
    const toolName = 'plugin_' + 'long_name_'.repeat(9);
    const tool = source.registerTool(toolName, {}, async () => ({ content: [{ type: 'text', text: 'live tool' }] }));
    const info = { name: 'catalog-relay', version: '1' };
    const [sourceWire, upstreamWire] = InMemoryTransport.createLinkedPair();
    const upstream = createOutboundMcpStdioTransport(upstreamWire, { clientInfo: info, capabilities: {} });
    const upstreamClient = new Client(info);
    const relay = createForwardingMcpServer({
      upstream: async operation => await operation(upstreamClient),
      listen: async (params, options) => await upstream.listen(params, options),
      toolNameMaxLength: 40,
      forwardResources: false,
    });
    const client = new Client({ name: 'catalog-agent', version: '1' }, version === '2026-07-28'
      ? { versionNegotiation: { mode: 'auto' } }
      : { supportedProtocolVersions: ['2025-11-25'] });
    const [agentWire, relayWire] = InMemoryTransport.createLinkedPair();
    const changes: Array<unknown> = [];
    const acknowledgements: Array<unknown> = [];
    client.setNotificationHandler('notifications/tools/list_changed', notification => {
      changes.push(notification.params?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]);
    });
    client.setNotificationHandler('notifications/subscriptions/acknowledged', {
      params: McpSubscriptionAcknowledgedNotificationSchema.shape.params,
    }, params => { acknowledgements.push(params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]); });
    const sourceServing = serveMcpStdio(() => source, { transport: sourceWire });
    const relayServing = serveMcpStdio(() => relay, { transport: relayWire });
    const subscriptionAbort = new AbortController();
    try {
      await upstreamClient.connect(upstream);
      await client.connect(agentWire);
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      const initial = await client.listTools();
      const alias = initial.tools[0]!.name;
      expect(alias).not.toBe(toolName);
      expect(alias.length).toBeLessThanOrEqual(40);
      if (version === '2026-07-28') {
        void client.request({ method: 'subscriptions/listen', params: { notifications: { toolsListChanged: true } } },
          z.looseObject({}), { signal: subscriptionAbort.signal }).catch(() => undefined);
        await expect.poll(() => acknowledgements.length).toBe(1);
      }
      tool.disable();
      await expect.poll(() => changes.length).toBe(1);
      expect((await client.listTools()).tools).toEqual([]);
      tool.enable();
      await expect.poll(() => changes.length).toBe(2);
      expect((await client.listTools()).tools.map(entry => entry.name)).toEqual([alias]);
      expect(await client.callTool({ name: alias })).toMatchObject({ content: [{ type: 'text', text: 'live tool' }] });
      expect(changes).toEqual(version === '2026-07-28'
        ? [acknowledgements[0], acknowledgements[0]] : [undefined, undefined]);
      if (version === '2026-07-28') {
        expect(typeof acknowledgements[0] === 'string' || typeof acknowledgements[0] === 'number').toBe(true);
        subscriptionAbort.abort();
        // A subsequent request crosses the same wire after cancellation.
        await client.listTools();
      } else {
        await client.close();
      }
      tool.disable();
      await upstreamClient.listTools();
      for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setImmediate(resolve));
      expect(changes).toHaveLength(2);
    } finally {
      subscriptionAbort.abort();
      await client.close();
      await relayServing.close();
      await upstreamClient.close();
      await sourceServing.close();
    }
  });

  it('forwards descriptors, pages and aliased calls without compiling upstream output schemas', async () => {
    // The SDK validator is the external compilation boundary. Use its real AJV implementation.
    const validator = new AjvJsonSchemaValidator();
    const compile = vi.spyOn(validator, 'getValidator');
    const upstreamClient = new Client({ name: 'relay-upstream', version: '1' }, { jsonSchemaValidator: validator });
    const source = new McpServer({ name: 'source', version: '1' });
    source.server.registerCapabilities({ tools: {}, resources: {} });
    const tools = ['short_name', 'plugin_' + 'long_name_'.repeat(9)].map(name => ({
      name, title: `Title for ${name}`, description: 'Complete upstream descriptor',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
      outputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
      annotations: { readOnlyHint: true },
    } satisfies Tool));
    source.server.setRequestHandler('tools/list', async request => request.params?.cursor === 'second'
      ? { tools: [tools[1]!] } : { tools: [tools[0]!], nextCursor: 'second' });
    const resourceCursors: Array<string | undefined> = [];
    const templateCursors: Array<string | undefined> = [];
    const resources = [{ uri: 'file:///first', name: 'first' }, { uri: 'file:///second', name: 'second' }];
    const templates = [{ uriTemplate: 'file:///first/{id}', name: 'first' }, { uriTemplate: 'file:///second/{id}', name: 'second' }];
    source.server.setRequestHandler('resources/list', async request => {
      resourceCursors.push(request.params?.cursor);
      return request.params?.cursor === 'resource-second'
        ? { resources: [resources[1]!], _meta: { page: 'resource-second' } }
        : { resources: [resources[0]!], nextCursor: 'resource-second', _meta: { page: 'resource-first' } };
    });
    source.server.setRequestHandler('resources/templates/list', async request => {
      templateCursors.push(request.params?.cursor);
      return request.params?.cursor === 'template-second'
        ? { resourceTemplates: [templates[1]!], _meta: { page: 'template-second' } }
        : { resourceTemplates: [templates[0]!], nextCursor: 'template-second', _meta: { page: 'template-first' } };
    });
    let calledName: string | undefined;
    source.server.setRequestHandler('tools/call', async request => {
      calledName = request.params.name;
      return { content: [{ type: 'text', text: String(request.params.arguments?.value) }],
        structuredContent: { value: request.params.arguments?.value } };
    });
    const relay = createForwardingMcpServer({ upstream: async operation => await operation(upstreamClient),
      toolNameMaxLength: 40, forwardResources: true });
    const client = new Client({ name: 'agent', version: '1' });
    const [upstreamTransport, sourceTransport] = InMemoryTransport.createLinkedPair();
    const [agentTransport, relayTransport] = InMemoryTransport.createLinkedPair();
    let sourceServing: ReturnType<typeof serveMcpStdio> | undefined;
    let relayServing: ReturnType<typeof serveMcpStdio> | undefined;
    try {
      sourceServing = serveMcpStdio(() => source, { transport: sourceTransport });
      await upstreamClient.connect(upstreamTransport);
      relayServing = serveMcpStdio(() => relay, { transport: relayTransport });
      await client.connect(agentTransport);
      const first = await client.request({ method: 'tools/list' });
      expect(first).toEqual({ tools: [tools[0]], nextCursor: 'second' });
      expect(compile).not.toHaveBeenCalled();
      const second = await client.request({ method: 'tools/list', params: { cursor: first.nextCursor } });
      const alias = second.tools[0]!.name;
      expect(alias).not.toBe(tools[1]!.name);
      expect(alias.length).toBeLessThanOrEqual(40);
      expect(second.tools[0]).toEqual({ ...tools[1], name: alias });
      expect(await client.callTool({ name: alias, arguments: { value: 'preserved' } })).toEqual({
        content: [{ type: 'text', text: 'preserved' }], structuredContent: { value: 'preserved' } });
      const firstResources = await client.request({ method: 'resources/list' });
      expect(firstResources).toEqual({ resources: [resources[0]], nextCursor: 'resource-second', _meta: { page: 'resource-first' } });
      expect(await client.request({ method: 'resources/list', params: { cursor: firstResources.nextCursor } }))
        .toEqual({ resources: [resources[1]], _meta: { page: 'resource-second' } });
      const firstTemplates = await client.request({ method: 'resources/templates/list' });
      expect(firstTemplates).toEqual({ resourceTemplates: [templates[0]], nextCursor: 'template-second', _meta: { page: 'template-first' } });
      expect(await client.request({ method: 'resources/templates/list', params: { cursor: firstTemplates.nextCursor } }))
        .toEqual({ resourceTemplates: [templates[1]], _meta: { page: 'template-second' } });
      expect(resourceCursors).toEqual([undefined, 'resource-second']);
      expect(templateCursors).toEqual([undefined, 'template-second']);
      expect(calledName).toBe(tools[1]!.name);
      expect(compile).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await relayServing?.close();
      await upstreamClient.close();
      await sourceServing?.close();
    }
  });
});
