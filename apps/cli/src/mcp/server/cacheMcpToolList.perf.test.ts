import { describe, expect, it, vi } from 'vitest';
import { CallToolRequestSchema, CallToolResultSchema, ListToolsRequestSchema, ListToolsResultSchema, ToolSchema } from "@modelcontextprotocol/core";
import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { z } from 'zod';

import { cacheMcpToolList } from './cacheMcpToolList';
import type { SessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge';

describe('cacheMcpToolList & sessionMcpToolsBridge cost contracts (CM-B6)', () => {
  it('preserves custom request registration while caching standard tool handlers', async () => {
    const server = new McpServer({ name: 'custom-handler', version: '1' });
    const client = new Client({ name: 'custom-client', version: '1' });
    cacheMcpToolList(server);
    const resultSchema = z.object({ value: z.string() });
    server.server.setRequestHandler('happier/test/cache', {
      params: z.object({ value: z.string() }),
      result: resultSchema,
    }, async params => ({ value: params.value }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      await expect(client.request({ method: 'happier/test/cache', params: { value: 'custom' } }, resultSchema))
        .resolves.toEqual({ value: 'custom' });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('uses Set lookup and avoids redundant CallToolRequestSchema/ListToolsResultSchema/ToolSchema parses on SDK-validated calls', async () => {
    const server = new McpServer({ name: 'perf-test', version: '1.0.0' });
    let includesCalls = 0;
    const rawNames = ['echo', 'ping', 'status'];
    const trackedNames = new Proxy(rawNames, {
      get(target, prop, receiver) {
        if (prop === 'includes') {
          return (...args: Parameters<typeof rawNames.includes>) => {
            includesCalls += 1;
            return target.includes(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const bridge: SessionMcpCustomToolsBridge = {
      list: async () => ({
        tools: [
          { source: 'custom', name: 'remote_one', description: 'One', inputSchema: { type: 'object' } },
          { source: 'custom', name: 'remote_two', description: 'Two', inputSchema: { type: 'object' } },
        ],
        warnings: [],
      }),
      call: async () => ({
        ok: true,
        result: { content: [{ type: 'text', text: 'ok' }] },
      }),
    };

    cacheMcpToolList(server, {
      getRegisteredToolNames: () => trackedNames,
      sessionToolsBridge: bridge,
    });

    server.registerTool('echo', {
      description: 'Echo',
      inputSchema: z.object({ text: z.string() }),
    }, async ({ text }) => ({ content: [{ type: 'text', text }] }));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'perf-client', version: '1.0.0' });

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const callReqParseSpy = vi.spyOn(CallToolRequestSchema, 'parse');
      const listReqParseSpy = vi.spyOn(ListToolsRequestSchema, 'parse');
      const listResParseSpy = vi.spyOn(ListToolsResultSchema, 'parse');
      const toolParseSpy = vi.spyOn(ToolSchema, 'parse');
      const callResParseSpy = vi.spyOn(CallToolResultSchema, 'parse');

      try {
        const listed = await client.listTools({ _meta: { 'happier/tool-sources': true } });
        expect(listed.tools.some(t => t.name === 'remote_one')).toBe(true);

        for (let i = 0; i < 5; i += 1) {
          const res = await client.callTool({ name: 'echo', arguments: { text: `hi-${i}` } });
          expect(res.isError).not.toBe(true);
        }

        const customRes = await client.callTool({
          name: 'remote_one',
          arguments: {},
          _meta: { 'happier/tool-source': 'custom' },
        });
        expect(customRes.isError).not.toBe(true);

        // Set lookup instead of Array.includes()
        expect(includesCalls).toBe(0);
        // No redundant internal Zod re-parses of SDK-validated requests/results/tools
        expect(callReqParseSpy).toHaveBeenCalledTimes(0);
        expect(listReqParseSpy).toHaveBeenCalledTimes(0);
        expect(listResParseSpy).toHaveBeenCalledTimes(0);
        expect(toolParseSpy).toHaveBeenCalledTimes(0);
        expect(callResParseSpy).toHaveBeenCalledTimes(0);
      } finally {
        callReqParseSpy.mockRestore();
        listReqParseSpy.mockRestore();
        listResParseSpy.mockRestore();
        toolParseSpy.mockRestore();
        callResParseSpy.mockRestore();
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
});
