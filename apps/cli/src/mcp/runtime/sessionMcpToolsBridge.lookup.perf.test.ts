import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/mini';

import { createSessionMcpCustomToolsBridge, type SessionCustomMcpServer } from './sessionMcpToolsBridge';

describe('sessionMcpToolsBridge O(1) tool lookup cost contract', () => {
  it('resolves repeated call() and describe() lookups in O(1) instead of O(T) Array.prototype.find scans', async () => {
    const toolCount = 200;
    const mcpServer = new McpServer({ name: 'many-tools-fixture', version: '1.0.0' });
    for (let i = 0; i < toolCount; i += 1) {
      mcpServer.registerTool(
        `tool_${i}`,
        { description: `Tool ${i}`, inputSchema: z.object({}) },
        async () => ({ content: [{ type: 'text', text: `ok-${i}` }] }),
      );
    }

    const client = new Client({ name: 'perf-client', version: '1.0.0' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(st);
    await client.connect(ct);

    const controller = new AbortController();
    const entry = {
      client,
      redactOutput: (value: unknown) => value,
      redactError: (error: unknown) => error,
    };

    const connectionPromise = Promise.resolve(entry);
    const pool = {
      signal: controller.signal,
      admit: async (signal?: AbortSignal) => signal ?? controller.signal,
      get: () => connectionPromise,
      readOpen: () => connectionPromise,
      dispose: async () => undefined,
    } as unknown as Parameters<typeof createSessionMcpCustomToolsBridge>[0]['pool'];

    const server: SessionCustomMcpServer = {
      id: 'many',
      source: 'many',
      connection: { kind: 'stdio', config: { command: 'unused', args: [] } } as unknown as SessionCustomMcpServer['connection'],
    };

    const bridge = createSessionMcpCustomToolsBridge({
      pool,
      readServers: () => new Map([[server.source, server]]),
      authorize: async () => ({ ok: true }),
      isConfined: () => false,
    });

    try {
      // Warm probe once.
      const first = await bridge.describe!('many', `tool_${toolCount - 1}`);
      expect(first?.name).toBe(`tool_${toolCount - 1}`);

      // Measure O(T) linear scans over the 200-tool catalog across 100 calls + 100 describes.
      let catalogElementsVisited = 0;
      const originalFind = Array.prototype.find;
      const findSpy = vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], predicate, thisArg) {
        if (this.length === toolCount) {
          return originalFind.call(this, (item, index, arr) => {
            catalogElementsVisited += 1;
            return predicate.call(thisArg, item, index, arr);
          });
        }
        return originalFind.call(this, predicate, thisArg);
      });
      try {
        for (let i = 0; i < 100; i += 1) {
          const described = await bridge.describe!('many', `tool_${toolCount - 1}`);
          expect(described?.name).toBe(`tool_${toolCount - 1}`);
          const called = await bridge.call({ source: 'many', toolName: `tool_${toolCount - 1}`, args: {} });
          expect(called.ok).toBe(true);
        }

        // BEFORE: 200 calls/describes * 200 tools scanned = 40,000 catalog elements visited!
        // AFTER: O(1) Map lookup visits 0 array elements.
        expect(catalogElementsVisited).toBe(0);
      } finally {
        findSpy.mockRestore();
      }
    } finally {
      await client.close();
      await mcpServer.close();
    }
  });
});
