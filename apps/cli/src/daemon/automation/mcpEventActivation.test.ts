import { describe, expect, it, vi } from 'vitest';
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import {
  MCP_EVENTS_EXTENSION_ID,
  McpEventsPollRequestSchema,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createDaemonMcpEventActivationOwner } from './mcpEventActivation';

describe('createDaemonMcpEventActivationOwner', () => {
  it('keeps trying a server that refuses its first connection, and stops trying once nothing needs it', async () => {
    const statuses: string[] = [];
    const admitted: string[] = [];
    const registry = await resolveExecutablePluginRuntimeRegistry({
      contributes: createResolvedContributionRegistry({}), pluginIds: [],
      mcpEvents: {
        resolveTransport: () => null,
        checkpointStore: { loadCursor: async () => null, saveCursor: async () => {} },
        admitOccurrence: async (occurrence) => { admitted.push(occurrence.eventId); return { kind: 'checkpointSafe' }; },
        onStatus: ({ state }) => { statuses.push(state); },
      },
    });
    const { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount } = registry;
    if (!registerMcpEventTransport || !reconcileMcpEventSubscriptions || !getMcpEventOpenConnectionCount) {
      throw new Error('Expected the MCP Event runtime');
    }
    const dials: Record<string, number> = { restarting: 0, down: 0 };
    let closed = 0;
    // Only the network is replaced: a refused connection and the event stream.
    const owner = createDaemonMcpEventActivationOwner({
      registry: { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount },
      connectServer: async (serverId) => {
        dials[serverId]! += 1;
        if (serverId === 'down' || dials[serverId]! <= 2) throw new Error('connection refused');
        return {
          client: new Client({ name: 'late-server', version: '1.0.0' }), close: () => { closed += 1; },
          transport: {
            listEvents: async () => ({ events: [] }),
            pollEvents: async () => { throw new Error('This server only streams'); },
            openEventStream: async (_params, handlers) => {
              void handlers.onEvent({ eventId: 'evt-late', name: 'order.created', timestamp: '2026-12-25T13:00:00.000Z', data: {} });
              return { close() {} };
            },
          },
        };
      },
    });
    const demand = (serverId: string) => ({ subscriptionId: `trigger-${serverId}`, serverId, eventName: 'order.created',
      mode: 'stream' as const, initialBackoffMs: 5, maxBackoffMs: 10 });
    try {
      await owner.reconcileDemand([demand('restarting'), demand('down')]);
      await vi.waitFor(() => expect(admitted).toEqual(['evt-late']));
      expect(dials.restarting).toBe(3);
      await vi.waitFor(() => expect(dials.down).toBeGreaterThan(3));
      await owner.reconcileDemand([]);
      const attempts = dials.down;
      statuses.length = 0;
      await new Promise(resolve => setTimeout(resolve, 60));
      expect(dials.down).toBe(attempts);
      expect(statuses).toEqual([]);
      expect(owner.getOpenConnectionCount()).toBe(0);
      expect(closed).toBe(1);
      expect(admitted).toEqual(['evt-late']);
    } finally {
      await owner.dispose();
      await registry.dispose();
    }
  });

  it('connects and polls only while an enabled MCP event trigger demands it', async () => {
    let pollCalls = 0;
    const admitted: Array<{ eventId: string; subscriptionId: string }> = [];
    const cursors = new Map<string, string | null>();
    const server = new McpServer(
      { name: 'w8b-events-server', version: '1.0.0' },
      { capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } } },
    );
    server.server.setRequestHandler(McpEventsPollRequestSchema.shape.method.value, { params: McpEventsPollRequestSchema.shape.params }, async () => {
      pollCalls += 1;
      return {
        events: pollCalls === 1
          ? [{
            eventId: 'evt-w8b-1',
            name: 'issue.opened',
            timestamp: '2026-12-10T16:00:00.000Z',
            data: { issueNumber: 42 },
            cursor: 'cur-w8b-1',
          }]
          : [],
        cursor: 'cur-w8b-1',
        hasMore: false,
        nextPollMs: 60_000,
      };
    });

    const registry = await resolveExecutablePluginRuntimeRegistry({
      contributes: createResolvedContributionRegistry({}),
      pluginIds: [],
      mcpEvents: {
        resolveTransport: () => null,
        checkpointStore: {
          loadCursor: async (id) => cursors.get(id) ?? null,
          saveCursor: async (id, cur) => { cursors.set(id, cur); },
        },
        admitOccurrence: async (occurrence) => {
          admitted.push({ eventId: occurrence.eventId, subscriptionId: occurrence.subscriptionId });
          return { kind: 'checkpointSafe' };
        },
      },
    });

    const { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount } = registry;
    if (!registerMcpEventTransport || !reconcileMcpEventSubscriptions || !getMcpEventOpenConnectionCount) {
      throw new Error('Expected the MCP Event runtime');
    }
    let dialAttempts = 0;
    let clientClosed = 0;
    const owner = createDaemonMcpEventActivationOwner({
      registry: { registerMcpEventTransport, reconcileMcpEventSubscriptions, getMcpEventOpenConnectionCount },
      connectServer: async (serverId) => {
        dialAttempts += 1;
        if (serverId !== 'github-mcp') return null;
        const client = new Client({ name: 'daemon-demand-client', version: '1.0.0' });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await server.connect(a);
        await client.connect(b);
        return {
          client,
          close: async () => {
            clientClosed += 1;
            await client.close();
          },
        };
      },
    });

    try {
      await owner.reconcileDemand([]);
      await owner.reconcileDemand([{
        subscriptionId: 'disabled-1',
        serverId: 'github-mcp',
        eventName: 'issue.opened',
        mode: 'poll',
        enabled: false,
      }]);
      expect(dialAttempts).toBe(0);
      expect(pollCalls).toBe(0);
      expect(owner.getOpenConnectionCount()).toBe(0);

      await owner.reconcileDemand([
        {
          subscriptionId: 'trig-w8b-1',
          serverId: 'github-mcp',
          eventName: 'issue.opened',
          mode: 'poll',
          enabled: true,
        },
      ]);
      await vi.waitFor(() => {
        expect(admitted).toEqual([{ eventId: 'evt-w8b-1', subscriptionId: 'trig-w8b-1' }]);
      });
      expect(dialAttempts).toBe(1);
      expect(cursors.get('trig-w8b-1')).toBe('cur-w8b-1');
      expect(owner.getOpenConnectionCount()).toBe(1);
      expect(owner.getDemandedServerCount()).toBe(1);

      await owner.reconcileDemand([]);
      expect(owner.getOpenConnectionCount()).toBe(0);
      expect(owner.getDemandedServerCount()).toBe(0);
      expect(clientClosed).toBe(1);
    } finally {
      await owner.dispose();
      await registry.dispose();
      await server.close().catch(() => undefined);
    }
  });
});
