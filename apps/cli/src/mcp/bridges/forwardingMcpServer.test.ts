import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListToolsResultSchema, type JSONRPCMessage, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { describe, expect, it, vi } from 'vitest';
import { createMcp2026RequestMetadataV1, MCP_SUBSCRIPTION_ID_META_KEY, McpServerDiscoverResultSchema, McpSubscriptionsListenRequestSchema } from '@happier-dev/protocol/mcp/protocol2026V1';

import { createForwardingMcpServer } from './forwardingMcpServer';
import { createOutboundMcpStdioTransport } from './outboundMcpTransport';
import { attachDualMcpProtocolBoundary } from '@/mcp/sdk/protocolBoundary';

describe('transparent MCP discovery', () => {
  it('offers stateless 2026 discovery on the same connection that serves legacy discovery', async () => {
    const relay = createForwardingMcpServer({
      upstream: async () => { throw new Error('discovery should not open an upstream client'); },
      forwardResources: true,
    });
    const info = { name: 'agent', version: '1' };
    const client = new Client(info);
    const [agentTransport, relayTransport] = InMemoryTransport.createLinkedPair();
    try {
      await relay.connect(relayTransport);
      await client.connect(agentTransport);
      expect(client.getServerCapabilities()?.resources?.subscribe).toBe(true);
      const discovery = await client.request({ method: 'server/discover', params: {
        _meta: createMcp2026RequestMetadataV1(info, {}),
      } }, McpServerDiscoverResultSchema);
      expect(discovery.supportedVersions).toContain('2026-07-28');
    } finally {
      await client.close();
      await relay.close();
    }
  });

  it('keeps the downstream watch identity and cancels only the requested watch', async () => {
    const info = { name: 'agent', version: '1' };
    const source = new McpServer({ name: 'watch source', version: '1' }, { capabilities: { resources: {} } });
    attachDualMcpProtocolBoundary(source);
    const watching = new Map<number | string, (uri: string) => Promise<void>>();
    source.server.setRequestHandler(McpSubscriptionsListenRequestSchema, async (request, extra) => {
      const { requestId } = extra;
      const meta = { [MCP_SUBSCRIPTION_ID_META_KEY]: requestId };
      watching.set(requestId, async uri => await extra.sendNotification({ method: 'notifications/resources/updated',
        params: { uri, _meta: meta } }));
      await extra.sendNotification({ method: 'notifications/subscriptions/acknowledged',
        params: { notifications: request.params.notifications, _meta: meta } });
      await new Promise<void>(resolve => extra.signal.addEventListener('abort', () => resolve(), { once: true }));
      watching.delete(requestId);
      return {};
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
    const count = (id: string, method: string) => messages.filter(message =>
      'method' in message && message.method === method && message.params?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY] === id).length;
    try {
      await source.connect(sourceWire);
      await upstreamClient.connect(upstream);
      await relay.connect(relayWire);
      await agentWire.start();
      for (const id of ['one', 'two']) {
        await agentWire.send({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: {
          _meta: createMcp2026RequestMetadataV1(info, {}),
          notifications: { resourceSubscriptions: ['test://watch'] },
        } });
      }
      await expect.poll(() => count('one', 'notifications/subscriptions/acknowledged')).toBe(1);
      await expect.poll(() => count('two', 'notifications/subscriptions/acknowledged')).toBe(1);
      await Promise.all([...watching.values()].map(notify => notify('test://watch')));
      await expect.poll(() => count('one', 'notifications/resources/updated')).toBe(1);
      await expect.poll(() => count('two', 'notifications/resources/updated')).toBe(1);
      await agentWire.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'one' } });
      await expect.poll(() => watching.size).toBe(1);
      await Promise.all([...watching.values()].map(notify => notify('test://watch')));
      await expect.poll(() => count('two', 'notifications/resources/updated')).toBe(2);
      expect(count('one', 'notifications/resources/updated')).toBe(1);
    } finally {
      await agentWire.close();
      await relay.close();
      await upstreamClient.close();
      await source.close();
    }
  });

  it('forwards descriptors, pages and aliased calls without compiling upstream output schemas', async () => {
    // The SDK validator is the external compilation boundary. Use its real AJV implementation.
    const validator = new AjvJsonSchemaValidator();
    const compile = vi.spyOn(validator, 'getValidator');
    const upstreamClient = new Client({ name: 'relay-upstream', version: '1' }, { jsonSchemaValidator: validator });
    const source = new McpServer({ name: 'source', version: '1' });
    source.server.registerCapabilities({ tools: {} });
    const tools = ['short_name', 'plugin_' + 'long_name_'.repeat(9)].map(name => ({
      name, title: `Title for ${name}`, description: 'Complete upstream descriptor',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
      outputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
      annotations: { readOnlyHint: true },
    } satisfies Tool));
    source.server.setRequestHandler(ListToolsRequestSchema, async request => request.params?.cursor === 'second'
      ? { tools: [tools[1]!] } : { tools: [tools[0]!], nextCursor: 'second' });
    let calledName: string | undefined;
    source.server.setRequestHandler(CallToolRequestSchema, async request => {
      calledName = request.params.name;
      return { content: [{ type: 'text', text: String(request.params.arguments?.value) }],
        structuredContent: { value: request.params.arguments?.value } };
    });
    const relay = createForwardingMcpServer({ upstream: async operation => await operation(upstreamClient),
      toolNameMaxLength: 40, forwardResources: false });
    const client = new Client({ name: 'agent', version: '1' });
    const [upstreamTransport, sourceTransport] = InMemoryTransport.createLinkedPair();
    const [agentTransport, relayTransport] = InMemoryTransport.createLinkedPair();
    try {
      await source.connect(sourceTransport);
      await upstreamClient.connect(upstreamTransport);
      await relay.connect(relayTransport);
      await client.connect(agentTransport);
      const first = await client.request({ method: 'tools/list' }, ListToolsResultSchema);
      expect(first).toEqual({ tools: [tools[0]], nextCursor: 'second' });
      expect(compile).not.toHaveBeenCalled();
      const second = await client.request({ method: 'tools/list', params: { cursor: first.nextCursor } }, ListToolsResultSchema);
      const alias = second.tools[0]!.name;
      expect(alias).not.toBe(tools[1]!.name);
      expect(alias.length).toBeLessThanOrEqual(40);
      expect(second.tools[0]).toEqual({ ...tools[1], name: alias });
      expect(await client.callTool({ name: alias, arguments: { value: 'preserved' } })).toEqual({
        content: [{ type: 'text', text: 'preserved' }], structuredContent: { value: 'preserved' } });
      expect(calledName).toBe(tools[1]!.name);
      expect(compile).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await relay.close();
      await upstreamClient.close();
      await source.close();
    }
  });
});
